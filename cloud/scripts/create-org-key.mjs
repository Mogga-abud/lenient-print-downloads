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

const ORG_NAME = process.env.NEW_ORG_NAME || "NotionTech (production)";
const KEY_NAME = process.env.NEW_KEY_NAME || "Production key";
const PLAN     = process.env.NEW_ORG_PLAN || "free";

// lpk_live_ + 32 hex bytes (64 chars) — adjust suffix if format check differs
const plaintext = "lpk_live_" + randomBytes(32).toString("hex");
const keyHash = createHash("sha256").update(plaintext).digest("hex");

const [org] = await sql`
  insert into public.organizations (name, plan)
  values (${ORG_NAME}, ${PLAN})
  returning id, name, plan, created_at
`;

const [key] = await sql`
  insert into public.api_keys (organization_id, name, key_hash, key_prefix, environment)
  values (${org.id}, ${KEY_NAME}, ${keyHash}, 'lpk_live', 'production')
  returning id, key_prefix, created_at
`;

console.log("ORG:", JSON.stringify(org, null, 2));
console.log("KEY:", JSON.stringify(key, null, 2));
console.log("PLAINTEXT (store now, never shown again):");
console.log(plaintext);

await sql.end();
