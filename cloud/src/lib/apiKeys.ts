// cloud/src/lib/apiKeys.ts

import { createHash, randomBytes } from "node:crypto";
import { sql } from "./db.js";

export interface ApiKeyRow {
  id: string;
  organization_id: string;
  name: string;
  key_prefix: string;
  environment: "test" | "production";
  created_at: string;
}

export interface CreatedApiKey extends ApiKeyRow {
  plaintext: string;
}

export function generateApiKey() {
  const random = randomBytes(24).toString("hex");
  const plaintext = `lpk_live_${random}`;
  const hash = createHash("sha256").update(plaintext).digest("hex");
  const prefix = plaintext.slice(0, 8);
  return { plaintext, hash, prefix };
}

export function hashApiKey(plaintext: string): string {
  return createHash("sha256").update(plaintext).digest("hex");
}

export async function createApiKey(
  organizationId: string,
  name: string,
  environment: "test" | "production" = "production"
): Promise<CreatedApiKey> {
  const { plaintext, hash, prefix } = generateApiKey();

  const rows = await sql<ApiKeyRow[]>`
    insert into public.api_keys (organization_id, name, key_hash, key_prefix, environment)
    values (${organizationId}, ${name}, ${hash}, ${prefix}, ${environment})
    returning id, organization_id, name, key_prefix, environment, created_at
  `;

  const row = rows[0];
  return {
    id: row.id,
    organization_id: row.organization_id,
    name: row.name,
    key_prefix: row.key_prefix,
    environment: row.environment,
    created_at: row.created_at,
    plaintext,
  };
}

export async function listApiKeys(organizationId: string): Promise<ApiKeyRow[]> {
  return sql<ApiKeyRow[]>`
    select id, organization_id, name, key_prefix, environment,
           revoked_at, last_used_at, created_at
    from public.api_keys
    where organization_id = ${organizationId}
    order by created_at desc
  `;
}

export async function revokeApiKey(id: string, organizationId: string): Promise<boolean> {
  const rows = await sql`
    update public.api_keys
    set revoked_at = now()
    where id = ${id} and organization_id = ${organizationId} and revoked_at is null
    returning id
  `;
  return rows.length > 0;
}

export async function findApiKeyByHash(hash: string) {
  const rows = await sql`
    select id, organization_id, environment, revoked_at
    from public.api_keys
    where key_hash = ${hash}
    limit 1
  `;
  return rows[0] ?? null;
}

export async function touchApiKey(id: string) {
  await sql`update public.api_keys set last_used_at = now() where id = ${id}`;
}

/**
 * Throttled variant: only updates last_used_at if it is older than 1 minute.
 * Under load (every authenticated request touches the key) this avoids a
 * write per request contending with reads on the same row.
 */
export async function touchApiKeyThrottled(id: string) {
  await sql`
    update public.api_keys
    set last_used_at = now()
    where id = ${id}
      and (last_used_at is null or last_used_at < now() - interval '1 minute')
  `;
}