// tests/pos-integration.test.ts
//
// E2E test — POS payload shape → POST /print → queue → worker → mock printer.
//
// Requirements:
//   1. Print service running on http://127.0.0.1:9101  (npm start)
//   2. That's it — the test starts its own mock printer and registers it.
//
// Flow:
//   before() — check /health, start mock on random port, register via POST /printers
//   test 1   — POST receipt payload (with printerId!) → wait for mock → assert ESC/POS
//   test 2   — POST kot payload (with printerId!)     → wait for mock → assert ESC/POS
//   test 3   — POST twice with same idempotency key   → assert same jobId
//   test 4   — POST unknown station                   → assert 202 or 503
//   after()  — DELETE the test printer from the registry, close mock
//
// The printerId in payloads is REQUIRED for the test — without it, resolvePrinter
// falls back to station-based routing and may pick a different printer (e.g. the
// Rongta at 192.168.100.200) instead of our mock.

import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import { startMockPrinter, MockPrinterHandle } from "./mock-printer.js";

const API_HOST = process.env.LENIENT_API_HOST || "127.0.0.1";
const API_PORT = Number(process.env.LENIENT_API_PORT || 9101);
const API_BASE = `http://${API_HOST}:${API_PORT}`;

async function isServiceRunning(): Promise<boolean> {
  try {
    const res = await fetch(`${API_BASE}/health`);
    return res.ok;
  } catch {
    return false;
  }
}

async function postPrint(payload: unknown, idempotencyKey?: string) {
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (idempotencyKey) headers["X-Idempotency-Key"] = idempotencyKey;
  const res = await fetch(`${API_BASE}/print`, {
    method: "POST",
    headers,
    body: JSON.stringify(payload),
  });
  return res;
}

async function waitForMock(
  mock: MockPrinterHandle,
  minJobs: number,
  timeoutMs = 30_000
): Promise<void> {
  const start = Date.now();
  while (mock.connectionCount < minJobs) {
    if (Date.now() - start > timeoutMs) {
      throw new Error(
        `Timed out waiting for mock to receive ${minJobs} job(s); got ${mock.connectionCount}`
      );
    }
    await new Promise<void>((r) => setTimeout(r, 200));
  }
  await new Promise<void>((r) => setTimeout(r, 200));
}

/**
 * Assert the payload begins with a valid ESC/POS prologue.
 *
 * First byte: always ESC (0x1b).
 * Second byte: one of the common ESC/POS commands that builders emit first:
 *   0x40 = '@'  → ESC @ (initialize printer)
 *   0x74 = 't'  → ESC t (select code page; codePage(0) emits this as 0x1b 0x74 0x00)
 *   0x61 = 'a'  → ESC a (select justification)
 */
function assertEscPosPrologue(payload: Buffer): void {
  assert.equal(payload[0], 0x1b, "First byte should be ESC (0x1b)");
  const second = payload[1];
  assert.ok(
    second === 0x40 || second === 0x74 || second === 0x61,
    `Second byte should be a valid ESC/POS prologue (0x40=@, 0x74=t, 0x61=a); got 0x${second
      .toString(16)
      .padStart(2, "0")}`
  );
}

