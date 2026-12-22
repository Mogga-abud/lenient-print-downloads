// src/cloud/cloudClient.ts

import WebSocket from "ws";
import { logger } from "../src/monitoring/logger.js";
import { PrintQueue } from "../src/queue/printQueue.js";
import type { PrintJob } from "../src/queue/types.js";

const CLOUD_MODE = process.env.CLOUD_MODE || "disabled";
const CLOUD_WS_URL = process.env.CLOUD_WS_URL || "";
const CLOUD_DEVICE_JWT = process.env.CLOUD_DEVICE_JWT || "";

// local job id → cloud job id
const cloudJobMap = new Map<string, string>();

let ws: WebSocket | null = null;
let reconnectAttempts = 0;
let heartbeatTimer: NodeJS.Timeout | null = null;
let statusPollTimer: NodeJS.Timeout | null = null;

const MAX_RECONNECT_DELAY_MS = 30_000;
const HEARTBEAT_INTERVAL_MS = 30_000;
const STATUS_POLL_MS = 2_000;

function sendAck(jobId: string, status: string, error?: string) {
  if (!ws || ws.readyState !== WebSocket.OPEN) {
    logger.warn("cloud", `Cannot ack ${jobId} (${status}) — WS not open`);
    return;
  }
  const msg: any = { type: "ack", job_id: jobId, status };
  if (error) msg.error = error;
  ws.send(JSON.stringify(msg));
  logger.info("cloud", `Ack sent: ${jobId} → ${status}`);
}

function pollLocalJobStatus() {
  if (cloudJobMap.size === 0) return;
  const allJobs: PrintJob[] = PrintQueue.getAllJobs();
  for (const [localId, cloudId] of cloudJobMap.entries()) {
    const job: PrintJob | undefined = allJobs.find((j: PrintJob) => j.id === localId);
    if (!job) {
      cloudJobMap.delete(localId);
      continue;
    }
    if (job.status === "completed") {
      sendAck(cloudId, "completed");
      cloudJobMap.delete(localId);
    } else if (job.status === "failed") {
      sendAck(cloudId, "failed", job.error);
      cloudJobMap.delete(localId);
    }
  }
}

function connect() {
  if (!CLOUD_WS_URL || !CLOUD_DEVICE_JWT) {
    logger.error("cloud", "CLOUD_WS_URL or CLOUD_DEVICE_JWT missing — cloud disabled");
    return;
  }

  const url = `${CLOUD_WS_URL}?token=${encodeURIComponent(CLOUD_DEVICE_JWT)}`;
  logger.info("cloud", `Connecting to ${CLOUD_WS_URL} ...`);
  ws = new WebSocket(url);

  ws.on("open", () => {
    logger.info("cloud", "Connected to cloud WebSocket");
    reconnectAttempts = 0;
    heartbeatTimer = setInterval(() => {
      if (ws && ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({ type: "ping" }));
      }
    }, HEARTBEAT_INTERVAL_MS);
  });

  ws.on("message", (raw: any) => {
    try {
      const msg = JSON.parse(raw.toString());
      if (msg.type === "pong") return;

      // ── NEW: reply to cloud-initiated pings ────────────────────────────
      // The cloud sends {type:"ping"} every 30 s and expects {type:"pong"}
      // within 10 s, otherwise it closes the socket with 4408. The device's
      // own outbound heartbeat above is a separate, independent liveness
      // check and does not answer the cloud's ping — this branch does.
      if (msg.type === "ping") {
        if (ws && ws.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify({ type: "pong", t: msg.t ?? Date.now() }));
        }
        return;
      }
      // ───────────────────────────────────────────────────────────────────

      if (msg.type === "job") {
        const { job_id, printer_ip, printer_port, payload } = msg;
        logger.info("cloud", `Received job ${job_id} for ${printer_ip}:${printer_port || 9100}`);

        if (!printer_ip) {
          logger.error("cloud", `Job ${job_id} missing printer_ip`);
          sendAck(job_id, "failed", "No printer_ip in job");
          return;
        }

        // Defensive: payload may arrive as an object OR a JSON string
        // (Postgres JSONB columns serialize as strings in some code paths).
        let payloadObj: any = payload;
        if (typeof payload === "string") {
          try {
            payloadObj = JSON.parse(payload);
          } catch {
            logger.error("cloud", `Job ${job_id} payload is a string but not valid JSON`);
            sendAck(job_id, "failed", "Invalid payload JSON");
            return;
          }
        }

        const contentBase64 = payloadObj?.content || "";
        if (typeof contentBase64 !== "string" || contentBase64.length === 0) {
          logger.error("cloud", `Job ${job_id} missing payload.content`);
          sendAck(job_id, "failed", "Missing payload.content");
          return;
        }

        try {
          Buffer.from(contentBase64, "base64");
        } catch {
          sendAck(job_id, "failed", "Invalid base64 content");
          return;
        }

        const localJob = PrintQueue.enqueue({
          type: "raw",
          printerIp: printer_ip,
          printerPort: printer_port || 9100,
          payload: { raw: contentBase64 },
          cloudJobId: job_id,
        } as any);

        cloudJobMap.set(localJob.id, job_id);
        sendAck(job_id, "delivered");
        logger.info("cloud", `Enqueued local job ${localJob.id} for cloud job ${job_id}`);
      }
    } catch (e: any) {
      logger.error("cloud", "Failed to parse WS message: " + (e?.message || e));
    }
  });

  ws.on("close", (code: number, reason: Buffer) => {
    logger.warn("cloud", `WS closed: code=${code} reason=${reason.toString()}`);
    cleanupTimers();
    scheduleReconnect();
  });

  ws.on("error", (err: any) => {
    logger.error("cloud", "WS error: " + (err?.message || err));
  });
}

function cleanupTimers() {
  if (heartbeatTimer) {
    clearInterval(heartbeatTimer);
    heartbeatTimer = null;
  }
}

function scheduleReconnect() {
  reconnectAttempts++;
  const delay = Math.min(1000 * Math.pow(2, reconnectAttempts - 1), MAX_RECONNECT_DELAY_MS);
  logger.info("cloud", `Reconnecting in ${delay}ms (attempt ${reconnectAttempts})`);
  setTimeout(connect, delay);
}

export function startCloudClient() {
  if (CLOUD_MODE !== "enabled") {
    logger.info("cloud", "Cloud mode disabled — local-only operation");
    return;
  }
  logger.info("cloud", "Starting cloud client...");
  connect();
  statusPollTimer = setInterval(pollLocalJobStatus, STATUS_POLL_MS);
}