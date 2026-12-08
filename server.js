import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";
import { scrapeForums } from "./src/scraper.js";
import { formatResults } from "./src/export.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.join(__dirname, "public");
const PORT = Number(process.env.PORT || 3737);
const HOST = process.env.HOST || "127.0.0.1";

const MIME_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
};

const jobs = new Map();
const MAX_JOBS_HISTORY = 20;

function pruneOldJobs() {
  if (jobs.size <= MAX_JOBS_HISTORY) return;
  for (const [id, job] of jobs.entries()) {
    if (job.status !== "running") {
      jobs.delete(id);
    }
    if (jobs.size <= MAX_JOBS_HISTORY) break;
  }
}

function sendJson(res, statusCode, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(body),
  });
  res.end(body);
}

function readJsonBody(req, limitBytes = 1024 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on("data", (chunk) => {
      size += chunk.length;
      if (size > limitBytes) {
        reject(new Error("Request body too large"));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      try {
        const raw = Buffer.concat(chunks).toString("utf8");
        resolve(raw ? JSON.parse(raw) : {});
      } catch {
        reject(new Error("Invalid JSON body"));
      }
    });
    req.on("error", reject);
  });
}

function broadcastEvent(job, event) {
  if (event.type === "error" || event.type === "fatal") {
    const hintText = event.hint ? ` | Hint: ${event.hint}` : "";
    console.error(`[job ${job.id.slice(0, 8)}] [${event.type.toUpperCase()}] ${event.message}${hintText}`);
  }
  job.events.push(event);
  if (job.events.length > 1000) {
    job.events.shift();
  }
  const payload = `data: ${JSON.stringify(event)}\n\n`;
  for (const clientRes of job.clients) {
    clientRes.write(payload);
  }
}

function serveStatic(reqPath, res) {
  const cleanPath = reqPath === "/" ? "/index.html" : reqPath;
  const resolved = path.resolve(PUBLIC_DIR, `.${cleanPath}`);
  if (!resolved.startsWith(PUBLIC_DIR + path.sep) && resolved !== path.join(PUBLIC_DIR, "index.html")) {
    sendJson(res, 403, { error: "Forbidden" });
    return;
  }

  fs.readFile(resolved, (err, data) => {
    if (err) {
      sendJson(res, 404, { error: "Not found" });
      return;
    }
    const ext = path.extname(resolved).toLowerCase();
    res.writeHead(200, { "Content-Type": MIME_TYPES[ext] || "application/octet-stream" });
    res.end(data);
  });
}

export function createServer() {
  return http.createServer(async (req, res) => {
    const reqUrl = new URL(req.url, `http://${req.headers.host || "localhost"}`);
    const pathname = reqUrl.pathname;

    if (req.method === "POST" && pathname === "/api/scrape") {
      let body;
      try {
        body = await readJsonBody(req);
      } catch (err) {
        sendJson(res, 400, { error: err.message });
        return;
      }

      const jobId = crypto.randomUUID();
      const controller = new AbortController();
      const job = {
        id: jobId,
        status: "running",
        controller,
        events: [],
        clients: new Set(),
        summary: null,
        error: null,
      };
      jobs.set(jobId, job);
      pruneOldJobs();

      // Launch scrape asynchronously
      scrapeForums({
        urls: body.urls,
        domains: body.domains,
        includeSubdomains: body.includeSubdomains !== false,
        includePlainTextUrls: body.includePlainTextUrls !== false,
        unwrapRedirects: body.unwrapRedirects !== false,
        discoverThreads: Boolean(body.discoverThreads),
        deepInspect: body.deepInspect !== false,
        maxPagesPerSeed: body.maxPagesPerSeed,
        maxThreads: body.maxThreads,
        maxGalleryPages: body.maxGalleryPages,
        maxGalleryItems: body.maxGalleryItems,
        delayMs: body.delayMs,
        cookie: body.cookie || "",
        userAgent: body.userAgent || "",
        signal: controller.signal,
        onEvent: (ev) => broadcastEvent(job, ev),
      })
        .then((summary) => {
          job.status = summary.aborted ? "aborted" : "completed";
          job.summary = summary;
          for (const client of job.clients) {
            client.end();
          }
          job.clients.clear();
        })
        .catch((err) => {
          job.status = "failed";
          job.error = err.message || String(err);
          const hint =
            "Verify that at least one valid http(s) forum URL and target domain are provided, then check the server console for details.";
          broadcastEvent(job, { type: "fatal", message: job.error, hint });
          for (const client of job.clients) {
            client.end();
          }
          job.clients.clear();
        });

      sendJson(res, 202, { jobId });
      return;
    }

    const streamMatch = pathname.match(/^\/api\/jobs\/([^/]+)\/stream$/);
    if (req.method === "GET" && streamMatch) {
      const job = jobs.get(streamMatch[1]);
      if (!job) {
        sendJson(res, 404, { error: "Job not found" });
        return;
      }

      res.writeHead(200, {
        "Content-Type": "text/event-stream; charset=utf-8",
        "Cache-Control": "no-cache, no-transform",
        Connection: "keep-alive",
      });

      for (const ev of job.events) {
        res.write(`data: ${JSON.stringify(ev)}\n\n`);
      }

      if (job.status !== "running") {
        res.end();
        return;
      }

      job.clients.add(res);
      req.on("close", () => {
        job.clients.delete(res);
      });
      return;
    }

    const cancelMatch = pathname.match(/^\/api\/jobs\/([^/]+)\/cancel$/);
    if (req.method === "POST" && cancelMatch) {
      const job = jobs.get(cancelMatch[1]);
      if (!job) {
        sendJson(res, 404, { error: "Job not found" });
        return;
      }
      if (job.status === "running") {
        job.controller.abort();
      }
      sendJson(res, 200, { ok: true, status: job.status });
      return;
    }

    const exportMatch = pathname.match(/^\/api\/jobs\/([^/]+)\/export$/);
    if (req.method === "GET" && exportMatch) {
      const job = jobs.get(exportMatch[1]);
      if (!job || !job.summary) {
        sendJson(res, 404, { error: "Job results not ready" });
        return;
      }
      const format = (reqUrl.searchParams.get("format") || "json").toLowerCase();
      const content = formatResults(job.summary, format);
      const contentTypes = {
        json: "application/json; charset=utf-8",
        csv: "text/csv; charset=utf-8",
        txt: "text/plain; charset=utf-8",
      };
      const safeExt = contentTypes[format] ? format : "json";
      res.writeHead(200, {
        "Content-Type": contentTypes[safeExt],
        "Content-Disposition": `attachment; filename="forumscraper-results.${safeExt}"`,
      });
      res.end(content);
      return;
    }

    if (req.method === "GET") {
      serveStatic(pathname, res);
      return;
    }

    sendJson(res, 405, { error: "Method not allowed" });
  });
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const server = createServer();
  server.listen(PORT, HOST, () => {
    console.log(`ForumScraper Web UI running at http://${HOST}:${PORT}`);
  });
}
