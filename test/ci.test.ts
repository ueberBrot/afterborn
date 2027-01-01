import {
  chmodSync,
  mkdirSync,
  readFileSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";

import { describe, expect } from "vite-plus/test";

import { AFTERBORN } from "./support/build-afterborn.ts";
import type { World } from "./support/world.ts";
import { test } from "./support/world.ts";
import { setup } from "./updates/project.ts";

const branch = "refs/heads/afterborn/update";
const script = path.resolve(import.meta.dirname, "../ci/update.sh");

const repository = (world: World) => {
  const { root, home, git, env, run } = world;
  const p = setup(world);
  const origin = path.join(root, "acme", "orders.git");
  git(root, "clone", "--bare", p.project, origin);
  symlinkSync(path.resolve(AFTERBORN), path.join(home, "afterborn"));
  env.PATH = `${home}${path.delimiter}${env.PATH}`;
  let count = 0;

  const execute = () => {
    count += 1;
    const checkout = path.join(root, `checkout ${count}`);
    git(root, "clone", "--quiet", "--depth=1", `file://${origin}`, checkout);

    return run(checkout, "bash", [script]);
  };

  const refs = () =>
    git(origin, "for-each-ref", "--format=%(refname) %(objectname)");

  const tip = () => git(origin, "rev-parse", branch);

  const commit = (parent: string, message: string) =>
    git(origin, "commit-tree", `${parent}^{tree}`, "-p", parent, "-m", message);

  return { ...p, origin, execute, refs, tip, commit };
};

const github = (world: World) => {
  const { root, home, env } = world;
  const repo = repository(world);
  const calls = path.join(root, "calls");
  const pulls = path.join(root, "pulls");
  const outputs = path.join(root, "outputs");
  writeFileSync(pulls, "");
  writeFileSync(calls, "");
  writeFileSync(
    path.join(home, "gh"),
    `#!/bin/sh
test "$GH_TOKEN" = "sample token" || exit 9
printf '%s\\n' "$*" >> '${calls}'
case " $* " in
*" -X GET "*) cat '${pulls}' ;;
*" -X PATCH "*) ;;
*) echo https://github.test/acme/orders/pull/1 ;;
esac
`,
    { mode: 0o700 }
  );
  Object.assign(env, {
    GITHUB_ACTIONS: "true",
    GITHUB_SERVER_URL: `file://${root}`,
    GITHUB_REPOSITORY: "acme/orders",
    GITHUB_REF: "refs/heads/main",
    GITHUB_REF_NAME: "main",
    GITHUB_OUTPUT: outputs,
    AFTERBORN_TOKEN: "sample token",
  });

  const execute = () => {
    writeFileSync(outputs, "");
    writeFileSync(calls, "");
    const result = repo.execute();

    return {
      ...result,
      outputs: readFileSync(outputs, "utf-8"),
      calls: readFileSync(calls, "utf-8"),
    };
  };

  return { ...repo, execute, pulls };
};

test("the action description fits GitHub Marketplace", () => {
  const action = readFileSync(
    path.join(import.meta.dirname, "../action.yml"),
    "utf-8"
  );

  const description = /^description: (?<text>.+)$/mu.exec(action)?.groups?.text;

  expect(description).toBeDefined();
  expect(description?.length).toBeLessThan(125);
  expect(action).toMatch(/^branding:\n {2}icon: .+\n {2}color: .+$/mu);
});

describe("GitHub Action", () => {
  test("opens one pull request, refreshes it and cleans up when the project is current", ({
    world,
  }) => {
    const { execute, refs, tip, pulls, upstream, origin } = github(world);
    const before = refs();

    expect(execute()).toMatchObject({
      status: 0,
      stderr: "",
      outputs: "outcome=current\n",
      calls: "",
    });
    expect(refs()).toBe(before);

    upstream("starter", 2);
    const opened = execute();

    expect(opened).toMatchObject({ status: 0, stderr: "" });
    expect(opened.outputs).toBe(
      "outcome=proposed\npull-request=https://github.test/acme/orders/pull/1\n"
    );
    expect(opened.calls).toContain("title=Update app with Afterborn");
    expect(world.git(origin, "show", `${branch}:service`)).toContain(
      "version = 2"
    );
    expect(world.git(origin, "show", `${branch}:service`)).toContain("orders");

    const first = tip();
    writeFileSync(pulls, `1 open ${first} https://github.test/pull/1\n`);
    const repeated = execute();

    expect(repeated.outputs).toContain("pull-request=https://github.test");
    expect(repeated.calls).toContain("PATCH");
    expect(tip()).toBe(first);

    upstream("starter", 3);

    expect(execute().outputs).toContain("outcome=proposed");
    expect(tip()).not.toBe(first);
    expect(world.git(origin, "rev-parse", `${branch}^`)).toBe(
      world.git(origin, "rev-parse", "main")
    );

    world.git(origin, "update-ref", "refs/heads/main", tip());

    expect(execute().outputs).toBe("outcome=current\n");
    expect(refs()).not.toContain(branch);
  });

  test("leaves a closed pull request and commits of other people alone", ({
    world,
  }) => {
    const { execute, tip, pulls, upstream, origin, commit } = github(world);
    upstream("starter", 2);
    execute();
    writeFileSync(pulls, `1 closed ${tip()} https://github.test/pull/1\n`);
    const closed = execute();

    expect(closed.outputs).toBe("outcome=closed\n");
    expect(closed.calls).not.toContain("title=");

    const edit = commit(tip(), "human");
    world.git(origin, "update-ref", branch, edit);
    upstream("starter", 3);

    expect(execute()).toMatchObject({
      status: 0,
      outputs: "outcome=edited\n",
      calls: "",
    });
    expect(tip()).toBe(edit);
  });

  test("reports a conflict by file name and changes nothing", ({ world }) => {
    const { execute, refs, upstream } = github(world);
    const before = refs();
    upstream("private-value", 2);
    const result = execute();

    expect(result).toMatchObject({ status: 4, outputs: "outcome=conflict\n" });
    expect(result.stderr).toContain("\nservice");
    expect(JSON.stringify(result)).not.toContain("private-value");
    expect(refs()).toBe(before);
  });

  test.for([
    [
      "refusing to allow a GitHub App to create or update workflow `.github/workflows/ci.yml` without `workflows` permission",
      'permission "workflows"',
    ],
    ["Permission to acme/orders.git denied to bot.", "contents: write"],
  ] as const)("explains a refused push: %s", ([message, hint], { world }) => {
    const { execute, upstream, origin } = github(world);
    writeFileSync(
      path.join(origin, "hooks", "pre-receive"),
      `#!/bin/sh\necho '${message}' >&2\nexit 1\n`,
      { mode: 0o700 }
    );
    upstream("starter", 2);
    const result = execute();

    expect(result).toMatchObject({
      status: 1,
      calls: "",
      outputs: "outcome=failed\n",
    });
    expect(result.stderr).toContain(hint);
  });
});

test("the GitLab job opens a merge request with push options", ({ world }) => {
  const { root, env, git } = world;
  const { origin, execute, tip, upstream } = repository(world);
  const options = path.join(root, "options");
  git(origin, "config", "receive.advertisePushOptions", "true");
  mkdirSync(path.join(origin, "hooks"), { recursive: true });
  const hook = path.join(origin, "hooks", "post-receive");
  writeFileSync(hook, `#!/bin/sh\nenv | grep PUSH_OPTION > '${options}'\n`);
  chmodSync(hook, 0o700);
  Object.assign(env, {
    GITLAB_CI: "true",
    CI_SERVER_URL: `file://${root}`,
    CI_PROJECT_URL: `file://${root}/acme/orders`,
    CI_COMMIT_BRANCH: "main",
  });

  const missing = execute();

  expect(missing.status).toBe(1);
  expect(missing.stderr).toContain("AFTERBORN_TOKEN");

  Object.assign(env, { AFTERBORN_TOKEN: "sample token" });
  upstream("starter", 2);

  expect(execute()).toMatchObject({ status: 0, stderr: "" });

  const sent = readFileSync(options, "utf-8");

  expect(sent).toContain("merge_request.create");
  expect(sent).toContain("merge_request.target=main");
  expect(sent).toContain("merge_request.title=Update app with Afterborn");
  expect(sent).toContain(
    String.raw`merge_request.description=New template version:\n\n- `
  );
  expect(sent).not.toContain("Afterborn-Proposal");

  const first = tip();

  expect(execute().stdout).toContain("already has this update");
  expect(tip()).toBe(first);
});
