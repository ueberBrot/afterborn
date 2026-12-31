import { mkdirSync, writeFileSync, existsSync } from "node:fs";
import path from "node:path";

import { expect } from "vite-plus/test";
import { z } from "zod";

import { parseReply } from "../support/protocol.ts";
import { test } from "../support/world.ts";
import { block, claim, descriptor, pipeline, server, setup } from "./policy.ts";

const owners = (id: string) =>
  claim("shared.yml", "deep-merge", `keys=["${id}"]`, id) +
  claim("shared.toml", "deep-merge", `keys=["${id}"]`, id) +
  claim("sections", "managed-block", `start="# ${id}"\nend="# /${id}"`, id) +
  claim("tools", "append-unique", "", id);

const inputs = (id: string, version: number, common = true) => ({
  "shared.yml": `${id}: ${version}\n`,
  "shared.toml": `${id} = ${version}\n`,
  sections: `# ${id}\n${version}\n# /${id}\n`,
  tools: `${id}-${version}\n${common ? "shared\n" : ""}`,
});

test("pruning a layer leaves every shared file intact and deletes its exclusive file", ({
  world,
}) => {
  const { init, run, read, dst, rules, publish } = setup(world);
  const ci = path.join(world.root, "ci");
  world.git(world.root, "init", "-b", "main", ci);
  const shared = inputs("app", 1);
  publish(shared);
  publish({ ...inputs("ci", 1), "ci.sh": "run\n" }, ci);

  expect(init(owners("app")).status).toBe(0);

  writeFileSync(rules, owners("ci"));

  expect(run("add", ci, "--as", "ci", "--owners", rules, "--yes").status).toBe(
    0
  );

  const original = Object.keys(shared).map(read);
  const preview = run("remove", "ci", "--prune", "--dry-run");
  const reply = parseReply(preview.stdout, preview.status, "remove");

  if (
    reply.command !== "remove" ||
    reply.status !== "ok" ||
    !("actions" in reply.result)
  ) {
    throw new Error(preview.stdout);
  }

  expect(reply.result.drift).toStrictEqual(
    Object.keys(shared)
      .toSorted()
      .map((file) => ({ path: file, local: "unchanged" }))
  );
  expect(read("ci.sh")).toBe("run\n");
  expect(run("remove", "ci", "--prune", "--yes").status).toBe(0);
  expect(Object.keys(shared).map(read)).toStrictEqual(original);
  expect(existsSync(path.join(dst, "ci.sh"))).toBeFalsy();
  expect(run("check", "--frozen").status).toBe(0);
});

test("a prune preview distinguishes leaving the inventory from deleting a structured file", ({
  world,
}) => {
  const { init, run, read, dst, publish } = setup(world);
  publish({ "app.json": server(80) });

  expect(
    init(claim("app.json", "deep-merge", 'keys=["server.port"]')).status
  ).toBe(0);

  const args = ["remove", "app", "--prune"];
  const preview = world.cli(dst, ...args, "--dry-run");

  expect(preview.status).toBe(0);
  expect(preview.stdout).toContain(
    '"app.json"  (remove from inventory, modify file)'
  );

  const agent = run(...args, "--dry-run");
  const reply = parseReply(agent.stdout, agent.status, "remove");

  if (
    reply.command !== "remove" ||
    reply.status !== "ok" ||
    !("actions" in reply.result)
  ) {
    throw new Error(agent.stdout);
  }

  expect(
    reply.result.actions.find((item) => item.path === "app.json")
  ).toMatchObject({ kind: "delete" });
  expect(run(...args, "--yes").status).toBe(0);
  expect(JSON.parse(read("app.json"))).toMatchObject({ private: false });
  expect(read("app.json")).not.toContain('"port"');
});

