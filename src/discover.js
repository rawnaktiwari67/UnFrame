import * as cheerio from "cheerio";
import { sameSite, isHttpUrl, log } from "./util.js";

/**
 * Discover pages to export. Strategy:
 *   1. Try /sitemap.xml (Framer publishes one) for a complete, fast list.
 *   2. Fall back to (or supplement with) a same-site link crawl from the home page.
 */
export async function discoverPages(baseUrl, { maxPages = 300 } = {}) {
  const found = new Set();

  // 1. sitemap.xml
  try {
    const res = await fetch(new URL("/sitemap.xml", baseUrl).href);
    if (res.ok) {
      const xml = await res.text();
      for (const m of xml.matchAll(/<loc>\s*([^<\s]+)\s*<\/loc>/gi)) {
        const loc = m[1].trim();
        if (isHttpUrl(loc) && sameSite(loc, baseUrl)) found.add(normalize(loc));
      }
      log(`sitemap.xml: ${found.size} urls`);
    }
  } catch {
    /* no sitemap — fall through to crawl */
  }

  // Always ensure the home page is in the set.
  found.add(normalize(baseUrl));

  // 2. BFS link crawl to fill gaps (cheap HTML fetch, not full render).
  const queue = [...found];
  const seen = new Set(found);
  while (queue.length && seen.size < maxPages) {
    const url = queue.shift();
    let html;
    try {
      const res = await fetch(url);
      if (!res.ok || !(res.headers.get("content-type") || "").includes("html")) continue;
      html = await res.text();
    } catch {
      continue;
    }
    const $ = cheerio.load(html);
    $("a[href]").each((_, el) => {
      const href = $(el).attr("href");
      if (!href || href.startsWith("#") || href.startsWith("mailto:")) return;
      let abs;
      try {
        abs = normalize(new URL(href, url).href);
      } catch {
        return;
      }
      if (sameSite(abs, baseUrl) && !seen.has(abs) && seen.size < maxPages) {
        seen.add(abs);
        found.add(abs);
        queue.push(abs);
      }
    });
  }

  return [...found].slice(0, maxPages);
}

/** Drop hash + trailing query noise; keep a canonical form. */
function normalize(u) {
  const url = new URL(u);
  url.hash = "";
  return url.href;
}
