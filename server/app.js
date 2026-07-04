import express from "express";
import archiver from "archiver";
import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";
import { exportSite } from "../src/pipeline.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = process.env.PORT || 4599;
const WORK = path.join(os.tmpdir(), "hckframer-web");
await fsp.mkdir(WORK, { recursive: true });

/** In-memory job registry. jobId -> { status, events[], listeners:Set, result, error, dir, slug } */
const jobs = new Map();

const app = express();
app.use(express.json());

// CORS — allows a statically-hosted frontend (e.g. Vercel) to call this backend.
// Lock it down by setting CORS_ORIGIN to your frontend URL; defaults to "*".
app.use((req, res, next) => {
  res.header("Access-Control-Allow-Origin", process.env.CORS_ORIGIN || "*");
  res.header("Access-Control-Allow-Methods", "GET,POST,OPTIONS");
  res.header("Access-Control-Allow-Headers", "Content-Type");
  if (req.method === "OPTIONS") return res.sendStatus(204);
  next();
});

app.use(express.static(path.join(__dirname, "public")));

app.get("/healthz", (_req, res) => res.json({ ok: true }));

function pushEvent(job, event) {
  job.events.push(event);
  for (const res of job.listeners) sendSse(res, event);
}

function sendSse(res, event) {
  res.write(`data: ${JSON.stringify(event)}\n\n`);
}

function slugFromUrl(url) {
  try {
    return new URL(url).host.replace(/[^a-z0-9.-]/gi, "-") || "framer-site";
  } catch {
    return "framer-site";
  }
}

// --- Start an export job -----------------------------------------------------
app.post("/api/export", async (req, res) => {
  const { url, maxPages, keepBadge } = req.body || {};
  if (!url || !/^https?:\/\//i.test(url)) {
    return res.status(400).json({ error: "Provide a valid http(s) URL." });
  }

  const jobId = crypto.randomUUID();
  const slug = slugFromUrl(url);
  const dir = path.join(WORK, jobId, slug);
  const job = { status: "running", events: [], listeners: new Set(), result: null, error: null, dir, slug };
  jobs.set(jobId, job);

  res.json({ jobId });

  // Run the pipeline in the background, streaming progress into the job.
  exportSite({
    url,
    outDir: dir,
    maxPages: Math.min(Number(maxPages) || 300, 500),
    removeBadge: !keepBadge,
    onProgress: (e) => pushEvent(job, e),
  })
    .then((result) => {
      job.status = "done";
      job.result = result;
      pushEvent(job, { type: "ready", jobId, ...result });
    })
    .catch((err) => {
      job.status = "error";
      job.error = err.message;
      pushEvent(job, { type: "failed", error: err.message });
    });
});

// --- Live progress stream (SSE) ----------------------------------------------
app.get("/api/events/:jobId", (req, res) => {
  const job = jobs.get(req.params.jobId);
  if (!job) return res.status(404).end();

  res.writeHead(200, {
    "Content-Type": "text/event-stream",
    "Cache-Control": "no-cache",
    Connection: "keep-alive",
  });

  // Replay everything that already happened, then subscribe to new events.
  for (const e of job.events) sendSse(res, e);
  if (job.status === "done") sendSse(res, { type: "ready", jobId: req.params.jobId, ...job.result });
  if (job.status === "error") sendSse(res, { type: "failed", error: job.error });

  job.listeners.add(res);
  req.on("close", () => job.listeners.delete(res));
});

// --- Download the finished site as a zip --------------------------------------
app.get("/api/download/:jobId", (req, res) => {
  const job = jobs.get(req.params.jobId);
  if (!job || job.status !== "done") return res.status(404).send("Export not ready.");

  res.attachment(`${job.slug}.zip`);
  const archive = archiver("zip", { zlib: { level: 9 } });
  archive.on("error", (err) => {
    console.error("zip error", err);
    try {
      res.status(500).end();
    } catch {}
  });
  archive.pipe(res);
  archive.directory(job.dir, false);
  archive.finalize();
});

app.listen(PORT, () => {
  console.log(`\n  🔥 hck-framer web UI running at  http://localhost:${PORT}\n`);
});
