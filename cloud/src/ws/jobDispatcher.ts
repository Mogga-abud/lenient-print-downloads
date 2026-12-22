// cloud/src/ws/jobDispatcher.ts

type SocketLike = {
  send: (data: string) => void;
  close: (code?: number, reason?: string) => void;
  readyState: number;
};

const sockets = new Map<string, SocketLike>();

export function registerSocket(deviceId: string, socket: SocketLike) {
  sockets.set(deviceId, socket);
}

export function unregisterSocket(deviceId: string) {
  sockets.delete(deviceId);
}

/**
 * Close an active socket (used by device revocation). Safe to call if the
 * device has no socket — no-op.
 */
export function closeSocket(deviceId: string, code = 4403, reason = "Revoked") {
  const socket = sockets.get(deviceId);
  if (!socket) return;
  try {
    socket.close(code, reason);
  } catch {
    // ignore
  }
  sockets.delete(deviceId);
}

export function isDeviceOnline(deviceId: string): boolean {
  const socket = sockets.get(deviceId);
  return !!socket && socket.readyState === 1;
}

export function dispatchJob(
  deviceId: string,
  job: any,
  printer?: { ip?: string | null; port?: number | null }
): boolean {
  const socket = sockets.get(deviceId);
  if (!socket || socket.readyState !== 1) {
    return false;
  }

  // Postgres JSONB columns are returned by postgres.js as a JSON string in
  // some code paths. Normalise to an object so the Windows client receives
  // a real object at payload.content — not a string that needs re-parsing.
  let payload: any = job.payload;
  if (typeof payload === "string") {
    try {
      payload = JSON.parse(payload);
    } catch {
      // leave as-is if it's not valid JSON
    }
  }

  socket.send(
    JSON.stringify({
      type: "job",
      job_id: job.id,
      printer_id: job.printer_id,
      printer_ip: printer?.ip ?? null,
      printer_port: printer?.port ?? 9100,
      document_type: job.document_type,
      payload,
    })
  );
  return true;
}