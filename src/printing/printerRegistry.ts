// src/printing/printerRegistry.ts
//
// Printer registry — manages multiple printers and routes jobs by station.
//
// Storage: data/printers.json
// Seed: if file missing, create from .env (legacy single-printer mode).
//
// A printer entry:
// {
//   id: "kitchen",              // unique key
//   name: "Kitchen Printer",    // display name
//   ip: "192.168.100.201",
//   port: 9100,
//   paperWidth: "58mm" | "80mm",
//   stations: ["kitchen"],      // stations this printer handles
//   enabled: true,
//   isDefault: false            // fallback if no station matches
// }

import * as fs from "node:fs";
import * as path from "node:path";
import { logger } from "../monitoring/logger.js";
import { getSettings } from "../config/settings.js";
import type { PrinterConfig } from "./printerCapabilities.js";

export interface PrinterEntry {
  id: string;
  name: string;
  ip: string;
  port: number;
  paperWidth: "58mm" | "80mm";
  stations: string[];
  enabled: boolean;
  isDefault: boolean;
}

export interface PrinterRegistryData {
  printers: PrinterEntry[];
  version: number;
}

const REGISTRY_FILE = path.join(process.cwd(), "data", "printers.json");
const REGISTRY_VERSION = 1;

// ------------------------------------------------------------------
// PAPER WIDTH → CHARS PER LINE
// ------------------------------------------------------------------

export const CHARS_58MM = 32;
export const CHARS_80MM = 48;

/** Canonical ESC/POS Font A column width for the paper. */
export function charsPerLineForPaper(pw: "58mm" | "80mm" | number): number {
  if (typeof pw === "number") return pw >= 75 ? CHARS_80MM : CHARS_58MM;
  return pw === "80mm" ? CHARS_80MM : CHARS_58MM;
}

/** Convert a registry entry into the PrinterConfig used by the ESC/POS printer. */
export function entryToPrinterConfig(entry: PrinterEntry): PrinterConfig {
  const settings = getSettings();
  const charsPerLine = charsPerLineForPaper(entry.paperWidth);
  return {
    ip: entry.ip,
    port: entry.port,
    timeoutMs: settings.printerTimeoutMs,
    name: entry.name,
    paperWidthMm: entry.paperWidth === "80mm" ? 80 : 58,
    charsPerLine,
    station: (entry.stations[0] as any) || "cashier",
  } as PrinterConfig;
}

// ------------------------------------------------------------------
// LOAD / SAVE
// ------------------------------------------------------------------

export function loadRegistry(): PrinterRegistryData {
  try {
    if (!fs.existsSync(REGISTRY_FILE)) {
      const seeded = seedFromEnv();
      saveRegistry(seeded);
      logger.info("registry", "Created printers.json from .env (legacy mode)");
      return seeded;
    }
    const raw = fs.readFileSync(REGISTRY_FILE, "utf-8");
    const data = JSON.parse(raw) as PrinterRegistryData;
    if (!Array.isArray(data.printers)) {
      throw new Error("Invalid printers.json structure");
    }
    return data;
  } catch (e) {
    logger.error("registry", "Failed to load printers.json — seeding from .env", e);
    const seeded = seedFromEnv();
    saveRegistry(seeded);
    return seeded;
  }
}

export function saveRegistry(data: PrinterRegistryData): void {
  try {
    const dir = path.dirname(REGISTRY_FILE);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(REGISTRY_FILE, JSON.stringify(data, null, 2), "utf-8");
  } catch (e) {
    logger.error("registry", "Failed to save printers.json", e);
  }
}

// ------------------------------------------------------------------
// SEED FROM LEGACY .env (single printer)
// ------------------------------------------------------------------

function seedFromEnv(): PrinterRegistryData {
  const settings = getSettings();
  const legacyPrinter: PrinterEntry = {
    id: "default",
    name: "Default Printer",
    ip: settings.printerIp,
    port: settings.printerPort,
    paperWidth: settings.paperWidthMm === 58 ? "58mm" : "80mm",
    stations: ["kitchen", "bar", "reception", "cashier", "both"],
    enabled: true,
    isDefault: true,
  };
  return {
    version: REGISTRY_VERSION,
    printers: [legacyPrinter],
  };
}

