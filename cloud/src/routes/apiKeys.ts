// cloud/src/routes/apiKeys.ts

import type { FastifyInstance } from "fastify";
import { apiKeyAuth } from "../lib/auth.js";
import { createApiKey, listApiKeys, revokeApiKey } from "../lib/apiKeys.js";
import { audit } from "../lib/audit.js";

export async function apiKeyRoutes(app: FastifyInstance) {
  app.post(
    "/api/v1/api-keys",
    {
      preHandler: apiKeyAuth,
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

      const created = await createApiKey(req.apiKey.organizationId, name, env);

      audit({
        organizationId: req.apiKey.organizationId,
        actorType: "api_key",
        actorId: req.apiKey.id,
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

  app.get("/api/v1/api-keys", { preHandler: apiKeyAuth }, async (req: any) => {
    const rows = await listApiKeys(req.apiKey.organizationId);
    return { api_keys: rows };
  });

  app.delete(
    "/api/v1/api-keys/:id",
    { preHandler: apiKeyAuth },
    async (req: any, reply) => {
      const { id } = req.params as { id: string };
      const ok = await revokeApiKey(id, req.apiKey.organizationId);
      if (!ok) {
        return reply
          .code(404)
          .send({ error: "API key not found or already revoked" });
      }

      audit({
        organizationId: req.apiKey.organizationId,
        actorType: "api_key",
        actorId: req.apiKey.id,
        action: "api_key.revoked",
        targetType: "api_key",
        targetId: id,
      });

      return { success: true };
    }
  );
}