import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";

import { AFTERBORN } from "./build-afterborn.ts";
import type { World } from "./world.fixture.ts";

export const connectMcp = async (
  { root, env, resources }: World,
  project: string,
  options: string[],
  [command, ...prefix]: [string, ...string[]] = [AFTERBORN]
) => {
  const closed = Promise.withResolvers<"closed">();

  const client = Object.assign(
    new Client({ name: "afterborn-fixture", version: "1.0.0" }),
    {
      onclose: () => {
        closed.resolve("closed");
      },
    }
  );

  resources.defer(async () => {
    await client.close();
  });

  const transport = new StdioClientTransport({
    env,
    command,
    cwd: root,
    args: [...prefix, "mcp", "--root", project, ...options],
  });

  const startup = await Promise.race([
    client.connect(transport),
    closed.promise,
  ]);

  if (startup === "closed") {
    throw new Error("Afterborn closed the MCP connection during startup.");
  }

  return client;
};
