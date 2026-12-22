// tests/mock-printer.ts
//
// Minimal TCP server that pretends to be an ESC/POS thermal printer.
// Listens on a port (default 9100), accepts connections, records received
// bytes to a log file + in memory.

import * as net from "node:net";
import * as fs from "node:fs";
import * as path from "node:path";

export interface MockPrinterOptions {
  /** Port to listen on. Default: 9100. Use 0 for a random free port. */
  port?: number;
  /** Directory where received-bytes dumps are written. */
  dumpDir?: string;
  /** If true, log each connection to stdout. */
  verbose?: boolean;
}

export interface MockPrinterHandle {
  /** Port the mock is listening on. */
  port: number;
  /** Total bytes received across all connections. */
  totalBytes: number;
  /** Number of connections accepted. */
  connectionCount: number;
  /** Bytes received on the most recent connection. */
  lastPayload: Buffer | null;
  /** Close the server. */
  close: () => Promise<void>;
  /** Reset counters (does not stop the server). */
  reset: () => void;
}

export async function startMockPrinter(
  opts: MockPrinterOptions = {}
): Promise<MockPrinterHandle> {
  const requestedPort: number = opts.port ?? 9100;
  const dumpDir: string =
    opts.dumpDir ?? path.join(process.cwd(), "tests", "fixtures", "received");
  const verbose: boolean = opts.verbose ?? false;

  if (!fs.existsSync(dumpDir)) {
    fs.mkdirSync(dumpDir, { recursive: true });
  }

  let totalBytes = 0;
  let connectionCount = 0;
  let lastPayload: Buffer | null = null;
  let jobCounter = 0;

  const server: net.Server = net.createServer((socket: net.Socket) => {
    connectionCount++;
    const jobNum: number = ++jobCounter;
    const chunks: Buffer[] = [];

    socket.on("data", (chunk: Buffer) => {
      chunks.push(chunk);
      totalBytes += chunk.length;
      if (verbose) {
        console.log(
          `[mock-printer] conn#${jobNum} recv ${chunk.length} bytes (total ${totalBytes})`
        );
      }
    });

    socket.on("end", () => {
      const payload: Buffer = Buffer.concat(chunks);
      lastPayload = payload;
      const dumpFile: string = path.join(
        dumpDir,
        `job-${String(jobNum).padStart(4, "0")}.bin`
      );
      try {
        fs.writeFileSync(dumpFile, payload);
      } catch (e: unknown) {
        console.error("[mock-printer] failed to write dump:", e);
      }
      if (verbose) {
        console.log(
          `[mock-printer] conn#${jobNum} complete: ${payload.length} bytes -> ${dumpFile}`
        );
      }
    });

    socket.on("error", (err: Error) => {
      if (verbose) {
        console.error(`[mock-printer] conn#${jobNum} error:`, err.message);
      }
    });
  });

  return new Promise<MockPrinterHandle>((resolve, reject) => {
    server.once("error", (err: Error) => reject(err));

    server.listen(requestedPort, "127.0.0.1", () => {
      const addr = server.address();
      const actualPort: number =
        typeof addr === "object" && addr ? addr.port : requestedPort;

      if (verbose) {
        console.log(`[mock-printer] listening on 127.0.0.1:${actualPort}`);
      }

      resolve({
        port: actualPort,
        get totalBytes(): number {
          return totalBytes;
        },
        get connectionCount(): number {
          return connectionCount;
        },
        get lastPayload(): Buffer | null {
          return lastPayload;
        },
        close: (): Promise<void> =>
          new Promise<void>((res) => {
            server.close(() => {
              if (verbose) {
                console.log(`[mock-printer] closed on port ${actualPort}`);
              }
              res();
            });
          }),
        reset: (): void => {
          totalBytes = 0;
          connectionCount = 0;
          lastPayload = null;
          jobCounter = 0;
        },
      });
    });
  });
}

// CLI entry — `node dist/tests/mock-printer.js` or `npm run mock`
if (require.main === module) {
  const port: number = Number(process.env.MOCK_PRINTER_PORT) || 9100;
  const dumpDir: string | undefined = process.env.MOCK_PRINTER_DUMP_DIR;
  startMockPrinter({ port, dumpDir, verbose: true })
    .then((h: MockPrinterHandle) => {
      console.log(`[mock-printer] running on 127.0.0.1:${h.port}`);
      console.log("[mock-printer] Ctrl+C to stop");
    })
    .catch((err: unknown) => {
      console.error("[mock-printer] failed to start:", err);
      process.exit(1);
    });
}