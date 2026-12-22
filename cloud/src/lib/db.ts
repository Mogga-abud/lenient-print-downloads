// cloud/src/lib/db.ts

import postgres from "postgres";
import { config } from "dotenv";

config();

const url = process.env.DATABASE_URL;
if (!url) throw new Error("DATABASE_URL is not set");

export const sql = postgres(url, {
  max: 10,
  idle_timeout: 20,
  connect_timeout: 30, // allow Neon compute to wake up
  // Neon suspended compute can take 10-30 s to wake on the first query.
  // Retry connection-level timeouts once before failing the request.
  connection: {
    application_name: "lenient-print-cloud",
  },
});

export async function healthCheck(): Promise<boolean> {
  try {
    const result = await sql`select 1 as ok`;
    return result[0]?.ok === 1;
  } catch {
    return false;
  }
}

/**
 * Warm the connection pool at startup. Neon free-tier compute suspends
 * after ~5 minutes idle; the first query after suspension pays the wake-up
 * cost (can be 10-30 s) and occasionally times out on the first attempt.
 *
 * Call this once at startup (before app.listen) with retries so the first
 * real request doesn't pay the cold-start penalty.
 */
export async function warmDatabase(retries = 3): Promise<void> {
  let lastErr: unknown = null;
  for (let i = 0; i < retries; i++) {
    try {
      await sql`select 1`;
      return;
    } catch (e) {
      lastErr = e;
      // Wait before retrying — gives Neon's compute time to finish waking.
      if (i < retries - 1) {
        await new Promise((r) => setTimeout(r, 2_000));
      }
    }
  }
  throw lastErr instanceof Error ? lastErr : new Error("warmDatabase failed");
}