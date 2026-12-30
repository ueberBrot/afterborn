import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  readdirSync,
  lstatSync,
  cpSync,
  mkdirSync,
  mkdtempDisposableSync,
  mkdtempSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { arch, cpus, platform, release, tmpdir } from "node:os";
import path from "node:path";
import process from "node:process";
import { Readable } from "node:stream";
import { parseArgs } from "node:util";

import { z } from "zod";

import { libraryDir } from "../../scripts/openssl.ts";
import { run, runInterruptibly } from "../support/command.ts";
import { measure } from "./measure.ts";
import { makeWorld, scenario, workloads } from "./workloads.ts";
import type { Workload } from "./workloads.ts";

const root = path.resolve(import.meta.dirname, "../..");

const { values } = parseArgs({
  args: process.argv.slice(process.argv[2] === "--" ? 3 : 2),
  options: {
    smoke: { type: "boolean" },
    format: { type: "string", default: "sha1" },
    case: { type: "string", multiple: true },
    samples: { type: "string" },
  },
});

const samples = z.coerce
  .number()
  .int()
  .min(2)
  .max(200)
  .parse(values.samples ?? (values.smoke === true ? 2 : 20));

const format = z.enum(["sha1", "sha256"]).parse(values.format);

const smoke: Workload[] = [
  "tiny-init",
  "one-change",
  "rollback",
  "https-offline",
];

const chosen = z
  .array(z.enum(workloads))
  .min(1)
  .parse(values.case ?? (values.smoke === true ? smoke : workloads));

const tool = (program: string, ...args: string[]) =>
  execFileSync(program, args, { cwd: root, encoding: "utf-8" }).trim();

const inputs = [
  "package.blood",
  "package.lock",
  "src",
  "test/bench",
  "test/support",
  "scripts/openssl.ts",
  libraryDir,
];

const fingerprint = (directory: string) => {
  const digest = createHash("sha256");

  const add = (file: string) => {
    const entry = path.join(directory, file);
    const stat = lstatSync(entry);

    if (stat.isDirectory()) {
      for (const child of readdirSync(entry).toSorted()) {
        add(path.join(file, child));
      }

      return;
    }

    assert.ok(stat.isFile(), "Expected regular benchmark inputs.");
    digest
      .update(file)
      .update("\0")
      .update(`${stat.mode}:${stat.size}\0`)
      .update(readFileSync(entry));
  };

  for (const file of inputs) {
    add(file);
  }

  return digest.digest("hex");
};

const provenance = () => ({
  commit: tool("git", "rev-parse", "HEAD"),
  status: tool("git", "status", "--porcelain", "--untracked-files=all"),
  inputSha256: fingerprint(root),
});

const ms = (seconds: number) => Math.round(1000 * seconds);

const execute = async () => {
  const initial = provenance();

  using build = mkdtempDisposableSync(
    path.join(tmpdir(), "afterborn-release-")
  );

  const binary = path.join(build.path, "afterborn");

  for (const file of inputs) {
    cpSync(path.join(root, file), path.join(build.path, file), {
      recursive: true,
    });
  }

  assert.equal(
    fingerprint(build.path),
    initial.inputSha256,
    "Benchmark inputs changed while copying."
  );

  const verifyTls = async (...args: string[]) =>
    await run(
      build.path,
      process.execPath,
      ["scripts/openssl.ts", ...args],
      process.env
    );

  await verifyTls("--verify");
  await run(
    build.path,
    "blood",
    ["build", "afterborn.main", "--release", "-o", binary],
    process.env
  );

  await verifyTls("--linked", binary);
  assert.deepEqual(
    provenance(),
    initial,
    "Checkout changed while preparing the benchmark. Run again."
  );

  const metadata = {
    format,
    samples,
    commit: initial.commit,
    dirty: initial.status.length !== 0,
    inputSha256: initial.inputSha256,
    mode: "release",
    warmup: 1,
    cpu: cpus().at(0)?.model,
    arch: arch(),
    os: platform(),
    release: release(),
    git: tool("git", "--version"),
    blood: tool("blood", "--version"),
    afterborn: tool(binary, "--version"),
    sha256: createHash("sha256").update(readFileSync(binary)).digest("hex"),
    node: process.version,
    hyperfine: tool("hyperfine", "--version"),
  };

  if (!metadata.hyperfine.startsWith("hyperfine 2.")) {
    throw new Error(
      "Install Hyperfine 2 for per-sample timings and resident memory."
    );
  }

  const reports = path.join(root, "reports");

  mkdirSync(reports, { recursive: true });

  const output = mkdtempSync(
    path.join(reports, `${metadata.commit.slice(0, 10)}-`)
  );

  process.stdout.write(`Measurements in ${output}\n`);

  writeFileSync(
    path.join(output, "environment.json"),
    `${JSON.stringify(metadata, null, 2)}\n`
  );

  const benchmark = async (name: Workload) => {
    await using resources = new AsyncDisposableStack();
    const world = makeWorld(resources, binary);
    const job = await scenario(world, name, format);
    const result = await measure(world, job, name, samples, output);
    process.stdout.write(
      `${name}    median ${ms(result.medianSeconds)} ms    p95 ${ms(result.p95Seconds)} ms    ${result.gitProcesses} Git calls\n`
    );
  };

  for await (const name of Readable.from(new Set(chosen))) {
    await benchmark(z.enum(workloads).parse(name));
  }
};

await runInterruptibly(
  execute,
  "Benchmark interrupted. Incomplete reports contain no timing summary."
);
