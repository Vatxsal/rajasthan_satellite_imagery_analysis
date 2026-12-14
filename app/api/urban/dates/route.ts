import { NextResponse } from "next/server";
import { z } from "zod";
import * as turf from "@turf/turf";
import { readJsonBody, errorResponse } from "@/lib/server/api";
import { isMonitorError, requireMonitor } from "@/lib/monitor/api";
import { searchCatalog, type CatalogHit } from "@/lib/cdse/catalog";
import { chooseUrbanDates } from "@/lib/urban/dates";

export const runtime = "nodejs";
export const maxDuration = 120;
export const dynamic = "force-dynamic";

const schema = z.object({ areaId: z.string().uuid() });

function coverageFor(hits: CatalogHit[], area: GeoJSON.Geometry): number {
  let union: GeoJSON.Feature<GeoJSON.Geometry> | null = null;
  for (const hit of hits) {
    if (!hit.geometry) continue;
    try {
      const feature = turf.feature(hit.geometry);
      union = union ? turf.union(turf.featureCollection([union, feature]) as never) : feature;
    } catch {
      // Ignore invalid footprints.
    }
  }
  if (!union) return 0;
  try {
    const inter = turf.intersect(turf.featureCollection([turf.feature(area), union]) as never);
    const areaM2 = turf.area(turf.feature(area));
    return areaM2 > 0 && inter ? Math.min(100, (turf.area(inter) / areaM2) * 100) : 0;
  } catch {
    return 0;
  }
}

export async function POST(request: Request): Promise<Response> {
  const access = await requireMonitor(request, "monitor.view", { mutating: true, rateKind: "api" });
  if (isMonitorError(access)) return access;
  try {
    const { areaId } = await readJsonBody(request, (raw) => schema.parse(raw));
    const area = await access.store.getArea(areaId);
    if (!area) return NextResponse.json({ code: "AREA_NOT_FOUND", message: "Area not found." }, { status: 404 });
    const bbox = [Number(area.min_lng), Number(area.min_lat), Number(area.max_lng), Number(area.max_lat)] as [number, number, number, number];
    const today = new Date().toISOString().slice(0, 10);
    const from = new Date(Date.parse(`${today}T00:00:00Z`) - 500 * 86_400_000).toISOString().slice(0, 10);
    const hits = await searchCatalog({ bbox, from, to: today, maxCloud: 100, limit: 1000 });
    const byDate = new Map<string, CatalogHit[]>();
    for (const hit of hits) {
      const list = byDate.get(hit.date) ?? [];
      list.push(hit);
      byDate.set(hit.date, list);
    }
    const scenes = [...byDate.entries()].map(([date, list]) => ({
      date,
      cloudCover: Math.min(...list.map((hit) => hit.cloudCover)),
      coverage: coverageFor(list, area.geometry),
    }));
    const selected = chooseUrbanDates(scenes, today);
    if (!selected) {
      return NextResponse.json({ code: "NO_CLEAR_IMAGE", message: "No clear image in the last 60 days." }, { status: 404 });
    }
    return NextResponse.json(selected);
  } catch (error) {
    return errorResponse(error);
  }
}
