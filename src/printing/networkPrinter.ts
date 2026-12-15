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
      logger.info("net", "Connected to " + printer.ip + ":" + printer.port);
      s.write(data, (err) => {
        if (err) { error = err.message; logger.error("net", error); s.destroy(); return; }
        bytesWritten = data.length;
        logger.info("net", "Flushed " + bytesWritten + " bytes");
        s.end();
      });
    });
    s.once("timeout", () => { error = "timeout " + printer.timeoutMs + "ms"; logger.error("net", error); s.destroy(); });
    s.once("error", (e) => { error = e.message; logger.error("net", "socket error: " + e.message); });
    s.once("close", (h) => settle(!h && bytesWritten === data.length));
    logger.info("net", "Connecting to " + printer.ip + ":" + printer.port + " ...");
    s.connect(printer.port, printer.ip);
  });
}
