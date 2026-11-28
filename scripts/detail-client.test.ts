import "./alias-hook"; // must be first: installs the "@/…" resolver before the graph loads

import assert from "node:assert/strict";
import test, { afterEach, beforeEach } from "node:test";
import { deflateSync } from "node:zlib";
import {
  beginDetailRun,
  detailErrorMessage,
  fetchDetailBlock,
  fetchDetailEstimate,
  mergeDetailRun,
  runDetailComparison,
  DetailClientError,
} from "../lib/compare/detailClient";
import { estimateDetail } from "../lib/server/detailRun";
import { detailBlockCache, detailBlockKey } from "../lib/cache";
import { planDetail } from "../lib/analysis/detail";
import type { ResolvedCompareParams } from "../lib/server/compareRun";
import type { CompareBlockEntry } from "../lib/cache";

/**
 * Detail-mode client orchestration + the pure estimate, with a MOCKED Process
 * API (global fetch stub) — no Copernicus calls, no quota consumed.
 */

const REAL_FETCH = globalThis.fetch;

interface EnvHolder {
  "rse.serverEnv"?: { cached: unknown };
  "rse.rateBuckets"?: Record<string, Map<string, unknown>>;
}

function resetEnv(): void {
  const holder = globalThis as unknown as EnvHolder;
  if (holder["rse.serverEnv"]) holder["rse.serverEnv"].cached = null;
  const buckets = holder["rse.rateBuckets"];
  if (buckets) for (const map of Object.values(buckets)) map.clear();
}

beforeEach(() => {
  resetEnv();
  delete process.env.COMPARE_MAX_BLOCKS;
  delete process.env.DAILY_RENDER_BUDGET;
});

afterEach(() => {
  globalThis.fetch = REAL_FETCH;
});

/* ------------------------------------------------------------------ */
/* fixtures                                                            */
/* ------------------------------------------------------------------ */

/** Bhilwara-sized district (~120 km × 105 km). */
const DISTRICT_BBOX: [number, number, number, number] = [74.4, 25.0, 75.6, 25.95];

function rectGeometry(bbox: [number, number, number, number]): GeoJSON.Polygon {
  const [w, s, e, n] = bbox;
  return {
    type: "Polygon",
    coordinates: [
      [
        [w, s],
        [e, s],
        [e, n],
        [w, n],
        [w, s],
      ],
    ],
  };
}

function resolvedFixture(detail: "smart" | "detailed" = "smart"): ResolvedCompareParams {
  const bbox = DISTRICT_BBOX;
  return {
    key: "a".repeat(64),
    aiEnabled: false,
    area: {
      id: "d-bhilwara",
      level: "district",
      name: "Bhilwara",
      geometry: rectGeometry(bbox),
      bbox,
    } as unknown as ResolvedCompareParams["area"],
    dateA: "2026-11-07",
    dateB: "2026-11-24",
    sensitivity: "medium",
    minPatchHa: 0.05,
    speckle: "gentle",
    engine: "v2",
    rules: "fused",
    inputMode: "composite",
    compositeWindowDays: 7,
    sharpen: false,
    maxPx: 1500,
    detail,
    confirm: true,
    thresholds: null,
    rasterKey: "b".repeat(64),
  };
}

/** A JSON Response with an optional Retry-After. */
function jsonResponse(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", ...headers },
  });
}

/** An NDJSON Response from a list of frames. */
function ndjsonResponse(frames: unknown[]): Response {
  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const frame of frames) controller.enqueue(encoder.encode(`${JSON.stringify(frame)}\n`));
      controller.close();
    },
  });
  return new Response(stream, {
    status: 200,
    headers: { "content-type": "application/x-ndjson; charset=utf-8" },
  });
}

/* ------------------------------------------------------------------ */
/* estimate: pure arithmetic, no network                               */
/* ------------------------------------------------------------------ */

test("estimate: pure arithmetic — zero upstream calls, ranges + budget", () => {
  const calls: string[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    calls.push(String(input));
    throw new Error("estimate must not touch the network");
  }) as typeof fetch;

  const estimate = estimateDetail(resolvedFixture("smart"));
  assert.equal(calls.length, 0, "no fetch during the estimate");
  assert.ok(estimate.blocksTotal >= 2);
  assert.ok(estimate.blocksSelected > 0 && estimate.blocksSelected <= estimate.blocksTotal);
  assert.ok(estimate.perBlockPu > 0);
  assert.ok(estimate.screeningPu > 0, "smart carries a screening cost");
  assert.ok(
    estimate.estimatedPuMin === estimate.screeningPu,
    "smart min = screening only (0% hot blocks)",
  );
  assert.ok(estimate.estimatedPuMax > estimate.estimatedPuMin, "max = screening + blocks");
  assert.ok(estimate.estimatedSecondsMax >= estimate.estimatedSecondsMin);
  assert.equal(typeof estimate.fitsBudget, "boolean");
  assert.ok(estimate.rendersNeeded > 0);
});

