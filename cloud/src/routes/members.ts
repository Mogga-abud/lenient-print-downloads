// cloud/src/routes/members.ts

import type { FastifyInstance } from "fastify";
import { requireUser, requireRole } from "../lib/authUser.js";
import {
  listMembers,
  addMember,
  updateMemberRole,
  removeMember,
  countOwners,
} from "../lib/members.js";
import { findUserByEmail } from "../lib/users.js";
import { audit } from "../lib/audit.js";

export async function memberRoutes(app: FastifyInstance) {
  // list members (any authenticated member)
  app.get(
    "/api/v1/organizations/members",
    { preHandler: [requireUser] },
    async (req: any) => {
      return { members: await listMembers(req.auth.organizationId) };
    }
  );

  // add a member by email (owner/admin)
  app.post(
    "/api/v1/organizations/members",
    {
      preHandler: [requireUser, requireRole("owner", "admin")],
      schema: {
        body: {
          type: "object",
          required: ["email", "role"],
          properties: {
            email: { type: "string" },
            role: { type: "string", enum: ["admin", "operator", "viewer"] },
          },
        },
      },
    },
    async (req: any, reply) => {
      const target = await findUserByEmail(req.body.email);
      if (!target) {
        return reply.code(404).send({ error: "User not found — they must sign up first" });
      }
      const row = await addMember(req.auth.organizationId, target.id, req.body.role);
      void audit({
        organizationId: req.auth.organizationId,
        actorType: "user",
        actorId: req.auth.userId,
        action: "member.added",
        targetType: "user",
        targetId: target.id,
        metadata: { role: req.body.role },
      });
      return reply.code(201).send({ member: row });
    }
  );

  // change a member's role (owner only)
  app.patch(
    "/api/v1/organizations/members/:userId",
    {
      preHandler: [requireUser, requireRole("owner")],
      schema: {
        body: {
          type: "object",
          required: ["role"],
          properties: {
            role: { type: "string", enum: ["admin", "operator", "viewer"] },
          },
        },
      },
    },
    async (req: any, reply) => {
      if (req.params.userId === req.auth.userId) {
        return reply.code(400).send({ error: "Cannot change your own role" });
      }
      const row = await updateMemberRole(
        req.auth.organizationId,
        req.params.userId,
        req.body.role
      );
      if (!row) return reply.code(404).send({ error: "Member not found" });
      void audit({
        organizationId: req.auth.organizationId,
        actorType: "user",
        actorId: req.auth.userId,
        action: "member.role_changed",
        targetType: "user",
        targetId: req.params.userId,
        metadata: { role: req.body.role },
      });
      return { member: row };
    }
  );

  // remove a member (owner/admin; cannot remove self; cannot remove last owner)
  app.delete(
    "/api/v1/organizations/members/:userId",
    { preHandler: [requireUser, requireRole("owner", "admin")] },
    async (req: any, reply) => {
      if (req.params.userId === req.auth.userId) {
        return reply.code(400).send({ error: "Cannot remove yourself" });
      }
      const members = (await listMembers(req.auth.organizationId)) as any[];
      const target = members.find((m) => m.user_id === req.params.userId);
      if (!target) return reply.code(404).send({ error: "Member not found" });
      if (target.role === "owner") {
        const owners = await countOwners(req.auth.organizationId);
        if (owners <= 1) {
          return reply.code(400).send({ error: "Cannot remove the last owner" });
        }
      }
      await removeMember(req.auth.organizationId, req.params.userId);
      void audit({
        organizationId: req.auth.organizationId,
        actorType: "user",
        actorId: req.auth.userId,
        action: "member.removed",
        targetType: "user",
        targetId: req.params.userId,
      });
      return { success: true };
    }
  );
}