import assert from "node:assert/strict";
import {
  existsSync,
  lstatSync,
  unlinkSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";

import { z } from "zod";

import { run } from "../support/command.ts";
import { parseReply } from "../support/protocol.ts";
import type { World } from "../support/world.fixture.ts";
import type { Job, Workload } from "./workloads.ts";
import { clearCache } from "./workloads.ts";

const measurement = z.object({
  time_wall_clock: z.object({
    value: z.number().positive(),
    unit: z.literal("second"),
  }),
  memory_peak_resident: z.object({
    value: z.number().nonnegative(),
    unit: z.literal("byte"),
  }),
  exit_code: z.int(),
});

const report = z.object({
  schema_version: z.literal(2),
  results: z
    .array(z.object({ measurements: z.array(measurement).min(1) }))
    .length(1),
});

const disk = (dir: string): number => {
  if (!existsSync(dir)) {
    return 0;
  }

  const info = lstatSync(dir);

  if (!info.isDirectory()) {
    return info.size;
  }

  return readdirSync(dir).reduce(
    (sum, name) => sum + disk(path.join(dir, name)),
    0
  );
};

const invoke = async (
  w: World,
  cwd: string,
  args: string[],
  job: Job,
  code = 0,
  env = w.env
) => {
  const before = job.remote?.paths.length ?? 0;

  const output = await run(cwd, "afterborn", [...args, "--agent"], env, {
    status: code,
  });

  if (job.remote) {
    const online = !args.includes("--offline") && !args.includes("--frozen");
    assert.equal(
      job.remote.paths.length > before,
      online,
      `Unexpected network activity for ${args[0]} during verification`
    );
  }

  return parseReply(output, code, args[0]);
};

const cacheProof = async (w: World, job: Job) => {
  if (job.remote === undefined) {
    return null;
  }

  const output = path.join(w.root, "output");
  const online = ["init", job.remote.source, "output", "--yes"];
  await invoke(w, w.root, online, job);
  const tree = w.git(output, "rev-parse", "HEAD^{tree}");
  const refs = w.git(output, "show-ref");
  const cached = await invoke(w, output, ["plan", "--offline"], job);
  clearCache(w);
  const miss = await invoke(w, output, ["plan", "--offline"], job, 6);
  assert.ok(miss.diagnostics.some((d) => d.code === "OFFLINE_MISS"));
  await invoke(w, output, ["check", "--frozen"], job);
  await invoke(w, output, ["plan"], job);
  const restored = await invoke(w, output, ["plan", "--offline"], job);
  assert.deepEqual(restored, cached);
  assert.equal(w.git(output, "show-ref"), refs);

  return tree;
};

const verify = async (
  w: World,
  job: Job,
  before: string,
  tree: string | null
) => {
  if (job.prepare === "cold" || job.prepare === "fresh") {
    const output = path.join(w.root, "output");
    const source = path.join(w.root, "upstream");

    const expected = w.git(
      source,
      "ls-tree",
      "-rz",
      job.expectedTree ?? "HEAD"
    );

    const entries = w.git(output, "ls-tree", "-rz", "HEAD").split("\0");
    const controls = new Set(["afterborn.toml", "afterborn.lock"]);

    const actual = entries
      .filter((line) => !controls.delete(line.slice(line.indexOf("\t") + 1)))
      .join("\0");

    assert.equal(controls.size, 0, "Generated project metadata is missing.");
    assert.ok(actual === expected, "Generated Git inventory changed.");
    assert.equal(w.git(output, "status", "--porcelain=v1"), "");
    await invoke(w, output, ["check", "--frozen"], job);
    w.git(output, "fsck", "--no-dangling");

    if (tree !== null) {
      assert.equal(w.git(output, "rev-parse", "HEAD^{tree}"), tree);
    }

    return output;
  }

  assert.equal(w.git(job.cwd, "rev-parse", "HEAD"), before);
  assert.equal(w.git(job.cwd, "status", "--porcelain=v1"), "");
  assert.ok(!existsSync(path.join(job.cwd, ".git/afterborn.pending.json")));

  return job.cwd;
};

const trace = async (w: World, job: Job) => {
  const dir = path.join(w.home, "trace");
  mkdirSync(dir);
  symlinkSync(path.join(w.home, "trace-git"), path.join(dir, "git"));
  const env = { ...w.env, PATH: `${dir}${path.delimiter}${w.env.PATH}` };

  if (job.prepare !== undefined) {
    await run(job.cwd, "prepare", [job.prepare], w.env);
  }

  const reply = await invoke(
    w,
    job.cwd,
    job.args,
    job,
    job.conflict === true ? 4 : 0,
    env
  );

  if (job.args[0] === "adopt") {
    assert.equal(reply.command, "adopt");
    assert.equal(reply.status, "ok");
    assert.ok("drift" in reply.result);
    assert.equal(reply.result.changed, true);
    assert.deepEqual(reply.result.drift, [
      { path: "files/00000.txt", local: "edited" },
    ]);
  }

  if (job.expectedActions !== undefined) {
    assert.equal(reply.command, "plan");
    assert.equal(reply.status, job.conflict === true ? "would_conflict" : "ok");

    const changed = job.expectedActions.length > 0;

    const actions = reply.result.actions
      .filter((action) => !changed || action.kind !== "metadata")
      .map(({ kind, path: file }) => ({ kind, path: file }))
      .toSorted((a, b) => a.path.localeCompare(b.path));

    assert.equal(reply.result.changed, changed);
    assert.deepEqual(actions, job.expectedActions);

    if (job.conflict === true) {
      assert.deepEqual(
        reply.result.conflicts,
        job.expectedActions.map((item) => item.path)
      );
    }

    if (job.args.includes("--source")) {
      assert.deepEqual(reply.result.selectedSources, ["ci"]);
    }
  }

  const lines = (file: string) => {
    const name = path.join(w.home, file);

    return existsSync(name)
      ? readFileSync(name, "utf-8").split("\n").filter(Boolean)
      : [];
  };

  const calls = lines("git-calls");
  assert.ok(calls.length > 0);

  return {
    gitProcesses: calls.length,
    batchBlobReads: lines("blob-reads").filter((line) =>
      line.startsWith("contents ")
    ).length,
    batchBlobWrites: lines("blob-writes").length,
    hashObjectCalls: calls.filter((line) => line === "hash-object").length,
  };
};

const profile = async (
  w: World,
  job: Job,
  name: Workload,
  samples: number,
  directory: string
) => {
  const file = path.join(directory, `${name}.raw.json`);

  const args = [
    "-N",
    "--style",
    "none",
    "--warmup",
    "1",
    "--runs",
    String(samples),
    "--export-json",
    file,
  ];

  if (job.prepare !== undefined) {
    args.push("--prepare", `prepare ${job.prepare}`);
  }

  if (job.conflict === true) {
    args.push("--ignore-failure=4");
  }

  if (job.remote) {
    writeFileSync(job.remote.marker, "", { flag: "wx" });
  }

  const start = job.remote?.paths.length ?? 0;
  await run(
    job.cwd,
    "hyperfine",
    [...args, ["afterborn", ...job.args, "--quiet"].join(" ")],
    w.env
  );
  const requests = (job.remote?.paths.length ?? 0) - start;

  const requestsPerRun: number[] = [];

  if (job.remote) {
    const { marker, requestSamples } = job.remote;
    const runs = lstatSync(marker).size;
    unlinkSync(marker);
    assert.equal(runs, samples + 1);

    for (let i = 1; i <= runs; i += 1) {
      const count = requestSamples.filter((sample) => sample === i).length;
      assert.equal(
        count > 0,
        !job.args.includes("--offline"),
        `Unexpected request count during ${name} run ${i}`
      );
      requestsPerRun.push(count);
    }

    assert.equal(
      requestsPerRun.reduce((a, b) => a + b, 0),
      requests
    );
  }

  const data = report.parse(JSON.parse(readFileSync(file, "utf-8")));
  const [result] = data.results;
  assert.ok(result);
  assert.equal(result.measurements.length, samples);

  const times = result.measurements
    .map((row) => {
      assert.equal(row.exit_code, job.conflict === true ? 4 : 0);

      return row.time_wall_clock.value;
    })
    .toSorted((a, b) => a - b);

  const left = times[Math.floor((times.length - 1) / 2)];
  const right = times[Math.floor(times.length / 2)];
  const p95 = times[Math.ceil(times.length * 0.95) - 1];
  assert.ok(left !== undefined);
  assert.ok(right !== undefined);
  assert.ok(p95 !== undefined);

  return {
    medianSeconds: (left + right) / 2,
    p95Seconds: p95,
    peakResidentBytes: Math.max(
      ...result.measurements.map((row) => row.memory_peak_resident.value)
    ),
    requestsIncludingWarmup: requests,
    requestsPerRun,
  };
};

export const measure = async (
  w: World,
  job: Job,
  name: Workload,
  samples: number,
  directory: string
) => {
  const source = job.source ?? path.join(w.root, "upstream");
  const before = job.cwd === w.root ? "" : w.git(job.cwd, "rev-parse", "HEAD");
  const tree = await cacheProof(w, job);
  const counts = await trace(w, job);
  await verify(w, job, before, tree);
  const performance = await profile(w, job, name, samples, directory);
  const checkout = await verify(w, job, before, tree);

  if (job.remote) {
    assert.deepEqual(job.remote.errors, []);
    assert.deepEqual(job.remote.forbidden, []);
  }

  const result = {
    name,
    ...performance,
    ...counts,
    sourceFiles: w.git(source, "ls-tree", "-rz", "HEAD").split("\0").length - 1,
    sourceBytes: disk(source),
    checkoutBytes: disk(checkout),
    cacheBytes: disk(path.join(w.home, "cache")),
    network: job.remote ? "authenticated-loopback" : "none",
    verifiedCacheRecovery: tree !== null,
  };

  writeFileSync(
    path.join(directory, `${name}.json`),
    `${JSON.stringify(result, null, 2)}\n`
  );

  return result;
};
