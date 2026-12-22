// cloud/src/routes/auth.ts

import type { FastifyInstance } from "fastify";
import { randomBytes, createHash } from "node:crypto";
import { sql } from "../lib/db.js";
import { hashPassword, verifyPassword } from "../lib/passwords.js";
import { findUserByEmail, findUserById, updateUserPassword } from "../lib/users.js";
import { createSession, rotateSession, revokeSessionByToken, revokeAllUserSessions } from "../lib/sessions.js";
import { getMembership } from "../lib/members.js";
import { signAccessToken, requireUser } from "../lib/authUser.js";
import { audit } from "../lib/audit.js";

const RESET_TTL_MIN = 30;

function sha256(s: string): string {
  return createHash("sha256").update(s).digest("hex");
}

function publicUser(u: any) {
  return {
    id: u.id,
    email: u.email,
    full_name: u.full_name,
    phone: u.phone,
    country: u.country,
    created_at: u.created_at,
  };
}

export async function authRoutes(app: FastifyInstance) {
  // ------------------------------------------------------------------ signup
  app.post(
    "/api/v1/auth/signup",
    {
      config: { rateLimit: { max: 5, timeWindow: "1 hour" } },
      schema: {
        body: {
          type: "object",
          required: ["email", "password", "full_name", "business_name", "terms_accepted"],
          properties: {
            email: { type: "string", minLength: 3, maxLength: 254 },
            password: { type: "string", minLength: 8, maxLength: 200 },
            confirm_password: { type: "string" },
            full_name: { type: "string", minLength: 1, maxLength: 200 },
            business_name: { type: "string", minLength: 1, maxLength: 200 },
            country: { type: "string", maxLength: 100 },
            phone: { type: "string", maxLength: 40 },
            terms_accepted: { type: "boolean" },
          },
        },
      },
    },
    async (req: any, reply) => {
      const b = req.body;
      if (b.terms_accepted !== true) {
        return reply.code(400).send({ error: "Terms must be accepted" });
      }
      if (b.confirm_password !== undefined && b.confirm_password !== b.password) {
        return reply.code(400).send({ error: "Passwords do not match" });
      }
      const email = String(b.email).trim().toLowerCase();
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
        return reply.code(400).send({ error: "Invalid email" });
      }

      const existing = await findUserByEmail(email);
      if (existing) {
        return reply.code(409).send({ error: "Email already registered" });
      }

      const passwordHash = await hashPassword(b.password);

      try {
        const result = await sql.begin(async (tx) => {
          const [user] = await tx`
            insert into public.users (email, password_hash, full_name, phone, country)
            values (${email}, ${passwordHash}, ${b.full_name}, ${b.phone ?? null}, ${b.country ?? null})
            returning *
          `;
          const [org] = await tx`
            insert into public.organizations (name, plan, owner_user_id, country, phone)
            values (${b.business_name}, 'free', ${user.id}, ${b.country ?? null}, ${b.phone ?? null})
            returning *
          `;
          await tx`
            insert into public.organization_members (organization_id, user_id, role)
            values (${org.id}, ${user.id}, 'owner')
          `;
          return { user, org };
        });

        const { refreshToken } = await createSession({
          userId: result.user.id,
          organizationId: result.org.id,
          userAgent: req.headers["user-agent"] ?? null,
          ip: req.ip,
        });
        const accessToken = signAccessToken({
          userId: result.user.id,
          organizationId: result.org.id,
          role: "owner",
        });

        void audit({
          organizationId: result.org.id,
          actorType: "user",
          actorId: result.user.id,
          action: "auth.signup",
        });

        return reply.code(201).send({
          user: publicUser(result.user),
          organization: {
            id: result.org.id,
            name: result.org.name,
            plan: result.org.plan,
          },
          access_token: accessToken,
          refresh_token: refreshToken,
        });
      } catch (e: any) {
        if (String(e?.code) === "23505") {
          return reply.code(409).send({ error: "Email already registered" });
        }
        req.log.error({ err: e?.message }, "signup failed");
        return reply.code(500).send({ error: "Signup failed" });
      }
    }
  );

  // ------------------------------------------------------------------ login
  app.post(
    "/api/v1/auth/login",
    {
      config: { rateLimit: { max: 10, timeWindow: "1 minute" } },
      schema: {
        body: {
          type: "object",
          required: ["email", "password"],
          properties: {
            email: { type: "string" },
            password: { type: "string" },
          },
        },
      },
    },
    async (req: any, reply) => {
      const { email, password } = req.body;
      const user = await findUserByEmail(email);
      const ok = user ? await verifyPassword(password, user.password_hash) : false;
      if (!user || !ok) {
        void audit({
          organizationId: null,
          actorType: "system",
          action: "auth.login_failed",
          metadata: { email_domain: String(email).split("@")[1] ?? null },
        });
        return reply.code(401).send({ error: "Invalid email or password" });
      }

      const m = await getMembership(user.id);
      if (!m) {
        return reply.code(403).send({ error: "No organization for this account" });
      }

      const { refreshToken } = await createSession({
        userId: user.id,
        organizationId: m.organization_id,
        userAgent: req.headers["user-agent"] ?? null,
        ip: req.ip,
      });
      const accessToken = signAccessToken({
        userId: user.id,
        organizationId: m.organization_id,
        role: m.role,
      });

      void audit({
        organizationId: m.organization_id,
        actorType: "user",
        actorId: user.id,
        action: "auth.login",
      });

      return reply.send({
        user: publicUser(user),
        organization: {
          id: m.organization_id,
          name: m.organization_name,
          plan: m.plan,
        },
        role: m.role,
        access_token: accessToken,
        refresh_token: refreshToken,
      });
    }
  );

  // ------------------------------------------------------------------ refresh
  app.post(
    "/api/v1/auth/refresh",
    {
      schema: {
        body: {
          type: "object",
          required: ["refresh_token"],
          properties: { refresh_token: { type: "string" } },
        },
      },
    },
    async (req: any, reply) => {
      const rotated = await rotateSession(req.body.refresh_token, {
        userAgent: req.headers["user-agent"] ?? null,
        ip: req.ip,
      });
      if (!rotated) {
        return reply.code(401).send({ error: "Invalid or expired refresh token" });
      }
      const m = await getMembership(rotated.session.user_id);
      if (!m) {
        return reply.code(401).send({ error: "Session no longer valid" });
      }
      const accessToken = signAccessToken({
        userId: rotated.session.user_id,
        organizationId: m.organization_id,
        role: m.role,
      });
      return reply.send({
        access_token: accessToken,
        refresh_token: rotated.refreshToken,
        role: m.role,
      });
    }
  );

  // ------------------------------------------------------------------ logout
  app.post(
    "/api/v1/auth/logout",
    {
      schema: {
        body: {
          type: "object",
          properties: { refresh_token: { type: "string" } },
        },
      },
    },
    async (req: any) => {
      if (req.body?.refresh_token) {
        await revokeSessionByToken(req.body.refresh_token);
      }
      return { success: true };
    }
  );

  // ------------------------------------------------------------------ logout-all
  app.post("/api/v1/auth/logout-all", { preHandler: requireUser }, async (req: any) => {
    const n = await revokeAllUserSessions(req.auth.userId);
    return { success: true, revoked_sessions: n };
  });

  // ------------------------------------------------------------------ forgot password
  app.post(
    "/api/v1/auth/forgot-password",
    {
      config: { rateLimit: { max: 3, timeWindow: "15 minutes" } },
      schema: {
        body: {
          type: "object",
          required: ["email"],
          properties: { email: { type: "string" } },
        },
      },
    },
    async (req: any) => {
      const user = await findUserByEmail(req.body.email);
      if (user) {
        const token = randomBytes(32).toString("base64url");
        const expiresAt = new Date(Date.now() + RESET_TTL_MIN * 60 * 1000);
        await sql`
          insert into public.password_reset_tokens (user_id, token_hash, expires_at)
          values (${user.id}, ${sha256(token)}, ${expiresAt})
        `;
        // Email transport — console stub for now; wire Resend/SMTP later.
        req.log.info(
          { reset_link: `https://lenientprint.com/reset-password?token=${token}` },
          "password reset link (dev stub)"
        );
        void audit({
          organizationId: null,
          actorType: "system",
          action: "auth.password_reset_requested",
          metadata: { user_id: user.id },
        });
      }
      return { success: true };
    }
  );

  // ------------------------------------------------------------------ reset password
  app.post(
    "/api/v1/auth/reset-password",
    {
      schema: {
        body: {
          type: "object",
          required: ["token", "password"],
          properties: {
            token: { type: "string" },
            password: { type: "string", minLength: 8 },
          },
        },
      },
    },
    async (req: any, reply) => {
      const h = sha256(req.body.token);
      const rows = await sql`
        update public.password_reset_tokens
        set used_at = now()
        where token_hash = ${h} and used_at is null and expires_at > now()
        returning user_id
      `;
      if (rows.length === 0) {
        return reply.code(400).send({ error: "Invalid or expired reset token" });
      }
      const userId = rows[0].user_id;
      await updateUserPassword(userId, await hashPassword(req.body.password));
      await revokeAllUserSessions(userId);
      void audit({
        organizationId: null,
        actorType: "system",
        action: "auth.password_reset",
        metadata: { user_id: userId },
      });
      return { success: true };
    }
  );

  // ------------------------------------------------------------------ change password
  app.post(
    "/api/v1/auth/change-password",
    {
      preHandler: requireUser,
      schema: {
        body: {
          type: "object",
          required: ["current_password", "new_password"],
          properties: {
            current_password: { type: "string" },
            new_password: { type: "string", minLength: 8 },
          },
        },
      },
    },
    async (req: any, reply) => {
      const user = await findUserById(req.auth.userId);
      if (!user) return reply.code(404).send({ error: "User not found" });
      if (!(await verifyPassword(req.body.current_password, user.password_hash))) {
        return reply.code(401).send({ error: "Current password is incorrect" });
      }
      await updateUserPassword(user.id, await hashPassword(req.body.new_password));
      await revokeAllUserSessions(user.id);
      return { success: true };
    }
  );

  // ------------------------------------------------------------------ me
  app.get("/api/v1/me", { preHandler: requireUser }, async (req: any) => {
    const user = await findUserById(req.auth.userId);
    const m = await getMembership(req.auth.userId);
    return {
      user: user ? publicUser(user) : null,
      organization: m
        ? { id: m.organization_id, name: m.organization_name, plan: m.plan }
        : null,
      role: req.auth.role,
    };
  });
}