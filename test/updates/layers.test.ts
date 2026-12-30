import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";

import { expect } from "vite-plus/test";

import { test } from "../support/world.ts";
import type { World } from "../support/world.ts";

const setup = (world: World) => {
  const { root, cli, git } = world;
  const dst = path.join(root, "orders");
  const run = (...args: string[]) => cli(dst, ...args, "--agent");
  const read = (file: string) => readFileSync(path.join(dst, file), "utf-8");

  const write = (dir: string, file: string, contents: string) => {
    const target = path.join(root, dir, file);
    mkdirSync(path.dirname(target), { recursive: true });
    writeFileSync(target, contents);
  };

  const commit = (dir: string) => {
    const base = path.join(root, dir);

    return world.commitAll(base, "release");
  };

  for (const name of ["app", "ci"]) {
    git(root, "init", "-b", "main", name);
  }

  const create = (...args: string[]) =>
    cli(root, "init", "app", dst, "--agent", "--yes", ...args);

  const add = (...args: string[]) => run("add", "../ci", "--as", "ci", ...args);

  return { write, read, commit, run, create, add, dst };
};

test.for([false, true])(
  "independent sources, scoped updates and detach with prune=%s",
  (prune, { world }) => {
    const { write, read, commit, run, create, add, dst } = setup(world);
    const { git } = world;
    write("app", "service", "v1");
    write("ci", ".gitlab-ci.yml", "ci1");
    write("ci", "guide.md", "read me");
    const v1 = commit("app");
    const ci1 = commit("ci");

    expect(create()).toMatchObject({ status: 0 });

    const before = git(dst, "rev-parse", "HEAD");
    const preview = add("--dry-run");

    expect(preview).toMatchObject({ status: 0 });
    expect(preview.stdout).toContain(ci1);
    expect(add("--dry-run", "--review", before).stdout).toContain("STALE_PLAN");
    expect(git(dst, "rev-parse", "HEAD")).toBe(before);
    expect(existsSync(path.join(dst, ".gitlab-ci.yml"))).toBeFalsy();
    expect(add("--yes")).toMatchObject({ status: 0 });
    expect(add("--yes").stdout).toContain("DUPLICATE_SOURCE");
    expect(read(".gitlab-ci.yml")).toBe("ci1");

    write("app", "service", "v2");
    write("ci", ".gitlab-ci.yml", "ci2");
    const v2 = commit("app");
    const ci2 = commit("ci");

    expect(run("update", "--source", "ci", "--yes")).toMatchObject({
      status: 0,
    });
    expect(read("afterborn.lock")).toContain(v1);
    expect(read("afterborn.lock")).toContain(ci2);
    expect(read("afterborn.lock")).not.toContain(v2);
    expect(git(dst, "diff", "--name-only", "HEAD^", "HEAD")).toBe(
      ".gitlab-ci.yml\nafterborn.lock"
    );
    expect(run("explain", ".gitlab-ci.yml").stdout).toContain('"owner":"ci"');
    expect(run("update", "--source", "app", "--yes")).toMatchObject({
      status: 0,
    });
    expect(read("service")).toBe("v2");
    expect(read(".gitlab-ci.yml")).toBe("ci2");

    write("orders", "guide.md", "our notes\n");
    commit("orders");
    const args = prune ? ["--prune"] : [];
    const removal = run("remove", "ci", "--dry-run", ...args);

    expect(removal).toMatchObject({ status: 0 });
    expect(removal.stdout).toContain('"path":"guide.md","local":"edited"');
    expect(run("remove", "ci", "--yes", ...args)).toMatchObject({ status: 0 });
    expect(read("guide.md")).toBe("our notes\n");
    expect(existsSync(path.join(dst, ".gitlab-ci.yml"))).toBe(!prune);
    expect(read("afterborn.lock")).not.toContain(ci2);
    expect(run("explain", "guide.md").stdout).toContain("unmanaged");
    expect(run("check", "--frozen").status).toBe(0);
  }
);

