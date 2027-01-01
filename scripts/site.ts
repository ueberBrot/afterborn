import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";

import { load } from "cheerio";
import * as pagefind from "pagefind";
import { z } from "zod";

const base = z
  .enum(["/", "/afterborn"])
  .parse(process.env.AFTERBORN_BASE ?? "/");

const prefix = base === "/" ? base : `${base}/`;
const root = new URL(prefix, "https://ueberbrot.github.io");
const dir = path.resolve("apps/site/dist");
const listing = readdirSync(dir, { recursive: true, encoding: "utf-8" });

const files = new Set(
  listing.filter((file) => statSync(path.join(dir, file)).isFile())
);

const read = (file: string) => readFileSync(path.join(dir, file), "utf-8");
const index = "index.html";
const card = readFileSync(path.join(dir, "card.png"));

assert.equal(card.subarray(0, 8).toString("hex"), "89504e470d0a1a0a");

const width = card.readUInt32BE(16);
const height = card.readUInt32BE(20);

assert.deepEqual([width, height], [1280, 640]);

assert.ok(card.length < 1_000_000, "The GitHub preview must be under 1 MB.");

const page = (file: string) =>
  new URL(file.endsWith(index) ? file.slice(0, -index.length) : file, root);

const anchors = new Map<string, Set<string>>();
const targets: { from: string; href: string; external: boolean }[] = [];
const linked = new Set<string>();

const styles = (file: string, css: string) => {
  for (const match of css.matchAll(
    /url\(\s*["']?(?<asset>[^"')\s]+)["']?\s*\)/gu
  )) {
    const href = match.groups?.asset;

    if (
      href !== undefined &&
      !href.startsWith("data:") &&
      !href.startsWith("#")
    ) {
      targets.push({ href, from: file, external: false });
    }
  }
};

const inspect = (file: string) => {
  const html = read(file);
  const $ = load(html);
  assert.equal($("h1").length, 1, `${file} needs a single title.`);
  assert.ok($("title").text().trim());
  const canonical = file === "404.html" ? "404/" : file;
  assert.equal(
    $("link[rel=canonical]").attr("href"),
    page(canonical).href,
    file
  );

  const meta = (key: string) => {
    const tag = $(`head meta[property="${key}"], head meta[name="${key}"]`);
    assert.equal(tag.length, 1, `${file} must have one ${key} tag.`);

    return tag.attr("content") ?? "";
  };

  assert.equal(meta("og:url"), page(canonical).href, file);
  assert.equal(meta("og:image"), new URL("card.png", root).href, file);
  assert.equal(meta("og:image:width"), String(width), file);
  assert.equal(meta("og:image:height"), String(height), file);
  assert.ok(meta("og:image:alt").trim().length > 0, file);
  assert.equal(meta("twitter:card"), "summary_large_image", file);
  assert.equal(meta("twitter:image"), meta("og:image"), file);

  $("main :is(p, td, li, dd) > :is(a, code)").each((_, element) => {
    const { prev, next } = element;
    const textContent = $(element).text();
    const context = `${file} needs a space next to “${textContent}”.`;

    if (prev?.nodeType === 3 && /^[-.]*\p{L}/u.test(textContent)) {
      assert.doesNotMatch(prev.data, /[\p{L}.?!]$/u, context);
    }

    if (next?.nodeType === 3 && /\p{L}$/u.test(textContent)) {
      assert.doesNotMatch(next.data, /^\p{L}/u, context);
    }
  });

  const ids = new Set<string>();
  $("[id]").each((_, element) => {
    const id = $(element).attr("id");
    assert.ok(id !== undefined && !ids.has(id), `${file} repeats #${id}.`);
    ids.add(id);
  });
  anchors.set(file, ids);
  $("[href],[src],[srcset]").each((_, element) => {
    const node = $(element);

    if (node.is("link[rel=canonical]")) {
      return;
    }

    for (const attr of ["src", "href"]) {
      const href = node.attr(attr);

      if (href !== undefined) {
        assert.ok(href, `${file} has an empty ${attr}.`);
        targets.push({ href, from: file, external: node.is("a") });
      }
    }

    const srcset = node.attr("srcset");

    if (srcset !== undefined) {
      for (const source of srcset.split(",")) {
        const [href] = source.trim().split(/\s+/u);
        assert.ok(href !== undefined && href.length > 0);
        targets.push({ href, from: file, external: false });
      }
    }
  });
  styles(file, $("style").text());

  if (file.startsWith("docs/")) {
    assert.equal(
      $(".expressive-code pre:not(.wrap)").length,
      0,
      `Long examples must wrap in ${file}.`
    );
    assert.equal(
      $('.sl-markdown-content table:not([tabindex="0"])').length,
      0,
      `Tables must be keyboard accessible without scripts in ${file}.`
    );
  }

  if (file === index) {
    const commands = $("#install .command code")
      .toArray()
      .map((node) => $(node).text());

    assert.deepEqual(commands, [
      "curl -fsSL https://github.com/ueberBrot/afterborn/releases/latest/download/install.sh | sh",
      "npm install -g @ueberbrot/afterborn",
    ]);
  }
};

