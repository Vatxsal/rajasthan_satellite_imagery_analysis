import { NextResponse } from "next/server";
import { z } from "zod";
import { apiError, errorResponse, rateLimitGuard } from "@/lib/server/api";
import { isVhrError, requireVhr } from "@/lib/vhr/api";
import {
  DEFAULT_VHR_SETTINGS,
  VHR_COMPARISONS_PER_DAY,
  VHR_DEADLINE_MS,
  VhrSettings,
} from "@/lib/vhr/constants";
import { buildWorkingGrid, readGrid } from "@/lib/vhr/read";
import { crossCheckSentinel, detectChanges, linkSeries } from "@/lib/vhr/changeDetection";
import * as turf from "@turf/turf";

export const runtime = "nodejs";
export const maxDuration = 300;
export const dynamic = "force-dynamic";

const settingsSchema = z.object({
  sensitivity: z.enum(["low", "medium", "high"]).default("medium"),
  minPatchPixels: z.coerce.number().int().min(4).max(10000).default(16),
  classes: z.array(z.enum(["builtup_increase", "veg_loss", "veg_gain"])).min(1).default(["builtup_increase", "veg_loss", "veg_gain"]),
  maxShiftPixels: z.coerce.number().int().min(0).max(3).default(3),
  overrides: z
    .object({
      exg: z.coerce.number().min(0).optional(),
      brightness: z.coerce.number().min(0).optional(),
      greyness: z.coerce.number().min(0).optional(),
      texture: z.coerce.number().min(0).optional(),
      edge: z.coerce.number().min(0).optional(),
    })
    .optional(),
});

const bodySchema = z.object({
  areaId: z.string().uuid(),
  imageA: z.string().uuid(),
  imageB: z.string().uuid(),
  settings: settingsSchema.default({}),
});

function dayStartIso(): string {
  const now = new Date();
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate())).toISOString();
}

