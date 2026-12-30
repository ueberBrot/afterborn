import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { isDeepStrictEqual } from "node:util";

import { Validator } from "@cfworker/json-schema";
import type { Schema } from "@cfworker/json-schema";
import { expect } from "vite-plus/test";

import { schema } from "./schemas.ts";
import {
  commandSchemas,
  parseReply,
  responseSchema,
} from "./support/protocol.ts";
import { test } from "./support/world.ts";
import { setup } from "./updates/project.ts";

const installed: unknown = JSON.parse(
  readFileSync(
    new URL("../packages/afterborn/schemas/v1.json", import.meta.url),
    "utf-8"
  )
);

const matchesPublishedSchema = (value: unknown): value is Schema =>
  isDeepStrictEqual(schema, value);

if (!matchesPublishedSchema(installed)) {
  throw new Error("The packaged schema differs from the generated one.");
}

const validator = (key: string) =>
  new Validator({ ...installed, $ref: `#${key}` }, "2020-12");

const replies = new Validator(installed, "2020-12");

test("the public anchors cover the whole installed catalog and its versioned examples", ({
  world,
}) => {
  const { root, cli } = world;
  const help = parseReply(cli(root, "--help-all", "--agent").stdout, 0, "help");

  if (help.command !== "help" || help.status !== "ok") {
    throw new Error("Missing command reference.");
  }

  const names = help.result.commands.map((command) => command.name);

  const anchors = Object.values(schema.$defs ?? {}).flatMap((item) =>
    item.$anchor === undefined ? [] : [item.$anchor]
  );

  expect(anchors.toSorted()).toStrictEqual([...names, "savedPlan"].toSorted());

  for (const name of anchors) {
    expect(validator(name).validate(null).valid).toBeFalsy();
  }

  expect(replies.validate(help).valid).toBeTruthy();

  const examples = ["version", "init"].map((name) => {
    const raw = cli(root, name, "--agent");
    const reply = parseReply(raw.stdout, raw.status, name);

    expect(validator(name).validate(reply).valid).toBeTruthy();
    expect(validator("update").validate(reply).valid).toBeFalsy();

    return reply;
  });

  expect(examples).toStrictEqual(schema.examples);
  expect(
    validator("mcp").validate(JSON.parse(cli(root, "mcp", "--agent").stdout))
      .valid
  ).toBeTruthy();
});

test("command schemas distinguish an update conflict, a review file and stale or malformed replies", ({
  world,
}) => {
  const { project, upstream, saved, update } = setup(world);

  const clean = parseReply(
    world.cli(project, "plan", "--agent").stdout,
    0,
    "plan"
  );

  upstream("upstream", 2);
  const cli = world.cli(project, "plan", "--save", saved, "--agent");
  const plan = parseReply(cli.stdout, cli.status, "plan");
  const file: unknown = JSON.parse(readFileSync(saved, "utf-8"));

  expect(validator("plan").validate(plan).valid).toBeTruthy();
  expect(validator("savedPlan").validate(file).valid).toBeTruthy();
  expect(validator("savedPlan").validate(plan).valid).toBeFalsy();

  if (
    plan.command !== "plan" ||
    plan.status !== "would_conflict" ||
    clean.command !== "plan" ||
    clean.status !== "ok"
  ) {
    throw new Error("Expected clean and conflicting examples.");
  }

  const savedPlan = validator("savedPlan");

  const planReply = validator("plan");

  expect(planReply.validate(clean).valid).toBeTruthy();
  expect(savedPlan.validate(clean.result).valid).toBeTruthy();

  const applyOnly = plan.result.actions.map((action) => ({
    ...action,
    outcome: "apply",
  }));

  for (const malformed of [
    { ...clean, result: { ...clean.result, selectedSources: ["app", "app"] } },
    { ...clean, result: { ...clean.result, stages: plan.result.stages } },
    { ...plan, result: { ...plan.result, stages: [] } },
    { ...clean, result: { ...clean.result, actions: plan.result.actions } },
    { ...plan, result: { ...plan.result, actions: applyOnly } },
  ]) {
    expect(savedPlan.validate(malformed.result).valid).toBeFalsy();
    expect(planReply.validate(malformed).valid).toBeFalsy();
    expect(replies.validate(malformed).valid).toBeFalsy();
    expect(responseSchema.safeParse(malformed).success).toBeFalsy();
  }

  const active = update("--plan", saved, "--allow-conflicts", "--agent");
  const pending = parseReply(active.stdout, active.status, "update");

  expect(pending.status).toBe("pending_conflict");

  const check = validator("update");

  expect(check.validate(pending).valid).toBeTruthy();
  expect(check.validate({ ...pending, schemaVersion: 2 }).valid).toBeFalsy();
  expect(check.validate({ ...pending, status: "ok" }).valid).toBeFalsy();
  expect(check.validate({ ...pending, exitCode: 0 }).valid).toBeFalsy();
  expect(
    check.validate({ ...pending, privateData: "unexpected" }).valid
  ).toBeFalsy();
  expect(() =>
    parseReply(JSON.stringify({ ...plan, command: "unrecognized" }), 4)
  ).toThrow("invalid response");
});

