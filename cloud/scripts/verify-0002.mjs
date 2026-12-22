import postgres from "postgres";
import { readFileSync } from "node:fs";
const url = readFileSync("E:/dev/lenient-print-service/.staging-db-url.txt","utf8").trim();
const sql = postgres(url);

const plans = await sql`select slug, name, monthly_limit, max_devices from public.plans order by slug`;
console.log("PLANS:", plans);

const users = await sql`select count(*)::int as n from public.users`;
console.log("users rows:", users[0].n);

const sess = await sql`select count(*)::int as n from public.sessions`;
console.log("sessions rows:", sess[0].n);

const prt = await sql`select count(*)::int as n from public.password_reset_tokens`;
console.log("reset tokens rows:", prt[0].n);

const memcols = await sql`select column_name from information_schema.columns where table_schema='public' and table_name='organization_members' order by ordinal_position`;
console.log("org_members cols:", memcols.map(c=>c.column_name).join(", "));

const memc = await sql`select conname, pg_get_constraintdef(oid) as def from pg_constraint where conrelid='public.organization_members'::regclass`;
console.log("org_members constraints:\n" + memc.map(c=>`${c.conname}: ${c.def}`).join("\n"));

const orgcols = await sql`select column_name from information_schema.columns where table_schema='public' and table_name='organizations' order by ordinal_position`;
console.log("org cols:", orgcols.map(c=>c.column_name).join(", "));

const ptcols = await sql`select column_name from information_schema.columns where table_schema='public' and table_name='device_pairing_tokens' order by ordinal_position`;
console.log("pairing cols:", ptcols.map(c=>c.column_name).join(", "));

await sql.end();
