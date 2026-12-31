import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

import { expect } from "vite-plus/test";

import { fixturePassword, httpsFixture } from "../support/git-https.ts";
import { sshFixture } from "../support/git-ssh.ts";
import { loopbackCli } from "../support/loopback.ts";
import { job, orderService, releaseSources } from "../support/releases.ts";
import { recipe, test } from "../support/world.ts";
import type { World } from "../support/world.ts";

const prepareReleases = async (world: World, scheme: string) => {
  const { app, first, ci, release, pipeline, bare } = releaseSources(
    world,
    scheme === "bare"
  );

  const fixture =
    scheme === "bare"
      ? { source: bare, forbidden: [], errors: [] }
      : await (scheme === "ssh" ? sshFixture : httpsFixture)(world, app);

  return { fixture, app, first, ci, release, pipeline };
};

test.for(["bare", "https", "ssh"])(
  "full four-release recipe, layers and conflict story through %s",
  async (scheme, { world }) => {
    const { root, git, env } = world;

    const { fixture, app, first, ci, release, pipeline } =
      await prepareReleases(world, scheme);

    const dst = path.join(root, "orders");
    const other = path.join(root, "fresh");
    const config = "service.conf";

    const read = (name: string) =>
      readFileSync(path.join(other, name), "utf-8");

    const write = (name: string, content: string) => {
      writeFileSync(path.join(other, name), content);
    };

    const invoke = async (cwd: string, expected: number, ...args: string[]) => {
      const answer = await loopbackCli(world, cwd, args);

      expect({
        status: answer.status,
        error:
          answer.response.status === `error` && answer.status !== expected
            ? answer.response.diagnostics
            : [],
      }).toStrictEqual({ status: expected, error: [] });
      expect(answer.stdout).not.toContain(fixturePassword);

      return answer;
    };

    const run = async (expected: number, ...args: string[]) =>
      await invoke(other, expected, ...args);

    const recipePath = path.join(root, "service.toml");
    writeFileSync(recipePath, recipe);

    const start = await invoke(
      root,
      0,
      "init",
      fixture.source,
      dst,
      "--subdir",
      "examples/service",
      "--recipe",
      recipePath,
      "--version-range",
      "^3.0.0",
      "--data",
      "service_name=orders",
      "--yes"
    );

    expect(start.stdout).toContain(first);

    await invoke(dst, 0, "add", ci, "--as", "ci", "--yes");
    const manifest = path.join(dst, "afterborn.toml");
    writeFileSync(
      manifest,
      `${readFileSync(manifest, "utf-8")}
[[owners]]
path = "README.md"
source = "app"
strategy = "create-only"

[[owners]]
path = ".gitlab-ci.yml"
source = "ci"
strategy = "three-way"

[[owners]]
path = "service.conf"
source = "app"
strategy = "three-way"
`
    );
    git(dst, "commit", "-am", "declare ownership");
    await invoke(dst, 0, "plan", "--save", "../owners");
    await invoke(dst, 0, "update", "--plan", "../owners");
    writeFileSync(path.join(dst, "README.md"), "custom README");
    git(dst, "commit", "-am", "write project documentation");
    git(root, "clone", "--no-local", dst, other);
    Object.assign(env, { AFTERBORN_GIT_CONTEXT: "cold-reader" });

    expect(read("src/orders/main.txt")).toBe("main");
    expect(read("metrics/status.txt")).toBe("ok");
    expect(existsSync(path.join(other, ".env"))).toBeFalsy();
    expect(read(config)).toBe(orderService("orders", 1));

    write(config, orderService("local-orders", 1));
    write("notes.txt", "local notes");
    world.commitAll(other, "local edits");

    const inspect = () => [
      git(other, "rev-parse", "HEAD"),
      git(other, "write-tree"),
      git(other, "show-ref"),
      read(config),
      read("afterborn.lock"),
    ];

    const original = inspect();
    const v31 = release("v3.1.0", "example-service", 2);
    pipeline(10);

    const preview = async () =>
      await run(0, "plan", "--source", "app", "--save", "../review");

    const plan = await preview();
    const repeated = await preview();

    expect(plan.response).toStrictEqual(repeated.response);
    expect(inspect()).toStrictEqual(original);

    await run(0, "diff", "--plan", "../review");
    await run(0, "update", "--plan", "../review");

    expect(git(other, "rev-parse", "HEAD^")).toBe(original[0]);
    expect(read(config)).toBe(orderService("local-orders", 2));
    expect(read("afterborn.lock")).toContain(v31);
    expect(read(".gitlab-ci.yml")).toBe(job(5));

    await run(0, "check", "--frozen");
    await run(5, "update", "--plan", "../review");
    const same = await run(0, "update", "--source", "app", "--yes");

    expect(same.response).toMatchObject({ result: { changed: false } });

    const beforeConflict = inspect();
    const v32 = release("v3.2.0", "example-service-api", 2);
    await run(4, "plan", "--source", "app", "--save", "../conflict");
    await run(4, "update", "--plan", "../conflict");

    expect(inspect()).toStrictEqual(beforeConflict);

    const startConflict = async () =>
      await run(4, "update", "--plan", "../conflict", "--allow-conflicts");

    const pending = await startConflict();

    expect(pending.response.status).toBe("pending_conflict");
    expect(git(other, "show", ":1:service.conf")).toContain("name=orders");
    expect(git(other, "show", ":2:service.conf")).toContain(
      "name=local-orders"
    );
    expect(git(other, "show", ":3:service.conf")).toContain("name=orders-api");

    await run(0, "update", "--abort");

    expect(inspect()).toStrictEqual(beforeConflict);

    await startConflict();
    write(config, orderService("custom-orders", 2));
    git(other, "add", "--", config);

    expect(git(other, "show", "HEAD:afterborn.lock")).toContain(v31);

    await run(0, "update", "--continue");

    expect(read("afterborn.lock")).toContain(v32);

    const v33 = release("v3.3.0", "example-service-api", 3);
    const breaking = release("v4.0.0", "changed", 4);
    await run(0, "update", "--source", "app", "--yes");

    expect(read(config)).toBe(orderService("custom-orders", 3));
    expect(read("afterborn.lock")).toContain(v33);
    expect(read("afterborn.lock")).not.toContain(breaking);
    expect(read(".gitlab-ci.yml")).toBe(job(5));

    await run(0, "update", "--source", "ci", "--yes");

    expect(read(".gitlab-ci.yml")).toBe(job(10));
    expect(
      git(other, "diff", "--name-only", "HEAD^", "HEAD").split("\n")
    ).toStrictEqual([".gitlab-ci.yml", "afterborn.lock"]);
    expect(read("README.md")).toBe("custom README");
    expect(read("notes.txt")).toBe("local notes");
    expect(git(app, "rev-parse", "HEAD")).toBe(breaking);
    expect(fixture.forbidden).toStrictEqual([]);
    expect(fixture.errors).toStrictEqual([]);
  }
);
