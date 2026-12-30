import { spawn } from "node:child_process";
import { hash } from "node:crypto";
import { once } from "node:events";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { connect, createServer as tcpServer } from "node:net";
import path from "node:path";
import { text } from "node:stream/consumers";

import { Server, utils } from "ssh2";
import type { Session, ServerChannel } from "ssh2";
import { expect } from "vite-plus/test";

import {
  account,
  archive,
  fixturePassword,
  httpsFixture,
  remotePaths,
} from "../support/git-https.ts";
import {
  listen,
  loopback,
  supervise,
  loopbackCli,
} from "../support/loopback.ts";
import { job, orderService, releaseSources } from "../support/releases.ts";
import { recipe, test } from "../support/world.ts";
import type { World } from "../support/world.ts";

const allowedUploads = new Set(
  remotePaths.flatMap((name) => [
    `git-upload-pack '${name}'`,
    `git-upload-pack '/${name}'`,
  ])
);

const cli = async (world: World, cwd: string, ...args: string[]) =>
  await loopbackCli(world, cwd, args);

const sshFixture = async (world: World, src: string) => {
  const { home, env } = world;
  const host = utils.generateKeyPairSync("ed25519");
  const user = utils.generateKeyPairSync("ed25519");
  const parsed = utils.parseKey(user.public);

  if (parsed instanceof Error) {
    throw parsed;
  }

  const paths: string[] = [];
  const forbidden: string[] = [];
  const errors: Error[] = [];
  let authorized = true;

  const socketServer = tcpServer();

  return await listen(world, socketServer, (port, resources) => {
    const upload = (channel: ServerChannel) => {
      if (resources.disposed) {
        channel.end();

        return;
      }

      const git = spawn("git", ["upload-pack", src], { cwd: home, env });
      supervise(resources, git);
      git.on("error", (err) => {
        errors.push(err);
      });
      git.stdin.on("error", (err) => {
        if (!resources.disposed) {
          errors.push(err);
        }
      });
      channel.pipe(git.stdin);
      git.stdout.pipe(channel, { end: false });
      git.stderr.pipe(channel.stderr, { end: false });
      git.on("close", (code) => {
        if (resources.disposed || channel.destroyed) {
          return;
        }

        channel.exit(code ?? 1);
        channel.end();
      });
    };

    const serve = (session: Session) => {
      session.on("exec", (open, refuse, info) => {
        paths.push(info.command);

        if (!allowedUploads.has(info.command)) {
          forbidden.push(info.command);
          refuse();

          return;
        }

        upload(open());
      });
    };

    const acceptSession = (accept: () => Session) => {
      serve(accept());
    };

    const server = new Server({ hostKeys: [host.private] }, (client) => {
      client.on("error", (error: Error) => {
        errors.push(error);
      });
      client.on("authentication", (auth) => {
        if (
          !authorized ||
          auth.method !== "publickey" ||
          auth.username !== account
        ) {
          auth.reject(["publickey"]);

          return;
        }

        const valid =
          !auth.signature ||
          (auth.blob !== undefined &&
            parsed.verify(auth.blob, auth.signature, auth.hashAlgo));

        if (auth.key.data.equals(parsed.getPublicSSH()) && valid) {
          auth.accept();

          return;
        }

        auth.reject(["publickey"]);
      });
      client.on("ready", () => {
        client.on("session", acceptSession);
      });
    });

    socketServer.on("connection", (socket) => {
      server.injectSocket(socket);
    });
    writeFileSync(path.join(home, "user.key"), user.private, { mode: 0o600 });
    writeFileSync(
      path.join(home, "known"),
      `[${loopback}]:${port} ${host.public.trim()}\n`
    );
    writeFileSync(
      path.join(home, "ssh_config"),
      `Host afterborn-fixture
  HostName ${loopback}
  User ${account}
  Port ${port}
  IdentitiesOnly yes
  IdentityFile "${home}/user.key"
  UserKnownHostsFile "${home}/known"
  GlobalKnownHostsFile /dev/null
  PasswordAuthentication no
  StrictHostKeyChecking yes
`
    );
    writeFileSync(
      path.join(home, "ssh"),
      `#!/bin/sh
PATH=\${PATH#*:}
export PATH
exec ssh -F "$HOME/ssh_config" "$@"
`,
      { mode: 0o700 }
    );
    const source = `afterborn-fixture:${archive}`;

    return {
      source,
      paths,
      errors,
      forbidden,
      remote: (name: string) =>
        `ssh://${account}@afterborn-fixture:${port}/${name}`,

      deny: () => {
        authorized = false;
      },
    };
  });
};

