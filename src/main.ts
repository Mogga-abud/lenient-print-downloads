// src/main.ts

import * as path from "node:path";
import dotenv from "dotenv";

// `__dirname` is available in CommonJS modules (which is what this project
// compiles to). No import.meta.url needed — just use the global directly.
//
// `dist/main.js` → `__dirname` = `E:\dev\lenient-print-service\dist`
// → `..` → project root
// → `.env` → `E:\dev\lenient-print-service\.env`
const PROJECT_ROOT = path.resolve(__dirname, "..");
const ENV_PATH = path.join(PROJECT_ROOT, ".env");

const envResult = dotenv.config({ path: ENV_PATH });

if (envResult.error) {
  console.error("[BOOT] Failed to load .env:", envResult.error.message);
  console.error("[BOOT] Looked at:", ENV_PATH);
  console.error("[BOOT] cwd was:", process.cwd());
  console.error("[BOOT] Env vars may be missing — using defaults");
} else {
  console.log("[BOOT] dotenv loaded from:", ENV_PATH);
  console.log("[BOOT] ALLOWED_ORIGINS =", process.env.ALLOWED_ORIGINS || "(not set)");
  console.log("[BOOT] PRINTER_IP =", process.env.PRINTER_IP || "(not set)");
  console.log("[BOOT] CLOUD_MODE =", process.env.CLOUD_MODE || "(not set)");
  console.log("[BOOT] CLOUD_WS_URL =", process.env.CLOUD_WS_URL || "(not set)");
  console.log(
    "[BOOT] CLOUD_DEVICE_JWT =",
    process.env.CLOUD_DEVICE_JWT ? `(set, ${process.env.CLOUD_DEVICE_JWT.length} chars)` : "(not set)"
  );
  console.log("[BOOT] cwd =", process.cwd());
}

// Dynamic imports after dotenv.config() — so the modules that read
// process.env at load time (server.js reads ALLOWED_ORIGINS, cloudClient.js
// reads CLOUD_MODE/CLOUD_WS_URL/CLOUD_DEVICE_JWT) see the populated values.
async function main() {
  const { startWorker } = await import("./core/worker.js");
  const { startApiServer } = await import("./api/server.js");
  const { startCloudClient } = await import("./cloud/cloudClient.js");
  const { logger } = await import("./monitoring/logger.js");

  logger.info("main", "Starting Lenient Print Service v0.2");

  startWorker();
  startApiServer();
  startCloudClient();  // no-op if CLOUD_MODE !== "enabled"

  logger.info("main", "Service running. Press Ctrl+C to stop.");
}

main().catch((err) => {
  console.error("[BOOT] Fatal error in main:", err);
  process.exitCode = 1;
});

// Process-level error handlers
process.on("unhandledRejection", (reason) => {
  console.error("[BOOT] Unhandled promise rejection:", reason);
});

process.on("uncaughtException", (err) => {
  console.error("[BOOT] Uncaught exception — exiting so the service can restart:", err);
  process.exit(1);
});