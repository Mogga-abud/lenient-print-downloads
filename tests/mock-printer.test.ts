// tests/mock-printer.test.ts
//
// Smoke tests for the mock TCP printer harness.
// Uses Node's built-in node:test runner (no jest, no swc, no native binary).

import { describe, it, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import * as net from "node:net";
import { startMockPrinter, MockPrinterHandle } from "./mock-printer.js";

/** Wait until the mock has recorded at least `minConnections` completed jobs. */
async function waitForJobs(
  mock: MockPrinterHandle,
  minConnections: number,
  timeoutMs = 5000
): Promise<void> {
  const start = Date.now();
  while (mock.connectionCount < minConnections) {
    if (Date.now() - start > timeoutMs) {
      throw new Error(
        `Timed out waiting for ${minConnections} jobs (got ${mock.connectionCount})`
      );
    }
    await new Promise<void>((resolve) => setTimeout(resolve, 10));
  }
  await new Promise<void>((resolve) => setTimeout(resolve, 20));
}

/** Send bytes to the mock and close the socket cleanly. */
function sendJob(port: number, payload: Buffer): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    const socket: net.Socket = net.createConnection(
      { host: "127.0.0.1", port },
      () => {
        socket.write(payload);
        socket.end();
      }
    );
    socket.on("end", () => resolve());
    socket.on("error", (err: Error) => reject(err));
  });
}

describe("mock-printer", () => {
  let mock: MockPrinterHandle;

  beforeEach(async () => {
    mock = await startMockPrinter({ port: 0 });
  });

  afterEach(async () => {
    await mock.close();
  });

  it("accepts a connection and records received bytes", async () => {
    await sendJob(mock.port, Buffer.from([0x1b, 0x40, 0x41, 0x42, 0x43]));
    await waitForJobs(mock, 1);

    assert.equal(mock.connectionCount, 1);
    assert.equal(mock.totalBytes, 5);
    assert.notEqual(mock.lastPayload, null);
    assert.equal(mock.lastPayload?.length, 5);
    assert.equal(mock.lastPayload?.[0], 0x1b);
    assert.equal(mock.lastPayload?.[1], 0x40);
  });

  it("handles multiple sequential connections", async () => {
    for (let i = 0; i < 3; i++) {
      await sendJob(mock.port, Buffer.from(`job-${i}`));
    }
    await waitForJobs(mock, 3);

    assert.equal(mock.connectionCount, 3);
    assert.equal(mock.totalBytes, 15);
  });

  it("handles large payloads", async () => {
    const payload: Buffer = Buffer.alloc(8192, 0x41);
    await sendJob(mock.port, payload);
    await waitForJobs(mock, 1);

    assert.equal(mock.totalBytes, 8192);
    assert.equal(mock.lastPayload?.length, 8192);
  });

  it("reset() clears counters but keeps the server up", async () => {
    await sendJob(mock.port, Buffer.from("x"));
    await waitForJobs(mock, 1);
    assert.equal(mock.connectionCount, 1);

    mock.reset();
    assert.equal(mock.connectionCount, 0);
    assert.equal(mock.totalBytes, 0);
    assert.equal(mock.lastPayload, null);

    await sendJob(mock.port, Buffer.from("yy"));
    await waitForJobs(mock, 1);
    assert.equal(mock.totalBytes, 2);
  });
});