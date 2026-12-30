import {
  mkdirSync,
  readFileSync,
  writeFileSync,
  unlinkSync,
  existsSync,
} from "node:fs";
import path from "node:path";

import { expect } from "vite-plus/test";
import { z } from "zod";

import { parseReply } from "../support/protocol.ts";
import { checkTrace } from "../support/trace.ts";
import { test } from "../support/world.ts";
import type { World } from "../support/world.ts";

const claim = (file: string, strategy: string, params = "", id = "app") => `
[[owners]]
source="${id}"
path="${file}"
strategy="${strategy}"
${params}
`;

const pipeline = (version: number) =>
  `{"ci":{"node":${version}},"unrelated":true}\n`;

const server = (port: number) =>
  `{"server":{"port":${port}},"private":false}\n`;

const block = (v: number) => `# service\nport=${v}\n# /service\n`;

const setup = (world: World) => {
  const { git, root, cli } = world;
  const dst = path.join(root, "project");
  const input = path.join(root, "app");
  const rules = path.join(root, "claims.toml");
  const run = (...args: string[]) => cli(dst, ...args, "--agent");

  const commit = (dir: string) => world.commitAll(dir, "revision");

  const read = (file: string) => readFileSync(path.join(dst, file), "utf-8");

  const local = (file: string, content: string) => {
    writeFileSync(path.join(dst, file), content);
  };

  const publish = (files: Record<string, string | null>, dir = input) => {
    for (const [key, value] of Object.entries(files)) {
      const target = path.join(dir, key);

      if (value === null) {
        unlinkSync(target);
      } else {
        writeFileSync(target, value);
      }
    }

    return commit(dir);
  };

  const init = (owners: string, ...args: string[]) => {
    writeFileSync(rules, owners);

    return cli(
      root,
      "init",
      input,
      dst,
      "--yes",
      "--agent",
      "--owners",
      rules,
      ...args
    );
  };

  git(root, "init", "-b", "main", input);

  return { dst, input, rules, read, run, commit, local, publish, init };
};

test("seed once and preserve protect downstream bytes through deletion and reintroduction", ({
  world,
}) => {
  const { publish, init, dst, read, run, local, commit } = setup(world);
  publish({ seed: "created", protected: "owned", normal: "before" });

  expect(
    init(claim("seed", "create-only") + claim("protected", "preserve"))
  ).toMatchObject({ status: 0 });
  expect(read("seed")).toBe("created");

  unlinkSync(path.join(dst, "seed"));
  local("protected", "downstream");
  commit(dst);
  publish({ seed: null, protected: null, normal: "second" });

  expect(run("update", "--yes")).toMatchObject({ status: 0 });
  expect(read("protected")).toBe("downstream");

  publish({ seed: "again", protected: "overwritten", normal: "third" });
  const plan = run("plan");

  expect(plan.stdout).toContain("ownership_policy");
  expect(run("diff", "--upstream").stdout).toContain("+overwritten");
  expect(run("diff").stdout).not.toContain("+overwritten");
  expect(run("update", "--yes")).toMatchObject({ status: 0 });
  expect(read("normal")).toBe("third");
  expect(existsSync(path.join(dst, "seed"))).toBeFalsy();
  expect(read("protected")).toBe("downstream");
  expect(run("check", "--frozen")).toMatchObject({ status: 0 });
});

test("a shallow clone needs history before marking an omitted file as supplied", ({
  world,
}) => {
  const { publish, init, dst, read } = setup(world);
  const { git, root, cli } = world;
  const copy = path.join(root, "shallow");
  publish({ omitted: "first seed" });

  expect(
    init(claim("omitted", "manual"), "--keep-local", "omitted").status
  ).toBe(0);

  git(root, "clone", "--no-local", "--depth=1", dst, copy);
  publish(
    {
      "afterborn.toml": read("afterborn.toml").replace(
        '"manual"',
        '"create-only"'
      ),
    },
    copy
  );
  const before = git(copy, "rev-parse", "HEAD");
  const stopped = cli(copy, "update", "--yes", "--agent");

  const reply = parseReply(stopped.stdout, stopped.status, "update");

  if (reply.status !== "error") {
    throw new Error(stopped.stdout);
  }

  const [error] = reply.diagnostics;

  expect(error).toMatchObject({
    code: "HISTORY_REQUIRED",
    projectState: "unchanged",
  });
  expect(error?.message).toContain("omitted");
  expect(error?.fix).toContain("git fetch --unshallow");
  expect(git(copy, "rev-parse", "HEAD")).toBe(before);
  expect(git(copy, "status", "--porcelain")).toBe("");

  git(copy, "fetch", "--unshallow");

  expect(cli(copy, "update", "--yes").status).toBe(0);
  expect(readFileSync(path.join(copy, "omitted"), "utf-8")).toBe("first seed");
});

