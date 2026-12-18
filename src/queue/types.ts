// src/queue/types.ts

export type PrintJobStatus = "pending" | "processing" | "completed" | "failed";
export type PrintJobType = "receipt" | "kot" | "test" | "bill";

export const DEFAULT_MAX_ATTEMPTS = 10;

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
  nextAttemptAt?: string;
  error?: string;

  // v0.3.0: multi-printer routing
  station?: string;      // "kitchen" | "bar" | "reception" | "cashier" | "both"
  printerId?: string;    // explicit printer id (overrides station)
}

export interface QueueData {
  jobs: PrintJob[];
}