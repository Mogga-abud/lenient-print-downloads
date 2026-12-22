import { randomBytes, createHash } from "node:crypto";
import { sql } from "./db.js";

const REFRESH_TTL_DAYS = Number(process.env.USER_REFRESH_TTL_DAYS) || 30;
const REFRESH_TTL_MS = REFRESH_TTL_DAYS * 24 * 60 * 60 * 1000;

function sha256(s: string): string {
  return createHash("sha256").update(s).digest("hex");
}

export interface SessionRow {
  id: string;
  user_id: string;
  organization_id: string | null;
  refresh_token_hash: string;
  user_agent: string | null;
  ip: string | null;
  created_at: string;
  expires_at: string;
  rotated_from: string | null;
  revoked_at: string | null;
}

/** Create a new session; returns the opaque refresh token (plaintext, shown once). */
export async function createSession(input: {
  userId: string;
  organizationId?: string | null;
  userAgent?: string | null;
  ip?: string | null;
}): Promise<{ session: SessionRow; refreshToken: string }> {
  const refreshToken = randomBytes(32).toString("base64url");
  const hash = sha256(refreshToken);
  const expiresAt = new Date(Date.now() + REFRESH_TTL_MS);
  const rows = await sql`
    insert into public.sessions
      (user_id, organization_id, refresh_token_hash, user_agent, ip, expires_at)
    values
      (${input.userId}, ${input.organizationId ?? null}, ${hash},
       ${input.userAgent ?? null}, ${input.ip ?? null}, ${expiresAt})
    returning *
  `;
  return { session: rows[0] as SessionRow, refreshToken };
}

/**
 * Rotate a refresh token: look up the session by hash. If it's revoked or
 * already rotated (reuse), revoke the whole family and return null.
 */
export async function rotateSession(
  refreshToken: string,
  ctx?: { userAgent?: string | null; ip?: string | null }
): Promise<{ session: SessionRow; refreshToken: string } | null> {
  const hash = sha256(refreshToken);
  const rows = await sql`
    select * from public.sessions where refresh_token_hash = ${hash} limit 1
  `;
  const existing = rows[0] as SessionRow | undefined;
  if (!existing) return null;

  if (existing.revoked_at || new Date(existing.expires_at) < new Date()) {
    // Reuse of a revoked/expired token → revoke the whole family (defence).
    await revokeSessionFamily(existing.user_id, existing.id);
    return null;
  }

  // Reuse detection: if this session was itself a rotation (rotated_from not
  // null) and a newer one exists for the same user, treat as reuse.
  const newer = await sql`
    select id from public.sessions
    where user_id = ${existing.user_id}
      and rotated_from = ${existing.id}
      and revoked_at is null
    limit 1
  `;
  if (newer.length > 0) {
    await revokeSessionFamily(existing.user_id, existing.id);
    return null;
  }

  // Mark old revoked, insert new (rotated_from = old id).
  await sql`update public.sessions set revoked_at = now() where id = ${existing.id}`;
  const newToken = randomBytes(32).toString("base64url");
  const newHash = sha256(newToken);
  const expiresAt = new Date(Date.now() + REFRESH_TTL_MS);
  const newRows = await sql`
    insert into public.sessions
      (user_id, organization_id, refresh_token_hash, user_agent, ip, expires_at, rotated_from)
    values
      (${existing.user_id}, ${existing.organization_id}, ${newHash},
       ${ctx?.userAgent ?? existing.user_agent}, ${ctx?.ip ?? existing.ip},
       ${expiresAt}, ${existing.id})
    returning *
  `;
  return { session: newRows[0] as SessionRow, refreshToken: newToken };
}

export async function revokeSessionByToken(refreshToken: string): Promise<boolean> {
  const hash = sha256(refreshToken);
  const rows = await sql`
    update public.sessions set revoked_at = now()
    where refresh_token_hash = ${hash} and revoked_at is null
    returning id
  `;
  return rows.length > 0;
}

export async function revokeSessionById(id: string, userId: string): Promise<boolean> {
  const rows = await sql`
    update public.sessions set revoked_at = now()
    where id = ${id} and user_id = ${userId} and revoked_at is null
    returning id
  `;
  return rows.length > 0;
}

export async function revokeAllUserSessions(userId: string): Promise<number> {
  const rows = await sql`
    update public.sessions set revoked_at = now()
    where user_id = ${userId} and revoked_at is null
    returning id
  `;
  return rows.length;
}

async function revokeSessionFamily(userId: string, _fromId: string): Promise<void> {
  await sql`
    update public.sessions set revoked_at = now()
    where user_id = ${userId} and revoked_at is null
  `;
}

export async function listUserSessions(userId: string): Promise<Array<Pick<SessionRow, "id" | "user_agent" | "ip" | "created_at" | "expires_at" | "revoked_at">>> {
  const rows = await sql`
    select id, user_agent, ip, created_at, expires_at, revoked_at
    from public.sessions
    where user_id = ${userId}
    order by created_at desc
    limit 50
  `;
  return rows as any;
}