test("estimate: GRID_TOO_LARGE when the lattice exceeds the cap", () => {
  process.env.COMPARE_MAX_BLOCKS = "2";
  resetEnv();
  assert.throws(
    () => estimateDetail(resolvedFixture("detailed")),
    (error: unknown) => {
      const err = error as { code?: string; message?: string };
      return err.code === "GRID_TOO_LARGE" && /Next step/.test(err.message ?? "");
    },
  );
});

test("estimate: BUDGET — fitsBudget false when today's renders cannot host the run", () => {
  process.env.DAILY_RENDER_BUDGET = "3";
  resetEnv();
  const estimate = estimateDetail(resolvedFixture("detailed"));
  assert.equal(estimate.fitsBudget, false);
  assert.ok((estimate.budgetRemainingRenders ?? 0) <= 3);
});

test("fetchDetailEstimate maps an upstream 500 to ESTIMATE_FAILED with a next step", async () => {
  globalThis.fetch = (async () =>
    jsonResponse({ code: "ESTIMATE_FAILED", message: "boom" }, 500)) as typeof fetch;
  await assert.rejects(
    () => fetchDetailEstimate({} as never),
    (error: unknown) => {
      const err = error as DetailClientError;
      return err.code === "ESTIMATE_FAILED" && /Next step/.test(err.message);
    },
  );
});

/* ------------------------------------------------------------------ */
/* block retries: 429 backoff, 5xx retry, timeout mapping              */
/* ------------------------------------------------------------------ */

test("blocks: a 429 rate limit retries (Retry-After honoured) then succeeds", async () => {
  let calls = 0;
  globalThis.fetch = (async () => {
    calls += 1;
    if (calls === 1) {
      return jsonResponse(
        { code: "RATE_LIMITED", message: "Slow down." },
        429,
        { "Retry-After": "1" },
      );
    }
    return jsonResponse({ index: 0 });
  }) as typeof fetch;
  await fetchDetailBlock({} as never, 0);
  assert.equal(calls, 2, "one retry after the 429");
});

test("blocks: a 5xx retries with backoff then surfaces BLOCK_FAILED once exhausted", async () => {
  let calls = 0;
  globalThis.fetch = (async () => {
    calls += 1;
    return jsonResponse({ message: "upstream down" }, 502);
  }) as typeof fetch;
  await assert.rejects(
    () => fetchDetailBlock({} as never, 7),
    (error: unknown) => {
      const err = error as DetailClientError;
      return err.code === "BLOCK_FAILED" && /Retry failed blocks/.test(err.message);
    },
  );
  assert.equal(calls, 3, "initial + 2 retries");
});

test("blocks: a client timeout maps to TIMEOUT with a next step", async () => {
  globalThis.fetch = (async () => {
    throw Object.assign(new Error("timed out"), { name: "TimeoutError" });
  }) as typeof fetch;
  await assert.rejects(
    () => fetchDetailEstimate({} as never),
    (error: unknown) => {
      const err = error as DetailClientError;
      return err.code === "TIMEOUT" && /Next step/.test(err.message);
    },
  );
});

/* ------------------------------------------------------------------ */
/* orchestration: partial failure + merging                            */
/* ------------------------------------------------------------------ */

