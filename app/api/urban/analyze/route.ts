import { NextResponse } from "next/server";
import { z } from "zod";
import { fromArrayBuffer } from "geotiff";
import * as turf from "@turf/turf";
import { readJsonBody, errorResponse } from "@/lib/server/api";
import { isMonitorError, requireMonitor } from "@/lib/monitor/api";
import { buildProcessRequest, fetchAnalysisRaster } from "@/lib/analysis/fetch";
import { urbanEvalscript } from "@/lib/analysis/urban/evalscript";
import { runUrbanEngine, type UrbanBands } from "@/lib/analysis/urban/engine";
import { makeAnalysisGrid, nativeLongSidePx } from "@/lib/analysis/grid";
import { PROCESS_MAX_OUTPUT_PX } from "@/lib/cdse/geometry";
import { detectRoadCandidates } from "@/lib/analysis/roads";
import { classifyRoadContext, fetchOsmContext } from "@/lib/analysis/osmRoads";
import { defaultWorldCoverDeps, fetchWorldCoverPrior, WC } from "@/lib/analysis/prior";
import { writeAreaEvents } from "@/lib/monitor/eventsBatch";
import type { CandidatePatch } from "@/lib/monitor/engine";
import { estimateAnalysisPu } from "@/lib/analysis/pu";

export const runtime = "nodejs";
export const maxDuration = 300;
export const dynamic = "force-dynamic";

const schema = z.object({
  areaId: z.string().uuid(),
  dateA: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  dateB: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  rule: z.string().optional(),
  preset: z.enum(["conservative", "balanced", "sensitive"]).default("balanced"),
});

async function readUrbanRaster(buffer: Buffer, width: number, height: number, sharpen: boolean) {
  const tiff = await fromArrayBuffer(buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength) as ArrayBuffer);
  const image = await tiff.getImage();
  const raw = (await image.readRasters({ interleave: true })) as ArrayLike<number>;
  const bands = image.getSamplesPerPixel();
  const n = width * height;
  const band = (index: number) => Float32Array.from({ length: n }, (_, i) => Number(raw[i * bands + index] ?? 0) / 10000);
  const scl = Uint8Array.from({ length: n }, (_, i) => Math.round(Number(raw[i * bands + (sharpen ? 6 : 5)] ?? 0)));
  const valid = Uint8Array.from({ length: n }, (_, i) => (Number(raw[i * bands + (sharpen ? 7 : 6)] ?? 0) > 0 ? 1 : 0));
  return {
    a: {
      b02: band(0), b03: band(1), b04: band(2), b08: band(3), b11: band(4),
      ...(sharpen ? { b12: band(5) } : {}),
    } as UrbanBands,
    scl,
    valid,
  };
}

