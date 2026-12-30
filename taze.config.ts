import { defineConfig } from "taze";

export default defineConfig({
  includeLocked: true,
  maturityPeriod: 1,
  mode: "latest",
  recursive: true,
});
