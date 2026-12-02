/** Constant-time cron secret check (Bearer <CRON_SECRET>). */

import { createHash, timingSafeEqual } from "node:crypto";

/** Compares two strings without early-exit timing (SHA-256 digests equal length). */
export function timingSafeStringEqual(a: string, b: string): boolean {
  const left = createHash("sha256").update(a).digest();
  const right = createHash("sha256").update(b).digest();
  return timingSafeEqual(left, right);
}

/**
 * True only when the Authorization header is exactly `Bearer <secret>`.
 * A missing secret always fails closed (production: 401).
 */
export function verifyCronAuthorization(
  authorizationHeader: string | null,
  cronSecret: string | undefined,
): boolean {
  const secret = cronSecret?.trim();
  if (!secret) return false;
  if (!authorizationHeader) return false;
  return timingSafeStringEqual(authorizationHeader, `Bearer ${secret}`);
}
