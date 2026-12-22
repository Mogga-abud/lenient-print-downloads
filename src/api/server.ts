// src/api/server.ts

import * as http from "node:http";
import * as fs from "node:fs";
import * as path from "node:path";
import { PrintQueue } from "../queue/printQueue.js";
import { logger } from "../monitoring/logger.js";
import { DEFAULT_MAX_ATTEMPTS } from "../queue/types.js";
import { getSettings, updatePrinterIp } from "../config/settings.js";
import {
  getAllPrinters,
  addPrinter,
  updatePrinter,
  deletePrinter,
  getPrinterById,
  resolvePrinter,
} from "../printing/printerRegistry.js";
import { checkTcpReachable } from "../printing/networkPrinter.js";
import { discoverPrintersOnLan } from "../printing/discovery.js";

// ------------------------------------------------------------------
// CORS — allowlist-based. No more wildcard `*`.
// ------------------------------------------------------------------
const ALLOWED_ORIGINS: string[] = (process.env.ALLOWED_ORIGINS || "")
  .split(",")
  .map((s) => s.trim())
  .filter(Boolean);

const FALLBACK_ORIGINS = [
  "http://localhost:8081",
  "http://127.0.0.1:8081",
  "http://localhost:9101",
  "http://127.0.0.1:9101",
];

const ORIGINS_TO_ALLOW = ALLOWED_ORIGINS.length > 0 ? ALLOWED_ORIGINS : FALLBACK_ORIGINS;

function setCorsHeaders(req: http.IncomingMessage, res: http.ServerResponse): void {
  const origin = req.headers.origin;
  if (origin && ORIGINS_TO_ALLOW.includes(origin)) {
    res.setHeader("Access-Control-Allow-Origin", origin);
    res.setHeader("Vary", "Origin");
  }
  res.setHeader("Access-Control-Allow-Methods", "GET, POST, PUT, DELETE, OPTIONS");
  res.setHeader(
    "Access-Control-Allow-Headers",
    "Content-Type, Authorization, X-Idempotency-Key"
  );
  res.setHeader("Access-Control-Max-Age", "600");
}

// ------------------------------------------------------------------
// STATIC ASSET HELPERS — safe file resolution under public/
// ------------------------------------------------------------------
const PUBLIC_DIR = () => path.join(process.cwd(), "public");
const ASSETS_DIR = () => path.join(PUBLIC_DIR(), "assets");

const MIME_TYPES: Record<string, string> = {
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".css": "text/css; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
  ".txt": "text/plain; charset=utf-8",
};

/**
 * Resolve a URL-relative path against the assets dir, refusing any
 * path that escapes assets (path traversal protection).
 */
function safeAssetPath(rel: string): string | null {
  try {
    const decoded = decodeURIComponent(rel);
    const base = ASSETS_DIR();
    const joined = path.resolve(base, "." + path.sep + decoded);
    const baseWithSep = base.endsWith(path.sep) ? base : base + path.sep;
    if (!joined.startsWith(baseWithSep) && joined !== base) return null;
    return joined;
  } catch {
    return null;
  }
}

function serveFile(
  res: http.ServerResponse,
  filePath: string,
  cacheSeconds = 3600
): boolean {
  try {
    const stat = fs.statSync(filePath);
    if (!stat.isFile()) return false;
    const ext = path.extname(filePath).toLowerCase();
    const type = MIME_TYPES[ext] || "application/octet-stream";
    res.writeHead(200, {
      "Content-Type": type,
      "Content-Length": stat.size,
      "Cache-Control": `public, max-age=${cacheSeconds}`,
    });
    fs.createReadStream(filePath).pipe(res);
    return true;
  } catch {
    return false;
  }
}

