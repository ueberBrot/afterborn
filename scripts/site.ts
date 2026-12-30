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
    const version = process.env.AFTERBORN_SITE_RELEASE;
    const install = $("#install").text();
    assert.doesNotMatch(install, /(?<!\d)0\.0\.0(?!\d)/u);

    if (version === undefined || version === "") {
      assert.match(install, /Build from source/u);
      assert.doesNotMatch(
        install,
        /npm install|releases\/download|sh install\.sh/u
      );
    } else {
      const downloads = $("#install .downloads");
      const repository = "https://github.com/ueberBrot/afterborn";
      assert.deepEqual(
        [...downloads.find(".command code")].map((code) => $(code).text()),
        [
          `sh install.sh --version ${version}`,
          `npm install -g @ueberbrot/afterborn@${version}`,
        ]
      );
      assert.deepEqual(
        [...downloads.find("a")].map((link) => $(link).attr("href")),
        [
          `${repository}/blob/v${version}/install.sh`,
          `${repository}/releases/tag/v${version}`,
        ]
      );
    }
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
      ["github.com", "blood-lang.org"].includes(target.hostname),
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
    file.endsWith(".md")
  ).length
);

for (const file of [
  "examples/ci/github.yml",
  "examples/ci/gitlab.yml",
  "examples/ci/propose.sh",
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