for (const file of files) {
  if (file.endsWith(".html")) {
    inspect(file);
  }

  if (file.endsWith(".css")) {
    styles(file, read(file));
  }

  if (/\.(?:css|html|js|json|txt|xml|yml|toml|sh)$/u.test(file)) {
    assert.doesNotMatch(
      read(file),
      /\/(?:Users|private\/var\/folders|home\/runner\/work)\/|WORKSPACE_ROOT|IMPLEMENTATION_PLAN\.md|@users\.noreply\.github\.com/u,
      file
    );
  }
}

for (const { from, href, external } of targets) {
  const target = new URL(href, page(from));
  const message = `${from} → ${href}`;

  if (target.origin !== root.origin) {
    assert.ok(external, message);
    assert.equal(target.protocol, "https:", message);
    assert.ok(
      [
        "github.com",
        "blood-lang.org",
        "copier.readthedocs.io",
        "cookiecutter.readthedocs.io",
        "cruft.github.io",
        "go.dev",
        "docs.gitlab.com",
      ].includes(target.hostname),
      message
    );
    continue;
  }

  assert.ok(target.pathname.startsWith(prefix), message);

  const local = decodeURIComponent(target.pathname.slice(prefix.length));
  const name = target.pathname.endsWith("/") ? local + index : local;
  assert.ok(files.has(name), message);

  if (target.hash !== "") {
    assert.ok(
      anchors.get(name)?.has(decodeURIComponent(target.hash.slice(1))) === true,
      message
    );
  }

  if (from !== name) {
    linked.add(name);
  }
}

for (const file of anchors.keys()) {
  if (file !== "404.html") {
    assert.ok(linked.has(file), `No link to ${file}.`);
  }
}

const guideCount = [...anchors.keys()].filter((file) =>
  file.startsWith("docs/")
).length;

const entry: unknown = JSON.parse(read("pagefind/pagefind-entry.json"));
const language = z.object({ page_count: z.literal(guideCount) });

z.object({ languages: z.object({ en: language }) }).parse(entry);

try {
  const created = await pagefind.createIndex();
  assert.deepEqual(created.errors, []);
  assert.ok(created.index, "Pagefind could not create an index.");
  const pages = await created.index.addDirectory({ path: dir });
  assert.deepEqual(pages.errors, []);
  assert.equal(pages.page_count, anchors.size);
  const expected = await created.index.getFiles();
  assert.deepEqual(expected.errors, []);
  assert.ok(expected.files.length > 0, "Pagefind generated no files.");

  for (const asset of expected.files) {
    const file = `pagefind/${asset.path}`;
    assert.ok(files.has(file), `Missing ${file}.`);
    assert.ok(
      readFileSync(path.join(dir, file)).equals(asset.content),
      `Search asset ${file} differs from the index for this site.`
    );
  }
} finally {
  await pagefind.close();
}

assert.equal(
  guideCount,
  readdirSync("apps/site/src/content/docs").filter((file) =>
    /\.mdx?$/u.test(file)
  ).length
);

const llms = (name: string) => {
  const content = read(name);
  assert.doesNotMatch(content, /Section titled/u, name);

  return content;
};

const brief = llms("llms.txt");

for (const name of ["llms-small.txt", "llms-full.txt"]) {
  assert.ok(brief.includes(new URL(name, root).href), `No link to ${name}.`);
}

const full = llms("llms-full.txt");
const small = llms("llms-small.txt");

assert.equal([...full.matchAll(/^# \S/gmu)].length >= guideCount, true);

assert.ok(small.length < full.length * 0.8, "Keep llms-small.txt short.");

for (const [, href = ""] of full.matchAll(/\]\((?<href>\/[^)#]*)/gu)) {
  assert.ok(href.startsWith(prefix), href);
  const local = href.slice(prefix.length);
  assert.ok(files.has(href.endsWith("/") ? local + index : local), href);
}

for (const file of [
  "ci/gitlab.yml",
  "ci/update.sh",
  "examples/service.toml",
  "examples/afterborn.toml",
  "packages/afterborn/schemas/v1.json",
]) {
  const served = `files/${path.basename(file)}`;
  assert.ok(linked.has(served), `Missing download link to ${file}.`);
  assert.equal(read(served), readFileSync(file, "utf-8"), served);
}

process.stdout.write(
  `Verified ${anchors.size} pages, ${targets.length} links and assets, downloads and ${guideCount} searchable guides at ${prefix}.\n`
);
