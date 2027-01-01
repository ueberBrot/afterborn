import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { hash } from "node:crypto";
import {
  appendFileSync,
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempDisposableSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import process from "node:process";

import { create, entries } from "tar";
import { z } from "zod";

import { targets } from "../../packages/afterborn/src/targets.ts";
import { inspect, libraryDir, prepare } from "../openssl.ts";

export type Target = (typeof targets)[number];

export const product = "@ueberbrot/afterborn";
export const root = path.resolve(import.meta.dirname, "../..");
export const archives = path.join(root, "archives");
export const program = "afterborn";
export const installer = "install.sh";
const maxBytes = 64 * 1024 * 1024;

export const read = (file: string) => {
  const info = lstatSync(file);
  assert.ok(info.isFile(), `Expected a regular release file at ${file}.`);
  assert.ok(info.size > 0, `Empty release file at ${file}.`);
  assert.ok(
    info.size <= maxBytes,
    `Expected a regular release file of at most 64 MiB at ${file}`
  );

  return readFileSync(file);
};

export const digest = (bytes: Uint8Array) => hash("sha256", bytes);
export const fileDigest = (file: string) => digest(read(file));

export const writeJson = (file: string, data: z.core.util.JSONType) => {
  writeFileSync(file, `${JSON.stringify(data, null, 2)}\n`);
};

export const { version } = z
  .object({ version: z.string().regex(/^\d+\.\d+\.\d+$/u) })
  .parse(JSON.parse(read(path.join(root, "package.json")).toString()));

export const packed = path.join(root, "packed", version);

export const revision = (cwd = root, expected = process.env.GITHUB_SHA) => {
  const head = z
    .string()
    .regex(/^[\da-f]{40}(?:[\da-f]{24})?$/u)
    .parse(
      execFileSync("git", ["rev-parse", "--verify", "HEAD^{commit}"], {
        encoding: "utf-8",
        cwd,
      }).trim()
    );

  if (expected !== undefined) {
    assert.equal(
      head,
      expected,
      "The checked out commit differs from GITHUB_SHA."
    );
  }

  return head;
};

export const host = () => {
  const match = targets.find(
    (t) => t.platform === process.platform && t.arch === process.arch
  );

  assert.ok(
    match,
    `No native archive target for ${process.platform}-${process.arch}.`
  );

  return match;
};

export const archiveName = (t: Target) => `afterborn-${t.id}.tar.gz`;

const legal = [
  "LICENSE",
  "licenses/blood/LICENSE",
  "licenses/blood/THIRD-PARTY-NOTICES.md",
  "licenses/blood/UNICODE-LICENSE.txt",
  "licenses/openssl/LICENSE.txt",
];

const inventory = [program, ...legal];

export const readArchive = async (
  data: Uint8Array,
  expected: string[],
  executables: string[]
) => {
  const files = new Map<string, Buffer>();
  let remaining = maxBytes;

  for await (const entry of entries(data, { strict: true })) {
    const name = entry.path;
    assert.ok(expected.includes(name), `Unexpected entry ${name}.`);
    assert.ok(!files.has(name), `Repeated release entry ${name}.`);
    assert.equal(entry.type, "File", `Expected a regular file at ${name}.`);
    assert.ok(entry.size > 0, `Empty entry ${name}.`);
    assert.ok(entry.size <= remaining, `Invalid size for ${name}.`);
    assert.equal(
      entry.mode,
      executables.includes(name) ? 0o755 : 0o644,
      `Invalid mode for ${name}.`
    );
    remaining -= entry.size;
    const bytes = Buffer.from(await entry.arrayBuffer());
    assert.equal(bytes.length, entry.size);
    files.set(name, bytes);
  }

  assert.deepEqual(
    [...files.keys()].toSorted(),
    expected.toSorted(),
    "Incorrect release file inventory."
  );

  return files;
};

export const checkMachine = (target: Target, bytes: Buffer) => {
  if (target.platform === "darwin") {
    assert.equal(bytes.readUInt32LE(0), 0xfe_ed_fa_cf);
    assert.equal(bytes.readUInt32LE(4), 0x01_00_00_0c);
    assert.equal(bytes.readUInt32LE(12), 2);

    return;
  }

  assert.equal(bytes.subarray(0, 6).toString("hex"), "7f454c460201");
  assert.ok([2, 3].includes(bytes.readUInt16LE(16)));
  assert.equal(bytes.readUInt16LE(18), target.arch === "arm64" ? 183 : 62);
};

const sha = z.string().regex(/^[a-f0-9]{64}$/u);

const provenance = z.strictObject({
  revision: z.string(),
  version: z.literal(version),
  target: z.string(),
  archive: z.string(),
  sha256: sha,
  binarySha256: sha,
  compiler: z.string().min(1),
  openssl: z.literal(path.basename(libraryDir)),
});

const recordPath = (t: Target) => path.join(archives, `afterborn-${t.id}.json`);

export const checkedArchive = async (
  t: Target,
  commit: string,
  expected?: string
) => {
  const meta = provenance.parse(JSON.parse(read(recordPath(t)).toString()));
  assert.equal(meta.revision, commit, "Archive belongs to another revision.");

  const pin = /toolchain: "(?<compiler>[0-9.]+)"/u.exec(
    read(path.join(root, "package.blood")).toString()
  )?.groups?.compiler;

  assert.ok(pin !== undefined);
  assert.ok(
    meta.compiler.startsWith(`blood ${pin} `),
    "Incorrect compiler in the build record."
  );
  assert.equal(meta.target, t.id);
  assert.equal(meta.archive, archiveName(t));
  const bytes = read(path.join(archives, meta.archive));
  assert.equal(digest(bytes), meta.sha256, "Archive checksum mismatch.");

  if (expected !== undefined) {
    assert.equal(
      meta.sha256,
      sha.parse(expected),
      "Unexpected archive supplied by the build job."
    );
  }

  const files = await readArchive(bytes, inventory, [program]);
  const binary = files.get(program);
  assert.ok(binary);
  assert.equal(digest(binary), meta.binarySha256);
  checkMachine(t, binary);
  assert.deepEqual(files.get("LICENSE"), read(path.join(root, "LICENSE")));

  return { meta, files };
};

export const materialize = (directory: string, files: Map<string, Buffer>) => {
  for (const [name, bytes] of files) {
    const file = path.join(directory, name);
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, bytes, { flag: "wx" });
    chmodSync(
      file,
      name === program || name === "dist/command.js" ? 0o755 : 0o644
    );
  }
};

