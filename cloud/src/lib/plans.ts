// src/lib/plans.ts
import { sql } from "./db.js";

export interface PlanRow {
  slug: string;
  name: string;
  monthly_limit: number;
  max_devices: number;
  price_cents: number;
  features: any;
}

export async function getPlanRow(slug: string): Promise<PlanRow | null> {
  const rows = await sql`select * from public.plans where slug = ${slug} limit 1`;
  return (rows[0] as PlanRow) ?? null;
}

export async function listPlans(): Promise<PlanRow[]> {
  return sql`select * from public.plans order by monthly_limit asc` as any;
}