import * as http from "node:http";
import * as fs from "node:fs";
import * as path from "node:path";
import { PrintQueue } from "../queue/printQueue.js";
import { logger } from "../monitoring/logger.js";
import { DEFAULT_MAX_ATTEMPTS } from "../queue/types.js";
import { getSettings, updatePrinterIp } from "../config/settings.js";

export function startApiServer() {
  const port = 9000;

  const server = http.createServer((req, res) => {
    res.setHeader("Access-Control-Allow-Origin", "*");
    res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
    res.setHeader("Access-Control-Allow-Headers", "Content-Type");

    if (req.method === "OPTIONS") {
      res.writeHead(204);
      res.end();
      return;
    }

    // Serve Dashboard UI
    if (req.method === "GET" && (req.url === "/" || req.url === "/index.html")) {
      const filePath = path.join(process.cwd(), "public", "index.html");
      fs.readFile(filePath, "utf8", (err, html) => {
        if (err) { res.writeHead(404); res.end("UI not found"); return; }
        res.writeHead(200, { "Content-Type": "text/html" });
        res.end(html);
      });
      return;
    }

    // New Route: Save Settings
    if (req.method === "POST" && req.url === "/settings") {
      let body = "";
      req.on("data", (chunk) => { body += chunk.toString(); });
      req.on("end", () => {
        try {
          const payload = JSON.parse(body);
          if (payload.printerIp) {
            updatePrinterIp(payload.printerIp);
            logger.info("api", "Printer IP updated to " + payload.printerIp);
            res.writeHead(200, { "Content-Type": "application/json" });
            res.end(JSON.stringify({ success: true }));
          } else {
            throw new Error("Missing printerIp");
          }
        } catch (e: any) {
          res.writeHead(400, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ error: "Invalid JSON or missing printerIp" }));
        }
      });
      return;
    }

    // POST /print
    if (req.method === "POST" && req.url === "/print") {
      let body = "";
      req.on("data", (chunk) => { body += chunk.toString(); });
      req.on("end", () => {
        try {
          const payload = JSON.parse(body);
          const settings = getSettings(); // Get latest IP

          const job = PrintQueue.enqueue({
            type: payload.type || "receipt",
            printerIp: settings.printerIp,
            printerPort: settings.printerPort,
            payload: payload,
            maxAttempts: DEFAULT_MAX_ATTEMPTS
          });

          res.writeHead(202, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ success: true, jobId: job.id }));
        } catch (e: any) {
          res.writeHead(400, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ error: "Invalid JSON payload" }));
        }
      });
      return;
    }

    // GET /status (Updated to include settings)
    if (req.method === "GET" && req.url === "/status") {
      const jobs = PrintQueue.getAllJobs();
      const settings = getSettings();
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ 
        status: "online", 
        printerIp: settings.printerIp,
        jobs 
      }, null, 2));
      return;
    }

    res.writeHead(404);
    res.end("Not Found");
  });

  server.listen(port, "0.0.0.0", () => {
    logger.info("api", "Local API listening on http://127.0.0.1:" + port);
  });
}
