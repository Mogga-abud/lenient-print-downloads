import postgres from "postgres";
import { readFileSync } from "node:fs";
const env = Object.fromEntries(readFileSync(".env","utf8").split(/\r?\n/).filter(l=>l&&!l.startsWith("#")&&l.includes("=")).map(l=>{const i=l.indexOf("=");return [l.slice(0,i).trim(),l.slice(i+1).trim()];}));
const sql = postgres(env.DATABASE_URL_DIRECT || env.DATABASE_URL);

const cols = await sql`
  select table_name, column_name, data_type, is_nullable, column_default
  from information_schema.columns
  where table_schema='public'
  order by table_name, ordinal_position
`;
const idx = await sql`
  select tablename, indexname, indexdef from pg_indexes where schemaname='public' order by tablename, indexname
`;
const fks = await sql`
  select tc.table_name, kcu.column_name, ccu.table_name as ref_table, ccu.column_name as ref_col, tc.constraint_name
  from information_schema.table_constraints tc
  join information_schema.key_column_usage kcu on tc.constraint_name = kcu.constraint_name
  join information_schema.constraint_column_usage ccu on ccu.constraint_name = tc.constraint_name
  where tc.constraint_type='FOREIGN KEY' and tc.table_schema='public'
  order by tc.table_name, tc.constraint_name
`;
const exts = await sql`select extname from pg_extension`;
console.log("COLS:\n" + cols.map(c=>`${c.table_name}.${c.column_name} ${c.data_type} ${c.is_nullable==='NO'?'NOT NULL':'NULL'} ${c.column_default??''}`).join("\n"));
console.log("\nIDX:\n" + idx.map(i=>`${i.tablename}: ${i.indexdef}`).join("\n"));
console.log("\nFKS:\n" + fks.map(f=>`${f.table_name}.${f.column_name} -> ${f.ref_table}.${f.ref_col}`).join("\n"));
console.log("\nEXTS:", exts.map(e=>e.extname).join(", "));
await sql.end();
