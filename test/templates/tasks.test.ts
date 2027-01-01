import { hash } from "node:crypto";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";

import { expect } from "vite-plus/test";
import { z } from "zod";

import { parseReply } from "../support/protocol.ts";
import { checkTrace } from "../support/trace.ts";
import type { World } from "../support/world.ts";
import { test } from "../support/world.ts";

const preparation = `
[[tasks]]
id="title"
phase="prepare"
input="service"
output="headline"
script="return string.upper(input)"
`;

const post = `
[[tasks]]
id="report"
phase="post"
input="service"
output="report.txt"
script="return 'Report ' .. input"
`;

const reportArgs = [
  "task",
  "run",
  "report",
  "--source",
  "app",
  "--output",
  "../report.txt",
];

const taskStates = z.array(
  z.object({
    state: z.string(),
    revision: z.string(),
    head: z.string().optional(),
    approval: z.string().optional(),
    task: z.object({ id: z.string() }),
  })
);

const previewFields = z.object({
  tasks: taskStates,
  reviewId: z.string().optional(),
  planId: z.string().optional(),
  actions: z.array(z.unknown()).optional(),
});

const preview = (output: { status: number; stdout: string }) => {
  if (output.status !== 0) {
    throw new Error(output.stdout);
  }

  return z.object({ result: previewFields }).parse(JSON.parse(output.stdout))
    .result;
};

const approval = (view: z.infer<typeof previewFields>, id: string) => {
  const value = view.tasks.find((row) => row.task.id === id)?.approval;

  if (value === undefined || value.length === 0) {
    throw new Error(`Missing approval for ${id}`);
  }

  return value;
};

const fixture = (world: World) => {
  const { root, cli, git } = world;
  const src = path.join(root, "template");
  const dest = path.join(root, "project");
  git(root, "init", "-b", "main", src);

  const publish = (tasks: string, value = "orders") => {
    writeFileSync(
      path.join(src, "afterborn.template.toml"),
      `format=1\n${tasks}`
    );
    writeFileSync(path.join(src, "service"), value);

    return world.commitAll(src, "template");
  };

  const fromRoot = (...args: string[]) => cli(root, ...args, "--agent");
  const run = (...args: string[]) => cli(dest, ...args, "--agent");
  const read = (file: string) => readFileSync(path.join(dest, file), "utf-8");
  const init = ["init", src, dest];

  return { src, dest, run, publish, fromRoot, init, read };
};

const taskFailure = (output: { status: number; stdout: string }) => {
  const reply = parseReply(output.stdout, output.status, "task");

  if (reply.status !== "error") {
    throw new Error(output.stdout);
  }

  expect(reply.exitCode).toBe(5);
  expect(reply.diagnostics[0]?.code).toBe("TASK_FAILED");

  return reply;
};

const preparedProject = (world: World) => {
  const subject = fixture(world);
  const { fromRoot, init, publish } = subject;
  publish(preparation);
  const grant = approval(preview(fromRoot(...init, "--dry-run")), "title");

  expect(fromRoot("task", "prepare", ...init, "--approve", grant).status).toBe(
    0
  );

  const ready = fromRoot(...init, "--dry-run");
  const id = z.string().parse(preview(ready).reviewId);

  expect(fromRoot(...init, "--review", id, "--yes").status).toBe(0);

  return { ...subject, grant, ready };
};

