import { mkdirSync, writeFileSync, existsSync } from "node:fs";
import path from "node:path";

import { expect } from "vite-plus/test";

import { parseReply } from "../support/protocol.ts";
import { test } from "../support/world.ts";
import type { World } from "../support/world.ts";
import { claim, descriptor, setup } from "./policy.ts";

const first = {
  [descriptor]: 'format=1\nversion="1.0.0"\n',
  old: "original\n",
};

const moveToNew = {
  [descriptor]:
    'format=1\nversion="2.0.0"\n[[migrations]]\nat="2.0.0"\nid="move"\nkind="rename-path"\nfrom="old"\nto="new"\n',
};

const movingFile = (world: World, strategy?: string) => {
  const subject = setup(world);
  const { init, publish, dst, input } = subject;
  publish(first);

  const create =
    strategy === undefined
      ? world.cli(world.root, "init", input, dst, "--yes")
      : init(
          claim("old", strategy),
          ...(strategy === "manual" ? ["--take-upstream", "old"] : [])
        );

  expect(create.status).toBe(0);

  publish(moveToNew);

  return subject;
};

test.for(["preserve", "create-only", "manual"])(
  "a %s decision on the original path keeps its bytes during a migration",
  (strategy, { world }) => {
    const { dst, publish, run, read } = movingFile(world, strategy);
    publish({ old: "local\n" }, dst);
    const decide = strategy === "manual" ? ["--keep-local", "old"] : [];
    const plan = run("plan", "--save", "../review", ...decide);

    expect(plan.status).toBe(0);
    expect(run("update", "--plan", "../review").status).toBe(0);
    expect(read("old")).toBe("local\n");
    expect(read("new")).toBe("original\n");
    expect(run("check", "--frozen").status).toBe(0);
  }
);

test.for([
  {
    change: "deletion",
    path: "old",
    value: null,
    stage: ":1:new",
    content: "original",
  },
  {
    change: "addition",
    path: "new",
    value: "different\n",
    stage: ":2:new",
    content: "different",
  },
] as const)(
  "a rename with a local $change offers a reviewable, abortable conflict",
  ({ path: file, value, stage, content }, { world }) => {
    const { dst, publish, run } = movingFile(world);
    const before = publish({ [file]: value }, dst);
    const index = world.git(dst, "ls-files", "-s");
    const plan = run("plan", "--save", "../review");

    expect(plan.status).toBe(4);
    expect(JSON.parse(plan.stdout)).toMatchObject({
      result: { conflicts: ["new"] },
    });
    expect(
      run("update", "--plan", "../review", "--allow-conflicts").stdout
    ).toContain("pending_conflict");
    expect(world.git(dst, "show", ":3:new")).toBe("original");
    expect(world.git(dst, "show", stage)).toBe(content);
    expect(run("update", "--abort").status).toBe(0);
    expect(world.git(dst, "rev-parse", "HEAD")).toBe(before);
    expect(world.git(dst, "ls-files", "-s")).toBe(index);
    expect(world.git(dst, "status", "--porcelain")).toBe("");
  }
);

test("a rename can reuse an identical locally added destination", ({
  world,
}) => {
  const { dst, publish, run, read } = movingFile(world);
  publish({ new: "original\n" }, dst);

  expect(run("plan", "--save", "../review").status).toBe(0);
  expect(run("update", "--plan", "../review").status).toBe(0);
  expect(read("new")).toBe("original\n");
  expect(existsSync(path.join(dst, "old"))).toBeFalsy();
  expect(run("check", "--frozen").status).toBe(0);
});

test("a rename cannot silently drop an edit when the project already has the destination", ({
  world,
}) => {
  const { dst, read, publish, run } = movingFile(world);
  const before = publish({ old: "keep this\n", new: "original\n" }, dst);

  expect(run("plan", "--save", "../review").stdout).toContain("AMBIGUOUS_MOVE");
  expect(world.git(dst, "rev-parse", "HEAD")).toBe(before);
  expect(read("old")).toBe("keep this\n");
});

test("a project rename to the same destination retains a local edit", ({
  world,
}) => {
  const { dst, publish, run, read } = movingFile(world);
  publish({ old: null, new: "original\nmine\n" }, dst);
  const plan = run("plan", "--save", "../review");

  expect(plan.status).toBe(0);
  expect(run("update", "--plan", "../review").status).toBe(0);
  expect(read("new")).toBe("original\nmine\n");
  expect(run("check", "--frozen").status).toBe(0);
});

