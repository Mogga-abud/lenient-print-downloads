import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import path from "node:path";

// Integration tests against a running cloud API + its DB.
//
// Env:
//   CLOUD_URL     - base URL (default http://localhost:3000; use the staging URL for the staging pass)
//   TEST_API_KEY  - a valid lpk_live_… key for the rate-limit test
//   DATABASE_URL  - the cloud's Postgres URL (direct) for the cross-tenant DB test
//
// Run:  npx tsx --test tests/security.test.ts
// Staging:  $env:CLOUD_URL=$base; $env:TEST_API_KEY=$key; $env:DATABASE_URL=<staging direct>; npx tsx --test tests/security.test.ts

const BASE = process.env.CLOUD_URL || "http://localhost:3000";
const API_KEY = process.env.TEST_API_KEY || "";

/* ------------------------------------------------------------------ */
/* 1. Per-key rate limiter: 61st request within a minute -> 429       */
/* ------------------------------------------------------------------ */
test("rate limit: 61st request within a minute returns 429", async () => {
  if (!API_KEY) return; // skip when no key configured

  let last = 0;
  let sawRemaining = false;
  for (let i = 0; i < 65; i++) {
    const r = await fetch(`${BASE}/api/v1/usage`, {
      headers: { Authorization: `Bearer ${API_KEY}` },
    });
    last = r.status;
    if (r.headers.get("x-key-limit-remaining")) sawRemaining = true;
    if (last === 429) break;
  }
  assert.equal(last, 429, "expected 429 after the per-key limit is exhausted");
  assert.ok(sawRemaining, "expected x-key-limit-remaining diagnostic header");
});

/* ------------------------------------------------------------------ */
/* 2. WS upgrade without a token is rejected pre-upgrade (401)        */
/* ------------------------------------------------------------------ */
test("WS auth: connection without token is rejected pre-upgrade", async () => {
  // NOTE: fetch() forbids the `Upgrade` header (Fetch spec) — undici throws
  // "invalid upgrade header" before sending. A plain GET to /ws/device
  // still runs the same preValidation hook (it rejects before the upgrade
  // handshake regardless), so no Upgrade header is needed to prove 401.
  const res = await fetch(`${BASE}/ws/device`);
  assert.equal(res.status, 401, "expected 401 before upgrade");
  const body = await res.json().catch(() => ({}));
  assert.match(String(body?.error ?? ""), /device JWT/i);
});

/* ------------------------------------------------------------------ */
/* 3. Cross-tenant ACK: updateJobStatus affects 0 rows for a foreign  */
/*    org or foreign device (the guard the WS ack handler relies on)  */
/* ------------------------------------------------------------------ */
test("cross-tenant ACK: foreign org/device update affects 0 rows", async () => {
  const { sql } = await import("../src/lib/db.js");
  const { updateJobStatus } = await import("../src/lib/printJobs.js");

  const [job] = await sql`
    select id, organization_id, device_id, status, error
    from public.print_jobs
    order by created_at desc
    limit 1
  `;
  assert.ok(job, "need at least one print_jobs row — enqueue one first (POST /api/v1/print-jobs)");

  // wrong org, real device
  const foreignOrg = "00000000-0000-0000-0000-000000000001"; // bootstrap org (foreign to the job's)
  if (foreignOrg !== job.organization_id) {
    const r1 = await updateJobStatus(job.id, "completed", null, foreignOrg, job.device_id);
    assert.equal(r1, null, "foreign org update must affect 0 rows");
  }

  // real org, wrong device
  const foreignDevice = "00000000-0000-0000-0000-000000000000";
  const r2 = await updateJobStatus(job.id, "completed", null, job.organization_id, foreignDevice);
  assert.equal(r2, null, "foreign device update must affect 0 rows");

  // real org + real device still works (sanity — the guard isn't over-broad)
  const r3 = await updateJobStatus(job.id, "failed", "security-test probe", job.organization_id, job.device_id);
  assert.ok(r3, "own org+device update should affect the row");

  // restore so the test is non-destructive
  await sql`
    update public.print_jobs
    set status = ${job.status}, error = ${job.error ?? null}
    where id = ${job.id}
  `;
});

/* ------------------------------------------------------------------ */
/* 4. JWT secret validation: server refuses to start with <32 chars   */
/* ------------------------------------------------------------------ */
test("JWT secret validation: import fails with short DEVICE_JWT_SECRET", () => {
  // deviceAuth.ts throws at import time when DEVICE_JWT_SECRET is missing/short.
  // Spawn a child that imports the module with a short secret and assert it exits non-zero.
  //
  // IMPORTANT: strip DATABASE_URL from the child env — a bad DATABASE_URL would
  // fail in db.ts (imported via audit.ts) with a confusing "Invalid URL" before
  // deviceAuth.ts gets a chance to throw its DEVICE_JWT_SECRET error.
  const childEnv: NodeJS.ProcessEnv = { ...process.env, DEVICE_JWT_SECRET: "short", NODE_ENV: "test" };
  delete childEnv.DATABASE_URL;
  delete childEnv.DATABASE_URL_DIRECT;

  const cwd = path.resolve(".");
  const r = spawnSync(
    process.execPath,
    ["--import", "tsx/esm", "-e", "import('./src/lib/deviceAuth.ts')"],
    {
      cwd,
      env: childEnv,
      encoding: "utf8",
      timeout: 30_000,
    }
  );
  assert.notEqual(r.status, 0, "expected non-zero exit when DEVICE_JWT_SECRET is short");
  assert.match(
    (r.stderr || "") + (r.stdout || ""),
    /DEVICE_JWT_SECRET.*32/,
    "expected the 32-char error message"
  );
});