import {
  cpSync,
  mkdirSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import process from "node:process";

import { expect } from "vite-plus/test";

import { root, writeJson } from "../../scripts/release/archive.ts";
import { test } from "../support/world.ts";

test.for([".changeset", ".changeset/pre"])(
  "release planning recognizes non-ASCII changesets and ignores instructions in %s",
  (directory, { world }) => {
    const cwd = world.root;
    const script = "scripts/release/intent.ts";

    for (const file of [
      script,
      "scripts/release/archive.ts",
      "scripts/openssl.ts",
      "packages/afterborn/src/targets.ts",
    ]) {
      cpSync(path.join(root, file), path.join(cwd, file));
    }

    symlinkSync(
      path.join(root, "node_modules"),
      path.join(cwd, "node_modules")
    );
    const plan = () => world.run(cwd, process.execPath, [script]);
    const folder = path.join(cwd, directory);

    const ignored = [
      "AGENTS.md",
      "CLAUDE.md",
      "GEMINI.md",
      "ReadMe.md",
      ".hidden.md",
    ];

    const manifest = path.join(cwd, "package.json");
    const log = path.join(cwd, "packages/afterborn/CHANGELOG.md");
    const change = path.join(folder, "café.md");

    world.git(cwd, "init", "-b", "main");
    mkdirSync(folder, { recursive: true });
    writeJson(manifest, { version: "1.0.0", type: "module" });

    for (const name of ignored) {
      writeFileSync(path.join(folder, name), "Instructions");
    }

    world.commitAll(cwd, "instructions");
    world.git(cwd, "commit", "--allow-empty", "-m", "unchanged");

    expect(plan().stdout).toContain("none · Afterborn 1.0.0");

    writeFileSync(
      change,
      '---\n"@ueberbrot/afterborn": patch\n---\n\nUpdate.\n'
    );
    world.commitAll(cwd, "propose a patch");

    expect(plan().stdout).toContain("version · Afterborn 1.0.0");

    unlinkSync(change);
    writeJson(manifest, { version: "1.0.1", type: "module" });
    writeFileSync(log, "## 1.0.1\n\nUpdate.\n");
    world.commitAll(cwd, "consume the patch");

    expect(plan().stdout).toContain("release · Afterborn 1.0.1");

    for (const name of ignored) {
      unlinkSync(path.join(folder, name));
    }

    writeJson(manifest, { version: "1.0.2", type: "module" });
    writeFileSync(log, "## 1.0.2\n\nNo changeset.\n");
    world.commitAll(cwd, "delete only ignored files");

    expect(plan().stderr).toContain("must consume a changeset");
  }
);