test.for(["three-way", "preserve"])(
  "a %s rename onto a locally added file cannot consume an unrelated deletion",
  (strategy, { world }) => {
    const { dst, init, publish, run, read } = setup(world);
    publish({ ...first, gone: "original\n" });

    expect(init(claim("old", strategy)).status).toBe(0);

    const head = publish({ gone: "my note\n", new: "original\n" }, dst);
    publish({ ...moveToNew, gone: null });

    expect(run("plan", "--save", "../review").stdout).toContain(
      "AMBIGUOUS_MOVE"
    );
    expect(run("update", "--yes").stdout).toContain("AMBIGUOUS_MOVE");
    expect(world.git(dst, "rev-parse", "HEAD")).toBe(head);
    expect(read("gone")).toBe("my note\n");
    expect(read("new")).toBe("original\n");
  }
);

test.for(["preserve", "create-only"])(
  "a %s destination cannot redirect an edit to an unrelated addition",
  (strategy, { world }) => {
    const { dst, init, publish, run, read } = setup(world);
    publish(first);

    expect(init(claim("new", strategy)).status).toBe(0);

    const head = publish({ old: "my note\n", new: "existing\n" }, dst);
    publish({ ...moveToNew, other: "original\n" });

    expect(run("plan", "--save", "../review").stdout).toContain(
      "AMBIGUOUS_MOVE"
    );
    expect(run("propose", "--dry-run").stdout).toContain("AMBIGUOUS_MOVE");
    expect(world.git(dst, "rev-parse", "HEAD")).toBe(head);
    expect(read("old")).toBe("my note\n");
    expect(read("new")).toBe("existing\n");
  }
);

test.for(["manual", "replace"])(
  "an explicit %s decision can replace an occupied migration target",
  (strategy, { world }) => {
    const { dst, init, publish, run, read } = setup(world);
    publish({ ...first, new: "first content\n" });
    const take = ["--take-upstream", "new"];

    expect(
      init(claim("new", strategy), ...(strategy === "manual" ? take : []))
        .status
    ).toBe(0);

    publish({ new: "mine\n" }, dst);
    publish({ ...moveToNew, new: null });

    expect(run("plan", ...take, "--save", "../review").status).toBe(0);
    expect(run("update", "--plan", "../review").status).toBe(0);
    expect(read("new")).toBe("original\n");
    expect(existsSync(path.join(dst, "old"))).toBeFalsy();
    expect(run("check", "--frozen").status).toBe(0);
  }
);

test("a protected destination still belongs to its own source", ({ world }) => {
  const { init, run, publish, rules, dst, read } = setup(world);
  const ci = path.join(world.root, "ci");
  world.git(world.root, "init", "-b", "main", ci);
  publish(first);
  publish({ new: "pipeline\n" }, ci);

  expect(init(claim("old", "three-way")).status).toBe(0);

  writeFileSync(rules, claim("new", "preserve", "", "ci"));

  expect(run("add", ci, "--as", "ci", "--owners", rules, "--yes").status).toBe(
    0
  );

  const head = world.git(dst, "rev-parse", "HEAD");
  publish({ ...moveToNew, old: null });

  const stopped = run("plan", "--save", "../review");

  expect(parseReply(stopped.stdout, stopped.status, "plan")).toMatchObject({
    diagnostics: [{ code: "OWNER_TRANSFER", projectState: "unchanged" }],
    nextActions: [{ argv: ["afterborn", "guide", "layers", "--json"] }],
  });
  expect(world.git(dst, "rev-parse", "HEAD")).toBe(head);
  expect(read("old")).toBe("original\n");
});

test("renaming a plain file onto an identical local addition cannot lose an edit", ({
  world,
}) => {
  const { init, run, publish, dst, read } = setup(world);
  publish({ old: "original\n" });

  expect(init(claim("old", "three-way")).status).toBe(0);

  const head = publish({ new: "original\n", old: "keep locally\n" }, dst);
  publish({ old: null, new: "original\n" });

  expect(run("plan", "--save", "../review").stdout).toContain("AMBIGUOUS_MOVE");
  expect(world.git(dst, "rev-parse", "HEAD")).toBe(head);
  expect(read("old")).toBe("keep locally\n");
});