test("dependencies re-render at their old commit when a named answer changes", ({
  world,
}) => {
  const { write, read, commit, run, create, add } = setup(world);
  write("app", "afterborn.template.toml", "format=1\n[questions.name]\n");
  write("app", "readme.ab", "title={{ name }}");
  write(
    "ci",
    "afterborn.template.toml",
    "format=1\n[questions.app_name]\n[questions.colour]\ndefault='blue'\n"
  );
  write("ci", "build.ab", "{{ app_name }} {{ colour }} 1");
  commit("app");
  const ci1 = commit("ci");

  expect(create("--data", "name=orders")).toMatchObject({ status: 0 });
  expect(add("--bind", "app_name=app.name", "--yes").stdout).toContain(
    "INVALID_BINDING"
  );
  expect(
    add("--depends-on", "app", "--bind", "app_name=app.name", "--yes")
  ).toMatchObject({ status: 0 });
  expect(read("build")).toBe("orders blue 1");

  write("ci", "build.ab", "{{ app_name }} {{ colour }} 2");
  const latest = commit("ci");

  expect(run("plan", "--data", "name=shop").stdout).toContain("INVALID_ANSWER");
  expect(run("plan", "--data", "ci.app_name=change").stdout).toContain(
    "BOUND_ANSWER"
  );

  const preview = run(
    "plan",
    "--source",
    "app",
    "--data",
    "name=shop",
    "--save",
    "../scope.json"
  );

  expect(preview).toMatchObject({ status: 0 });
  expect(preview.stdout).toContain('"kind":"rebind"');
  expect(preview.stdout).toContain(ci1);
  expect(preview.stdout).not.toContain(latest);
  expect(run("update", "--plan", "../scope.json")).toMatchObject({ status: 0 });
  expect(read("readme")).toBe("title=shop");
  expect(read("build")).toBe("shop blue 1");
  expect(
    run("update", "--source", "ci", "--yes", "--data", "colour=red")
  ).toMatchObject({ status: 0 });
  expect(read("build")).toBe("shop red 2");
  expect(run("remove", "app", "--yes").stdout).toContain("UNKNOWN_DEPENDENCY");
  expect(run("check", "--frozen").status).toBe(0);
});

test("duplicate owners name both sources and an existing local path requires explicit adoption", ({
  world,
}) => {
  const { write, read, commit, create, add, run, dst } = setup(world);
  write("app", "app", "hello");
  write("ci", "app", "hi");
  commit("app");
  commit("ci");

  expect(create().status).toBe(0);

  const rejected = add("--yes");

  expect(rejected.status).toBe(5);
  expect(rejected.stdout).toContain("app and ci");

  write("orders", "folder/app", "mine");
  commit("orders");
  const args = ["--dest", "folder", "--yes"];

  expect(add(...args).stdout).toContain("PROJECT_OWNED");
  expect(add(...args, "--adopt-existing", "app").status).toBe(5);
  expect(add(...args, "--adopt-existing", "folder/app")).toMatchObject({
    status: 0,
  });
  expect(read("folder/app")).toBe("mine");
  expect(run("explain", "folder/app").stdout).toContain('"local":"edited"');
  expect(world.git(dst, "status", "--porcelain")).toBe("");
});

test("the final source can be detached and a different source added later", ({
  world,
}) => {
  const { write, read, commit, create, add, run } = setup(world);
  write("app", "app", "hello");
  write("ci", "ci", "hi");
  commit("app");
  commit("ci");

  expect(create().status).toBe(0);
  expect(run("remove", "app", "--yes")).toMatchObject({ status: 0 });
  expect(run("list").stdout).toContain('"sources":[]');
  expect(run("check", "--frozen").status).toBe(0);
  expect(add("--yes")).toMatchObject({ status: 0 });
  expect(read("app")).toBe("hello");
  expect(read("ci")).toBe("hi");
});

test("a chain of identical files cannot carry edits through a different template's name", ({
  world,
}) => {
  const { write, read, commit, create, run } = setup(world);
  write(
    "app",
    "afterborn.template.toml",
    'format=1\n[questions.first]\ndefault="x"\n[questions.second]\ndefault="y"\n'
  );
  write("app", "{{ first }}.ab", "identical\n");
  write("app", "{{ second }}.ab", "identical\n");
  commit("app");

  expect(create().status).toBe(0);

  write("orders", "x", "local\n");
  commit("orders");

  expect(
    run("update", "--data", "first=y", "--data", "second=z", "--yes").stdout
  ).toContain("AMBIGUOUS_MOVE");
  expect(read("x")).toBe("local\n");
});

