import { randomBytes, createHash } from "node:crypto";
import { sql } from "./db.js";

const PAIRING_TTL_MIN = Number(process.env.PAIRING_TOKEN_TTL_MINUTES) || 10;
const DEVICE_JWT_TTL_DAYS = Number(process.env.DEVICE_JWT_TTL_DAYS) || 7;

export function hashToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

/** Create a one-time pairing token for an organization. Returns the plaintext token. */
export async function createPairingToken(organizationId: string) {
  const token = randomBytes(24).toString("hex"); // 48 chars
  const expiresAt = new Date(Date.now() + PAIRING_TTL_MIN * 60 * 1000);
  await sql`
    insert into public.device_pairing_tokens (token, organization_id, expires_at)
    values (${hashToken(token)}, ${organizationId}, ${expiresAt})
  `;
  return { token, expires_at: expiresAt };
}

/** Claim a pairing token: create device + issue device JWT. Returns null if token invalid/expired/used. */
export async function claimDevice(
  pairingToken: string,
  deviceName: string,
  signJwt: (id: string, orgId: string) => string
) {
  const tokenHash = hashToken(pairingToken);
  const rows = await sql`
    update public.device_pairing_tokens
    set used_at = now()
    where token = ${tokenHash}
      and used_at is null
      and expires_at > now()
    returning organization_id
  `;
  if (rows.length === 0) return null;
  const organizationId = rows[0].organization_id;

  const deviceTokenSecret = randomBytes(32).toString("hex");
  const deviceTokenHash = hashToken(deviceTokenSecret);

  const devRows = await sql`
    insert into public.devices (organization_id, name, device_token_hash, status)
    values (${organizationId}, ${deviceName}, ${deviceTokenHash}, 'offline')
    returning id, name, organization_id, status, created_at
  `;
  const device = devRows[0];
  const jwt = signJwt(device.id, organizationId);
  return { device, jwt };
}

export async function listDevices(organizationId: string) {
  return sql`
    select id, name, status, last_seen_at, created_at
    from public.devices
    where organization_id = ${organizationId}
    order by created_at desc
  `;
}

export async function revokeDevice(deviceId: string, organizationId: string) {
  const rows = await sql`
    update public.devices
    set status = 'revoked'
    where id = ${deviceId} and organization_id = ${organizationId} and status != 'revoked'
    returning id
  `;
  return rows.length > 0;
}

/**
 * Update device online/offline status. Never overwrites a revoked device.
 */
export async function updateDeviceStatus(
  deviceId: string,
  status: "online" | "offline"
) {
  await sql`
    update public.devices
    set status = ${status}, last_seen_at = now()
    where id = ${deviceId} and status != 'revoked'
  `;
}

export async function getDeviceById(deviceId: string, organizationId: string) {
  const rows = await sql`
    select id, name, organization_id, status, last_seen_at
    from public.devices
    where id = ${deviceId} and organization_id = ${organizationId}
    limit 1
  `;
  return rows[0] ?? null;
}