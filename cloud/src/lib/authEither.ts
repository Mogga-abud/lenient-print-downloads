// cloud/src/lib/authEither.ts
//
// Combined preHandler: accepts either an API key (Bearer lpk_live_…, the
// existing clients — POS/local-server) or a session access JWT (Bearer eyJ…,
// the customer dashboard). Sets req.apiKey OR req.auth accordingly.
//
// API-key path is unchanged (apiKeyAuth — format, hash, revoked, per-key
// rate limit). Session path: verify user JWT, re-check membership.

import type { FastifyRequest, FastifyReply } from "fastify";
import { apiKeyAuth } from "./auth.js";
import { verifyAccessToken } from "./authUser.js";
import { getMembership, type OrgRole } from "./members.js";
import { audit } from "./audit.js";

declare module "fastify" {
  interface FastifyRequest {
    auth?: { userId: string; organizationId: string; role: OrgRole };
  }
}

export async function authEither(req: FastifyRequest, reply: FastifyReply) {
  const header = req.headers.authorization;
  if (!header || !header.startsWith("Bearer ")) {
    return reply.code(401).send({ error: "Missing Authorization header" });
  }
  const token = header.slice("Bearer ".length).trim();

  if (token.startsWith("lpk_")) {
    // Existing API-key path — format, hash lookup, revoked check, per-key limit.
    return apiKeyAuth(req, reply);
  }

  // Session access JWT path (dashboard)
  const payload = verifyAccessToken(token);
  if (!payload) {
    void audit({
      organizationId: null,
      actorType: "system",
      action: "auth.user_failed",
      metadata: { reason: "invalid_or_expired", path: req.url },
    });
    return reply.code(401).send({ error: "Invalid or expired token" });
  }
  const m = await getMembership(payload.sub);
  if (!m || m.organization_id !== payload.org) {
    return reply.code(401).send({ error: "Session no longer valid" });
  }
  req.auth = {
    userId: payload.sub,
    organizationId: m.organization_id,
    role: m.role,
  };
}

/** For session users: require one of the given roles. API keys bypass (existing behaviour). */
export function requireWriteRole(...roles: OrgRole[]) {
  return async (req: FastifyRequest, reply: FastifyReply) => {
    if (req.apiKey) return; // API key — unchanged
    if (!req.auth) return reply.code(401).send({ error: "Not authenticated" });
    if (!roles.includes(req.auth.role)) {
      void audit({
        organizationId: req.auth.organizationId,
        actorType: "user",
        actorId: req.auth.userId,
        action: "auth.role_denied",
        metadata: { required: roles, actual: req.auth.role, path: req.url },
      });
      return reply.code(403).send({ error: "Insufficient permissions" });
    }
  };
}

/** Resolve the organization id from whichever auth path succeeded. */
export function getOrgId(req: FastifyRequest): string {
  const id = req.apiKey?.organizationId ?? req.auth?.organizationId;
  if (!id) throw new Error("authEither: no organization resolved");
  return id;
}