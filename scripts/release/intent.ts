import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { appendFileSync, existsSync, readdirSync } from "node:fs";
import path from "node:path";
import process from "node:process";

import { z } from "zod";

import { read, revision, root, version } from "./archive.ts";

export const repository = "ueberBrot/afterborn";
export const github = `https://api.github.com/repos/${repository}`;
const changelog = "packages/afterborn/CHANGELOG.md";

const numbered = z
  .string()
  .regex(/^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)$/u);

export const compareVersions = (left: string, right: string) => {
  const a = numbered.parse(left);
  const b = numbered.parse(right);
  const parts = b.split(".");

  for (const [index, part] of a.split(".").entries()) {
    const other = parts[index];
    assert.ok(other !== undefined);

    if (part !== other) {
      return BigInt(part) > BigInt(other) ? 1 : -1;
    }
  }

  return 0;
};

export const notesFor = (text: string, current: string) => {
  const title = `## ${numbered.parse(current)}`;
  const lines = text.split(/\r?\n/u);
  assert.equal(
    lines.filter((line) => line === title).length,
    1,
    "Expected one changelog entry for this release."
  );
  const section = lines.slice(lines.indexOf(title) + 1);
  const end = section.findIndex((line) => line.startsWith("## "));

  const body = section
    .slice(0, end === -1 ? section.length : end)
    .join("\n")
    .trim();

  assert.ok(body.length > 0, "Missing release notes.");

  return body;
};

export const decide = (
  previous: string,
  current: string,
  pending: boolean,
  log: string
) => {
  if (pending) {
    assert.equal(
      previous,
      current,
      "Keep version updates separate from new changesets."
    );

    return { next: "version", notes: "" } as const;
  }

  if (current === previous) {
    return { next: "none", notes: "" } as const;
  }

  assert.ok(
    compareVersions(current, previous) > 0,
    "The version must advance."
  );

  return { next: "release", notes: notesFor(log, current) } as const;
};

const names = "--name-only";
const parent = "HEAD^";

const git = (...args: string[]) =>
  execFileSync("git", args, { cwd: root, encoding: "utf-8" }).trim();

const changesets = ".changeset";
const directories = [changesets, `${changesets}/pre`];
const instructions = new Set(["AGENTS.md", "CLAUDE.md", "GEMINI.md"]);

const isChangeset = (file: string) => {
  const name = path.posix.basename(file);
  const ignored = instructions.has(name) || /^readme\.md$/iu.test(name);

  return (
    directories.includes(path.posix.dirname(file)) &&
    name.endsWith(".md") &&
    !name.startsWith(".") &&
    !ignored
  );
};

export const decision = () => {
  const current = revision();
  assert.equal(
    git("rev-parse", "HEAD"),
    current,
    "The release checkout must match the tested revision."
  );

  const previous =
    git("ls-tree", names, parent, "--", "package.json") === ""
      ? "0.0.0"
      : z
          .object({ version: numbered })
          .parse(JSON.parse(git("show", "HEAD^:package.json"))).version;

  const pending = directories.some((directory) => {
    const folder = path.join(root, directory);

    return (
      (directory === changesets || existsSync(folder)) &&
      readdirSync(folder).some((name) => isChangeset(`${directory}/${name}`))
    );
  });

  const file = path.join(root, changelog);
  const log = existsSync(file) ? read(file).toString() : "";
  const result = decide(previous, version, pending, log);

  if (result.next === "release") {
    const changed = git("diff", names, parent, "HEAD").split("\n");
    assert.ok(
      changed.includes(changelog),
      "This commit must update the changelog."
    );

    const deleted = git(
      "diff",
      "--diff-filter=D",
      names,
      "-z",
      parent,
      "HEAD",
      "--",
      changesets
    );

    assert.ok(
      deleted.split("\0").some(isChangeset),
      "A release commit must consume a changeset."
    );
  }

  return result;
};

export const requireMain = async () => {
  assert.equal(process.env.GITHUB_ACTIONS, "true");
  assert.equal(process.env.GITHUB_EVENT_NAME, "push");
  assert.equal(process.env.GITHUB_REF, "refs/heads/main");
  assert.equal(process.env.GITHUB_REF_PROTECTED, "true");
  assert.equal(process.env.GITHUB_REPOSITORY, repository);
  assert.equal(process.env.AFTERBORN_RELEASES, "enabled");

  const ref = await fetch(`${github}/git/ref/heads/main`, {
    headers: {
      Accept: "application/vnd.github+json",
      "Cache-Control": "no-cache",
    },
    redirect: "error",
    signal: AbortSignal.timeout(20_000),
  });

  assert.ok(
    ref.ok,
    `Cannot verify the current main branch (HTTP ${ref.status}).`
  );

  const tip = z
    .object({ object: z.object({ sha: z.string() }) })
    .parse(await ref.json());

  assert.equal(
    tip.object.sha,
    revision(),
    "A newer commit is already on main."
  );
};

if (import.meta.main) {
  const result = decision();

  if (process.argv[2] === "version") {
    await requireMain();
    assert.equal(
      result.next,
      "version",
      "No version proposal is due on this revision."
    );
  }

  if (process.argv[2] === "plan") {
    await requireMain();
    const file = z.string().min(1).parse(process.env.GITHUB_OUTPUT);
    appendFileSync(file, `next=${result.next}\nversion=${version}\n`);
  }

  process.stdout.write(`${result.next} · Afterborn ${version}\n`);
}
