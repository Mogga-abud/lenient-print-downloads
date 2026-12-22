// cloud/src/routes/sessions.ts

import type { FastifyInstance } from "fastify";
import { requireUser } from "../lib/authUser.js";
import { listUserSessions, revokeSessionById } from "../lib/sessions.js";

export async function sessionRoutes(app: FastifyInstance) {
  app.get(
    "/api/v1/sessions",
    { preHandler: requireUser },
    async (req: any) => {
      return { sessions: await listUserSessions(req.auth.userId) };
    }
  );

  app.delete(
    "/api/v1/sessions/:id",
    { preHandler: requireUser },
    async (req: any, reply) => {
      const ok = await revokeSessionById(req.params.id, req.auth.userId);
      if (!ok) return reply.code(404).send({ error: "Session not found" });
      return { success: true };
    }
  );
}