export async function POST(request: Request): Promise<Response> {
  const guard = rateLimitGuard(request, "compare");
  if (guard) return guard;
  const access = await requireVhr(request, "vhr.compare", { mutating: true });
  if (isVhrError(access)) return access;
  const started = Date.now();
  let comparisonId: string | null = null;
  try {
    const body = bodySchema.parse(await request.json());
    if (body.imageA === body.imageB) throw apiError(400, "SAME_IMAGE", "Pick two different images.");
    const area = await access.store.getArea(body.areaId);
    if (!area) throw apiError(404, "AREA_NOT_FOUND", "Watch area not found.");
    const [a, b] = await Promise.all([
      access.store.getImage(body.imageA),
      access.store.getImage(body.imageB),
    ]);
    if (!a || !b) throw apiError(404, "IMAGE_NOT_FOUND", "One of the images was not found.");
    if (a.area_id !== body.areaId || b.area_id !== body.areaId) {
      throw apiError(400, "AREA_MISMATCH", "Both images must belong to the selected watch area.");
    }
    if (a.status !== "validated" || b.status !== "validated") {
      throw apiError(409, "IMAGE_NOT_VALIDATED", "Validate both images before comparing.");
    }
    const today = await access.store.comparisonsToday(dayStartIso());
    if (today >= VHR_COMPARISONS_PER_DAY) {
      throw apiError(429, "COMPARE_LIMIT", `Daily comparison limit reached (${VHR_COMPARISONS_PER_DAY}/day).`);
    }
    const running = await access.store.runningComparison(
      body.areaId,
      new Date(Date.now() - 15 * 60_000).toISOString(),
    );
    if (running) throw apiError(409, "COMPARE_RUNNING", "A comparison is already running for this area.");
    const settings: VhrSettings = { ...DEFAULT_VHR_SETTINGS, ...(body.settings as Partial<VhrSettings>) };
    const comparison = await access.store.insertComparison({
      area_id: body.areaId,
      image_a: a.id,
      image_b: b.id,
      status: "running",
      stage: "Reading images",
      settings: body.settings,
      stats: null,
      events_found: 0,
      error: null,
      created_by: access.sub,
      finished_at: null,
    });
    comparisonId = comparison.id;
    if (Date.now() - started > VHR_DEADLINE_MS) throw new Error("Comparison deadline reached.");

    await access.store.updateComparison(comparison.id, { stage: "Reading images" });
    const [bufferA, bufferB] = await Promise.all([
      access.store.downloadObject(a.storage_path),
      access.store.downloadObject(b.storage_path),
    ]);
    if (Date.now() - started > VHR_DEADLINE_MS) throw new Error("Comparison deadline reached.");
    await access.store.updateComparison(comparison.id, { stage: "Aligning images" });
    const grid = buildWorkingGrid(area.geometry as GeoJSON.Geometry, [a, b]);
    const [gridA, gridB] = await Promise.all([
      readGrid(bufferA, a, grid),
      readGrid(bufferB, b, grid),
    ]);
    if (Date.now() - started > VHR_DEADLINE_MS) throw new Error("Comparison deadline reached.");
    await access.store.updateComparison(comparison.id, { stage: "Measuring change" });
    const detected = detectChanges(gridA, gridB, {
      settings,
      overrides: body.settings.overrides,
    });
    linkSeries([
      {
        pairIndex: 0,
        beforeDate: a.acquired_at.slice(0, 10),
        afterDate: b.acquired_at.slice(0, 10),
        events: detected.events,
      },
    ]);
    await access.store.updateComparison(comparison.id, { stage: "Saving results" });
    const now = new Date().toISOString();
    const rows = detected.events.map((event) => ({
      area_id: body.areaId,
      class: event.classKey,
      sub_label: String(event.evidence.class_label ?? event.classKey),
      geometry: event.geometry,
      centroid_lng: event.centroid[0],
      centroid_lat: event.centroid[1],
      area_ha: event.areaHa,
      peak_area_ha: event.areaHa,
      confidence: event.confidence,
      tier: event.tier,
      evidence: {
        ...event.evidence,
        image_a_id: a.id,
        image_b_id: b.id,
        date_a: a.acquired_at.slice(0, 10),
        date_b: b.acquired_at.slice(0, 10),
        resolution_a_m: a.resolution_m,
        resolution_b_m: b.resolution_m,
      },
      observations: 0,
      persisted: false,
      status: "new",
      first_date: a.acquired_at.slice(0, 10),
      last_date: b.acquired_at.slice(0, 10),
      first_detected_at: now,
      last_seen_at: now,
      source: "vhr",
      comparison_id: comparison.id,
    }));
    const saved = await access.store.insertEvents(rows);
    const sentinel = await access.store.listSentinelEvents(body.areaId);
    const coverageBox = turf.bboxPolygon(grid.bbox);
    const inCoverage = sentinel.filter((event) => {
      try {
        return Boolean(turf.booleanIntersects(turf.feature(event.geometry), coverageBox));
      } catch {
        return false;
      }
    });
    const checks = crossCheckSentinel(
      detected.events.map((event) => ({ geometry: event.geometry, classKey: event.classKey })),
      inCoverage.map((event) => ({ id: event.id, geometry: event.geometry, area_ha: event.area_ha })),
    );
    for (const check of checks) {
      const event = inCoverage.find((row) => row.id === check.id);
      if (!event) continue;
      await access.store.patchEvent(event.id, {
        evidence: {
          ...(event.evidence ?? {}),
          vhr_cross_check: {
            comparison_id: comparison.id,
            status: check.text,
            confirmed: check.confirmed,
            fraction: Number(check.fraction.toFixed(3)),
            date_a: a.acquired_at.slice(0, 10),
            date_b: b.acquired_at.slice(0, 10),
          },
        },
      });
    }
    const elapsedMs = Date.now() - started;
    const stats = {
      working_resolution_m: grid.resolutionM,
      working_width: grid.width,
      working_height: grid.height,
      working_megapixels: (grid.width * grid.height) / 1_000_000,
      coarsened: grid.coarsened,
      epsg: grid.epsg,
      coverage_bbox: grid.bbox,
      coverage_note: `Area plus ${50} m buffer, clipped to the working grid.`,
      registration: detected.evidence.registration,
      normalisation: detected.evidence.normalisation,
      thresholds: detected.evidence.thresholds,
      counts: {
        builtup_increase: detected.events.filter((event) => event.classKey === "builtup_increase").length,
        veg_loss: detected.events.filter((event) => event.classKey === "veg_loss").length,
        veg_gain: detected.events.filter((event) => event.classKey === "veg_gain").length,
      },
      sentinel_cross_checked: checks.length,
      elapsed_ms: elapsedMs,
      estimated_memory_mb: Number(((grid.width * grid.height * gridA.bands.length * 8) / 1_000_000).toFixed(1)),
      limits:
        "Candidates only. Off-nadir lean, sun angle, season, shadows and paint colour can cause false positives; verify on the ground.",
    };
    const updated = await access.store.updateComparison(comparison.id, {
      status: "succeeded",
      stage: "Done",
      events_found: saved.length,
      stats,
      finished_at: new Date().toISOString(),
      error: null,
    });
    return NextResponse.json({ comparison: updated, events: saved });
  } catch (error) {
    if (comparisonId) {
      await access.store
        .updateComparison(comparisonId, {
          status: "failed",
          stage: "Failed",
          error: error instanceof Error ? error.message : "Comparison failed.",
          finished_at: new Date().toISOString(),
        })
        .catch(() => undefined);
    }
    return errorResponse(error);
  }
}
