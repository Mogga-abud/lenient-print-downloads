// cloud/src/lib/audit.ts

import { sql } from "./db.js";

export interface AuditEntry {
  organizationId?: string | null;
  actorType: "user" | "api_key" | "device" | "system";
  actorId?: string | null;
  action: string;
  targetType?: string | null;
  targetId?: string | null;
  metadata?: Record<string, any> | null;
}

export async function audit(entry: AuditEntry): Promise<void> {
  try {
    await sql`
      insert into public.audit_logs
        (organization_id, actor_type, actor_id, action, target_type, target_id, metadata)
      values
        (${entry.organizationId ?? null},
         ${entry.actorType},
         ${entry.actorId ?? null},
         ${entry.action},
         ${entry.targetType ?? null},
         ${entry.targetId ?? null},
         ${entry.metadata ? JSON.stringify(entry.metadata) : null}::jsonb)
    `;
  } catch {
    // audit must never break the caller
  }
}