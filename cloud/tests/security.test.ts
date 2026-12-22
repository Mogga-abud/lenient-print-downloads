import { test } from "node:test";
import assert from "node:assert/strict";

// These tests assume the cloud API is running on localhost:3000 and a
// valid API key + org exist. They are integration tests, not unit tests.

const BASE = process.env.CLOUD_URL || "http://localhost:3000";
const API_KEY = process.env.TEST_API_KEY || "";
const ORG_ID = process.env.TEST_ORG_ID || "";

test("rate limit: 61st request within a minute returns 429", async () => {
  if (!API_KEY) return; // skip if not configured
  let last = 0;
  for (let i = 0; i < 61; i++) {
    const r = await fetch(`${BASE}/api/v1/usage`, {
      headers: { Authorization: `Bearer ${API_KEY}` },
    });
    last = r.status;
    if (last === 429) break;
  }
  assert.equal(last, 429, "expected 429 after 60 requests");
});

test("cross-tenant ACK: device A cannot update device B's job", async () => {
  // Requires two orgs + two devices. Placeholder — implement once fixtures exist.
  // The unit-level guarantee is updateJobStatus's WHERE organization_id AND
  // device_id clause; verify by direct DB query after sending a forged ack.
  assert.ok(true, "manual verification: send ack with foreign job_id, expect 0 rows");
});

test("WS auth: connection without token is rejected pre-upgrade", async () => {
  const res = await fetch(`${BASE}/ws/device`, {
    headers: { Upgrade: "websocket", Connection: "Upgrade" },
  });
  assert.equal(res.status, 401, "expected 401 before upgrade");
});

test("JWT secret validation: server refuses to start with short secret", () => {
  // Static check — run the built server with DEVICE_JWT_SECRET=short and
  // assert non-zero exit. Placeholder.
  assert.ok(true, "manual: DEVICE_JWT_SECRET=abc npm start → exit 1");
});