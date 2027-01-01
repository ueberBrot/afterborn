import assert from "node:assert/strict";
import { hash } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";
import { isDeepStrictEqual } from "node:util";

import { z } from "zod";

import buildAfterborn from "./support/build-afterborn.ts";
import { runInterruptibly } from "./support/command.ts";
import { parseReply } from "./support/protocol.ts";
import { job, releaseSources, orderService } from "./support/releases.ts";
import { fixture, guideShell } from "./support/world.fixture.ts";
import type { World } from "./support/world.fixture.ts";

type Catalog = Extract<
  ReturnType<typeof parseReply>,
  { command: "help"; status: "ok" }
>["result"];

const serviceFile = "service.conf";
const serviceTemplate = `${serviceFile}.ab`;
const movedService = `config/${serviceTemplate}`;
const templateManifest = "afterborn.template.toml";
const projectManifest = "afterborn.toml";

const optionsTable = (options: Catalog["globalOptions"]) => {
  if (options.length === 0) {
    return "";
  }

  const rows = options.map(({ flag, value, summary, repeatable }) => {
    const label = value ? `${flag} ${value.replaceAll("|", "\\|")}` : flag;

    return `| \`${label}\` | ${summary.replaceAll("|", "\\|")}${repeatable ? " (repeatable)" : ""} |`;
  });

  return ["| Option | Purpose |", "| --- | --- |", ...rows].join("\n");
};

