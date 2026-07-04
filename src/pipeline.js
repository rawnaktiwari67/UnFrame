import fs from "node:fs/promises";
import path from "node:path";
import { chromium } from "playwright";
import { discoverPages } from "./discover.js";
import { renderPage } from "./render.js";
import { AssetStore } from "./assets.js";
import { pageUrlToFile } from "./util.js";

/**
 * Core export pipeline, shared by the CLI and the web server.
 *
 * @param {object}   opts
 * @param {string}   opts.url          any URL on the target Framer site
 * @param {string}   opts.outDir       directory to write the static site into
 * @param {number}  [opts.maxPages]    page cap (default 300)
 * @param {boolean} [opts.removeBadge] strip the "Made in Framer" badge (default true)
 * @param {(e:{type:string,[k:string]:any})=>void} [opts.onProgress]
 *        called with structured progress events (phase, page, done, etc.)
 * @returns {Promise<{baseUrl:string,pages:number,assets:number,outDir:string}>}
 */
export async function exportSite({ url, outDir, maxPages = 300, removeBadge = true, onProgress = () => {} }) {
  const emit = (type, extra = {}) => onProgress({ type, ...extra });

  const baseUrl = new URL(url).origin + "/";
  await fs.mkdir(outDir, { recursive: true });
  emit("start", { baseUrl, outDir });

  // 1. Discover pages.
  emit("phase", { phase: "discover", message: "Discovering pages…" });
  const pages = await discoverPages(baseUrl, { maxPages });
  emit("discovered", { total: pages.length });

  // 2. Render each page, collecting assets + links.
  const assets = new AssetStore(outDir);
  const pageFiles = new Set(pages.map((p) => pageUrlToFile(p, baseUrl)));
  const browser = await chromium.launch({ headless: true });

  try {
    let n = 0;
    for (const pageUrl of pages) {
      n++;
      try {
        const { file, html } = await renderPage(browser, pageUrl, {
          baseUrl,
          assets,
          pageFiles,
          removeBadge,
        });
        const dest = path.join(outDir, file);
        await fs.mkdir(path.dirname(dest), { recursive: true });
        await fs.writeFile(dest, html, "utf8");
        emit("page", { n, total: pages.length, file, ok: true });
      } catch (err) {
        emit("page", { n, total: pages.length, file: pageUrl, ok: false, error: err.message });
      }
    }
  } finally {
    await browser.close();
  }

  // 3. Download assets, then close the JS module graph.
  emit("phase", { phase: "assets", message: "Downloading assets…" });
  await assets.downloadAll();
  emit("phase", { phase: "modules", message: "Resolving module graph…" });
  await assets.resolveModuleGraph();

  // 4. Manifest.
  await fs.writeFile(
    path.join(outDir, "export-manifest.json"),
    JSON.stringify(
      { baseUrl, pages: pages.length, assets: assets.map.size, generatedAt: new Date().toISOString() },
      null,
      2
    ),
    "utf8"
  );

  const result = { baseUrl, pages: pages.length, assets: assets.map.size, outDir };
  emit("done", result);
  return result;
}
