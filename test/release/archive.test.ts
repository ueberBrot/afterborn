import { AssertionError } from "node:assert/strict";
import { chmodSync, symlinkSync, writeFileSync } from "node:fs";
import path from "node:path";

import { create } from "tar";
import { expect } from "vite-plus/test";

import {
  platformTarget,
  targets,
} from "../../packages/afterborn/src/targets.ts";
import { prepare } from "../../scripts/openssl.ts";
import {
  checkMachine,
  host,
  program,
  read,
  readArchive,
  revision,
  version,
} from "../../scripts/release/archive.ts";
import { manifestFor } from "../../scripts/release/pack.ts";
import { AFTERBORN } from "../support/build-afterborn.ts";
import { test } from "../support/world.ts";

test("release provenance follows the checkout and rejects a stale workflow SHA", ({
  world,
}) => {
  const { root, git } = world;
  git(root, "init", "-b", "main");
  git(root, "commit", "--allow-empty", "-m", "first");
  const initial = git(root, "rev-parse", "HEAD");

  expect(revision(root, initial)).toBe(initial);

  git(root, "commit", "--allow-empty", "-m", "second");

  expect(() => revision(root, initial)).toThrow("GITHUB_SHA");

  const next = git(root, "rev-parse", "HEAD");

  expect(revision(root, next)).toBe(next);
});

test("reuses a verified TLS build across repeated packaging checks", async () => {
  await prepare(false);

  await expect(prepare(false)).resolves.toBeUndefined();
});

test("accepts only files on the release list, once and with the specified mode", async ({
  world,
}) => {
  const cwd = world.root;
  const file = path.join(cwd, "sample.tgz");
  const binary = path.join(cwd, program);
  const link = "alias";
  const legal = "LICENSE";
  writeFileSync(binary, "sample");
  chmodSync(binary, 0o755);
  writeFileSync(path.join(cwd, legal), "ISC");
  symlinkSync(binary, path.join(cwd, link));

  const load = async (paths: string[], wanted = [program]) => {
    await create(
      { file, cwd, gzip: true, portable: true, noDirRecurse: true },
      paths
    );

    return await readArchive(read(file), wanted, [program]);
  };

  await expect(load([program])).resolves.toStrictEqual(
    new Map([[program, Buffer.from("sample")]])
  );
  await expect(load([program, legal])).rejects.toThrow("Unexpected entry");
  await expect(load([program, program])).rejects.toThrow(
    "Repeated release entry"
  );
  await expect(load([link], [link])).rejects.toThrow("regular file");
  await expect(load([program], [program, legal])).rejects.toThrow("inventory");

  chmodSync(binary, 0o644);

  await expect(load([program])).rejects.toThrow("Invalid mode");
});

test("uses a single release version and machine-specific binaries", () => {
  const manifest = manifestFor();

  if (!("optionalDependencies" in manifest)) {
    throw new TypeError("missing wrapper");
  }

  expect(manifest.files).toStrictEqual([
    "dist/command.js",
    "schemas/v1.json",
    "LICENSE",
  ]);
  expect(manifest.bin).toStrictEqual({ afterborn: "./dist/command.js" });

  for (const field of [
    "dependencies",
    "devDependencies",
    "main",
    "scripts",
    "types",
    "exports",
  ]) {
    expect(manifest).not.toHaveProperty(field);
  }

  expect(manifest.optionalDependencies).toStrictEqual(
    Object.fromEntries(targets.map((t) => [t.package, version]))
  );

  const executable = read(AFTERBORN);
  checkMachine(host(), executable);
  const foreign = targets.filter((t) => t.id !== host().id);

  expect(foreign.every((t) => manifestFor(t).version === version)).toBeTruthy();

  for (const other of foreign) {
    expect(() => {
      checkMachine(other, executable);
    }).toThrow(AssertionError);
  }
});

test("the installed target matrix rejects unavailable platforms, old macOS and incompatible libc", () => {
  for (const target of targets) {
    const system = {
      platform: target.platform,
      arch: target.arch,
      release: target.platform === "darwin" ? "24.0.0" : "6.8.0-31-generic",
      glibc: target.platform === "darwin" ? "" : "2.34",
    };

    expect(platformTarget(system)).toStrictEqual(target);
    expect(
      platformTarget(
        target.platform === "darwin"
          ? { ...system, release: "23.7.0" }
          : { ...system, glibc: "2.33" }
      )
    ).toBeUndefined();
  }

  for (const [platform, arch] of [
    ["windows", "arm64"],
    ["darwin", "x64"],
    ["linux", "x64"],
  ] as const) {
    expect(
      platformTarget({ platform, arch, glibc: "", release: "26.0" })
    ).toBeUndefined();
  }
});
