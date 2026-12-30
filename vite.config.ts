import { availableParallelism } from "node:os";
import process from "node:process";

import fmt from "ultracite/oxfmt";
import antiSlop from "ultracite/oxlint/anti-slop";
import core from "ultracite/oxlint/core";
import { selectJsPlugins } from "ultracite/oxlint/js-plugins";
import landmines from "ultracite/oxlint/landmines";
import vitest from "ultracite/oxlint/vitest";
import { defineConfig } from "vite-plus";

const plugins = selectJsPlugins(["sonarjs"]);
const checkPins = "bun scripts/pins.ts";
const testTls = "node --test test/release/openssl.ts";
const site = "apps/site";

const toolFolders = [
  ".agents/**",
  ".claude/**",
  "apps/site/.astro/**",
  "apps/site/dist/**",
  "skills-lock.json",
];

export default defineConfig({
  fmt: {
    ...fmt,
    ignorePatterns: [...fmt.ignorePatterns, ...toolFolders, "**/*.md"],
  },
  lint: {
    env: { browser: false, node: true },
    extends: [core, antiSlop, landmines, plugins, vitest],
    ignorePatterns: [...(core.ignorePatterns ?? []), ...toolFolders],
    options: { typeAware: true, typeCheck: true },
    overrides: [
      {
        files: ["test/**"],
        plugins: ["vitest"],
        rules: {
          "landmines/no-cold-start-in-test": "off",
          "vitest/max-expects": "off",
          "vitest/no-standalone-expect": [
            "error",
            {
              additionalTestBlockFunctions: ["test", "test.for", "test.skipIf"],
            },
          ],
        },
      },
      {
        files: ["apps/site/**/*.astro"],
        rules: {
          "sonarjs/unused-import": "off",
          "unicorn/filename-case": "off",
        },
      },
      {
        files: ["vite.config.ts"],
        rules: { "landmines/no-flake-masking": "off" },
      },
    ],
    rules: {
      "landmines/no-comments": [
        "error",
        {
          allow: ["WARNING", "SAFETY"],
        },
      ],
      "sonarjs/no-os-command-from-path": "off",
    },
  },
  run: {
    bail: false,
    cache: false,
    tasks: {
      build: [
        "node scripts/openssl.ts --verify",
        "blood build afterborn.main --release -o ./afterborn",
        "node scripts/openssl.ts --linked ./afterborn",
      ],
      bench: "node test/bench/run.ts",
      "site:dev": { command: "vp exec astro dev", cwd: site },
      "site:build": { command: "vp exec astro build --force", cwd: site },
      "site:preview": { command: "vp exec astro preview", cwd: site },
      "site:sync": { command: "vp exec astro sync", cwd: site },
      "site:types": {
        command:
          "vp exec tsrs -p tsconfig.astro.json --noEmit --runExternalCode",
        cwd: site,
      },
      "site:check": ["vp run site:sync", "vp run site:types"],
      "site:examples": "node test/docs.ts",
      "site:verify": ["vp run site:examples", "vp run site:static"],
      "site:static": [
        "AFTERBORN_BASE=/afterborn AFTERBORN_SITE_RELEASE=10.0.0 vp run site:build",
        "AFTERBORN_BASE=/afterborn AFTERBORN_SITE_RELEASE=10.0.0 node scripts/site.ts",
        "AFTERBORN_BASE=/ vp run site:build",
        "AFTERBORN_BASE=/ node scripts/site.ts",
      ],
      "refresh:docs": [
        "node test/docs.ts --write",
        "vp fmt apps/site/src/story.json",
      ],
      "archive:release": "node scripts/release/archive.ts",
      "archive:ci": {
        command: testTls,
        dependsOn: ["archive:release", "test:native"],
      },
      "pack:release": "node scripts/release/pack.ts",
      "test:install": "node test/release/install.ts",
      "plan:release": "node scripts/release/intent.ts",
      "verify:release": [
        "node scripts/release/registry.ts",
        "node scripts/release/github.ts",
      ],
      "version:release": [
        "changeset version",
        "node scripts/release/version.ts",
        "bun install --lockfile-only --ignore-scripts",
        "vp run refresh:schemas",
        checkPins,
      ],
      check: [
        "blood check --all-errors",
        "blood lint src",
        "vp run site:check",
        "vp check",
        checkPins,
        "bun test/schemas.ts",
        "vp run semguard",
        "vp run fallow",
      ],
      semguard: "semguard check --no-server",
      fallow: "fallow dead-code --no-cache",
      deps: "taze",
      setup: {
        command: "blood run -- doctor --json",
        dependsOn: ["setup:build"],
      },
      "setup:build": {
        command: checkPins,
        dependsOn: ["setup:packages", "setup:tls"],
      },
      "setup:packages": "blood pkg fetch",
      "setup:tls": "node scripts/openssl.ts",
      test: [
        "vp run test:vm",
        "vp run test:native",
        testTls,
        "vp run test:spec",
        "vp run test:cli",
      ],
      "test:vm":
        "BLOOD_TEST_TIMEOUT_MS=240000 blood test --engine vm --tag property",
      "test:native": "BLOOD_TEST_TIMEOUT_MS=240000 blood test --engine native",
      "test:cli": "vp test run",
      "refresh:schemas": [
        "bun test/schemas.ts --write",
        "vp fmt packages/afterborn/schemas/v1.json",
      ],
      "refresh:providers": [
        "bun scripts/refresh-providers.ts",
        "vp fmt test/providers/contracts.json",
      ],
      "test:spec": [
        "spock fmt --check spec",
        "spock lint --max-distinct 4096 spec",
        "spock check --no-config --exact --no-cache spec",
      ],
    },
  },
  test: {
    globalSetup: "./test/support/build-afterborn.ts",
    include: ["test/**/*.test.ts"],
    maxWorkers:
      process.platform === "darwin"
        ? Math.min(3, availableParallelism())
        : undefined,
    testTimeout: 90_000,
    hookTimeout: 120_000,
  },
});