test("shared TOML, YAML, blocks and lists retain local content across selective updates", ({
  world,
}) => {
  const { init, run, read, dst, rules, publish } = setup(world);
  const ci = path.join(world.root, "ci");
  world.git(world.root, "init", "-b", "main", ci);

  publish(inputs("app", 1));
  publish(inputs("ci", 1), ci);

  expect(init(owners("app")).status).toBe(0);

  writeFileSync(rules, owners("ci"));

  expect(
    run("add", ci, "--as", "ci", "--owners", rules, "--yes")
  ).toMatchObject({ status: 0 });

  publish(
    {
      "shared.yml": `${read("shared.yml")}mine: true\n`,
      "shared.toml": `${read("shared.toml")}mine = true\n`,
      sections: `${read("sections")}# local\n`,
      tools: `${read("tools")}local\n`,
    },
    dst
  );
  publish(inputs("app", 2, false));
  publish(inputs("ci", 3, false), ci);
  const plan = run("plan", "--source", "app", "--save", "../revision");
  const preview = parseReply(plan.stdout, plan.status, "plan");

  if (preview.command !== "plan" || preview.status !== "ok") {
    throw new Error(plan.stdout);
  }

  expect(
    preview.result.actions.find((a) => a.path === "afterborn.lock")
  ).toMatchObject({ local: "unchanged", outcome: "apply" });
  expect(run("update", "--plan", "../revision")).toMatchObject({ status: 0 });
  expect(read("tools").split("\n").filter(Boolean).toSorted()).toStrictEqual([
    "app-2",
    "ci-1",
    "local",
    "shared",
  ]);
  expect(read("shared.toml")).toContain("ci = 1");
  expect(run("update", "--source", "ci", "--yes")).toMatchObject({ status: 0 });
  expect(read("shared.yml")).toBe("app: 2\nci: 3\nmine: true\n");
  expect(read("shared.toml")).toBe("app = 2\nci = 3\nmine = true\n");
  expect(read("sections")).toBe("# app\n2\n# /app\n# ci\n3\n# /ci\n# local\n");
  expect(read("tools")).toBe("local\napp-2\nci-3\n");
  expect(run("plan").stdout).toContain('"changed":false');
});

test.for([
  {
    file: "z.json",
    first: '{"port":80}',
    second: '{"port":9000,"node":26}',
    app: claim("z.json", "deep-merge", 'keys=["port"]'),
    ci: claim("z.json", "deep-merge", 'keys=["node"]', "ci"),
    code: "OVERLAPPING_KEYS",
  },
  {
    file: "blocks",
    first: block(1),
    second: `${block(99)}# ci\nnode=26\n# /ci\n`,
    app: claim(
      "blocks",
      "managed-block",
      'start="# service"\nend="# /service"'
    ),
    ci: claim("blocks", "managed-block", 'start="# ci"\nend="# /ci"', "ci"),
    code: "INVALID_BLOCK",
  },
])(
  "a remaining layer cannot supply another source's missing content in $file",
  ({ file, first, second, app, ci, code }, { world }) => {
    const { init, run, read, dst, rules, publish } = setup(world);
    const other = path.join(world.root, "ci");
    world.git(world.root, "init", "-b", "main", other);
    publish({ [file]: first, keep: "present" });
    publish({ [file]: second }, other);

    expect(init(app).status).toBe(0);

    writeFileSync(rules, ci);

    expect(
      run("add", other, "--as", "ci", "--owners", rules, "--yes")
    ).toMatchObject({ status: 0 });

    const before = read(file);
    const head = world.git(dst, "rev-parse", "HEAD");
    publish({ [file]: null });

    expect(run("update", "--source", "app", "--yes").stdout).toContain(code);
    expect(read(file)).toBe(before);
    expect(world.git(dst, "rev-parse", "HEAD")).toBe(head);
  }
);

test("detaching the first contributor keeps the next layer's file order stable", ({
  world,
}) => {
  const { init, run, rules, publish } = setup(world);
  const other = path.join(world.root, "ci");
  world.git(world.root, "init", "-b", "main", other);
  publish({ "z.json": server(80) });
  publish({ "z.json": pipeline(24), "a.txt": "first" }, other);

  expect(
    init(claim("z.json", "deep-merge", 'keys=["server.port"]')).status
  ).toBe(0);

  writeFileSync(rules, claim("z.json", "deep-merge", 'keys=["ci.node"]', "ci"));

  expect(
    run("add", other, "--as", "ci", "--owners", rules, "--yes").status
  ).toBe(0);
  expect(run("remove", "app", "--yes").status).toBe(0);
  expect(run("plan").stdout).toContain('"changed":false');
});

test.for([
  { input: "item", label: "missing final newline" },
  { input: "item\nitem\n", label: "repetitions" },
])(
  "normalized lists with $label stay pristine and can be pruned",
  ({ input }, { world }) => {
    const { init, run, read, dst, publish } = setup(world);
    publish({ tools: input });

    expect(init(claim("tools", "append-unique")).status).toBe(0);
    expect(read("tools")).toBe("item\n");
    expect(run("explain", "tools").stdout).toContain('"local":"unchanged"');
    expect(run("plan").stdout).toContain('"changed":false');
    expect(run("remove", "app", "--prune", "--yes")).toMatchObject({
      status: 0,
    });
    expect(existsSync(path.join(dst, "tools"))).toBeFalsy();
  }
);

