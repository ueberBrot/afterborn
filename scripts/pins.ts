import { execFileSync } from "node:child_process";
import { readFileSync, readlinkSync } from "node:fs";
import { isDeepStrictEqual } from "node:util";

import { z } from "zod";

import { mcpServers } from "../.mcp.json";
import { engines, packageManager, version } from "../package.json";
import { targets } from "../packages/afterborn/src/targets.ts";
import { skills } from "../skills-lock.json";
import { libraryDir } from "./openssl.ts";
import { testMatrix } from "./release/ci.ts";
import { manifestFor } from "./release/pack.ts";

const read = (name: string) => readFileSync(name, "utf-8");
const codex = Bun.TOML.parse(read(".codex/config.toml"));

if (
  !("mcp_servers" in codex) ||
  !isDeepStrictEqual(codex.mcp_servers, mcpServers)
) {
  throw new Error("Keep .codex/config.toml and .mcp.json servers in sync.");
}

const manifest = read("package.blood");
const toolchain = /toolchain: "(?<pin>[0-9.]+)"/u.exec(manifest)?.groups?.pin;
const installed = execFileSync("blood", ["--version"], { encoding: "utf-8" });

const node = execFileSync(
  "node",
  ["-p", "process.versions.bun ? 'Bun' : process.version"],
  { encoding: "utf-8" }
).trim();

if (
  node !== `v${engines.node}` ||
  read(".node-version").trim() !== engines.node
) {
  throw new Error(
    `Expected Node ${engines.node}. Check .node-version and PATH.`
  );
}

if (`bun@${Bun.version}` !== packageManager) {
  throw new Error(`Expected ${packageManager}. Check Bun on PATH.`);
}

if (toolchain === undefined || !installed.startsWith(`blood ${toolchain} `)) {
  throw new Error("Blood version differs from package.blood");
}

if (
  !manifest.includes(`version: "${version}"`) ||
  manifest.split(`lib_dirs: ["${libraryDir}"]`).length !== 3 ||
  !read("src/main.blood").includes(`VERSION: str = "${version}"`)
) {
  throw new Error("Afterborn CLI and package versions disagree");
}

if (
  !read(".agents/skills/blood/SKILL.md").includes(`v${toolchain}`) ||
  readlinkSync(".claude/skills/blood") !== "../../.agents/skills/blood" ||
  skills.blood.source !== "anomalyco/blood" ||
  !/^[a-f0-9]{40}$/u.test(skills.blood.commit)
) {
  throw new Error(
    "Update the Blood skill and Claude symlink with the compiler"
  );
}

manifestFor();

for (const target of targets) {
  manifestFor(target);
  const name = `blood-${toolchain}-${target.id}.tar.gz`;

  const entries = read(".github/blood-checksums.txt")
    .split("\n")
    .filter((line) => line.endsWith(`  ${name}`));

  if (entries.length !== 1 || !/^[a-f0-9]{64} {2}/u.test(entries[0] ?? "")) {
    throw new Error(`Invalid checksum inventory for ${name}`);
  }
}

const expression = (value: string) => `\${{ ${value} }}`;

const runnerSchema = z.object({ id: z.string(), runner: z.string() });

const strategy = <T extends z.ZodType>(leg: T) =>
  z.object({
    "runs-on": z.literal(expression("matrix.runner")),
    strategy: z.object({
      matrix: z.strictObject({ include: z.array(leg) }),
    }),
  });

const native = strategy(
  runnerSchema.extend({
    container: z
      .string()
      .regex(/^almalinux:9@sha256:[a-f0-9]{64}$/u)
      .optional(),
  })
);

const cliTests = strategy(runnerSchema.extend({ shard: z.string() }));

const { jobs } = z
  .object({
    jobs: z.object({
      "build-linux": native.extend({
        container: z.literal(expression("matrix.container")),
      }),
      "build-macos": native,
      "test-linux": cliTests.extend({ needs: z.literal("build-linux") }),
      "test-macos": cliTests.extend({ needs: z.literal("build-macos") }),
      install: native,
    }),
  })
  .parse(Bun.YAML.parse(read(".github/workflows/ci.yml")));

