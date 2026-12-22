// cloud/src/routes/printJobs.ts

import type { FastifyInstance } from "fastify";
import { authEither, requireWriteRole, getOrgId } from "../lib/authEither.js";
import { getPrinterById } from "../lib/printers.js";
import { isDeviceOnline, dispatchJob } from "../ws/jobDispatcher.js";
import {
  enqueueJob,
  getJobById,
  getJobByIdempotencyKey,
  listJobs,
  cancelJob,
} from "../lib/printJobs.js";
import { incrementUsage, checkPlanLimit } from "../lib/usage.js";
import { audit } from "../lib/audit.js";

export async function printJobRoutes(app: FastifyInstance) {
  app.post(
    "/api/v1/print-jobs",
    {
      preHandler: [authEither, requireWriteRole("owner", "admin", "operator")],
      bodyLimit: 262_144,
      schema: {
        body: {
          type: "object",
          required: ["printer_id", "document_type", "content"],
          properties: {
            printer_id: { type: "string", minLength: 1 },
            document_type: { type: "string", minLength: 1 },
            content: { type: "string", maxLength: 200_000 },
            idempotency_key: { type: "string", maxLength: 200 },
          },
          additionalProperties: true,
        },
      },
    },
    async (req: any, reply) => {
      const { printer_id, document_type, content, idempotency_key } = req.body as any;
      const orgId = getOrgId(req);
      const actorType = req.apiKey ? "api_key" : "user";
      const actorId = req.apiKey?.id ?? req.auth?.userId ?? null;

      // ------------------------------------------------------------------
      // 1. Idempotency replay check (BEFORE the plan limit check).
      // ------------------------------------------------------------------
      if (idempotency_key) {
        const existing = await getJobByIdempotencyKey(orgId, idempotency_key);
        if (existing) {
          const existingPrinter = await getPrinterById(existing.printer_id, orgId);
          return reply.code(202).send({
            job_id: existing.id,
            status: existing.status,
            duplicate: true,
            device_online: existingPrinter
              ? isDeviceOnline(existingPrinter.device_id)
              : false,
            dispatched_to_device: false,
          });
        }
      }

      // ------------------------------------------------------------------
      // 2. Plan limit check
      // ------------------------------------------------------------------
      const limitInfo = await checkPlanLimit(orgId);
      if (!limitInfo.allowed) {
        audit({
          organizationId: orgId,
          actorType,
          actorId,
          action: "print_job.limit_exceeded",
          metadata: {
            plan: limitInfo.plan,
            used: limitInfo.used,
            limit: limitInfo.limit,
          },
        });
        return reply.code(429).send({
          error: "Plan limit reached",
          plan: limitInfo.plan,
          used: limitInfo.used,
          limit: limitInfo.limit,
        });
      }

      // ------------------------------------------------------------------
      // 3. Resolve printer
      // ------------------------------------------------------------------
      const printer = await getPrinterById(printer_id, orgId);
      if (!printer) {
        return reply.code(404).send({ error: "Printer not found" });
      }

      // ------------------------------------------------------------------
      // 4. Enqueue (race-safe: ON CONFLICT DO NOTHING + re-select)
      // ------------------------------------------------------------------
      const { job, duplicate } = await enqueueJob(
        orgId,
        printer.device_id,
        printer_id,
        document_type,
        { content },
        idempotency_key
      );

      let delivered = false;
      if (!duplicate) {
        delivered = dispatchJob(printer.device_id, job, {
          ip: printer.ip,
          port: printer.port,
        });
        await incrementUsage(orgId, 1);
        audit({
          organizationId: orgId,
          actorType,
          actorId,
          action: "print_job.submitted",
          targetType: "print_job",
          targetId: job.id,
          metadata: {
            document_type,
            printer_id,
            device_id: printer.device_id,
            dispatched: delivered,
          },
        });
      }

      return reply.code(202).send({
        job_id: job.id,
        status: job.status,
        duplicate,
        device_online: isDeviceOnline(printer.device_id),
        dispatched_to_device: delivered,
      });
    }
  );

  app.get(
    "/api/v1/print-jobs/:id",
    { preHandler: authEither },
    async (req: any, reply) => {
      const job = await getJobById(req.params.id, getOrgId(req));
      if (!job) return reply.code(404).send({ error: "Job not found" });
      return { job };
    }
  );

  app.get(
    "/api/v1/print-jobs",
    { preHandler: authEither },
    async (req: any) => {
      const { status, limit, offset } = req.query as any;
      const jobs = await listJobs(getOrgId(req), {
        status,
        limit: limit ? Number(limit) : undefined,
        offset: offset ? Number(offset) : undefined,
      });
      return { jobs };
    }
  );

  app.post(
    "/api/v1/print-jobs/:id/cancel",
    {
      preHandler: [authEither, requireWriteRole("owner", "admin", "operator")],
      schema: {
        body: { type: "object", properties: {}, additionalProperties: true },
      },
    },
    async (req: any, reply) => {
      const orgId = getOrgId(req);
      const job = await cancelJob(req.params.id, orgId);
      if (!job) {
        return reply.code(404).send({ error: "Job not found or not cancellable" });
      }
      audit({
        organizationId: orgId,
        actorType: req.apiKey ? "api_key" : "user",
        actorId: req.apiKey?.id ?? req.auth?.userId ?? null,
        action: "print_job.cancelled",
        targetType: "print_job",
        targetId: req.params.id,
      });
      return { success: true, job };
    }
  );
}