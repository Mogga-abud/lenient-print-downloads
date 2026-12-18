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

// Port changed from 9000 → 9101 to bypass whatever is intercepting inbound
// TCP on 9000 on this machine. Override with API_PORT env var if needed.
const PORT = Number(process.env.API_PORT) || 9101;

export function startApiServer() {
  const port = PORT;

  const server = http.createServer((req, res) => {
    res.setHeader("Access-Control-Allow-Origin", "*");
    res.setHeader("Access-Control-Allow-Methods", "GET, POST, PUT, DELETE, OPTIONS");
    res.setHeader("Access-Control-Allow-Headers", "Content-Type");

    if (req.method === "OPTIONS") {
      res.writeHead(204);
      res.end();
      return;
    }

    const url = req.url || "/";
    const pathname = url.split("?")[0];

    // ---------- Dashboard UI ----------
    if (req.method === "GET" && (pathname === "/" || pathname === "/index.html")) {
      const filePath = path.join(process.cwd(), "public", "index.html");
      fs.readFile(filePath, "utf8", (err, html) => {
        if (err) {
          res.writeHead(404);
          res.end("Dashboard not found");
          return;
        }
        res.writeHead(200, { "Content-Type": "text/html" });
        res.end(html);
      });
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

    // ---------- Legacy /settings (keep for backward compat) ----------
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
          const type = body.type || "receipt";
          const station = body.station || undefined;
          const printerId = body.printerId || undefined;

          const target = resolvePrinter({ printerId, station });
          if (!target) {
            res.writeHead(503, { "Content-Type": "application/json" });
            res.end(
              JSON.stringify({
                error: "No printer configured for station: " + (station || "default"),
              })
            );
            return;
          }

          const job = PrintQueue.enqueue({
            type,
            printerIp: target.ip,
            printerPort: target.port,
            payload: body,
            maxAttempts: DEFAULT_MAX_ATTEMPTS,
            station,
            printerId,
          });

          res.writeHead(202, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ success: true, jobId: job.id }));
        } catch (e: any) {
          res.writeHead(400, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ error: "Invalid payload: " + e.message }));
        }
      });
      return;
    }

    // ---------- GET /status ----------
    if (req.method === "GET" && pathname === "/status") {
      const jobs = PrintQueue.getAllJobs();
      const settings = getSettings();
      const printers = getAllPrinters();
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify(
          {
            status: "online",
            printerIp: settings.printerIp,
            printers,
            jobs,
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
  });
}

// ------------------------------------------------------------------
// HELPERS
// ------------------------------------------------------------------

function readJsonBody(req: http.IncomingMessage, res: http.ServerResponse, cb: (body: any) => void) {
  let body = "";
  req.on("data", (chunk) => {
    body += chunk.toString();
  });
  req.on("end", () => {
    try {
      cb(JSON.parse(body || "{}"));
    } catch {
      res.writeHead(400, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "Invalid JSON" }));
    }
  });
}