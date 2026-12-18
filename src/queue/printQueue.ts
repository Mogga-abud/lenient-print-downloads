// src/queue/printQueue.ts

import * as fs from "node:fs";
import * as path from "node:path";
import * as crypto from "node:crypto";
import type { PrintJob, QueueData } from "./types.js";
import { DEFAULT_MAX_ATTEMPTS } from "./types.js";
import { logger } from "../monitoring/logger.js";

const QUEUE_FILE = path.join(process.cwd(), "data", "print-queue.json");

function loadQueue(): QueueData {
  try {
    if (!fs.existsSync(QUEUE_FILE)) return { jobs: [] };
    const raw = fs.readFileSync(QUEUE_FILE, "utf-8");
    return JSON.parse(raw);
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
    logger.error("queue", "Failed to save queue file", e);
  }
}

export class PrintQueue {
  static enqueue(
    job: Omit<
      PrintJob,
      "id" | "status" | "attempts" | "createdAt" | "updatedAt" | "nextAttemptAt"
    >
  ): PrintJob {
    const data = loadQueue();
    const newJob: PrintJob = {
      ...job,
      maxAttempts: job.maxAttempts ?? DEFAULT_MAX_ATTEMPTS,
      id: crypto.randomUUID(),
      status: "pending",
      attempts: 0,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
    data.jobs.push(newJob);
    saveQueue(data);
    logger.info("queue", "Enqueued job " + newJob.id);
    return newJob;
  }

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

  static updateStatus(
    id: string,
    status: PrintJob["status"],
    error?: string,
    nextAttemptAt?: string
  ): void {
    const data = loadQueue();
    const job = data.jobs.find((j) => j.id === id);
    if (!job) return;

    if (status === "processing") {
      job.attempts += 1;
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
    }

    saveQueue(data);
  }

  static getAllJobs(): PrintJob[] {
    return loadQueue().jobs;
  }
}