// ------------------------------------------------------------------
// RESOLVE PRINTER FOR A JOB
// ------------------------------------------------------------------

/**
 * Resolve which printer should handle a job.
 *
 * Priority:
 *  1. If job.printerId is set → use that printer (if enabled)
 *  2. If job.station is set → first enabled printer with that station
 *  3. First enabled printer marked isDefault
 *  4. First enabled printer
 *  5. null (no printers available)
 */
export function resolvePrinter(opts: {
  printerId?: string;
  station?: string;
}): PrinterEntry | null {
  const data = loadRegistry();
  const enabled = data.printers.filter((p) => p.enabled);

  if (enabled.length === 0) {
    logger.warn("registry", "No enabled printers — cannot route job");
    return null;
  }

  // 1. Explicit printerId
  if (opts.printerId) {
    const byId = enabled.find((p) => p.id === opts.printerId);
    if (byId) return byId;
    logger.warn("registry", `printerId "${opts.printerId}" not found or disabled — falling back`);
  }

  // 2. Station match
  if (opts.station) {
    const stationLower = opts.station.toLowerCase();
    const byStation = enabled.find((p) =>
      p.stations.map((s) => s.toLowerCase()).includes(stationLower)
    );
    if (byStation) return byStation;
  }

  // 3. Default printer
  const defaultPrinter = enabled.find((p) => p.isDefault);
  if (defaultPrinter) return defaultPrinter;

  // 4. First enabled
  return enabled[0];
}

// ------------------------------------------------------------------
// CRUD
// ------------------------------------------------------------------

export function getAllPrinters(): PrinterEntry[] {
  return loadRegistry().printers;
}

export function getPrinterById(id: string): PrinterEntry | null {
  return loadRegistry().printers.find((p) => p.id === id) || null;
}

export function addPrinter(entry: Omit<PrinterEntry, "id"> & { id?: string }): PrinterEntry {
  const data = loadRegistry();
  const id = entry.id || generateId(entry.name);

  if (data.printers.some((p) => p.id === id)) {
    throw new Error(`Printer with id "${id}" already exists`);
  }

  // If this is the first printer, mark as default
  const isDefault = data.printers.length === 0 ? true : (entry.isDefault || false);

  // If this printer is marked default, unmark others
  if (isDefault) {
    data.printers.forEach((p) => (p.isDefault = false));
  }

  const newPrinter: PrinterEntry = {
    id,
    name: entry.name,
    ip: entry.ip,
    port: entry.port,
    paperWidth: entry.paperWidth,
    stations: entry.stations,
    enabled: entry.enabled !== false,
    isDefault,
  };

  data.printers.push(newPrinter);
  saveRegistry(data);
  logger.info("registry", `Added printer ${newPrinter.id} (${newPrinter.ip}:${newPrinter.port})`);
  return newPrinter;
}

export function updatePrinter(id: string, patch: Partial<PrinterEntry>): PrinterEntry {
  const data = loadRegistry();
  const idx = data.printers.findIndex((p) => p.id === id);
  if (idx < 0) throw new Error(`Printer "${id}" not found`);

  const current = data.printers[idx];

  // If setting isDefault → unmark others
  if (patch.isDefault === true) {
    data.printers.forEach((p) => (p.isDefault = false));
  }

  const updated: PrinterEntry = {
    ...current,
    ...patch,
    id: current.id, // id immutable
  };

  data.printers[idx] = updated;
  saveRegistry(data);
  logger.info("registry", `Updated printer ${id}`);
  return updated;
}

export function deletePrinter(id: string): void {
  const data = loadRegistry();
  const before = data.printers.length;
  data.printers = data.printers.filter((p) => p.id !== id);

  if (data.printers.length === before) {
    throw new Error(`Printer "${id}" not found`);
  }

  // If we removed the default, promote the first remaining
  if (!data.printers.some((p) => p.isDefault) && data.printers.length > 0) {
    data.printers[0].isDefault = true;
  }

  saveRegistry(data);
  logger.info("registry", `Deleted printer ${id}`);
}

function generateId(name: string): string {
  const base = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 20);
  const suffix = Math.random().toString(36).slice(2, 6);
  return `${base || "printer"}-${suffix}`;
}