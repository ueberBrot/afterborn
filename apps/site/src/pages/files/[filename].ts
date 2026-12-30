import { readFileSync } from "node:fs";

import type { APIRoute, GetStaticPaths } from "astro";

import { downloads } from "../../guides.ts";

export const getStaticPaths = (() =>
  downloads.map((file) => ({
    params: { filename: file.slice(file.lastIndexOf("/") + 1) },
    props: { file },
  }))) satisfies GetStaticPaths;

const download: APIRoute<{ file: string }> = ({ props: { file } }) => {
  const text = readFileSync(
    new URL(`../../../../../${file}`, import.meta.url),
    "utf-8"
  );

  return new Response(text, {
    headers: {
      "Content-Type": file.endsWith(".json")
        ? "application/json"
        : "text/plain; charset=utf-8",
    },
  });
};

export { download as GET };
