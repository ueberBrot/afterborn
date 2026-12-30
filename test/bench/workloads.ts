import assert from "node:assert/strict";
import {
  existsSync,
  statSync,
  mkdirSync,
  renameSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";

import { httpsFixture } from "../support/git-https.ts";
import { fixture } from "../support/world.fixture.ts";
import type { World } from "../support/world.fixture.ts";

export const workloads = [
  "tiny-init",
  "init-1k",
  "init-10k",
  "binary",
  "subtree",
  "plan-1k",
  "plan-10k",
  "one-change",
  "rename-delete",
  "adopt",
  "answer",
  "layer",
  "conflict",
  "rollback",
  "https-cold",
  "https-warm",
  "https-offline",
] as const;

export type Workload = (typeof workloads)[number];

export interface Job {
  cwd: string;
  args: string[];
  prepare?: "fresh" | "cold" | "rollback";
  conflict?: boolean;
  source?: string;
  expectedTree?: string;
  remote?: Awaited<ReturnType<typeof httpsFixture>> & {
    marker: string;
    requestSamples: number[];
  };
  expectedActions?: { kind: "add" | "delete" | "modify"; path: string }[];
}

const release = (w: World, dir: string) =>
  w.commitAll(dir, "benchmark release");

const directory = (w: World, name: string, format: string) => {
  const dir = path.join(w.root, name);
  w.git(w.root, "init", "-q", "-b", "main", `--object-format=${format}`, dir);

  return dir;
};

const write = (dir: string, name: string, body: string | Buffer) => {
  const file = path.join(dir, name);
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, body);
};

const corpus = (dir: string, count: number) => {
  for (let i = 0; i < count; i += 1) {
    const id = String(i).padStart(5, "0");
    write(
      dir,
      `files/${id}.txt`,
      `record = ${id}\n${"small template file\n".repeat(12)}`
    );
  }
};

const ensure = (w: World, cwd: string, command: string[], code = 0) => {
  const r = w.run(cwd, "afterborn", [...command, "--quiet"]);
  assert.equal(
    r.status,
    code,
    `${command[0]} fixture setup failed with exit ${r.status}`
  );
};

const subdir = "apps/clients/team/starters/api";
const main = "files/00000.txt";

const mode = (w: World, cwd: string) =>
  w.git(cwd, "rev-parse", "--show-object-format");

export const makeWorld = (resources: AsyncDisposableStack, binary: string) => {
  const w = fixture(resources, {
    deadline: performance.now() + 30 * 60 * 1000,
    interruptible: true,
  });

  const { env, home } = w;
  env.GIT_CONFIG_GLOBAL = path.join(home, "config");
  w.git(home, "config", "--global", "gc.auto", "0");
  w.git(home, "config", "--global", "maintenance.auto", "false");
  env.PATH = `${home}${path.delimiter}${env.PATH}`;
  Object.assign(env, {
    AFTERBORN_CACHE_DIR: path.join(home, "cache"),
    GIT_AUTHOR_DATE: "2000-01-01T00:00:00Z",
    GIT_COMMITTER_DATE: "2000-01-01T00:00:00Z",
  });
  symlinkSync(binary, path.join(home, "afterborn"));
  symlinkSync(
    path.join(path.dirname(binary), "test/bench/prepare.sh"),
    path.join(home, "prepare")
  );
  symlinkSync(
    path.join(path.dirname(binary), "test/bench/trace-git.sh"),
    path.join(home, "trace-git")
  );
  writeFileSync(path.join(home, "afterborn-benchmark"), "");

  return w;
};

const seed = (w: World, name: Workload, format: string) => {
  const src = directory(w, "upstream", format);

  if (name === "binary") {
    const bytes = Buffer.alloc(16 * 1024 * 1024);
    let cursor = 19;

    for (let i = 0; i < bytes.length; i += 4) {
      cursor = (cursor * 1_664_525 + 1_013_904_223) % 4_294_967_296;
      bytes.writeUInt32LE(cursor, i);
    }

    write(src, "asset.bin", bytes);
  } else if (name === "answer") {
    write(
      src,
      "afterborn.template.toml",
      'format=1\n[questions.name]\ndefault="starter"\n'
    );
    write(src, "title.ab", "name={{ name }}\n");
  } else {
    const wide = name === "subtree" || name.endsWith("10k");
    const count = wide ? 10_000 : 1000;
    corpus(src, name === "tiny-init" ? 3 : count);

    if (name === "subtree") {
      corpus(path.join(src, subdir), 5);
    }
  }

  const base = release(w, src);
  assert.equal(mode(w, src), format);

  return { src, base };
};

