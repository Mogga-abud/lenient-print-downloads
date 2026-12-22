// src/queue/printQueue.ts

import * as fs from "node:fs";
import * as path from "node:path";
import * as crypto from "node:crypto";
import type { PrintJob, QueueData } from "./types.js";
import { DEFAULT_MAX_ATTEMPTS } from "./types.js";
import { logger } from "../monitoring/logger.js";

const QUEUE_FILE = path.join(process.cwd(), "data", "print-queue.json");

// Reaper: a job that's been "processing" for more than this is assumed to be
// orphaned by a crash. Tuned high enough that a legitimately slow printer
// (network timeout at 5s, plus retries within the same tick) never trips it.
const ORPHANED_AFTER_MS = 5 * 60 * 1000; // 5 minutes

// Prune thresholds
const PRUNE_COMPLETED_AFTER_MS = 7 * 24 * 60 * 60 * 1000; // 7 days
const PRUNE_FAILED_AFTER_MS = 30 * 24 * 60 * 60 * 1000; // 30 days
const PRUNE_HARD_CAP = 5000; // max jobs in the file

// Idempotency window — the same key within this window returns the existing job
const IDEMPOTENCY_TTL_MS = 5 * 60 * 1000; // 5 minutes

// In-memory idempotency map. Not persisted — if the service restarts within
// the TTL window, a POS retry will re-enqueue. That's acceptable because a
// restarted service had its previous job abandoned anyway.
const IDEMPOTENCY_MAP = new Map<string, { jobId: string; at: number }>();

// ---------------------------------------------------------------------------
// LOAD / SAVE
// ---------------------------------------------------------------------------

function loadQueue(): QueueData {
  try {
    if (!fs.existsSync(QUEUE_FILE)) return { jobs: [] };
    const raw = fs.readFileSync(QUEUE_FILE, "utf-8");
    const data = JSON.parse(raw) as QueueData;
    if (!Array.isArray(data.jobs)) {
      logger.warn("queue", "print-queue.json has invalid structure — starting empty");
      return { jobs: [] };
    }
    return data;
  } catch (e) {
    logger.error("queue", "Failed to load queue file", e);
    return { jobs: [] };
  }
}

function saveQueue(data: QueueData): void {
  try {
    const dir = path.dirname(QUEUE_FILE);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(QUEUE_FILE, JSON.stringify(data, null, 2), "utf-8");
  } catch (e) {
    logger.error("queue", "Failed to save queue file — jobs may be lost", e);
  }
}

// ---------------------------------------------------------------------------
// PRINT QUEUE
// ---------------------------------------------------------------------------

