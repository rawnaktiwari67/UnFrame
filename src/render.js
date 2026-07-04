import * as cheerio from "cheerio";
import {
  FRAMER_ASSET_HOSTS,
  STRIP_SCRIPT_PATTERNS,
  isHttpUrl,
  hostOf,
  sameSite,
  pageUrlToFile,
  relativeHref,
  log,
} from "./util.js";

/**
 * Render one page in the already-launched browser, wait for React hydration,
 * then serialize the *final* DOM. Returns the cleaned HTML plus the set of
 * asset URLs and internal page links discovered on the page.
 */
export async function renderPage(browser, pageUrl, { baseUrl, assets, pageFiles, removeBadge = true }) {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });

  // Capture EVERY asset the page actually fetches — including chunks pulled in
  // by runtime dynamic import()/fetch that never appear in the static HTML.
  // These are imported by relative specifier from already-saved modules, so
  // saving them at their mirrored path makes those imports resolve.
  page.on("response", (res) => {
    const u = res.url();
    if (res.status() >= 400) return;
    if (FRAMER_ASSET_HOSTS.some((h) => hostOf(u).endsWith(h))) {
      assets.register(u.split("#")[0]);
    }
  });

  try {
    await page.goto(pageUrl, { waitUntil: "networkidle", timeout: 45000 });
    // Give Framer Motion / hydration a beat to settle after network idle.
    await page.waitForTimeout(1200);

    // Trigger lazy content by scrolling to the bottom and back.
    await autoScroll(page);

    const rawHtml = await page.content();
    const thisFile = pageUrlToFile(pageUrl, baseUrl);
    const { html, assetUrls, links } = rewrite(rawHtml, pageUrl, {
      baseUrl,
      assets,
      pageFiles,
      thisFile,
      removeBadge,
    });
    return { file: thisFile, html, assetUrls, links };
  } finally {
    await page.close();
  }
}

async function autoScroll(page) {
  await page.evaluate(async () => {
    await new Promise((resolve) => {
      let total = 0;
      const step = 400;
      const timer = setInterval(() => {
        window.scrollBy(0, step);
        total += step;
        if (total >= document.body.scrollHeight) {
          clearInterval(timer);
          window.scrollTo(0, 0);
          resolve();
        }
      }, 80);
    });
  });
}

/**
 * Rewrite a rendered page:
 *   - strip Framer-only / analytics scripts
 *   - localize asset URLs (src, href, srcset, style url(), <link>)
 *   - rewrite internal page links to relative local .html paths
 */
function rewrite(rawHtml, pageUrl, { baseUrl, assets, pageFiles, thisFile, removeBadge = true }) {
  const $ = cheerio.load(rawHtml, { decodeEntities: false });
  const assetUrls = new Set();
  const links = new Set();

  // 0. Remove the "Made in Framer" badge. We both delete the element and inject
  //    a hide rule, because Framer's runtime can re-inject the badge after the
  //    static HTML loads — the CSS rule keeps it gone in that case too.
  if (removeBadge) {
    $("#__framer-badge-container, .__framer-badge, [id*='framer-badge']").remove();
    $("head").append(
      '<style id="__no-framer-badge">#__framer-badge-container,.__framer-badge,[id*="framer-badge"]{display:none!important}</style>'
    );
  }

  const abs = (v) => {
    try {
      return new URL(v, pageUrl).href;
    } catch {
      return null;
    }
  };
  const isAssetHost = (u) => FRAMER_ASSET_HOSTS.some((h) => hostOf(u).endsWith(h));

  // 1. Strip scripts that only work on Framer infra or are telemetry.
  $("script").each((_, el) => {
    const src = $(el).attr("src") || "";
    const inline = $(el).html() || "";
    const target = src || inline;
    if (STRIP_SCRIPT_PATTERNS.some((re) => re.test(target))) $(el).remove();
  });

  // 2. Localize <link href> (stylesheets, fonts, icons, preloads).
  $("link[href]").each((_, el) => {
    const rel = ($(el).attr("rel") || "").toLowerCase();
    if (rel.includes("canonical") || rel.includes("alternate")) return;
    localizeAttr($(el), "href");
  });

  // 3. Localize <script src>, <img src>, <source src>, <video>, <audio>.
  $("script[src], img[src], source[src], video[src], audio[src]").each((_, el) => {
    localizeAttr($(el), "src");
  });

  // 4. srcset (img/source) + imagesrcset (link rel=preload) — multiple URLs.
  $("img[srcset], source[srcset], link[imagesrcset]").each((_, el) => {
    const attr = $(el).attr("srcset") != null ? "srcset" : "imagesrcset";
    const val = $(el).attr(attr);
    if (!val) return;
    const out = val
      .split(",")
      .map((part) => {
        const [u, d] = part.trim().split(/\s+/, 2);
        const a = abs(u);
        if (a && isAssetHost(a)) {
          assetUrls.add(a);
          const local = assets.register(a);
          return [relativeHref(thisFile, local), d].filter(Boolean).join(" ");
        }
        return part.trim();
      })
      .join(", ");
    $(el).attr(attr, out);
  });

  // 5. inline style="...url(...)" and <style> blocks.
  $("[style]").each((_, el) => {
    const s = $(el).attr("style");
    const out = localizeCss(s);
    if (out !== s) $(el).attr("style", out);
  });
  $("style").each((_, el) => {
    const s = $(el).html() || "";
    const out = localizeCss(s);
    if (out !== s) $(el).html(out);
  });

  // 6. Internal <a href> -> relative local page path.
  $("a[href]").each((_, el) => {
    const href = $(el).attr("href");
    if (!href || href.startsWith("#") || href.startsWith("mailto:") || href.startsWith("tel:")) return;
    const a = abs(href);
    if (!a) return;
    if (sameSite(a, baseUrl)) {
      const targetFile = pageUrlToFile(a, baseUrl);
      links.add(a);
      pageFiles.add(targetFile);
      const hash = new URL(a).hash || "";
      $(el).attr("href", relativeHref(thisFile, targetFile) + hash);
    }
  });

  function localizeAttr($el, attr) {
    const v = $el.attr(attr);
    if (!v || v.startsWith("#") || v.startsWith("data:")) return;
    if (!isHttpUrl(abs(v))) return;
    const a = abs(v);
    if (a && isAssetHost(a)) {
      assetUrls.add(a);
      const local = assets.register(a);
      $el.attr(attr, relativeHref(thisFile, local));
    }
  }

  function localizeCss(css) {
    if (!css) return css;
    return css.replace(/url\((['"]?)([^'")]+)\1\)/gi, (m, q, u) => {
      // In-document SVG refs (gradients/filters/clip-paths) — never remote.
      // Decode first: Framer inlines percent-encoded SVG data-URIs whose
      // nested url(%23id) references would otherwise look like remote paths.
      const decoded = safeDecode(u).replace(/^["']|["']$/g, "");
      if (decoded.startsWith("#") || decoded.startsWith("data:")) return m;
      const a = abs(decoded);
      if (a && isAssetHost(a)) {
        assetUrls.add(a);
        const local = assets.register(a);
        return `url("${relativeHref(thisFile, local)}")`;
      }
      return m;
    });
  }

  return { html: "<!DOCTYPE html>\n" + $.html(), assetUrls, links };
}

function safeDecode(s) {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
}