const restoredTargets: {
  movement: string;
  change: Record<string, string | null>;
}[] = [
  { movement: "declared", change: { ...moveToNew, new: null } },
  { movement: "inferred", change: { old: null, new: "original\n" } },
];

test.for(
  restoredTargets.flatMap((item) =>
    ["manual", "replace"].map((strategy) => ({ ...item, strategy }))
  )
)(
  "$movement renames respect an explicit $strategy decision on a deleted target",
  ({ strategy, change }, { world }) => {
    const { dst, init, run, publish, read } = setup(world);
    publish({ ...first, new: "original destination\n" });
    const take = ["--take-upstream", "new"];

    expect(
      init(claim("new", strategy), ...(strategy === "manual" ? take : []))
        .status
    ).toBe(0);

    const head = publish({ old: "my own edits\n", new: null }, dst);
    publish(change);
    const review = run("plan", ...take, "--save", "../review");

    expect(review.status).toBe(5);

    const reply = parseReply(review.stdout, review.status, "plan");

    expect(reply.diagnostics.at(0)?.message).toContain('"new"');
    expect(reply).toMatchObject({
      diagnostics: [
        {
          code: "AMBIGUOUS_MOVE",
          projectState: "unchanged",
        },
      ],
      nextActions: [{ argv: ["afterborn", "guide", "migrations", "--json"] }],
    });
    expect(existsSync(path.join(world.root, "review"))).toBeFalsy();
    expect(world.git(dst, "status", "--porcelain")).toBe("");
    expect(world.git(dst, "rev-parse", "HEAD")).toBe(head);
    expect(read("old")).toBe("my own edits\n");
    expect(existsSync(path.join(dst, "new"))).toBeFalsy();
  }
);

const manualMigration = (world: World, destination: string) => {
  const subject = setup(world);
  const { dst, init, publish } = subject;
  publish({ ...first, new: destination });

  expect(
    init(
      claim("old", "manual") + claim("new", "manual"),
      "--take-upstream",
      "old",
      "--take-upstream",
      "new"
    ).status
  ).toBe(0);

  publish({ old: "my own edits\n", new: null }, dst);
  publish({ ...moveToNew, new: null });

  return subject;
};

test("separate ownership decisions can keep the edited old file and restore the upstream target", ({
  world,
}) => {
  const { run, read } = manualMigration(world, "original destination\n");

  expect(
    run(
      "plan",
      "--keep-local",
      "old",
      "--take-upstream",
      "new",
      "--save",
      "../review"
    ).status
  ).toBe(0);
  expect(run("diff", "--plan", "../review").status).toBe(0);
  expect(run("update", "--plan", "../review").status).toBe(0);
  expect(read("old")).toBe("my own edits\n");
  expect(read("new")).toBe("original\n");
  expect(run("check", "--frozen").status).toBe(0);
});

test.for([
  { retired: "new", destination: "new/child" },
  { retired: "new/child", destination: "new" },
])(
  "a rename to $destination can retire $retired and carry the local edit",
  ({ retired, destination }, { world }) => {
    const { publish, input, dst, read, run, commit } = setup(world);
    mkdirSync(path.dirname(path.join(input, retired)), { recursive: true });
    publish({ old: "original\n", [retired]: "no longer needed\n" });

    expect(world.cli(world.root, "init", input, dst, "--yes").status).toBe(0);

    publish({ old: "my custom text\n" }, dst);
    world.git(input, "rm", "--", retired);
    mkdirSync(path.dirname(path.join(input, destination)), { recursive: true });
    world.git(input, "mv", "old", destination);
    commit(input);

    expect(run("plan", "--save", "../review").status).toBe(0);
    expect(run("update", "--plan", "../review").status).toBe(0);
    expect(read(destination)).toBe("my custom text\n");
    expect(existsSync(path.join(dst, "old"))).toBeFalsy();
    expect(run("check", "--frozen").status).toBe(0);
  }
);

