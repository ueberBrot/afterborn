import assert from "node:assert/strict";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import process from "node:process";

import {
  archives,
  checkedArchive,
  fileDigest,
  host,
  installer,
  packed,
  product,
  program,
  revision,
  root,
  version,
  writeJson,
} from "../../scripts/release/archive.ts";
import { verifyBundles } from "../../scripts/release/pack.ts";
import { run as execute } from "../support/command.ts";
import { connectMcp } from "../support/mcp.ts";
import { parseReply } from "../support/protocol.ts";
import { fixture } from "../support/world.fixture.ts";
import type { World } from "../support/world.fixture.ts";
import { registry } from "./registry.ts";

const modules = "node_modules";
const descriptor = "package.json";

const example = async (
  world: World,
  dir: string,
  binary: string,
  ...prefix: string[]
) => {
  const src = path.join(dir, "sample template");
  const dest = path.join(dir, "created app");

  const run = (cwd: string, ...args: string[]) => {
    const result = world.run(cwd, binary, [...prefix, ...args]);
    assert.equal(result.status, 0, result.stderr || result.stdout);

    return result.stdout.trim();
  };

  assert.equal(run(dir, "--version"), `afterborn ${version}`);
  world.git(dir, "init", "-b", "main", src);
  const input = path.join(src, "README.md");
  writeFileSync(input, "initial\n");
  world.commitAll(src, "first release");
  run(dir, "init", src, dest, "--yes");
  parseReply(run(dest, "doctor", "--agent"), 0, "doctor");
  writeFileSync(input, "updated\n");
  world.commitAll(src, "new release");

  await using resources = new AsyncDisposableStack();

  const client = await connectMcp(
    { ...world, resources },
    dest,
    ["--allow-source", src],
    [binary, ...prefix]
  );

  const preview = await client.callTool({ name: "plan" });
  assert.deepEqual(
    preview.structuredContent,
    parseReply(run(dest, "plan", "--offline", "--agent"), 0, "plan")
  );
  parseReply(run(dest, "update", "--yes", "--json"), 0, "update");
  const status = await client.callTool({ name: "status" });
  assert.deepEqual(
    status.structuredContent,
    parseReply(run(dest, "status", "--agent"), 0, "status")
  );
  assert.equal(
    readFileSync(path.join(dest, "README.md"), "utf-8"),
    "updated\n"
  );
  const bad = world.run(dest, binary, [...prefix, "invalid-command", "--json"]);
  assert.equal(parseReply(bad.stdout, bad.status).status, "error");
  assert.equal(bad.stderr, "");
};

const unpack = async (world: World) => {
  const { meta } = await checkedArchive(
    host(),
    revision(),
    process.env.ARCHIVE_SHA256
  );

  const directory = path.join(world.root, "installed bin");

  const script = path.join(archives, installer);
  assert.equal(fileDigest(script), fileDigest(path.join(root, installer)));

  const result = world.run(world.root, "/bin/sh", [
    script,
    "--from",
    archives,
    "--version",
    version,
    "--bin-dir",
    directory,
  ]);

  assert.equal(result.status, 0, result.stderr);
  const binary = path.join(directory, program);
  assert.equal(fileDigest(binary), meta.binarySha256);
  await example(world, directory, binary);

  const manage = (...args: string[]) => {
    const response = world.run(directory, binary, [...args, "--json", "--yes"]);

    assert.equal(response.status, 0, response.stderr || response.stdout);

    return parseReply(response.stdout, response.status, args[0]);
  };

  assert.equal(
    manage("upgrade", "--from", archives, "--version", version).status,
    "ok"
  );
  assert.equal(fileDigest(binary), meta.binarySha256);
  assert.equal(manage("uninstall").status, "ok");
  assert.ok(!existsSync(binary));

  return meta;
};

const install = async (
  world: World,
  url: string,
  packageManager: "npm" | "bun",
  mode: "local" | "global" | "omitted"
) => {
  const cwd = mkdtempSync(path.join(world.root, `${packageManager} ${mode} `));
  const prefix = path.join(cwd, "prefix");

  const cli =
    mode === "global"
      ? path.join(prefix, "bin", program)
      : path.join(cwd, modules, ".bin", program);

  if (mode !== "global") {
    writeJson(path.join(cwd, descriptor), {
      private: true,
      dependencies: { [product]: version },
    });
  }

  const env = {
    ...world.env,
    PATH: `${path.dirname(process.execPath)}${path.delimiter}${world.env.PATH}`,
    npm_config_cache: path.join(cwd, "npm-cache"),
    npm_config_registry: url,
    npm_config_fetch_retries: "0",
    npm_config_userconfig: "/dev/null",
    npm_config_update_notifier: "false",
    BUN_INSTALL_CACHE_DIR: path.join(cwd, "bun-cache"),
    BUN_INSTALL: prefix,
    BUN_INSTALL_GLOBAL_DIR: path.join(prefix, "install", "global"),
    BUN_INSTALL_BIN: path.join(prefix, "bin"),
    BUN_CONFIG_REGISTRY: url,
  };

  const flags =
    packageManager === "npm" ? ["--no-audit", "--no-fund"] : ["--no-progress"];

  if (mode === "global") {
    flags.push("-g", product);

    if (packageManager === "npm") {
      flags.push("--prefix", prefix);
    }
  } else if (mode === "omitted") {
    flags.push("--omit=optional");
  }

  await execute(
    cwd,
    packageManager,
    ["install", "--ignore-scripts", `--registry=${url}`, ...flags],
    env,
    { signal: AbortSignal.timeout(60_000) }
  );

  return { cwd, cli, env };
};

