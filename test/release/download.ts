import { repository } from "../../scripts/release/intent.ts";

export const download = <T>(
  files: ReadonlyMap<string, T>,
  version: string,
  url: string
) => {
  const base = `https://github.com/${repository}/releases/download/v${version}/`;

  return url.startsWith(base) ? files.get(url.slice(base.length)) : undefined;
};
