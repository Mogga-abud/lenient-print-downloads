// cloud/src/routes/usage.ts

import type { FastifyInstance } from "fastify";
import { apiKeyAuth } from "../lib/auth.js";
import { getMonthlyUsage, getDailyUsage, checkPlanLimit } from "../lib/usage.js";

export async function usageRoutes(app: FastifyInstance) {
  app.get(
    "/api/v1/usage",
    { preHandler: apiKeyAuth },
    async (req: any) => {
      const orgId = req.apiKey.organizationId;
      const info = await checkPlanLimit(orgId);
      const daily = await getDailyUsage(orgId, 30);
      return {
        plan: info.plan,
        jobs_this_month: info.used,
        plan_limit: info.limit,
        remaining: info.limit < 0 ? -1 : Math.max(0, info.limit - info.used),
        daily: daily.map((d: any) => ({
          day: d.day,
          jobs: d.jobs_submitted,
        })),
      };
    }
  );

  app.get(
    "/api/v1/dashboard/summary",
    { preHandler: apiKeyAuth },
    async (req: any) => {
      const orgId = req.apiKey.organizationId;
      const usage = await checkPlanLimit(orgId);
      return {
        organization_id: orgId,
        plan: usage.plan,
        usage: {
          jobs_this_month: usage.used,
          plan_limit: usage.limit,
        },
      };
    }
  );
}