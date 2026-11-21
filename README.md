# Greenfield Wiki

A Wikipedia-style wiki for the Greenfield Minecraft world, on Vercel.

- Pages are Markdown files in `pages/` (`Help:` pages in `pages/Help/`, images in `pages/images/`).
- `api/wiki.js` renders every page live from the newest commit, so edits made in the wiki's own
  editor (which commits here) appear immediately. History = this repo's commits.
- Station and line articles come from the Greenfield railway map snapshot (`mapDataUrl` in
  `wiki.config.json`); extra text for them lives in `pages/stations/` and `pages/lines/`.
- Editing needs two Vercel environment variables: `WIKI_PASSWORD` and `GITHUB_TOKEN`
  (fine-grained token, this repo, Contents: read & write). See `pages/Help/Setup.md`.
