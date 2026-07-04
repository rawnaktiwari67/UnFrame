import path from "node:path";
import crypto from "node:crypto";

/** Framer CDN / asset hosts whose URLs we want to localize. */
export const FRAMER_ASSET_HOSTS = [
  "framerusercontent.com",
  "framer.com",
  "framer.app",
  "app.framerstatic.com",
  "events.framer.com",
];

/** Scripts/links we strip because they only work on Framer's infra or phone home. */
export const STRIP_SCRIPT_PATTERNS = [
  /framer\.com\/events/i,
  /googletagmanager\.com/i,
  /google-analytics\.com/i,
  /\/__framer__/i,
  /editor\.framer\.com/i,
];

export function isHttpUrl(u) {
  return typeof u === "string" && /^https?:\/\//i.test(u);
}

export function hostOf(u) {
  try {
    return new URL(u).host;
  } catch {
    return "";
  }
}

/** Same registrable site? Used to decide which links to keep crawling. */
export function sameSite(a, b) {
  return hostOf(a).replace(/^www\./, "") === hostOf(b).replace(/^www\./, "");
}

/**
 * Map a page URL to a local file path, preserving directory structure.
 *   https://site.com/         -> index.html
 *   https://site.com/about    -> about/index.html
 *   https://site.com/blog/x/  -> blog/x/index.html
 */
export function pageUrlToFile(pageUrl, baseUrl) {
  const u = new URL(pageUrl);
  let p = u.pathname;
  if (p.endsWith("/")) p += "index.html";
  else if (!path.extname(p)) p += "/index.html";
  return p.replace(/^\/+/, "");
}

/**
 * Map an asset URL to a local path that mirrors the CDN host + pathname, so
 * that relative `import` specifiers inside Framer's .mjs bundles keep resolving
 * (renaming/flattening would break intra-module imports).
 */
export function assetUrlToLocal(assetUrl) {
  const u = new URL(assetUrl);
  let rel = decodeURIComponent(u.pathname).replace(/^\/+/, "");
  if (!rel || rel.endsWith("/")) {
    const hash = crypto.createHash("sha1").update(assetUrl).digest("hex").slice(0, 8);
    rel = path.posix.join(rel, `asset.${hash}`);
  }
  // Sanitize each segment but preserve directory structure and filenames so
  // that relative `import` specifiers inside Framer's .mjs bundles resolve.
  const safe = rel
    .split("/")
    .map((seg) => seg.replace(/[<>:"\\|?*]/g, "_"))
    .join("/");
  return path.posix.join("assets", u.host, safe);
}

/** Relative href from one local file to another (both repo-relative, posix). */
export function relativeHref(fromFile, toFile) {
  const rel = path.posix.relative(path.posix.dirname("/" + fromFile), "/" + toFile);
  return rel || path.posix.basename(toFile);
}

export function log(...args) {
  console.log("[framer-export]", ...args);
}