export class PrintQueue {
  /**
   * Enqueue a new print job. If `idempotencyKey` is provided and matches a
   * previously-enqueued job within the TTL window, returns that job instead
   * of creating a new one. This prevents double-printing when the POS retries
   * on a network error.
   */
  static enqueue(
    job: Omit<
      PrintJob,
      "id" | "status" | "attempts" | "createdAt" | "updatedAt" | "nextAttemptAt" | "startedAt"
    > & { idempotencyKey?: string }
  ): PrintJob {
    // --- Idempotency check ---
    if (job.idempotencyKey) {
      const existing = IDEMPOTENCY_MAP.get(job.idempotencyKey);
      if (existing && Date.now() - existing.at < IDEMPOTENCY_TTL_MS) {
        const data = loadQueue();
        const found = data.jobs.find((j) => j.id === existing.jobId);
        if (found) {
          logger.info(
            "queue",
            `Idempotency hit — returning existing job ${found.id} for key ${job.idempotencyKey}`
          );
          return found;
        }
        // Job was pruned or manually removed — fall through and create a new one
        IDEMPOTENCY_MAP.delete(job.idempotencyKey);
      }
    }

    // --- Create the job ---
    const data = loadQueue();
    const { idempotencyKey, ...jobWithoutKey } = job;
    const newJob: PrintJob = {
      ...jobWithoutKey,
      maxAttempts: job.maxAttempts ?? DEFAULT_MAX_ATTEMPTS,
      id: crypto.randomUUID(),
      status: "pending",
      attempts: 0,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
    data.jobs.push(newJob);
    saveQueue(data);

    // --- Record idempotency key ---
    if (idempotencyKey) {
      IDEMPOTENCY_MAP.set(idempotencyKey, { jobId: newJob.id, at: Date.now() });
      // Cap the map size so a flood of unique keys can't leak memory
      if (IDEMPOTENCY_MAP.size > 1000) {
        const cutoff = Date.now() - IDEMPOTENCY_TTL_MS;
        for (const [k, v] of IDEMPOTENCY_MAP.entries()) {
          if (v.at < cutoff) IDEMPOTENCY_MAP.delete(k);
        }
      }
    }

    logger.info("queue", "Enqueued job " + newJob.id);
    return newJob;
  }

  /**
   * Return the next job eligible to be processed, or null if none.
   * Picks the oldest pending job that isn't in backoff and hasn't exhausted
   * its attempts.
   */
  static getNextPending(): PrintJob | null {
    const data = loadQueue();
    const now = Date.now();
    const eligible = data.jobs
      .filter((j) => {
        if (j.status === "completed") return false;
        if (j.status === "processing") return false;
        if (j.attempts >= j.maxAttempts) return false;
        if (j.nextAttemptAt && new Date(j.nextAttemptAt).getTime() > now) return false;
        return true;
      })
      .sort((a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime());
    return eligible.length > 0 ? eligible[0] : null;
  }

  /**
   * Update a job's status. When moving to `processing`, records `startedAt`
   * so the orphan reaper can detect stuck jobs. When moving to `failed`
   * with `nextAttemptAt`, schedules a retry.
   */
  static updateStatus(
    id: string,
    status: PrintJob["status"],
    error?: string,
    nextAttemptAt?: string
  ): void {
    const data = loadQueue();
    const job = data.jobs.find((j) => j.id === id);
    if (!job) {
      logger.warn("queue", `updateStatus: job ${id} not found`);
      return;
    }

    if (status === "processing") {
      job.attempts += 1;
      job.startedAt = new Date().toISOString();
    }

    job.status = status;
    job.updatedAt = new Date().toISOString();

    if (status === "failed") {
      if (error) job.error = error;
      job.nextAttemptAt = nextAttemptAt || undefined;
    }

    if (status === "completed") {
      job.error = undefined;
      job.nextAttemptAt = undefined;
      job.startedAt = undefined;
    }

    if (status === "pending") {
      // Manually retried — clear the previous attempt's startedAt so the
      // orphan reaper doesn't count old time against the new attempt
      job.startedAt = undefined;
    }

    saveQueue(data);
  }

  /**
   * Manually cancel a pending or processing job (from the dashboard).
   * Completed jobs cannot be cancelled — they've already printed.
   */
  static cancel(id: string): PrintJob | null {
    const data = loadQueue();
    const job = data.jobs.find((j) => j.id === id);
    if (!job) return null;
    if (job.status === "completed") {
      throw new Error("Cannot cancel a completed job");
    }
    job.status = "failed";
    job.error = "Cancelled by user";
    job.nextAttemptAt = undefined;
    job.updatedAt = new Date().toISOString();
    saveQueue(data);
    logger.info("queue", `Job ${id} cancelled by user`);
    return job;
  }

  /**
   * Manually retry a failed job (from the dashboard). Resets attempts and
   * schedules it for immediate processing.
   */
  static retry(id: string): PrintJob | null {
    const data = loadQueue();
    const job = data.jobs.find((j) => j.id === id);
    if (!job) return null;
    if (job.status === "completed") {
      throw new Error("Cannot retry a completed job");
    }
    job.status = "pending";
    job.attempts = 0;
    job.error = undefined;
    job.nextAttemptAt = undefined;
    job.startedAt = undefined;
    job.updatedAt = new Date().toISOString();
    saveQueue(data);
    logger.info("queue", `Job ${id} queued for retry by user`);
    return job;
  }

  /**
   * On startup, recover any job stuck in "processing" from a previous
   * process that died mid-job. Moves it back to "pending" so the worker
   * picks it up again, or to "failed" if it has already exhausted its
   * attempts.
   */
  static recoverOrphanedJobs(staleAfterMs: number = ORPHANED_AFTER_MS): number {
    const data = loadQueue();
    const now = Date.now();
    let recovered = 0;

    for (const job of data.jobs) {
      if (job.status !== "processing") continue;

      // Use startedAt; fall back to updatedAt if startedAt is missing
      // (older jobs written before this field existed)
      const startedAtMs = job.startedAt
        ? new Date(job.startedAt).getTime()
        : job.updatedAt
        ? new Date(job.updatedAt).getTime()
        : 0;

      if (!startedAtMs || now - startedAtMs < staleAfterMs) continue;

      if (job.attempts >= job.maxAttempts) {
        job.status = "failed";
        if (!job.error) job.error = "Abandoned while processing (service restart)";
      } else {
        job.status = "pending";
        job.nextAttemptAt = undefined;
      }
      job.startedAt = undefined;
      job.updatedAt = new Date().toISOString();
      recovered++;
    }

    if (recovered > 0) {
      saveQueue(data);
      logger.info("queue", `Recovered ${recovered} orphaned job(s) from previous run`);
    }
    return recovered;
  }

  /**
   * Prune old completed/failed jobs to keep the queue file from growing
   * without bound. Called periodically from the worker.
   *
   * Rules:
   *  - Completed jobs older than 7 days → removed
   *  - Failed jobs older than 30 days → removed
   *  - Hard cap: max 5000 jobs total, drop oldest non-pending first
   */
  static prune(
    completedMaxAgeMs: number = PRUNE_COMPLETED_AFTER_MS,
    failedMaxAgeMs: number = PRUNE_FAILED_AFTER_MS,
    maxJobs: number = PRUNE_HARD_CAP
  ): number {
    const data = loadQueue();
    const now = Date.now();
    const before = data.jobs.length;

    // Age-based prune
    data.jobs = data.jobs.filter((job) => {
      if (job.status === "processing" || job.status === "pending") return true;
      const updatedAtMs = job.updatedAt ? new Date(job.updatedAt).getTime() : 0;
      if (!updatedAtMs) return true;
      const age = now - updatedAtMs;
      if (job.status === "completed" && age > completedMaxAgeMs) return false;
      if (job.status === "failed" && age > failedMaxAgeMs) return false;
      return true;
    });

    // Hard cap — if still over, drop the oldest completed/failed jobs
    if (data.jobs.length > maxJobs) {
      const nonPendingCount = data.jobs.filter(
        (j) => j.status === "completed" || j.status === "failed"
      ).length;
      const toDrop = data.jobs.length - maxJobs;

      if (nonPendingCount > 0 && toDrop > 0) {
        // Sort non-pending by updatedAt ascending (oldest first), drop `toDrop`
        const droppable = data.jobs
          .filter((j) => j.status === "completed" || j.status === "failed")
          .sort(
            (a, b) =>
              new Date(a.updatedAt || a.createdAt).getTime() -
              new Date(b.updatedAt || b.createdAt).getTime()
          )
          .slice(0, Math.min(toDrop, nonPendingCount));

        const dropIds = new Set(droppable.map((j) => j.id));
        data.jobs = data.jobs.filter((j) => !dropIds.has(j.id));
      }
    }

    const removed = before - data.jobs.length;
    if (removed > 0) {
      saveQueue(data);
      logger.info("queue", `Pruned ${removed} old job(s); queue now has ${data.jobs.length}`);
    }
    return removed;
  }

  /** All jobs, in insertion order. */
  static getAllJobs(): PrintJob[] {
    return loadQueue().jobs;
  }

  /** Quick summary for the /health and /status endpoints. */
  static queueSize(): { total: number; pending: number; processing: number; completed: number; failed: number } {
    const jobs = loadQueue().jobs;
    const out = { total: jobs.length, pending: 0, processing: 0, completed: 0, failed: 0 };
    for (const j of jobs) {
      if (j.status === "pending") out.pending++;
      else if (j.status === "processing") out.processing++;
      else if (j.status === "completed") out.completed++;
      else if (j.status === "failed") out.failed++;
    }
    return out;
  }

  /** Return a single job by id, or null. */
  static getJobById(id: string): PrintJob | null {
    return loadQueue().jobs.find((j) => j.id === id) || null;
  }
}