test("preparation is isolated, tied to the reviewed revision and requires fresh review", ({
  world,
}) => {
  const { src, dest, run, publish, fromRoot, init, read } = fixture(world);
  publish(preparation);
  const first = preview(fromRoot(...init, "--dry-run"));
  const grant = approval(first, "title");
  const inspection = fromRoot("template", "inspect", src);

  expect(inspection.stdout).toContain("scriptHash");
  expect(inspection.stdout).not.toContain("string.upper");
  expect(fromRoot(...init, "--yes").stdout).toContain("PREPARATION_REQUIRED");
  expect(fromRoot("task", "prepare", ...init).stdout).toContain(
    "TASK_APPROVAL"
  );
  expect(existsSync(dest)).toBeFalsy();

  publish(preparation.replace("upper", "lower"), "Orders");

  const prepare = (token: string) =>
    fromRoot("task", "prepare", ...init, "--approve", token);

  expect(prepare(grant).stdout).toContain("TASK_APPROVAL");

  const blocked = preview(fromRoot(...init, "--dry-run"));

  const prepared = prepare(approval(blocked, "title"));

  expect(prepared.status).toBe(0);

  const preparedReply = parseReply(prepared.stdout, prepared.status, "task");

  if (
    preparedReply.command !== "task" ||
    preparedReply.status !== "ok" ||
    !("digest" in preparedReply.result)
  ) {
    throw new Error(prepared.stdout);
  }

  expect(existsSync(dest)).toBeFalsy();
  expect(fromRoot(...init, "--yes").stdout).toContain("TASK_REVIEW");
  expect(
    fromRoot(...init, "--yes", "--review", z.string().parse(blocked.reviewId))
      .stdout
  ).toContain("STALE_PLAN");

  const ordinary = fromRoot(...init, "--dry-run");
  const ready = preview(ordinary);

  expect(ready.tasks[0]?.state).toBe("prepared");
  expect(ordinary.stdout).not.toContain('"text":"orders"');
  expect(JSON.parse(ordinary.stdout)).toMatchObject({
    nextActions: [{ argv: ["afterborn", "guide", "tasks", "--json"] }],
  });

  const shown = fromRoot(...init, "--dry-run", "--show", "headline");
  const summary = parseReply(shown.stdout, shown.status, "init");

  if (
    summary.command !== "init" ||
    summary.status !== "ok" ||
    summary.result.changed
  ) {
    throw new Error(shown.stdout);
  }

  const file = summary.result.files.find((row) => row.path === "headline");

  expect(summary.result.reviewId).toBe(ready.reviewId);
  expect(summary.result.preview).toMatchObject({
    path: "headline",
    blob: file?.blob,
    digest: preparedReply.result.digest,
    text: "orders",
  });
  expect(fromRoot(...init, "--yes", "--show", "headline").status).toBe(2);
  expect(fromRoot(...init, "--dry-run", "--show", "../other").status).toBe(5);
  expect(
    world.cli(world.root, ...init, "--dry-run", "--show", "headline").stdout
  ).toContain("│ orders");
  expect(existsSync(dest)).toBeFalsy();
  expect(
    fromRoot(...init, "--review", z.string().parse(ready.reviewId), "--yes")
  ).toMatchObject({ status: 0 });
  expect(read("headline")).toBe("orders");

  const originalHome = world.env.HOME;
  world.env.HOME = dest;

  expect(preview(run("task", "restore", "--dry-run")).tasks).toStrictEqual([]);

  world.env.HOME = originalHome;

  expect(read("afterborn.lock")).not.toContain("string.lower");
  expect(run("check", "--frozen").status).toBe(0);
  expect(run("plan").stdout).toContain('"changed":false');

  publish(preparation, "next");
  const plan = preview(run("plan", "--save", "../pending"));

  expect(plan.actions).toStrictEqual([]);

  const proposal = parseReply(run("propose").stdout, 0, "propose");

  if (proposal.command !== "propose" || proposal.status !== "ok") {
    throw new Error("Expected a preparation preview.");
  }

  expect(proposal.result.outcome).toBe("preparation");

  const unchanged = {
    ...proposal,
    result: {
      ...proposal.result,
      outcome: "unchanged",
      plan: { ...proposal.result.plan, changed: false },
    },
  };

  expect(() => parseReply(JSON.stringify(unchanged), 0, "propose")).toThrow(
    "invalid response"
  );
  expect(run("update", "--plan", "../pending").stdout).toContain(
    "PREPARATION_REQUIRED"
  );
  expect(read("headline")).toBe("orders");
  expect(
    run(
      "task",
      "prepare",
      "--plan",
      "../pending",
      "--approve",
      approval(plan, "title")
    )
  ).toMatchObject({ status: 0 });
  expect(run("update", "--plan", "../pending").stdout).toContain("STALE_PLAN");
  expect(run("update", "--yes").stdout).toContain("REVISION_REVIEW");
  expect(run("plan", "--save", "../review").status).toBe(0);
  expect(run("diff", "--plan", "../review").stdout).toContain("NEXT");
  expect(run("update", "--plan", "../review").status).toBe(0);
  expect(read("headline")).toBe("NEXT");
  expect(run("plan").stdout).toContain('"changed":false');
});

