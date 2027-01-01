import assert from "node:assert/strict";
import path from "node:path";
import process from "node:process";
import { setTimeout as delay } from "node:timers/promises";

import { z } from "zod";

import { targets } from "../../packages/afterborn/src/targets.ts";
import {
  archiveName,
  archives,
  digest,
  installer,
  read,
  revision,
  root,
  version,
} from "./archive.ts";
import {
  compareVersions,
  decision,
  github,
  repository,
  requireMain,
} from "./intent.ts";
import { checkBuilds } from "./pack.ts";

const tag = `v${version}`;
const checksums = "SHA256SUMS.txt";
const uploads = `https://uploads.github.com/repos/${repository}`;

const asset = z.object({
  name: z.string(),
  state: z.literal("uploaded"),
  digest: z.string(),
});

const emptyAsset = z.object({
  id: z.number().int().positive(),
  name: z.string(),
  state: z.literal("starter"),
  size: z.literal(0),
  digest: z.null(),
});

const release = z.object({
  id: z.number().int().positive(),
  tag_name: z.string(),
  target_commitish: z.string(),
  draft: z.boolean(),
  prerelease: z.boolean(),
  body: z.string().nullable(),
  assets: z.array(z.discriminatedUnion("state", [asset, emptyAsset])),
});

export const publishedRelease = release
  .pick({ id: true, tag_name: true, assets: true })
  .extend({
    draft: z.literal(false),
    prerelease: z.literal(false),
  });

const ref = z.object({
  object: z.object({ sha: z.string(), type: z.literal("commit") }),
});

type Request = (
  url: string,
  init?: RequestInit
) => Promise<Response> | Response;

type Assets = Map<string, Buffer>;

const readAssets = async () => {
  const inputs = await checkBuilds(revision());

  const script = read(path.join(archives, installer));
  assert.deepEqual(
    script,
    read(path.join(root, installer)),
    "The installer differs from this checkout."
  );

  const expected = [
    ...inputs.map(({ meta }) => `${meta.sha256}  ${meta.archive}\n`),
    `${digest(script)}  ${installer}\n`,
  ].join("");

  const text = read(path.join(archives, checksums));
  assert.equal(text.toString(), expected, "The native checksum list is stale.");

  const files: Assets = new Map([
    [checksums, text],
    [installer, script],
  ]);

  for (const { meta } of inputs) {
    const bytes = read(path.join(archives, meta.archive));
    assert.equal(digest(bytes), meta.sha256);
    files.set(meta.archive, bytes);
  }

  return files;
};

const responseData = async (response: Response) => {
  assert.ok(response.ok, `GitHub request failed (HTTP ${response.status}).`);

  return await response.text();
};

export const tagCommit = async (send: Request, name: string) => {
  const result = await send(`${github}/git/ref/tags/${name}`);

  if (result.status === 404) {
    return null;
  }

  const remote = ref.parse(JSON.parse(await responseData(result)));

  return remote.object.sha;
};

const checkedTag = async (send: Request, commit: string) => {
  const actual = await tagCommit(send, tag);

  if (actual === null) {
    return false;
  }

  assert.equal(actual, commit, "This tag points to a different commit.");

  return true;
};

const latestTag = async (send: Request) => {
  const result = await send(`${github}/releases/latest`, {
    headers: { "Cache-Control": "no-cache" },
  });

  if (result.status === 404) {
    return null;
  }

  const latest = z
    .object({ tag_name: z.string() })
    .parse(JSON.parse(await responseData(result)));

  assert.ok(
    compareVersions(latest.tag_name.replace(/^v/u, ""), version) <= 0,
    "A newer release exists."
  );

  return latest.tag_name;
};

export const checkTarget = async (send: Request, commit = revision()) => {
  await checkedTag(send, commit);
  await latestTag(send);
};

const waitForLatest = async (
  send: Request,
  pause: () => Promise<void>,
  attempts = 6
): Promise<void> => {
  if ((await latestTag(send)) === tag) {
    return;
  }

  assert.ok(
    attempts > 1,
    `Timed out waiting for ${tag} to become the latest release.`
  );
  await pause();
  await waitForLatest(send, pause, attempts - 1);
};

const json = async (
  send: Request,
  route: string,
  method: string,
  data: Record<string, string | boolean>
) => {
  const response = await send(`${github}/releases${route}`, {
    method,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(data),
  });

  return release.parse(JSON.parse(await responseData(response)));
};

type Release = z.infer<typeof release>;

const inspectAssets = (rows: Release["assets"], files: Assets) => {
  const missing = new Map(files);
  const remaining = new Map(files);
  const partial: z.infer<typeof emptyAsset>[] = [];

  for (const entry of rows) {
    const input = remaining.get(entry.name);
    remaining.delete(entry.name);
    assert.ok(input !== undefined, `Unexpected release asset ${entry.name}.`);

    if (entry.state === "starter") {
      partial.push(entry);
      continue;
    }

    assert.equal(
      entry.digest,
      `sha256:${digest(input)}`,
      `Existing release asset differs: ${entry.name}.`
    );
    missing.delete(entry.name);
  }

  return { partial, missing };
};

const checkIdentity = (item: Release, commit: string, notes: string) => {
  assert.equal(item.target_commitish, commit);
  assert.equal(item.tag_name, tag);
  assert.equal(item.prerelease, false);
  assert.equal(item.body?.trim(), notes);
};

const requireComplete = (item: Pick<Release, "assets">, files: Assets) => {
  const { missing } = inspectAssets(item.assets, files);
  assert.equal(
    missing.size,
    0,
    "Cannot promote a release with missing or unfinished assets."
  );
};