describe("POS → Lenient Print → mock printer (E2E)", () => {
  let mock: MockPrinterHandle | null = null;
  let testPrinterId: string | null = null;
  let serviceUp = false;

  before(async () => {
    serviceUp = await isServiceRunning();
    if (!serviceUp) {
      console.log(
        `[pos-integration] Print service not running at ${API_BASE} — skipping E2E tests.`
      );
      return;
    }

    mock = await startMockPrinter({ port: 0 });

    // Register the mock — unique name so repeated runs don't collide
    const regRes = await fetch(`${API_BASE}/printers`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: `POS-E2E-Mock-${Date.now()}`,
        ip: "127.0.0.1",
        port: mock.port,
        paperWidth: "80mm",
        stations: ["cashier", "kitchen", "bar", "reception", "both"],
        enabled: true,
        isDefault: true,
      }),
    });

    if (!regRes.ok) {
      const errText = await regRes.text();
      throw new Error(
        `Failed to register mock printer: HTTP ${regRes.status} ${errText}`
      );
    }

    const regData = (await regRes.json()) as { printer?: { id?: string } };
    const printerId = regData?.printer?.id;
    if (!printerId) {
      throw new Error("POST /printers did not return a printer.id");
    }

    testPrinterId = printerId;
    console.log(
      `[pos-integration] Mock registered: id=${printerId} port=${mock.port}`
    );
  });

  after(async () => {
    // Cleanup: delete the test printer so it doesn't accumulate across runs
    if (serviceUp && testPrinterId) {
      try {
        await fetch(`${API_BASE}/printers/${testPrinterId}`, {
          method: "DELETE",
        });
        console.log(`[pos-integration] Deleted test printer id=${testPrinterId}`);
      } catch (e) {
        console.log(`[pos-integration] Could not delete test printer: ${e}`);
      }
    }
    if (mock) {
      await mock.close();
      mock = null;
    }
  });

  it("accepts a POS-shaped receipt payload and prints ESC/POS bytes", async (t) => {
    if (!serviceUp || !mock || !testPrinterId) {
      return t.skip("Print service not running");
    }

    const receiptPayload = {
      type: "receipt",
      printerId: testPrinterId, // ← explicit routing — overrides station fallback
      station: "cashier",
      orderNumber: "E2E-0001",
      tableNumber: "T-01",
      tableLabel: "Table 1",
      cashierName: "Alice",
      customerName: "Test Customer",
      businessName: "LENIENT POS",
      items: [
        { name: "Ugali", quantity: 2, price: 500, total: 1000 },
        { name: "Chicken", quantity: 1, price: 3500, total: 3500 },
      ],
      subtotal: 4500,
      discount: 0,
      tax: 720,
      serviceCharge: 0,
      total: 5220,
      paymentMethod: "cash",
      amountPaid: 6000,
      change: 780,
    };

    const idem = `e2e-receipt-${Date.now()}`;
    const res = await postPrint(receiptPayload, idem);
    assert.equal(res.status, 202, `Expected 202 Accepted, got ${res.status}`);
    const body = (await res.json()) as { success: boolean; jobId: string };
    assert.equal(body.success, true);
    assert.ok(body.jobId);

    await waitForMock(mock, 1);

    assert.ok(mock.connectionCount >= 1, "Mock should have received the job");
    assert.ok(mock.lastPayload && mock.lastPayload.length > 0);

    // ESC/POS prologue check (accepts ESC @, ESC t, or ESC a as second byte)
    assertEscPosPrologue(mock.lastPayload);

    // Content integrity — the business name and at least one item should appear
    // as readable ASCII in the byte stream (latin1 maps each byte to its char).
    const payloadAsString = mock.lastPayload.toString("latin1");
    assert.ok(
      payloadAsString.includes("LENIENT POS"),
      "Payload should contain business name 'LENIENT POS'"
    );
    assert.ok(
      payloadAsString.includes("Ugali") || payloadAsString.includes("Chicken"),
      "Payload should contain at least one item name"
    );
  });

  it("accepts a POS-shaped KOT payload", async (t) => {
    if (!serviceUp || !mock || !testPrinterId) {
      return t.skip("Print service not running");
    }

    const kotPayload = {
      type: "kot",
      printerId: testPrinterId, // ← explicit routing
      station: "kitchen",
      orderNumber: "E2E-0002",
      tableNumber: "T-02",
      waiterName: "Bob",
      businessName: "LENIENT POS",
      items: [
        { name: "Nyama Choma", quantity: 1, modifiers: ["no onions"] },
        { name: "Chips", quantity: 2 },
      ],
    };

    const before = mock.connectionCount;
    const res = await postPrint(kotPayload, `e2e-kot-${Date.now()}`);
    assert.equal(res.status, 202, `Expected 202 Accepted, got ${res.status}`);

    await waitForMock(mock, before + 1);

    assert.ok(mock.connectionCount >= before + 1);
    assert.ok(mock.lastPayload && mock.lastPayload.length > 0);

    // ESC/POS prologue check
    assertEscPosPrologue(mock.lastPayload);

    // Content integrity — KOT header + an item should appear as readable ASCII
    const payloadAsString = mock.lastPayload.toString("latin1");
    assert.ok(
      payloadAsString.includes("Nyama Choma"),
      "KOT payload should contain item name 'Nyama Choma'"
    );
  });

  it("idempotency — same key returns the same job id", async (t) => {
    if (!serviceUp || !testPrinterId) {
      return t.skip("Print service not running");
    }

    const payload = {
      type: "receipt",
      printerId: testPrinterId, // ← explicit routing
      station: "cashier",
      orderNumber: "E2E-IDEMP",
      items: [{ name: "Water", quantity: 1, price: 100, total: 100 }],
      subtotal: 100,
      total: 100,
    };

    const key = `e2e-idem-${Date.now()}`;
    const res1 = await postPrint(payload, key);
    assert.equal(res1.status, 202);
    const body1 = (await res1.json()) as { jobId: string };

    const res2 = await postPrint(payload, key);
    assert.equal(res2.status, 202);
    const body2 = (await res2.json()) as { jobId: string };

    assert.equal(body1.jobId, body2.jobId);
  });

  it("returns 202 or 503 when a station has no matching printer", async (t) => {
    if (!serviceUp) {
      return t.skip("Print service not running");
    }

    const res = await postPrint({
      type: "receipt",
      station: "nonexistent-station",
      orderNumber: "E2E-NOPRINTER",
      items: [{ name: "X", quantity: 1, price: 1, total: 1 }],
    });

    // resolvePrinter's fallback chain ends with "first enabled printer",
    // so a request with an unknown station often still resolves (via isDefault
    // or first-enabled). Only when there are no enabled printers at all does
    // it return 503. Accept both 202 and 503 as valid outcomes.
    assert.ok(
      res.status === 202 || res.status === 503,
      `Expected 202 or 503 for unknown station, got ${res.status}`
    );
  });
});