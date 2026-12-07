import { NextResponse } from "next/server";
import { errorResponse, readJsonBody } from "@/lib/server/api";
import { isMonitorError, requireMonitor } from "@/lib/monitor/api";
import { areaCreateSchema, deriveArea } from "@/lib/monitor/validate";
import { cleanupStaleWork } from "@/lib/monitor/run";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET /api/monitor/areas — watch areas (monitor.view). */
export async function GET(request: Request): Promise<Response> {
  const access = await requireMonitor(request, "monitor.view");
  if (isMonitorError(access)) return access;
  try {
    await cleanupStaleWork(access.store, new Date());
    return NextResponse.json({ items: await access.store.listAreas() });
  } catch (error) {
    return errorResponse(error);
  }
}

/** POST /api/monitor/areas — create a watch area from a drawn polygon. */
export async function POST(request: Request): Promise<Response> {
  const access = await requireMonitor(request, "monitor.manage", { mutating: true });
  if (isMonitorError(access)) return access;
  try {
    const input = await readJsonBody(request, (raw) => areaCreateSchema.parse(raw));
    const derived = deriveArea(input.geometry as GeoJSON.Polygon, {
      maxKm2: access.env.DRAW_MAX_KM2,
      maxSideKm: access.env.DRAW_MAX_BBOX_KM,
    });
    const area = await access.store.createArea({
      name: input.name,
      description: input.description ?? null,
      geometry: input.geometry as GeoJSON.Polygon,
      area_km2: derived.areaKm2,
      min_lng: derived.bbox[0],
      min_lat: derived.bbox[1],
      max_lng: derived.bbox[2],
      max_lat: derived.bbox[3],
      district: input.district ?? null,
      tehsil: input.tehsil ?? null,
      classes: [...new Set(input.classes)],
      enabled: input.enabled,
      cadence_days: input.cadenceDays,
      baseline_days: input.baselineDays,
      preset: input.preset,
      min_patch_ha: input.minPatchHa,
      consecutive_failures: 0,
      last_scene_date: null,
      last_run_at: null,
      next_run_at: new Date().toISOString(),
      running_since: null,
      detection_settings: input.detectionSettings ?? {},
      created_by: access.auth.sub,
    });
    return NextResponse.json(area, { status: 201 });
  } catch (error) {
    return errorResponse(error);
  }
}
