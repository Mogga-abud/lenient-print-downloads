// cloud/src/routes/devices.ts

import type { FastifyInstance } from "fastify";
import { apiKeyAuth } from "../lib/auth.js";
import { signDeviceJwt } from "../lib/deviceAuth.js";
import {
  createPairingToken,
  claimDevice,
  listDevices,
  revokeDevice,
} from "../lib/devices.js";
import { closeSocket } from "../ws/jobDispatcher.js";
import { audit } from "../lib/audit.js";

export async function deviceRoutes(app: FastifyInstance) {
  app.post(
    "/api/v1/devices/pair",
    {
      preHandler: apiKeyAuth,
      schema: {
        body: { type: "object", properties: {}, additionalProperties: true },
      },
    },
    async (req: any, reply) => {
      const { token, expires_at } = await createPairingToken(
        req.apiKey.organizationId
      );

      audit({
        organizationId: req.apiKey.organizationId,
        actorType: "api_key",
        actorId: req.apiKey.id,
        action: "device.pair_token_created",
      });

      return reply.code(201).send({
        pairing_token: token,
        expires_at,
      });
    }
  );

  app.post(
    "/api/v1/devices/claim",
    {
      schema: {
        body: {
          type: "object",
          required: ["pairing_token"],
          properties: {
            pairing_token: { type: "string", minLength: 1 },
            name: { type: "string", maxLength: 100 },
          },
          additionalProperties: true,
        },
      },
    },
    async (req: any, reply) => {
      const { pairing_token, name } = req.body as {
        pairing_token: string;
        name?: string;
      };
      const result = await claimDevice(
        pairing_token,
        name || "Unnamed device",
        signDeviceJwt
      );
      if (!result) {
        audit({
          organizationId: null,
          actorType: "system",
          action: "device.claim_failed",
          metadata: { reason: "invalid_or_expired_token" },
        });
        return reply
          .code(401)
          .send({ error: "Invalid, expired, or already-used pairing token" });
      }

      audit({
        organizationId: result.device.organization_id,
        actorType: "device",
        actorId: result.device.id,
        action: "device.claimed",
        targetType: "device",
        targetId: result.device.id,
        metadata: { name: result.device.name },
      });

      return reply.code(201).send({
        device_id: result.device.id,
        device_name: result.device.name,
        device_jwt: result.jwt,
        organization_id: result.device.organization_id,
      });
    }
  );

  app.get("/api/v1/devices", { preHandler: apiKeyAuth }, async (req: any) => {
    const rows = await listDevices(req.apiKey.organizationId);
    return { devices: rows };
  });

  app.delete(
    "/api/v1/devices/:id",
    { preHandler: apiKeyAuth },
    async (req: any, reply) => {
      const { id } = req.params as { id: string };
      const ok = await revokeDevice(id, req.apiKey.organizationId);
      if (!ok) {
        return reply
          .code(404)
          .send({ error: "Device not found or already revoked" });
      }

      // Immediately terminate any active WebSocket so the revoked device
      // cannot keep receiving jobs until its JWT expires (up to 7 days).
      closeSocket(id, 4403, "Device revoked");

      audit({
        organizationId: req.apiKey.organizationId,
        actorType: "api_key",
        actorId: req.apiKey.id,
        action: "device.revoked",
        targetType: "device",
        targetId: id,
      });

      return { success: true };
    }
  );
}