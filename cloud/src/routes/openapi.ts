// cloud/src/routes/openapi.ts

import type { FastifyInstance } from "fastify";

export async function openapiRoutes(app: FastifyInstance) {
  app.get("/api/v1/openapi.json", async () => {
    return {
      openapi: "3.0.0",
      info: {
        title: "Lenient Print API",
        version: "0.1.0",
        description: "Cloud print relay API for Lenient Print. Authenticate with an API key in the Authorization header: `Authorization: Bearer lpk_...`",
      },
      servers: [{ url: "http://localhost:3000" }],
      components: {
        securitySchemes: {
          ApiKey: { type: "http", scheme: "bearer" },
        },
      },
      security: [{ ApiKey: [] }],
      paths: {
        "/api/v1/print-jobs": {
          post: {
            summary: "Submit a print job",
            requestBody: {
              required: true,
              content: {
                "application/json": {
                  schema: {
                    type: "object",
                    required: ["printer_id", "document_type", "content"],
                    properties: {
                      printer_id: { type: "string" },
                      document_type: { type: "string", enum: ["raw", "receipt", "kot", "bill", "test"] },
                      content: { type: "string", description: "base64-encoded raw bytes" },
                      idempotency_key: { type: "string" },
                    },
                  },
                },
              },
            },
            responses: {
              "202": { description: "Job accepted" },
              "400": { description: "Invalid input" },
              "404": { description: "Printer not found" },
              "429": { description: "Plan limit reached" },
            },
          },
          get: { summary: "List print jobs", responses: { "200": { description: "OK" } } },
        },
        "/api/v1/print-jobs/{id}": {
          get: {
            summary: "Get job status",
            parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }],
            responses: { "200": { description: "OK" }, "404": { description: "Not found" } },
          },
        },
        "/api/v1/print-jobs/{id}/cancel": {
          post: {
            summary: "Cancel a queued job",
            parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }],
            responses: { "200": { description: "Cancelled" }, "404": { description: "Not cancellable" } },
          },
        },
        "/api/v1/printers": {
          get: { summary: "List printers", responses: { "200": { description: "OK" } } },
          post: { summary: "Register a printer", responses: { "201": { description: "Created" } } },
        },
        "/api/v1/devices": {
          get: { summary: "List devices", responses: { "200": { description: "OK" } } },
        },
        "/api/v1/devices/pair": {
          post: { summary: "Generate pairing token", responses: { "201": { description: "Created" } } },
        },
        "/api/v1/devices/claim": {
          post: { summary: "Claim pairing token", responses: { "201": { description: "Device created" } } },
        },
        "/api/v1/api-keys": {
          get: { summary: "List API keys", responses: { "200": { description: "OK" } } },
          post: { summary: "Create API key", responses: { "201": { description: "Created" } } },
        },
        "/api/v1/api-keys/{id}": {
          delete: {
            summary: "Revoke an API key",
            parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }],
            responses: { "200": { description: "Revoked" } },
          },
        },
        "/api/v1/usage": {
          get: { summary: "Get monthly usage + plan limit", responses: { "200": { description: "OK" } } },
        },
      },
    };
  });

  // Simple HTML docs page
  app.get("/docs", async (_req, reply) => {
    reply.type("text/html; charset=utf-8").send(`<!DOCTYPE html>
<html><head><meta charset="utf-8"><title>Lenient Print API Docs</title>
<style>body{font-family:system-ui,sans-serif;max-width:900px;margin:40px auto;padding:0 20px;color:#111}
h1,h2{color:#0A0B0D} code{background:#f4f4f5;padding:2px 6px;border-radius:4px}
pre{background:#0A0B0D;color:#fff;padding:16px;border-radius:8px;overflow:auto}</style>
</head><body>
<h1>Lenient Print Cloud API</h1>
<p>Spec: <a href="/api/v1/openapi.json">/api/v1/openapi.json</a></p>
<h2>Authentication</h2>
<p>All endpoints require an API key: <code>Authorization: Bearer lpk_live_...</code></p>
<h2>Quickstart</h2>
<pre>curl -X POST http://localhost:3000/api/v1/print-jobs \\
  -H "Authorization: Bearer lpk_live_YOUR_KEY" \\
  -H "Content-Type: application/json" \\
  -d '{"printer_id":"...","document_type":"raw","content":"SGVsbG8gTGVuaWVudA=="}'</pre>
<h2>Endpoints</h2>
<ul>
  <li><code>POST /api/v1/print-jobs</code> — submit a job</li>
  <li><code>GET /api/v1/print-jobs/{id}</code> — job status</li>
  <li><code>GET /api/v1/print-jobs</code> — list jobs</li>
  <li><code>POST /api/v1/print-jobs/{id}/cancel</code> — cancel</li>
  <li><code>GET /api/v1/printers</code> — list printers</li>
  <li><code>POST /api/v1/printers</code> — register printer</li>
  <li><code>GET /api/v1/devices</code> — list devices</li>
  <li><code>POST /api/v1/devices/pair</code> — pairing token</li>
  <li><code>POST /api/v1/devices/claim</code> — claim pairing token</li>
  <li><code>GET /api/v1/api-keys</code> — list API keys</li>
  <li><code>POST /api/v1/api-keys</code> — create API key</li>
  <li><code>DELETE /api/v1/api-keys/{id}</code> — revoke API key</li>
  <li><code>GET /api/v1/usage</code> — monthly usage + plan</li>
</ul>
</body></html>`);
  });
}