test("switching to create-only respects deletions and supplies previously omitted files", ({
  world,
}) => {
  const { publish, init, dst, read, run } = setup(world);
  const manual = ["accepted", "omitted", "unchanged"];
  publish({ regular: "v1", accepted: "v1", omitted: "v1", unchanged: "v1" });

  expect(
    init(
      manual.map((file) => claim(file, "manual")).join(""),
      "--take-upstream",
      "accepted",
      "--keep-local",
      "omitted",
      "--keep-local",
      "unchanged"
    ).status
  ).toBe(0);

  const config = read("afterborn.toml").replaceAll(
    'strategy="manual"',
    'strategy="create-only"'
  );

  publish(
    {
      regular: null,
      accepted: null,
      "afterborn.toml":
        config +
        claim("regular", "create-only") +
        claim("fresh", "create-only"),
    },
    dst
  );
  publish({ regular: "v2", accepted: "v2", omitted: "v2", fresh: "new" });

  expect(run("plan", "--save", "../review").status).toBe(0);
  expect(run("update", "--plan", "../review").status).toBe(0);
  expect(existsSync(path.join(dst, "regular"))).toBeFalsy();
  expect(existsSync(path.join(dst, "accepted"))).toBeFalsy();
  expect(read("omitted")).toBe("v2");
  expect(read("unchanged")).toBe("v1");
  expect(read("fresh")).toBe("new");
  expect(run("check", "--frozen").status).toBe(0);
  expect(run("plan").stdout).toContain('"changed":false');
});

test("manual and replacement policies require new path-specific decisions on every divergence", ({
  world,
}) => {
  const { publish, init, dst, read, run, local, commit } = setup(world);
  publish({ config: "first", manual: "m1" });
  const rules = claim("manual", "manual") + claim("config", "replace");

  expect(init(rules).stdout).toContain("DECISION_REQUIRED");
  expect(init(rules, "--take-upstream", "manual").status).toBe(0);

  local("config", "edited");
  const before = commit(dst);
  publish({ config: "second", manual: "m2" });

  expect(run("update", "--yes").stdout).toContain("DECISION_REQUIRED");
  expect(run("plan", "--keep-local", "config").stdout).toContain(
    "DECISION_REQUIRED"
  );

  const replacement = run("plan", "--keep-local", "manual");
  const reply = parseReply(replacement.stdout, replacement.status, "plan");

  expect(reply.diagnostics.at(0)?.code).toBe("DECISION_REQUIRED");
  expect(reply.diagnostics.at(0)?.message).toContain(
    '"config" — replacing the file would discard local changes'
  );
  expect(
    run("plan", "--keep-local", "config", "--take-upstream", "config").status
  ).toBe(2);
  expect(world.git(dst, "rev-parse", "HEAD")).toBe(before);

  const plan = run(
    "plan",
    "--keep-local",
    "manual",
    "--take-upstream",
    "config",
    "--save",
    "../review"
  );

  expect(plan).toMatchObject({ status: 0 });
  expect(plan.stdout).toContain("decisions");
  expect(run("update", "--plan", "../review")).toMatchObject({ status: 0 });
  expect(read("config")).toBe("second");
  expect(read("manual")).toBe("m1");
  expect(run("plan").stdout).toContain('"changed":false');

  publish({ config: "third", manual: "m3" });

  expect(run("update", "--yes").stdout).toContain("DECISION_REQUIRED");
  expect(
    run("plan", "--take-upstream", "manual", "--save", "../next").status
  ).toBe(0);
  expect(run("update", "--plan", "../next").status).toBe(0);
  expect(read("manual")).toBe("m3");
});

