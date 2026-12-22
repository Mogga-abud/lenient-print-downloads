import "dotenv/config";
import postgres from "postgres";

const sql = postgres(process.env.DATABASE_URL, { connect_timeout: 30 });
try {
  const r = await sql`select current_database(), current_user`;
  console.log("DB OK:", r[0]);
  await sql.end();
} catch (e) {
  console.error("DB FAIL:", e.message);
}
