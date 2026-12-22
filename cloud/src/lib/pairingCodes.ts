import { randomBytes, createHash } from "node:crypto";
import { sql } from "./db.js";
import { hashToken } from "./devices.js";

const ACTIVATION_TTL_MIN = 10;
// Crockford base32 alphabet (no I/L/O/U)
const ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";

function genCode(len = 8): string {
  const bytes = randomBytes(len);
  let out = "";
  for (let i = 0; i < len; i++) out += ALPHABET[bytes[i] % 32];
  return out;
}

/** Dashboard: create a one-time activation code for the org (returns plaintext once). */
export async function createActivationCode(organizationId: string, createdByUser: string) {
  const code = genCode(8);
  const expiresAt = new Date(Date.now() + ACTIVATION_TTL_MIN * 60 * 1000);
  await sql`
    insert into public.device_pairing_tokens
      (token, organization_id, expires_at, created_by_user, code_hash)
    values (${hashToken(code)}, ${organizationId}, ${expiresAt}, ${createdByUser}, ${hashToken(code)})
  `;
  return { code, expires_at: expiresAt };
}

/** Installer: consume an activation code → create device + sign device JWT. */
export async function consumeActivationCode(
  code: string,
  deviceName: string,
  signJwt: (deviceId: string, orgId: string) => string
) {
  const h = hashToken(code.trim().toUpperCase());
  const rows = await sql`
    update public.device_pairing_tokens
    set used_at = now()
    where token = ${h}
      and used_at is null
      and expires_at > now()
    returning organization_id
  `;
  if (rows.length === 0) return null;
  const organizationId = rows[0].organization_id as string;

  const deviceTokenHash = hashToken(randomBytes(32).toString("hex")); // satisfies NOT NULL; unused
  const devRows = await sql`
    insert into public.devices (organization_id, name, device_token_hash, status)
    values (${organizationId}, ${deviceName}, ${deviceTokenHash}, 'offline')
    returning id, name, organization_id, status, created_at
  `;
  const device = devRows[0];
  const jwt = signJwt(device.id, organizationId);
  return { device, jwt, organizationId };
}