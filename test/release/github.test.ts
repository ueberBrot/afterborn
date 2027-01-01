import assert from "node:assert/strict";

import { describe, expect, it } from "vite-plus/test";
import { z } from "zod";

import { targets } from "../../packages/afterborn/src/targets.ts";
import { archiveName, digest, version } from "../../scripts/release/archive.ts";
import { syncRelease, verifyPublic } from "../../scripts/release/github.ts";
import { github, repository } from "../../scripts/release/intent.ts";
import { download } from "./download.ts";

const commit = "e".repeat(40);
const notes = "First release";
const tag = `v${version}`;
const sums = "SHA256SUMS.txt";

const payload = () => {
  const files = new Map(
    targets.map((t) => [archiveName(t), Buffer.from(t.id)])
  );

  files.set("install.sh", Buffer.from("#!/bin/sh\n"));
  files.set(
    sums,
    Buffer.from(
      [...files].map(([name, body]) => `${digest(body)}  ${name}\n`).join("")
    )
  );

  return files;
};

const notFound = () => new Response(null, { status: 404 });

const changedDraft = {
  files: "Cannot promote",
  replaced: "Draft upload changed",
  completed: "Existing release asset differs",
  body: "Expected values",
  target: "Expected values",
  published: "Expected values",
};

const interruptedDraft = {
  empty: "",
  duplicate: "Unexpected release asset",
  partial: "Invalid input",
  published: "Cannot promote",
};

const draft = (
  options: {
    wrongTag?: boolean;
    wrongBytes?: boolean;
    missing?: boolean;
    advanceOnRead?: boolean;
    changed?: keyof typeof changedDraft;
    starter?: keyof typeof interruptedDraft;
    latest?: "delayed" | "missing" | "stale";
  } = {}
) => {
  const changes: string[] = [];
  const bytes = payload();

  const assets: {
    name: string;
    state: string;
    digest: string | null;
    size?: number;
    id?: number;
  }[] = [];

  if (options.starter) {
    const entry = {
      id: 91,
      name: sums,
      state: "starter",
      size: options.starter === "partial" ? 9 : 0,
      digest: null,
    };

    assets.push(entry);

    if (options.starter === "duplicate") {
      assets.push({ ...entry, id: 92 });
    }
  }

  const item = {
    id: 77,
    draft: options.starter !== "published",
    prerelease: false,
    target_commitish: commit,
    tag_name: tag,
    body: notes,
    assets,
  };

  let created = options.starter !== undefined;
  let fail = options.missing === true;

  const uploadAsset = (url: string, init: RequestInit) => {
    const name = new URL(url).searchParams.get("name");

    if (name === null || !(init.body instanceof Uint8Array)) {
      throw new TypeError("Invalid upload");
    }

    assert.equal(
      url,
      `https://uploads.github.com/repos/${repository}/releases/${item.id}/assets?name=${encodeURIComponent(name)}`
    );

    if (fail && name === sums) {
      fail = false;

      return new Response(null, { status: 503 });
    }

    const row = {
      name,
      state: "uploaded",
      digest:
        options.wrongBytes === true ? "wrong" : `sha256:${digest(init.body)}`,
    };

    assets.push(row);
    changes.push(name);

    return Response.json(row);
  };

  let advanced = false;

  const getItem = () => {
    if (options.advanceOnRead === true && changes.length > 0) {
      advanced = true;
    }

    const view = { ...item };

    if (options.changed === "completed") {
      view.assets = [
        { id: 91, name: sums, state: "uploaded", digest: "different" },
      ];
    }

    if (options.changed === "replaced") {
      view.assets = [
        { id: 92, name: sums, state: "starter", size: 0, digest: null },
      ];
    }

    if (options.changed === "files") {
      view.assets = assets.slice(1);
    }

    if (options.changed === "published") {
      view.draft = false;
    }

    if (options.changed === "body") {
      view.body += " changed";
    }

    if (options.changed === "target") {
      view.target_commitish = "unrelated";
    }

    return Response.json(view);
  };

  const getTag = () =>
    item.draft && options.wrongTag !== true
      ? notFound()
      : Response.json({
          object: {
            type: "commit",
            sha: options.wrongTag === true ? "other" : commit,
          },
        });

  let pauses = 0;

  const getLatest = () => {
    if (item.draft || options.latest === "missing") {
      return notFound();
    }

    if (
      options.latest === "stale" ||
      (options.latest === "delayed" && pauses === 0)
    ) {
      return Response.json({ tag_name: version });
    }

    return Response.json(item);
  };

  const request = (url: string, init?: RequestInit) => {
    if (url === `${github}/releases/latest`) {
      return getLatest();
    }

    if (url === `${github}/git/ref/tags/${tag}`) {
      return getTag();
    }

    if (url === `${github}/releases?per_page=100`) {
      return Response.json(created ? [item] : []);
    }

    if (url === `${github}/releases` && init?.method === "POST") {
      assert.deepEqual(JSON.parse(z.string().parse(init.body)), {
        tag_name: tag,
        target_commitish: commit,
        draft: true,
        prerelease: false,
        name: tag,
        body: notes,
      });
      created = true;
      changes.push("draft");

      return Response.json(item);
    }

    if (
      init?.method === "POST" &&
      new URL(url).hostname === "uploads.github.com"
    ) {
      return uploadAsset(url, init);
    }

    if (url === `${github}/releases/assets/91` && init?.method === "DELETE") {
      changes.push("clear");
      assets.splice(0, 1);

      return new Response(null, { status: 204 });
    }

    if (url === `${github}/releases/77` && init === undefined) {
      return getItem();
    }

    if (url === `${github}/releases/77` && init?.method === "PATCH") {
      assert.deepEqual(JSON.parse(z.string().parse(init.body)), {
        draft: false,
        make_latest: "true",
      });
      changes.push("published");
      item.draft = false;

      return Response.json(item);
    }

    throw new Error(`Unexpected operation on ${url}`);
  };

  const run = async () => {
    await syncRelease(
      request,
      bytes,
      notes,
      async () => {
        if (advanced) {
          throw new Error("main advanced");
        }

        await Promise.resolve();
      },
      commit,
      async () => {
        pauses += 1;
        await Promise.resolve();
      }
    );
  };

  return { changes, run, pauses: () => pauses };
};

