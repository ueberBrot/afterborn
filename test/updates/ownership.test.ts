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
import { block, claim, pipeline, server, setup } from "./policy.ts";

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
