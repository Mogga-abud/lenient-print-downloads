import postgres from "postgres";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import path from "node:path";

const env = Object.fromEntries(
  readFileSync(".env","utf8").split(/\r?\n/).filter(l=>l&&!l.startsWith("#")&&l.includes("=")).map(l=>{const i=l.indexOf("=");return [l.slice(0,i).trim(),l.slice(i+1).trim()];})
);
process.env.DATABASE_URL = env.DATABASE_URL_DIRECT || env.DATABASE_URL;

const modUrl = pathToFileURL(path.resolve("dist/lib/printJobs.js")).href;
const { reapStuckJobs } = await import(modUrl);

const ids = await reapStuckJobs({ stuckMinutes: 10, releaseQuota: true });
console.log("reaped:", ids);

const sql = postgres(process.env.DATABASE_URL);
const rows = await sql`select id,status,error,completed_at from public.print_jobs where id = any(${ids})`;
console.log(rows);
await sql.end();
