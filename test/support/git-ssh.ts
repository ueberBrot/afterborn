import { spawn } from "node:child_process";
import { writeFileSync } from "node:fs";
import { createServer as tcpServer } from "node:net";
import path from "node:path";

import { Server, utils } from "ssh2";
import type { Session, ServerChannel } from "ssh2";

import { account, archive, remotePaths } from "./git-https.ts";
import { listen, loopback, supervise } from "./loopback.ts";
import type { World } from "./world.fixture.ts";

const allowedUploads = new Set(
  remotePaths.flatMap((name) => [
    `git-upload-pack '${name}'`,
    `git-upload-pack '/${name}'`,
  ])
);

export const sshFixture = async (world: World, src: string) => {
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
