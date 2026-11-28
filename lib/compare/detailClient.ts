/**
 * Client-side orchestration for Smart/Detailed runs.
 *
 * The server only does short, bounded work: a PURE estimate, one coarse
 * screening pass (Smart), ONE block per request, and a streaming merge. This
 * module drives those steps with limited concurrency (3), per-block retries
 * (2, backing off on 429/5xx), continues past failed blocks, and surfaces
 * distinct error codes with a next step — never a bare "try again shortly".
 */
import type { AnalyzeRequestBody } from "@/lib/compare/run";

/** The confirm-card numbers (PURE arithmetic on the server). */
export interface DetailEstimateResponse {
  detail: "detailed" | "smart";
  blocksTotal: number;
  blocksSelected: number;
  perBlockPu: number;
  screeningPu: number;
  estimatedPuMin: number;
  estimatedPuMax: number;
  estimatedSecondsMin: number;
  estimatedSecondsMax: number;
  budgetRemainingRenders: number | null;
  budgetLimitRenders: number;
  fitsBudget: boolean;
  rendersNeeded: number;
  cap: number;
  overQuickLimit: boolean;
  screeningMeters: number | null;
}

export interface DetailBeginResponse {
  detail: "detailed" | "smart";
  indexes: number[];
  blocksTotal: number;
  screeningPu: number;
  screeningMeters: number | null;
}

export interface DetailMergeResult {
  key: string;
  overlayUrl: string;
  aiEnabled: boolean;
  stats: import("@/lib/analysis/types").CompareStats;
  events: GeoJSON.Feature[];
  eventsTotal: number;
  detail: {
    mode: "detailed" | "smart";
    blocks: number;
    blocksTotal: number;
    failedBlocks: number[];
    tiles: string;
  };
}

export class DetailClientError extends Error {
  readonly code: string;
  /** Seconds until a rate limit resets, when known. */
  readonly retryAfterSeconds: number | null;

