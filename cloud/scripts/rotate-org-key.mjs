import postgres from "postgres";
import { readFileSync } from "node:fs";
import { randomBytes, createHash } from "node:crypto";

const env = Object.fromEntries(
  readFileSync(".env", "utf8")
    .split(/\r?\n/)
    .filter((l) => l && !l.startsWith("#") && l.includes("="))
    .map((l) => { const i = l.indexOf("="); return [l.slice(0, i).trim(), l.slice(i + 1).trim()]; })
);
const sql = postgres(env.DATABASE_URL_DIRECT || env.DATABASE_URL);

// 1. revoke the leaked key
await sql`update public.api_keys set revoked_at = now() where id = 'a589aed7-0caa-425c-8dea-f68ff74dd77b' and revoked_at is null`;

// 2. insert a fresh key for the same org, print nothing secret
const plaintext = "lpk_live_" + randomBytes(32).toString("hex");
const keyHash = createHash("sha256").update(plaintext).digest("hex");
const [key] = await sql`
  insert into public.api_keys (organization_id, name, key_hash, key_prefix, environment)
  values ('db254109-1811-4ac1-b044-97b625678f6e', 'Production key (rotated)', ${keyHash}, 'lpk_live', 'production')
  returning id, key_prefix, created_at
`;
console.log("NEW KEY ID:", JSON.stringify(key));

// 3. write plaintext to a local file, not stdout
import { writeFileSync } from "node:fs";
writeFileSync(".new-api-key.tmp", plaintext, { mode: 0o600 });
console.log("Plaintext written to cloud/.new-api-key.tmp (chmod 600). Move it to your client config and delete the file.");
await sql.end();
