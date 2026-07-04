#!/usr/bin/env node
import path from "node:path";
import { exportSite } from "./pipeline.js";
import { log } from "./util.js";

function parseArgs(argv) {
  const args = { maxPages: 300, out: null, url: null, removeBadge: true };
  const rest = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--out" || a === "-o") args.out = argv[++i];
    else if (a === "--max-pages" || a === "-m") args.maxPages = parseInt(argv[++i], 10);
    else if (a === "--keep-badge") args.removeBadge = false;
    else if (a === "--help" || a === "-h") args.help = true;
    else rest.push(a);
  }
  args.url = rest[0];
  return args;
}

const HELP = `
framer-export — export a published Framer site to static HTML

Usage:
  node src/export.js <url> [--out dir] [--max-pages N]

Options:
  -o, --out <dir>        output directory (default: ./export/<host>)
  -m, --max-pages <N>    cap number of pages (default: 300)
      --keep-badge       keep the "Made in Framer" badge (removed by default)
  -h, --help             show this help

Example:
  node src/export.js https://example.framer.website --out ./site
`;

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help || !args.url) {
    console.log(HELP);
    process.exit(args.url ? 0 : 1);
  }

  let outDir;
  try {
    const host = new URL(args.url).host;
    outDir = path.resolve(args.out || path.join("export", host));
  } catch {
    console.error(`Invalid URL: ${args.url}`);
    process.exit(1);
  }

  await exportSite({
    url: args.url,
    outDir,
    maxPages: args.maxPages,
    removeBadge: args.removeBadge,
    onProgress: (e) => {
      if (e.type === "start") log(`base: ${e.baseUrl}`), log(`out:  ${e.outDir}`);
      else if (e.type === "phase") log(e.message);
      else if (e.type === "discovered") log(`discovered ${e.total} page(s)`);
      else if (e.type === "page")
        log(`  [${e.n}/${e.total}] ${e.ok ? e.file : `FAILED ${e.file} — ${e.error}`}`);
      else if (e.type === "done") log(`done. ${e.pages} pages, ${e.assets} assets → ${e.outDir}`);
    },
  });
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
