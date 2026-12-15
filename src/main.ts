import { startWorker } from "./core/worker.js";
import { startApiServer } from "./api/server.js";
import { logger } from "./monitoring/logger.js";

async function main() {
  logger.info("main", "Starting Lenient Print Service v0.2");
  
  startWorker();
  startApiServer();

  logger.info("main", "Service running. Press Ctrl+C to stop.");
}

main().catch((err) => {
  logger.error("main", "Fatal error", err);
  process.exitCode = 1;
});
