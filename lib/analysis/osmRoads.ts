import * as turf from "@turf/turf";

interface OsmLine { line: GeoJSON.LineString; kind: "road" | "waterrail" }
const cache = new Map<string, { at: number; lines: OsmLine[] }>();
const TTL_MS = 7 * 86_400_000;

function cacheKey(bbox: [number, number, number, number]): string {
  return bbox.map((v) => v.toFixed(3)).join(",");
}

export async function fetchOsmContext(
  bbox: [number, number, number, number],
): Promise<OsmLine[] | null> {
  const key = cacheKey(bbox);
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < TTL_MS) return hit.lines;
  const [w, s, e, n] = bbox;
  const query = `[out:json][timeout:25];(
    way["highway"](${s},${w},${n},${e});
    way["waterway"="canal"](${s},${w},${n},${e});
    way["railway"](${s},${w},${n},${e});
  );out geom;`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 25_000);
  try {
    const response = await fetch("https://overpass-api.de/api/interpreter", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: `data=${encodeURIComponent(query)}`,
      signal: controller.signal,
    });
    if (!response.ok) return null;
    const body = (await response.json()) as {
      elements?: Array<{ tags?: Record<string, string>; geometry?: Array<{ lat: number; lon: number }> }>;
    };
    const lines: OsmLine[] = [];
    for (const element of body.elements ?? []) {
      if (!element.geometry || element.geometry.length < 2) continue;
      const kind: OsmLine["kind"] =
        element.tags?.waterway === "canal" || element.tags?.railway ? "waterrail" : "road";
      lines.push({
        kind,
        line: {
          type: "LineString",
          coordinates: element.geometry.map((point) => [point.lon, point.lat]),
        },
      });
    }
    cache.set(key, { at: Date.now(), lines });
    return lines;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

export interface RoadContextResult {
  context: "new" | "widening" | "canal_rail" | "unavailable";
  label: string;
}

/** Classify a candidate by distance to cached OSM roads/canal/rail lines. */
export function classifyRoadContext(
  centerline: GeoJSON.LineString,
  lines: OsmLine[] | null,
): RoadContextResult {
  if (!lines) return { context: "unavailable", label: "context unavailable" };
  if (centerline.coordinates.length === 0) {
    return { context: "unavailable", label: "context unavailable" };
  }
  let nearRoad = 0;
  let nearWaterRail = 0;
  const stride = Math.max(1, Math.floor(centerline.coordinates.length / 20));
  let samples = 0;
  for (let i = 0; i < centerline.coordinates.length; i += stride) {
    const point = turf.point(centerline.coordinates[i]!);
    samples++;
    if (lines.some((entry) => entry.kind === "road" && turf.pointToLineDistance(point, turf.feature(entry.line), { units: "meters" }) <= 20)) {
      nearRoad++;
    }
    if (lines.some((entry) => entry.kind === "waterrail" && turf.pointToLineDistance(point, turf.feature(entry.line), { units: "meters" }) <= 20)) {
      nearWaterRail++;
    }
  }
  if (samples && nearWaterRail / samples > 0.3) {
    return { context: "canal_rail", label: "canal or rail work" };
  }
  if (samples && nearRoad / samples > 0.7) {
    return { context: "widening", label: "widening or resurfacing" };
  }
  return { context: "new", label: "possible new or unmapped road" };
}