test.for([
  { output: "service/headline", other: "" },
  { output: "out", other: "" },
  { output: "summary", other: "summary/title" },
  { output: "summary/title", other: "summary" },
])(
  "author cases and the first preview reject overlapping preparation output $output",
  ({ output, other }, { world }) => {
    const { src, dest, fromRoot, init, publish } = fixture(world);
    mkdirSync(path.join(src, "out"));
    writeFileSync(path.join(src, "out", "report"), "existing");

    const second = other
      ? preparation.replace("title", "second").replace("headline", other)
      : "";

    publish(`${preparation.replace("headline", output)}${second}
[[tests]]
name="overlap"
error="TASK_COLLISION"
`);

    expect(fromRoot("template", "test", src)).toMatchObject({ status: 0 });

    const initial = fromRoot(...init, "--dry-run");

    expect(initial.status).toBe(5);
    expect(initial.stdout).toContain("TASK_COLLISION");
    expect(existsSync(dest)).toBeFalsy();
  }
);

test("an external report may share a project name and a preparation failure can be retried", ({
  world,
}) => {
  const { src, fromRoot, init, publish } = fixture(world);
  publish(`${post.replace("report.txt", "service")}
${preparation.replace("return string.upper(input)", "error(input)")}
[[tests]]
name="no execution"
expect={service="orders"}
`);

  expect(fromRoot("template", "test", src).status).toBe(0);

  const grant = approval(preview(fromRoot(...init, "--dry-run")), "title");

  const prepare = () =>
    fromRoot("task", "prepare", ...init, "--approve", grant);

  const failed = prepare();

  const reply = taskFailure(failed);

  expect(reply.diagnostics[0]?.fix).toContain("afterborn guide tasks");
  expect(reply.nextActions).toMatchObject([
    { argv: ["afterborn", "guide", "tasks", "--json"] },
  ]);
  expect(failed.stdout).not.toContain("cannot run again");
  expect(prepare().stdout).toBe(failed.stdout);
});

test("status, failed authorizations and a real report follow the Spock model across worktrees", ({
  world,
}) => {
  const { root, git } = world;
  const { dest, publish, run, init, fromRoot, read } = fixture(world);
  publish(post);

  expect(fromRoot(...init, "--yes").status).toBe(0);

  const result = path.join(root, "report.txt");
  const record: string[] = [];
  const args = ["task", "run", "report", "--source", "app", "--output", result];
  const review = () => approval(preview(run(...args, "--dry-run")), "report");

  const trace = (action: string, grant: number) => {
    const state = preview(run("task", "status")).tasks[0]?.state;
    record.push(
      JSON.stringify({
        action: `Reports::${action}`,
        state: {
          grant,
          revision: read("service") === "orders" ? 1 : 2,
          reports: Number(existsSync(result)),
          recorded: state !== "deferred",
          uncertain: state === "unknown",
          stale:
            existsSync(result) &&
            readFileSync(result, "utf-8") !== "Report changed",
        },
      })
    );
  };

  trace("init", 0);
  const first = review();
  trace("review", 1);
  writeFileSync(path.join(dest, "service"), "changed");
  git(dest, "commit", "-am", "project edit");
  trace("edit", 1);

  expect(run(...args, "--approve", first).stdout).toContain("TASK_APPROVAL");

  trace("reject", 1);
  const next = review();
  trace("review", 2);

  expect(run(...args, "--approve", next).status).toBe(0);
  expect(readFileSync(result, "utf-8")).toBe("Report changed");

  trace("publish", 2);
  const other = path.join(root, "other");
  git(dest, "worktree", "add", "-b", "linked", other, "HEAD");
  const second = path.join(root, "second");
  mkdirSync(second);
  const target = path.join(second, "report.txt");

  expect(
    world.cli(
      other,
      "task",
      "run",
      "report",
      "--source",
      "app",
      "--output",
      target,
      "--dry-run",
      "--agent"
    ).stdout
  ).toContain("TASK_RECORDED");
  expect(existsSync(target)).toBeFalsy();

  trace("retry", 2);
  checkTrace(world, record, "tasks");
});

const legacyReport = (world: World) => {
  const subject = fixture(world);
  const { dest, publish, run, init, fromRoot } = subject;
  const revision = publish(post);

  expect(fromRoot(...init, "--yes").status).toBe(0);

  const head = world.git(dest, "rev-parse", "HEAD");
  const grant = approval(preview(run(...reportArgs, "--dry-run")), "report");

  expect(run(...reportArgs, "--approve", grant).status).toBe(0);

  const dir = path.join(dest, ".git", "afterborn-tasks-v1");

  const file = path.join(
    dir,
    z.string().parse(readdirSync(dir).find((name) => name.endsWith(".json")))
  );

  const original = readFileSync(file, "utf-8");

  const legacy = original.replace(
    `,"revision":"${revision}","head":"${head}"`,
    ""
  );

  expect(legacy).not.toBe(original);

  writeFileSync(file, legacy);

  return { run, publish, file, legacy, grant, revision, head };
};

