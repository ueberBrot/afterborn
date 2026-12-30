import {
  existsSync,
  readFileSync,
  renameSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";

import { expect } from "vite-plus/test";

import { AFTERBORN } from "../support/build-afterborn.ts";
import { parseReply } from "../support/protocol.ts";
import { checkTrace } from "../support/trace.ts";
import type { World } from "../support/world.ts";
import { test } from "../support/world.ts";
import { setup, text } from "./project.ts";

const report = (world: World, dir: string, ...args: string[]) => {
  const raw = world.cli(dir, "propose", ...args, "--agent");
  const reply = parseReply(raw.stdout, raw.status, "propose");

  if (reply.command !== "propose" || reply.status === "error") {
    throw new Error(raw.stdout);
  }

  return reply.result;
};

test("a different valid plan at the reviewed path cannot authorize an update or a proposal", ({
  world,
}) => {
  const { saved, checkout, upstream, project } = setup(world);
  const original = checkout();
  const other = path.join(world.root, "new review.json");

  const preview = (file: string) =>
    report(world, project, "--dry-run", "--save", file);

  upstream("starter", 2);
  const first = preview(saved);
  upstream("starter", 3);
  const second = preview(other);

  expect(first.plan.planId).not.toBe(second.plan.planId);

  renameSync(other, saved);

  for (const action of ["update", "propose"]) {
    const failed = world.cli(
      project,
      action,
      "--plan",
      saved,
      "--review",
      first.plan.planId,
      "--yes",
      "--agent"
    );

    expect(parseReply(failed.stdout, failed.status, action)).toMatchObject({
      status: "error",
      exitCode: 5,
      diagnostics: [{ code: "STALE_PLAN", projectState: "unchanged" }],
    });
    expect(checkout()).toStrictEqual(original);
  }

  const reviewed = ["--plan", saved, "--review", second.plan.planId];

  expect(report(world, project, ...reviewed)).toStrictEqual(second);
  expect(checkout()).toStrictEqual(original);
  expect(report(world, project, ...reviewed, "--yes")).toMatchObject({
    outcome: "created",
    commit: second.commit,
  });
  expect(world.git(project, "rev-parse", "HEAD")).toBe(original.head);
});

const observer = (
  world: World,
  p: ReturnType<typeof setup>,
  candidate: ReturnType<typeof report>
) => {
  const history: string[] = [];
  let staleWrite = false;
  let lastTip = "";

  const record = (action: string, edit = "") => {
    const ref = world.git(
      p.project,
      "for-each-ref",
      "--format=%(objectname)",
      `refs/heads/${candidate.branch}`
    );

    const tip = new Map([
      ["", 0],
      [candidate.commit, 1],
    ]);

    if (edit) {
      tip.set(edit, 2);
    }

    if (!tip.has(ref)) {
      throw new Error("Observed an unrecognized proposal commit.");
    }

    const stale = world.git(p.project, "rev-parse", "HEAD") !== p.before;
    staleWrite ||= stale && ref === candidate.commit && lastTip !== ref;
    lastTip = ref;
    history.push(
      JSON.stringify({
        action: `Proposal::${action}`,
        state: {
          stale,
          reviewed: existsSync(p.saved),
          stale_write: staleWrite,
          tip: tip.get(ref),
          edited:
            edit !== "" &&
            world.run(p.project, "git", ["cat-file", "-e", edit]).status === 0,
        },
      })
    );
  };

  record("init");

  return {
    record,
    check: (actions: string) => {
      checkTrace(world, history, "proposal", actions);
    },
  };
};

test.for(["sha1", "sha256"])(
  "one reviewed %s branch leaves HEAD, index, working files and other refs alone",
  (format, { world }) => {
    const p = setup(world, format);
    const { git, cli, root } = world;
    const propose = (...args: string[]) => report(world, p.project, ...args);
    const remote = path.join(root, "mirror.git");
    git(root, "clone", "--bare", p.project, remote);
    git(p.project, "remote", "add", "origin", remote);
    const upstreamRefs = git(remote, "show-ref");
    const state = p.checkout();
    const metadata = path.join(p.project, ".git", "FETCH_HEAD");
    writeFileSync(metadata, "preserve this\n");

    expect(propose()).toMatchObject({
      outcome: "unchanged",
      branch: "",
      commit: "",
      diff: "",
    });

    const second = p.upstream("starter", 2);
    const trace = observer(world, p, propose("--dry-run"));
    const review = propose("--dry-run", "--save", p.saved);
    trace.record("review");

    expect(review.outcome).toBe("preview");

    const envelope = parseReply(
      cli(p.project, "propose", "--agent").stdout,
      0,
      "propose"
    );

    for (const invalid of [
      { ...review, outcome: "preparation", branch: "", commit: "" },
      {
        ...review,
        outcome: "created",
        plan: {
          ...review.plan,
          decisions: [{ path: "service", choice: "local" }],
        },
      },
    ]) {
      expect(() =>
        parseReply(
          JSON.stringify({ ...envelope, result: invalid }),
          0,
          "propose"
        )
      ).toThrow("invalid response");
    }

    expect(review.body).toContain(second);
    expect(review.title).toContain("Afterborn");
    expect(review.body).not.toContain(p.src);
    expect(review.body).not.toContain("name = orders");
    expect(review.owners).toMatchObject([
      { paths: 1, merged: 1, preserved: 0, conflicts: 0 },
    ]);
    expect(review.diff).toContain("+version = 2");
    expect(cli(p.project, "diff", "--plan", p.saved).stdout.trimEnd()).toBe(
      review.diff.trimEnd()
    );
    expect(p.checkout()).toStrictEqual(state);

    const other = path.join(root, "other");
    git(root, "clone", remote, other);
    const there = report(world, other);

    expect(there.plan.planId).not.toBe(review.plan.planId);
    expect(there.commit).toBe(review.commit);
    expect(there.branch).toBe(review.branch);
    expect(
      cli(other, "propose", "--plan", p.saved, "--yes", "--agent").stdout
    ).toContain("STALE_PLAN");

    p.upstream("starter", 3);
    const write = () => propose("--plan", p.saved, "--yes");
    const created = write();
    trace.record("create");

    expect(created).toStrictEqual({ ...review, outcome: "created" });

    const { branch, commit, plan } = created;
    const local = (...args: string[]) => git(p.project, ...args);

    expect(local("rev-parse", branch)).toBe(commit);
    expect(local("rev-parse", `${branch}^`)).toBe(p.before);
    expect(local("rev-parse", `${branch}^{tree}`)).toBe(plan.expectedTree);
    expect(local("show", "-s", "--format=%ct", branch)).toBe(
      local("show", "-s", "--format=%ct", p.before)
    );
    expect(local("show", "-s", "--format=%ae", branch)).toBe(
      "afterborn@example.invalid"
    );
    expect(local("show", `${branch}:service`)).toBe(
      text("orders", 2).trimEnd()
    );
    expect(local("show", `${branch}:afterborn.lock`)).toContain(second);
    expect(local("diff", "--no-ext-diff", p.before, branch)).toBe(
      created.diff.trimEnd()
    );
    expect(write()).toStrictEqual({ ...review, outcome: "reused" });

    trace.record("reuse");

    const observed = p.checkout();

    const refs = observed.refs
      .split("\n")
      .filter((line) => line !== `${commit} refs/heads/${branch}`)
      .join("\n");

    expect({ ...observed, refs }).toStrictEqual(state);
    expect(readFileSync(metadata, "utf-8")).toBe("preserve this\n");
    expect(git(remote, "show-ref")).toBe(upstreamRefs);

    const verify = path.join(root, "verify");
    local("worktree", "add", "--detach", verify, commit);

    expect(cli(verify, "check", "--frozen", "--agent").status).toBe(0);

    git(verify, "commit", "--allow-empty", "-m", "human follow-up");
    const followup = git(verify, "rev-parse", "HEAD");
    local("update-ref", `refs/heads/${branch}`, followup, commit);
    trace.record("edit", followup);

    expect(
      cli(p.project, "propose", "--plan", p.saved, "--yes", "--agent").stdout
    ).toContain("PROPOSAL_CHANGED");
    expect(local("rev-parse", branch)).toBe(followup);

    trace.record("refuse", followup);
    trace.check("review,create,reuse,edit,refuse");
  }
);

test("a predicted conflict is actionable and creates no branch even with an approved file", ({
  world,
}) => {
  const p = setup(world);
  p.upstream("incompatible", 2);
  const state = p.checkout();
  const output = report(world, p.project, "--save", p.saved);

  expect(output).toMatchObject({
    outcome: "conflict",
    branch: "",
    commit: "",
    owners: [{ conflicts: 1 }],
    plan: { conflicts: ["service"] },
  });

  const blocked = world.cli(
    p.project,
    "propose",
    "--plan",
    p.saved,
    "--yes",
    "--json"
  );

  expect(blocked.status).toBe(4);
  expect(blocked.stdout).toContain("would_conflict");
  expect(p.checkout()).toStrictEqual(state);
  expect(
    existsSync(path.join(p.project, ".git", "afterborn.pending.json"))
  ).toBeFalsy();
});

test("branch creation requires the original reviewed base and explicit intent", ({
  world,
}) => {
  const p = setup(world);

  const propose = (...args: string[]) =>
    world.cli(p.project, "propose", ...args, "--agent");

  p.upstream("starter", 2);
  const trace = observer(world, p, report(world, p.project));
  const shown = report(world, p.project, "--save", p.saved);
  trace.record("review");

  expect(propose("--yes").status).toBe(2);
  expect(propose("--source", "app", "--source", "app").status).toBe(2);
  expect(propose("--dry-run", "--plan", p.saved, "--yes").status).toBe(2);
  expect(propose("--plan", p.saved, "--source", "other", "--yes").status).toBe(
    2
  );

  const file = path.join(p.project, "notes");
  writeFileSync(file, "human change\n");

  expect(propose("--plan", p.saved, "--yes").stdout).toContain("DIRTY");

  world.git(p.project, "commit", "-am", "new base");
  trace.record("advance");

  expect(propose("--plan", p.saved, "--yes").stdout).toContain("STALE_PLAN");
  expect(p.checkout().refs).not.toContain(shown.branch);

  trace.record("refuse");
  trace.check("review,advance,refuse");
});

test("a retag requires an explicit decision outside the CI proposal flow", ({
  world,
}) => {
  const { cli, git, root } = world;
  const p = setup(world);
  git(p.src, "tag", "v1");
  const pinned = path.join(root, "pinned");

  expect(cli(root, "init", p.src, pinned, "--ref", "v1", "--yes").status).toBe(
    0
  );

  const refs = git(pinned, "show-ref");
  p.upstream("starter", 2);
  git(p.src, "tag", "-f", "v1");
  const blocked = report(world, pinned, "--save", p.saved);

  expect(blocked).toMatchObject({
    outcome: "review",
    branch: "",
    commit: "",
    plan: { revisions: [{ review: true }] },
  });
  expect(
    cli(pinned, "propose", "--plan", p.saved, "--yes", "--agent").stdout
  ).toContain("PROPOSAL_REVIEW");
  expect(git(pinned, "show-ref")).toBe(refs);
});

test.for(["shallow", "signed"])(
  "proposal commits use the %s base date without walking its parents or displaying signatures",
  (kind, { world }) => {
    const { root, home, git, run, env } = world;
    const p = setup(world);
    const dir = kind === "shallow" ? path.join(root, "shallow") : p.project;

    if (kind === "shallow") {
      git(root, "clone", "--no-local", "--depth=1", p.project, dir);
    } else {
      const key = path.join(home, "signing");

      const generated = run(home, "ssh-keygen", [
        "-q",
        "-t",
        "ed25519",
        "-N",
        "",
        "-f",
        key,
      ]);

      if (generated.status !== 0) {
        throw new Error(generated.stderr);
      }

      git(
        dir,
        "-c",
        "gpg.format=ssh",
        "-c",
        `user.signingKey=${key}`,
        "commit",
        "--allow-empty",
        "-S",
        "-m",
        "Signed base"
      );
      env.GIT_CONFIG_GLOBAL = path.join(home, "config");
      git(home, "config", "--global", "log.showSignature", "true");
    }

    p.upstream("starter", 2);
    const base = git(dir, "rev-parse", "HEAD");
    const date = git(dir, "log", "-1", "--no-show-signature", "--format=%cI");
    const preview = report(world, dir, "--save", p.saved);
    const applied = report(world, dir, "--plan", p.saved, "--yes");

    expect(applied).toMatchObject({
      outcome: "created",
      commit: preview.commit,
    });
    expect(git(dir, "rev-parse", `${applied.commit}^`)).toBe(base);
    expect(
      git(
        dir,
        "log",
        "-1",
        "--no-show-signature",
        "--format=%aI %cI",
        applied.commit
      )
    ).toBe(`${date} ${date}`);
  }
);

const scheduled = (world: World, p: ReturnType<typeof setup>) => {
  const { root, git, env, run } = world;
  const mirror = path.join(root, "origin.git");
  git(root, "clone", "--bare", p.project, mirror);
  git(p.project, "remote", "add", "origin", mirror);
  symlinkSync(path.resolve(AFTERBORN), path.join(world.home, "afterborn"));
  env.PATH = `${world.home}${path.delimiter}${env.PATH}`;

  const script = path.resolve(
    import.meta.dirname,
    "../../examples/ci/propose.sh"
  );

  const execute = (...ids: string[]) =>
    run(p.project, "bash", [script, ...ids]);

  return {
    mirror,
    execute,
    remote: (...args: string[]) => git(mirror, ...args),
  };
};

test("scheduled previews reproduce the report, leave no extra worktree and preserve existing remote work", ({
  world,
}) => {
  const p = setup(world);
  const { execute, remote } = scheduled(world, p);
  const before = remote("show-ref");

  const worktrees = () =>
    world.git(p.project, "worktree", "list", "--porcelain");

  const previous = worktrees();

  expect(execute().stdout).toContain("current");

  p.upstream("starter", 2);
  const proposal = report(world, p.project);
  const first = execute();

  expect(first).toMatchObject({ status: 0, stderr: "" });
  expect(first.stdout).toContain(proposal.commit);
  expect(first.stdout).toContain(proposal.body);
  expect(first.stdout).not.toContain(p.src);
  expect(execute()).toStrictEqual(first);
  expect(worktrees()).toBe(previous);
  expect(remote("show-ref")).toBe(before);

  const ref = `refs/heads/${proposal.branch}`;

  expect(world.git(p.project, "rev-parse", ref)).toBe(proposal.commit);

  const human = remote(
    "commit-tree",
    "HEAD^{tree}",
    "-p",
    "HEAD",
    "-m",
    "human"
  );

  remote("update-ref", ref, human);
  const blocked = execute();

  expect(blocked.status).toBe(5);
  expect(blocked.stderr).toContain("other commits");
  expect(remote("rev-parse", ref)).toBe(human);
  expect(worktrees()).toBe(previous);

  remote("update-ref", "HEAD", human);

  expect(execute().stderr).toContain("target branch changed");
});

test("scheduled proposals fail and clean up the worktree when frozen verification fails", ({
  world,
}) => {
  const p = setup(world);
  const { execute, remote } = scheduled(world, p);
  const before = remote("show-ref");

  const worktrees = () =>
    world.git(p.project, "worktree", "list", "--porcelain");

  const original = worktrees();
  p.upstream("starter", 2);
  const launcher = path.join(world.home, "afterborn");
  renameSync(launcher, path.join(world.home, "real-afterborn"));
  writeFileSync(
    launcher,
    `#!/bin/sh
if test "$1" = check && test "$2" = --frozen; then
  test -f .git || exit 23
  exit 47
fi
exec "$HOME/real-afterborn" "$@"
`,
    { mode: 0o700 }
  );

  expect(execute().status).toBe(47);
  expect(worktrees()).toBe(original);
  expect(remote("show-ref")).toBe(before);
});

test("scheduled conflict reports leave both sets of refs unchanged and disclose no private diff", ({
  world,
}) => {
  const p = setup(world);
  const { execute, remote } = scheduled(world, p);
  const refs = remote("show-ref");
  const state = p.checkout();
  p.upstream("private-value", 2);
  const output = execute();

  expect(output.status).toBe(4);
  expect(output.stderr).toContain("Resolve conflicts");
  expect(JSON.stringify(output)).not.toContain("private-value");
  expect(remote("show-ref")).toBe(refs);
  expect(p.checkout()).toStrictEqual(state);
});

test("a linked worktree reserves an unborn branch during the object transfer", ({
  world,
}) => {
  const p = setup(world);
  const { git, root } = world;
  const linked = path.join(root, "competing");
  git(p.project, "worktree", "add", "--detach", linked, p.before);
  p.upstream("starter", 2);
  const preview = report(world, p.project, "--save", p.saved);

  const restoreGit = world.interceptGit(`case " $* " in
 *" --no-write-fetch-head "*" refs/heads/${preview.branch} "*)
    git "$@" || exit $?
    exec git -C "$HOME/../competing" switch --orphan "${preview.branch}"
    ;;
esac`);

  const issue = world.cli(
    p.project,
    "propose",
    "--plan",
    p.saved,
    "--yes",
    "--agent"
  );

  restoreGit();

  expect(git(linked, "symbolic-ref", "--short", "HEAD")).toBe(preview.branch);
  expect(issue.stdout).toContain("PROPOSAL_CHANGED");
  expect(p.checkout().refs).not.toContain(preview.branch);
});

test("after a lost publication response the project needs inspection and a retry can reuse the commit", ({
  world,
}) => {
  const p = setup(world);
  p.upstream("starter", 2);
  const trace = observer(world, p, report(world, p.project));
  const preview = report(world, p.project, "--save", p.saved);
  trace.record("review");
  const { git, cli } = world;

  const restoreGit = world.interceptGit(`case " $* " in
 *" update-ref --stdin "*)
    git "$@" || exit $?
    exit 27
    ;;
esac`);

  const issue = cli(
    p.project,
    "propose",
    "--plan",
    p.saved,
    "--yes",
    "--agent"
  );

  restoreGit();

  expect(issue.status).toBe(7);
  expect(JSON.parse(issue.stdout)).toMatchObject({
    diagnostics: [{ code: "PROPOSAL_UNCERTAIN", projectState: "inspect" }],
  });
  expect(git(p.project, "rev-parse", preview.branch)).toBe(preview.commit);

  trace.record("create");

  expect(report(world, p.project, "--plan", p.saved, "--yes").outcome).toBe(
    "reused"
  );

  trace.record("reuse");
  git(p.project, "commit", "--allow-empty", "-m", "advance");
  trace.record("advance");

  expect(
    cli(p.project, "propose", "--plan", p.saved, "--yes", "--agent").stdout
  ).toContain("STALE_PLAN");

  trace.record("refuse");
  trace.check("review,create,reuse,advance,refuse");
});

test("an advanced remote base blocks a scheduled no-change report", ({
  world,
}) => {
  const p = setup(world);
  const { execute, remote } = scheduled(world, p);

  const next = remote(
    "commit-tree",
    "HEAD^{tree}",
    "-p",
    "HEAD",
    "-m",
    "advance"
  );

  remote("update-ref", "HEAD", next);
  const blocked = execute();

  expect(blocked.status).toBe(5);
  expect(blocked.stderr).toContain("target branch changed");
  expect(blocked.stdout).toBe("");
});
