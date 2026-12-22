// cloud/src/lib/usage.ts

import { sql } from "./db.js";
import { getPlanRow } from "./plans.js";

// Fallback map — used only if the `plans` table has no row for the plan slug.
// The source of truth is now public.plans (seeded by migration 0002).
export const PLAN_LIMITS: Record<string, number> = {
  free: 100,
  starter: 5_000,
  professional: 50_000,
  enterprise: -1, // unlimited
};

export async function incrementUsage(organizationId: string, count = 1) {
  await sql`
    insert into public.usage_records (organization_id, day, jobs_submitted)
    values (${organizationId}, current_date, ${count})
    on conflict (organization_id, day)
    do update set jobs_submitted = public.usage_records.jobs_submitted + ${count}
  `;
}

export async function getMonthlyUsage(organizationId: string): Promise<number> {
  const rows = await sql`
    select coalesce(sum(jobs_submitted), 0)::int as total
    from public.usage_records
    where organization_id = ${organizationId}
      and day >= date_trunc('month', current_date)
  `;
  return rows[0]?.total ?? 0;
}

export async function getDailyUsage(organizationId: string, days = 30) {
  return sql`
    select day, jobs_submitted
    from public.usage_records
    where organization_id = ${organizationId}
      and day >= current_date - ${days}::int
    order by day asc
  `;
}

export async function getPlan(organizationId: string): Promise<string> {
  const rows = await sql`
    select plan from public.organizations where id = ${organizationId} limit 1
  `;
  return rows[0]?.plan ?? "free";
}

/** Returns { allowed, used, limit, plan }. limit = -1 means unlimited. */
export async function checkPlanLimit(organizationId: string): Promise<{
  allowed: boolean;
  used: number;
  limit: number;
  plan: string;
}> {
  const plan = await getPlan(organizationId);

  // DB-driven limit (public.plans.monthly_limit) — falls back to the
  // hardcoded map if the row is absent (e.g. pre-migration DB).
  let limit: number;
  try {
    const row = await getPlanRow(plan);
    limit = row?.monthly_limit ?? PLAN_LIMITS[plan] ?? PLAN_LIMITS.free;
  } catch {
    limit = PLAN_LIMITS[plan] ?? PLAN_LIMITS.free;
  }

  const used = await getMonthlyUsage(organizationId);
  const allowed = limit < 0 || used < limit;
  return { allowed, used, limit, plan };
}