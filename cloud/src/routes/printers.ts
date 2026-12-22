// cloud/src/routes/printers.ts

import type { FastifyInstance } from "fastify";
import { apiKeyAuth } from "../lib/auth.js";
import {
  createPrinter,
  listPrinters,
} from "../lib/printers.js";
import { sql } from "../lib/db.js";

async function sqlDeviceCheck(deviceId: string, organizationId: string) {
  const rows = await sql`
    select id from public.devices
    where id = ${deviceId} and organization_id = ${organizationId}
    limit 1
  `;
  return rows[0] ?? null;
}

export async function printerRoutes(app: FastifyInstance) {
  app.post(
    "/api/v1/printers",
    {
      preHandler: apiKeyAuth,
      schema: {
        body: {
          type: "object",
          required: ["device_id", "name"],
          properties: {
            device_id: { type: "string", minLength: 1 },
            name: { type: "string", minLength: 1, maxLength: 100 },
            ip: { type: "string", maxLength: 45 },
            port: { type: "integer", minimum: 1, maximum: 65535 },
            paper_width: { type: "string", enum: ["58mm", "80mm"] },
            stations: {
              type: "array",
              items: { type: "string", maxLength: 50 },
              maxItems: 20,
            },
            is_default: { type: "boolean" },
          },
          additionalProperties: false,
        },
      },
    },
    async (req: any, reply) => {
      const { device_id, name, ip, port, paper_width, stations, is_default } =
        req.body as any;

      // Ensure device belongs to this org
      const device = await sqlDeviceCheck(device_id, req.apiKey.organizationId);
      if (!device) {
        return reply.code(404).send({ error: "Device not found" });
      }
      const printer = await createPrinter(req.apiKey.organizationId, device_id, {
        name,
        ip,
        port,
        paperWidth: paper_width,
        stations,
        isDefault: is_default,
      });
      return reply.code(201).send({ printer });
    }
  );

  app.get("/api/v1/printers", { preHandler: apiKeyAuth }, async (req: any) => {
    const rows = await listPrinters(req.apiKey.organizationId);
    return { printers: rows };
  });
}