describe("GitHub release recovery", () => {
  it("waits for the exact latest tag after promotion", async () => {
    const service = draft({ latest: "delayed" });
    await service.run();

    expect(service.pauses()).toBe(1);
    expect(service.changes.at(-1)).toBe("published");
  });

  it.each(["missing", "stale"] as const)(
    "stops after bounded retries when latest is %s without republishing on retry",
    async (latest) => {
      const service = draft({ latest });

      await expect(service.run()).rejects.toThrow("latest release");
      expect(service.pauses()).toBe(5);
      expect(service.changes.at(-1)).toBe("published");

      const published = [...service.changes];

      await expect(service.run()).rejects.toThrow("latest release");
      expect(service.changes).toStrictEqual(published);
    }
  );

  it("resumes a partial draft without replacing any verified assets and never republishes it", async () => {
    const service = draft({ missing: true });

    await expect(service.run()).rejects.toThrow("503");
    expect(service.changes).not.toContain("published");

    await service.run();
    await service.run();

    expect(service.changes).toStrictEqual([
      "draft",
      ...targets.map(archiveName),
      "install.sh",
      sums,
      "published",
    ]);
  });

  it("retries a zero-byte starter upload only in a matching draft", async () => {
    const service = draft({ starter: "empty" });
    await service.run();

    expect(service.changes).toStrictEqual([
      "clear",
      ...targets.map(archiveName),
      "install.sh",
      sums,
      "published",
    ]);
  });

  it.each(["partial", "duplicate", "published"] as const)(
    "leaves %s starter uploads alone",
    async (starter) => {
      const service = draft({ starter });

      await expect(service.run()).rejects.toThrow(interruptedDraft[starter]);
      expect(service.changes).toStrictEqual([]);
    }
  );

  it.each(["completed", "replaced", "published"] as const)(
    "preserves a starter upload if the draft is %s during authorization",
    async (changed) => {
      const service = draft({ starter: "empty", changed });

      await expect(service.run()).rejects.toThrow(changedDraft[changed]);
      expect(service.changes).toStrictEqual([]);
    }
  );

  it.each(["files", "body", "target", "published"] as const)(
    "checks the completed draft before promotion when %s changed",
    async (changed) => {
      const service = draft({ changed });

      await expect(service.run()).rejects.toThrow(changedDraft[changed]);
      expect(service.changes).not.toContain("published");
    }
  );

  it("checks main again after clearing an interrupted upload and before promotion", async () => {
    const clean = draft({ starter: "empty", advanceOnRead: true });

    await expect(clean.run()).rejects.toThrow("main advanced");
    expect(clean.changes).toStrictEqual(["clear"]);

    const final = draft({ advanceOnRead: true });

    await expect(final.run()).rejects.toThrow("main advanced");
    expect(final.changes).not.toContain("published");
  });

  it("stops on a changed tag or mismatched asset digest", async () => {
    const stale = draft({ wrongTag: true });

    await expect(stale.run()).rejects.toThrow("different commit");
    expect(stale.changes).toStrictEqual([]);

    const invalid = draft({ wrongBytes: true });

    await expect(invalid.run()).rejects.toThrow(
      "Expected values to be strictly equal"
    );
    expect(invalid.changes).not.toContain("published");
  });

  it("verifies all public download bytes before announcing an installation", async () => {
    const files = payload();
    const current = "1.2.3";

    const get = (url: string) => {
      const data = download(files, current, url);

      return data === undefined
        ? notFound()
        : new Response(new Uint8Array(data));
    };

    const expected = payload();

    const list = expected.get(sums);

    if (!list) {
      throw new Error("Missing release checksums");
    }

    await expect(verifyPublic(get, current, expected)).resolves.toBe(
      digest(list)
    );

    const altered = new Map(expected);
    altered.set(sums, Buffer.from("different"));

    await expect(verifyPublic(get, current, altered)).rejects.toThrow(
      "built archives"
    );

    const [file] = targets;
    files.set(archiveName(file), Buffer.from("changed"));

    await expect(verifyPublic(get, current, expected)).rejects.toThrow(
      "checksums differ"
    );

    files.delete(archiveName(file));

    await expect(verifyPublic(get, current, expected)).rejects.toThrow(
      "Missing public download"
    );
  });
});