// ------------------------------------------------------------------
// INPUT VALIDATION — /print
// ------------------------------------------------------------------
function validatePrintBody(body: any): string | null {
  if (!body || typeof body !== "object") return "Body must be a JSON object";

  const type = body.type;
  if (!["receipt", "kot", "bill", "test"].includes(type)) {
    return `Invalid type: ${type}. Must be receipt, kot, bill, or test`;
  }

  const json = JSON.stringify(body);
  if (json.length > 256 * 1024) {
    return `Payload too large (${json.length} bytes, max 262144)`;
  }

  if (Array.isArray(body.items) && body.items.length > 500) {
    return `Too many items (${body.items.length}, max 500)`;
  }

  const stringFields = [
    "orderNumber",
    "tableLabel",
    "tableNumber",
    "cashierName",
    "waiterName",
    "customerName",
    "businessName",
    "notes",
    "station",
  ];
  for (const f of stringFields) {
    const v = body[f];
    if (typeof v === "string" && v.length > 500) {
      return `${f} too long (${v.length} chars, max 500)`;
    }
  }

  const numericFields = [
    "subtotal",
    "discount",
    "tax",
    "serviceCharge",
    "total",
    "amountPaid",
    "change",
  ];
  for (const nf of numericFields) {
    const v = body[nf];
    if (v !== undefined && v !== null) {
      if (typeof v !== "number" || !Number.isFinite(v)) {
        return `Invalid numeric field: ${nf}`;
      }
      if (Math.abs(v) > 1e12) {
        return `${nf} out of range`;
      }
    }
  }

  return null;
}

// ------------------------------------------------------------------
// DISK SPACE GUARD
// ------------------------------------------------------------------
function diskHasSpace(minFreeBytes: number = 50 * 1024 * 1024): boolean {
  try {
    const dataDir = path.join(process.cwd(), "data");
    if (!fs.existsSync(dataDir)) return true;
    const stat: any = (fs as any).statfsSync?.(dataDir);
    if (!stat) return true;
    const freeBytes = Number(stat.bavail) * Number(stat.bsize);
    return Number.isFinite(freeBytes) && freeBytes >= minFreeBytes;
  } catch {
    return true;
  }
}

// ------------------------------------------------------------------
// JSON BODY HELPER
// ------------------------------------------------------------------
function readJsonBody(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  cb: (body: any) => void
): void {
  let body = "";
  let aborted = false;
  const MAX_BODY_BYTES = 512 * 1024;

  req.on("data", (chunk) => {
    if (aborted) return;
    body += chunk.toString();
    if (body.length > MAX_BODY_BYTES) {
      aborted = true;
      res.writeHead(413, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "Request body too large" }));
      req.destroy();
    }
  });

  req.on("end", () => {
    if (aborted) return;
    try {
      cb(JSON.parse(body || "{}"));
    } catch {
      res.writeHead(400, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "Invalid JSON" }));
    }
  });
}

