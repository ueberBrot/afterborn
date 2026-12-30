import { satteri } from "@astrojs/markdown-satteri";
import starlight from "@astrojs/starlight";
import { defineConfig } from "astro/config";

import { guideLink } from "./src/guides.ts";

const base = process.env.AFTERBORN_BASE ?? "/";

if (base !== "/" && base !== "/afterborn") {
  throw new Error("Use / or /afterborn for AFTERBORN_BASE.");
}

export default defineConfig({
  base,
  site: "https://ueberbrot.github.io",
  trailingSlash: "always",
  devToolbar: { enabled: false },
  build: { inlineStylesheets: "auto" },
  markdown: {
    processor: satteri({
      hastPlugins: [
        {
          name: "afterborn-tables",
          element: [
            {
              filter: ["table"],
              visit(node, ctx) {
                ctx.setProperty(node, "tabIndex", 0);
              },
            },
          ],
        },
      ],
      mdastPlugins: [
        ({ fileURL }) => {
          if (
            fileURL === undefined ||
            !fileURL.pathname.includes("/src/content/docs/")
          ) {
            return null;
          }

          const first = fileURL.pathname.endsWith("/index.md");

          return {
            name: "afterborn-guides",
            link(node, ctx) {
              const url = guideLink(first, node.url);

              if (url !== node.url) {
                ctx.replaceNode(node, { ...node, url });
              }
            },
          };
        },
      ],
    }),
  },
  integrations: [
    starlight({
      title: "Afterborn",
      favicon: "/mark.svg",
      components: {
        SiteTitle: "./src/components/Wordmark.astro",
        ThemeProvider: "./src/components/DocsHead.astro",
        ThemeSelect: "./src/components/SourceLink.astro",
      },
      customCss: ["./src/styles/docs.css"],
      editLink: {
        baseUrl: "https://github.com/ueberBrot/afterborn/edit/main/apps/site/",
      },
      expressiveCode: {
        themes: ["github-dark-dimmed"],
        defaultProps: { frame: "none", wrap: true, hangingIndent: 2 },
        emitExternalStylesheet: false,
        styleOverrides: {
          borderRadius: "0.45rem",
          borderWidth: "1px",
          codeBackground: "var(--surface)",
          codeFontFamily: "var(--mono)",
          codeFontSize: "var(--code-size)",
          codeLineHeight: "1.7",
          codePaddingBlock: "1rem",
          codePaddingInline: "1.25rem",
          uiFontFamily: "var(--body)",
        },
      },
      sidebar: [
        { label: "Start", items: ["docs", "docs/install", "docs/agents"] },
        {
          label: "Use Git",
          items: ["docs/sources", "docs/discovery", "docs/cache"],
        },
        {
          label: "Maintain a project",
          items: [
            "docs/updates",
            "docs/conflicts",
            "docs/adopt",
            "docs/layers",
            "docs/ownership",
          ],
        },
        {
          label: "Author a template",
          items: [
            "docs/templates",
            "docs/migrations",
            "docs/tasks",
            "docs/compatibility",
          ],
        },
        {
          label: "Automate",
          items: ["docs/mcp", "docs/ci"],
        },
        {
          label: "Reference",
          items: [
            "docs/commands",
            "docs/formats",
            "docs/diagnostics",
            "docs/limits",
            "docs/benchmarks",
            "docs/trust",
          ],
        },
      ],
    }),
  ],
});
