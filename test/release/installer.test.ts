import {
  chmodSync,
  copyFileSync,
  existsSync,
  linkSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";

import { create } from "tar";
import { expect } from "vite-plus/test";

import {
  archiveName,
  fileDigest,
  host,
  program,
  root,
  version,
} from "../../scripts/release/archive.ts";
import { AFTERBORN } from "../support/build-afterborn.ts";
import { parseReply } from "../support/protocol.ts";
import { test } from "../support/world.ts";
import type { World } from "../support/world.ts";

const installer = path.join(root, "install.sh");
const requested = "--version";
const from = "--from";
const directory = "--bin-dir";

const invoke = (world: World, binary: string, ...args: string[]) => {
  const result = world.run(world.root, binary, [...args, "--agent"]);

  expect(result.stderr).toBe("");

  return parseReply(result.stdout, result.status, args[0]);
};

const stage = (world: World) => {
  const bin = path.join(world.root, "custom path");
  const tools = path.join(world.root, "shell tools");
  const binary = path.join(bin, program);
  const sums = path.join(world.root, "SHA256SUMS.txt");
  const name = archiveName(host());
  mkdirSync(bin);
  mkdirSync(tools);

  for (const tool of [
    "uname",
    "getconf",
    "grep",
    "cut",
    "mktemp",
    "mkdir",
    "cp",
    "rm",
    "gzip",
    "awk",
    "sha256sum",
    "shasum",
    "tar",
    "chmod",
    "mv",
  ]) {
    const system = world.run(world.root, "/bin/sh", [
      "-c",
      'command -v "$1"',
      "lookup",
      tool,
    ]);

    if (system.status === 0) {
      symlinkSync(system.stdout.trim(), path.join(tools, tool));
    }
  }

  world.env.PATH = tools;

  const place = (...args: string[]) =>
    world.run(world.root, "/bin/sh", [installer, directory, bin, ...args]);

  const local = (...args: string[]) => place(from, world.root, ...args);

  const expectPreserved = () => {
    expect(readdirSync(bin)).toStrictEqual([program]);
    expect(readFileSync(binary, "utf-8")).toBe("previous");
  };

  writeFileSync(binary, "previous");

  return { place, local, expectPreserved, bin, binary, name, sums, tools };
};

const release = async (world: World) => {
  const s = stage(world);
  const file = path.join(world.root, s.name);
  const input = path.join(world.root, program);
  copyFileSync(AFTERBORN, input);
  chmodSync(input, 0o755);
  await create({ file, gzip: true, cwd: world.root }, [program]);

  return { ...s, input, sum: `${fileDigest(file)}  ${s.name}\n` };
};

test("installs offline without a downloader or language runtime and checks the executable before replacement", async ({
  world,
}) => {
  const s = await release(world);
  const { input, sum } = s;
  writeFileSync(s.sums, sum + sum);

  expect(s.local().stderr).toContain("ambiguous");

  writeFileSync(s.sums, `${"0".repeat(64)}  ${s.name}\n`);

  expect(s.local().stderr).toContain("Checksum mismatch");

  writeFileSync(s.sums, sum);

  expect(s.local(requested, "999.999.999").stderr).toContain("version differs");

  s.expectPreserved();
  const valid = s.local(requested, `v${version}`);

  expect(valid.stderr).toBe("");
  expect(valid.status).toBe(0);
  expect(valid.stdout).toContain(s.bin);
  expect(fileDigest(s.binary)).toBe(fileDigest(input));

  for (const variable of ["FORCE_COLOR", "CLICOLOR_FORCE"]) {
    Object.assign(world.env, { TERM: "xterm", [variable]: "1" });
    const result = s.local();

    expect(result.stderr).toBe("");
    expect(result.status).toBe(0);
    expect(result.stdout).toContain(`Installed afterborn ${version} in`);

    Reflect.deleteProperty(world.env, variable);
  }

  expect(readdirSync(s.bin)).toStrictEqual([program]);
});

test("upgrades only the confirmed binary and keeps the working copy and cache on uninstall", async ({
  world,
}) => {
  const s = await release(world);
  writeFileSync(s.sums, s.sum);

  expect(s.local().status).toBe(0);

  const original = statSync(s.binary).ino;
  const local = path.join(world.root, "afterborn.lock");
  const cached = path.join(world.home, "cache");
  mkdirSync(cached);
  const record = path.join(cached, "saved");
  writeFileSync(local, "user project");
  writeFileSync(record, "offline data");
  Object.assign(world.env, { PATH: "", AFTERBORN_CACHE_DIR: cached });
  const run = (...args: string[]) => invoke(world, s.binary, ...args);
  const upgrade = ["upgrade", from, world.root];

  expect(run(...upgrade, "--dry-run")).toMatchObject({
    offline: true,
    result: {
      manager: "native",
      path: s.binary,
      outcome: "preview",
      currentVersion: version,
      argv: [],
    },
  });

  for (const command of [upgrade, ["uninstall"]]) {
    expect(run(...command)).toMatchObject({
      exitCode: 5,
      diagnostics: [{ code: "CONFIRMATION_REQUIRED" }],
      nextActions: [{ argv: ["afterborn", "guide", "install", "--json"] }],
    });
    expect(run(...command, "--yes", "--dry-run").exitCode).toBe(2);
  }

  for (const invalid of [s.sum + s.sum, "", `${"0".repeat(64)}  ${s.name}\n`]) {
    writeFileSync(s.sums, invalid);

    expect(run(...upgrade, "--yes")).toMatchObject({
      exitCode: 5,
      diagnostics: [{ code: "CLI_ARCHIVE" }],
    });
  }

  writeFileSync(s.sums, s.sum);

  expect(run(...upgrade, requested, "888.22.17", "--yes")).toMatchObject({
    exitCode: 5,
    diagnostics: [{ code: "CLI_VERSION" }],
  });
  expect(statSync(s.binary).ino).toBe(original);
  expect(readdirSync(s.bin)).toStrictEqual([program]);

  const applied = world.run(world.root, "/bin/sh", [
    "-c",
    'umask 077; exec "$@"',
    "sh",
    s.binary,
    ...upgrade,
    requested,
    version,
    "--yes",
    "--agent",
  ]);

  expect(parseReply(applied.stdout, applied.status, "upgrade")).toMatchObject({
    exitCode: 0,
    result: { outcome: "upgraded", targetVersion: version },
  });
  expect(statSync(s.binary).ino).not.toBe(original);
  expect(statSync(s.binary).mode % 0o1000).toBe(0o755);
  expect(fileDigest(s.binary)).toBe(fileDigest(s.input));
  expect(run("uninstall", "--dry-run").result).toMatchObject({
    outcome: "preview",
    manager: "native",
  });
  expect(run("uninstall", "--yes").result).toMatchObject({
    outcome: "uninstalled",
  });
  expect(readdirSync(s.bin)).toStrictEqual([]);
  expect(readFileSync(local, "utf-8")).toBe("user project");
  expect(readFileSync(record, "utf-8")).toBe("offline data");
});

test.for(["curl", "wget"])(
  "pins GitHub downloads with %s and rejects a mismatched archive",
  async (downloader, { world }) => {
    const s = await release(world);
    const trace = path.join(world.home, "requests");

    const script = [
      "#!/bin/sh",
      "set -eu",
      `while [ "$1" != ${downloader === "curl" ? "--output" : "-O"} ]; do shift; done`,
      'printf "%s\\n" "$3" >> "$HOME/requests"',
      `cp "$TMPDIR/\${3##*/}" "$2"`,
      "",
    ].join("\n");

    writeFileSync(path.join(s.tools, downloader), script, { mode: 0o755 });
    writeFileSync(s.sums, `${"f".repeat(64)}  ${s.name}\n`);

    expect(s.place(requested, version).stderr).toContain("Checksum mismatch");

    s.expectPreserved();
    writeFileSync(s.sums, s.sum);

    expect(s.place().status).toBe(0);

    const base = "https://github.com/ueberBrot/afterborn/releases";
    const requests = readFileSync(trace, "utf-8").trim().split("\n");

    expect(requests).toStrictEqual(
      [`/download/v${version}`, "/latest/download"].flatMap((route) => [
        `${base + route}/SHA256SUMS.txt`,
        `${base + route}/${s.name}`,
      ])
    );
    expect(fileDigest(s.binary)).toBe(fileDigest(s.input));
  }
);

test("a broken standalone copy can be removed offline, never through a package link", ({
  world,
}) => {
  const s = stage(world);
  const uninstall = "--uninstall";

  expect(s.place(uninstall).status).toBe(1);
  expect(s.place(uninstall, "--yes", requested, "1.2.3").status).toBe(1);

  s.expectPreserved();
  const alias = path.join(world.home, program);
  symlinkSync(s.binary, alias);

  expect(s.place(uninstall, directory, world.home, "--yes").status).toBe(1);

  s.expectPreserved();

  expect(s.place(uninstall, "--yes").status).toBe(0);
  expect(s.place(uninstall, "--yes").stdout).toContain("No Afterborn");
  expect(existsSync(s.binary)).toBeFalsy();
});

test("the installer rejects missing package directories and symlinked package roots", ({
  world,
}) => {
  const s = stage(world);
  const cellar = path.join(world.home, "Cellar");
  const link = path.join(world.home, "linked");
  mkdirSync(cellar);
  symlinkSync(cellar, link);

  for (const parent of [cellar, link, path.join(world.home, "node_modules")]) {
    const target = path.join(parent, "new", "bin");

    expect(s.local(directory, target).stderr).toContain("package manager");
    expect(existsSync(path.join(parent, "new"))).toBeFalsy();
  }
});

test("refuses renamed, hard-linked and project-local executables even with --yes", ({
  world,
}) => {
  const renamed = path.join(world.root, "renamed");
  copyFileSync(AFTERBORN, renamed);

  expect(invoke(world, renamed, "uninstall", "--yes")).toMatchObject({
    exitCode: 5,
    diagnostics: [{ code: "CLI_RENAMED" }],
  });

  const file = path.join(world.root, program);
  linkSync(renamed, file);

  expect(invoke(world, file, "uninstall", "--yes")).toMatchObject({
    exitCode: 5,
    diagnostics: [{ code: "CLI_LINKED" }],
  });

  const project = path.join(world.root, "node_modules", host().package);
  mkdirSync(project, { recursive: true });
  const nested = path.join(project, program);
  renameSync(file, nested);

  for (const command of ["upgrade", "uninstall"]) {
    expect(invoke(world, nested, command, "--yes")).toMatchObject({
      exitCode: 5,
      diagnostics: [{ code: "MANAGED_INSTALL" }],
    });
  }

  expect(fileDigest(nested)).toBe(fileDigest(renamed));

  const workspace = path.join(world.root, "workspace");
  mkdirSync(workspace);
  const manifest = path.join(workspace, "package.json");
  writeFileSync(manifest, `{"name":\n "${host().package}"}`);
  const native = path.join(workspace, program);
  copyFileSync(renamed, native);
  const link = path.join(world.root, "node_modules", "platform");
  symlinkSync(workspace, link);

  expect(
    invoke(world, path.join(link, program), "uninstall", "--yes")
  ).toMatchObject({
    exitCode: 5,
    diagnostics: [{ code: "MANAGED_INSTALL" }],
  });
  expect(fileDigest(native)).toBe(fileDigest(renamed));

  const remove = () =>
    world.run(world.root, "/bin/sh", [
      installer,
      "--uninstall",
      "--yes",
      directory,
      workspace,
    ]);

  expect(remove().status).toBe(1);

  renameSync(manifest, `${manifest}.link`);
  symlinkSync(`${manifest}.link`, manifest);

  expect(remove().status).toBe(1);
  expect(invoke(world, native, "uninstall", "--yes").exitCode).toBe(5);
  expect(fileDigest(native)).toBe(fileDigest(renamed));
});

test("only the platform binary selected by the global npm launcher can manage it", ({
  world,
}) => {
  const modules = path.join(world.root, "lib", "node_modules");
  const wrapper = path.join(modules, "@ueberbrot", "afterborn");
  const bin = path.join(world.root, "bin");
  const launcher = path.join(wrapper, "dist", "command.js");
  mkdirSync(path.dirname(launcher), { recursive: true });
  mkdirSync(bin);
  writeFileSync(launcher, "");
  symlinkSync(launcher, path.join(bin, program));
  const { resolve } = createRequire(launcher);
  const platform = host().package;

  const installAt = (base: string) => {
    const dir = path.join(base, platform);
    const binary = path.join(dir, program);
    mkdirSync(dir, { recursive: true });
    writeFileSync(
      path.join(dir, "package.json"),
      JSON.stringify({ name: platform })
    );
    copyFileSync(AFTERBORN, binary);

    return binary;
  };

  const hoisted = installAt(modules);
  const nested = installAt(path.join(wrapper, "node_modules"));
  world.env.PATH = "";

  expect(resolve(`${platform}/package.json`)).toBe(
    path.join(path.dirname(nested), "package.json")
  );
  expect(invoke(world, hoisted, "uninstall", "--yes")).toMatchObject({
    exitCode: 5,
    diagnostics: [{ code: "MANAGED_INSTALL" }],
  });
  expect(invoke(world, nested, "upgrade", "--dry-run").result).toMatchObject({
    manager: "npm",
    launcher: path.join(bin, program),
    path: nested,
  });
});

test("a Homebrew symlink addresses only the matching prefix and never falls back to replacing a keg", ({
  world,
}) => {
  const prefix = path.join(world.root, "brew one");
  const keg = path.join(prefix, "Cellar", program, version, "bin");
  const other = path.join(world.root, "brew two", "bin");
  const bin = path.join(prefix, "bin");

  for (const dir of [keg, bin, other]) {
    mkdirSync(dir, { recursive: true });
  }

  const installed = path.join(keg, program);
  copyFileSync(AFTERBORN, installed);
  const link = path.join(bin, program);
  symlinkSync(installed, link);
  const brew = path.join(bin, "brew");
  const calls = path.join(world.home, "calls");
  world.env.PATH = other;
  writeFileSync(path.join(other, "brew"), "#!/bin/sh\nexit 12\n", {
    mode: 0o755,
  });
  const run = (...args: string[]) => invoke(world, link, ...args);
  const argv = [brew, "upgrade", program];

  expect(run("upgrade", "--dry-run").result).toMatchObject({
    path: installed,
    manager: "homebrew",
    argv,
  });
  expect(run("upgrade", "--yes")).toMatchObject({
    exitCode: 6,
    diagnostics: [{ code: "MANAGER_UNAVAILABLE" }],
  });

  writeFileSync(
    brew,
    '#!/bin/sh\nprintf "%s\\n" "$@" >> "$HOME/calls"\necho noisy\necho noisy >&2\nexit 1\n',
    { mode: 0o755 }
  );

  expect(run("upgrade", "--yes", from, world.root).exitCode).toBe(2);
  expect(run("upgrade", requested, version, "--yes").exitCode).toBe(2);
  expect(run("uninstall", "--dry-run").result).toMatchObject({
    argv: [brew, "uninstall", program],
  });
  expect(existsSync(calls)).toBeFalsy();
  expect(run("uninstall", "--yes")).toMatchObject({
    exitCode: 6,
    diagnostics: [{ code: "MANAGER_FAILED" }],
  });
  expect(fileDigest(installed)).toBe(fileDigest(AFTERBORN));

  writeFileSync(brew, "#!/bin/sh\nexit 0\n");

  expect(run("upgrade", "--yes").result).toMatchObject({
    argv,
    manager: "homebrew",
    outcome: "current",
    targetVersion: version,
  });
  expect(run("uninstall", "--yes")).toMatchObject({
    exitCode: 6,
    diagnostics: [{ code: "MANAGER_INCOMPLETE" }],
  });

  const shell = world.run(world.root, "/bin/sh", [
    installer,
    "--uninstall",
    "--yes",
    directory,
    keg,
  ]);

  expect(shell.status).toBe(1);
  expect(fileDigest(installed)).toBe(fileDigest(AFTERBORN));

  const nested = path.join(
    keg,
    "..",
    "libexec",
    "lib",
    "node_modules",
    host().package,
    program
  );

  mkdirSync(path.dirname(nested), { recursive: true });
  copyFileSync(installed, nested);

  expect(invoke(world, nested, "upgrade", "--dry-run").result).toMatchObject({
    argv,
    manager: "homebrew",
    launcher: link,
  });

  Object.assign(world.env, { LINK: link, KEG_FILE: installed });
  writeFileSync(
    brew,
    '#!/bin/sh\nset -eu\nprintf "%s\\n" "$@" >> "$HOME/calls"\n/bin/rm "$LINK"\n'
  );

  expect(run("upgrade", "--yes")).toMatchObject({
    exitCode: 6,
    diagnostics: [{ code: "MANAGER_INCOMPLETE" }],
  });
  expect(
    invoke(world, installed, "uninstall", "--yes").diagnostics
  ).toMatchObject([{ code: "MANAGED_INSTALL" }]);

  symlinkSync(installed, link);
  writeFileSync(
    brew,
    '#!/bin/sh\nset -eu\nprintf "%s\\n" "$@" >> "$HOME/calls"\n/bin/rm "$LINK" "$KEG_FILE"\n'
  );

  expect(run("uninstall", "--yes").result).toMatchObject({
    manager: "homebrew",
    outcome: "uninstalled",
  });
  expect(readFileSync(calls, "utf-8")).toBe(
    "uninstall\nafterborn\nupgrade\nafterborn\nuninstall\nafterborn\n"
  );
});

test("cleans interrupted staging, explains offline use and rejects invalid destinations before download", ({
  world,
}) => {
  const s = stage(world);

  for (const [value, message] of [
    ["", "--version needs a value."],
    ["v", "Expected --version X.Y.Z."],
    ["1.2", "Expected --version X.Y.Z."],
    ["0.0.0/other", "Use a numbered release such as --version 1.2.3."],
  ] as const) {
    const invalid = s.place(requested, value);

    expect(invalid.status).toBe(1);
    expect(invalid.stderr).toBe(`afterborn: ${message}\n`);
  }

  expect(s.place().stderr).toContain("--from DIR");
  expect(s.place(directory, s.binary).status).toBe(1);

  const redirect = path.join(world.root, "elsewhere");
  mkdirSync(redirect);
  symlinkSync(s.binary, path.join(redirect, program));

  expect(s.place(directory, redirect).stderr).toContain("symbolic link");

  const curl = path.join(s.tools, "curl");
  writeFileSync(curl, '#!/bin/sh\nkill -TERM "$PPID"\n', { mode: 0o755 });

  expect(s.place().status).toBe(143);

  s.expectPreserved();
});

test("stops on an unsupported system", ({ world }) => {
  const s = stage(world);
  const shim = path.join(world.home, "uname");
  writeFileSync(shim, "#!/bin/sh\necho Unknown\n", { mode: 0o755 });
  world.env.PATH = `${world.home}:${s.tools}`;

  expect(s.local().stderr).toContain("Supported hosts");

  s.expectPreserved();
});

test.skipIf(process.getuid?.() === 0)(
  "explains how to fix a read-only destination",
  ({ world }) => {
    const s = stage(world);
    const dest = path.join(s.bin, "read only");
    mkdirSync(dest, { mode: 0o555 });

    expect(s.place(directory, dest).stderr).toContain("writable");

    expect(existsSync(path.join(dest, program))).toBeFalsy();
  }
);
