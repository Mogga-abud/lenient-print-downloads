// cloud/src/routes/dashboard.ts

import type { FastifyInstance } from "fastify";
import { sql } from "../lib/db.js";
import { requireUser } from "../lib/authUser.js";
import { getMonthlyUsage, checkPlanLimit } from "../lib/usage.js";

export async function dashboardRoutes(app: FastifyInstance) {
  app.get(
    "/api/v1/dashboard/overview",
    { preHandler: requireUser },
    async (req: any) => {
      const orgId = req.auth.organizationId;

      const [devices] = await sql`
        select count(*)::int as total,
               count(*) filter (where status = 'online')::int as online,
               count(*) filter (where status = 'offline')::int as offline,
               count(*) filter (where status = 'revoked')::int as revoked
        from public.devices where organization_id = ${orgId}
      `;
      const [printers] = await sql`
        select count(*)::int as total,
               count(*) filter (where enabled)::int as enabled
        from public.printers where organization_id = ${orgId}
      `;
      const [jobs] = await sql`
        select count(*)::int as total,
               count(*) filter (where status = 'completed')::int as completed,
               count(*) filter (where status = 'failed')::int as failed,
               count(*) filter (where status in ('queued','delivered','printing'))::int as in_progress
        from public.print_jobs where organization_id = ${orgId}
      `;
      const limitInfo = await checkPlanLimit(orgId);
      const monthly = await getMonthlyUsage(orgId);
      const recent = await sql`
        select id, device_id, printer_id, document_type, status, error,
               created_at, completed_at
        from public.print_jobs
        where organization_id = ${orgId}
        order by created_at desc
        limit 10
      `;

      return {
        devices: devices ?? { total: 0, online: 0, offline: 0, revoked: 0 },
        printers: printers ?? { total: 0, enabled: 0 },
        jobs: jobs ?? { total: 0, completed: 0, failed: 0, in_progress: 0 },
        usage: {
          jobs_this_month: monthly,
          plan: limitInfo.plan,
          limit: limitInfo.limit,
          remaining:
            limitInfo.limit < 0 ? null : Math.max(0, limitInfo.limit - monthly),
        },
        recent_jobs: recent,
      };
    }
  );
}