const service = (title: string, version: number) =>
  `title = ${title}\nowner = team\n# preserved\nversion = ${version}\n`;

test("unnamed and legacy Git mirrors are available offline only with the original socket", async ({
  world,
}) => {
  const { env, home, root, git } = world;
  const src = path.join(root, "upstream");
  const dst = path.join(root, "project");
  const cache = path.join(home, "cache");
  const socket = path.join(home, "first.sock");
  env.PATH = `${home}${path.delimiter}${env.PATH}`;
  Object.assign(env, { AFTERBORN_CACHE_DIR: cache, SSH_AUTH_SOCK: socket });
  git(root, "init", "-b", "main", src);
  writeFileSync(path.join(src, "service"), "original");
  const revision = world.commitAll(src, "initial");
  const { source, paths } = await sshFixture(world, src);
  const init = await cli(world, root, "init", source, dst, "--yes");

  expect(init.status).toBe(0);
  expect(init.stdout).toContain(revision);

  const requests = paths.length;
  const mirrors = path.join(cache, "git-v1");

  const mirror = (context: string) => {
    const key = [
      "afterborn-cache-v1",
      source,
      `HOME=${home}`,
      "XDG_CONFIG_HOME=",
      "GIT_CONFIG_GLOBAL=/dev/null",
      `SSH_AUTH_SOCK=${socket}`,
      `AFTERBORN_GIT_CONTEXT=${context}`,
      "",
    ].join("\0");

    return path.join(mirrors, hash("sha256", key));
  };

  const verify = async () => {
    Object.assign(env, { SSH_AUTH_SOCK: path.join(home, "rotated.sock") });
    const miss = await cli(world, dst, "plan", "--offline");

    expect(miss.stdout).toContain("OFFLINE_MISS");

    Object.assign(env, { SSH_AUTH_SOCK: socket });
    const hit = await cli(world, dst, "plan", "--offline");

    expect(hit.status).toBe(0);
    expect(hit.stdout).toContain(revision);
    expect(paths).toHaveLength(requests);
  };

  await verify();
  renameSync(mirror(""), mirror("team"));
  Object.assign(env, { AFTERBORN_GIT_CONTEXT: "team" });
  await verify();
});