  constructor(code: string, message: string, retryAfterSeconds: number | null = null) {
    super(message);
    this.name = "DetailClientError";
    this.code = code;
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

/** Next-step guidance per code — appended when the server message lacks one. */
const NEXT_STEPS: Record<string, string> = {
  ESTIMATE_FAILED: "Next step: try again, or use Quick mode for a fast overview.",
  GRID_TOO_LARGE: "Next step: choose Smart detail, pick a smaller tehsil, or use Quick mode.",
  RATE_LIMITED: "Next step: wait a moment and press Retry failed blocks.",
  BUDGET_EXCEEDED: "Next step: use Quick mode, pick a smaller tehsil, or try again later.",
  BLOCK_FAILED: "Next step: press \"Retry failed blocks\" (cached blocks are free).",
  SCREENING_FAILED: "Next step: try again in a minute, use Detailed mode, or pick a smaller tehsil.",
  MERGE_FAILED: "Next step: press \"Retry failed blocks\", or use Quick mode.",
  TIMEOUT: "Next step: retry, use Quick mode, or pick a smaller tehsil.",
  CDSE_QUOTA: "Next step: the Copernicus processing-unit quota is exhausted — try again after it renews.",
  CDSE_AUTH: "Next step: the Copernicus account needs attention (plan/credentials) — contact the administrator.",
  CDSE_BAD_REQUEST: "Next step: try Quick mode; report this if it persists.",
};

export function detailErrorMessage(code: string, message: string, retryAfterSeconds?: number | null): string {
  const base = message.trim();
  const retry =
    code === "RATE_LIMITED" && retryAfterSeconds
      ? ` (retry in ~${Math.ceil(retryAfterSeconds)}s)`
      : "";
  const hasNextStep = /next step/i.test(base);
  const next = hasNextStep ? "" : ` ${NEXT_STEPS[code] ?? NEXT_STEPS.MERGE_FAILED}`;
  return `${base}${retry}${next}`;
}

function errorFromPayload(
  status: number,
  payload: { code?: string; message?: string } | null,
  fallback: string,
  retryAfterSeconds: number | null = null,
): DetailClientError {
  const code =
    payload?.code ??
    (status === 429 ? "RATE_LIMITED" : status === 413 ? "GRID_TOO_LARGE" : status === 504 ? "TIMEOUT" : "BLOCK_FAILED");
  return new DetailClientError(
    code,
    detailErrorMessage(code, payload?.message ?? fallback, retryAfterSeconds),
    retryAfterSeconds,
  );
}

/** One POST with a JSON body; throws DetailClientError on failure. */
async function postJson<T>(
  path: string,
  body: unknown,
  options: { signal?: AbortSignal; timeoutMs?: number; fallback: string },
): Promise<T> {
  let response: Response;
  try {
    response = await fetch(path, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal: options.signal
        ? AbortSignal.any([options.signal, AbortSignal.timeout(options.timeoutMs ?? 120_000)])
        : AbortSignal.timeout(options.timeoutMs ?? 120_000),
    });
  } catch (error) {
    if ((error as Error).name === "AbortError" || (error as Error).name === "TimeoutError") {
      // A user cancel propagates as-is; a timeout is a retryable failure.
      if (options.signal?.aborted) throw error;
      throw new DetailClientError(
        "TIMEOUT",
        detailErrorMessage("TIMEOUT", `${options.fallback} (timed out).`),
      );
    }
    throw new DetailClientError(
      "BLOCK_FAILED",
      detailErrorMessage("BLOCK_FAILED", `${options.fallback} (network error).`),
    );
  }
  if (!response.ok) {
    const payload = (await response.json().catch(() => null)) as
      | { code?: string; message?: string }
      | null;
    const retryAfter = Number(response.headers.get("Retry-After"));
    throw errorFromPayload(
      response.status,
      payload,
      options.fallback,
      Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter : null,
    );
  }
  return (await response.json()) as T;
}

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** GET the pure estimate (no quota, no rendering). */
export function fetchDetailEstimate(
  body: AnalyzeRequestBody,
  options: { signal?: AbortSignal } = {},
): Promise<DetailEstimateResponse> {
  return postJson<DetailEstimateResponse>("/api/compare/detail/estimate", body, {
    signal: options.signal,
    timeoutMs: 60_000,
    fallback: "Could not compute the cost estimate.",
  });
}

/** After confirm: quotas + budget pre-flight + (Smart) the coarse screening. */
export function beginDetailRun(
  body: AnalyzeRequestBody,
  options: { signal?: AbortSignal } = {},
): Promise<DetailBeginResponse> {
  return postJson<DetailBeginResponse>("/api/compare/detail/begin", body, {
    signal: options.signal,
    timeoutMs: 280_000,
    fallback: "Could not start the detailed run.",
  });
}

/**
 * One block with up to 2 retries. 429 honours Retry-After; 5xx/network back
 * off 1s then 3s. Deterministic errors (quota/auth) surface immediately.
 */
export async function fetchDetailBlock(
  body: AnalyzeRequestBody,
  index: number,
  options: { signal?: AbortSignal; onRetry?: (attempt: number, delayMs: number) => void } = {},
): Promise<void> {
  const attempts = 3;
  for (let attempt = 1; attempt <= attempts; attempt++) {
    try {
      await postJson<{ index: number }>("/api/compare/detail/block", { params: body, index }, {
        signal: options.signal,
        timeoutMs: 240_000,
        fallback: `Block ${index + 1} failed.`,
      });
      return;
    } catch (error) {
      const err = error as DetailClientError;
      if ((error as Error).name === "AbortError" && options.signal?.aborted) throw error;
      const retryable =
        err.code === "RATE_LIMITED" || err.code === "BLOCK_FAILED" || err.code === "TIMEOUT";
      if (!retryable || attempt === attempts) throw err;
      const delayMs =
        err.code === "RATE_LIMITED" && err.retryAfterSeconds
          ? Math.min(30_000, Math.ceil(err.retryAfterSeconds) * 1000)
          : attempt === 1
            ? 1_000
            : 3_000;
      options.onRetry?.(attempt, delayMs);
      await sleep(delayMs);
    }
  }
}

/**
 * Streaming merge: events arrive in NDJSON batches (each ≤50 features) and
 * are handed to `onEvents` as they land; the returned result carries the
 * stats + keys (no events — the caller keeps the streamed accumulation).
 */
export async function mergeDetailRun(
  body: AnalyzeRequestBody,
  indexes: number[],
  failed: number[],
  options: {
    signal?: AbortSignal;
    onEvents?: (features: GeoJSON.Feature[]) => void;
    onStage?: (stage: string) => void;
  } = {},
): Promise<Omit<DetailMergeResult, "events">> {
  let response: Response;
  try {
    response = await fetch("/api/compare/detail/merge", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ params: body, indexes, failed }),
      signal: options.signal
        ? AbortSignal.any([options.signal, AbortSignal.timeout(280_000)])
        : AbortSignal.timeout(280_000),
    });
  } catch (error) {
    if (options.signal?.aborted) throw error;
    throw new DetailClientError(
      "TIMEOUT",
      detailErrorMessage("TIMEOUT", "Merging the blocks timed out."),
    );
  }
  const contentType = response.headers.get("content-type") ?? "";
  if (!response.ok || !contentType.includes("ndjson")) {
    const payload = (await response.json().catch(() => null)) as
      | { code?: string; message?: string }
      | null;
    throw errorFromPayload(response.status, payload, "Merging the blocks failed.");
  }
  const reader = response.body?.getReader();
  if (!reader) {
    throw new DetailClientError(
      "MERGE_FAILED",
      detailErrorMessage("MERGE_FAILED", "The merge stream is unavailable in this browser."),
    );
  }
  const decoder = new TextDecoder();
  let buffer = "";
  let result: Omit<DetailMergeResult, "events"> | null = null;
  const consume = (line: string): void => {
    const frame = JSON.parse(line) as
      | { type: "stage"; stage: string }
      | { type: "events"; features: GeoJSON.Feature[] }
      | ({ type: "result"; eventsTotal: number; eventsCap: number } & Omit<DetailMergeResult, "events">)
      | { type: "error"; code: string; message: string };
    if (frame.type === "stage") {
      options.onStage?.(frame.stage);
      return;
    }
    if (frame.type === "events") {
      if (frame.features.length > 0) options.onEvents?.(frame.features);
      return;
    }
    if (frame.type === "error") {
      throw new DetailClientError(
        frame.code,
        detailErrorMessage(frame.code, frame.message),
      );
    }
    result = {
      key: frame.key,
      overlayUrl: frame.overlayUrl,
      aiEnabled: frame.aiEnabled,
      stats: frame.stats,
      eventsTotal: frame.eventsTotal,
      detail: frame.detail,
    };
  };
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let newline = buffer.indexOf("\n");
      while (newline >= 0) {
        const line = buffer.slice(0, newline).trim();
        buffer = buffer.slice(newline + 1);
        if (line) consume(line);
        newline = buffer.indexOf("\n");
      }
    }
    if (buffer.trim()) consume(buffer.trim());
  } catch (error) {
    if ((error as DetailClientError).code) throw error;
    if (options.signal?.aborted) throw error;
    throw new DetailClientError(
      "MERGE_FAILED",
      detailErrorMessage("MERGE_FAILED", "Merging the blocks failed mid-stream."),
    );
  }
  if (!result) {
    throw new DetailClientError(
      "MERGE_FAILED",
      detailErrorMessage("MERGE_FAILED", "The merge stream ended without a result."),
    );
  }
  return result;
}

