import { docsLoader } from "@astrojs/starlight/loaders";
import { docsSchema } from "@astrojs/starlight/schema";
import { defineCollection } from "astro:content";

export const collections = {
  docs: defineCollection({
    loader: docsLoader({
      generateId: ({ entry }) =>
        entry === "index.md" ? "docs" : `docs/${entry.replace(/\.mdx?$/u, "")}`,
    }),
    schema: docsSchema(),
  }),
};
