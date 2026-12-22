// cloud/src/routes/printJobs.ts

import type { FastifyInstance } from "fastify";
import { apiKeyAuth } from "../lib/auth.js";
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
      preHandler: apiKeyAuth,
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

      // ------------------------------------------------------------------
      // 1. Idempotency replay check (BEFORE the plan limit check).
      //
      //    If this key was already enqueued for this org, return the existing
      //    job without running the limit check or incrementing usage — the
      //    original submission already paid for it.
      // ------------------------------------------------------------------
      if (idempotency_key) {
        const existing = await getJobByIdempotencyKey(
          req.apiKey.organizationId,
          idempotency_key
        );
        if (existing) {
          const existingPrinter = await getPrinterById(
            existing.printer_id,
            req.apiKey.organizationId
          );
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
      // 2. Plan limit check — runs for every fresh request, whether or not
      //    an idempotency_key was provided.
      // ------------------------------------------------------------------
      const limitInfo = await checkPlanLimit(req.apiKey.organizationId);
      if (!limitInfo.allowed) {
        audit({
          organizationId: req.apiKey.organizationId,
          actorType: "api_key",
          actorId: req.apiKey.id,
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
      const printer = await getPrinterById(printer_id, req.apiKey.organizationId);
      if (!printer) {
        return reply.code(404).send({ error: "Printer not found" });
      }

      // ------------------------------------------------------------------
      // 4. Enqueue (enqueueJob is race-safe: ON CONFLICT DO NOTHING + re-select)
      // ------------------------------------------------------------------
      const { job, duplicate } = await enqueueJob(
        req.apiKey.organizationId,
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
        await incrementUsage(req.apiKey.organizationId, 1);
        audit({
          organizationId: req.apiKey.organizationId,
          actorType: "api_key",
          actorId: req.apiKey.id,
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
    { preHandler: apiKeyAuth },
    async (req: any, reply) => {
      const job = await getJobById(req.params.id, req.apiKey.organizationId);
      if (!job) return reply.code(404).send({ error: "Job not found" });
      return { job };
    }
  );

  app.get(
    "/api/v1/print-jobs",
    { preHandler: apiKeyAuth },
    async (req: any) => {
      const { status, limit, offset } = req.query as any;
      const jobs = await listJobs(req.apiKey.organizationId, {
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
      preHandler: apiKeyAuth,
      schema: {
        body: { type: "object", properties: {}, additionalProperties: true },
      },
    },
    async (req: any, reply) => {
      const job = await cancelJob(req.params.id, req.apiKey.organizationId);
      if (!job) {
        return reply.code(404).send({ error: "Job not found or not cancellable" });
      }
      audit({
        organizationId: req.apiKey.organizationId,
        actorType: "api_key",
        actorId: req.apiKey.id,
        action: "print_job.cancelled",
        targetType: "print_job",
        targetId: req.params.id,
      });
      return { success: true, job };
    }
  );
}