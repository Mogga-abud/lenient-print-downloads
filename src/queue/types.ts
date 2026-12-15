export type PrintJobStatus = "pending" | "processing" | "completed" | "failed";
export type PrintJobType = "receipt" | "kot" | "test";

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
}

export interface QueueData {
  jobs: PrintJob[];
}