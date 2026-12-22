// cloud/src/lib/printJobs.ts

import { sql } from "./db.js";

const STATUS = {
  pending: "pending",
  queued: "queued",
  delivered: "delivered",
  printing: "printing",
  completed: "completed",
  failed: "failed",
  cancelled: "cancelled",
} as const;

export type JobStatus = keyof typeof STATUS;

export function isValidJobStatus(s: unknown): s is JobStatus {
  return typeof s === "string" && s in STATUS;
}

export async function enqueueJob(
  organizationId: string,
  deviceId: string,
  printerId: string,
  documentType: string,
  payload: unknown,
  idempotencyKey?: string
) {
  if (idempotencyKey) {
    const existing = await sql`
      select * from public.print_jobs
      where organization_id = ${organizationId}
        and idempotency_key = ${idempotencyKey}
      limit 1
    `;
    if (existing.length > 0) {
      return { job: existing[0], duplicate: true };
    }
  }

  const rows = await sql`
    insert into public.print_jobs
      (organization_id, device_id, printer_id, idempotency_key,
       document_type, payload, status)
    values
      (${organizationId}, ${deviceId}, ${printerId}, ${idempotencyKey ?? null},
       ${documentType}, ${JSON.stringify(payload)}::jsonb, 'queued')
    on conflict (organization_id, idempotency_key) do nothing
    returning *
  `;
  if (rows.length > 0) {
    return { job: rows[0], duplicate: false };
  }

  // Conflict fired — the other request won. `idempotencyKey` MUST be a
  // string here: ON CONFLICT only fires when a key was supplied, because
  // Postgres treats NULL idempotency_key values as distinct (never
  // conflicting). Guard narrows the type for the SELECT below.
  if (!idempotencyKey) {
    throw new Error("enqueueJob: conflict without idempotency key");
  }
  const winner = await sql`
    select * from public.print_jobs
    where organization_id = ${organizationId}
      and idempotency_key = ${idempotencyKey}
    limit 1
  `;
  if (winner.length === 0) {
    throw new Error("enqueueJob: idempotency conflict but no row found");
  }
  return { job: winner[0], duplicate: true };
}

export async function getJobByIdempotencyKey(
  organizationId: string,
  idempotencyKey: string
) {
  const rows = await sql`
    select * from public.print_jobs
    where organization_id = ${organizationId}
      and idempotency_key = ${idempotencyKey}
    limit 1
  `;
  return rows[0] ?? null;
}

export async function getJobById(jobId: string, organizationId: string) {
  const rows = await sql`
    select j.*,
           coalesce(
             json_agg(a.* order by a.attempt_number) filter (where a.id is not null),
             '[]'::json
           ) as attempts
    from public.print_jobs j
    left join public.print_job_attempts a on a.job_id = j.id
    where j.id = ${jobId} and j.organization_id = ${organizationId}
    group by j.id
    limit 1
  `;
  return rows[0] ?? null;
}

export async function listJobs(
  organizationId: string,
  opts: { status?: string; limit?: number; offset?: number } = {}
) {
  const limit = Math.min(Math.max(opts.limit ?? 50, 1), 200);
  const offset = Math.max(opts.offset ?? 0, 0);

  if (opts.status && isValidJobStatus(opts.status)) {
    return sql`
      select id, organization_id, device_id, printer_id, document_type,
             status, error, created_at, delivered_at, completed_at
      from public.print_jobs
      where organization_id = ${organizationId} and status = ${opts.status}
      order by created_at desc
      limit ${limit} offset ${offset}
    `;
  }
  return sql`
    select id, organization_id, device_id, printer_id, document_type,
           status, error, created_at, delivered_at, completed_at
    from public.print_jobs
    where organization_id = ${organizationId}
    order by created_at desc
    limit ${limit} offset ${offset}
  `;
}

/**
 * Update job status. Scoped to (jobId, organizationId, deviceId) — a device
 * may ONLY update jobs that belong to its own organization AND were
 * dispatched to it.
 *
 * `error` is `string | null` (not `string | undefined`) so every value passed
 * to the postgres.js `sql` tag is a concrete `string` or `null` — postgres.js
 * rejects `undefined` in interpolation tuples.
 */
export async function updateJobStatus(
  jobId: string,
  status: JobStatus,
  error: string | null,
  organizationId: string,
  deviceId: string
) {
  const rows = await sql`
    update public.print_jobs
    set status = ${status},
        error = ${error},
        delivered_at = case when ${status} = 'delivered' then now() else delivered_at end,
        completed_at = case when ${status} = 'completed' then now() else completed_at end
    where id = ${jobId}
      and organization_id = ${organizationId}
      and device_id = ${deviceId}
    returning *
  `;
  return rows[0] ?? null;
}

/**
 * Append an attempt row with the next sequential attempt_number for the job.
 * `error` is `string | null` for the same postgres.js typing reason as above.
 */
export async function recordAttempt(
  jobId: string,
  status: string,
  error: string | null = null
) {
  const rows = await sql`
    insert into public.print_job_attempts
      (job_id, attempt_number, status, error, ended_at)
    values
      (${jobId},
       (select coalesce(max(attempt_number), 0) + 1
        from public.print_job_attempts where job_id = ${jobId}),
       ${status}, ${error}, now())
    returning *
  `;
  return rows[0];
}

export async function cancelJob(jobId: string, organizationId: string) {
  const rows = await sql`
    update public.print_jobs
    set status = 'cancelled'
    where id = ${jobId}
      and organization_id = ${organizationId}
      and status in ('pending','queued','delivered')
    returning *
  `;
  return rows[0] ?? null;
}

/**
 * Reap jobs that were dispatched but never ACKed — stuck in
 * queued/delivered/printing past the threshold. Marks them failed with
 * "ack timeout", records an attempt, and (by default) releases the quota
 * unit that was charged at enqueue.
 *
 * Concurrency-safe: the UPDATE is guarded by the same status set, so a
 * second concurrent call matches 0 rows. Returns the reaped job ids.
 *
 * Single-instance design — called on an interval from index.ts. For
 * multi-instance, add `FOR UPDATE SKIP LOCKED` (the status guard already
 * prevents double-processing; SKIP LOCKED just avoids redundant scans).
 */
export async function reapStuckJobs(
  opts: { stuckMinutes?: number; releaseQuota?: boolean } = {}
): Promise<string[]> {
  const stuckMinutes = Math.max(1, Math.floor(opts.stuckMinutes ?? 10));
  const releaseQuota = opts.releaseQuota ?? true;

  const rows = await sql`
    update public.print_jobs
    set status = 'failed',
        error = 'ack timeout',
        completed_at = now()
    where status in ('queued','delivered','printing')
      and created_at < now() - (${stuckMinutes} * interval '1 minute')
    returning id, organization_id, created_at
  `;

  if (rows.length === 0) return [];

  for (const r of rows) {
    await recordAttempt(r.id, "failed", "ack timeout").catch(() => {});
    if (releaseQuota) {
      await sql`
        update public.usage_records
        set jobs_submitted = greatest(jobs_submitted - 1, 0)
        where organization_id = ${r.organization_id}
          and day = (${r.created_at}::timestamptz)::date
      `;
    }
  }

  return rows.map((r: any) => r.id);
}