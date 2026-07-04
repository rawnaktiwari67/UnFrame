import fs from "node:fs/promises";
import path from "node:path";
import { assetUrlToLocal, hostOf, FRAMER_ASSET_HOSTS, log } from "./util.js";

/**
 * Downloads assets once, keeps a URL -> local-path map, and can persist them.
 * Assets are fetched with plain HTTP (they're public CDN files); the headless
 * browser is only needed for HTML rendering, not asset bytes.
 */
export class AssetStore {
  constructor(outDir) {
    this.outDir = outDir;
    this.map = new Map(); // absoluteUrl -> repo-relative local path
    this.failed = new Set();
  }

  /** Register a URL, returning the local path it will live at (no download yet). */
  register(absUrl) {
    if (this.map.has(absUrl)) return this.map.get(absUrl);
    const local = assetUrlToLocal(absUrl);
    this.map.set(absUrl, local);
    return local;
  }

  /** Download everything registered that isn't on disk yet. */
  async downloadAll({ concurrency = 8 } = {}) {
    const entries = [...this.map.entries()];
    let i = 0;
    const workers = Array.from({ length: concurrency }, async () => {
      while (i < entries.length) {
        const [url, local] = entries[i++];
        await this.#download(url, local);
      }
    });
    await Promise.all(workers);
    log(`assets: ${this.map.size - this.failed.size} saved, ${this.failed.size} failed`);
  }

  /**
   * Close the JS module graph: scan every downloaded .mjs/.js for import
   * specifiers and recursively fetch any referenced chunk we don't yet have.
   * Framer lazy-loads chunks via dynamic import() that a single render may
   * never trigger — this guarantees they're present so imports resolve offline.
   */
  async resolveModuleGraph() {
    const isModule = (u) => /\.m?js$/i.test(u.split(/[?#]/)[0]);
    const queue = [...this.map.keys()].filter(isModule);
    const scanned = new Set();
    let added = 0;

    while (queue.length) {
      const url = queue.shift();
      if (scanned.has(url)) continue;
      scanned.add(url);
      const local = this.map.get(url);
      if (!local || this.failed.has(url)) continue;

      let code;
      try {
        code = await fs.readFile(path.join(this.outDir, local), "utf8");
      } catch {
        continue;
      }

      // Match relative/absolute JS specifiers in any quote style, including the
      // backtick template literals Framer uses for dynamic import():
      //   import"./x.mjs"  from'/a/b.js'  import(`./chunk.mjs`)
      const re = /["'`]((?:\.{1,2}\/|\/)[^"'`]+?\.m?js)(?:\?[^"'`]*)?["'`]/g;
      for (const m of code.matchAll(re)) {
        let abs;
        try {
          abs = new URL(m[1], url).href.split(/[?#]/)[0];
        } catch {
          continue;
        }
        if (!FRAMER_ASSET_HOSTS.some((h) => hostOf(abs).endsWith(h))) continue;
        if (this.map.has(abs)) continue;
        const loc = this.register(abs);
        await this.#download(abs, loc);
        if (!this.failed.has(abs)) {
          queue.push(abs);
          added++;
        }
      }
    }
    log(`module graph: +${added} chunk(s) resolved`);
  }

  async #download(url, local) {
    const dest = path.join(this.outDir, local);
    try {
      await fs.access(dest);
      return; // already downloaded
    } catch {
      /* need to fetch */
    }
    try {
      const res = await fetch(url);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const buf = Buffer.from(await res.arrayBuffer());
      await fs.mkdir(path.dirname(dest), { recursive: true });
      await fs.writeFile(dest, buf);
    } catch (err) {
      this.failed.add(url);
      log(`  ! asset failed ${url} (${err.message})`);
    }
  }
}
