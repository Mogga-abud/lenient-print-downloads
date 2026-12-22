import postgres from "postgres";
import { readFileSync } from "node:fs";

const env = Object.fromEntries(
  readFileSync(".env", "utf8")
    .split(/\r?\n/)
    .filter((l) => l && !l.startsWith("#") && l.includes("="))
    .map((l) => { const i = l.indexOf("="); return [l.slice(0, i).trim(), l.slice(i + 1).trim()]; })
);

const sql = postgres(env.DATABASE_URL_DIRECT || env.DATABASE_URL);

const rows = await sql`
  select id, organization_id, name, key_prefix, revoked_at, last_used_at
  from public.api_keys
  where key_hash = encode(digest('lpk_live_bootstrap_key_do_not_use_in_production', 'sha256'), 'hex')
`;
console.log(JSON.stringify(rows, null, 2));
await sql.end();
