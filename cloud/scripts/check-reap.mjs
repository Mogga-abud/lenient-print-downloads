import postgres from "postgres";
import { readFileSync } from "node:fs";
const env = Object.fromEntries(readFileSync(".env","utf8").split(/\r?\n/).filter(l=>l&&!l.startsWith("#")&&l.includes("=")).map(l=>{const i=l.indexOf("=");return [l.slice(0,i).trim(),l.slice(i+1).trim()];}));
const sql = postgres(env.DATABASE_URL_DIRECT || env.DATABASE_URL);
const att = await sql`select job_id, attempt_number, status, error, ended_at from public.print_job_attempts where job_id = 'd00ca373-6e12-4951-b431-5a80a33a9b2e'`;
console.log("attempts:", att);
const usage = await sql`select day, jobs_submitted from public.usage_records where organization_id='db254109-1811-4ac1-b044-97b625678f6e' order by day desc limit 3`;
console.log("usage:", usage);
await sql.end();
