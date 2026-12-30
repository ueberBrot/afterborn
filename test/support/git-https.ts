import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { createServer } from "node:https";
import path from "node:path";
import { buffer } from "node:stream/consumers";

import { listen, loopback, localCertificate } from "./loopback.ts";
import type { World } from "./world.fixture.ts";

export const fixturePassword = "only-for-the-loopback-test";
export const account = "fixture";
export const archive = "team/project.git";

export const remotePaths = [
  archive,
  "nested/division/team/project.git",
  "team/project",
  "scm/TEAM/project.git",
  "org/Project/_git/project",
  "v3/org/Project/project",
];

export const httpsFixture = async (
  world: World,
  src: string,
  onRequest?: () => void
) => {
  const { home, env, git } = world;
  const paths: string[] = [];
  const forbidden: string[] = [];
  const { cert, key } = localCertificate(world);
  const basic = Buffer.from(`${account}:${fixturePassword}`).toString("base64");
  const auth = `Basic ${basic}`;
  let authorized = true;

  const respond = async (
    request: IncomingMessage,
    response: ServerResponse
  ) => {
    const route = `${request.method} ${request.url}`;
    paths.push(route);
    onRequest?.();

    const target = remotePaths.find(
      (name) =>
        route === `GET /${name}/info/refs?service=git-upload-pack` ||
        route === `POST /${name}/git-upload-pack`
    );

    if (target === undefined) {
      forbidden.push(route);
      response.writeHead(403).end();

      return;
    }

    if (!authorized || request.headers.authorization !== auth) {
      response
        .writeHead(401, { "www-authenticate": 'Basic realm="test only"' })
        .end(`Denied ${fixturePassword}`);

      return;
    }

    const input = await buffer(request);
    const url = new URL(request.url ?? "/", "https://127.0.0.1");

    const raw = execFileSync("git", ["http-backend"], {
      input,
      timeout: 15_000,
      cwd: home,
      env: {
        ...env,
        CONTENT_LENGTH: String(input.length),
        CONTENT_TYPE: request.headers["content-type"] ?? "",
        GIT_HTTP_EXPORT_ALL: "1",
        GIT_PROJECT_ROOT: path.dirname(src),
        HTTP_GIT_PROTOCOL: String(request.headers["git-protocol"] ?? ""),
        PATH_INFO: `/upstream${url.pathname.slice(target.length + 1)}`,
        QUERY_STRING: url.search.slice(1),
        REMOTE_ADDR: loopback,
        REMOTE_USER: account,
        REQUEST_METHOD: request.method,
      },
    });

    const split = raw.indexOf("\r\n\r\n");

    if (split === -1) {
      throw new Error("The Git backend omitted its HTTP headers");
    }

    for (const header of raw.subarray(0, split).toString().split("\r\n")) {
      const colon = header.indexOf(":");
      response.setHeader(
        header.slice(0, colon),
        header.slice(colon + 1).trim()
      );
    }

    response.end(raw.subarray(split + 4));
  };

  const errors: Error[] = [];

  const handle = async (req: IncomingMessage, res: ServerResponse) => {
    try {
      await respond(req, res);
    } catch (error) {
      errors.push(
        error instanceof Error ? error : new Error("Git HTTP exchange failed")
      );
      res.writeHead(500).end();
    }
  };

  const server = createServer(
    { cert: readFileSync(cert), key: readFileSync(key) },
    (request, response) => {
      void handle(request, response);
    }
  );

  return await listen(world, server, (port) => {
    git(home, "config", "--global", "http.sslCAInfo", cert);
    git(home, "config", "--global", "credential.helper", "afterborn-fixture");
    writeFileSync(
      path.join(home, "git-credential-afterborn-fixture"),
      `#!/bin/sh
cat >/dev/null
if test "$1" = get; then
  printf 'username=${account}\\npassword=${fixturePassword}\\n'
fi
`,
      { mode: 0o700 }
    );
    const source = `https://${loopback}:${port}/${archive}`;

    return {
      source,
      paths,
      errors,
      forbidden,
      remote: (name: string) => `https://${loopback}:${port}/${name}`,

      deny: () => {
        authorized = false;
      },
    };
  });
};