test("a legacy report keeps its original revision after accepting a later template", ({
  world,
}) => {
  const { run, publish, revision, head } = legacyReport(world);
  const next = publish(post, "updated");

  expect(run("plan", "--save", "../review").status).toBe(0);
  expect(run("update", "--plan", "../review").status).toBe(0);
  expect(preview(run("task", "status")).tasks).toMatchObject([
    { state: "completed", revision, head },
    { state: "deferred", revision: next },
  ]);
});

test.for([
  { event: "interrupt", count: 1 },
  { event: "before_output", count: 0 },
])(
  "uncertain reports after $event require acknowledgement and stay ineligible after it",
  ({ event, count }, { world }) => {
    const { run, file, legacy, grant, revision, head } = legacyReport(world);

    expect(preview(run("task", "status")).tasks).toMatchObject([
      { state: "completed", revision, head },
    ]);

    const receipt = legacy
      .replace('"state":"completed"', '"state":"unknown"')
      .replace(/"digest":"[a-f0-9]+"/u, '"digest":""');

    writeFileSync(file, receipt);
    const written = path.join(world.root, "report.txt");

    if (count === 0) {
      unlinkSync(written);
    }

    const history = ["init", "review"].map((action, accepted) =>
      JSON.stringify({
        action: `Reports::${action}`,
        state: {
          revision: 1,
          grant: accepted,
          reports: 0,
          recorded: false,
          uncertain: false,
          stale: false,
        },
      })
    );

    const capture = (action: string) => {
      const { tasks } = preview(run("task", "status"));
      const state = tasks[0]?.state;
      history.push(
        JSON.stringify({
          action: `Reports::${action}`,
          state: {
            revision: 1,
            grant: 1,
            reports: Number(existsSync(written)),
            recorded: state !== "deferred",
            uncertain: state === "unknown",
            stale: false,
          },
        })
      );

      return tasks;
    };

    capture(event);

    expect(run(...reportArgs, "--approve", grant)).toMatchObject({ status: 7 });

    capture("retry");

    expect(run("task", "acknowledge", "--approve", grant).status).toBe(5);

    const status = preview(run("task", "status"));

    expect(status.tasks[0]?.state).toBe("unknown");
    expect(
      run("task", "acknowledge", "--approve", approval(status, "report")).stdout
    ).toContain("acknowledged");

    expect(capture("acknowledge")).toMatchObject([
      { revision, head, state: "acknowledged", task: { id: "report" } },
    ]);

    expect(run(...reportArgs, "--approve", grant).stdout).toContain(
      "TASK_RECORDED"
    );

    capture("retry");

    expect(Number(existsSync(written))).toBe(count);

    checkTrace(world, history, "tasks", `review,${event},retry,acknowledge`);
  }
);

test("post failures omit script errors, keep a receipt, and never create the report", ({
  world,
}) => {
  const { run, publish, fromRoot, init } = fixture(world);
  publish(
    post.replace("return 'Report ' .. input", "error(input)"),
    "private-value"
  );

  expect(fromRoot(...init, "--yes").status).toBe(0);

  const grant = approval(preview(run(...reportArgs, "--dry-run")), "report");
  const failed = run(...reportArgs, "--approve", grant);

  const reply = taskFailure(failed);

  expect(reply.diagnostics[0]?.message).toContain(
    "cannot run again for this revision"
  );
  expect(reply.diagnostics[0]?.fix).toContain("afterborn task status");
  expect(reply.nextActions).toMatchObject([
    { argv: ["afterborn", "task", "status", "--json"] },
  ]);
  expect(failed.stdout).not.toContain("private-value");
  expect(preview(run("task", "status")).tasks[0]?.state).toBe("failed");
  expect(run(...reportArgs, "--approve", grant).stdout).toContain(
    "TASK_RECORDED"
  );
  expect(existsSync(path.join(world.root, "report.txt"))).toBeFalsy();
});

