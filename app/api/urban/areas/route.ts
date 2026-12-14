import { NextResponse } from "next/server";
import { z } from "zod";
import * as turf from "@turf/turf";
import { readJsonBody, errorResponse } from "@/lib/server/api";
import { isMonitorError, requireMonitor } from "@/lib/monitor/api";
import { validateDrawGeometry } from "@/lib/draw/geometry";
import { serverRajasthanOutline } from "@/lib/server/rajasthan";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const schema = z.object({
  name: z.string().trim().min(1).max(100),
  geometry: z.object({ type: z.literal("Polygon"), coordinates: z.array(z.array(z.array(z.number()))) }),
  sourceLabel: z.string().trim().max(120).optional(),
});

export async function POST(request: Request): Promise<Response> {
  const access = await requireMonitor(request, "monitor.manage", { mutating: true, rateKind: "compare" });
  if (isMonitorError(access)) return access;
  try {
    const input = await readJsonBody(request, (raw) => schema.parse(raw));
    const rewound = turf.rewind(turf.feature(input.geometry) as GeoJSON.Feature<GeoJSON.Polygon>, { reverse: false }) as GeoJSON.Feature<GeoJSON.Polygon>;
    const geometry = rewound.geometry;
    const validity = validateDrawGeometry(geometry, serverRajasthanOutline(), {
      maxKm2: access.env.URBAN_MAX_AREA_KM2 ?? 300,
      maxBboxKm: 25,
      maxVertices: 500,
    });
    if (!validity.ok) {
      return NextResponse.json({ code: "INVALID_AREA", message: validity.message }, { status: 400 });
    }
    const areaKm2 = turf.area(turf.feature(geometry)) / 1_000_000;
    const bbox = turf.bbox(geometry) as [number, number, number, number];
    const existing = await access.store.listAreas();
    let name = input.name;
    let suffix = 2;
    while (existing.some((area) => area.name === name)) {
      name = `${input.name} ${suffix}`;
      suffix++;
    }
    const area = await access.store.createArea({
      name,
      description: `Urban analysis area${input.sourceLabel ? ` in ${input.sourceLabel}` : ""}`,
      geometry,
      area_km2: Math.round(areaKm2 * 100) / 100,
      min_lng: bbox[0], min_lat: bbox[1], max_lng: bbox[2], max_lat: bbox[3],
      district: input.sourceLabel ?? null,
      tehsil: null,
      classes: ["builtup_increase", "road_candidate"],
      enabled: true,
      cadence_days: 14,
      baseline_days: 365,
      preset: "medium",
      min_patch_ha: 0.05,
      consecutive_failures: 0,
      last_scene_date: null,
      last_run_at: null,
      next_run_at: new Date().toISOString(),
      running_since: null,
      detection_settings: { roadPreset: "balanced" },
      kind: "watch",
      analysis_group: null,
      source_label: input.sourceLabel ?? null,
      created_by: access.auth.sub,
    });
    return NextResponse.json({ area }, { status: 201 });
  } catch (error) {
    return errorResponse(error);
  }
}