const reference = (world: World) => {
  const { status, stdout } = world.cli(world.root, "--help-all", "--agent");
  const reply = parseReply(stdout, status, "help");
  assert.equal(reply.command, "help");
  assert.equal(reply.status, "ok");
  const { commands, globalOptions } = reply.result;

  const sections = commands.map(({ name, summary, usage, examples, options }) =>
    [
      `## ${name}`,
      `${summary}.`,
      `\`\`\`text\nafterborn ${usage}\n\`\`\``,
      optionsTable(options),
      `\`\`\`sh\n${examples.join("\n")}\n\`\`\``,
    ]
      .filter(Boolean)
      .join("\n\n")
  );

  return `${[
    `---
title: Command reference
description: Look up every Afterborn command and option.
tableOfContents:
  maxHeadingLevel: 2
---
Run \`afterborn help COMMAND\` to see the same text in your terminal.`,
    "## Global options",
    optionsTable(globalOptions),
    ...sections,
  ].join("\n\n")}\n`;
};

const value = z.strictObject({
  name: z.string().regex(/^[a-z][a-z0-9-]{1,47}$/u),
  version: z.int().min(1).max(3),
});

const parseFile = (raw: string) => {
  const content = z
    .string()
    .regex(
      /^name=[a-z][a-z0-9-]{1,47}\nhost=localhost\nport=8080\nretries=2\nversion=\d+\n?$/u
    )
    .parse(raw);

  const rows = content.trimEnd().split("\n");

  return value.parse({
    name: rows[0]?.slice(5),
    version: Number(rows.at(-1)?.slice(8)),
  });
};

const history = (world: World) => {
  const { root, git, cli } = world;
  const { release, pipeline, first } = releaseSources(world);
  const folder = path.join(root, "orders");
  const file = path.join(folder, serviceFile);
  const recipe = path.resolve("examples/service.toml");

  const start = cli(
    root,
    "init",
    "./upstream",
    folder,
    "--subdir",
    "examples/service",
    "--recipe",
    recipe,
    "--version-range",
    "^3.0.0",
    "--data",
    "service_name=orders",
    "--yes",
    "--agent"
  );

  assert.equal(start.status, 0, start.stdout);

  const run = (expected: number, ...args: string[]) => {
    const result = cli(folder, ...args, "--agent");
    assert.equal(result.status, expected, result.stdout);

    return result;
  };

  const snapshot = (expected: string, name: string, revision: number) => {
    const contents = readFileSync(file, "utf-8");
    assert.equal(contents, orderService(name, revision));
    const lock = git(folder, "show", "HEAD:afterborn.lock");
    assert.ok(lock.includes(expected));

    return parseFile(contents);
  };

  const base = snapshot(first, "orders", 1);
  run(0, "add", "../pipeline", "--as", "ci", "--yes");
  assert.equal(
    readFileSync(path.join(folder, projectManifest), "utf-8").trimEnd(),
    readFileSync("examples/afterborn.toml", "utf-8").trimEnd()
  );
  writeFileSync(file, orderService("local-orders", 1));
  world.commitAll(folder, "Name the service");
  const local = snapshot(first, "local-orders", 1);
  const v31 = release("v3.1.0", "example-service", 2);
  pipeline(10);
  const plan = ["--plan", "../review.json"];

  const inspect = () => [
    git(folder, "rev-parse", "HEAD"),
    git(folder, "write-tree"),
    readFileSync(file, "utf-8"),
  ];

  const before = inspect();
  run(0, "plan", "--source", "app", "--save", "../review.json");
  run(0, "diff", ...plan);
  assert.deepEqual(inspect(), before);
  run(0, "update", ...plan);
  const clean = snapshot(v31, local.name, 2);
  const v32 = release("v3.2.0", "example-service-api", 2);
  const prior = inspect();
  run(4, "plan", "--source", "app", "--save", "../conflict.json");
  assert.deepEqual(inspect(), prior);

  const conflict = () => {
    run(4, "update", "--plan", "../conflict.json", "--allow-conflicts");
  };

  conflict();

  const stage = (index: number) =>
    parseFile(git(folder, "show", `:${index}:${serviceFile}`));

  const stages = { base: stage(1), project: stage(2), template: stage(3) };
  assert.deepEqual(stages.project, clean);
  assert.equal(stages.template.name, "orders-api");
  run(0, "update", "--abort");
  assert.deepEqual(inspect(), prior);
  const aborted = snapshot(v31, local.name, 2);
  conflict();
  writeFileSync(file, orderService("custom-orders", 2));
  git(folder, "add", "--", serviceFile);
  run(0, "update", "--continue");
  const resolved = snapshot(v32, "custom-orders", 2);
  const v33 = release("v3.3.0", "example-service-api", 3);
  run(0, "update", "--source", "app", "--yes");
  const next = snapshot(v33, resolved.name, 3);

  const minutes = (expected: number) => {
    const pipelineText = git(folder, "show", "HEAD:.gitlab-ci.yml");
    assert.equal(pipelineText, job(expected).trimEnd());

    return expected;
  };

  const initialTimeout = minutes(5);
  const result = run(0, "plan", "--source", "ci", "--save", "../ci.json");
  const review = parseReply(result.stdout, result.status, "plan");
  assert.equal(review.command, "plan");
  assert.equal(review.status, "ok");
  const { selectedSources, actions, conflicts } = review.result;
  assert.deepEqual(selectedSources, ["ci"]);
  const paths = actions.map(({ path: filePath }) => filePath);
  assert.deepEqual(paths, [".gitlab-ci.yml", "afterborn.lock"]);
  assert.deepEqual(conflicts, []);
  run(0, "update", "--plan", "../ci.json");
  const after = minutes(10);
  assert.deepEqual(
    git(folder, "diff", "--name-only", "HEAD^", "HEAD").split("\n"),
    paths
  );

  const ci = {
    before: initialTimeout,
    after,
    paths,
    selectedSources,
    conflicts,
  };

  assert.deepEqual(snapshot(v33, resolved.name, 3), next);

  const settings = readFileSync(file, "utf-8").split("\n").slice(1, 4);

  release("v3.4.0", "custom-example-service", 4);
  const previous = inspect();
  run(0, "plan", "--save", "../compare.json");

  const changes = (...flags: string[]) => {
    const { stdout, status } = run(
      0,
      "diff",
      ...flags,
      "--plan",
      "../compare.json"
    );

    const reply = parseReply(stdout, status, "diff");
    assert.equal(reply.command, "diff");
    assert.equal(reply.status, "ok");

    return reply.result.diff
      .split("\n")
      .filter((line) => /^[+-](?:name|version)=/u.test(line));
  };

  const diffs = { project: changes(), template: changes("--upstream") };
  assert.deepEqual(diffs.project, ["-version=3", "+version=4"]);
  assert.deepEqual(diffs.template, [
    "-name=orders-api",
    "+name=custom-orders",
    ...diffs.project,
  ]);
  assert.deepEqual(inspect(), previous);

  return {
    base,
    local,
    clean,
    stages,
    aborted,
    resolved,
    next,
    settings,
    ci,
    diffs,
  };
};

const site = path.resolve("apps/site/src");
const examples = path.join(site, "story.json");
const content = path.join(site, "content/docs");
const commandsFile = path.join(content, "commands.md");

const guide = (name: string) =>
  readFileSync(path.join(content, `${name}.md`), "utf-8");

const blocks = (page: string, language: string) =>
  [...page.matchAll(/^```(?<lang>[a-z]+)\n(?<body>[\s\S]+?)^```$/gmu)].flatMap(
    (block) =>
      block.groups?.lang === language
        ? [z.string().min(1).parse(block.groups.body)]
        : []
  );

const walkthrough = async (sample: World) => {
  const { root, git } = sample;
  const execute = guideShell(sample);
  const project = path.join(root, "orders");

  let cwd = root;

  await Array.fromAsync(["index", "conflicts"], async (example) => {
    const markdown = guide(example);
    const steps = blocks(markdown, "sh");
    assert.ok(steps.length > 0);

    await Array.fromAsync(steps, async (step) => {
      const output = await execute(
        `${step}\nstatus=$?\npwd -P\nexit "$status"`,
        cwd
      );

      const next = output.trimEnd().split("\n").at(-1);
      assert.ok(next === root || next === project);
      cwd = next;
    });

    assert.equal(cwd, project);
    const data = readFileSync(path.join(project, serviceFile), "utf-8");
    assert.deepEqual(
      blocks(markdown, "ini"),
      [data],
      `The ${example} output changed.`
    );
    assert.equal(git(project, "status", "--porcelain"), "");
  });
};

const authoring = async (sample: World) => {
  const source = path.join(sample.root, "starter");
  const execute = guideShell(sample);
  const tutorial = guide("templates");
  const [manifest, recipe] = blocks(tutorial, "toml");
  const [, fileBody] = blocks(tutorial, "text");
  const [answers] = blocks(tutorial, "json");
  assert.ok(manifest !== undefined);
  assert.ok(recipe !== undefined);
  assert.ok(fileBody !== undefined);
  assert.ok(answers !== undefined);
  assert.equal(
    recipe.trimEnd(),
    readFileSync("examples/service.toml", "utf-8").trimEnd()
  );
  assert.deepEqual(
    blocks(guide("layers"), "toml").map((block) => block.trimEnd()),
    [readFileSync("examples/afterborn.toml", "utf-8").trimEnd()]
  );
  mkdirSync(path.join(source, "metrics"), { recursive: true });
  writeFileSync(path.join(source, templateManifest), manifest);
  writeFileSync(path.join(source, serviceTemplate), fileBody);
  writeFileSync(path.join(source, "metrics/status"), "ready\n");
  writeFileSync(path.join(sample.root, "answers.json"), answers);
  const [inspect, preview, adapt] = blocks(tutorial, "sh");
  assert.ok(inspect !== undefined);
  assert.ok(preview !== undefined);
  assert.ok(adapt !== undefined);
  await execute(inspect);
  await execute(preview);
  const { root } = sample;
  releaseSources(sample);
  writeFileSync(path.join(root, "service.toml"), recipe);
  await execute(adapt);
};

type Origin = "git" | "directory" | "recipe";

const initialConfig = 'format = 1\n[questions.project]\ntype = "string"\n';

const lastConfig = initialConfig.replace(
  "format = 1",
  'format = 1\nversion = "1.9.0"'
);

const recipeVersion = (config: string, key: string) => `${config}
[[replace]]
paths = ["service.conf"]
literal = "example-service"
value = "{{ ${key} }}"
`;

const prepareMigration = async (
  sample: World,
  kind: Origin,
  current: string
) => {
  const { root, git, commitAll } = sample;
  const source = path.join(root, "starter");
  const project = path.join(root, "orders");
  const manifest = path.join(source, templateManifest);
  const init = "afterborn init ./starter orders --data project=orders --yes";
  const execute = guideShell(sample);

  if (kind === "recipe") {
    git(root, "init", "-b", "main", source);
    writeFileSync(path.join(source, serviceFile), "name=example-service\n");
    commitAll(source, "Create a plain starter");
    const name = "service.toml";
    writeFileSync(
      path.join(root, name),
      recipeVersion(initialConfig, "project")
    );
    await execute(`${init} --recipe ${name}`);
    const manifestFile = path.join(project, projectManifest);
    const original = `recipes/${name}`;
    const configured = `config/${name}`;
    mkdirSync(path.join(project, "config"));
    git(project, "mv", original, configured);
    const before = readFileSync(manifestFile, "utf-8");
    writeFileSync(manifestFile, before.replace(original, configured));

    const select = (upgrade: boolean) => {
      const recipe = upgrade
        ? recipeVersion(current, "service")
        : recipeVersion(lastConfig, "project");

      writeFileSync(path.join(project, configured), recipe);
      commitAll(
        project,
        upgrade ? "Migrate the recipe" : "Select recipe 1.9.0"
      );
    };

    select(true);

    return { execute, select };
  }

  if (kind === "directory") {
    mkdirSync(source);
    writeFileSync(manifest, initialConfig);
    writeFileSync(path.join(source, serviceTemplate), "name={{ project }}\n");
    await execute(init);
    writeFileSync(manifest, lastConfig);
    const previous = path.join(root, "previous");
    const next = path.join(root, "next");
    renameSync(source, previous);
    mkdirSync(path.join(source, "config"), { recursive: true });
    writeFileSync(path.join(source, movedService), "name={{ service }}\n");
    writeFileSync(manifest, current);

    const select = (upgrade: boolean) => {
      renameSync(source, upgrade ? previous : next);
      renameSync(upgrade ? next : previous, source);
    };

    return { execute, select };
  }

  git(root, "init", "-b", "main", source);
  writeFileSync(manifest, initialConfig);
  writeFileSync(path.join(source, serviceTemplate), "name={{ project }}\n");
  commitAll(source, "Install the first template");
  await execute(init);
  writeFileSync(manifest, lastConfig);
  commitAll(source, "Declare the pre-migration version");
  const tag = "v1.9.0";
  git(source, "tag", tag);
  mkdirSync(path.join(source, "config"));
  git(source, "mv", serviceTemplate, movedService);
  writeFileSync(path.join(source, movedService), "name={{ service }}\n");
  writeFileSync(manifest, current);
  commitAll(source, "Rename the question and config");

  const select = (upgrade: boolean) => {
    const main = "refs/heads/main";
    const previous = `refs/tags/${tag}`;
    const config = path.join(project, projectManifest);
    const text = readFileSync(config, "utf-8");

    const [from, to] = upgrade
      ? ([previous, main] as const)
      : ([main, previous] as const);

    assert.ok(text.includes(from));
    writeFileSync(config, text.replace(from, to));
    commitAll(project, `Follow ${to}`);
  };

  return { execute, select };
};

const migrationGuide = async (sample: World, kind: Origin) => {
  const { root, git, cli } = sample;
  const tutorial = guide("migrations");
  const project = path.join(root, "orders");
  const [current] = blocks(tutorial, "toml");

  const [bridge, upgrade] = blocks(
    tutorial.split("### Review both steps").at(1) ?? "",
    "sh"
  );

  assert.ok(current !== undefined);
  assert.ok(bridge !== undefined);
  assert.ok(upgrade !== undefined);
  const { execute, select } = await prepareMigration(sample, kind, current);
  const refused = cli(project, "plan", "--agent");
  assert.equal(refused.status, 5);
  assert.match(refused.stdout, /MIGRATION_BASE/u);
  select(false);
  await execute(bridge, project);
  select(true);
  await execute(upgrade, project);
  assert.equal(git(project, "show", "HEAD:config/service.conf"), "name=orders");
  assert.equal(git(project, "status", "--porcelain"), "");
};

const approveTask = async (sample: World) => {
  const { root, git, commitAll } = sample;
  const execute = guideShell(sample);
  const tutorial = guide("tasks");
  const [manifest] = blocks(tutorial, "toml");
  const [first, prepare, init] = blocks(tutorial, "sh");
  assert.ok(manifest !== undefined);
  assert.ok(first !== undefined);
  assert.ok(prepare !== undefined);
  assert.ok(init !== undefined);
  const source = path.join(root, "starter");
  git(root, "init", "-b", "main", source);
  writeFileSync(path.join(source, templateManifest), `format=1\n${manifest}`);
  writeFileSync(path.join(source, "service.txt"), "orders");
  commitAll(source, "Prepare a headline");

  const preview = async (command: string) => {
    const reply = parseReply(await execute(command), 0, "init");
    assert.equal(reply.command, "init");
    assert.equal(reply.status, "ok");
    assert.equal(reply.result.changed, false);

    return reply.result;
  };

  const script = /^script = "(?<code>[^"\\]+)"$/mu.exec(manifest)?.groups?.code;
  assert.ok(script !== undefined);
  const digest = hash("sha256", script);
  const [inspect, dryRun] = first.trim().split("\n");
  assert.ok(inspect !== undefined);
  assert.ok(dryRun !== undefined);
  const inspection = await execute(inspect);
  assert.equal(
    /^ +script SHA-256 +(?<digest>[a-f0-9]{64})$/mu.exec(inspection)?.groups
      ?.digest,
    digest
  );
  const initial = await preview(dryRun);
  const task = initial.tasks?.[0];
  assert.ok(task?.state === "required");
  assert.equal(task.task.scriptHash, digest);
  const [authorize, show] = prepare.trim().split("\n");
  assert.ok(authorize !== undefined);
  assert.ok(show !== undefined);

  const prepared = parseReply(
    await execute(authorize.replace("APPROVAL", task.approval)),
    0,
    "task"
  );

  assert.equal(prepared.command, "task");
  assert.equal(prepared.status, "ok");
  assert.ok("digest" in prepared.result);
  const next = await preview(show);
  assert.ok(next.reviewId !== undefined);
  assert.equal(next.tasks?.[0]?.state, "prepared");
  assert.equal(next.preview?.path, "headline.txt");
  assert.equal(next.preview.text, "ORDERS");
  assert.equal(next.preview.digest, prepared.result.digest);
  await execute(init.replace("REVIEW_ID", next.reviewId));
  assert.equal(
    readFileSync(path.join(root, "orders/headline.txt"), "utf-8"),
    "ORDERS"
  );
};

const outdated =
  "The examples differ from the CLI. Run vp run refresh:docs and review the changes.";

const collect = async () => {
  await using resources = new AsyncDisposableStack();
  const example = () => fixture(resources, { interruptible: true });
  const world = example();

  await approveTask(example());

  await Array.fromAsync(
    ["git", "directory", "recipe"] as const,
    async (kind) => {
      await migrationGuide(example(), kind);
    }
  );

  await authoring(example());
  await walkthrough(example());

  return { story: history(world), manual: reference(world) };
};

buildAfterborn();

const result = await runInterruptibly(
  collect,
  "Guide verification interrupted."
);

if (result !== null) {
  const { story, manual } = result;

  if (process.argv.includes("--write")) {
    mkdirSync(content, { recursive: true });
    writeFileSync(commandsFile, manual);
    writeFileSync(examples, `${JSON.stringify(story, null, 2)}\n`);
  } else {
    assert.equal(readFileSync(commandsFile, "utf-8"), manual, outdated);
    assert.ok(
      isDeepStrictEqual(JSON.parse(readFileSync(examples, "utf-8")), story),
      outdated
    );
  }

  process.stdout.write(
    "Verified the CLI reference, task approval, migration, starter, recipe, first update, conflict, recovery and CI layer.\n"
  );
}
