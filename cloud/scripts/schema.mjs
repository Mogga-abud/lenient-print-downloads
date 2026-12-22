import postgres from "postgres";
import { readFileSync } from "node:fs";

const env = Object.fromEntries(
  readFileSync(".env", "utf8")
    .split(/\r?\n/)
    .filter((l) => l && !l.startsWith("#") && l.includes("="))
    .map((l) => { const i = l.indexOf("="); return [l.slice(0, i).trim(), l.slice(i + 1).trim()]; })
);
const sql = postgres(env.DATABASE_URL_DIRECT || env.DATABASE_URL);

const org = await sql`
  select column_name, data_type, is_nullable, column_default
  from information_schema.columns
  where table_schema='public' and table_name='organizations'
  order by ordinal_position
`;
const key = await sql`
  select column_name, data_type, is_nullable, column_default
  from information_schema.columns
  where table_schema='public' and table_name='api_keys'
  order by ordinal_position
`;
console.log("ORGANIZATIONS:", JSON.stringify(org, null, 2));
console.log("API_KEYS:", JSON.stringify(key, null, 2));
await sql.end();
