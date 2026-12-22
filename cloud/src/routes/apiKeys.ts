// cloud/src/routes/apiKeys.ts

import type { FastifyInstance } from "fastify";
import { authEither, requireWriteRole, getOrgId } from "../lib/authEither.js";
import { createApiKey, listApiKeys, revokeApiKey } from "../lib/apiKeys.js";
import { audit } from "../lib/audit.js";

export async function apiKeyRoutes(app: FastifyInstance) {
  app.post(
    "/api/v1/api-keys",
    {
      preHandler: [authEither, requireWriteRole("owner", "admin")],
      schema: {
        body: {
          type: "object",
          required: ["name"],
          properties: {
            name: { type: "string", minLength: 1, maxLength: 100 },
            environment: { type: "string", enum: ["test", "production"] },
          },
          additionalProperties: true,
        },
      },
    },
    async (req: any, reply) => {
      const { name, environment } = req.body as { name: string; environment?: string };
      const env = environment === "test" ? "test" : "production";
      const orgId = getOrgId(req);

      const created = await createApiKey(orgId, name, env);

      audit({
        organizationId: orgId,
        actorType: req.apiKey ? "api_key" : "user",
        actorId: req.apiKey?.id ?? req.auth?.userId ?? null,
        action: "api_key.created",
        targetType: "api_key",
        targetId: created.id,
        metadata: {
          name: created.name,
          environment: created.environment,
          key_prefix: created.key_prefix,
        },
      });

      return reply.code(201).send({
        id: created.id,
        name: created.name,
        key_prefix: created.key_prefix,
        environment: created.environment,
        plaintext: created.plaintext,
        created_at: created.created_at,
      });
    }
  );

  app.get(
    "/api/v1/api-keys",
    { preHandler: authEither },
    async (req: any) => {
      const rows = await listApiKeys(getOrgId(req));
      return { api_keys: rows };
    }
  );

  app.delete(
    "/api/v1/api-keys/:id",
    { preHandler: [authEither, requireWriteRole("owner", "admin")] },
    async (req: any, reply) => {
      const { id } = req.params as { id: string };
      const orgId = getOrgId(req);
      const ok = await revokeApiKey(id, orgId);
      if (!ok) {
        return reply
          .code(404)
          .send({ error: "API key not found or already revoked" });
      }

      audit({
        organizationId: orgId,
        actorType: req.apiKey ? "api_key" : "user",
        actorId: req.apiKey?.id ?? req.auth?.userId ?? null,
        action: "api_key.revoked",
        targetType: "api_key",
        targetId: id,
      });

      return { success: true };
    }
  );
}