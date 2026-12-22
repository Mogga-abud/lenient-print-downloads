import postgres from "postgres";
import { readFileSync, writeFileSync } from "node:fs";
import { randomBytes, createHash } from "node:crypto";

const env = Object.fromEntries(
  readFileSync(".env", "utf8")
    .split(/\r?\n/)
    .filter((l) => l && !l.startsWith("#") && l.includes("="))
    .map((l) => { const i = l.indexOf("="); return [l.slice(0, i).trim(), l.slice(i + 1).trim()]; })
);
const sql = postgres(env.DATABASE_URL_DIRECT || env.DATABASE_URL);

await sql`update public.api_keys set revoked_at = now() where id = 'a825976b-7086-464f-b5b0-a4cb6376b36c' and revoked_at is null`;

const plaintext = "lpk_live_" + randomBytes(32).toString("hex");
const keyHash = createHash("sha256").update(plaintext).digest("hex");
const [key] = await sql`
  insert into public.api_keys (organization_id, name, key_hash, key_prefix, environment)
  values ('db254109-1811-4ac1-b044-97b625678f6e', 'Production key (final)', ${keyHash}, 'lpk_live', 'production')
  returning id, key_prefix, created_at
`;
writeFileSync(".new-api-key.tmp", plaintext, { mode: 0o600 });
console.log("NEW KEY ID:", JSON.stringify(key));
console.log("Plaintext NOT printed. Run: Get-Content .new-api-key.tmp | Set-Clipboard");
await sql.end();