test("a config has independent upstream owners, preserved project edits and replayable isolated pins", ({
  world,
}) => {
  const { root, git, cli, env } = world;
  const { publish, init, dst, read, run, local, commit, rules } = setup(world);
  const ci = path.join(root, "ci");
  git(root, "init", "-b", "main", ci);
  const config = "service.json";
  const trace: string[] = [];

  const content = z.object({
    server: z.object({ port: z.int() }),
    ci: z.object({ node: z.int() }).optional(),
    private: z.string(),
  });

  const record = (action: string) => {
    const { stdout, status } = run("explain", config);
    const reply = parseReply(stdout, status, "explain");

    if (
      reply.command !== "explain" ||
      reply.status !== "ok" ||
      !("owners" in reply.result)
    ) {
      throw new Error(stdout);
    }

    const { owners } = reply.result;
    const keys = owners.flatMap((owner) => owner.keys ?? []);
    const value = content.parse(JSON.parse(git(dst, "show", `HEAD:${config}`)));

    const state = {
      port: value.server.port,
      node: value.ci?.node ?? 0,
      app: owners.some(
        (owner) =>
          owner.source === "app" && (owner.keys ?? []).includes("server.port")
      ),
      ci: owners.some(
        (owner) =>
          owner.source === "ci" && (owner.keys ?? []).includes("ci.node")
      ),
      local: value.private === "local",
      overlap: new Set(keys).size !== keys.length,
    };

    trace.push(JSON.stringify({ action: `Layers::${action}`, state }));
  };

  publish({ [config]: server(80) });
  publish({ [config]: pipeline(24) }, ci);

  expect(init(claim(config, "deep-merge", 'keys=["server.port"]')).status).toBe(
    0
  );

  local(config, '{\n  "server": {"port":80},\n  "private" : "local"\n}\n');
  commit(dst);
  record("init");
  writeFileSync(rules, claim(config, "deep-merge", 'keys=["server"]', "ci"));

  expect(
    run("add", "../ci", "--as", "ci", "--owners", rules, "--dry-run").stdout
  ).toContain("OVERLAPPING_KEYS");

  record("preview");
  writeFileSync(rules, claim(config, "deep-merge", 'keys=["ci.node"]', "ci"));

  expect(
    run("add", "../ci", "--as", "ci", "--owners", rules, "--yes")
  ).toMatchObject({ status: 0 });
  expect(read(config)).toContain('"private" : "local"');
  expect(JSON.parse(read(config))).toStrictEqual({
    server: { port: 80 },
    ci: { node: 24 },
    private: "local",
  });
  expect(run("explain", config).stdout).toContain("ci.node");

  record("share");
  const next = publish({ [config]: server(90) });
  publish({ [config]: pipeline(26) }, ci);

  expect(run("update", "--source", "ci", "--yes")).toMatchObject({ status: 0 });

  record("select_ci");

  expect(read("afterborn.lock")).not.toContain(next);
  expect(JSON.parse(read(config))).toStrictEqual({
    server: { port: 80 },
    ci: { node: 26 },
    private: "local",
  });
  expect(run("update", "--source", "app", "--yes")).toMatchObject({
    status: 0,
  });
  expect(read(config)).toContain('"private" : "local"');
  expect(JSON.parse(read(config))).toStrictEqual({
    server: { port: 90 },
    ci: { node: 26 },
    private: "local",
  });

  record("select_app");
  const cold = path.join(root, "fresh");
  git(root, "clone", "--no-local", dst, cold);
  env.HOME = path.join(root, "fresh-home");
  mkdirSync(env.HOME);

  expect(cli(cold, "check", "--frozen", "--agent")).toMatchObject({
    status: 0,
  });
  expect(cli(cold, "plan", "--source", "ci", "--agent").stdout).toContain(
    '"changed":false'
  );

  const original = read(config);

  expect(run("remove", "app", "--yes")).toMatchObject({ status: 0 });
  expect(read(config)).toBe(original);

  record("detach");

  publish({ [config]: pipeline(28) }, ci);

  expect(run("update", "--yes").status).toBe(0);
  expect(JSON.parse(read(config))).toStrictEqual({
    server: { port: 90 },
    ci: { node: 28 },
    private: "local",
  });

  record("update_remaining");
  checkTrace(world, trace, "layers");
});