const bunOnly = (world: World, cwd: string) => {
  const folder = path.join(cwd, "tools");
  mkdirSync(folder);

  for (const tool of ["git", "bun"]) {
    const found = world.run(cwd, "/bin/sh", [
      "-c",
      'command -v "$1"',
      "sh",
      tool,
    ]);

    assert.equal(found.status, 0, found.stderr);
    symlinkSync(found.stdout.trim(), path.join(folder, tool));
  }

  world.env.PATH = folder;
  assert.notEqual(
    world.run(cwd, "/bin/sh", ["-c", "command -v node"]).status,
    0
  );
};

const checkInstall = async (
  world: World,
  url: string,
  manager: "npm" | "bun",
  expected: string,
  mode: "local" | "global" = "local"
) => {
  const { cwd, cli, env } = await install(world, url, manager, mode);
  const { resolve } = createRequire(realpathSync(cli));
  const native = resolve(`${host().package}/package.json`);
  const binary = path.join(path.dirname(native), program);

  assert.ok(native.startsWith(cwd + path.sep));
  assert.equal(fileDigest(binary), expected);

  if (manager === "bun") {
    const original = world.env.PATH;

    try {
      bunOnly(world, cwd);
      await example(world, cwd, "bun", cli);
    } finally {
      world.env.PATH = original;
    }
  } else {
    await example(world, cwd, cli);
  }

  const manage = async (command: "upgrade" | "uninstall") => {
    const status = mode === "global" ? 0 : 5;

    const response = await execute(
      cwd,
      manager === "bun" ? "bun" : cli,
      [...(manager === "bun" ? [cli] : []), command, "--yes", "--agent"],
      env,
      { status, signal: AbortSignal.timeout(60_000) }
    );

    const reply = parseReply(response, status, command);

    if (reply.status === "error") {
      assert.equal(reply.diagnostics[0]?.code, "MANAGED_INSTALL");
    } else {
      assert.ok(reply.command === "upgrade" || reply.command === "uninstall");
      assert.equal(reply.result.manager, manager);
    }
  };

  await manage("upgrade");
  assert.equal(fileDigest(binary), expected);

  if (mode === "global" && manager === "npm") {
    const meta = readFileSync(native);
    writeJson(native, {
      name: host().package,
      version: version === "0.0.0" ? "0.0.1" : "0.0.0",
    });
    const result = world.run(cwd, cli, ["--version"]);
    assert.equal(result.status, 125);
    assert.match(result.stderr, /VERSION.*Reinstall/u);
    assert.equal(result.stdout, "");
    writeFileSync(native, meta);
  }

  await manage("uninstall");
  assert.equal(existsSync(cli), mode === "local");
  assert.equal(existsSync(binary), mode === "local");
  process.stdout.write(
    `${manager} (${mode}) installed and ran ${product}@${version} on ${host().id}\n`
  );
};

const absent = async (world: World, url: string, mode: "omitted" | "local") => {
  const { cwd, cli } = await install(world, url, "npm", mode);
  const result = world.run(cwd, cli, ["--version"]);
  assert.equal(result.status, 125);
  assert.match(result.stderr, /optional dependencies/u);
  assert.equal(result.stdout, "");
};

const main = async () => {
  await using resources = new AsyncDisposableStack();
  const world = fixture(resources);
  const checksums = process.env.PACKAGE_CHECKSUMS;
  assert.ok(
    checksums !== undefined,
    "Provide the checksums from the pack step."
  );
  verifyBundles(packed, checksums);
  const meta = await unpack(world);
  const server = await registry(world);
  await checkInstall(world, server.url, "npm", meta.binarySha256, "global");
  await checkInstall(world, server.url, "bun", meta.binarySha256, "global");
  await checkInstall(world, server.url, "npm", meta.binarySha256);
  await checkInstall(world, server.url, "bun", meta.binarySha256);
  assert.ok(server.requests.includes(`${host().package}/-/package.tgz`));
  await absent(world, server.url, "omitted");
  server.omitPlatform();
  await absent(world, server.url, "local");
  process.stdout.write(
    "Missing and omitted platform dependencies handled safely.\n"
  );
};

await main();
