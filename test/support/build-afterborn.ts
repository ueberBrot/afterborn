import { execFileSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import path from "node:path";

const root = path.join(import.meta.dirname, "../..");
const { AFTERBORN_TESTED_PROGRAM } = process.env;

export const AFTERBORN =
  AFTERBORN_TESTED_PROGRAM ??
  path.join(root, "node_modules/.cache/afterborn/afterborn");

export default function buildAfterborn() {
  if (AFTERBORN_TESTED_PROGRAM !== undefined) {
    return;
  }

  mkdirSync(path.dirname(AFTERBORN), { recursive: true });
  execFileSync("blood", ["build", "afterborn.main", "-o", AFTERBORN], {
    cwd: root,
    stdio: ["ignore", "ignore", "inherit"],
  });
}