test.for([
  {
    name: "settings.yaml",
    first: "api:\n  port: 1\n",
    edited: "api:\n  port: 2  # keep\n  local: x\n",
    both: "api:\n  port: 3  # keep\n  local: x\n",
  },
  {
    name: "settings.toml",
    first: "[api]\nport=1\n",
    edited: "# comment\n[api]\nport = 2  # keep\nlocal='x'\n",
    both: "# comment\n[api]\nport = 3  # keep\nlocal='x'\n",
  },
  {
    name: "settings.json",
    first: '{"api":{"port":1}}',
    edited: '{"api" : {"port":2, "local" : "x"}}',
    both: '{"api" : {"port":3, "local" : "x"}}',
  },
])(
  "a semantic collision in $name requires review without touching the Git index",
  ({ name, first, edited, both }, { world }) => {
    const { publish, init, run, read, dst, local, commit } = setup(world);
    publish({ [name]: first });

    expect(init(claim(name, "deep-merge", 'keys=["api.port"]')).status).toBe(0);

    local(name, edited);
    const before = commit(dst);
    publish({ [name]: first.replace("1", "3") });
    const denied = run("update", "--yes", "--allow-conflicts");

    expect(denied.status).toBe(5);
    expect(denied.stdout).toContain("DECISION_REQUIRED");
    expect(denied.stdout).toContain("api.port");
    expect(world.git(dst, "rev-parse", "HEAD")).toBe(before);
    expect(world.git(dst, "ls-files", "--unmerged")).toBe("");
    expect(read(name)).toBe(edited);
    expect(
      run("plan", "--take-upstream", name, "--save", "../choice").status
    ).toBe(0);
    expect(run("update", "--plan", "../choice")).toMatchObject({ status: 0 });
    expect(read(name)).toBe(both);
    expect(run("check", "--frozen").status).toBe(0);

    publish({ [name]: first.replace("1", "4") });

    expect(run("update", "--yes").status).toBe(0);
    expect(read(name)).toBe(both.replace("3", "4"));
  }
);

test("removing the last YAML child explains how to retire its mapping safely", ({
  world,
}) => {
  const { publish, init, run, read, dst } = setup(world);
  const file = "settings.yaml";
  const original = "api:\n  port: 80\nlocal: x\n";
  publish({ [file]: original });

  expect(init(claim(file, "deep-merge", 'keys=["api.port"]')).status).toBe(0);

  publish({ [file]: "local: x\n" });

  for (const choice of ["--keep-local", "--take-upstream"]) {
    const plan = run("plan", choice, file);
    const reply = parseReply(plan.stdout, plan.status, "plan");

    if (reply.status !== "error") {
      throw new Error(plan.stdout);
    }

    const diagnostic = reply.diagnostics.at(0);

    expect(diagnostic?.code).toBe("UNSAFE_STRUCTURE");
    expect(diagnostic?.message).toContain('mapping "api" into null');
    expect(diagnostic?.fix).toContain("remove it manually");
  }

  expect(read(file)).toBe(original);

  publish({ [file]: "local: x\n" }, dst);

  expect(run("update", "--yes").status).toBe(0);
  expect(read(file)).toBe("local: x\n");
});

test("managed sections leave the user's surroundings alone and fail closed on missing or duplicated markers", ({
  world,
}) => {
  const { publish, init, run, read, dst, local, commit } = setup(world);
  const name = "service.conf";
  publish({ [name]: block(1) });

  expect(
    init(claim(name, "managed-block", 'start="# service"\nend="# /service"'))
      .status
  ).toBe(0);

  local(name, `before\n${block(1)}after\n`);
  commit(dst);
  publish({ [name]: `different header\n${block(2)}footer\n` });

  expect(run("update", "--yes")).toMatchObject({ status: 0 });
  expect(read(name)).toBe(`before\n${block(2)}after\n`);

  publish({ [name]: block(3) });
  local(name, block(2) + block(2));
  commit(dst);

  expect(run("update", "--yes").stdout).toContain("INVALID_BLOCK");

  local(name, "before\n");
  commit(dst);

  expect(run("plan").stdout).toContain("INVALID_BLOCK");
});

test("append-unique tracks only inserted entries, including after a second update", ({
  world,
}) => {
  const { init, run, read, dst, local, commit, rules, publish } = setup(world);
  const name = "tools";
  publish({ entry: "seed" });

  expect(init(claim("entry", "three-way")).status).toBe(0);

  local(name, "local\ncommon\n");
  commit(dst);
  const ci = path.join(world.root, "ci");
  world.git(world.root, "init", "-b", "main", ci);
  publish({ [name]: "common\nowned\n" }, ci);
  writeFileSync(rules, claim(name, "append-unique", "", "ci"));

  expect(
    run("add", ci, "--as", "ci", "--owners", rules, "--yes")
  ).toMatchObject({ status: 0 });
  expect(read(name)).toBe("local\ncommon\nowned\n");

  publish({ [name]: "another\n" }, ci);

  expect(run("update", "--yes")).toMatchObject({ status: 0 });
  expect(read(name)).toBe("local\ncommon\nanother\n");
  expect(run("plan").stdout).toContain('"changed":false');
});