export async function POST(request: Request): Promise<Response> {
  const access = await requireMonitor(request, "monitor.view", { mutating: true, rateKind: "compare" });
  if (isMonitorError(access)) return access;
  try {
    const input = await readJsonBody(request, (raw) => schema.parse(raw));
    const area = await access.store.getArea(input.areaId);
    if (!area) return NextResponse.json({ code: "AREA_NOT_FOUND", message: "Watch area not found." }, { status: 404 });
    let dateA = input.dateA;
    let dateB = input.dateB;
    let rule = input.rule ?? null;
    if (!dateA || !dateB) {
      const dateResponse = await fetch(new URL("/api/urban/dates", request.url), {
        method: "POST",
        headers: { "Content-Type": "application/json", cookie: request.headers.get("cookie") ?? "" },
        body: JSON.stringify({ areaId: input.areaId }),
      });
      const dates = (await dateResponse.json().catch(() => null)) as { dateA?: string; dateB?: string; rule?: string; message?: string } | null;
      if (!dateResponse.ok || !dates?.dateA || !dates.dateB) {
        return NextResponse.json({ code: "NO_CLEAR_IMAGE", message: dates?.message ?? "No clear image in the last 60 days." }, { status: 422 });
      }
      dateA = dates.dateA;
      dateB = dates.dateB;
      rule = dates.rule ?? null;
    }
    const bbox = [Number(area.min_lng), Number(area.min_lat), Number(area.max_lng), Number(area.max_lat)] as [number, number, number, number];
    const longSide = Math.max(1, Math.min(PROCESS_MAX_OUTPUT_PX, Math.round(nativeLongSidePx(bbox))));
    const aspect = (bbox[2] - bbox[0]) / Math.max(1e-9, bbox[3] - bbox[1]);
    const width = Math.max(1, Math.round(aspect >= 1 ? longSide : longSide * aspect));
    const height = Math.max(1, Math.round(aspect >= 1 ? longSide / aspect : longSide));
    const grid = makeAnalysisGrid(bbox, width, height);
    const maxArea = access.env.URBAN_MAX_AREA_KM2 ?? 300;
    const sideKm = Math.max(
      (grid.bbox[2] - grid.bbox[0]) * 111.32 * Math.cos((((grid.bbox[1] + grid.bbox[3]) / 2) * Math.PI) / 180),
      (grid.bbox[3] - grid.bbox[1]) * 110.57,
    );
    if ((area.area_km2 ?? 0) > maxArea || sideKm > 25) {
      return NextResponse.json({ code: "AREA_TOO_LARGE", message: `Urban analysis works on areas up to ${maxArea} km2 with bbox sides up to 25 km.` }, { status: 400 });
    }
    const sharpen = access.env.SHARPEN_SWIR;
    const inputBands = sharpen ? 8 : 7;
    const puEstimate = estimateAnalysisPu({ width, height, inputBands, float: false, samples: 1 });
    const leased = await access.store.acquireLease(area.id, new Date());
    if (!leased) return NextResponse.json({ code: "ALREADY_RUNNING", message: "This area is already being analysed." }, { status: 409 });
    const run = await access.store.createRun(area.id, "manual", "fetch");
    try {
      const evalscript = urbanEvalscript(sharpen);
      const data = [{ type: "sentinel-2-l2a", dataFilter: { timeRange: { from: `${dateA}T00:00:00Z`, to: `${dateA}T23:59:59Z` }, maxCloudCoverage: 100, mosaickingOrder: "simple" } }];
      await access.store.updateRun(run.id, { stage: "fetch-before" });
      const [bufA, bufB] = await Promise.all([
        fetchAnalysisRaster({ geometry: area.geometry as never, size: { width, height }, body: buildProcessRequest({ geometry: area.geometry as never, evalscript, size: { width, height }, data }) }),
        fetchAnalysisRaster({ geometry: area.geometry as never, size: { width, height }, body: buildProcessRequest({
          geometry: area.geometry as never,
          evalscript,
          size: { width, height },
          data: [{ type: "sentinel-2-l2a", dataFilter: { timeRange: { from: `${dateB}T00:00:00Z`, to: `${dateB}T23:59:59Z` }, maxCloudCoverage: 100, mosaickingOrder: "simple" } }],
        }) }),
      ]);
      await access.store.updateRun(run.id, { stage: "analyse", date_a: dateA, date_b: dateB });
      const [a, b] = await Promise.all([readUrbanRaster(bufA, width, height, sharpen), readUrbanRaster(bufB, width, height, sharpen)]);
      const prior = access.env.WORLDCOVER_ENABLED
        ? await fetchWorldCoverPrior({ bbox, width, height, pxLon: grid.pxLon, pxLat: grid.pxLat }, await defaultWorldCoverDeps())
        : null;
      const built = prior ? Uint8Array.from(prior.cls, (v) => (v === WC.builtup ? 1 : 0)) : null;
      const crop = prior ? Uint8Array.from(prior.cls, (v) => (v === WC.cropland ? 1 : 0)) : null;
      const result = runUrbanEngine({ a: a.a, b: b.a, sclA: a.scl, sclB: b.scl, width, height, preset: input.preset, worldCoverBuilt: built, worldCoverCrop: crop });
      if (result.validPct < 70) {
        await access.store.updateRun(run.id, { status: "skipped", stage: "valid", date_a: dateA, date_b: dateB, error: `Valid data ${result.validPct.toFixed(0)}% is below 70%.`, finished_at: new Date().toISOString() });
        return NextResponse.json({ code: "LOW_VALID_DATA", message: `Valid data ${result.validPct.toFixed(0)}% is below 70%. Choose clearer dates.`, validPct: result.validPct }, { status: 422 });
      }
      await access.store.updateRun(run.id, { stage: "roads" });
      const changeMask = result.mask;
      const deltaBright = new Float32Array(width * height);
      const deltaBsi = new Float32Array(width * height);
      const roads = detectRoadCandidates({ width, height, changeMask, deltaBrightness: deltaBright, deltaBsi: deltaBsi, pixelSizeM: grid.metersPerPixel, bbox });
      const context = await fetchOsmContext([bbox[0] - 0.002, bbox[1] - 0.002, bbox[2] + 0.002, bbox[3] + 0.002]);
      const roadCandidates = roads
        .map((road) => ({ road, ctx: classifyRoadContext(road.centerline, context) }))
        .filter((entry) => entry.ctx.context !== "canal_rail");
      const candidates: CandidatePatch[] = [];
      for (const patch of result.patches) {
        const xs = patch.pixels.map((i) => i % width), ys = patch.pixels.map((i) => Math.floor(i / width));
        const west = grid.bbox[0] + (Math.min(...xs) / width) * (grid.bbox[2] - grid.bbox[0]);
        const east = grid.bbox[0] + ((Math.max(...xs) + 1) / width) * (grid.bbox[2] - grid.bbox[0]);
        const north = grid.bbox[3] - (Math.min(...ys) / height) * (grid.bbox[3] - grid.bbox[1]);
        const south = grid.bbox[3] - ((Math.max(...ys) + 1) / height) * (grid.bbox[3] - grid.bbox[1]);
        const areaHa = patch.pixels.length * grid.metersX * grid.metersY / 10_000;
        const confidence = Math.round(Math.max(0, Math.min(100, 45 + patch.meanDelta * 300 + patch.compact * 25)));
        candidates.push({ classKey: "builtup_increase", confidence, tier: confidence >= 75 ? "high" : confidence >= 55 ? "medium" : "low", geometry: turf.bboxPolygon([west, south, east, north]).geometry, centroid: [(west + east) / 2, (south + north) / 2], bbox: [west, south, east, north], areaHa, signature: { engine: "urban-v1", date_a: dateA, date_b: dateB, subLabel: patch.subLabel, validPct: result.validPct, excluded: result.excluded, thresholds: result.thresholds } });
      }
      for (const { road, ctx } of roadCandidates) {
        const coords = road.polygon.coordinates.flat(2) as unknown as [number, number][];
        const xs = coords.map((p) => p[0]), ys = coords.map((p) => p[1]);
        const confidence = Math.round(Math.max(0, Math.min(100, road.confidence + (ctx.context === "new" ? 5 : 0))));
        candidates.push({ classKey: "road_candidate", confidence, tier: confidence >= 75 ? "high" : confidence >= 55 ? "medium" : "low", geometry: road.polygon, centroid: road.center, bbox: [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)], areaHa: road.areaHa, signature: { engine: "urban-v1", date_a: dateA, date_b: dateB, road: { length_m: road.lengthM, mean_width_m: road.meanWidthM, elongation: road.elongation, straightness: road.straightness, junctions_per_500m: road.junctionsPer500m, context: ctx.context, centerline: road.centerline }, subLabel: ctx.label } });
      }
      await access.store.updateRun(run.id, { stage: "saving" });
      const batch = await writeAreaEvents({ store: access.store, run, areaId: area.id, dateA: dateA, dateB: dateB, candidates, maxEvents: 500, deadlineAt: Date.now() + 240_000, clock: () => Date.now(), baseStats: { renders_used: 2 } });
      await access.store.updateRun(run.id, { status: "succeeded", stage: "done", date_a: dateA, date_b: dateB, analysed_pct: result.validPct, events_new: batch.newCount, events_seen: batch.seenCount, stats: { renders_used: 2, pu: puEstimate, urban: true, excluded: result.excluded, source: "cdse" }, finished_at: new Date().toISOString() });
      await access.store.updateArea(area.id, { last_run_at: new Date().toISOString(), running_since: null });
      await access.store.releaseArea(area.id).catch(() => undefined);
      const roadsKm = roadCandidates.reduce((sum, entry) => sum + entry.road.lengthM, 0) / 1000;
      const construction = candidates.filter((candidate) => candidate.classKey === "builtup_increase");
      return NextResponse.json({
        runId: run.id,
        dates: { dateA, dateB }, rule,
        puEstimate,
        puPerRequest: puEstimate / 2,
        validPct: result.validPct,
        construction: { count: construction.length, ha: construction.reduce((sum, candidate) => sum + candidate.areaHa, 0) },
        roads: { count: roadCandidates.length, km: roadsKm },
        excluded: result.excluded,
        newEvents: batch.newCount,
      });
    } catch (error) {
      await access.store.updateRun(run.id, { status: "failed", stage: "failed", error: error instanceof Error ? error.message.slice(0, 900) : "Urban analysis failed.", finished_at: new Date().toISOString() }).catch(() => undefined);
      await access.store.releaseArea(area.id).catch(() => undefined);
      throw error;
    }
  } catch (error) {
    return errorResponse(error);
  }
}
