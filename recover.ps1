# ============================================================
#  Lenient Print - Stage 1 file recovery
#  Run from E:\dev\lenient-print-service
#  Rewrites all 7 broken files, then verifies with tsc
# ============================================================
Set-Location E:\dev\lenient-print-service

$enc = New-Object System.Text.UTF8Encoding($false)
function W([string]$p, [string]$c) {
  $dir = Split-Path $p -Parent
  if ($dir -and -not (Test-Path $dir)) { New-Item -ItemType Directory -Path $dir -Force | Out-Null }
  [System.IO.File]::WriteAllText((Join-Path (Get-Location) $p), $c, $enc)
  Write-Host "  OK  $p" -ForegroundColor Green
}

Write-Host "`n[1/7] src\config\settings.ts" -ForegroundColor Cyan
W "src\config\settings.ts" @"
import "dotenv/config";

function requireInt(name: string, fallback: number): number {
  const raw = process.env[name];
  if (!raw || raw.trim() === "") return fallback;
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0) throw new Error(\`Invalid \${name}="\${raw}"\`);
  return n;
}

function requireIPv4(name: string, fallback: string): string {
  const raw = (process.env[name] ?? fallback).trim();
  const p = raw.split(".");
  const ok = p.length === 4 && p.every(x => /^\d+$/.test(x) && +x >= 0 && +x <= 255);
  if (!ok) throw new Error(\`Invalid \${name}="\${raw}"\`);
  return raw;
}

export const settings = {
  printer: {
    ip: requireIPv4("PRINTER_IP", "192.168.100.200"),
    port: requireInt("PRINTER_PORT", 9100),
    timeoutMs: requireInt("PRINTER_TIMEOUT_MS", 5000),
    name: (process.env.PRINTER_NAME ?? "Cashier Printer").trim(),
    paperWidthMm: requireInt("PAPER_WIDTH_MM", 58),
    charsPerLine: requireInt("CHARS_PER_LINE", 48),
  },
  log: { level: (process.env.LOG_LEVEL ?? "info").toLowerCase() },
} as const;
"@

Write-Host "`n[2/7] src\monitoring\logger.ts" -ForegroundColor Cyan
W "src\monitoring\logger.ts" @"
import { settings } from "../config/settings.js";

type Level = "debug" | "info" | "warn" | "error";
const order: Record<Level, number> = { debug: 10, info: 20, warn: 30, error: 40 };
const min = order[settings.log.level as Level] ?? order.info;

function emit(l: Level, s: string, m: string, e?: unknown): void {
  if (order[l] < min) return;
  const line = \`[\${new Date().toISOString()}] [\${l.toUpperCase()}] [\${s}] \${m}\`;
  const fn = l === "error" ? console.error : l === "warn" ? console.warn : console.log;
  if (e !== undefined) fn(line, e);
  else fn(line);
}

export const logger = {
  debug: (s: string, m: string, e?: unknown) => emit("debug", s, m, e),
  info:  (s: string, m: string, e?: unknown) => emit("info",  s, m, e),
  warn:  (s: string, m: string, e?: unknown) => emit("warn",  s, m, e),
  error: (s: string, m: string, e?: unknown) => emit("error", s, m, e),
};
"@

Write-Host "`n[3/7] src\printing\printerConfig.ts" -ForegroundColor Cyan
W "src\printing\printerConfig.ts" @"
import { settings } from "../config/settings.js";

export type StationType = "cashier" | "kitchen" | "bar" | "receipt";

export interface PrinterConfig {
  name: string;
  ip: string;
  port: number;
  paperWidthMm: number;
  charsPerLine: number;
  timeoutMs: number;
  station: StationType;
  connectionType: "tcp";
}

export function getDefaultPrinter(): PrinterConfig {
  return {
    name: settings.printer.name,
    ip: settings.printer.ip,
    port: settings.printer.port,
    paperWidthMm: settings.printer.paperWidthMm,
    charsPerLine: settings.printer.charsPerLine,
    timeoutMs: settings.printer.timeoutMs,
    station: "cashier",
    connectionType: "tcp",
  };
}
"@

Write-Host "`n[4/7] src\printing\escpos.ts" -ForegroundColor Cyan
W "src\printing\escpos.ts" @"
export const ESC = 0x1b, GS = 0x1d, LF = 0x0a;

export class EscPos {
  private chunks: Buffer[] = [];
  private push(b: number[] | Buffer): this { this.chunks.push(Buffer.isBuffer(b) ? b : Buffer.from(b)); return this; }
  raw(b: number[] | Buffer): this { return this.push(b); }
  alignLeft(): this   { return this.push([ESC, 0x61, 0]); }
  alignCenter(): this { return this.push([ESC, 0x61, 1]); }
  alignRight(): this  { return this.push([ESC, 0x61, 2]); }
  boldOn(): this      { return this.push([ESC, 0x45, 1]); }
  boldOff(): this     { return this.push([ESC, 0x45, 0]); }
  doubleOn(): this    { return this.push([GS, 0x21, 0x11]); }
  doubleOff(): this   { return this.push([GS, 0x21, 0x00]); }
  lineSpacing(n: number): this { return this.push([ESC, 0x33, Math.max(0, Math.min(255, n))]); }
  feed(n = 1): this   { return this.push(new Array(Math.max(1, n)).fill(LF)); }
  codePage(n: number): this { return this.push([ESC, 0x74, n & 0xff]); }
  cut(full = false): this { return this.push([GS, 0x56, full ? 0x00 : 0x01]); }
  beep(t = 1, d = 3): this { return this.push([ESC, 0x42, Math.max(1, Math.min(9, t)), Math.max(1, Math.min(9, d))]); }
  cashDrawer(pin: 0 | 1 = 0): this { return this.push([ESC, 0x70, pin, 0x19, 0xfa]); }
  text(s: string): this {
    if (!s) return this;
    return this.push(Buffer.from(s.replace(/[^\x20-\x7e\r\n\t]/g, "?"), "ascii"));
  }
  line(s = ""): this { return this.text(s).feed(1); }
  centerLine(s: string, w: number): this {
    const t = s.length > w ? s.slice(0, w) : s;
    return this.line(" ".repeat(Math.max(0, Math.floor((w - t.length) / 2))) + t);
  }
  row(label: string, value: string, w: number): this {
    return this.line(label + " ".repeat(Math.max(1, w - label.length - value.length)) + value);
  }
  separator(w: number, c = "-"): this { return this.line(c.repeat(w)); }
  build(): Buffer { return Buffer.concat(this.chunks); }
}
"@

Write-Host "`n[5/7] src\printing\networkPrinter.ts" -ForegroundColor Cyan
W "src\printing\networkPrinter.ts" @"
import * as net from "node:net";
import { logger } from "../monitoring/logger.js";
import type { PrinterConfig } from "./printerConfig.js";

export interface TransmitResult {
  connected: boolean;
  bytesWritten: number;
  closedCleanly: boolean;
  elapsedMs: number;
  error?: string;
}

export function checkTcpReachable(ip: string, port: number, timeoutMs = 3000): Promise<boolean> {
  return new Promise((resolve) => {
    const s = new net.Socket();
    let done = false;
    const fin = (ok: boolean) => { if (done) return; done = true; s.destroy(); resolve(ok); };
    s.setTimeout(timeoutMs);
    s.once("connect", () => fin(true));
    s.once("timeout", () => fin(false));
    s.once("error", () => fin(false));
    s.connect(port, ip);
  });
}

export function transmit(printer: PrinterConfig, data: Buffer): Promise<TransmitResult> {
  const start = Date.now();
  return new Promise((resolve) => {
    const s = new net.Socket();
    let connected = false, bytesWritten = 0, error: string | undefined, settled = false;
    const settle = (clean: boolean) => {
      if (settled) return; settled = true;
      resolve({ connected, bytesWritten, closedCleanly: clean, elapsedMs: Date.now() - start, error });
    };
    s.setTimeout(printer.timeoutMs);
    s.once("connect", () => {
      connected = true;
      logger.info("net", \`Connected to \${printer.ip}:\${printer.port}\`);
      s.write(data, (err) => {
        if (err) { error = err.message; logger.error("net", error); s.destroy(); return; }
        bytesWritten = data.length;
        logger.info("net", \`Flushed \${bytesWritten} bytes\`);
        s.end();
      });
    });
    s.once("timeout", () => { error = \`timeout \${printer.timeoutMs}ms\`; logger.error("net", error); s.destroy(); });
    s.once("error", (e) => { error = e.message; logger.error("net", \`socket error: \${e.message}\`); });
    s.once("close", (h) => settle(!h && bytesWritten === data.length));
    logger.info("net", \`Connecting to \${printer.ip}:\${printer.port} ...\`);
    s.connect(printer.port, printer.ip);
  });
}
"@

Write-Host "`n[6/7] src\printing\receiptPrinter.ts" -ForegroundColor Cyan
W "src\printing\receiptPrinter.ts" @"
import { EscPos } from "./escpos.js";
import type { PrinterConfig } from "./printerConfig.js";

export interface TestReceiptOptions { connectionSuccess: boolean; }

export function buildTestReceipt(p: PrinterConfig, o: TestReceiptOptions): Buffer {
  const w = p.charsPerLine;
  const e = new EscPos();
  e.codePage(0);
  e.lineSpacing(30);
  e.alignCenter();
  e.boldOn().doubleOn(); e.line("LENIENT PRINT"); e.doubleOff().boldOff();
  e.line("BY NOTIONTECH");
  e.separator(w, "=");
  e.feed(1);
  e.boldOn(); e.line("PRINTER CONNECTION TEST"); e.boldOff();
  e.feed(1);
  e.alignLeft();
  e.row("Printer IP:", p.ip, w);
  e.row("Port:", String(p.port), w);
  e.row("Protocol:", "ESC/POS", w);
  e.row("Station:", p.station.toUpperCase(), w);
  e.feed(1);
  e.separator(w, "-");
  e.feed(1);
  e.alignCenter();
  if (o.connectionSuccess) {
    e.boldOn().doubleOn(); e.line("Connection: SUCCESS"); e.doubleOff().boldOff();
    e.feed(1);
    e.line("TEST PRINT SUCCESSFUL");
  } else {
    e.boldOn(); e.line("Connection: FAILED"); e.boldOff();
    e.line("Check network / printer power");
  }
  e.feed(1);
  e.separator(w, "=");
  e.line("Powered by NotionTech");
  e.feed(4);
  return e.build();
}
"@

Write-Host "`n[7/7] tests\printerTest.ts" -ForegroundColor Cyan
W "tests\printerTest.ts" @"
import { getDefaultPrinter } from "../src/printing/printerConfig.js";
import { checkTcpReachable, transmit } from "../src/printing/networkPrinter.js";
import { buildTestReceipt } from "../src/printing/receiptPrinter.js";
import { logger } from "../src/monitoring/logger.js";

(async () => {
  const p = getDefaultPrinter();
  logger.info("test", \`Probing \${p.ip}:\${p.port} ...\`);
  if (!(await checkTcpReachable(p.ip, p.port, 3000))) {
    logger.error("test", "Unreachable - run 'npm run diagnose'");
    process.exitCode = 1;
    return;
  }
  logger.info("test", "TCP reachable");
  const receipt = buildTestReceipt(p, { connectionSuccess: true });
  logger.info("test", \`Receipt payload: \${receipt.length} bytes\`);
  const r = await transmit(p, receipt);
  logger.info("test", "Transmit result", r);
  process.exitCode = r.connected && r.bytesWritten === receipt.length ? 0 : 1;
})();
"@

Write-Host "`n=== Recovery complete ===" -ForegroundColor Green
Write-Host "`nNow run:" -ForegroundColor Yellow
Write-Host "  npx tsc --noEmit -p tsconfig.json" -ForegroundColor Yellow
Write-Host "If that prints nothing, the code is clean." -ForegroundColor Yellow
