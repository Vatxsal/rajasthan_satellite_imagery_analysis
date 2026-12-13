import { NextResponse } from "next/server";
import { z } from "zod";
import { readJsonBody, errorResponse, rateLimitGuard } from "@/lib/server/api";
import { isMonitorError, requireMonitor } from "@/lib/monitor/api";
import { planZones, type PlanningEvent } from "@/lib/monitor/zones";
import { defaultWorldCoverDeps, fetchWorldCoverPrior, WC } from "@/lib/analysis/prior";
import { estimateAnalysisPu, V2_INPUT_BANDS, compositeSamples, estimateRenderPu, S1_INPUT_BANDS } from "@/lib/analysis/pu";
import { COMPOSITE_WINDOW_DAYS_DEFAULT } from "@/lib/analysis/config";
import * as turf from "@turf/turf";

export const runtime = "nodejs";
export const maxDuration = 120;
export const dynamic = "force-dynamic";

const schema = z.object({
  name: z.string().trim().min(1).max(120),
  geometry: z.object({
    type: z.enum(["Polygon", "MultiPolygon"]),
    coordinates: z.array(z.unknown()),
  }),
  dateA: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  dateB: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  events: z
    .array(
      z.object({
        lng: z.number(),
        lat: z.number(),
        class: z.string(),
        areaHa: z.number().min(0),
        confidence: z.number().min(0).max(100),
      }),
    )
    .max(5000)
    .default([]),
});

export async function POST(request: Request): Promise<Response> {
  const limited = rateLimitGuard(request, "compare");
  if (limited) return limited;
  const access = await requireMonitor(request, "monitor.view", { mutating: true, rateKind: "compare" });
  if (isMonitorError(access)) return access;
  try {
    const input = await readJsonBody(request, (raw) => schema.parse(raw));
    const geometry = input.geometry as unknown as GeoJSON.Polygon | GeoJSON.MultiPolygon;
    const env = access.env;
    const bbox = turf.bbox(turf.feature(geometry)) as [number, number, number, number];
    const width = 256;
    const height = Math.max(32, Math.min(256, Math.round(width * ((bbox[3] - bbox[1]) / Math.max(1e-6, bbox[2] - bbox[0])))));
    const prior = env.WORLDCOVER_ENABLED
      ? await fetchWorldCoverPrior({ bbox, width, height, pxLon: (bbox[2] - bbox[0]) / width, pxLat: (bbox[3] - bbox[1]) / height }, await defaultWorldCoverDeps())
      : null;
    const builtUpPoints: Array<[number, number]> = [];
    if (prior) {
      const step = Math.max(1, Math.floor((width * height) / 500));
      for (let i = 0; i < prior.cls.length; i += step) {
        if (prior.valid[i] && prior.cls[i] === WC.builtup) {
          const x = i % width;
          const y = Math.floor(i / width);
          builtUpPoints.push([
            bbox[0] + ((x + 0.5) / width) * (bbox[2] - bbox[0]),
            bbox[3] - ((y + 0.5) / height) * (bbox[3] - bbox[1]),
          ]);
        }
      }
    }
    const areas = await access.store.listAreas();
    const renderPu = estimateAnalysisPu({
      width: 2500,
      height: 2500,
      inputBands: V2_INPUT_BANDS,
      float: true,
      samples: compositeSamples(COMPOSITE_WINDOW_DAYS_DEFAULT),
    });
    const radarPu = env.S1_ENABLED
      ? estimateRenderPu({ width: 2500, height: 2500, inputBands: S1_INPUT_BANDS, float: true, samples: 2 })
      : 0;
    const demPu = 0;
    const renders = 2 + (env.S1_ENABLED ? 1 : 0);
    const zones = planZones({
      geometry,
      events: input.events as PlanningEvent[],
      builtUpPoints,
      existingAreas: areas.map((area) => ({ geometry: area.geometry })),
      puFor: () => ({ renders, pu: Math.round((renderPu + radarPu + demPu) * 100) / 100 }),
    });
    const dayStart = new Date(new Date().toISOString().slice(0, 10) + "T00:00:00.000Z").toISOString();
    const used = await access.store.rendersToday(dayStart);
    const dailyRemaining = Math.max(0, env.DAILY_RENDER_BUDGET - used);
    const urbanRemaining = Math.min(dailyRemaining, Math.max(0, (env.URBAN_MAX_RENDERS_PER_DAY ?? 120) - used));
    const maxPerRun = env.URBAN_ZONE_MAX_PER_RUN ?? 12;
    const hardMax = env.URBAN_ZONE_HARD_MAX ?? 40;
    let rendersTotal = 0;
    const selected: string[] = [];
    for (const zone of zones) {
      if (zone.watched || selected.length >= maxPerRun) continue;
      if (rendersTotal + zone.renders > urbanRemaining) continue;
      rendersTotal += zone.renders;
      selected.push(zone.id);
    }
    return NextResponse.json({
      zones: zones.slice(0, hardMax),
      selected,
      defaultSelection: selected,
      totalPu: zones.filter((z) => selected.includes(z.id)).reduce((sum, z) => sum + z.pu, 0),
      rendersPerZone: renders,
      dailyRemaining,
      urbanRemaining,
      maxPerRun,
      hardMax,
      worldCoverAvailable: Boolean(prior),
      message: zones.length === 0
        ? "No urban zones found; draw an area or choose a smaller area."
        : prior ? null : "WorldCover prior unavailable; planning used comparison events only.",
      dates: { dateA: input.dateA, dateB: input.dateB },
      sourceLabel: input.name,
    });
  } catch (error) {
    return errorResponse(error);
  }
}
