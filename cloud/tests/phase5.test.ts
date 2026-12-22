import { test } from "node:test";
import assert from "node:assert/strict";
import { randomBytes, createHash } from "node:crypto";

// Phase 5 cloud tests — usage increment, idempotency replay, plan limit 429, audit log.
//
// Env:
//   CLOUD_URL     - base URL (default http://localhost:3000; staging URL for the staging pass)
//   TEST_API_KEY  - the v4 key (org db254109…)
//   TEST_ORG_ID   - default db254109-1811-4ac1-b044-97b625678f6e
//   DATABASE_URL  - cloud Postgres URL (direct) — staging branch
//
// Run:  npx tsx --test tests/phase5.test.ts

const BASE = process.env.CLOUD_URL || "http://localhost:3000";
const API_KEY = process.env.TEST_API_KEY || "";
const ORG_ID = process.env.TEST_ORG_ID || "db254109-1811-4ac1-b044-97b625678f6e";
const PRINTER_ID = "f34cd777-1757-4f1b-b184-2ed09f457359"; // staging printer (org db254109…)

/** metadata from postgres.js may come back as a JSON string or already-parsed object
 *  (and, in the worst case, a double-encoded string). Normalise to an object. */
function parseMeta(raw: unknown): any {
  if (raw == null) return null;
  if (typeof raw === "object") return raw;
  if (typeof raw === "string") {
    try {
      const once = JSON.parse(raw);
      if (typeof once === "string") {
        try { return JSON.parse(once); } catch { return once; }
      }
      return once;
    } catch {
      return raw;
    }
  }
  return raw;
}

async function getUsage(base: string, key: string): Promise<number> {
  const r = await fetch(`${base}/api/v1/usage`, { headers: { Authorization: `Bearer ${key}` } });
  assert.equal(r.status, 200, `GET /usage -> ${r.status}`);
  const j: any = await r.json();
  return j.jobs_this_month;
}

async function postJob(base: string, key: string, idempotencyKey: string) {
  const content = Buffer.from("\x1b@\nPHASE5 TEST\n\x1bd\x05\x1dV\x00").toString("base64");
  return fetch(`${base}/api/v1/print-jobs`, {
    method: "POST",
    headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      printer_id: PRINTER_ID,
      document_type: "receipt",
      content,
      idempotency_key: idempotencyKey,
    }),
  });
}

/* ------------------------------------------------------------------ */
/* 1. Usage increment + idempotency replay                             */
/* ------------------------------------------------------------------ */
test("usage increments once per job; idempotency replay returns duplicate, no double charge", async () => {
  if (!API_KEY) return;

  const before = await getUsage(BASE, API_KEY);
  const key = "phase5-" + randomBytes(8).toString("hex");

  const r1 = await postJob(BASE, API_KEY, key);
  assert.equal(r1.status, 202, "fresh enqueue -> 202");
  const j1: any = await r1.json();
  assert.equal(j1.duplicate, false, "fresh job not duplicate");

  const after1 = await getUsage(BASE, API_KEY);
  assert.equal(after1, before + 1, "usage +1 after fresh enqueue");

  const r2 = await postJob(BASE, API_KEY, key);
  assert.equal(r2.status, 202, "replay -> 202");
  const j2: any = await r2.json();
  assert.equal(j2.duplicate, true, "replay flagged duplicate");
  assert.equal(j2.job_id, j1.job_id, "same job id on replay");
  assert.equal(j2.dispatched_to_device, false, "no re-dispatch on replay");

  const after2 = await getUsage(BASE, API_KEY);
  assert.equal(after2, after1, "no extra charge on replay");

  // cancel the job so it isn't left queued (the reaper would fail it in 10 min; cancel is cleaner)
  await fetch(`${BASE}/api/v1/print-jobs/${j1.job_id}/cancel`, {
    method: "POST",
    headers: { Authorization: `Bearer ${API_KEY}` },
  });
});

