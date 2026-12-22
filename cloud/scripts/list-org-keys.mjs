import postgres from "postgres";
import { readFileSync } from "node:fs";
const env = Object.fromEntries(
  readFileSync(".env", "utf8").split(/\r?\n/)
    .filter((l) => l && !l.startsWith("#") && l.includes("="))
    .map((l) => { const i = l.indexOf("="); return [l.slice(0, i).trim(), l.slice(i + 1).trim()]; })
);
const sql = postgres(env.DATABASE_URL_DIRECT || env.DATABASE_URL);
const rows = await sql`
  select id, name, key_prefix, revoked_at, created_at, last_used_at
  from public.api_keys
  where organization_id = 'db254109-1811-4ac1-b044-97b625678f6e'
  order by created_at
`;
console.log(JSON.stringify(rows, null, 2));
await sql.end();
