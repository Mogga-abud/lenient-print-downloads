import postgres from "postgres";
import { readFileSync } from "node:fs";
const env = Object.fromEntries(
  readFileSync(".env","utf8").split(/\r?\n/).filter(l=>l&&!l.startsWith("#")&&l.includes("=")).map(l=>{const i=l.indexOf("=");return [l.slice(0,i).trim(),l.slice(i+1).trim()];})
);
const sql = postgres(env.DATABASE_URL_DIRECT || env.DATABASE_URL);
const [row] = await sql`
  insert into public.print_jobs
    (organization_id, device_id, printer_id, document_type, payload, status, created_at)
  values
    ('db254109-1811-4ac1-b044-97b625678f6e', 'd52e5701-5e82-4cb3-ba86-ab8ff07bdff1', 'f34cd777-1757-4f1b-b184-2ed09f457359',
     'receipt', '{"content":"dGVzdA=="}'::jsonb, 'queued', now() - interval '20 minutes')
  returning id
`;
console.log("seeded stuck job:", row.id);
await sql.end();
