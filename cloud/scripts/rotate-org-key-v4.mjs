import postgres from "postgres";
import { readFileSync, writeFileSync } from "node:fs";
import { randomBytes, createHash } from "node:crypto";
const env = Object.fromEntries(
  readFileSync(".env", "utf8").split(/\r?\n/)
    .filter((l) => l && !l.startsWith("#") && l.includes("="))
    .map((l) => { const i = l.indexOf("="); return [l.slice(0, i).trim(), l.slice(i + 1).trim()]; })
);
const sql = postgres(env.DATABASE_URL_DIRECT || env.DATABASE_URL);

// revoke the lost-plaintext key
await sql`update public.api_keys set revoked_at = now() where id = '326462c3-297d-4375-b163-2c338586d8bc' and revoked_at is null`;

const plaintext = "lpk_live_" + randomBytes(32).toString("hex");
const keyHash = createHash("sha256").update(plaintext).digest("hex");
const [key] = await sql`
  insert into public.api_keys (organization_id, name, key_hash, key_prefix, environment)
  values ('db254109-1811-4ac1-b044-97b625678f6e', 'Production key (v4)', ${keyHash}, 'lpk_live', 'production')
  returning id, key_prefix, created_at
`;
writeFileSync(".new-api-key.tmp", plaintext, { mode: 0o600 });
console.log("NEW KEY ID:", JSON.stringify(key));
console.log("Plaintext written to cloud/.new-api-key.tmp — DO NOT paste it to chat.");
await sql.end();
