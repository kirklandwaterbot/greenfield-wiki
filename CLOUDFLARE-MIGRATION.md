# Cloudflare migration (stage 1: read-only preview)

The existing Vercel production build and DNS are unchanged. The separate static
export uses the same wiki renderer and local Git checkout, including the last
railway snapshot and line renames.

## Preview setup

Cloudflare dashboard → Workers & Pages → Create application → Pages → Connect to Git.
Authorize the private greenfield-wiki repository. Use:

- Production branch for the NEW PREVIEW Pages project: cloudflare-static-preview
- Framework preset: None
- Root: repository root
- Build command: node build-cloudflare.js
- Build output: dist
- NODE_VERSION: 22

Do not set GITHUB_TOKEN or WIKI_PASSWORD for this static preview. No secrets are
needed or included in the generated output. Do not connect transitica.org yet.
Use the assigned pages.dev hostname. This branch does not automatically receive
future main commits; the production strategy must build from main after review.

## Acceptance tests

Run npm ci (or npm install if no lockfile), then node build-cloudflare.js.
Check the reported file count, map dimensions and asset-size limit.
On the preview, verify homepage, articles, category pages, line and station
pages, redirects, search, images, track map, non-ASCII titles and missing pages.
Check that static assets return ETag and that the second visit uses the cache.
Check Chrome/Firefox developer tools for failed requests. Dynamic links point to
the old Vercel hostname, which may currently be paused. No edits are accepted
by the preview itself.

## Stage 2: backend migration (not implemented)

Port the existing /api/wiki operations to a Cloudflare Worker with Node.js
compatibility (or a Fetch-native adapter). Keep GitHub token and wiki password
as Worker secrets, never build variables exposed to static HTML. Preserve the
signed Minecraft snapshot upload and authorization checks, edit conflict
handling, revision history and login semantics. Replace @vercel/functions
runtime cache with suitable Cloudflare state (e.g. a Durable Object for the
live train state). Separate live train, timetable, simulation and station
tracker APIs from public static files. Check Worker request/CPU limits and
test full-repo snapshot parsing before selecting a plan.

Use a single-origin dynamic API route and move edit/history/login navigation
there, without invoking a Worker for ordinary static pages. Rebuild static
pages on Git commits, with batching if necessary; Pages Free has a 500-build
monthly limit. The old Vercel ignore command skips pages-only changes and must
not be reused for a static production build. If immediate post-save visibility
is required, provide a fresh dynamic view while the static deploy builds.

Never CDN-cache login sessions, edits, authenticated responses, POSTs or live
train data as public static pages. Pages serves static assets through its CDN
automatically; the preview adds one-hour browser cache headers for assets and
images only. Keep HTML/data revalidatable.

After all tests pass, merge reviewed changes, configure production builds on main,
attach transitica.org and www.transitica.org in the Cloudflare dashboard, and
verify HTTPS and redirects. Do not change map.transitica.org or other unrelated
DNS records. Keep the old Vercel project until the new site is verified.