test("CLI replies must match the command and process exit status", ({
  world,
}) => {
  const { stdout } = world.cli(world.root, "doctor", "--agent");
  const original = parseReply(stdout, 0, "doctor");

  expect(() => parseReply(stdout, 1)).toThrow(TypeError);
  expect(() => parseReply(stdout, 0, "update")).toThrow(TypeError);
  expect(() => parseReply(stdout + stdout, 0)).toThrow(TypeError);

  const unknown = world.cli(world.root, "no-such-command", "--agent");

  expect(parseReply(unknown.stdout, 2).command).toBe("unknown");
  expect(parseReply(unknown.stdout, 2, "unknown").status).toBe("error");
  expect(() => parseReply(unknown.stdout, 2, "doctor")).toThrow(
    "inconsistent command"
  );

  const oid = "a".repeat(40);

  const examples = [
    { schemaVersion: 2 },
    { command: "plan" },
    { status: "pending_conflict" },
    { extra: true },
    { result: { git: "git version 2", mergeBase: true } },
    { exitCode: 6 },
    {
      command: "update",
      status: "pending_conflict",
      exitCode: 4,
      result: {
        pending: true,
        canAbort: false,
        conflicts: [],
        stages: [],
        advice: "resolve",
        operationId: oid,
        before: oid,
        owned: true,
      },
    },
    {
      command: "outdated",
      status: "outdated",
      result: { changed: false, revisions: [] },
    },
    {
      command: "update",
      status: "aborted",
      result: { changed: true, after: oid, before: oid, acceptedLock: oid },
    },
    {
      command: "update",
      status: "ok",
      result: {
        pending: true,
        canAbort: false,
        conflicts: ["x"],
        advice: "resolve",
        stages: [],
        operationId: oid,
        before: oid,
        owned: true,
      },
    },
    {
      command: "unknown",
      status: "error",
      exitCode: 2,
      diagnostics: [
        {
          code: "REMOTE_UNAVAILABLE",
          severity: "error",
          message: "failure",
          fix: "retry",
          projectState: "unchanged",
        },
      ],
      result: null,
    },
  ];

  for (const example of examples) {
    const reply = { ...original, ...example };

    expect(() =>
      parseReply(JSON.stringify(reply), reply.exitCode, reply.command)
    ).toThrow(TypeError);
  }
});

test("answers and question bounds allow fractions and both safe numeric limits", ({
  world,
}) => {
  const { cli, git, root } = world;
  const src = path.join(root, "source");
  const dst = path.join(root, "project");
  git(root, "init", "-b", "main", src);
  writeFileSync(
    path.join(src, "afterborn.template.toml"),
    'format=1\n[questions.count]\ntype="integer"\ndefault=42\n'
  );
  writeFileSync(path.join(src, "data.ab"), "{{ count }}");
  world.commitAll(src, "initial");

  expect(cli(root, "init", src, dst, "--yes").status).toBe(0);

  const text = cli(dst, "plan", "--data", "count=43", "--agent").stdout;
  const plan = parseReply(text, 0, "plan");
  const inspection = cli(root, "template", "inspect", src, "--agent");
  const template = parseReply(inspection.stdout, 0, "template");

  if (plan.command !== "plan" || plan.status !== "ok") {
    throw new Error(text);
  }

  if (
    template.command !== "template" ||
    template.status !== "ok" ||
    !("questions" in template.result)
  ) {
    throw new Error(inspection.stdout);
  }

  const answer = plan.result.sources[0]?.answers?.[0];
  const { questions } = template.result;
  const [question] = questions;

  if (!answer || !question) {
    throw new Error("Expected a persisted answer and its question.");
  }

  expect(answer.value).toBe(43);
  expect(() =>
    parseReply(
      text.replace('"value":43', '"value":9007199254740993'),
      0,
      "plan"
    )
  ).toThrow(TypeError);

  const saved = validator("savedPlan");
  const planned = validator("plan");
  const inspected = validator("template");

  const check = (value: number, valid: boolean) => {
    answer.value = { nested: [value] };

    expect(saved.validate(plan.result).valid).toBe(valid);
    expect(planned.validate(plan).valid).toBe(valid);
    expect(replies.validate(plan).valid).toBe(valid);

    for (const bound of ["minimum", "maximum"] as const) {
      questions[0] = { ...question, [bound]: value };

      expect(inspected.validate(template).valid).toBe(valid);
      expect(replies.validate(template).valid).toBe(valid);
    }
  };

  check(Number.MIN_SAFE_INTEGER, true);
  check(Number.MAX_SAFE_INTEGER, true);
  check(0.25, true);
  check(Number.MIN_SAFE_INTEGER - 1, false);
  check(Number.MAX_SAFE_INTEGER + 1, false);
  check(1e300, false);
});