test("a conflicting binary exports the exact reviewed upstream blob once without replacing a neighbor", ({
  world,
}) => {
  const { input, dst, publish, init, commit, run, read } = setup(world);
  const file = "sample.bin";
  publish({ [file]: "\0initial" });

  expect(init(claim(file, "three-way")).status).toBe(0);

  writeFileSync(path.join(dst, file), "local\0copy");
  commit(dst);
  const data = Buffer.from([0, 71, 13, 10, 255, 82]);
  writeFileSync(path.join(input, file), data);
  commit(input);
  const review = run("plan", "--save", "../binary-plan");

  expect(review.status).toBe(4);
  expect(review.stdout).toContain("binary");

  const exportTo = (output: string) =>
    run("export", file, "--plan", "../binary-plan", "--output", output);

  expect(exportTo("inside").status).toBe(2);
  expect(exportTo("../example.bin")).toMatchObject({ status: 0 });
  expect(readFileSync(path.join(world.root, "example.bin"))).toStrictEqual(
    data
  );
  expect(exportTo("../example.bin").stdout).toContain("EXPORT_EXISTS");
  expect(read(file)).toBe("local\0copy");
});

test.for(["existing", "new"])(
  "a Git rename onto the %s preserved path cannot carry an upstream edit",
  (kind, { world }) => {
    const { init, run, read, dst, publish } = setup(world);
    const files = { original: "one\ntwo\nthree\n" };
    publish(
      kind === "existing" ? { ...files, protected: "original\n" } : files
    );

    expect(init(claim("protected", "preserve")).status).toBe(0);

    const before = publish(
      { original: null, protected: "one\ntwo\nthree\n" },
      dst
    );

    publish({ original: "one\ntwo\nnew\n", protected: "original\n" });

    const stopped = run("update", "--yes");
    const reply = parseReply(stopped.stdout, stopped.status, "update");

    expect(reply).toMatchObject({
      diagnostics: [{ code: "PROTECTED_PATH", projectState: "unchanged" }],
      nextActions: [{ argv: ["afterborn", "guide", "ownership", "--json"] }],
    });

    if (reply.status !== "error") {
      throw new Error("Expected a protected path diagnostic.");
    }

    expect(reply.diagnostics.at(0)?.message).toContain('"protected"');
    expect(reply.diagnostics.at(0)?.fix).toContain("afterborn.toml");
    expect(read("protected")).toBe("one\ntwo\nthree\n");
    expect(world.git(dst, "rev-parse", "HEAD")).toBe(before);
  }
);

test("manual init previews include only materialized files and an explicit omission list", ({
  world,
}) => {
  const { init, run, read, dst, publish } = setup(world);
  const policy = claim("manual", "manual");
  publish({ manual: "keep", normal: "remove" });
  const preview = init(policy, "--keep-local", "manual", "--dry-run");
  const reply = parseReply(preview.stdout, preview.status, "init");

  if (
    reply.command !== "init" ||
    reply.status !== "ok" ||
    reply.result.changed
  ) {
    throw new Error(preview.stdout);
  }

  expect(reply.result.files.map((item) => item.path)).toStrictEqual(["normal"]);
  expect(reply.result.omitted).toStrictEqual(["manual"]);
  expect(existsSync(dst)).toBeFalsy();
  expect(init(policy, "--take-upstream", "manual").status).toBe(0);
  expect(run("remove", "app", "--prune", "--yes")).toMatchObject({ status: 0 });
  expect(read("manual")).toBe("keep");
  expect(existsSync(path.join(dst, "normal"))).toBeFalsy();
});

test.for([
  { flag: "--keep-local", expected: null },
  { flag: "--take-upstream", expected: "b\n" },
])(
  "list creation deduplicates and local deletion honors $flag",
  ({ flag, expected }, { world }) => {
    const { init, run, read, dst, publish } = setup(world);
    publish({ tools: "a\na\n" });

    expect(init(claim("tools", "append-unique")).status).toBe(0);
    expect(read("tools")).toBe("a\n");
    expect(run("check", "--frozen").status).toBe(0);

    publish({ tools: null }, dst);
    publish({ tools: "b\nb\n" });

    expect(run("plan").stdout).toContain("DECISION_REQUIRED");
    expect(run("plan", flag, "tools", "--save", "../review").status).toBe(0);
    expect(run("update", "--plan", "../review").status).toBe(0);

    const actual = existsSync(path.join(dst, "tools")) ? read("tools") : null;

    expect(actual).toBe(expected);
    expect(run("plan").stdout).toContain('"changed":false');
  }
);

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

const descriptor = "afterborn.template.toml";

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
