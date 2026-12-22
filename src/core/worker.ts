// src/core/worker.ts

import * as fs from "node:fs";
import * as path from "node:path";
import { PrintQueue } from "../queue/printQueue.js";
import { transmit } from "../printing/networkPrinter.js";
import { buildTestReceipt, buildPosReceipt } from "../printing/receiptPrinter.js";
import { buildKot, KotData } from "../printing/kotPrinter.js";
import { logger } from "../monitoring/logger.js";
import {
  resolvePrinter,
  PrinterEntry,
  charsPerLineForPaper,
} from "../printing/printerRegistry.js";
import { getSettings } from "../config/settings.js";
import {
  loadLogoRasterFromUrl,
  loadLogoRasterFile,
  LogoRaster,
} from "../printing/logo.js";

const POLL_INTERVAL_MS = 1000;

// Fallback logos (used only if payload has no businessLogoUrl, or the fetch fails).
let FALLBACK_58: LogoRaster | null = null;
let FALLBACK_80: LogoRaster | null = null;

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
    charsPerLine: charsPerLineForPaper(entry.paperWidth),
    station: entry.stations[0] || "both",
  };
}

async function preloadFallbackLogos(): Promise<void> {
  const candidates = [
    path.join(process.cwd(), "assets", "logo.png"),
    path.join(process.cwd(), "data", "logo.png"),
    path.join(process.cwd(), "public", "logo.png"),
  ];
  const logoPath = candidates.find((p) => fs.existsSync(p));
  if (!logoPath) {
    logger.info("worker", "No fallback logo file found — business logo URL will be used only");
    return;
  }
  try {
    FALLBACK_58 = await loadLogoRasterFile(logoPath, 384);
    FALLBACK_80 = await loadLogoRasterFile(logoPath, 576);
    logger.info("worker", `Fallback logo loaded from ${logoPath}`);
  } catch (e) {
    logger.warn("worker", "Failed to load fallback logo");
  }
}

async function resolveLogoForJob(
  entry: PrinterEntry,
  payload: any
): Promise<LogoRaster | null> {
  const targetWidth = entry.paperWidth === "58mm" ? 384 : 576;
  const url: string | undefined = payload?.businessLogoUrl;

  if (url && typeof url === "string" && url.startsWith("http")) {
    const fromUrl = await loadLogoRasterFromUrl(url, targetWidth);
    if (fromUrl) {
      logger.info("worker", `Business logo loaded from URL: ${url.slice(0, 80)}`);
      return fromUrl;
    }
    logger.warn("worker", `Failed to load business logo from URL: ${url.slice(0, 80)}`);
  }

  // Fallback to local static logo
  return entry.paperWidth === "58mm" ? FALLBACK_58 : FALLBACK_80;
}

export async function startWorker() {
  await preloadFallbackLogos();
  logger.info("worker", "Background print worker started.");

  setInterval(async () => {
    const job = PrintQueue.getNextPending();
    if (!job) return;

    logger.info("worker", "Processing job " + job.id + " (" + job.type + ")");
    PrintQueue.updateStatus(job.id, "processing");

    try {
      // ---- RAW path (cloud-relayed jobs) -------------------------------
      // A "raw" job already contains the exact bytes to send (base64 in
      // payload.raw). Skip printer resolution + ESC/POS formatting and
      // transmit directly to the job's printerIp:printerPort.
      if (job.type === "raw") {
        const base64 = job.payload?.raw;
        if (typeof base64 !== "string" || base64.length === 0) {
          throw new Error("raw job has no payload.raw base64 content");
        }
        const buffer = Buffer.from(base64, "base64");
        if (buffer.length === 0) {
          throw new Error("raw job decoded to empty buffer");
        }

        const settings = getSettings();
        const printer = {
          ip: job.printerIp,
          port: job.printerPort,
          timeoutMs: settings.printerTimeoutMs,
          name: "cloud-printer",
          paperWidthMm: 80,
          charsPerLine: 48,
          station: "cloud",
        };

        logger.info(
          "worker",
          `RAW job ${job.id} → ${job.printerIp}:${job.printerPort} (${buffer.length} bytes)`
        );

        const result = await transmit(printer as any, buffer);
        if (!result.connected || result.bytesWritten !== buffer.length) {
          throw new Error(
            "Transmission failed: " + (result.error || "unknown")
          );
        }

        PrintQueue.updateStatus(job.id, "completed");
        logger.info("worker", "RAW job " + job.id + " completed successfully.");
        return;
      }

      // ---- Existing local job paths ------------------------------------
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
      } else if (job.type === "receipt" || job.type === "bill") {
        const logo = await resolveLogoForJob(printerEntry, job.payload);
        const payload = logo
          ? { ...(job.payload as any), logoRaster: logo }
          : (job.payload as any);
        buffer = buildPosReceipt(printer as any, payload);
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