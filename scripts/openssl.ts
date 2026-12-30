import { execFileSync } from "node:child_process";
import { hash } from "node:crypto";
import {
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempDisposableSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import { availableParallelism } from "node:os";
import path from "node:path";
import process from "node:process";

const release = "openssl-3.5.10";

const digest =
  "809c73022dfbda5dc7c6c6908cb838d59cbbace61c02f4e6b5cbf0b3c456ca03";

export const libraryDir = `node_modules/.cache/afterborn/${release}`;

const host = `${process.platform}-${process.arch}`;

const configs = new Map([
  ["darwin-arm64", ["darwin64-arm64-cc", "-mmacosx-version-min=15.0"]],
  ["linux-arm64", ["linux-aarch64"]],
  ["linux-x64", ["linux-x86_64"]],
]);

const record = "build.json";
const artifacts = ["libssl.a", "libcrypto.a", "LICENSE.txt"];

const stamp = (directory: string, options: string[]) =>
  JSON.stringify({
    digest,
    host,
    options,
    files: artifacts.map((name) =>
      hash("sha256", readFileSync(path.join(directory, name)))
    ),
  });

export const prepare = async (install: boolean) => {
  const config = configs.get(host);

  if (!config) {
    throw new Error(`No native OpenSSL target for ${host}.`);
  }

  const options = [
    ...config,
    "no-shared",
    "no-tests",
    "no-apps",
    "no-docs",
    "no-module",
    "no-legacy",
    "no-engine",
    "no-dso",
    "no-autoload-config",
    "--openssldir=/etc/ssl",
    "--prefix=/usr",
  ];

  const dest = path.resolve(import.meta.dirname, "..", libraryDir);

  if (existsSync(dest)) {
    if (
      lstatSync(dest).isDirectory() &&
      [...artifacts, record].every(
        (name) =>
          lstatSync(path.join(dest, name), {
            throwIfNoEntry: false,
          })?.isFile() === true
      ) &&
      readFileSync(path.join(dest, record), "utf-8") === stamp(dest, options)
    ) {
      return;
    }

    throw new Error(
      `Outdated or incomplete OpenSSL build in ${dest}. Remove that directory and run vp run setup again.`
    );
  }

  if (!install) {
    throw new Error(
      "OpenSSL libraries are missing. Run vp run setup before building."
    );
  }

  process.stdout.write(`Building ${release} for ${host}…\n`);
  const parent = path.dirname(dest);
  mkdirSync(parent, { recursive: true });
  using scratch = mkdtempDisposableSync(path.join(parent, "openssl-build-"));
  const archive = path.join(scratch.path, "openssl.tar.gz");
  const source = path.join(scratch.path, release);

  const response = await fetch(
    `https://github.com/openssl/openssl/releases/download/${release}/${release}.tar.gz`,
    { signal: AbortSignal.timeout(120_000) }
  );

  if (!response.ok) {
    throw new Error(
      `OpenSSL source download failed (HTTP ${response.status}).`
    );
  }

  const bytes = Buffer.from(await response.arrayBuffer());

  if (hash("sha256", bytes) !== digest) {
    throw new Error("OpenSSL source checksum failed.");
  }

  writeFileSync(archive, bytes);
  execFileSync("tar", ["-xzf", archive], { cwd: scratch.path });

  const build: import("node:child_process").ExecFileSyncOptions = {
    cwd: source,
    stdio: ["ignore", "ignore", "pipe"],
    timeout: 600_000,
  };

  execFileSync("./Configure", options, build);
  execFileSync(
    "make",
    [`-j${Math.min(6, availableParallelism())}`, "build_libs"],
    build
  );
  const stage = path.join(scratch.path, "lib");
  mkdirSync(stage);

  for (const file of artifacts) {
    copyFileSync(path.join(source, file), path.join(stage, file));
  }

  writeFileSync(path.join(stage, record), stamp(stage, options));
  renameSync(stage, dest);
};

export const inspect = (file: string) => {
  const mac = process.platform === "darwin";

  const output = execFileSync(
    mac ? "otool" : "readelf",
    [mac ? "-L" : "-d", path.resolve(file)],
    { encoding: "utf-8" }
  );

  if (
    !output.includes(mac ? "compatibility version" : "(NEEDED)") ||
    /lib(?:ssl|crypto)\.(?:so|dylib|[0-9])/u.test(output)
  ) {
    throw new Error(
      "Expected a native executable with the bundled OpenSSL libraries. Re-run vp run setup and rebuild."
    );
  }
};

if (import.meta.main) {
  const [mode, file] = process.argv.slice(2);

  if (mode === "--linked" && file !== undefined) {
    inspect(file);
  } else if (mode === undefined || mode === "--verify") {
    await prepare(mode === undefined);
  } else {
    throw new Error(
      "Use node scripts/openssl.ts [--verify | --linked EXECUTABLE]."
    );
  }
}
