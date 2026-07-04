# framer-export

Export a **published Framer site** into a self-contained folder of static HTML,
CSS, JS, fonts, and images that you can host anywhere (Vercel, Netlify,
Cloudflare Pages, GitHub Pages, or a plain web server).

This is a working prototype of the same pipeline commercial "Framer to HTML"
services use. **There is no secret Framer code to decode** — a published Framer
site is a React app. This tool renders that app in a headless browser, waits for
it to fully hydrate, then captures and localizes the final output.

## How it works

```
 sitemap.xml + link crawl        headless Chromium               localize
        │                              │                             │
  discover pages  ───────────►  render + wait for   ───────────►  rewrite URLs
  (src/discover.js)             hydration, scroll                CDN → local paths,
                                (src/render.js)                  strip Framer-only JS
                                      │                          (src/render.js)
                                      ▼                             │
                               download assets  ◄──────────────────┘
                               (src/assets.js)
                                      ▼
                            export/<host>/  →  index.html + assets/
```

1. **Discover** every page via `sitemap.xml`, then a same-site link crawl to
   fill gaps (up to `--max-pages`, default 300).
2. **Render** each page in headless Chromium, wait for `networkidle` +
   hydration, and auto-scroll to trigger lazy content — so we capture the
   *real* DOM, not the bare server snapshot.
3. **Localize**: rewrite every `framerusercontent.com` / Framer CDN URL
   (`src`, `href`, `srcset`, CSS `url()`) to a local `assets/` path, rewrite
   internal links to relative `.html` paths, and strip Framer-only / analytics
   scripts.
4. **Download** all referenced assets in parallel and write a manifest.

## Install

```bash
npm install          # also runs `playwright install chromium`
```

## Web UI (paste a URL → download a zip)

```bash
npm run web
# then open http://localhost:4599
```

A single-page app: paste any published Framer URL, watch the export stream live
in a terminal panel, and get a `.zip` of the finished static site auto-downloaded
when it's done. Toggle "keep badge" and page cap right in the UI.

- `POST /api/export` `{ url, maxPages?, keepBadge? }` → `{ jobId }`
- `GET  /api/events/:jobId` → Server-Sent Events progress stream
- `GET  /api/download/:jobId` → streams the zip

Everything runs locally through a real headless browser — nothing is uploaded.

## CLI

```bash
node src/export.js <url> [--out dir] [--max-pages N] [--keep-badge]

# examples
node src/export.js https://example.framer.website
node src/export.js https://mysite.com --out ./site --max-pages 50
```

Output lands in `export/<host>/` by default. Preview it:

```bash
npx serve "export/<host>"
```

## Deploy

The output is plain static files. Any of these work:

```bash
# Vercel
npx vercel deploy export/<host> --prod

# Netlify
npx netlify deploy --dir export/<host> --prod

# Cloudflare Pages
npx wrangler pages deploy export/<host>
```

## Deploy the exporter itself

> **Not Vercel/Netlify serverless.** The exporter drives a real headless Chromium,
> jobs run for minutes, and job state lives in memory while progress streams over
> SSE. Serverless functions (10–300s timeouts, no shared filesystem/memory across
> requests) can't run this. Use a **long-running container host**.

### Backend → Render (or Railway / Fly / any Docker host)

A `Dockerfile` (built on the official Playwright image) and a `render.yaml`
blueprint are included.

```bash
# push to GitHub, then on render.com: New + → Blueprint → pick this repo
# or run the container anywhere:
docker build -t unframe .
docker run -p 4599:4599 unframe     # → http://localhost:4599
```

The server binds `0.0.0.0` and reads `PORT` from the environment, so Render /
Railway / Fly all work out of the box. Set `CORS_ORIGIN` to lock down which
frontend may call it.

### Frontend → Vercel (optional split)

The landing page is fully static, so you can host just it on Vercel and point it
at the container backend:

1. Set `<meta name="api-base" content="https://your-backend.onrender.com" />` in
   [`server/public/index.html`](server/public/index.html).
2. Deploy — `vercel.json` already serves `server/public` statically.

Leave `api-base` empty to serve everything from the single container (the default).

## Known limitations (inherent to snapshot-based export)

- **Forms** stop working — they post to Framer's backend. Reconnect them to
  Formspree, your own API, etc.
- **CMS collections** are frozen at export time; dynamic updates won't flow.
- **Framer's built-in search** relies on Framer's backend and won't work.
- Anything depending on live Framer server APIs is captured only as a static
  snapshot.

## Legal / ethical note

Only export sites you own or have permission to export. Please respect the
site's terms of service and copyright. Framer is a great product — this tool is
for owners who want a portable static copy of their own work, not for copying
others'.
# UnFrame