test("plan and proposal replies report every selected source", ({ world }) => {
  const { project, upstream } = setup(world);

  const check = (exitCode: number) => {
    for (const command of ["plan", "propose"]) {
      const { stdout } = world.cli(project, command, "--agent");
      const reply = parseReply(stdout, exitCode, command);

      if (
        reply.status === "error" ||
        (reply.command !== "plan" && reply.command !== "propose")
      ) {
        throw new Error(stdout);
      }

      const plan = "plan" in reply.result ? reply.result.plan : reply.result;
      const published = validator(command);

      expect(published.validate(reply).valid).toBeTruthy();
      expect(plan.selectedSources).toStrictEqual(["app"]);
      expect(plan.revisions).toMatchObject([{ id: "app" }]);

      plan.revisions = [];

      expect(responseSchema.safeParse(reply).success).toBeFalsy();
      expect(published.validate(reply).valid).toBeFalsy();
      expect(replies.validate(reply).valid).toBeFalsy();
    }
  };

  check(0);
  upstream("upstream", 2);
  check(4);
});

test("outdated reports changes only for changed revisions", ({ world }) => {
  const { project, initial, upstream } = setup(world);
  const outdated = validator("outdated");

  const inspect = (...flags: string[]) => {
    const raw = world.cli(project, "outdated", "--agent", ...flags);
    const reply = parseReply(raw.stdout, raw.status, "outdated");

    if (reply.command !== "outdated" || reply.status === "error") {
      throw new Error(raw.stdout);
    }

    expect(outdated.validate(reply).valid).toBeTruthy();
    expect(replies.validate(reply).valid).toBeTruthy();

    return reply;
  };

  const current = inspect("--fail-on-update");

  expect(current).toMatchObject({
    status: "ok",
    exitCode: 0,
    result: {
      changed: false,
      revisions: [{ id: "app", kind: "unchanged", from: initial, to: initial }],
    },
  });

  const next = upstream("starter", 2);
  const newer = inspect("--fail-on-update");

  expect(newer).toMatchObject({
    status: "outdated",
    exitCode: 3,
    result: {
      changed: true,
      revisions: [{ id: "app", kind: "advance", from: initial, to: next }],
    },
  });
  expect(inspect()).toMatchObject({ status: "outdated", exitCode: 0 });

  for (const invalid of [
    {
      ...newer,
      result: { changed: true, revisions: current.result.revisions },
    },
    { ...newer, result: { changed: true, revisions: [] } },
    {
      ...current,
      result: { changed: false, revisions: newer.result.revisions },
    },
  ]) {
    expect(responseSchema.safeParse(invalid).success).toBeFalsy();
    expect(outdated.validate(invalid).valid).toBeFalsy();
    expect(replies.validate(invalid).valid).toBeFalsy();
  }

  expect(world.cli(project, "remove", "app", "--yes").status).toBe(0);
  expect(inspect("--fail-on-update")).toMatchObject({
    status: "ok",
    exitCode: 0,
    result: { changed: false, revisions: [] },
  });

  const empty = world.cli(project, "plan", "--agent");
  const plan = parseReply(empty.stdout, 0, "plan");

  expect(replies.validate(plan).valid).toBeTruthy();
  expect(plan.result).toMatchObject({
    selectedSources: [],
    revisions: [],
  });
});

test("provider search accepts Unicode HTTPS paths and rejects malformed or private URLs", () => {
  const { search } = commandSchemas();

  if (!search) {
    throw new Error("Missing search reply schema.");
  }

  const published = validator("search");

  const check = (repo: string, valid: boolean) => {
    const reply = {
      schemaVersion: 1,
      command: "search",
      status: "ok",
      exitCode: 0,
      offline: false,
      diagnostics: [],
      nextActions: [],
      result: {
        kind: "provider",
        provider: "gitlab",
        pages: 1,
        truncated: false,
        entries: [{ name: "team/café", repo }],
      },
    };

    expect(responseSchema.safeParse(reply).success).toBe(valid);
    expect(search.safeParse(reply).success).toBe(valid);
    expect(replies.validate(reply).valid).toBe(valid);
    expect(published.validate(reply).valid).toBe(valid);
  };

  check("https://git.test:8443/team/café.git", true);
  check("https://git.test/team/@scope/repo.git", true);
  check("https://[2001:db8::42]:65535/team/café.git", true);
  check("https://[::1]/team/repo.git", true);

  for (const repo of [
    "not a URL",
    "http://git.test/repo",
    "ssh://git.test/repo",
    "https://user:password@git.test/repo",
    "https://git.test:bad/team/repo.git",
    "https://:/repo",
    "https://[::1/repo",
    "https://git.test:/repo",
    "https://git.test:0/repo",
    "https://git.test:65536/repo",
    "https://git|test/repo",
    "https://^git.test/repo",
    "https://git\u0001.test/repo",
    "https://git.test/repo\u007F",
    "https://git.test/repo?token=value",
    "https://git.test/repo#fragment",
  ]) {
    check(repo, false);
  }
});
