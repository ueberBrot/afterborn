# Scroll up between guides

This Starlight plugin changes how a link opens the next guide. If you scrolled down, the page scrolls up fast and stops at the top of the new guide. It has no dependencies.

## Add it to a site

1. Copy this folder to `plugins/scroll-up/` in the Astro project.
2. Add the plugin to `astro.config.ts`:

   ```ts
   import scrollUp from "./plugins/scroll-up/index.ts";

   starlight({ plugins: [scrollUp()] });
   ```

If the site has other pages next to the guides, name the folder of the guides: `scrollUp({ path: "docs/" })`.

## When it runs

It runs when you are at least half a screen down and click a link to another guide. It does not run for back and forward, for a link to a section, or when the menu or the search is open. With the keyboard or reduced motion, the page changes at once. A browser without view transitions between pages also changes the page at once.

All other links between pages get the default fade of the browser. Your own CSS can change it.