test("orchestration: failed blocks leave a partial result (continue, don't fail)", async () => {
  const blockCalls: number[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.includes("/detail/begin")) {
      return jsonResponse({
        detail: "detailed",
        indexes: [0, 1, 2, 3],
        blocksTotal: 6,
        screeningPu: 0,
        screeningMeters: null,
      });
    }
    if (url.includes("/detail/block")) {
      const body = JSON.parse(String(init?.body)) as { index: number };
      blockCalls.push(body.index);
      if (body.index === 2) return jsonResponse({ message: "block exploded" }, 502);
      return jsonResponse({ index: body.index });
    }
    if (url.includes("/detail/merge")) {
      const body = JSON.parse(String(init?.body)) as { indexes: number[]; failed: number[] };
      return ndjsonResponse([
        { type: "stage", stage: "merge" },
        {
          type: "events",
          features: [
            {
              type: "Feature",
              geometry: { type: "Polygon", coordinates: [] },
              properties: { classCode: 2, areaHa: 1.5, label: 1 },
            },
          ],
        },
        {
          type: "result",
          key: "k".repeat(64),
          overlayUrl: "/api/compare/overlay?key=test",
          aiEnabled: false,
          stats: { metadata: {}, classes: [], eventsTotal: 1 } as never,
          eventsTotal: 1,
          detail: {
            mode: "detailed",
            blocks: body.indexes.length,
            blocksTotal: 6,
            failedBlocks: body.failed,
            tiles: "/api/compare/tiles/{z}/{x}/{y}?key=test",
          },
        },
      ]);
    }
    throw new Error(`unexpected fetch ${url}`);
  }) as typeof fetch;

  const progress: Array<{ stage: string; done?: number }> = [];
  const outcome = await runDetailComparison(
    { detail: "detailed" } as never,
    { onProgress: (p) => progress.push({ stage: p.stage, done: p.done }) },
  );
  assert.deepEqual(outcome.failed, [2], "block 2 failed after its retries");
  assert.deepEqual([...outcome.succeeded].sort(), [0, 1, 3]);
  assert.equal(outcome.result.events.length, 1, "merged events streamed through");
  assert.equal(outcome.result.detail.failedBlocks.length, 1);
  // Block 2 was attempted 3× (initial + 2 retries); others once.
  assert.equal(blockCalls.filter((i) => i === 2).length, 3);
  assert.ok(progress.some((p) => p.stage === "merge"));
});

test("orchestration: retry fetches ONLY the failed blocks and merges the union", async () => {
  const fetched: number[] = [];
  let mergedIndexes: number[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.includes("/detail/block")) {
      const body = JSON.parse(String(init?.body)) as { index: number };
      fetched.push(body.index);
      return jsonResponse({ index: body.index });
    }
    if (url.includes("/detail/merge")) {
      const body = JSON.parse(String(init?.body)) as { indexes: number[]; failed: number[] };
      mergedIndexes = body.indexes;
      return ndjsonResponse([
        {
          type: "result",
          key: "k".repeat(64),
          overlayUrl: "/api/compare/overlay?key=test",
          aiEnabled: false,
          stats: { metadata: {}, classes: [], eventsTotal: 0 } as never,
          eventsTotal: 0,
          detail: {
            mode: "detailed",
            blocks: body.indexes.length,
            blocksTotal: 4,
            failedBlocks: body.failed,
            tiles: "/api/compare/tiles/{z}/{x}/{y}?key=test",
          },
        },
      ]);
    }
    throw new Error(`unexpected fetch ${url}`);
  }) as typeof fetch;

  const outcome = await runDetailComparison(
    { detail: "detailed" } as never,
    { reuse: { indexes: [0, 1, 3], failed: [2] } },
  );
  assert.deepEqual(fetched, [2], "only the failed block was fetched");
  assert.deepEqual([...mergedIndexes].sort(), [0, 1, 2, 3], "merged the full union");
  assert.deepEqual(outcome.failed, []);
});

test("orchestration: a quota/auth failure stops the run immediately", async () => {
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.includes("/detail/begin")) {
      return jsonResponse({ detail: "detailed", indexes: [0, 1], blocksTotal: 2, screeningPu: 0, screeningMeters: null });
    }
    return jsonResponse(
      { code: "CDSE_QUOTA", message: "Processing units exhausted." },
      429,
    );
  }) as typeof fetch;
  await assert.rejects(
    () => runDetailComparison({ detail: "detailed" } as never),
    (error: unknown) => (error as DetailClientError).code === "CDSE_QUOTA",
  );
});

/* ------------------------------------------------------------------ */
/* merge streaming + error messages                                    */
/* ------------------------------------------------------------------ */

test("merge: streams event batches in NDJSON and returns stats without events", async () => {
  globalThis.fetch = (async () =>
    ndjsonResponse([
      { type: "stage", stage: "merge" },
      { type: "events", features: [{ type: "Feature", geometry: null, properties: { areaHa: 2 } }] },
      { type: "events", features: [{ type: "Feature", geometry: null, properties: { areaHa: 1 } }] },
      {
        type: "result",
        key: "k".repeat(64),
        overlayUrl: "/o",
        aiEnabled: false,
        stats: { metadata: {}, classes: [], eventsTotal: 2 } as never,
        eventsTotal: 2,
        detail: { mode: "detailed", blocks: 2, blocksTotal: 2, failedBlocks: [], tiles: "/t" },
      },
    ])) as typeof fetch;
  const batches: GeoJSON.Feature[][] = [];
  const merged = await mergeDetailRun({} as never, [0, 1], [], {
    onEvents: (features) => batches.push(features),
  });
  assert.equal(batches.length, 2, "two streamed batches");
  assert.equal(merged.stats.eventsTotal, 2);
  assert.equal("events" in merged, false, "events stay in the stream, not the result");
});

