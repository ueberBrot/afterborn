import { hash } from "node:crypto";
import { createServer } from "node:http";
import path from "node:path";

import { targets } from "../../packages/afterborn/src/targets.ts";
import { host, packed, read } from "../../scripts/release/archive.ts";
import { manifestFor, tarball } from "../../scripts/release/pack.ts";
import { listen, loopback } from "../support/loopback.ts";
import type { World } from "../support/world.ts";

export const registry = async (world: World) => {
  const packages = [...targets, undefined].map((target) => {
    const manifest = manifestFor(target);

    return {
      manifest,
      bytes: read(path.join(packed, tarball(manifest.name))),
    };
  });

  const requests: string[] = [];
  let missing = false;

  const server = createServer((request, response) => {
    const route = decodeURIComponent(request.url ?? "").slice(1);
    requests.push(route);

    const entry = packages.find(
      ({ manifest }) =>
        route === manifest.name || route === `${manifest.name}/-/package.tgz`
    );

    if (
      request.method !== "GET" ||
      !entry ||
      (missing && entry.manifest.name === host().package)
    ) {
      response.writeHead(404, { "content-type": "application/json" });
      response.end('{"error":"not_found"}');

      return;
    }

    const { manifest, bytes } = entry;

    if (route !== manifest.name) {
      response.writeHead(200, {
        "content-type": "application/octet-stream",
        "content-length": bytes.length,
      });
      response.end(bytes);

      return;
    }

    const dist = {
      tarball: `http://${loopback}:${request.socket.localPort}/${manifest.name}/-/package.tgz`,
      integrity: `sha512-${hash("sha512", bytes, "base64")}`,
    };

    response.writeHead(200, { "content-type": "application/json" });
    response.end(
      JSON.stringify({
        name: manifest.name,
        "dist-tags": { latest: manifest.version },
        versions: { [manifest.version]: { ...manifest, dist } },
      })
    );
  });

  return await listen(world, server, (port) => ({
    requests,
    url: `http://${loopback}:${port}/`,
    omitPlatform: () => {
      missing = true;
    },
  }));
};