export interface DetailRunOutcome {
  result: DetailMergeResult;
  failed: number[];
  succeeded: number[];
  blocksTotal: number;
}

/**
 * Full client-orchestrated run: begin → blocks (concurrency 3, retries,
 * continue-on-failure) → streaming merge. Failed blocks finish the run with
 * a partial result; the caller can retry only those.
 */
export async function runDetailComparison(
  body: AnalyzeRequestBody,
  options: {
    signal?: AbortSignal;
    onProgress?: (progress: { stage: "screen" | "block" | "merge"; done?: number; total?: number }) => void;
    /** Retry path: blocks already merged (cached, not refetched) + the ones
     *  that failed and must be fetched again. */
    reuse?: { indexes: number[]; failed: number[] };
  } = {},
): Promise<DetailRunOutcome> {
  let toFetch: number[];
  let mergeBase: number[];
  let blocksTotal: number;
  if (options.reuse) {
    toFetch = [...options.reuse.failed];
    mergeBase = [...options.reuse.indexes];
    blocksTotal = toFetch.length;
    options.onProgress?.({ stage: "block", done: 0, total: blocksTotal });
  } else {
    options.onProgress?.({ stage: body.detail === "smart" ? "screen" : "block" });
    const begin = await beginDetailRun(body, { signal: options.signal });
    toFetch = [...begin.indexes];
    mergeBase = [];
    blocksTotal = begin.blocksTotal;
    options.onProgress?.({ stage: "block", done: 0, total: toFetch.length });
  }

  const CONCURRENCY = 3;
  const succeeded: number[] = [...mergeBase];
  const failed: number[] = [];
  let cursor = 0;
  let done = 0;
  const total = toFetch.length;

  const worker = async (): Promise<void> => {
    for (;;) {
      if (options.signal?.aborted) throw Object.assign(new Error("cancelled"), { name: "AbortError" });
      const position = cursor;
      cursor += 1;
      if (position >= toFetch.length) return;
      const index = toFetch[position]!;
      try {
        await fetchDetailBlock(body, index, { signal: options.signal });
        succeeded.push(index);
      } catch (error) {
        if ((error as Error).name === "AbortError" && options.signal?.aborted) throw error;
        const err = error as DetailClientError;
        // A global quota/auth failure ends the run — retrying blocks cannot help.
        if (err.code === "CDSE_QUOTA" || err.code === "CDSE_AUTH" || err.code === "CDSE_BAD_REQUEST") {
          throw new DetailClientError(
            err.code,
            detailErrorMessage(err.code, err.message),
          );
        }
        failed.push(index);
      }
      done += 1;
      options.onProgress?.({ stage: "block", done, total });
    }
  };
  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, Math.max(1, total)) }, worker));

  options.onProgress?.({ stage: "merge" });
  const events: GeoJSON.Feature[] = [];
  const merged = await mergeDetailRun(body, succeeded, failed, {
    signal: options.signal,
    onEvents: (features) => events.push(...features),
  });
  // Largest first — same ordering the server uses for inline events.
  events.sort((a, b) => Number(b.properties?.areaHa ?? 0) - Number(a.properties?.areaHa ?? 0));
  return {
    result: { ...merged, events },
    failed: failed.sort((a, b) => a - b),
    succeeded,
    blocksTotal,
  };
}
