import { NextResponse } from "next/server";
import { apiError, errorResponse, readJsonBody } from "@/lib/server/api";
import { isMonitorError, requireMonitor } from "@/lib/monitor/api";
import { areaUpdateSchema, deriveArea } from "@/lib/monitor/validate";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** PATCH /api/monitor/areas/[id] — edit name/cadence/baseline/preset/classes. */
export async function PATCH(
  request: Request,
  { params }: { params: { id: string } },
): Promise<Response> {
  const access = await requireMonitor(request, "monitor.manage", { mutating: true });
  if (isMonitorError(access)) return access;
  try {
    const patch = await readJsonBody(request, (raw) => areaUpdateSchema.parse(raw));
    const current = await access.store.getArea(params.id);
    if (!current) throw apiError(404, "AREA_NOT_FOUND", "Watch area not found.");

    const update: Record<string, unknown> = {};
    if (patch.name !== undefined) update.name = patch.name;
    if (patch.description !== undefined) update.description = patch.description;
    if (patch.district !== undefined) update.district = patch.district;
    if (patch.tehsil !== undefined) update.tehsil = patch.tehsil;
    if (patch.cadenceDays !== undefined) update.cadence_days = patch.cadenceDays;
    if (patch.baselineDays !== undefined) update.baseline_days = patch.baselineDays;
    if (patch.preset !== undefined) update.preset = patch.preset;
    if (patch.minPatchHa !== undefined) update.min_patch_ha = patch.minPatchHa;
    if (patch.classes !== undefined) update.classes = [...new Set(patch.classes)];
    if (patch.detectionSettings !== undefined) {
      update.detection_settings = patch.detectionSettings;
    }
    if (patch.enabled !== undefined) {
      update.enabled = patch.enabled;
      if (patch.enabled) {
        update.consecutive_failures = 0;
        update.next_run_at = new Date().toISOString();
      }
    }
    if (patch.geometry !== undefined) {
      const derived = deriveArea(patch.geometry as GeoJSON.Polygon, {
        maxKm2: access.env.DRAW_MAX_KM2,
        maxSideKm: access.env.DRAW_MAX_BBOX_KM,
      });
      update.geometry = patch.geometry;
      update.area_km2 = derived.areaKm2;
      update.min_lng = derived.bbox[0];
      update.min_lat = derived.bbox[1];
      update.max_lng = derived.bbox[2];
      update.max_lat = derived.bbox[3];
    }
    const updated = await access.store.updateArea(params.id, update);
    if (!updated) throw apiError(404, "AREA_NOT_FOUND", "Watch area not found.");
    return NextResponse.json(updated);
  } catch (error) {
    return errorResponse(error);
  }
}

/** DELETE /api/monitor/areas/[id] — removes the area (events cascade). */
export async function DELETE(
  request: Request,
  { params }: { params: { id: string } },
): Promise<Response> {
  const access = await requireMonitor(request, "monitor.manage", { mutating: true });
  if (isMonitorError(access)) return access;
  try {
    const current = await access.store.getArea(params.id);
    if (!current) throw apiError(404, "AREA_NOT_FOUND", "Watch area not found.");
    await access.store.deleteArea(params.id);
    return NextResponse.json({ ok: true });
  } catch (error) {
    return errorResponse(error);
  }
}
