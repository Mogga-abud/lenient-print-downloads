// cloud/src/ws/deviceSocket.ts

import type { FastifyInstance } from "fastify";
import { verifyDeviceJwt } from "../lib/deviceAuth.js";
import { updateDeviceStatus, getDeviceById } from "../lib/devices.js";
import { registerSocket, unregisterSocket } from "./jobDispatcher.js";
import { updateJobStatus, recordAttempt, isValidJobStatus } from "../lib/printJobs.js";
import { audit } from "../lib/audit.js";

const PING_INTERVAL_MS = 30_000;
const PONG_TIMEOUT_MS = 10_000;

export async function registerDeviceSocket(app: FastifyInstance) {
  app.get(
    "/ws/device",
    {
      websocket: true,
      // Reject before the HTTP upgrade completes — an unauthenticated client
      // must never hold an open socket.
      preValidation: async (req, reply) => {
        const q = (req.query ?? {}) as any;
        const authHeader = (req.headers.authorization as string) || "";
        const tokenFromHeader = authHeader.startsWith("Bearer ")
          ? authHeader.slice(7).trim()
          : "";
        const token = (q.token as string) || tokenFromHeader;
        const payload = verifyDeviceJwt(token);
        if (!payload) {
          // Audit every failed device-auth attempt. The WS preValidation is the
          // only live device-auth path (deviceJwtAuth middleware is unused), so
          // auth.device_failed must be emitted here.
          void audit({
            organizationId: null,
            actorType: "system",
            action: "auth.device_failed",
            metadata: {
              reason: token ? "invalid_or_expired" : "missing_token",
              path: req.url,
            },
          });
          return reply.code(401).send({ error: "Invalid or missing device JWT" });
        }
        (req as any).device = { id: payload.sub, organizationId: payload.org };
      },
    },
    (socket, req: any) => {
      const deviceId: string = req.device.id;
      const organizationId: string = req.device.organizationId;

      let pongTimer: NodeJS.Timeout | null = null;
      let pingInterval: NodeJS.Timeout | null = null;

      const clearTimers = () => {
        if (pingInterval) clearInterval(pingInterval);
        if (pongTimer) clearTimeout(pongTimer);
        pingInterval = null;
        pongTimer = null;
      };

      socket.on("message", async (raw: any) => {
        try {
          const msg = JSON.parse(raw.toString());

          if (msg.type === "pong") {
            if (pongTimer) {
              clearTimeout(pongTimer);
              pongTimer = null;
            }
            await updateDeviceStatus(deviceId, "online");
            return;
          }

          if (msg.type === "ping") {
            socket.send(JSON.stringify({ type: "pong", t: Date.now() }));
            return;
          }

          if (msg.type === "ack") {
            const { job_id, status, error } = msg as {
              job_id: string;
              status: string;
              error?: string;
            };
            if (!job_id || !isValidJobStatus(status)) return;
            const errOrNull: string | null = error ?? null;
            try {
              const updated = await updateJobStatus(
                job_id,
                status,
                errOrNull,
                organizationId,
                deviceId
              );
              if (!updated) {
                // Wrong org, wrong device, or job missing — do NOT record
                // an attempt or leak existence. Just log + audit.
                app.log.warn(
                  { deviceId, job_id, status },
                  "Ack rejected: job not owned by this device/org"
                );
                void audit({
                  organizationId,
                  actorType: "device",
                  actorId: deviceId,
                  action: "print_job.ack_rejected",
                  targetType: "print_job",
                  targetId: job_id,
                  metadata: { status },
                });
                return;
              }
              await recordAttempt(job_id, status, errOrNull);
              app.log.info({ deviceId, job_id, status }, "Job ack recorded");
            } catch (e: any) {
              app.log.error(
                { deviceId, job_id, err: e?.message },
                "Ack update failed"
              );
            }
          }
        } catch {
          // ignore malformed
        }
      });

      socket.on("close", async () => {
        clearTimers();
        unregisterSocket(deviceId);
        await updateDeviceStatus(deviceId, "offline");
        app.log.info({ deviceId }, "Device disconnected");
      });

      socket.on("error", (err: any) => {
        clearTimers();
        app.log.error({ deviceId, err: err?.message }, "WS error");
      });

      (async () => {
        const device = await getDeviceById(deviceId, organizationId);
        if (!device || device.status === "revoked") {
          socket.close(4403, "Device revoked");
          return;
        }
        registerSocket(deviceId, socket as any);
        await updateDeviceStatus(deviceId, "online");
        app.log.info({ deviceId }, "Device connected");

        // Cloud-initiated heartbeat: if the device stops responding, treat
        // the socket as dead and unregister it so dispatch stops targeting it.
        pingInterval = setInterval(() => {
          try {
            socket.send(JSON.stringify({ type: "ping", t: Date.now() }));
          } catch {
            return;
          }
          if (pongTimer) return;
          pongTimer = setTimeout(() => {
            app.log.warn({ deviceId }, "Pong timeout — closing dead socket");
            unregisterSocket(deviceId);
            void updateDeviceStatus(deviceId, "offline");
            try {
              socket.close(4408, "Pong timeout");
            } catch {
              // ignore
            }
          }, PONG_TIMEOUT_MS);
        }, PING_INTERVAL_MS);
      })();
    }
  );
}