test.for([
  {
    op: "add",
    args: ["--as", "docs", "--dest", "docs"],
    file: "docs/headline",
    expected: "ORDERS",
  },
  {
    op: "adopt",
    args: ["--base", "v1.0.0"],
    file: "headline",
    expected: "custom",
  },
])(
  "$op requires a separate approval then a fresh review for an accepted transformation",
  ({ op, args: options, file, expected }, { world }) => {
    const { src, dest, run, publish, fromRoot, read } = fixture(world);
    const { root, git } = world;
    publish(preparation);
    git(src, "tag", "v1.0.0");

    const args = [op, src, ...options];

    if (op === "adopt") {
      git(root, "init", "-b", "main", dest);
      writeFileSync(path.join(dest, "service"), "orders");
      writeFileSync(path.join(dest, "headline"), "custom");
      world.commitAll(dest, "project");
    } else {
      const starter = path.join(root, "base");
      mkdirSync(starter);
      writeFileSync(path.join(starter, "local"), "local");

      const result = fromRoot("init", starter, dest, "--yes");

      if (result.status !== 0) {
        throw new Error(result.stdout);
      }
    }

    const before = git(dest, "rev-parse", "HEAD");
    const grant = approval(preview(run(...args, "--dry-run")), "title");

    expect(run(...args, "--yes").stdout).toContain("PREPARATION_REQUIRED");
    expect(run("task", "prepare", ...args, "--approve", grant)).toMatchObject({
      status: 0,
    });

    const review = run(...args, "--dry-run");
    const ready = preview(review);

    expect(JSON.parse(review.stdout)).toMatchObject({
      nextActions: [{ argv: ["afterborn", "guide", "tasks", "--json"] }],
    });
    expect(run(...args, "--yes").stdout).toContain("TASK_REVIEW");
    expect(git(dest, "rev-parse", "HEAD")).toBe(before);
    expect(
      run(...args, "--yes", "--review", z.string().parse(ready.planId))
    ).toMatchObject({ status: 0 });
    expect(read(file)).toBe(expected);
    expect(run("check", "--frozen").status).toBe(0);
    expect(run("plan").stdout).toContain('"changed":false');
  }
);

test("report approval binds the physical destination and cannot overwrite or follow an output link", ({
  world,
}) => {
  const { run, fromRoot, init, publish, dest } = fixture(world);
  publish(post);

  expect(fromRoot(...init, "--yes").status).toBe(0);

  const folder = path.join(world.root, "reports");
  const file = path.join(folder, "report.txt");
  mkdirSync(folder);
  const args = ["task", "run", "report", "--source", "app", "--output", file];
  const grant = approval(preview(run(...args, "--dry-run")), "report");
  renameSync(folder, `${folder}-old`);
  mkdirSync(folder);

  expect(run(...args, "--approve", grant).stdout).toContain("TASK_APPROVAL");

  symlinkSync(path.join(dest, "service"), file);

  expect(run(...args, "--dry-run").stdout).toContain("TASK_OUTPUT");
  expect(readFileSync(file, "utf-8")).toBe("orders");

  const inside = path.join(world.root, "inside");
  symlinkSync(dest, inside);

  expect(
    run(...args.slice(0, -1), path.join(inside, "report.txt"), "--dry-run")
      .status
  ).toBe(2);
  expect(preview(run("task", "status")).tasks[0]?.state).toBe("deferred");
});

test("a new revision must be reviewed after preparation even with identical output", ({
  world,
}) => {
  const { git } = world;
  const { src, dest, publish, run, read } = preparedProject(world);
  const before = git(dest, "rev-parse", "HEAD");
  writeFileSync(path.join(src, "extra"), "additional");
  publish(preparation);
  const pending = preview(run("plan", "--save", "../initial"));

  expect(
    run(
      "task",
      "prepare",
      "--plan",
      "../initial",
      "--approve",
      approval(pending, "title")
    ).status
  ).toBe(0);
  expect(run("update", "--yes").stdout).toContain("REVISION_REVIEW");
  expect(git(dest, "rev-parse", "HEAD")).toBe(before);
  expect(run("plan", "--save", "../after").stdout).toContain('"review":true');
  expect(run("update", "--plan", "../after").status).toBe(0);
  expect(read("headline")).toBe("ORDERS");
  expect(read("extra")).toBe("additional");
  expect(run("plan").stdout).toContain('"changed":false');
});

