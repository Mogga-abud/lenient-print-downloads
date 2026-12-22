import postgres from "postgres";
import { readFileSync } from "node:fs";
const env = Object.fromEntries(readFileSync(".env","utf8").split(/\r?\n/).filter(l=>l&&!l.startsWith("#")&&l.includes("=")).map(l=>{const i=l.indexOf("=");return [l.slice(0,i).trim(),l.slice(i+1).trim()];}));
const url = readFileSync("E:/dev/lenient-print-service/.staging-db-url.txt","utf8").trim();
if (!url.startsWith("postgresql://")) throw new Error("bad staging url");
const sqlFile = readFileSync("migrations/0002_customer_auth.sql","utf8");
const sql = postgres(url);
try {
  await sql.unsafe(sqlFile);
  console.log("0002 applied to STAGING");
  const t = await sql`select slug, monthly_limit from public.plans order by slug`;
  console.log("plans:", t.map(r=>`${r.slug}=${r.monthly_limit}`).join(", "));
  const u = await sql`select count(*)::int as n from public.users`;
  console.log("users table ok, rows:", u[0].n);
} finally { await sql.end(); }
