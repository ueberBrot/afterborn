import { satteri } from "@astrojs/markdown-satteri";
import starlight from "@astrojs/starlight";
import { defineConfig } from "astro/config";
import starlightLlmsTxt from "starlight-llms-txt";

import scrollUp from "./plugins/scroll-up/index.ts";
import { guideLink } from "./src/guides.ts";

const base = process.env.AFTERBORN_BASE ?? "/";

if (base !== "/" && base !== "/afterborn") {
  throw new Error("Use / or /afterborn for AFTERBORN_BASE.");
}

const sidebar = [
  { label: "Start", items: ["docs", "docs/install", "docs/agents"] },
  {
    label: "Choose a template",
    items: ["docs/sources", "docs/discovery", "docs/compatibility"],
  },
  {
    label: "Maintain a project",
    items: [
      "docs/updates",
      "docs/conflicts",
      "docs/adopt",
      "docs/layers",
      "docs/ownership",
      "docs/cache",
      "docs/ci",
    ],
  },
  {
    label: "Write a template",
    items: ["docs/templates", "docs/migrations", "docs/tasks"],
  },
  {
    label: "Reference",
    items: [
      "docs/commands",
      "docs/mcp",
      "docs/formats",
      "docs/diagnostics",
      "docs/limits",
      "docs/trust",
    ],
  },
];

export default defineConfig({
  base,
  site: "https://ueberbrot.github.io",
  trailingSlash: "always",
  devToolbar: { enabled: false },
  build: { inlineStylesheets: "auto" },
  vite: { ssr: { external: ["satteri"] } },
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

          return {
            name: "afterborn-guides",
            link(node, ctx) {
              const url = guideLink(base, node.url);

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
      plugins: [
        scrollUp({ path: "docs/" }),
        starlightLlmsTxt({
          description:
            "Afterborn starts a project from any Git repository and brings in later template updates while it keeps your changes.",
          details:
            "Install it with `curl -fsSL https://github.com/ueberBrot/afterborn/releases/latest/download/install.sh | sh` or `npm install -g @ueberbrot/afterborn`. In a project, `afterborn guide agents` prints the short version for coding agents.",
          promote: sidebar.flatMap(({ items }) => items),
          exclude: ["docs/commands"],
          customSelectors: { all: [".sl-anchor-link"] },
        }),
      ],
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
      sidebar,
    }),
  ],
});