test("a cold clone restores prepared output and runs a post task from the exact historical directory", ({
  world,
}) => {
  const { root, git, env, cli } = world;
  const src = path.join(root, "template");
  const dest = path.join(root, "project");
  const copy = path.join(root, "fresh");
  mkdirSync(src);
  writeFileSync(
    path.join(src, "afterborn.template.toml"),
    `format=1\n${preparation}${post}`
  );
  const input = path.join(src, "service");
  writeFileSync(input, "orders");
  chmodSync(input, 0o755);
  const init = ["init", src, dest];
  const fromRoot = (...args: string[]) => cli(root, ...args, "--agent");
  const grant = approval(preview(fromRoot(...init, "--dry-run")), "title");

  expect(fromRoot("task", "prepare", ...init, "--approve", grant).status).toBe(
    0
  );

  const review = z
    .string()
    .parse(preview(fromRoot(...init, "--dry-run")).reviewId);

  expect(fromRoot(...init, "--review", review, "--yes").status).toBe(0);

  writeFileSync(path.join(dest, "headline"), "customized");
  git(dest, "commit", "--amend", "-am", "customize");
  git(root, "clone", "--no-local", dest, copy);
  Object.assign(env, { AFTERBORN_CACHE_DIR: path.join(root, "cold") });
  const ignored = path.join(src, "docs/.afterborn");
  mkdirSync(ignored, { recursive: true });
  writeFileSync(path.join(ignored, "note"), "ignored");
  const fresh = (...args: string[]) => cli(copy, ...args, "--agent");
  const restore = ["task", "restore", "--offline"];

  expect(fresh("check", "--frozen").stdout).toContain("TASK_BASE_MISSING");

  const token = approval(preview(fresh(...restore, "--dry-run")), "title");
  const report = approval(preview(fresh(...reportArgs, "--dry-run")), "report");
  writeFileSync(input, "changed");

  expect(fresh(...restore, "--approve", token).stdout).toContain("STALE_PLAN");
  expect(fresh(...reportArgs, "--approve", report).stdout).toContain(
    "STALE_PLAN"
  );
  expect(existsSync(path.join(root, "report.txt"))).toBeFalsy();

  writeFileSync(input, "orders");
  chmodSync(input, 0o655);
  writeFileSync(path.join(ignored, "bad.ab"), "{{ missing }}");

  expect(fresh(...restore, "--approve", token)).toMatchObject({ status: 0 });
  expect(fresh("check", "--frozen")).toMatchObject({ status: 0 });
  expect(fresh(...reportArgs, "--approve", report)).toMatchObject({
    status: 0,
  });
  expect(readFileSync(path.join(root, "report.txt"), "utf-8")).toBe(
    "Report orders"
  );
  expect(readFileSync(path.join(copy, "headline"), "utf-8")).toBe("customized");
  expect(git(copy, "status", "--porcelain")).toBe("");
});

test("a fresh clone can restore a missing prepared baseline without replacing local work", ({
  world,
}) => {
  const { root, git, env, cli } = world;
  const { src, dest, publish, run } = fixture(world);
  publish(preparation);
  const base = git(src, "rev-parse", "HEAD");
  git(root, "init", "-b", "main", dest);
  writeFileSync(path.join(dest, "service"), "orders");
  writeFileSync(path.join(dest, "headline"), "locally customized");
  world.commitAll(dest, "project");
  const args = ["adopt", src, "--base", base];
  const grant = approval(preview(run(...args, "--dry-run")), "title");

  expect(run("task", "prepare", ...args, "--approve", grant).status).toBe(0);

  const ready = preview(run(...args, "--dry-run"));

  expect(
    run(...args, "--yes", "--review", z.string().parse(ready.planId)).status
  ).toBe(0);

  const copy = path.join(root, "fresh");
  git(root, "clone", "--no-local", dest, copy);

  expect(cli(copy, "check", "--frozen", "--agent").status).toBe(0);
  expect(
    preview(cli(copy, "task", "restore", "--dry-run", "--agent")).tasks
  ).toStrictEqual([]);

  env.HOME = path.join(root, "new-home");
  mkdirSync(env.HOME);
  const fresh = (...opts: string[]) => cli(copy, ...opts, "--agent");

  expect(fresh("check", "--frozen").stdout).toContain("TASK_BASE_MISSING");

  const before = git(copy, "rev-parse", "HEAD");

  const restore = approval(
    preview(fresh("task", "restore", "--dry-run", "--offline")),
    "title"
  );

  expect(fresh("task", "restore", "--approve", grant).stdout).toContain(
    "TASK_APPROVAL"
  );
  expect(
    fresh("task", "restore", "--approve", restore, "--offline")
  ).toMatchObject({ status: 0 });
  expect(git(copy, "rev-parse", "HEAD")).toBe(before);
  expect(git(copy, "status", "--porcelain")).toBe("");
  expect(readFileSync(path.join(copy, "headline"), "utf-8")).toBe(
    "locally customized"
  );
  expect(fresh("check", "--frozen")).toMatchObject({ status: 0 });
  expect(fresh("plan").stdout).toContain('"changed":false');
  expect(preview(fresh("task", "restore", "--dry-run")).tasks).toStrictEqual(
    []
  );
});