test("an identical change of owners requires an explicit transfer", ({
  world,
}) => {
  const { write, read, commit, create, run, add } = setup(world);
  write("app", "seed", "identical");
  write("app", "app", "other");
  write("ci", "ci", "pipeline");
  commit("app");
  commit("ci");

  expect(create().status).toBe(0);
  expect(add("--yes").status).toBe(0);

  write("ci", "seed", "identical");
  unlinkSync(path.join(world.root, "app/seed"));
  commit("ci");
  commit("app");

  expect(run("update", "--yes").stdout).toContain("OWNER_TRANSFER");
  expect(read("seed")).toBe("identical");
});

test("prune keeps an executable bit ignored by the Git index", ({ world }) => {
  const { write, read, commit, create, run, dst } = setup(world);
  write("app", "entry", "local permissions");
  commit("app");

  expect(create().status).toBe(0);

  world.git(dst, "config", "core.filemode", "false");
  chmodSync(path.join(dst, "entry"), 0o755);

  expect(run("remove", "app", "--prune", "--yes")).toMatchObject({ status: 0 });
  expect(read("entry")).toBe("local permissions");
  expect(statSync(path.join(dst, "entry")).mode % 0o1000).toBe(0o755);
});

test("cold clone recovery does not replay a changed, unrelated directory layer", ({
  world,
}) => {
  const { write, commit, create, run, dst } = setup(world);
  const { root, cli, git, env } = world;
  write("app", "app", "starter\n\ncontext\n\nv1");
  commit("app");

  expect(create().status).toBe(0);

  write("snapshot", "ci", "original");

  expect(run("add", "../snapshot", "--as", "ci", "--yes").status).toBe(0);

  write("orders", "app", "local\n\ncontext\n\nv1");
  commit("orders");
  write("app", "app", "starter\n\ncontext\n\nv2");
  commit("app");

  expect(run("update", "--source", "app", "--yes")).toMatchObject({
    status: 0,
  });

  write("snapshot", "ci", "changed");
  const other = path.join(root, "cold");
  git(root, "clone", "--no-local", dst, other);
  env.HOME = path.join(root, "other-home");
  mkdirSync(env.HOME);

  expect(cli(other, "check", "--frozen", "--agent")).toMatchObject({
    status: 0,
  });
});

test("a grouped proposal and a single source use different reviewed trees on the same base", ({
  world,
}) => {
  const { write, commit, run, create, add, dst } = setup(world);
  write("app", "service", "v1");
  write("ci", "pipeline", "ci1");
  commit("app");
  commit("ci");

  expect(create()).toMatchObject({ status: 0 });
  expect(add("--yes")).toMatchObject({ status: 0 });

  write("app", "service", "v2");
  write("ci", "pipeline", "ci2");
  const app = commit("app");
  const ci = commit("ci");
  const head = world.git(dst, "rev-parse", "HEAD");

  const group = run(
    "propose",
    "--source",
    "ci",
    "--source",
    "app",
    "--save",
    "../group.json"
  );

  const single = run("propose", "--source", "ci", "--save", "../ci.json");

  expect(group.stdout).toContain(app);
  expect(group.stdout).toContain(ci);
  expect(single.stdout).not.toContain(app);
  expect(single.stdout).toContain(ci);
  expect(JSON.parse(group.stdout)).toMatchObject({
    result: {
      owners: [
        { source: "app", paths: 1 },
        { source: "ci", paths: 1 },
      ],
    },
  });
  expect(JSON.parse(single.stdout)).toMatchObject({
    result: { owners: [{ source: "ci", paths: 1 }] },
  });
  expect(run("propose", "--plan", "../group.json", "--yes").status).toBe(0);
  expect(run("propose", "--plan", "../ci.json", "--yes").status).toBe(0);

  const refs = world
    .git(dst, "for-each-ref", "--format=%(objectname)", "refs/heads/afterborn")
    .split("\n");

  expect(refs).toHaveLength(2);
  expect(
    refs.map((ref) => world.git(dst, "show", `${ref}:service`)).toSorted()
  ).toStrictEqual(["v1", "v2"]);
  expect(
    refs.map((ref) => world.git(dst, "show", `${ref}:pipeline`))
  ).toStrictEqual(["ci2", "ci2"]);
  expect(world.git(dst, "rev-parse", "HEAD")).toBe(head);
});
