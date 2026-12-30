import assert from "node:assert/strict";
import { chmodSync, writeFileSync } from "node:fs";
import path from "node:path";
import process from "node:process";

import { z } from "zod";

import { targets } from "../../packages/afterborn/src/targets.ts";
import { checkedArchive, host, program, revision, root } from "./archive.ts";

const laterJobs = new Set([
  "CI Gate",
  "Release decision",
  "Version proposal",
  "Publish packages",
  "Publish archives",
]);

export const testMatrix = targets.flatMap(({ id, runner, platform }) => {
  const count = platform === "darwin" ? 4 : 1;

  return Array.from({ length: count }, (_, index) => ({
    id,
    runner,
    shard: `${index + 1}/${count}`,
  }));
});

export const required = [
  "Check",
  "Protocol",
  "Package",
  ...targets.flatMap(({ id }) => [`Build (${id})`, `Install (${id})`]),
  ...testMatrix.map(({ id, shard }) => `Test (${id}, ${shard})`),
];

const jobsPage = z.object({
  total_count: z.number().int().min(1).max(1000),
  jobs: z.array(
    z.object({
      id: z.number().int().positive(),
      run_id: z.number().int().positive(),
      run_attempt: z.number().int().positive().optional(),
      created_at: z.iso.datetime({ offset: true }),
      completed_at: z.iso.datetime({ offset: true }).nullable(),
      head_sha: z.string(),
      name: z.string(),
      status: z.string(),
      conclusion: z.string().nullable(),
    })
  ),
});

const runIdentity = z.object({
  GITHUB_REPOSITORY: z.string().regex(/^[\w.-]+\/[\w.-]+$/u),
  GITHUB_RUN_ID: z.coerce.number().int().positive(),
  GITHUB_RUN_ATTEMPT: z.coerce.number().int().positive(),
  EXPECTED_HEAD: z.string().regex(/^[a-f0-9]{40}$/u),
});

type Run = z.output<typeof runIdentity>;

type Job = z.output<typeof jobsPage>["jobs"][number];

const matchJobs = (run: Run, jobs: Job[]) => {
  const actual = new Set<string>();
  const identities = new Set<number>();

  for (const job of jobs) {
    assert.equal(job.run_id, run.GITHUB_RUN_ID, "Another workflow run");
    assert.equal(
      job.head_sha,
      run.EXPECTED_HEAD,
      "Job for a different revision"
    );

    if (job.run_attempt !== undefined) {
      assert.equal(
        job.run_attempt,
        run.GITHUB_RUN_ATTEMPT,
        "Job from a previous attempt"
      );
    }

    assert.ok(!identities.has(job.id), "Duplicate job ID");
    identities.add(job.id);
    assert.ok(!actual.has(job.name), `Duplicate job ${job.name}`);
    actual.add(job.name);

    if (laterJobs.has(job.name)) {
      continue;
    }

    assert.ok(
      required.includes(job.name),
      `Unexpected job ${job.name} before the gate`
    );
    assert.equal(job.status, "completed", `${job.name} did not finish`);
    assert.equal(job.conclusion, "success", `${job.name} was not successful`);
    assert.ok(
      job.completed_at !== null &&
        Date.parse(job.completed_at) >= Date.parse(job.created_at),
      `${job.name} did not finish in this attempt. Re-run all jobs to rebuild the complete set.`
    );
  }

  const missing = required.filter((name) => !actual.has(name));
  assert.deepEqual(
    missing,
    [],
    `Missing jobs: ${missing.join(", ")}. Re-run all jobs to produce a consistent set of artifacts.`
  );
};

export const checkGate = async (
  run: Run,
  read: (url: string) => Promise<Response> | Response
) => {
  const {
    GITHUB_REPOSITORY: repo,
    GITHUB_RUN_ID: id,
    GITHUB_RUN_ATTEMPT: attempt,
  } = run;

  const base = `https://api.github.com/repos/${repo}/actions/runs/${id}/attempts/${attempt}/jobs`;
  const jobs: Job[] = [];

  const loadPage = async (n: number, total?: number): Promise<void> => {
    assert.ok(n <= 10, "Too many jobs pages");
    const response = await read(`${base}?per_page=100&page=${n}`);
    assert.ok(
      response.ok,
      `Workflow jobs request failed (HTTP ${response.status}).`
    );
    const page = jobsPage.parse(await response.json());
    const size = total ?? page.total_count;
    assert.equal(size, page.total_count, "Jobs changed during pagination");
    assert.ok(page.jobs.length > 0, "Incomplete jobs page");
    jobs.push(...page.jobs);

    if (jobs.length < size) {
      await loadPage(n + 1, size);
    }

    assert.equal(jobs.length, size, "Inconsistent job count");
  };

  await loadPage(1);
  matchJobs(run, jobs);
};

const verify = async () => {
  const run = runIdentity.parse(process.env);
  const token = z.string().min(1).parse(process.env.GH_TOKEN);
  await checkGate(
    run,
    async (url) =>
      await fetch(url, {
        headers: {
          Accept: "application/vnd.github+json",
          Authorization: `Bearer ${token}`,
        },
        redirect: "error",
        signal: AbortSignal.timeout(20_000),
      })
  );
  process.stdout.write(
    `Verified all ${required.length} required jobs for attempt ${run.GITHUB_RUN_ATTEMPT}.\n`
  );
};

const extract = async () => {
  const checksum = z
    .string()
    .regex(/^[a-f0-9]{64}$/u)
    .parse(process.env.ARCHIVE_SHA256);

  const target = host();
  assert.equal(process.env.TARGET, target.id, "Wrong runner for this release");
  const { files } = await checkedArchive(target, revision(), checksum);
  const binary = files.get(program);
  assert.ok(binary);
  const destination = path.join(root, program);
  writeFileSync(destination, binary, { flag: "wx" });
  chmodSync(destination, 0o755);
};

if (import.meta.main) {
  switch (process.argv[2] ?? "") {
    case "extract": {
      await extract();
      break;
    }

    case "gate": {
      await verify();
      break;
    }

    default: {
      throw new Error("Specify extract or gate.");
    }
  }
}
