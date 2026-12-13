import { NextResponse } from "next/server";
import { z } from "zod";
import { readJsonBody, errorResponse } from "@/lib/server/api";
import { isMonitorError, requireMonitor } from "@/lib/monitor/api";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const schema = z.object({
  sourceLabel: z.string().trim().min(1).max(120),
  groupId: z.string().uuid().optional(),
  zones: z
    .array(
      z.object({
        name: z.string().trim().min(1).max(120),
        geometry: z.object({ type: z.literal("Polygon"), coordinates: z.array(z.unknown()) }),
        areaKm2: z.number().min(0).max(100),
      }),
    )
    .min(1)
    .max(40),
});

export async function POST(request: Request): Promise<Response> {
  const access = await requireMonitor(request, "monitor.manage", { mutating: true });
  if (isMonitorError(access)) return access;
  try {
    const input = await readJsonBody(request, (raw) => schema.parse(raw));
    const groupId = input.groupId ?? crypto.randomUUID();
    const created = [];
    for (const zone of input.zones) {
      const area = await access.store.createArea({
        name: zone.name,
        description: `Urban analysis zone from ${input.sourceLabel}`,
        geometry: zone.geometry as unknown as GeoJSON.Polygon,
        area_km2: zone.areaKm2,
        min_lng: Math.min(...(zone.geometry.coordinates as unknown as number[][][]).flat().map((p) => p[0]!)),
        min_lat: Math.min(...(zone.geometry.coordinates as unknown as number[][][]).flat().map((p) => p[1]!)),
        max_lng: Math.max(...(zone.geometry.coordinates as unknown as number[][][]).flat().map((p) => p[0]!)),
        max_lat: Math.max(...(zone.geometry.coordinates as unknown as number[][][]).flat().map((p) => p[1]!)),
        classes: ["builtup_increase", "veg_loss", "road_candidate"],
        enabled: false,
        cadence_days: 14,
        baseline_days: 45,
        preset: "medium",
        min_patch_ha: 0.05,
        next_run_at: new Date().toISOString(),
        detection_settings: { roadPreset: "balanced" },
        kind: "analysis",
        analysis_group: groupId,
        source_label: input.sourceLabel,
        created_by: access.auth.sub,
      });
      created.push(area);
    }
    return NextResponse.json({ groupId, areas: created }, { status: 201 });
  } catch (error) {
    return errorResponse(error);
  }
}
