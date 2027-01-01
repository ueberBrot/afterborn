import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  appendFileSync,
  mkdirSync,
  mkdtempDisposableSync,
  readdirSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import process from "node:process";

import { z } from "zod";

import { targets } from "../../packages/afterborn/src/targets.ts";
import {
  archives,
  checkedArchive,
  digest,
  fileDigest,
  installer,
  materialize,
  packed,
  product,
  program,
  read,
  readArchive,
  revision,
  root,
  version,
} from "./archive.ts";
import type { Target } from "./archive.ts";

const license = "LICENSE";
const descriptor = "package.json";
const command = "dist/command.js";
const schema = "schemas/v1.json";
const wrapper = path.join(root, "packages", program);
const sums = "SHA256SUMS.txt";

const specified = z.strictObject({
  name: z.string(),
  version: z.literal(version),
  private: z.literal(true),
  license: z.literal("ISC"),
  repository: z.strictObject({
    type: z.literal("git"),
    url: z.literal("git+https://github.com/ueberBrot/afterborn.git"),
    directory: z.string(),
  }),
  homepage: z.literal("https://github.com/ueberBrot/afterborn#readme"),
  description: z.string().min(1),
  files: z.array(z.string()),
});

const native = specified.extend({
  os: z.array(z.string()),
  cpu: z.array(z.string()),
  libc: z.array(z.string()).optional(),
});

const launcher = specified.extend({
  bin: z.strictObject({ afterborn: z.literal("./dist/command.js") }),
  type: z.literal("module"),
  engines: z.strictObject({ node: z.string() }),
  optionalDependencies: z.record(z.string(), z.literal("workspace:*")),
  devDependencies: z.record(z.string(), z.string()),
});

const metadata = (name: string) => {
  const directory = `packages/${name.slice(name.indexOf("/") + 1)}`;
  const raw = read(path.join(root, directory, descriptor));

  const manifest = (name === product ? launcher : native).parse(
    JSON.parse(raw.toString())
  );

  assert.equal(manifest.name, name);
  assert.equal(manifest.repository.directory, directory);

  return manifest;
};

export const manifestFor = (target?: Target) => {
  const name = target?.package ?? product;
  const manifest = metadata(name);
  const { private: privateOnly, ...release } = manifest;
  assert.ok(privateOnly);

  if ("os" in release && target !== undefined) {
    assert.deepEqual(release.os, [target.platform]);
    assert.deepEqual(release.cpu, [target.arch]);
    assert.deepEqual(
      release.libc,
      target.platform === "linux" ? ["glibc"] : undefined
    );
    assert.deepEqual(release.files, [program, license, "licenses"]);

    return release;
  }

  assert.ok("bin" in release);
  assert.equal(target, undefined);
  const { devDependencies, ...cli } = release;
  assert.ok(Object.hasOwn(devDependencies, "vite-plus"));
  assert.deepEqual(cli.files.toSorted(), [license, command, schema]);
  const platforms = targets.map((t) => t.package);
  assert.deepEqual(
    Object.keys(cli.optionalDependencies).toSorted(),
    platforms.toSorted()
  );

  return {
    ...cli,
    optionalDependencies: Object.fromEntries(
      platforms.map((p) => [p, version])
    ),
  };
};

export const tarball = (name: string) =>
  `${name.slice(1).replace("/", "-")}-${version}.tgz`;

const launcherFiles = () => {
  execFileSync(path.join(root, "node_modules/.bin/vp"), ["pack"], {
    cwd: wrapper,
    stdio: ["ignore", "ignore", "inherit"],
  });

  const entry = read(path.join(wrapper, command));
  assert.ok(entry.toString().startsWith("#!/usr/bin/env node\n"));

  return new Map([
    [license, read(path.join(root, license))],
    ["README.md", read(path.join(wrapper, "README.md"))],
    [command, entry],
    [schema, read(path.join(wrapper, schema))],
  ]);
};

const prefix = (name: string) => `package/${name}`;

const pack = async (input: Map<string, Buffer>, target?: Target) => {
  const manifest = manifestFor(target);
  const files = new Map(input);
  files.set(descriptor, Buffer.from(`${JSON.stringify(manifest, null, 2)}\n`));

  using stage = mkdtempDisposableSync(
    path.join(tmpdir(), "afterborn-package-")
  );

  materialize(stage.path, files);
  const filename = tarball(manifest.name);
  const file = path.join(packed, filename);
  execFileSync(
    "bun",
    ["pm", "pack", "--ignore-scripts", "--quiet", "--filename", file],
    { cwd: stage.path }
  );
  const bytes = read(file);

  const archived = await readArchive(bytes, [...files.keys()].map(prefix), [
    prefix(target === undefined ? command : program),
  ]);

  for (const [name, contents] of files) {
    assert.deepEqual(
      archived.get(prefix(name)),
      contents,
      `Bun changed ${name} in ${filename}.`
    );
  }

  return `${digest(bytes)}  ${filename}`;
};

export const packageNames = [...targets.map((t) => t.package), product];

export const verifyBundles = (directory: string, expected: string) => {
  const names = packageNames.map(tarball).toSorted();
  assert.deepEqual(readdirSync(directory).toSorted(), names);

  const actual = names
    .map((file) => `${fileDigest(path.join(directory, file))}  ${file}`)
    .join("\n");

  assert.equal(
    actual,
    expected.trim(),
    "The npm package checksums do not match the build."
  );
};

export const checkBuilds = async (commit: string) => {
  const text = process.env.ARCHIVE_DIGESTS;

  if (text === undefined) {
    assert.notEqual(
      process.env.GITHUB_ACTIONS,
      "true",
      "Set ARCHIVE_DIGESTS from the build jobs."
    );

    return await Promise.all(
      targets.map(async (target) => await checkedArchive(target, commit))
    );
  }

  const expected = z
    .record(
      z.enum(targets.map((t) => t.id)),
      z.string().regex(/^[a-f0-9]{64}$/u)
    )
    .parse(JSON.parse(text));

  return await Promise.all(
    targets.map(
      async (target) =>
        await checkedArchive(target, commit, expected[target.id])
    )
  );
};

const packageAll = async () => {
  const commit = revision();
  const builds = await checkBuilds(commit);

  mkdirSync(packed, { recursive: true });

  const nativeSums = builds.map(
    ({ meta }) => `${meta.sha256}  ${meta.archive}`
  );

  const script = read(path.join(root, installer));
  nativeSums.push(`${digest(script)}  ${installer}`);

  const packageSums = await Promise.all([
    ...builds.map(async ({ files }, index) => {
      const target = targets[index];
      assert.ok(target);

      return await pack(files, target);
    }),
    pack(launcherFiles()),
  ]);

  const checksums = packageSums
    .toSorted((a, b) => a.slice(66).localeCompare(b.slice(66)))
    .join("\n");

  verifyBundles(packed, checksums);
  writeFileSync(path.join(archives, installer), script);
  writeFileSync(path.join(archives, sums), `${nativeSums.join("\n")}\n`);

  if (process.env.GITHUB_OUTPUT !== undefined) {
    appendFileSync(
      process.env.GITHUB_OUTPUT,
      `attempt=${process.env.GITHUB_RUN_ATTEMPT}\nchecksums<<END\n${checksums}\nEND\n`
    );
  }

  process.stdout.write(`${checksums}\n`);
};

if (import.meta.main) {
  await packageAll();
}