const bloodFolder = () => {
  const executable = process.env.PATH?.split(path.delimiter)
    .map((dir) => path.resolve(dir, "blood"))
    .find((file) => existsSync(file) && lstatSync(realpathSync(file)).isFile());

  assert.ok(executable !== undefined, "Put the pinned Blood compiler on PATH.");

  return path.dirname(realpathSync(executable));
};

const build = async () => {
  const target = host();
  const commit = revision();
  await prepare(false);

  using buildDir = mkdtempDisposableSync(
    path.join(tmpdir(), "afterborn-build-")
  );

  const source = path.join(buildDir.path, program);
  execFileSync(
    "blood",
    ["build", "afterborn.main", "--release", "-o", source],
    {
      cwd: root,
      env: { ...process.env, BLOOD_CPU: "generic" },
      stdio: ["ignore", "ignore", "inherit"],
    }
  );
  inspect(source);
  execFileSync(source, ["doctor", "--json"], { cwd: root });
  assert.equal(revision(), commit, "Revision changed during the build.");
  const bytes = read(source);
  checkMachine(target, bytes);
  assert.equal(
    execFileSync(source, ["--version", "--no-color"], {
      encoding: "utf-8",
    }).trim(),
    `afterborn ${version}`
  );
  const folder = bloodFolder();
  const files = new Map([[program, bytes]]);

  for (const name of legal) {
    const input =
      name === "LICENSE"
        ? path.join(root, name)
        : path.join(
            name.startsWith("licenses/blood/")
              ? folder
              : path.join(root, libraryDir),
            path.basename(name)
          );

    files.set(name, read(input));
  }

  using stage = mkdtempDisposableSync(
    path.join(tmpdir(), "afterborn-archive-")
  );

  materialize(stage.path, files);
  const archive = archiveName(target);
  mkdirSync(archives, { recursive: true });
  const file = path.join(archives, archive);
  await create(
    {
      file,
      gzip: true,
      portable: true,
      strict: true,
      mtime: new Date("2000-01-01T00:00:00Z"),
      cwd: stage.path,
    },
    inventory
  );

  const meta = provenance.parse({
    archive,
    version,
    revision: commit,
    target: target.id,
    binarySha256: digest(bytes),
    sha256: fileDigest(file),
    compiler: execFileSync("blood", ["--version"], {
      encoding: "utf-8",
    }).trim(),
    openssl: path.basename(libraryDir),
  });

  writeJson(recordPath(target), meta);
  await checkedArchive(target, commit);

  if (process.env.GITHUB_OUTPUT !== undefined) {
    appendFileSync(process.env.GITHUB_OUTPUT, `${target.id}=${meta.sha256}\n`);
  }

  process.stdout.write(`${meta.sha256}  ${archive}\n`);
};

if (import.meta.main) {
  await build();
}
