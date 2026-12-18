// src/core/worker.ts

import { PrintQueue } from "../queue/printQueue.js";
import { transmit } from "../printing/networkPrinter.js";
import { buildTestReceipt, buildPosReceipt } from "../printing/receiptPrinter.js";
import { buildKot, KotData } from "../printing/kotPrinter.js";
import { logger } from "../monitoring/logger.js";
import { resolvePrinter, PrinterEntry } from "../printing/printerRegistry.js";
import { getSettings } from "../config/settings.js";

const POLL_INTERVAL_MS = 1000;

function computeBackoffMs(attempts: number): number {
  const seconds = Math.min(2 ** attempts, 60);
  return seconds * 1000;
}

function toPrinterConfig(entry: PrinterEntry) {
  const settings = getSettings();
  return {
    ip: entry.ip,
    port: entry.port,
    timeoutMs: settings.printerTimeoutMs,
    name: entry.name,
    paperWidthMm: entry.paperWidth === "58mm" ? 58 : 80,
    charsPerLine: entry.paperWidth === "58mm" ? 32 : 48,
    station: entry.stations[0] || "both",
  };
}

export async function startWorker() {
  logger.info("worker", "Background print worker started.");

  setInterval(async () => {
    const job = PrintQueue.getNextPending();
    if (!job) return;

    logger.info("worker", "Processing job " + job.id + " (" + job.type + ")");
    PrintQueue.updateStatus(job.id, "processing");

    try {
      // Resolve printer for this job
      const printerEntry = resolvePrinter({
        printerId: job.printerId,
        station: job.station,
      });

      if (!printerEntry) {
        throw new Error(
          "No printer available for station: " + (job.station || "default")
        );
      }

      logger.info(
        "worker",
        `Routing job ${job.id} → ${printerEntry.name} (${printerEntry.ip}:${printerEntry.port})`
      );

      const printer = toPrinterConfig(printerEntry);

      let buffer: Buffer;

      if (job.type === "test") {
        buffer = buildTestReceipt(printer as any, { connectionSuccess: true });
      } else if (job.type === "kot") {
        buffer = buildKot(printer as any, job.payload as KotData);
      } else if (job.type === "receipt") {
        buffer = buildPosReceipt(printer as any, job.payload as any);
      } else if (job.type === "bill") {
        buffer = buildPosReceipt(printer as any, job.payload as any);
      } else {
        throw new Error("Unknown job type: " + job.type);
      }

      const result = await transmit(printer as any, buffer);
      if (!result.connected || result.bytesWritten !== buffer.length) {
        throw new Error("Transmission failed: " + (result.error || "unknown"));
      }

      PrintQueue.updateStatus(job.id, "completed");
      logger.info("worker", "Job " + job.id + " completed successfully.");

    } catch (err: any) {
      const message: string = err?.message ?? String(err);
      logger.error("worker", "Job " + job.id + " failed: " + message);

      const currentAttempts = job.attempts + 1;
      const willRetry = currentAttempts < job.maxAttempts;

      if (willRetry) {
        const backoffMs = computeBackoffMs(currentAttempts);
        const nextAt = new Date(Date.now() + backoffMs).toISOString();
        logger.info(
          "worker",
          "Scheduling retry " +
            (currentAttempts + 1) +
            "/" +
            job.maxAttempts +
            " for job " +
            job.id +
            " in " +
            Math.round(backoffMs / 1000) +
            "s"
        );
        PrintQueue.updateStatus(job.id, "failed", message, nextAt);
      } else {
        logger.error(
          "worker",
          "Job " +
            job.id +
            " exhausted all " +
            job.maxAttempts +
            " attempts; marking permanently failed."
        );
        PrintQueue.updateStatus(job.id, "failed", message);
      }
    }
  }, POLL_INTERVAL_MS);
}