import dotenv from "dotenv";
import * as fs from "node:fs";
import * as path from "node:path";

export interface Settings {
  printerIp: string;
  printerPort: number;
  printerTimeoutMs: number;
  printerName: string;
  paperWidthMm: number;
  charsPerLine: number;
  logLevel: string;
}

let currentSettings: Settings;

export function loadSettings(): Settings {
  const envPath = path.join(process.cwd(), ".env");
  // Reload the .env file from disk
  dotenv.config({ path: envPath, override: true });

  currentSettings = {
    printerIp: process.env.PRINTER_IP || "192.168.100.200",
    printerPort: parseInt(process.env.PRINTER_PORT || "9100", 10),
    printerTimeoutMs: parseInt(process.env.PRINTER_TIMEOUT_MS || "10000", 10),
    printerName: process.env.PRINTER_NAME || "Cashier Printer",
    paperWidthMm: parseInt(process.env.PAPER_WIDTH_MM || "58", 10),
    charsPerLine: parseInt(process.env.CHARS_PER_LINE || "48", 10),
    logLevel: process.env.LOG_LEVEL || "info",
  };

  return currentSettings;
}

export function getSettings(): Settings {
  if (!currentSettings) loadSettings();
  return currentSettings;
}

export function updatePrinterIp(newIp: string) {
  const envPath = path.join(process.cwd(), ".env");
  if (!fs.existsSync(envPath)) return;
  
  let envContent = fs.readFileSync(envPath, "utf8");
  
  // Replace the IP line using regex
  envContent = envContent.replace(/^PRINTER_IP=.*/m, `PRINTER_IP=${newIp}`);
  fs.writeFileSync(envPath, envContent, "utf8");
  
  // Reload memory
  loadSettings();
}