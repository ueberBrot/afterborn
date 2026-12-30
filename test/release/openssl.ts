import { test } from "node:test";

import { prepare } from "../../scripts/openssl.ts";

await test("reuses a verified TLS build across repeated packaging checks", async () => {
  await prepare(false);
  await prepare(false);
});
