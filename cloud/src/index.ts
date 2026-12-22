// cloud/src/index.ts

import Fastify from "fastify";
import websocket from "@fastify/websocket";
import rateLimit from "@fastify/rate-limit";
import cors from "@fastify/cors";
import { healthCheck, warmDatabase } from "./lib/db.js";
import { apiKeyRoutes } from "./routes/apiKeys.js";
import { deviceRoutes } from "./routes/devices.js";
import { printerRoutes } from "./routes/printers.js";
import { printJobRoutes } from "./routes/printJobs.js";
import { usageRoutes } from "./routes/usage.js";
import { openapiRoutes } from "./routes/openapi.js";
import { authRoutes } from "./routes/auth.js";
import { memberRoutes } from "./routes/members.js";
import { sessionRoutes } from "./routes/sessions.js";
import { dashboardRoutes } from "./routes/dashboard.js";
import { registerDeviceSocket } from "./ws/deviceSocket.js";
import { reapStuckJobs } from "./lib/printJobs.js";

const isProd = process.env.NODE_ENV === "production";

const app = Fastify({
  logger: {
    level: process.env.LOG_LEVEL || (isProd ? "info" : "debug"),
    redact: {
      paths: [
        "req.headers.authorization",
        "req.headers.cookie",
        "req.query.token",
        "res.headers['set-cookie']",
      ],
      censor: "[redacted]",
    },
  },
  // Hard cap on request body — prevents large-payload abuse on print-jobs.
  bodyLimit: 262_144, // 256 KB
  trustProxy: isProd, // respect X-Forwarded-* from Render/Railway
});

await app.register(websocket);

// ---------------------------------------------------------------------------
// CORS — the customer website/dashboard is served from lenientprint.com (and
// localhost in dev) and calls this API cross-origin. Allowlist the known
// origins; non-prod can be permissive for local testing.
// ---------------------------------------------------------------------------
const CORS_ORIGINS = (
  process.env.CORS_ORIGINS ||
  "https://lenientprint.com,https://www.lenientprint.com,http://localhost:3000,http://localhost:8081,http://127.0.0.1:5500,http://localhost:5173"
)
  .split(",")
  .map((s) => s.trim())
  .filter(Boolean);

await app.register(cors, {
  origin: isProd ? CORS_ORIGINS : true, // dev: reflect any origin
  methods: ["GET", "POST", "PATCH", "DELETE", "OPTIONS"],
  allowedHeaders: ["Authorization", "Content-Type"],
  credentials: true, // for the httpOnly refresh cookie (dashboard)
});

// Global rate limit — IP-keyed, coarse DoS protection.
//
// IMPORTANT: @fastify/rate-limit runs at onRequest, which fires BEFORE any
// route's preHandler (where apiKeyAuth runs). So req.apiKey is undefined here
// and keyGenerator would always fall back to IP. Per-API-key limiting is
// therefore done inside lib/auth.ts, after the key is validated — that's
// where req.apiKey.id is actually available.
await app.register(rateLimit, {
  max: 300,
  timeWindow: "1 minute",
  errorResponseBuilder: (_req, ctx) => ({
    error: "Too many requests",
    retry_after_ms: ctx.ttl,
  }),
});

app.get("/health", async () => {
  const db = await healthCheck();
  return { ok: db, timestamp: new Date().toISOString() };
});

await app.register(apiKeyRoutes);
await app.register(deviceRoutes);
await app.register(printerRoutes);
await app.register(printJobRoutes);
await app.register(usageRoutes);
await app.register(openapiRoutes);
await app.register(authRoutes);
await app.register(memberRoutes);
await app.register(sessionRoutes);
await app.register(dashboardRoutes);
await app.register(registerDeviceSocket);

const port = Number(process.env.PORT) || 3000;

// Warm the Neon connection pool before accepting traffic. If Neon's compute
// is suspended, this pays the wake-up cost once up front instead of making
// the first real request wait 20+ seconds (and possibly time out).
try {
  await warmDatabase(3);
  app.log.info("Database connection warmed");
} catch (e: any) {
  app.log.warn(
    { err: e?.message },
    "Database warm-up failed — continuing, first request may be slow"
  );
}

// ---------------------------------------------------------------------------
// ACK reaper — marks jobs dispatched-but-never-ACKed as failed ("ack timeout")
// and releases the quota unit charged at enqueue. Single-instance design: an
// in-process interval. REAP_INTERVAL_MS=0 disables (useful for tests).
//
// For multi-instance: add FOR UPDATE SKIP LOCKED in reapStuckJobs — the
// UPDATE's status guard already prevents double-processing; SKIP LOCKED just
// avoids redundant scans.
// ---------------------------------------------------------------------------
const REAP_INTERVAL_MS = Number(process.env.REAP_INTERVAL_MS ?? 60_000);
const REAP_STUCK_MINUTES = Number(process.env.REAP_STUCK_MINUTES ?? 10);
const REAP_RELEASE_QUOTA =
  (process.env.REAP_RELEASE_QUOTA ?? "true") !== "false";

if (REAP_INTERVAL_MS > 0) {
  const timer = setInterval(() => {
    reapStuckJobs({
      stuckMinutes: REAP_STUCK_MINUTES,
      releaseQuota: REAP_RELEASE_QUOTA,
    })
      .then((ids) => {
        if (ids.length > 0) {
          app.log.warn({ count: ids.length, ids }, "Reaped stuck print jobs");
        }
      })
      .catch((e: any) => {
        app.log.error({ err: e?.message }, "ACK reaper failed");
      });
  }, REAP_INTERVAL_MS);
  timer.unref(); // don't hold the process open on shutdown
}

try {
  await app.listen({ port, host: "0.0.0.0" });
  app.log.info(`Lenient Print Cloud listening on http://localhost:${port}`);
} catch (err) {
  app.log.error(err);
  process.exit(1);
}