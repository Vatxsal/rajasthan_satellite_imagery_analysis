/** Per-user hourly evidence generation budget (30/hour, in-memory instance). */

import { sharedInstance } from "@/lib/singleton";

export const EVIDENCE_PER_HOUR = 30;
const HOUR_MS = 3_600_000;

interface EvidenceState {
  /** Key: subject -> generation timestamps within the last hour. */
  hits: Map<string, number[]>;
}

const state = sharedInstance<EvidenceState>("rse.monitorEvidenceBudget", () => ({
  hits: new Map(),
}));

export interface EvidenceBudget {
  ok: boolean;
  remaining: number;
  used: number;
  retryAfterSeconds: number;
}

export function consumeEvidenceBudget(
  subject: string,
  now: number = Date.now(),
  limit = EVIDENCE_PER_HOUR,
): EvidenceBudget {
  const cutoff = now - HOUR_MS;
  const hits = (state.hits.get(subject) ?? []).filter((time) => time > cutoff);
  if (hits.length >= limit) {
    const retryAfterSeconds = Math.max(1, Math.ceil((hits[0] + HOUR_MS - now) / 1000));
    state.hits.set(subject, hits);
    return { ok: false, remaining: 0, used: hits.length, retryAfterSeconds };
  }
  hits.push(now);
  state.hits.set(subject, hits);
  if (state.hits.size > 5_000) {
    for (const [key, times] of state.hits) {
      if (times.every((time) => time <= cutoff)) state.hits.delete(key);
    }
  }
  return { ok: true, remaining: limit - hits.length, used: hits.length, retryAfterSeconds: 0 };
}

/** Test hook: clears all evidence budgets. */
export function resetEvidenceBudget(): void {
  state.hits.clear();
}