test.for([
  {
    scheme: "https",
    expected: (name: string) => [
      `GET /${name}/info/refs?service=git-upload-pack`,
      `POST /${name}/git-upload-pack`,
    ],
  },
  {
    scheme: "ssh",
    expected: (name: string) => [`git-upload-pack '/${name}'`],
  },
])(
  "reads private $scheme using system Git and never writes to its source",
  async ({ scheme, expected }, { world }) => {
    const { env, home, root, git } = world;
    const src = path.join(root, "upstream");
    const dst = path.join(root, "orders");
    const clean = path.join(root, "fresh");
    env.GIT_CONFIG_GLOBAL = path.join(home, "gitconfig");
    env.PATH = `${home}${path.delimiter}${env.PATH}`;
    git(root, "init", "-b", "main", src);

    const release = (title: string, version: number) => {
      writeFileSync(path.join(src, "service"), service(title, version));

      return world.commitAll(src, `template ${version}`);
    };

    const initial = release("starter", 1);

    const fixture = await (scheme === "https" ? httpsFixture : sshFixture)(
      world,
      src
    );

    const { source, paths, errors, forbidden } = fixture;
    const cache = path.join(home, "private-cache");
    const forbiddenDest = path.join(root, "would-be-project");
    symlinkSync(root, path.join(home, "alias"));
    Object.assign(env, {
      AFTERBORN_CACHE_DIR: path.join(
        home,
        "alias",
        "would-be-project",
        "nested",
        "cache"
      ),
    });

    const refused = await cli(
      world,
      root,
      "init",
      source,
      forbiddenDest,
      "--dry-run"
    );

    expect(refused.stdout).toContain("CACHE_ACCESS");
    expect(existsSync(forbiddenDest)).toBeFalsy();
    expect(paths).toHaveLength(0);

    Object.assign(env, {
      AFTERBORN_CACHE_DIR: cache,
      AFTERBORN_GIT_CONTEXT: "first",
      SSH_AUTH_SOCK: path.join(home, "first.sock"),
    });
    mkdirSync(cache, { mode: 0o700 });
    const nameCollision = path.join(cache, "git-v1");

    const suffix = await cli(
      world,
      root,
      "init",
      source,
      nameCollision,
      "--dry-run"
    );

    expect(suffix.stdout).toContain("CACHE_ACCESS");
    expect(existsSync(nameCollision)).toBeFalsy();

    git(
      root,
      "config",
      "--file",
      env.GIT_CONFIG_GLOBAL,
      "clone.defaultRemoteName",
      "upstream"
    );
    const init = await cli(world, root, "init", source, dst, "--yes");

    expect(errors).toStrictEqual([]);
    expect(forbidden).toStrictEqual([]);
    expect(init).toMatchObject({ status: 0 });
    expect(init.stdout).toContain(initial);
    expect(paths.length).toBeGreaterThan(0);

    for (const name of ["afterborn.toml", "afterborn.lock"]) {
      const data = readFileSync(path.join(dst, name), "utf-8");

      expect(data).not.toContain(fixturePassword);
      expect(data).not.toContain(home);
    }

    await Array.fromAsync(remotePaths, async (name, index) => {
      const before = paths.length;

      const trial = await cli(
        world,
        root,
        "init",
        fixture.remote(name),
        `trial-${index}`,
        "--dry-run"
      );

      expect(trial).toMatchObject({ status: 0 });
      expect(trial.stdout).toContain(initial);
      expect(new Set(paths.slice(before))).toStrictEqual(
        new Set(expected(name))
      );
    });

    const cacheRoot = path.join(cache, "git-v1");
    const partitions = readdirSync(cacheRoot);
    Object.assign(env, { SSH_AUTH_SOCK: path.join(home, "rotated.sock") });
    const count = paths.length;

    const offline = await cli(world, dst, "plan", "--offline");

    expect(offline.status).toBe(0);
    expect(offline.response.offline).toBeTruthy();
    expect(paths).toHaveLength(count);

    const rotated = await cli(world, dst, "outdated");

    expect(rotated.status).toBe(0);
    expect(readdirSync(cacheRoot)).toStrictEqual(partitions);

    const afterRotation = paths.length;
    Object.assign(env, { AFTERBORN_GIT_CONTEXT: "second" });
    const miss = await cli(world, dst, "plan", "--offline");

    expect(miss.stdout).toContain("OFFLINE_MISS");
    expect(miss.response.offline).toBeTruthy();
    expect(paths).toHaveLength(afterRotation);

    git(root, "clone", "--no-local", dst, clean);
    const file = path.join(clean, "service");
    writeFileSync(file, service("orders", 1));
    git(clean, "commit", "-am", "customize");
    const next = release("starter", 2);

    const frozen = await cli(world, clean, "check", "--frozen");

    expect(frozen.status).toBe(0);
    expect(paths).toHaveLength(afterRotation);

    const update = async (...args: string[]) =>
      await cli(world, clean, "update", ...args);

    const applied = await update("--yes");

    expect(applied).toMatchObject({ status: 0 });
    expect(git(clean, "show", "HEAD:afterborn.lock")).toContain(next);
    expect(readFileSync(file, "utf-8")).toBe(service("orders", 2));

    const second = readdirSync(cacheRoot).filter(
      (id) => !partitions.includes(id)
    );

    expect(second).toHaveLength(1);

    const untouched = path.join(root, "unwarmed");
    git(root, "clone", "--no-local", clean, untouched);
    const newerClone = path.join(root, "another clone");
    git(root, "clone", "--no-local", clean, newerClone);
    Object.assign(env, { AFTERBORN_GIT_CONTEXT: "first" });
    const staleCache = await cli(world, newerClone, "plan", "--offline");

    expect(staleCache.stdout).toContain("BASE_UNAVAILABLE");

    const catchUp = await cli(world, newerClone, "plan");

    expect(catchUp.status).toBe(0);

    Object.assign(env, { AFTERBORN_GIT_CONTEXT: "third" });
    const cold = await cli(world, newerClone, "plan", "--offline");

    expect(cold.stdout).toContain("BASE_UNAVAILABLE");

    const warm = await cli(world, newerClone, "plan");

    expect(warm.status).toBe(0);

    Object.assign(env, { SSH_AUTH_SOCK: path.join(home, "restarted.sock") });
    const refreshed = await cli(world, newerClone, "check", "--frozen");

    expect(refreshed.status).toBe(0);

    Object.assign(env, { AFTERBORN_GIT_CONTEXT: "second" });

    const head = git(clean, "rev-parse", "HEAD");
    release("upstream", 3);
    const conflict = async () => await update("--yes", "--allow-conflicts");

    const pending = await conflict();

    expect(pending.status).toBe(4);

    const aborted = await update("--abort");

    expect(aborted.status).toBe(0);
    expect(git(clean, "rev-parse", "HEAD")).toBe(head);

    const retry = await conflict();

    expect(retry.status).toBe(4);

    writeFileSync(file, service("resolved", 3));
    git(clean, "add", "service");

    const continued = await update("--continue");

    expect(continued.status).toBe(0);

    release("upstream", 4);

    const newer = await update("--yes");

    expect(newer.status).toBe(0);
    expect(readFileSync(file, "utf-8")).toBe(service("resolved", 4));

    const generations = () =>
      readdirSync(cacheRoot).flatMap((entry) =>
        readdirSync(path.join(cacheRoot, entry)).filter((d) =>
          /^[0-9a-f]{32}$/u.test(d)
        )
      );

    const beforeRefresh = generations();

    expect(beforeRefresh.length).toBeGreaterThan(1);
    expect(beforeRefresh.length).toBeLessThanOrEqual(
      readdirSync(cacheRoot).length
    );

    const repeat = await cli(world, clean, "outdated");

    expect(repeat.status).toBe(0);
    expect(generations()).toStrictEqual(beforeRefresh);

    const inventory = await cli(world, clean, "cache", "info");

    expect(inventory.stdout).toContain(`"current":${beforeRefresh.length}`);
    expect(inventory.stdout).not.toContain(source);

    const cleanup = await cli(world, clean, "cache", "prune", "--yes");

    expect(cleanup.stdout).toContain('"removed":0');
    expect(generations()).toStrictEqual(beforeRefresh);

    const retained = readdirSync(cacheRoot).map((dir) => {
      const parent = path.join(cacheRoot, dir);
      const unknown = path.join(parent, "f".repeat(32));
      mkdirSync(unknown, { mode: 0o700 });
      world.resources.defer(() => {
        chmodSync(unknown, 0o700);
      });
      chmodSync(unknown, 0);
      const generation = path.join(parent, "d".repeat(32));
      mkdirSync(generation, { mode: 0o700 });
      writeFileSync(path.join(generation, "generation"), "d".repeat(32));
      writeFileSync(path.join(generation, ".reader.lock"), "");

      const unexpected = Buffer.concat([
        Buffer.from(`${generation}/bad`),
        Buffer.from([255]),
      ]);

      if (process.platform === "linux") {
        writeFileSync(unexpected, "preserve");
      } else {
        symlinkSync(unknown, path.join(generation, "link"));
      }

      const stale = path.join(parent, "e".repeat(32));
      mkdirSync(stale, { mode: 0o700 });
      writeFileSync(path.join(stale, "generation"), "e".repeat(32));
      writeFileSync(path.join(stale, ".reader.lock"), "");

      return { dir, generation, stale };
    });

    const recovered = await cli(world, clean, "outdated");

    expect(recovered.status).toBe(0);

    const reclaimed = retained.filter(({ stale }) => !existsSync(stale));

    expect(reclaimed.map(({ dir }) => dir)).toStrictEqual(second);

    for (const { generation } of retained) {
      expect(existsSync(path.join(generation, "generation"))).toBeTruthy();
    }

    Object.assign(env, { AFTERBORN_GIT_CONTEXT: "third" });
    release("starter", 5);
    const unrelated = git(src, "commit-tree", "HEAD^{tree}", "-m", "new root");
    git(src, "update-ref", "refs/heads/main", unrelated);
    const reviewed = path.join(root, "rewrite.json");
    const rewrite = await cli(world, newerClone, "plan", "--save", reviewed);

    expect(rewrite.status).toBe(0);
    expect(rewrite.stdout).toContain("rewritten_history");

    const beforeApply = paths.length;

    const apply = await cli(
      world,
      newerClone,
      "update",
      "--offline",
      "--plan",
      reviewed
    );

    expect(apply.status).toBe(0);
    expect(readFileSync(path.join(newerClone, "service"), "utf-8")).toBe(
      service("orders", 5)
    );
    expect(paths).toHaveLength(beforeApply);

    Object.assign(env, { AFTERBORN_GIT_CONTEXT: "second" });

    const beforePlanning = await cli(world, untouched, "outdated");

    expect(beforePlanning.status).toBe(0);

    const restored = await cli(world, untouched, "plan", "--offline");

    expect(restored.status).toBe(0);
    expect(restored.stdout).toContain("rewritten_history");

    const accepted = git(clean, "rev-parse", "HEAD");
    fixture.deny();
    const denied = await update("--yes");

    expect(denied.status).toBe(6);
    expect(denied.stdout).toContain("REMOTE_UNAVAILABLE");
    expect(JSON.stringify(denied)).not.toContain(fixturePassword);
    expect(git(clean, "rev-parse", "HEAD")).toBe(accepted);
    expect(forbidden).toStrictEqual([]);
    expect(errors).toStrictEqual([]);
  }
);

