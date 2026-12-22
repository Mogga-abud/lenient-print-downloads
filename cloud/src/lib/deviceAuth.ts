import jwt from "jsonwebtoken";
import type { FastifyRequest, FastifyReply } from "fastify";
import { audit } from "./audit.js";

const secret = process.env.DEVICE_JWT_SECRET;
if (!secret || secret.length < 32) {
  throw new Error(
    "DEVICE_JWT_SECRET is not set or shorter than 32 characters. " +
    "Generate one with: node -e \"console.log(require('crypto').randomBytes(32).toString('hex'))\""
  );
}
const DEVICE_JWT_SECRET: string = secret;

const DEVICE_JWT_TTL_DAYS = Number(process.env.DEVICE_JWT_TTL_DAYS) || 7;
const DEVICE_JWT_TTL_SEC = DEVICE_JWT_TTL_DAYS * 24 * 60 * 60;

export interface DeviceJwtPayload {
  sub: string;
  org: string;
  typ: "device";
}

export function signDeviceJwt(deviceId: string, organizationId: string): string {
  const payload: DeviceJwtPayload = {
    sub: deviceId,
    org: organizationId,
    typ: "device",
  };
  return jwt.sign(payload, DEVICE_JWT_SECRET, { expiresIn: DEVICE_JWT_TTL_SEC });
}

function isDeviceJwtPayload(v: unknown): v is DeviceJwtPayload {
  return (
    typeof v === "object" &&
    v !== null &&
    typeof (v as any).sub === "string" &&
    typeof (v as any).org === "string" &&
    (v as any).typ === "device"
  );
}

export function verifyDeviceJwt(token: string): DeviceJwtPayload | null {
  try {
    const decoded = jwt.verify(token, DEVICE_JWT_SECRET);
    if (!isDeviceJwtPayload(decoded)) return null;
    return decoded;
  } catch {
    return null;
  }
}

export async function deviceJwtAuth(req: FastifyRequest, reply: FastifyReply) {
  const header = req.headers.authorization;
  if (!header || !header.startsWith("Bearer ")) {
    void audit({
      organizationId: null,
      actorType: "system",
      action: "auth.device_failed",
      metadata: { reason: "missing_header", path: req.url },
    });
    return reply.code(401).send({ error: "Missing device JWT" });
  }
  const token = header.slice("Bearer ".length).trim();
  const payload = verifyDeviceJwt(token);
  if (!payload) {
    void audit({
      organizationId: null,
      actorType: "system",
      action: "auth.device_failed",
      metadata: { reason: "invalid_or_expired", path: req.url },
    });
    return reply.code(401).send({ error: "Invalid or expired device JWT" });
  }
  (req as any).device = { id: payload.sub, organizationId: payload.org };
}