const readDraft = async (
  send: Request,
  id: number,
  commit: string,
  notes: string
) => {
  const fresh = await send(`${github}/releases/${id}`);
  const draft = release.parse(JSON.parse(await responseData(fresh)));
  checkIdentity(draft, commit, notes);
  assert.equal(draft.id, id);
  assert.equal(draft.draft, true);

  return draft;
};

const discardEmpty = async (send: Request, id: number) => {
  const result = await send(`${github}/releases/assets/${id}`, {
    method: "DELETE",
  });

  assert.equal(
    result.status,
    204,
    "Could not clear an empty interrupted draft upload."
  );
};

export const syncRelease = async (
  send: Request,
  files: Assets,
  notes: string,
  guard: () => Promise<void>,
  commit = revision(),
  pause = async () => {
    await delay(5000);
  }
) => {
  await guard();
  await checkTarget(send, commit);
  const list = await send(`${github}/releases?per_page=100`);

  const matches = z
    .array(z.object({ tag_name: z.string() }).loose())
    .parse(JSON.parse(await responseData(list)))
    .filter((item) => item.tag_name === tag);

  assert.ok(matches.length <= 1, `Ambiguous draft for ${tag}.`);

  if (matches.length === 0) {
    await guard();
  }

  const item =
    matches.length === 0
      ? await json(send, "", "POST", {
          tag_name: tag,
          target_commitish: commit,
          draft: true,
          prerelease: false,
          name: tag,
          body: notes,
        })
      : release.parse(matches[0]);

  checkIdentity(item, commit, notes);

  if (item.draft) {
    const refresh = async () => await readDraft(send, item.id, commit, notes);
    const { partial } = inspectAssets(item.assets, files);

    const clean = async (
      index: number
    ): Promise<ReturnType<typeof inspectAssets>> => {
      const entry = partial[index];

      if (entry === undefined) {
        const current = partial.length === 0 ? item : await refresh();
        const known = inspectAssets(current.assets, files);
        assert.equal(
          known.partial.length,
          0,
          "Another upload started. Inspect the draft and retry."
        );

        return known;
      }

      await guard();
      const active = await refresh();
      const current = inspectAssets(active.assets, files);
      assert.deepEqual(
        current.partial.find((row) => row.name === entry.name),
        entry,
        "Draft upload changed. Inspect the draft and retry."
      );
      await discardEmpty(send, entry.id);

      return await clean(index + 1);
    };

    const { missing } = await clean(0);
    await guard();
    await Promise.all(
      [...missing].map(async ([name, value]) => {
        const result = await send(
          `${uploads}/releases/${item.id}/assets?name=${encodeURIComponent(name)}`,
          {
            method: "POST",
            headers: { "Content-Type": "application/octet-stream" },
            body: new Uint8Array(value),
          }
        );

        const stored = asset.parse(JSON.parse(await responseData(result)));
        assert.equal(stored.name, name);
        assert.equal(stored.digest, `sha256:${digest(value)}`);
      })
    );
    await guard();
    await checkTarget(send, commit);

    requireComplete(await refresh(), files);
    await guard();

    const final = await json(send, `/${item.id}`, "PATCH", {
      draft: false,
      make_latest: "true",
    });

    assert.equal(final.draft, false);
    checkIdentity(final, commit, notes);
    requireComplete(final, files);
  } else {
    requireComplete(item, files);
  }

  assert.ok(await checkedTag(send, commit), "The release tag is missing.");
  await waitForLatest(send, pause);
};

export const verifyPublic = async (
  send: Request,
  current: string,
  expected: Assets | Pick<Release, "assets">
) => {
  const downloads: Assets = new Map();
  const base = `https://github.com/${repository}/releases/download/v${current}`;

  const get = async (name: string) => {
    const result = await send(`${base}/${name}`);
    assert.ok(result.ok, `Missing public download for ${name}.`);
    const bytes = Buffer.from(await result.arrayBuffer());

    downloads.set(name, bytes);

    return bytes;
  };

  const sums = await get(checksums);

  const rows = await Promise.all(
    [...targets.map(archiveName), installer].map(
      async (name) => `${digest(await get(name))}  ${name}\n`
    )
  );

  assert.equal(sums.toString(), rows.join(""), "Published checksums differ.");

  if (expected instanceof Map) {
    assert.deepEqual(
      downloads,
      expected,
      "Published downloads differ from the built archives."
    );
  } else {
    requireComplete(expected, downloads);
    assert.deepEqual(
      downloads.get(installer),
      read(path.join(root, installer)),
      "Published installer differs from this checkout."
    );
  }

  return digest(sums);
};

if (import.meta.main) {
  const assets = await readAssets();

  if (process.argv[2] === "publish") {
    const result = decision();
    assert.equal(
      result.next,
      "release",
      "Only version commits can produce a release."
    );
    const token = z.string().min(1).parse(process.env.GH_TOKEN);

    const send: Request = async (url, init = {}) => {
      const headers = new Headers(init.headers);
      headers.set("Authorization", `Bearer ${token}`);
      headers.set("Accept", "application/vnd.github+json");

      return await fetch(url, {
        ...init,
        headers,
        redirect: "error",
        signal: AbortSignal.timeout(90_000),
      });
    };

    await syncRelease(send, assets, result.notes, requireMain);
    await verifyPublic(
      async (url) => await fetch(url, { signal: AbortSignal.timeout(90_000) }),
      version,
      assets
    );
  }

  process.stdout.write(`Verified ${assets.size} release assets for ${tag}.\n`);
}
