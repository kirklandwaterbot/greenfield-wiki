# Greenfield Wiki

A Wikipedia-style wiki for the Greenfield Minecraft world, deployed on Vercel.

- Articles live in `pages/` as Markdown (see `pages/Help/Editing.md`).
- Station and line articles are generated from the Greenfield railway map snapshot
  (`mapDataUrl` in `wiki.config.json`); extra text for them goes in `pages/stations/` and `pages/lines/`.
- `npm run build` writes the site to `dist/`. Vercel runs it on every push.
