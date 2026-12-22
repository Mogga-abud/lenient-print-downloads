// cloud/src/routes/devices.ts

import type { FastifyInstance } from "fastify";
import { apiKeyAuth } from "../lib/auth.js";
import { authEither, requireWriteRole, getOrgId } from "../lib/authEither.js";
import { signDeviceJwt } from "../lib/deviceAuth.js";
import {
  createPairingToken,
  claimDevice,
  listDevices,
  revokeDevice,
} from "../lib/devices.js";
import { createActivationCode, consumeActivationCode } from "../lib/pairingCodes.js";
import { requireUser, requireRole } from "../lib/authUser.js";
import { closeSocket } from "../ws/jobDispatcher.js";
import { audit } from "../lib/audit.js";

export async function deviceRoutes(app: FastifyInstance) {
  // ---- POS / API-client pairing (API-key auth) ----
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

  // ---- Dashboard / API — list devices (API key OR session) ----
  app.get(
    "/api/v1/devices",
    { preHandler: authEither },
    async (req: any) => {
      const rows = await listDevices(getOrgId(req));
      return { devices: rows };
    }
  );

  // ---- Dashboard / API — revoke a device (API key OR session; session needs owner/admin) ----
  app.delete(
    "/api/v1/devices/:id",
    { preHandler: [authEither, requireWriteRole("owner", "admin")] },
    async (req: any, reply) => {
      const { id } = req.params as { id: string };
      const orgId = getOrgId(req);
      const ok = await revokeDevice(id, orgId);
      if (!ok) {
        return reply
          .code(404)
          .send({ error: "Device not found or already revoked" });
      }

      // Immediately terminate any active WebSocket so the revoked device
      // cannot keep receiving jobs until its JWT expires (up to 7 days).
      closeSocket(id, 4403, "Device revoked");

      audit({
        organizationId: orgId,
        actorType: req.apiKey ? "api_key" : "user",
        actorId: req.apiKey?.id ?? req.auth?.userId ?? null,
        action: "device.revoked",
        targetType: "device",
        targetId: id,
      });

      return { success: true };
    }
  );

  // ---------------------------------------------------------------------
  // Installer activation — dashboard creates a one-time code (session auth),
  // the Windows installer consumes it (no auth) to get a device + JWT.
  // ---------------------------------------------------------------------
  app.post(
    "/api/v1/devices/activation-codes",
    { preHandler: [requireUser, requireRole("owner", "admin")] },
    async (req: any, reply) => {
      const { code, expires_at } = await createActivationCode(
        req.auth.organizationId,
        req.auth.userId
      );
      audit({
        organizationId: req.auth.organizationId,
        actorType: "user",
        actorId: req.auth.userId,
        action: "device.activation_code_created",
      });
      return reply.code(201).send({ code, expires_at });
    }
  );

  app.post(
    "/api/v1/devices/activate",
    {
      config: { rateLimit: { max: 10, timeWindow: "1 minute" } },
      schema: {
        body: {
          type: "object",
          required: ["code"],
          properties: {
            code: { type: "string", minLength: 4, maxLength: 32 },
            name: { type: "string", maxLength: 100 },
          },
        },
      },
    },
    async (req: any, reply) => {
      const result = await consumeActivationCode(
        req.body.code,
        req.body.name || "Lenient Print (unnamed PC)",
        signDeviceJwt
      );
      if (!result) {
        return reply
          .code(400)
          .send({ error: "Invalid, expired, or already-used activation code" });
      }
      audit({
        organizationId: result.organizationId,
        actorType: "device",
        actorId: result.device.id,
        action: "device.activated",
        targetType: "device",
        targetId: result.device.id,
      });
      return reply.code(201).send({
        device_id: result.device.id,
        device_name: result.device.name,
        device_jwt: result.jwt,
        organization_id: result.organizationId,
      });
    }
  );
}