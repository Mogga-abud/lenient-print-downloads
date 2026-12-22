import { sql } from "./db.js";

export async function createPrinter(
  organizationId: string,
  deviceId: string,
  data: {
    name: string;
    ip?: string;
    port?: number;
    paperWidth?: "58mm" | "80mm";
    stations?: string[];
    isDefault?: boolean;
  }
) {
  const rows = await sql`
    insert into public.printers
      (organization_id, device_id, name, ip, port, paper_width, stations, is_default)
    values
      (${organizationId}, ${deviceId}, ${data.name}, ${data.ip ?? null},
       ${data.port ?? 9100}, ${data.paperWidth ?? "80mm"},
       ${data.stations ?? []}, ${data.isDefault ?? false})
    returning *
  `;
  return rows[0];
}

export async function listPrinters(organizationId: string) {
  return sql`
    select id, device_id, organization_id, name, ip, port, paper_width,
           stations, is_default, enabled, last_error, created_at
    from public.printers
    where organization_id = ${organizationId}
    order by created_at desc
  `;
}

export async function getPrinterById(printerId: string, organizationId: string) {
  const rows = await sql`
    select id, device_id, organization_id, name, ip, port, paper_width,
           stations, is_default, enabled
    from public.printers
    where id = ${printerId} and organization_id = ${organizationId}
    limit 1
  `;
  return rows[0] ?? null;
}