test("a task may only point at its accepted raw output", ({ world }) => {
  const { git } = world;
  const { dest, read, run } = preparedProject(world);
  const original = read("afterborn.lock");

  const modified = original.replace(
    /"outputBlob": "[a-f0-9]+"/u,
    `"outputBlob": "${git(dest, "rev-parse", "HEAD:service")}"`
  );

  expect(modified).not.toBe(original);

  writeFileSync(path.join(dest, "afterborn.lock"), modified);
  git(dest, "commit", "-am", "inconsistent task record");

  expect(run("check", "--frozen").stdout).toContain("INVALID_LOCK");
  expect(run("plan").stdout).toContain("INVALID_LOCK");

  const data = z.record(z.string(), z.json()).parse(JSON.parse(original));
  const pins = z.array(z.record(z.string(), z.json())).parse(data.sources);

  for (const row of pins) {
    delete row.tasks;
  }

  data.sources = pins;
  writeFileSync(
    path.join(dest, "afterborn.lock"),
    `${JSON.stringify(data, null, 2)}\n`
  );
  git(dest, "commit", "-am", "orphaned output");

  expect(run("check", "--frozen").stdout).toContain("INVALID_LOCK");
});

test("a committed recipe report runs offline without the original snapshot and identifies its release", ({
  world,
}) => {
  const { root, git } = world;
  const { dest, run, fromRoot } = fixture(world);
  const snapshot = path.join(root, "snapshot");
  mkdirSync(snapshot);
  writeFileSync(path.join(snapshot, "service"), "orders");
  const recipe = path.join(root, "recipe.toml");
  writeFileSync(recipe, `format=1\n${post}`);

  expect(
    fromRoot("init", snapshot, dest, "--yes", "--recipe", recipe)
  ).toMatchObject({ status: 0 });

  renameSync(snapshot, path.join(root, "moved"));

  const args = [...reportArgs, "--offline"];
  const review = run(...args, "--dry-run");
  const grant = approval(preview(review), "report");

  expect(run(...args, "--approve", grant).status).toBe(0);

  const head = git(dest, "rev-parse", "HEAD");

  const { sources } = z
    .object({ sources: z.tuple([z.object({ revision: z.string() })]) })
    .parse(
      JSON.parse(readFileSync(path.join(dest, "afterborn.lock"), "utf-8"))
    );

  const status = run("task", "status");

  expect(status.stdout).toContain(head);
  expect(status.stdout).toContain(sources[0].revision);
  expect(world.cli(dest, "task", "status").stdout).toContain(
    sources[0].revision
  );
  expect(readFileSync(path.join(root, "report.txt"), "utf-8")).toBe(
    "Report orders"
  );
});

test("the CLI response schema checks a task's state, exact hash lengths, and report destination", ({
  world,
}) => {
  const { run, init, fromRoot, publish } = fixture(world);
  publish(post);

  expect(fromRoot(...init, "--yes").status).toBe(0);

  const report = run(...reportArgs, "--dry-run");

  expect(report.status).toBe(0);

  const value = report.stdout;

  const broken = [
    value.replace(/"destination":"[^"]+",/u, ""),
    value.replace(/"approval":"[a-f0-9]+",/u, ""),
    value.replace(/"approval":"[a-f0-9]+"/u, `"approval":"${"a".repeat(40)}"`),
    value.replace(
      /"scriptHash":"[a-f0-9]+"/u,
      `"scriptHash":"${"a".repeat(40)}"`
    ),
    value.replace('"state":"ready"', '"state":"prepared"'),
  ];

  for (const response of broken) {
    expect(response).not.toBe(value);
    expect(() => parseReply(response, 0, "task")).toThrow(TypeError);
  }
});