test("an earlier format-1 list baseline remains readable and upgrades during update", ({
  world,
}) => {
  const { init, run, read, dst, input, local, commit, publish } = setup(world);
  publish({ tools: "item\nitem\n" });

  expect(init(claim("tools", "append-unique")).status).toBe(0);

  const row = z.record(z.string(), z.json());
  const previous = row.parse(JSON.parse(read("afterborn.lock")));
  const files = z.array(row).parse(previous.files);
  const original = row.parse(files[0]);
  original.blob = world.git(input, "rev-parse", "HEAD:tools");
  delete original.parts;
  previous.files = [original];
  previous.pristineTree = world.git(input, "rev-parse", "HEAD^{tree}");
  local("afterborn.lock", `${JSON.stringify(previous, null, 2)}\n`);
  commit(dst);

  expect(run("check", "--frozen")).toMatchObject({ status: 0 });
  expect(run("update", "--yes")).toMatchObject({ status: 0 });
  expect(read("tools")).toBe("item\n");
  expect(read("afterborn.lock")).toContain('"parts"');
  expect(run("check", "--frozen").status).toBe(0);
  expect(run("plan").stdout).toContain('"changed":false');
});

test("a pending task cannot take another source's path before approval", ({
  world,
}) => {
  const { init, dst, publish, read, run } = setup(world);
  const ci = path.join(world.root, "ci");
  world.git(world.root, "init", "-b", "main", ci);
  publish({ base: "base", headline: "article" });
  publish({ [descriptor]: "format=1\n", service: "ci\n" }, ci);

  expect(init(claim("base", "preserve")).status).toBe(0);
  expect(run("add", ci, "--as", "ci", "--yes").status).toBe(0);

  const before = world.git(dst, "rev-parse", "HEAD");
  publish({ headline: null });
  publish(
    {
      [descriptor]: `format=1
[[tasks]]
id="title"
phase="prepare"
input="service"
output="headline"
script="return input"
`,
    },
    ci
  );
  const stopped = run("plan", "--save", "../review");

  const [error] = parseReply(
    stopped.stdout,
    stopped.status,
    "plan"
  ).diagnostics;

  expect(error).toMatchObject({
    code: "OWNER_TRANSFER",
    projectState: "unchanged",
  });
  expect(error?.message).toContain("headline");
  expect(existsSync(path.join(world.root, "review"))).toBeFalsy();
  expect(world.git(dst, "rev-parse", "HEAD")).toBe(before);
  expect(read("headline")).toBe("article");
});

test("pending task outputs need shared ownership at their project destination before approval", ({
  world,
}) => {
  const { init, input, publish, read, rules, run } = setup(world);
  const ci = path.join(world.root, "ci");
  const output = "docs/headline";
  mkdirSync(path.join(input, "docs"));
  publish({ [output]: "base\n", "docs/report": "existing\n" });

  expect(init(claim("docs/report", "preserve")).status).toBe(0);

  world.git(world.root, "init", "-b", "main", ci);
  publish(
    {
      service: "ci\n",
      [descriptor]: `format=1
[[tasks]]
id="title"
phase="prepare"
input="service"
output="headline"
script="return input"
[[tasks]]
id="summary"
phase="post"
input="service"
output="report"
script="return input"
`,
    },
    ci
  );

  const add = ["add", ci, "--as", "ci", "--dest", "docs"];
  const denied = run(...add, "--dry-run");

  expect(denied.status).toBe(5);
  expect(denied.stdout).toContain("OVERLAPPING_PATH");
  expect(denied.stdout).toContain(output);

  writeFileSync(
    rules,
    claim(output, "append-unique") + claim(output, "append-unique", "", "ci")
  );
  const shared = [...add, "--owners", rules];
  const preview = run(...shared, "--dry-run");
  const reply = parseReply(preview.stdout, preview.status, "add");

  if (
    reply.command !== "add" ||
    reply.status !== "ok" ||
    !("tasks" in reply.result)
  ) {
    throw new Error(preview.stdout);
  }

  const task = reply.result.tasks?.find((row) => row.state === "required");

  if (!task) {
    throw new Error(preview.stdout);
  }

  expect(reply.result.tasks).toMatchObject([
    { state: "required" },
    { state: "deferred" },
  ]);

  const approve = ["--approve", task.approval];

  expect(run("task", "prepare", ...add, ...approve).stdout).toContain(
    "OVERLAPPING_PATH"
  );
  expect(run("task", "prepare", ...shared, ...approve).status).toBe(0);
  expect(run(...shared, "--dry-run").stdout).toContain('"state":"prepared"');
  expect(read(output)).toBe("base\n");
});
