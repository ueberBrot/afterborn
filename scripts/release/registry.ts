import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { hash } from "node:crypto";
import path from "node:path";
import process from "node:process";
import { setTimeout as delay } from "node:timers/promises";

import { z } from "zod";

import { targets } from "../../packages/afterborn/src/targets.ts";
import { packed, product, read, version } from "./archive.ts";
import { checkTarget } from "./github.ts";
import { compareVersions, decision, requireMain } from "./intent.ts";
import { packageNames, tarball, verifyBundles } from "./pack.ts";

const registry = "https://registry.npmjs.org";

const integrity = (bytes: Uint8Array) =>
  `sha512-${hash("sha512", bytes, "base64")}`;

export interface Artifact {
  name: string;
  version: string;
  file: string;
  integrity: string;
}

const metadata = z.object({
  name: z.string(),
  "dist-tags": z.object({ latest: z.string().optional() }),
  versions: z.record(
    z.string(),
    z.object({
      name: z.string(),
      version: z.string(),
      dist: z.object({ integrity: z.string(), tarball: z.string() }),
      bin: z.unknown().optional(),
      optionalDependencies: z.unknown().optional(),
    })
  ),
});

const launcher = z.object({
  bin: z.strictObject({
    afterborn: z.enum(["dist/command.js", "./dist/command.js"]),
  }),
  optionalDependencies: z.record(z.string(), z.string()),
});

type Read = (url: string) => Response | Promise<Response>;

const availability = async (
  artifact: Artifact | { name: string; version: string; integrity: null },
  request: Read
) => {
  const name = artifact.name.replace("/", "%2f");
  const info = await request(`${registry}/${name}`);

  if (info.status === 404) {
    return { state: "absent" } as const;
  }

  assert.ok(info.ok, `Cannot check ${artifact.name} (HTTP ${info.status}).`);
  const body = metadata.parse(await info.json());
  assert.equal(body.name, artifact.name);
  const { latest } = body["dist-tags"];

  if (latest !== undefined) {
    assert.ok(
      compareVersions(latest, artifact.version) <= 0,
      `${artifact.name} already has a newer version.`
    );
  }

  const target = body.versions[artifact.version];

  if (target === undefined) {
    return {
      state: latest === artifact.version ? "pending" : "absent",
    } as const;
  }

  assert.equal(target.name, artifact.name);
  assert.equal(target.version, artifact.version);

  if (artifact.name === product) {
    const cli = launcher.parse(target);

    const platforms = Object.fromEntries(
      targets.map((item) => [item.package, artifact.version])
    );

    assert.deepEqual(
      cli.optionalDependencies,
      platforms,
      "The launcher must depend on every native package at the same version."
    );
  }

  if (artifact.integrity !== null) {
    assert.equal(
      target.dist.integrity,
      artifact.integrity,
      `Published bytes differ for ${artifact.name}. Do not replace a published version.`
    );
  }

  assert.equal(new URL(target.dist.tarball).origin, registry);
  const bytes = await request(target.dist.tarball);

  if (bytes.status === 404) {
    return { state: "pending" } as const;
  }

  assert.ok(
    bytes.ok,
    `Cannot check the published tarball for ${artifact.name}.`
  );
  assert.equal(
    integrity(new Uint8Array(await bytes.arrayBuffer())),
    target.dist.integrity,
    `Published tarball checksum mismatch for ${artifact.name}.`
  );

  if (artifact.name === product && latest !== artifact.version) {
    return { state: "pending" } as const;
  }

  return { state: "ready", integrity: target.dist.integrity } as const;
};

export const verifyPublishedPackages = async (request: Read, current: string) =>
  await Promise.all(
    packageNames.map(async (name) => {
      const checked = await availability(
        { name, version: current, integrity: null },
        request
      );

      assert.equal(
        checked.state,
        "ready",
        `${name}@${current} is not available for installation.`
      );

      return { name, integrity: checked.integrity };
    })
  );