test("releases the listener if fixture setup fails after binding", async ({
  world,
}) => {
  const server = tcpServer();

  await expect(
    listen(world, server, () => {
      throw new Error("setup failed");
    })
  ).rejects.toThrow("setup failed");
  expect(server.listening).toBeFalsy();

  expect(server.listenerCount("connection")).toBe(0);

  server.once("connection", (socket) => {
    socket.end("restarted");
  });
  const ready = await listen(world, server, () => ({}));
  const probe = connect(ready.port, loopback);
  world.resources.defer(() => {
    probe.destroy();
  });

  await expect(text(probe)).resolves.toBe("restarted");

  expect(server.listening).toBeTruthy();

  await Promise.all([ready.close(), ready.close()]);

  expect(server.listening).toBeFalsy();
});

test.for(["ssh", "https"])(
  "closes an incomplete %s handshake and restarts with empty state",
  async (scheme, { world }) => {
    const { root, home, env, git } = world;
    env.GIT_CONFIG_GLOBAL = path.join(home, "gitconfig");
    const src = path.join(root, "upstream");
    git(root, "init", "-b", "main", src);
    const create = scheme === "https" ? httpsFixture : sshFixture;
    const first = await create(world, src);
    first.deny();
    const idle = connect(first.port, loopback);
    world.resources.defer(() => {
      idle.destroy();
    });
    await once(idle, "connect");
    const { promise: closed, resolve } = Promise.withResolvers<boolean>();
    const unexpected: Error[] = [];
    idle.once("close", resolve);
    idle.on("error", (err: NodeJS.ErrnoException) => {
      if (err.code !== "ECONNRESET") {
        unexpected.push(err);
      }
    });
    idle.resume();
    await first.close();
    await closed;

    expect(unexpected).toStrictEqual([]);
    expect(idle.destroyed).toBeTruthy();

    const second = await create(world, src);

    expect(second.paths).toStrictEqual([]);
    expect(second.forbidden).toStrictEqual([]);
    expect(second.errors).toStrictEqual([]);

    await second.close();
  }
);

test("reaps an active upload process before the test home is removed", async ({
  world,
}) => {
  const { root, env, git } = world;
  const src = path.join(root, "upstream");
  git(root, "init", "-b", "main", src);
  const scope = world.resources.use(new AsyncDisposableStack());
  const child = spawn("git", ["upload-pack", src], { env, cwd: root });
  supervise(scope, child);
  await once(child.stdout, "data");
  await scope.disposeAsync();

  expect(child.signalCode).toBe("SIGTERM");
  expect(child.stdout.destroyed).toBeTruthy();
});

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
      const answer = await cli(world, cwd, ...args);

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
