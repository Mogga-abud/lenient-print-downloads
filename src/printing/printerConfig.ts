import { getSettings } from "../config/settings.js";
import type { PrinterConfig } from "./printerCapabilities.js";

export type { PrinterConfig }; // <--- ADD THIS LINE

export function getDefaultPrinter(): PrinterConfig {
  const settings = getSettings(); // Fetch the latest settings dynamically

  return {
    ip: settings.printerIp,
    port: settings.printerPort,
    timeoutMs: settings.printerTimeoutMs,
    name: settings.printerName,
    paperWidthMm: settings.paperWidthMm,
    charsPerLine: settings.charsPerLine,
    station: "cashier", // Default station
  } as PrinterConfig;
}