test("a rename into a retired file cannot discard local edits on that file", ({
  world,
}) => {
  const { publish, input, dst, read, run, commit } = setup(world);
  publish({ old: "original\n", new: "retire me\n" });

  expect(world.cli(world.root, "init", input, dst, "--yes").status).toBe(0);

  const head = publish({ new: "keep this\n" }, dst);
  world.git(input, "rm", "--", "new");
  mkdirSync(path.join(input, "new"));
  world.git(input, "mv", "old", "new/child");
  commit(input);

  expect(run("plan", "--save", "../review").status).toBe(5);
  expect(read("new")).toBe("keep this\n");
  expect(read("old")).toBe("original\n");
  expect(world.git(dst, "rev-parse", "HEAD")).toBe(head);
  expect(existsSync(path.join(world.root, "review"))).toBeFalsy();
});

test("move verification ignores merge defaults selected only for the temporary Git repository", ({
  world,
}) => {
  const { input, dst, publish, run, read } = setup(world);
  const base = "first\ntwo\nthree\nfour\nfive\nsix\nlast\n";
  publish({ old: base });

  expect(world.cli(world.root, "init", input, dst, "--yes").status).toBe(0);

  world.env.TMPDIR = path.join(world.root, "scratch");
  mkdirSync(world.env.TMPDIR);
  world.env.GIT_CONFIG_GLOBAL = path.join(world.home, "gitconfig");
  writeFileSync(
    world.env.GIT_CONFIG_GLOBAL,
    '[includeIf "gitdir:**/scratch/**"]\n  path = ~/scratch-only\n'
  );
  writeFileSync(
    path.join(world.home, "scratch-only"),
    "[merge]\n  default = binary\n"
  );
  publish({ old: base.replace("first", "local") }, dst);
  publish({ old: null, new: base.replace("last", "upstream") });

  expect(run("plan", "--save", "../review").status).toBe(0);
  expect(run("update", "--plan", "../review").status).toBe(0);
  expect(read("new")).toBe("local\ntwo\nthree\nfour\nfive\nsix\nupstream\n");
});

test("an unchanged manual destination stays deleted when the old path is kept", ({
  world,
}) => {
  const { dst, run, read } = manualMigration(world, first.old);

  expect(
    run("plan", "--keep-local", "old", "--take-upstream", "new").status
  ).toBe(2);
  expect(run("plan", "--keep-local", "old", "--save", "../review").status).toBe(
    0
  );
  expect(run("update", "--plan", "../review").status).toBe(0);
  expect(read("old")).toBe("my own edits\n");
  expect(existsSync(path.join(dst, "new"))).toBeFalsy();
});

test.for(["edit", "deletion"])(
  "a local %s cannot enter a conflict below a file Git must restore on abort",
  (change, { world }) => {
    const { publish, commit, dst, input, run, read } = setup(world);
    const content = "first\ntwo\nthree\nfour\nfive\nlast\n";
    publish({ old: content, new: "retired\n" });

    expect(world.cli(world.root, "init", input, dst, "--yes").status).toBe(0);

    const before = publish(
      { old: change === "edit" ? content.replace("first", "local") : null },
      dst
    );

    world.git(input, "rm", "--", "new");
    mkdirSync(path.join(input, "new"));
    world.git(input, "mv", "old", "new/child");
    writeFileSync(
      path.join(input, "new", "child"),
      content.replace("first", "upstream")
    );
    commit(input);
    const blocked = run("plan", "--save", "../review");

    expect(parseReply(blocked.stdout, blocked.status, "plan")).toMatchObject({
      exitCode: 5,
      diagnostics: [{ code: "CONFLICT_PARENT", projectState: "unchanged" }],
      nextActions: [{ argv: ["afterborn", "guide", "migrations", "--json"] }],
    });
    expect(run("update", "--yes", "--allow-conflicts").status).toBe(5);
    expect(existsSync(path.join(world.root, "review"))).toBeFalsy();
    expect(world.git(dst, "rev-parse", "HEAD")).toBe(before);
    expect(world.git(dst, "status", "--porcelain")).toBe("");
    expect(read("new")).toBe("retired\n");

    const prepared = publish({ new: null }, dst);
    const step = run("update", "--yes", "--allow-conflicts");

    expect(parseReply(step.stdout, step.status, "update")).toMatchObject({
      status: "pending_conflict",
      result: { canAbort: true, conflicts: ["new/child"] },
    });
    expect(run("update", "--abort").status).toBe(0);
    expect(world.git(dst, "rev-parse", "HEAD")).toBe(prepared);
    expect(world.git(dst, "status", "--porcelain")).toBe("");
  }
);
