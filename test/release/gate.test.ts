import { describe, expect, it } from "vite-plus/test";

import { targets } from "../../packages/afterborn/src/targets.ts";
import { checkGate, required } from "../../scripts/release/ci.ts";

const run = {
  GITHUB_REPOSITORY: "fixture/repo",
  GITHUB_RUN_ID: 751,
  GITHUB_RUN_ATTEMPT: 2,
  EXPECTED_HEAD: "e".repeat(40),
};

const jobs = required.map((name, index) => ({
  name,
  id: index + 5,
  run_id: run.GITHUB_RUN_ID,
  run_attempt: run.GITHUB_RUN_ATTEMPT,
  created_at: "2026-12-30T22:42:49Z",
  completed_at: "2026-12-30T22:45:05Z",
  head_sha: run.EXPECTED_HEAD,
  status: "completed",
  conclusion: "success",
}));

const [first] = jobs;

if (first === undefined) {
  throw new Error("The gate must require at least one job.");
}

const verify = async (items: unknown[]) => {
  await checkGate(run, (url) => {
    const query = new URL(url);
    const page = Number(query.searchParams.get("page"));

    return Response.json({
      total_count: items.length,
      jobs: items.slice((page - 1) * 5, page * 5),
    });
  });
};

describe("required CI jobs", () => {
  it("checks every job in the requested attempt across pages while the gate itself is running", async () => {
    const current = {
      ...first,
      id: 1,
      name: "CI Gate",
      status: "in_progress",
      completed_at: null,
      conclusion: null,
    };

    await expect(verify([...jobs, current])).resolves.toBeUndefined();

    for (const { id, platform } of targets) {
      expect(required).toContain(`Build (${id})`);
      expect(required).toContain(`Install (${id})`);

      const shards =
        platform === "darwin" ? ["1/4", "2/4", "3/4", "4/4"] : ["1/1"];

      for (const shard of shards) {
        expect(required).toContain(`Test (${id}, ${shard})`);
      }
    }

    const requests: string[] = [];
    await checkGate(run, (url) => {
      requests.push(url);

      return Response.json({ total_count: jobs.length, jobs });
    });

    expect(requests).toStrictEqual([
      "https://api.github.com/repos/fixture/repo/actions/runs/751/attempts/2/jobs?per_page=100&page=1",
    ]);
  });

  it.for([
    ["missing runner", jobs.slice(0, -1), "Re-run all jobs"],
    [
      "missing CLI shard",
      jobs.filter(({ name }) => name !== "Test (macos-arm64, 3/4)"),
      "Missing jobs: Test (macos-arm64, 3/4)",
    ],
    ["partial retry", jobs.slice(-1), "Re-run all jobs"],
    [
      "a successful job copied into the current attempt",
      [{ ...first, completed_at: "2026-12-30T22:27:19Z" }, ...jobs.slice(1)],
      "Re-run all jobs",
    ],
    ["duplicate name", [...jobs, { ...first, id: 99 }], "Duplicate job"],
    [
      "different revision",
      [{ ...first, head_sha: "b".repeat(40) }, ...jobs.slice(1)],
      "different revision",
    ],
    [
      "earlier attempt",
      [{ ...first, run_attempt: 1 }, ...jobs.slice(1)],
      "previous attempt",
    ],
    [
      "other run",
      [{ ...first, run_id: 1 }, ...jobs.slice(1)],
      "Another workflow",
    ],
    [
      "renamed job",
      [{ ...first, name: "Quick check" }, ...jobs.slice(1)],
      "Unexpected job",
    ],
    [
      "waiting leg",
      [{ ...first, status: "queued" }, ...jobs.slice(1)],
      "did not finish",
    ],
  ] as const)("blocks %s", async ([, items, why]) => {
    await expect(verify([...items])).rejects.toThrow(why);
  });

  it.for(["failure", "cancelled", "skipped", "neutral", "timed_out", null])(
    "blocks conclusion %s",
    async (conclusion) => {
      await expect(
        verify([{ ...first, conclusion }, ...jobs.slice(1)])
      ).rejects.toThrow("not successful");
    }
  );
});
