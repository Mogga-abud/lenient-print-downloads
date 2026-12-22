// src/printing/printerConfig.ts
import { getSettings } from "../config/settings.js";
import type { PrinterConfig } from "./printerCapabilities.js";

export type { PrinterConfig };

/** Canonical column widths per ESC/POS paper size (Font A). */
export const CHARS_58MM = 32;
export const CHARS_80MM = 48;

/**
 * Normalize charsPerLine for a given paper width.
 * Rongta 80mm = 48 columns (Font A). 58mm = 32 columns.
 */
export function charsPerLineForPaper(paperWidthMm: number): number {
  return paperWidthMm >= 75 ? CHARS_80MM : CHARS_58MM;
}

export function getDefaultPrinter(): PrinterConfig {
  const settings = getSettings(); // Fetch the latest settings dynamically

  const paperWidthMm = Number(settings.paperWidthMm) || 80;
  const charsPerLine =
    Number(settings.charsPerLine) === CHARS_80MM ||
    Number(settings.charsPerLine) === CHARS_58MM
      ? Number(settings.charsPerLine)
      : charsPerLineForPaper(paperWidthMm);

  return {
    ip: settings.printerIp,
    port: settings.printerPort,
    timeoutMs: settings.printerTimeoutMs,
    name: settings.printerName,
    paperWidthMm,
    charsPerLine,
    station: "cashier", // Default station
  } as PrinterConfig;
}