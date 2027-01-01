import { readFileSync } from "node:fs";

import type { StarlightPlugin } from "@astrojs/starlight/types";

interface Options {
  /** The folder of the guides, for example `docs/`. Leave it out if the whole site is a guide. */
  path?: string;
}

const read = (file: URL) => readFileSync(file, "utf-8");

/** A link that leaves a scrolled guide scrolls up fast and stops at the top of the next guide. */
const scrollUp = ({ path = "" }: Options = {}) =>
  ({
    name: "scroll-up",
    hooks: {
      "config:setup": ({ astroConfig, config, updateConfig }) => {
        updateConfig({
          head: [
            ...(config.head ?? []),
            {
              tag: "style",
              content: read(new URL("scroll-up.css", import.meta.url)),
            },
            {
              tag: "link",
              attrs: { rel: "expect", href: "#_top", blocking: "render" },
            },
            {
              tag: "script",
              attrs: {
                "data-path": `${astroConfig.base.replace(/\/$/u, "")}/${path}`,
              },
              content: read(new URL("scroll-up.js", import.meta.url)),
            },
          ],
        });
      },
    },
  }) satisfies StarlightPlugin;

export default scrollUp;