const layer = (w: World, cwd: string, format: string) => {
  for (const id of ["ci", "docs"]) {
    const dir = directory(w, id, format);
    write(dir, id, "first\n");
    release(w, dir);
    ensure(w, cwd, ["add", `../${id}`, "--as", id, "--yes"]);
    write(dir, id, "second\n");
    release(w, dir);
  }

  return {
    cwd,
    args: ["plan", "--offline", "--source", "ci"],
    source: path.join(w.root, "ci"),
    expectedActions: [{ kind: "modify", path: "ci" }],
  } satisfies Job;
};

const change = (w: World, cwd: string, src: string, name: Workload) => {
  if (name === "rename-delete") {
    unlinkSync(path.join(src, main));
    renameSync(path.join(src, "files"), path.join(src, "moved"));
    release(w, src);

    const files = Array.from(
      { length: 1000 },
      (_, index) => `${String(index).padStart(5, "0")}.txt`
    );

    return {
      cwd,
      args: ["plan", "--offline"],
      expectedActions: [
        ...files.map((file) => ({
          kind: "delete" as const,
          path: `files/${file}`,
        })),
        ...files
          .slice(1)
          .map((file) => ({ kind: "add" as const, path: `moved/${file}` })),
      ],
    };
  }

  write(src, main, "new upstream\n");
  release(w, src);

  const job: Job = {
    cwd,
    args: ["plan", "--offline"],
    expectedActions: [{ kind: "modify", path: main }],
  };

  if (name === "one-change") {
    return job;
  }

  write(cwd, main, "custom\n");
  release(w, cwd);

  if (name === "conflict") {
    return { ...job, conflict: true };
  }

  ensure(w, cwd, [...job.args, "--save", "../conflict.json"], 4);

  return {
    cwd,
    args: ["update", "--abort"],
    prepare: "rollback",
  } satisfies Job;
};

const transport = async (w: World, src: string, name: Workload) => {
  const marker = path.join(w.home, "sample");
  const requestSamples: number[] = [];

  const fixtureServer = await httpsFixture(w, src, () => {
    if (existsSync(marker)) {
      requestSamples.push(statSync(marker).size);
    }
  });

  const remote = { ...fixtureServer, marker, requestSamples };
  const args = ["init", remote.source, "output", "--yes"];

  return {
    cwd: w.root,
    args: name === "https-offline" ? [...args, "--offline"] : args,
    prepare: name === "https-cold" ? "cold" : "fresh",
    remote,
  } satisfies Job;
};

export const scenario: (
  world: World,
  name: Workload,
  format: string
) => Promise<Job> = async (w: World, name: Workload, format: string) => {
  const { src, base } = seed(w, name, format);

  if (name.startsWith("https-")) {
    return await transport(w, src, name);
  }

  if (name === "adopt") {
    const cwd = path.join(w.root, "project");
    w.git(w.root, "clone", "-q", "--no-local", "upstream", "project");
    write(cwd, main, "custom\n");
    release(w, cwd);

    return { cwd, args: ["adopt", "../upstream", "--base", base, "--dry-run"] };
  }

  const args = ["init", "./upstream", "output", "--yes"];

  if (name === "subtree") {
    return {
      cwd: w.root,
      args: [...args, "--subdir", subdir],
      prepare: "fresh",
      expectedTree: `HEAD:${subdir}`,
    };
  }

  if (name.endsWith("init") || name.startsWith("init-") || name === "binary") {
    return { args, cwd: w.root, prepare: "fresh", expectedTree: "HEAD" };
  }

  const cwd = path.join(w.root, "project");
  ensure(w, w.root, ["init", "./upstream", "project", "--yes"]);

  if (name === "answer") {
    return {
      cwd,
      args: ["plan", "--offline", "--data", "name=orders"],
      expectedActions: [{ kind: "modify", path: "title" }],
    };
  }

  if (name === "layer") {
    return layer(w, cwd, format);
  }

  if (name.startsWith("plan-")) {
    return { cwd, args: ["plan", "--offline"], expectedActions: [] };
  }

  return change(w, cwd, src, name);
};

export const clearCache = (w: World) => {
  rmSync(path.join(w.home, "cache"), { force: true, recursive: true });
};