/* ------------------------------------------------------------------ */
/* 2. Plan limit 429                                                   */
/* ------------------------------------------------------------------ */
test("plan limit: free org at 100 jobs -> 429 + limit_exceeded audit", async () => {
  const { sql } = await import("../src/lib/db.js");

  // throwaway org (free plan, default) + API key
  const orgName = "phase5-limit-" + randomBytes(4).toString("hex");
  const [org] = await sql`insert into public.organizations (name, plan) values (${orgName}, 'free') returning id`;
  const plaintext = "lpk_live_" + randomBytes(32).toString("hex");
  const hash = createHash("sha256").update(plaintext).digest("hex");
  const [key] = await sql`
    insert into public.api_keys (organization_id, name, key_hash, key_prefix, environment)
    values (${org.id}, 'phase5 limit key', ${hash}, 'lpk_live', 'production')
    returning id
  `;

  // seed usage: 100 jobs this month -> at the limit
  await sql`
    insert into public.usage_records (organization_id, day, jobs_submitted)
    values (${org.id}, current_date, 100)
    on conflict (organization_id, day) do update set jobs_submitted = 100
  `;

  // POST a job with the throwaway key — the limit check fires before the printer lookup
  const r = await postJob(BASE, plaintext, "phase5-limit-" + randomBytes(6).toString("hex"));
  assert.equal(r.status, 429, "plan limit -> 429");
  const body: any = await r.json();
  assert.equal(body.error, "Plan limit reached");
  assert.equal(body.plan, "free");
  assert.equal(body.limit, 100);
  assert.ok(body.used >= 100);

  // audit row: print_job.limit_exceeded for this org
  const audits = await sql`
    select action, metadata from public.audit_logs
    where organization_id = ${org.id} and action = 'print_job.limit_exceeded'
    order by created_at desc limit 1
  `;
  assert.equal(audits.length, 1, "limit_exceeded audit row recorded");
  const limitMeta = parseMeta(audits[0].metadata);
  assert.equal(limitMeta?.limit, 100, `limit in metadata: ${JSON.stringify(limitMeta)}`);

  // cleanup
  await sql`delete from public.usage_records where organization_id = ${org.id}`;
  await sql`delete from public.api_keys where id = ${key.id}`;
  await sql`delete from public.audit_logs where organization_id = ${org.id}`;
  await sql`delete from public.organizations where id = ${org.id}`;
});

/* ------------------------------------------------------------------ */
/* 3. Audit log rows for the normal path                              */
/* ------------------------------------------------------------------ */
test("audit log: print_job.submitted recorded for an enqueued job; auth.device_failed recorded", async () => {
  const { sql } = await import("../src/lib/db.js");

  // trigger a print_job.submitted: enqueue one fresh job
  const key = "phase5-audit-" + randomBytes(8).toString("hex");
  const r = await postJob(BASE, API_KEY, key);
  assert.equal(r.status, 202);
  const j: any = await r.json();

  const submitted = await sql`
    select action, target_id, metadata from public.audit_logs
    where organization_id = ${ORG_ID}
      and action = 'print_job.submitted'
      and target_id = ${j.job_id}
    limit 1
  `;
  assert.equal(submitted.length, 1, "print_job.submitted audit row for the job");
  const submittedMeta = parseMeta(submitted[0].metadata);
  assert.equal(
    submittedMeta?.document_type,
    "receipt",
    `document_type in metadata: ${JSON.stringify(submittedMeta)}`
  );

  // auth.device_failed — any row (from the WS 401 / bad-JWT checks)
  const failed = await sql`
    select action from public.audit_logs
    where action = 'auth.device_failed'
    order by created_at desc limit 1
  `;
  assert.ok(failed.length >= 1, "auth.device_failed audit row exists");

  // cleanup the job (cancel so the reaper doesn't count it)
  await fetch(`${BASE}/api/v1/print-jobs/${j.job_id}/cancel`, {
    method: "POST",
    headers: { Authorization: `Bearer ${API_KEY}` },
  });
});