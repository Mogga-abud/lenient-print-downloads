import jwt from "jsonwebtoken";
import type { FastifyRequest, FastifyReply } from "fastify";
import { getMembership, type OrgRole } from "./members.js";
import { audit } from "./audit.js";

const secret = process.env.USER_JWT_SECRET;
if (!secret || secret.length < 32) {
  throw new Error("USER_JWT_SECRET is not set or shorter than 32 characters");
}
const USER_JWT_SECRET: string = secret;
const ACCESS_TTL_MIN = Number(process.env.USER_ACCESS_TTL_MIN) || 15;

export interface UserJwtPayload {
  sub: string;       // user id
  org: string;       // organization id
  role: OrgRole;
  typ: "user";
}

export function signAccessToken(p: { userId: string; organizationId: string; role: OrgRole }): string {
  const payload: UserJwtPayload = { sub: p.userId, org: p.organizationId, role: p.role, typ: "user" };
  return jwt.sign(payload, USER_JWT_SECRET, { expiresIn: ACCESS_TTL_MIN * 60 });
}

export function verifyAccessToken(token: string): UserJwtPayload | null {
  try {
    const d = jwt.verify(token, USER_JWT_SECRET) as any;
    if (d && typeof d.sub === "string" && typeof d.org === "string" && d.typ === "user") {
      return d as UserJwtPayload;
    }
    return null;
  } catch { return null; }
}

declare module "fastify" {
  interface FastifyRequest {
    auth?: { userId: string; organizationId: string; role: OrgRole };
  }
}

export async function requireUser(req: FastifyRequest, reply: FastifyReply) {
  const header = req.headers.authorization;
  if (!header?.startsWith("Bearer ")) {
    return reply.code(401).send({ error: "Missing Authorization header" });
  }
  const token = header.slice(7).trim();
  const payload = verifyAccessToken(token);
  if (!payload) {
    void audit({ organizationId: null, actorType: "system", action: "auth.user_failed",
      metadata: { reason: "invalid_or_expired", path: req.url } });
    return reply.code(401).send({ error: "Invalid or expired token" });
  }
  // Confirm the membership still exists (role may have changed / been removed).
  const m = await getMembership(payload.sub);
  if (!m || m.organization_id !== payload.org) {
    return reply.code(401).send({ error: "Session no longer valid" });
  }
  req.auth = { userId: payload.sub, organizationId: m.organization_id, role: m.role };
}

export function requireRole(...roles: OrgRole[]) {
  return async (req: FastifyRequest, reply: FastifyReply) => {
    if (!req.auth) return reply.code(401).send({ error: "Not authenticated" });
    if (!roles.includes(req.auth.role)) {
      void audit({ organizationId: req.auth.organizationId, actorType: "user", actorId: req.auth.userId,
        action: "auth.role_denied", metadata: { required: roles, actual: req.auth.role, path: req.url } });
      return reply.code(403).send({ error: "Insufficient permissions" });
    }
  };
}