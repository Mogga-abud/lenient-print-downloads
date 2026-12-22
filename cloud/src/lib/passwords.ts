import { hash, verify } from "@node-rs/argon2";

// Argon2id — OWASP-recommended baseline params (19 MiB, t=2, p=1).
// @node-rs/argon2 uses Argon2id by default for `hash`.
const ARGON_OPTS = {
  memoryCost: 19456,
  timeCost: 2,
  parallelism: 1,
} as const;

export async function hashPassword(plain: string): Promise<string> {
  return hash(plain, ARGON_OPTS);
}

export async function verifyPassword(plain: string, encoded: string): Promise<boolean> {
  try {
    return await verify(encoded, plain);
  } catch {
    return false;
  }
}