test("the CLI response schema rejects a restore-only request or a mismatched revision inside a preview", ({
  world,
}) => {
  const { run, ready, grant } = preparedProject(world);
  const plan = run("plan");

  expect(plan.status).toBe(0);

  const missing = `"state":"missing","head":"${"a".repeat(40)}","approval":"${grant}"`;

  for (const output of [ready, plan]) {
    expect(() =>
      parseReply(output.stdout.replace('"state":"prepared"', missing), 0)
    ).toThrow(TypeError);
    expect(() =>
      parseReply(
        output.stdout.replace(
          /"state":"prepared","workspace":"isolated-memory","revision":"[a-f0-9]+"/u,
          `"state":"prepared","workspace":"isolated-memory","revision":"${"a".repeat(40)}"`
        ),
        0
      )
    ).toThrow(TypeError);
  }
});

test("a changed directory that acquired a new task cannot be restored as a historical task", ({
  world,
}) => {
  const { root, git, env, cli } = world;
  const { dest, fromRoot } = fixture(world);
  const snapshot = path.join(root, "snapshot");
  mkdirSync(snapshot);
  writeFileSync(path.join(snapshot, "service"), "historical");
  writeFileSync(path.join(snapshot, "afterborn.template.toml"), "format=1\n");

  expect(fromRoot("init", snapshot, dest, "--yes").status).toBe(0);

  writeFileSync(path.join(dest, "service"), "mine");
  world.commitAll(dest, "customize");
  const fresh = path.join(root, "copy");
  git(root, "clone", "--depth", "1", `file://${dest}`, fresh);
  env.HOME = path.join(root, "isolated");
  mkdirSync(env.HOME);
  writeFileSync(
    path.join(snapshot, "afterborn.template.toml"),
    `format=1\n${preparation}`
  );

  expect(cli(fresh, "check", "--frozen", "--agent").stdout).toContain(
    "BASE_UNAVAILABLE"
  );
  expect(
    preview(cli(fresh, "task", "restore", "--dry-run", "--agent")).tasks
  ).toStrictEqual([]);
});

test.for(["sha1", "sha256"])(
  "the CLI response schema checks the bytes of a %s prepared output whose name begins with dashes",
  (format, { world }) => {
    const { git, root, cli } = world;
    const dir = path.join(root, "starter");
    git(root, "init", "-b", "main", `--object-format=${format}`, dir);
    writeFileSync(path.join(dir, "service"), "river\n");
    writeFileSync(
      path.join(dir, "afterborn.template.toml"),
      `format=1\n${preparation.replace('output="headline"', 'output="--report"')}`
    );
    world.commitAll(dir, "declare output");
    const args = ["init", dir, "orders"];
    const previewArgs = [...args, "--dry-run", "--agent"];
    const token = approval(preview(cli(root, ...previewArgs)), "title");

    expect(
      cli(root, "task", "prepare", ...args, "--approve", token).status
    ).toBe(0);

    const shown = cli(root, ...previewArgs, "--show", "./--report");
    const ready = parseReply(shown.stdout, shown.status, "init");

    if (
      ready.command !== "init" ||
      ready.status !== "ok" ||
      ready.result.changed ||
      !ready.result.preview
    ) {
      throw new Error(shown.stdout);
    }

    const { files, preview: file } = ready.result;

    expect(file.path).toBe("--report");
    expect(file.text).toBe("RIVER\n");

    const previewBlob = (text: string) => {
      const input = path.join(root, "preview");
      writeFileSync(input, text);

      return git(dir, "hash-object", "--no-filters", "--", input);
    };

    const withText = (
      text: string,
      blob = previewBlob(text),
      digest = hash("sha256", text)
    ) => {
      const result = {
        ...ready.result,
        preview: { ...file, blob, text, digest },
        files: files.map((entry) =>
          entry.path === file.path ? { ...entry, blob } : entry
        ),
      };

      return parseReply(JSON.stringify({ ...ready, result }), 0, "init");
    };

    expect(() => withText("changed", file.blob, file.digest)).toThrow(
      TypeError
    );
    expect(() => withText("changed", file.blob)).toThrow(TypeError);
    expect(() => withText(file.text, file.blob, "a".repeat(64))).toThrow(
      TypeError
    );
    expect(() => withText("one\0two")).toThrow(TypeError);
    expect(() => withText("ü".repeat(131_073))).toThrow(TypeError);
    expect(withText("ü".repeat(131_072)).status).toBe("ok");
    expect(
      cli(
        root,
        ...args,
        "--yes",
        "--review",
        z.string().parse(ready.result.reviewId)
      ).status
    ).toBe(0);
    expect(readFileSync(path.join(root, "orders", "--report"), "utf-8")).toBe(
      file.text
    );
  }
);
