import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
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
import { test } from "../support/world.ts";
import type { World } from "../support/world.ts";

const installer = path.join(root, "install.sh");
const requested = "--version";
const from = "--from";
const directory = "--bin-dir";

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

test("installs offline without a downloader or language runtime and checks the executable before replacement", async ({
  world,
}) => {
  const s = stage(world);
  const file = path.join(world.root, s.name);
  const input = path.join(world.root, program);
  copyFileSync(AFTERBORN, input);
  chmodSync(input, 0o755);
  await create({ file, gzip: true, cwd: world.root }, [program]);
  const sum = `${fileDigest(file)}  ${s.name}\n`;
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
