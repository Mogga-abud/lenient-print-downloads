// src/queue/types.ts

export type PrintJobStatus = "pending" | "processing" | "completed" | "failed";
export type PrintJobType = "receipt" | "kot" | "test" | "bill" | "raw";

export const DEFAULT_MAX_ATTEMPTS = 10;

/**
 * Statuses that count as "active" — a job in one of these states has not
 * finished its lifecycle yet. Used for queue health, pruning decisions,
 * and dashboard "pending count".
 */
export const ACTIVE_JOB_STATUSES: ReadonlyArray<PrintJobStatus> = [
  "pending",
  "processing",
];

/**
 * Statuses that count as "terminal" — the job's lifecycle is over. Used
 * for pruning (only terminal jobs can be pruned) and for dashboard
 * "completed/failed" counters.
 */
export const TERMINAL_JOB_STATUSES: ReadonlyArray<PrintJobStatus> = [
  "completed",
  "failed",
];

export interface PrintJob {
  id: string;
  type: PrintJobType;
  printerIp: string;
  printerPort: number;
  payload: any;

  status: PrintJobStatus;
  attempts: number;
  maxAttempts: number;

  createdAt: string;
  updatedAt: string;

  /**
   * ISO timestamp of when the current processing attempt started.
   * Set by PrintQueue.updateStatus(..., "processing") and cleared when
   * the job moves to "completed", "pending" (manual retry) or "failed".
   * Used by PrintQueue.recoverOrphanedJobs() to detect jobs stuck in
   * "processing" after a service crash.
   */
  startedAt?: string;

  /**
   * ISO timestamp of when the next retry is due. Absent or in the past
   * means the job is eligible for immediate processing.
   */
  nextAttemptAt?: string;

  error?: string;

  // v0.3.0: multi-printer routing
  /** "kitchen" | "bar" | "reception" | "cashier" | "both" */
  station?: string;
  /** explicit printer id (overrides station) */
  printerId?: string;

  // v0.4.0: cloud job correlation
  /**
   * If this job came from the cloud (via WebSocket relay), this holds the
   * cloud-side job id so the cloud client can send the right ack when the
   * local job completes or fails.
   */
  cloudJobId?: string;
}

export interface QueueData {
  jobs: PrintJob[];
}

/**
 * Summary of queue contents — returned by PrintQueue.queueSize().
 * Shape is stable for the /health and /status API responses.
 */
export interface QueueCounts {
  total: number;
  pending: number;
  processing: number;
  completed: number;
  failed: number;
}