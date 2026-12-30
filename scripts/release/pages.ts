import assert from "node:assert/strict";
import { appendFileSync } from "node:fs";
import path from "node:path";

import { z } from "zod";

import { digest, read, revision, root, version } from "./archive.ts";
import { publishedRelease, tagCommit, verifyPublic } from "./github.ts";
import { github, repository } from "./intent.ts";
import { verifyPublishedPackages } from "./registry.ts";

type Download = (url: string) => Response | Promise<Response>;

const settings = z.object({
  GITHUB_ACTIONS: z.literal("true"),
  GITHUB_EVENT_NAME: z.literal("workflow_dispatch"),
  GITHUB_REF: z.literal("refs/heads/main"),
  GITHUB_REF_PROTECTED: z.literal("true"),
  GITHUB_REPOSITORY: z.literal(repository),
  GITHUB_SHA: z.string().regex(/^[a-f0-9]{40}$/u),
});

const availableRelease = async (
  environment: NodeJS.ProcessEnv,
  current: string,
  head: string,
  request: Download
) => {
  const trigger = settings.parse(environment);
  assert.equal(
    trigger.GITHUB_SHA,
    head,
    "The checked out commit does not match the requested site build."
  );

  if (
    environment.AFTERBORN_PAGES !== "enabled" ||
    environment.HAS_PAGES !== "true" ||
    current === "0.0.0"
  ) {
    return null;
  }

  const response = await request(`${github}/releases/latest`);

  if (response.status === 404) {
    return null;
  }

  assert.ok(
    response.ok,
    `Cannot check the latest release (HTTP ${response.status}).`
  );
  const release = publishedRelease.parse(await response.json());
  const tag = `v${current}`;
  assert.equal(
    release.tag_name,
    tag,
    "The latest release differs from the checked out version."
  );

  const commit = await tagCommit(request, tag);
  assert.ok(
    commit !== null && /^[a-f0-9]{40}$/u.test(commit),
    "The published tag must point to a commit."
  );

  const installer = await request(
    `https://raw.githubusercontent.com/${repository}/${tag}/install.sh`
  );

  assert.ok(installer.ok, "The tagged installer could not be read.");
  const script = Buffer.from(await installer.arrayBuffer());
  assert.deepEqual(
    script,
    read(path.join(root, "install.sh")),
    "The tagged installer differs from this checkout."
  );
  const checksums = await verifyPublic(request, current, release);
  const packages = await verifyPublishedPackages(request, current);
  const main = await request(`${github}/git/ref/heads/main`);
  assert.ok(main.ok, "Could not verify the current main branch.");

  const tip = z
    .object({ object: z.object({ sha: z.string() }) })
    .parse(await main.json());

  assert.equal(tip.object.sha, head, "A newer commit is already on main.");

  const identity = digest(
    Buffer.from(
      JSON.stringify({
        release: release.id,
        installer: digest(script),
        head,
        tag,
        commit,
        checksums,
        packages,
      })
    )
  );

  return { version: current, identity };
};

export const pagesRelease = async (
  environment: NodeJS.ProcessEnv,
  current: string,
  head: string,
  request: Download
) => {
  const ready = await availableRelease(environment, current, head, request);

  if (
    environment.DEPLOY_VERSION !== undefined ||
    environment.DEPLOY_IDENTITY !== undefined
  ) {
    assert.ok(
      ready && ready.version === environment.DEPLOY_VERSION,
      "The downloads for the built site are no longer available."
    );
    assert.equal(
      ready.identity,
      environment.DEPLOY_IDENTITY,
      "The release, tag or downloads changed after the site build."
    );
  }

  return ready;
};

if (import.meta.main) {
  const ready = await pagesRelease(
    process.env,
    version,
    revision(),
    async (url) =>
      await fetch(url, {
        headers: { "Cache-Control": "no-cache" },
        signal: AbortSignal.timeout(45_000),
      })
  );

  if (ready === null) {
    process.stdout.write(
      "Build the source guide only. Deployment needs Pages, an enabled repository and an available release.\n"
    );
  } else {
    appendFileSync(
      z.string().min(1).parse(process.env.GITHUB_OUTPUT),
      `version=${ready.version}\nidentity=${ready.identity}\n`
    );
  }
}
