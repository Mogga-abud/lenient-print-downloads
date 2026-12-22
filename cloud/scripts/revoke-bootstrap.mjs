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
  update public.api_keys
  set revoked_at = now()
  where key_hash = encode(digest('lpk_live_bootstrap_key_do_not_use_in_production', 'sha256'), 'hex')
    and revoked_at is null
  returning id, key_prefix, revoked_at
`;
console.log(JSON.stringify(rows, null, 2));
await sql.end();