export interface Publication {
  guard: () => Promise<void>;
  read: Read;
  publish: (pkg: Artifact) => Promise<void> | void;
  pause: () => Promise<void>;
  attempts: number;
}

export const publishPackages = async (
  artifacts: Artifact[],
  operations: Publication
) => {
  assert.deepEqual(
    artifacts.map((item) => item.name),
    packageNames,
    "Publish all platform packages before the launcher."
  );
  const versions = new Set(artifacts.map((item) => item.version));
  assert.equal(versions.size, 1);
  assert.ok(
    !versions.has("0.0.0"),
    "The development version cannot be published."
  );

  const check = async (pkg: Artifact) => {
    const { state } = await availability(pkg, operations.read);

    return state;
  };

  const waitFor = async (pkg: Artifact, left: number): Promise<void> => {
    if ((await check(pkg)) === "ready") {
      return;
    }

    assert.ok(
      left > 1,
      `Timed out waiting for ${pkg.name}. Recheck npm and retry this job.`
    );
    await operations.pause();
    await waitFor(pkg, left - 1);
  };

  const known = new Set<string>();

  const preflight = async (left: number): Promise<void> => {
    const states = await Promise.all(artifacts.map(check));

    const waiting = artifacts.filter((item, index) => {
      const state = states[index];

      if (state !== "absent") {
        known.add(item.name);
      }

      return state !== "ready" && known.has(item.name);
    });

    if (waiting.length > 0) {
      assert.ok(
        left > 1,
        `Timed out waiting for ${waiting.map((item) => item.name).join(", ")}. Recheck npm and retry this job.`
      );
      await operations.pause();
      await preflight(left - 1);
    }
  };

  await preflight(operations.attempts);

  const releaseAt = async (index: number): Promise<void> => {
    const item = artifacts[index];

    if (!item) {
      return;
    }

    if (item.name === product) {
      const platforms = await Promise.all(artifacts.slice(0, -1).map(check));
      assert.ok(
        platforms.every((state) => state === "ready"),
        "A required platform package is not available."
      );
    }

    if (!known.has(item.name) && (await check(item)) === "absent") {
      await operations.guard();
      await operations.publish(item);
    }

    if (!known.has(item.name) || item.name === product) {
      await waitFor(item, operations.attempts);
    }

    await releaseAt(index + 1);
  };

  await releaseAt(0);
};

const packageArtifacts = () => {
  const sums = z.string().min(1).parse(process.env.PACKAGE_CHECKSUMS);
  verifyBundles(packed, sums);

  return packageNames.map((name) => {
    const file = path.join(packed, tarball(name));

    return { file, name, version, integrity: integrity(read(file)) };
  });
};

const publish = (artifact: Artifact) => {
  assert.equal(integrity(read(artifact.file)), artifact.integrity);
  execFileSync(
    "npm",
    [
      "publish",
      artifact.file,
      "--ignore-scripts",
      "--access",
      "public",
      "--provenance",
      "--registry",
      registry,
    ],
    { stdio: "inherit", timeout: 180_000 }
  );
};

if (import.meta.main) {
  const files = packageArtifacts();

  if (process.argv[2] === "publish") {
    assert.equal(decision().next, "release", "This is not a version commit.");

    const npm = execFileSync("npm", ["--version"], {
      encoding: "utf-8",
    }).trim();

    assert.ok(compareVersions(npm, "11.5.1") >= 0);
    await requireMain();
    await checkTarget(
      async (url) =>
        await fetch(url, {
          redirect: "error",
          signal: AbortSignal.timeout(20_000),
        })
    );
    await publishPackages(files, {
      publish,
      guard: requireMain,
      pause: async () => {
        await delay(10_000);
      },
      attempts: 60,
      read: async (url) =>
        await fetch(url, {
          redirect: "error",
          signal: AbortSignal.timeout(30_000),
          headers: { "Cache-Control": "no-cache" },
        }),
    });
  }

  process.stdout.write(
    files
      .map((item) => `${item.name}@${item.version} ${item.integrity}\n`)
      .join("")
  );
}
