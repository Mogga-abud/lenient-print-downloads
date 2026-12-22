// cloud/src/lib/auth.ts

import type { FastifyRequest, FastifyReply } from "fastify";
import { hashApiKey, findApiKeyByHash, touchApiKeyThrottled } from "./apiKeys.js";
import { audit } from "./audit.js";

declare module "fastify" {
  interface FastifyRequest {
    apiKey?: { id: string; organizationId: string; environment: string };
  }
}

// ---------------------------------------------------------------------------
// Per-API-key rate limiter — SLIDING WINDOW.
//
// The global @fastify/rate-limit in index.ts keys by IP only (it runs at
// onRequest, before apiKeyAuth sets req.apiKey). Per-key limiting is done
// here, after the key is validated.
//
// Sliding window (not fixed): we keep the timestamps of the last KEY_LIMIT
// requests per key. On each request we drop timestamps older than
// KEY_WINDOW_MS, then check if KEY_LIMIT hits remain. This means "60 requests
// in any rolling 60-second window → 429", which is what most rate limiters
// mean. A fixed window (counter + resetAt) resets at the boundary and lets
// a client send 60 requests, wait for reset, send 60 more — i.e. up to 120
// in a 60-second span depending on timing. Sliding window closes that gap.
//
// In-memory Map: fine for a single-instance deployment (Render/Railway).
// For multi-instance, move to Redis or a shared store.
// ---------------------------------------------------------------------------
const KEY_LIMIT = 60;          // requests
const KEY_WINDOW_MS = 60_000;  // per 60 s, sliding
const keyHits = new Map<string, number[]>();  // keyId → sorted timestamps (ms)

// Periodic cleanup so the Map doesn't grow unbounded with dead keys.
// .unref() so the timer doesn't keep the process alive on shutdown.
setInterval(() => {
  const cutoff = Date.now() - KEY_WINDOW_MS;
  for (const [k, hits] of keyHits) {
    const fresh = hits.filter((t) => t > cutoff);
    if (fresh.length === 0) keyHits.delete(k);
    else keyHits.set(k, fresh);
  }
}, 5 * 60_000).unref();

interface KeyLimitState {
  allowed: boolean;
  remaining: number;
  resetInSec: number;
}

function checkKeyLimit(keyId: string): KeyLimitState {
  const now = Date.now();
  const cutoff = now - KEY_WINDOW_MS;
  const prev = keyHits.get(keyId) ?? [];
  const fresh = prev.filter((t) => t > cutoff);

  if (fresh.length >= KEY_LIMIT) {
    // Rejected — do not record this request.
    keyHits.set(keyId, fresh);
    const oldest = fresh[0] ?? now;
    return {
      allowed: false,
      remaining: 0,
      resetInSec: Math.max(1, Math.ceil((oldest + KEY_WINDOW_MS - now) / 1000)),
    };
  }

  fresh.push(now);
  keyHits.set(keyId, fresh);
  const oldest = fresh[0] ?? now;
  return {
    allowed: true,
    remaining: KEY_LIMIT - fresh.length,
    resetInSec: Math.max(1, Math.ceil((oldest + KEY_WINDOW_MS - now) / 1000)),
  };
}

export async function apiKeyAuth(req: FastifyRequest, reply: FastifyReply) {
  const header = req.headers.authorization;
  if (!header || !header.startsWith("Bearer ")) {
    void audit({
      organizationId: null,
      actorType: "system",
      action: "auth.api_key_failed",
      metadata: { reason: "missing_header", path: req.url },
    });
    return reply.code(401).send({ error: "Missing Authorization header" });
  }
  const token = header.slice("Bearer ".length).trim();
  if (!token.startsWith("lpk_")) {
    void audit({
      organizationId: null,
      actorType: "system",
      action: "auth.api_key_failed",
      metadata: { reason: "bad_format", path: req.url },
    });
    return reply.code(401).send({ error: "Invalid API key format" });
  }
  const hash = hashApiKey(token);

  // DB lookup — could time out if Neon's compute is suspended / unreachable.
  // Return 503 (not 500) so the client knows to retry rather than treating
  // it as a permanent failure.
  let key: Awaited<ReturnType<typeof findApiKeyByHash>>;
  try {
    key = await findApiKeyByHash(hash);
  } catch (e: any) {
    req.log?.warn?.({ err: e?.message }, "findApiKeyByHash failed");
    return reply
      .code(503)
      .header("Retry-After", "5")
      .send({ error: "Database temporarily unavailable", retry_after_sec: 5 });
  }

  if (!key || key.revoked_at) {
    void audit({
      organizationId: key?.organization_id ?? null,
      actorType: "system",
      action: "auth.api_key_failed",
      metadata: { reason: key ? "revoked" : "not_found", path: req.url },
    });
    return reply.code(401).send({ error: "Invalid or revoked API key" });
  }

  // Per-key rate limit (after the key is validated).
  const limitState = checkKeyLimit(key.id);
  // Diagnostics — surface the counter so you can verify the limiter is working.
  reply.header("x-key-limit", KEY_LIMIT);
  reply.header("x-key-limit-remaining", limitState.remaining);
  reply.header("x-key-limit-reset-in-sec", limitState.resetInSec);
  if (!limitState.allowed) {
    return reply.code(429).send({
      error: "Rate limit exceeded for this API key",
      limit: KEY_LIMIT,
      window_ms: KEY_WINDOW_MS,
      retry_after_sec: limitState.resetInSec,
    });
  }

  req.apiKey = {
    id: key.id,
    organizationId: key.organization_id,
    environment: key.environment,
  };
  // Throttled: only writes if last_used_at is older than 1 minute.
  void touchApiKeyThrottled(key.id).catch(() => {});
}