const platforms = targets.map(({ id, runner, platform }) => ({
  id,
  runner,
  linux: platform === "linux",
}));

const installs = jobs.install.strategy.matrix.include;

const actual = installs.map(({ id, runner, container }) => ({
  id,
  runner,
  linux: container !== undefined,
}));

if (!isDeepStrictEqual(actual, platforms)) {
  throw new Error("Keep the CI runners and native package targets in sync.");
}

for (const os of ["linux", "macos"] as const) {
  const builds = jobs[`build-${os}`].strategy.matrix.include;
  const expected = installs.filter(({ id }) => id.startsWith(`${os}-`));

  if (!isDeepStrictEqual(builds, expected)) {
    throw new Error(`Keep the ${os} build and install runners in sync.`);
  }

  const tests = jobs[`test-${os}`].strategy.matrix.include;

  const shards = testMatrix.filter(({ id }) =>
    builds.some((leg) => leg.id === id)
  );

  if (!isDeepStrictEqual(tests, shards)) {
    throw new Error(`Keep the ${os} CLI shards and required CI jobs in sync.`);
  }
}

const siteStep = z.object({
  uses: z.string().optional(),
  run: z.string().optional(),
  id: z.string().optional(),
  if: z.string().optional(),
  env: z.record(z.string(), z.string()).optional(),
});

const siteJob = z.object({ steps: z.array(siteStep) });

const fromStep = (key: string) => expression(`steps.release.outputs.${key}`);

const { jobs: siteJobs } = z
  .object({
    jobs: z.object({
      build: siteJob.extend({
        outputs: z.object({
          version: z.literal(fromStep("version")),
          identity: z.literal(fromStep("identity")),
        }),
      }),
      deploy: siteJob.extend({ needs: z.literal("build"), if: z.string() }),
    }),
  })
  .parse(Bun.YAML.parse(read(".github/workflows/website.yml")));

const builtVersion = "needs.build.outputs.version";
const builtIdentity = "needs.build.outputs.identity";

if (!siteJobs.deploy.if.includes(`${builtVersion} != ''`)) {
  throw new Error("A source-only build must skip deployment.");
}

for (const [name, action] of [
  ["build", "upload-pages-artifact"],
  ["deploy", "deploy-pages"],
] as const) {
  const { steps } = siteJobs[name];

  const guard = steps.findIndex(
    (step) =>
      step.run === "node scripts/release/pages.ts" && step.id === "release"
  );

  const publish = steps.findIndex(
    (step) => step.uses?.startsWith(`actions/${action}@`) === true
  );

  const enabled = steps[publish]?.if;

  if (
    guard === -1 ||
    publish <= guard ||
    enabled === undefined ||
    !enabled.includes("steps.release.outputs.version != ''")
  ) {
    throw new Error(`Verify the public downloads before ${action}.`);
  }

  if (name === "build") {
    const verified = steps
      .slice(guard + 1, publish)
      .some(
        (step) =>
          step.if === undefined &&
          step.env?.AFTERBORN_SITE_RELEASE === fromStep("version") &&
          isDeepStrictEqual(step.run?.trim().split("\n"), [
            "bun run vp run site:check",
            "bun run vp run site:build",
            "node scripts/site.ts",
          ])
      );

    if (!verified) {
      throw new Error(
        "Build the site with the verified version before upload."
      );
    }

    continue;
  }

  const linked = (key: string, output: string) =>
    steps[guard]?.env?.[`DEPLOY_${key.toUpperCase()}`] === expression(output) &&
    enabled.includes(`steps.release.outputs.${key} != ''`) &&
    enabled.includes(`steps.release.outputs.${key} == ${output}`);

  if (
    guard !== publish - 1 ||
    !linked("version", builtVersion) ||
    !linked("identity", builtIdentity)
  ) {
    throw new Error(
      "Match the checked downloads to the built site immediately before deploying."
    );
  }
}