// ------------------------------------------------------------------
// SERVER
// ------------------------------------------------------------------
export function startApiServer() {
  const port = Number(process.env.API_PORT) || 9101;

  const server = http.createServer((req, res) => {
    setCorsHeaders(req, res);

    if (req.method === "OPTIONS") {
      res.writeHead(204);
      res.end();
      return;
    }

    const url = req.url || "/";
    const pathname = url.split("?")[0];

    // ---------- Static assets: /assets/* ----------
    // Serves images, icons, CSS, fonts from public/assets/.
    // Prevents the previous 404 when the dashboard references the logo.
    if (req.method === "GET" && pathname.startsWith("/assets/")) {
      const rel = pathname.slice("/assets/".length);
      const filePath = safeAssetPath(rel);
      if (filePath && serveFile(res, filePath)) return;
      res.writeHead(404, { "Content-Type": "text/plain" });
      res.end("Asset not found");
      return;
    }

    // ---------- Favicon fallback ----------
    if (req.method === "GET" && pathname === "/favicon.ico") {
      // Prefer the PNG icon in assets/ so browsers still show a tab icon
      const icon = path.join(ASSETS_DIR(), "lenient-print-icon.png");
      if (serveFile(res, icon, 86400)) return;
      res.writeHead(204);
      res.end();
      return;
    }

    // ---------- Dashboard UI ----------
    if (req.method === "GET" && (pathname === "/" || pathname === "/index.html")) {
      const filePath = path.join(PUBLIC_DIR(), "index.html");
      fs.readFile(filePath, "utf8", (err, html) => {
        if (err) {
          res.writeHead(404);
          res.end("Dashboard not found");
          return;
        }
        res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
        res.end(html);
      });
      return;
    }

    // ---------- GET /health ----------
    if (req.method === "GET" && pathname === "/health") {
      const counts = PrintQueue.queueSize();
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          ok: true,
          uptime: Math.floor(process.uptime()),
          queue: counts,
        })
      );
      return;
    }

    // ---------- GET /printers ----------
    if (req.method === "GET" && pathname === "/printers") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ printers: getAllPrinters() }, null, 2));
      return;
    }

    // ---------- POST /printers ----------
    if (req.method === "POST" && pathname === "/printers") {
      readJsonBody(req, res, (body) => {
        try {
          const printer = addPrinter({
            name: body.name || "Unnamed Printer",
            ip: body.ip || "192.168.100.200",
            port: Number(body.port) || 9100,
            paperWidth: body.paperWidth === "58mm" ? "58mm" : "80mm",
            stations: Array.isArray(body.stations) ? body.stations : ["cashier"],
            enabled: body.enabled !== false,
            isDefault: !!body.isDefault,
          });
          res.writeHead(201, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ success: true, printer }, null, 2));
        } catch (e: any) {
          res.writeHead(400, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ error: e.message }));
        }
      });
      return;
    }

    // ---------- PUT /printers/:id ----------
    const printerMatch = pathname.match(/^\/printers\/([^/]+)$/);
    if (req.method === "PUT" && printerMatch) {
      const id = decodeURIComponent(printerMatch[1]);
      readJsonBody(req, res, (body) => {
        try {
          const updated = updatePrinter(id, {
            name: body.name,
            ip: body.ip,
            port: body.port !== undefined ? Number(body.port) : undefined,
            paperWidth: body.paperWidth,
            stations: body.stations,
            enabled: body.enabled,
            isDefault: body.isDefault,
          });
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ success: true, printer: updated }, null, 2));
        } catch (e: any) {
          res.writeHead(400, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ error: e.message }));
        }
      });
      return;
    }

    // ---------- DELETE /printers/:id ----------
    if (req.method === "DELETE" && printerMatch) {
      const id = decodeURIComponent(printerMatch[1]);
      try {
        deletePrinter(id);
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ success: true }));
      } catch (e: any) {
        res.writeHead(400, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: e.message }));
      }
      return;
    }

    // ---------- POST /printers/:id/test ----------
    const testMatch = pathname.match(/^\/printers\/([^/]+)\/test$/);
    if (req.method === "POST" && testMatch) {
      const id = decodeURIComponent(testMatch[1]);
      (async () => {
        const printer = getPrinterById(id);
        if (!printer) {
          res.writeHead(404, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ error: "Printer not found" }));
          return;
        }
        try {
          const reachable = await checkTcpReachable(printer.ip, printer.port, 5000);
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(
            JSON.stringify({
              success: reachable,
              reachable,
              printer: { id: printer.id, ip: printer.ip, port: printer.port },
            })
          );
        } catch (e: any) {
          res.writeHead(500, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ success: false, error: e.message }));
        }
      })();
      return;
    }

    // ---------- POST /printers/discover ----------
    if (req.method === "POST" && pathname === "/printers/discover") {
      readJsonBody(req, res, (body) => {
        (async () => {
          try {
            const opts: any = {};
            if (typeof body?.subnet === "string" && body.subnet.length > 0) {
              opts.subnetOverride = body.subnet;
            }
            if (body?.port !== undefined) {
              const p = Number(body.port);
              if (Number.isFinite(p) && p > 0 && p < 65536) opts.port = p;
            }
            if (body?.timeoutMs !== undefined) {
              const t = Number(body.timeoutMs);
              if (Number.isFinite(t) && t >= 50 && t <= 5000) opts.timeoutMs = t;
            }

            const result = await discoverPrintersOnLan(opts);

            const knownIps = new Set(getAllPrinters().map((p) => p.ip));
            const newCandidates = result.candidates.filter((c) => !knownIps.has(c.ip));
            const alreadyKnown = result.candidates.filter((c) => knownIps.has(c.ip));

            res.writeHead(200, { "Content-Type": "application/json" });
            res.end(
              JSON.stringify({
                success: true,
                scannedSubnets: result.scannedSubnets,
                durationMs: result.durationMs,
                candidates: newCandidates,
                alreadyKnown,
              })
            );
          } catch (e: any) {
            logger.error("discovery", "Printer discovery failed", e);
            res.writeHead(500, { "Content-Type": "application/json" });
            res.end(JSON.stringify({ success: false, error: e.message }));
          }
        })();
      });
      return;
    }

    // ---------- Legacy /settings ----------
    if (req.method === "POST" && pathname === "/settings") {
      readJsonBody(req, res, (body) => {
        try {
          if (body.printerIp) {
            updatePrinterIp(body.printerIp);
            res.writeHead(200, { "Content-Type": "application/json" });
            res.end(JSON.stringify({ success: true }));
          } else {
            throw new Error("Missing printerIp");
          }
        } catch (e: any) {
          res.writeHead(400, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ error: e.message }));
        }
      });
      return;
    }

    // ---------- POST /print ----------
    if (req.method === "POST" && pathname === "/print") {
      readJsonBody(req, res, (body) => {
        try {
          const validationError = validatePrintBody(body);
          if (validationError) {
            res.writeHead(400, { "Content-Type": "application/json" });
            res.end(JSON.stringify({ error: validationError }));
            return;
          }

          if (!diskHasSpace()) {
            res.writeHead(503, { "Content-Type": "application/json" });
            res.end(
              JSON.stringify({
                error: "Bridge disk is nearly full. Free some space and retry.",
              })
            );
            return;
          }

          const type = body.type || "receipt";
          const station = body.station || undefined;
          const printerId = body.printerId || undefined;

          const target = resolvePrinter({ printerId, station });
          if (!target) {
            res.writeHead(503, { "Content-Type": "application/json" });
            res.end(
              JSON.stringify({
                error:
                  "No printer configured for station: " + (station || "default"),
              })
            );
            return;
          }

          const headerIdempotency = req.headers["x-idempotency-key"];
          const idempotencyKey = Array.isArray(headerIdempotency)
            ? headerIdempotency[0]
            : headerIdempotency || undefined;

          const job = PrintQueue.enqueue({
            type,
            printerIp: target.ip,
            printerPort: target.port,
            payload: body,
            maxAttempts: DEFAULT_MAX_ATTEMPTS,
            station,
            printerId,
            idempotencyKey,
          });

          res.writeHead(202, {
            "Content-Type": "application/json",
            "X-Job-Id": job.id,
          });
          res.end(JSON.stringify({ success: true, jobId: job.id }));
        } catch (e: any) {
          res.writeHead(400, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ error: "Invalid payload: " + e.message }));
        }
      });
      return;
    }

    // ---------- POST /jobs/:id/cancel ----------
    const cancelMatch = pathname.match(/^\/jobs\/([^/]+)\/cancel$/);
    if (req.method === "POST" && cancelMatch) {
      const id = decodeURIComponent(cancelMatch[1]);
      try {
        const job = PrintQueue.cancel(id);
        if (!job) {
          res.writeHead(404, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ error: "Job not found" }));
          return;
        }
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ success: true, job }));
      } catch (e: any) {
        res.writeHead(400, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: e.message }));
      }
      return;
    }

    // ---------- POST /jobs/:id/retry ----------
    const retryMatch = pathname.match(/^\/jobs\/([^/]+)\/retry$/);
    if (req.method === "POST" && retryMatch) {
      const id = decodeURIComponent(retryMatch[1]);
      try {
        const job = PrintQueue.retry(id);
        if (!job) {
          res.writeHead(404, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ error: "Job not found" }));
          return;
        }
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ success: true, job }));
      } catch (e: any) {
        res.writeHead(400, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: e.message }));
      }
      return;
    }

    // ---------- GET /status ----------
    if (req.method === "GET" && pathname === "/status") {
      const jobs = PrintQueue.getAllJobs();
      const settings = getSettings();
      const printers = getAllPrinters();
      const counts = PrintQueue.queueSize();
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify(
          {
            status: "online",
            printerIp: settings.printerIp,
            printers,
            jobs,
            queueCounts: counts,
          },
          null,
          2
        )
      );
      return;
    }

    // ---------- 404 ----------
    res.writeHead(404);
    res.end("Not Found");
  });

  server.listen(port, "0.0.0.0", () => {
    logger.info("api", "Local API listening on http://0.0.0.0:" + port);
    if (ALLOWED_ORIGINS.length === 0) {
      logger.warn(
        "api",
        "ALLOWED_ORIGINS not set — CORS is limited to localhost origins. " +
          "Set ALLOWED_ORIGINS in .env to allow other origins (e.g. your POS domain)."
      );
    } else {
      logger.info("api", "CORS allowlist: " + ALLOWED_ORIGINS.join(", "));
    }
  });
}