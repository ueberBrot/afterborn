import { defineConfig } from "vite-plus";

export default defineConfig({
  pack: {
    entry: { command: "src/command.ts" },
    fixedExtension: false,
    platform: "node",
  },
});
