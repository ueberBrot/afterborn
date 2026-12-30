import { spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { once } from "node:events";
import { writeFileSync } from "node:fs";
import type { Server, Socket } from "node:net";
import path from "node:path";
import { text } from "node:stream/consumers";

import { AFTERBORN } from "./build-afterborn.ts";
import { parseReply } from "./protocol.ts";
import type { World } from "./world.ts";

export const loopback = "127.0.0.1";

export const supervise = (scope: AsyncDisposableStack, child: ChildProcess) => {
  let running = true;

  const { promise: done, resolve } = Promise.withResolvers<undefined>();
  child.once("close", () => {
    running = false;
    resolve(undefined);
  });

  scope.defer(async () => {
    if (!running) {
      return;
    }

    child.kill("SIGTERM");

    const timer = setTimeout(() => {
      if (running) {
        child.kill("SIGKILL");
      }
    }, 1500);

    try {
      await done;
    } finally {
      clearTimeout(timer);
    }
  });
};

export const listen = async <T>(
  world: World,
  server: Server,
  configure: (port: number, resources: AsyncDisposableStack) => T
) => {
  const resources = new AsyncDisposableStack();
  const sockets = new Set<Socket>();

  const stop = async () => {
    if (!server.listening) {
      return;
    }

    const closed = once(server, "close");
    server.close();

    for (const socket of sockets) {
      socket.destroy();
    }

    await closed;
  };

  let disposal: Promise<void> | undefined;

  const close = async () => {
    disposal ??= resources.disposeAsync();
    await disposal;
  };

  world.resources.defer(close);

  const track = (socket: Socket) => {
    if (resources.disposed) {
      socket.destroy();

      return;
    }

    sockets.add(socket);
    socket.once("close", () => {
      sockets.delete(socket);
    });
  };

  resources.defer(() => {
    server.removeListener("connection", track);
  });
  server.prependListener("connection", track);
  resources.defer(stop);

  try {
    const ready = once(server, "listening", {
      signal: AbortSignal.timeout(5000),
    });

    server.listen(0, loopback);
    await ready;
    const address = server.address();

    if (!(address instanceof Object) || address.address !== loopback) {
      throw new TypeError("Expected a loopback TCP port");
    }

    const { port } = address;
    const instance = configure(port, resources);

    return { ...instance, port, close };
  } catch (error) {
    await close();
    throw error;
  }
};

export const loopbackCli = async (
  world: World,
  cwd: string,
  args: string[],
  input = ""
) => {
  const child = spawn(AFTERBORN, [...args, "--json"], {
    cwd,
    env: world.env,
    stdio: ["pipe", "pipe", "pipe"],
  });

  supervise(world.resources, child);
  let pipeError: NodeJS.ErrnoException | undefined;
  child.stdin.once("error", (error: NodeJS.ErrnoException) => {
    if (error.code !== "EPIPE") {
      pipeError = error;
    }
  });
  child.stdin.end(input || undefined);

  const [stdout, stderr] = await Promise.all([
    text(child.stdout),
    text(child.stderr),
    once(child, "close"),
  ]);

  if (pipeError) {
    throw pipeError;
  }

  if (child.exitCode === null) {
    throw new Error("Afterborn stopped before returning a status.");
  }

  const response = parseReply(stdout, child.exitCode, args[0]);

  return { stdout, stderr, response, status: child.exitCode };
};

export const localCertificate = (world: World, identity = "IP:127.0.0.1") => {
  const { home } = world;
  const cert = path.join(home, "tls.pem");
  const key = path.join(home, "tls-key.pem");
  const config = path.join(home, "cert.config");
  writeFileSync(
    config,
    `[req]
distinguished_name=dn
prompt=no
x509_extensions=v3
[dn]
CN=127.0.0.1
[v3]
subjectAltName=${identity}
basicConstraints=critical,CA:TRUE
`
  );

  const openssl = world.run(home, "openssl", [
    "req",
    "-new",
    "-newkey",
    "rsa:2048",
    "-x509",
    "-nodes",
    "-days",
    "1",
    "-config",
    config,
    "-keyout",
    key,
    "-out",
    cert,
  ]);

  if (openssl.status !== 0) {
    throw new Error(openssl.stderr);
  }

  return { cert, key };
};