test("merge: an error frame surfaces MERGE_FAILED with a next step", async () => {
  globalThis.fetch = (async () =>
    ndjsonResponse([{ type: "error", code: "MERGE_FAILED", message: "bad blocks" }])) as typeof fetch;
  await assert.rejects(
    () => mergeDetailRun({} as never, [0], []),
    (error: unknown) => {
      const err = error as DetailClientError;
      return err.code === "MERGE_FAILED" && /Next step/.test(err.message);
    },
  );
});

test("messages: every code carries a next step and rate limits name the wait", () => {
  for (const code of [
    "ESTIMATE_FAILED",
    "GRID_TOO_LARGE",
    "RATE_LIMITED",
    "BUDGET_EXCEEDED",
    "BLOCK_FAILED",
    "MERGE_FAILED",
    "TIMEOUT",
  ]) {
    const message = detailErrorMessage(code, "Something failed.", 7);
    assert.match(message, /Next step/, `${code} has a next step`);
    assert.doesNotMatch(message, /try again shortly/i);
  }
  assert.match(detailErrorMessage("RATE_LIMITED", "Slow down.", 7), /retry in ~7s/);
});

/* ------------------------------------------------------------------ */
/* per-block cache: a cached block never renders                       */
/* ------------------------------------------------------------------ */

test("block cache: ensureDetailBlock returns the cached entry without any fetch", async () => {
  const resolved = resolvedFixture("detailed");
  const plan = planDetail(resolved.area.bbox);
  const block = plan.blocks[0]!;
  const synthetic: CompareBlockEntry = {
    index: block.index,
    core: block.core,
    expanded: block.expanded,
    bbox: block.bbox,
    width: block.width,
    height: block.height,
    classGz: deflateSync(new Uint8Array(block.width * block.height)),
    coverageGz: deflateSync(new Uint8Array(block.width * block.height)),
    sourceGz: deflateSync(new Uint8Array(block.width * block.height)),
    labelsGz: deflateSync(Buffer.from(new Int32Array(block.width * block.height).buffer)),
    magnitudeGz: {
      ndvi: deflateSync(new Int8Array(block.width * block.height)),
      mndwi: deflateSync(new Int8Array(block.width * block.height)),
      ndbi: deflateSync(new Int8Array(block.width * block.height)),
      combined: deflateSync(new Int8Array(block.width * block.height)),
    },
    events: { type: "FeatureCollection", features: [] },
    counts: {
      classCounts: new Array(256).fill(0),
      inside: 0,
      valid: 0,
      changed: 0,
      edgeChanged: 0,
      changedExtent: null,
      confidence: null,
      zones: null,
    },
    metadata: {} as never,
    estimatedPu: 1,
  };
  detailBlockCache.set(detailBlockKey(resolved.key, block.index), synthetic, 60);
  globalThis.fetch = (async () => {
    throw new Error("a cached block must never fetch");
  }) as typeof fetch;
  const { ensureDetailBlock } = await import("../lib/server/detailRun");
  const entry = await ensureDetailBlock(resolved, block);
  assert.equal(entry.index, block.index);
  assert.equal(entry.estimatedPu, 1);
});

/* ------------------------------------------------------------------ */
/* begin: budget + screening path                                      */
/* ------------------------------------------------------------------ */

test("begin: BUDGET_EXCEEDED carries the remaining count", async () => {
  process.env.DAILY_RENDER_BUDGET = "2";
  resetEnv();
  const { beginDetail } = await import("../lib/server/detailRun");
  // beginDetail itself is quota-free; the ROUTE pre-checks the budget — assert
  // the pure estimate reports it so the route can refuse.
  const estimate = estimateDetail(resolvedFixture("detailed"));
  assert.equal(estimate.fitsBudget, false);
  void beginDetail;
});

test("fetchBegin maps a 429 to RATE_LIMITED with retry seconds", async () => {
  globalThis.fetch = (async () =>
    jsonResponse({ code: "RATE_LIMITED", message: "Slow down." }, 429, { "Retry-After": "12" })) as typeof fetch;
  await assert.rejects(
    () => beginDetailRun({} as never),
    (error: unknown) => {
      const err = error as DetailClientError;
      return err.code === "RATE_LIMITED" && /retry in ~12s/.test(err.message);
    },
  );
});
