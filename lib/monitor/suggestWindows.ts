import * as turf from "@turf/turf";

export interface SuggestEvent {
  id: string;
  class: string;
  areaHa: number;
  confidence: number | null;
  centroid: [number, number];
}

export interface SuggestedWindow {
  id: string;
  geometry: GeoJSON.Polygon;
  bbox: [number, number, number, number];
  count: number;
  totalHa: number;
  score: number;
  alreadyWatched: boolean;
  classMix: Record<string, number>;
}

const WINDOW_KM = 9;

function windowGeometry(west: number, south: number, east: number, north: number): GeoJSON.Polygon {
  return turf.bboxPolygon([west, south, east, north]).geometry;
}

export function suggestWindows(
  area: GeoJSON.Polygon | GeoJSON.MultiPolygon,
  events: SuggestEvent[],
  watchAreas: Array<{ geometry: GeoJSON.Polygon | GeoJSON.MultiPolygon }>,
  limit = 10,
): SuggestedWindow[] {
  const bbox = turf.bbox(area);
  const midLat = (bbox[1] + bbox[3]) / 2;
  const dLng = WINDOW_KM / (111.32 * Math.max(0.2, Math.cos((midLat * Math.PI) / 180)));
  const dLat = WINDOW_KM / 110.57;
  const relevant = events.filter(
    (event) => event.class === "builtup_increase" || event.class === "veg_loss",
  );
  const out: SuggestedWindow[] = [];
  let row = 0;
  for (let south = bbox[1]; south < bbox[3]; south += dLat) {
    let col = 0;
    for (let west = bbox[0]; west < bbox[2]; west += dLng) {
      const east = Math.min(bbox[2], west + dLng);
      const north = Math.min(bbox[3], south + dLat);
      const geometry = windowGeometry(west, south, east, north);
      let overlap = 0;
      try {
        const intersection = turf.intersect(turf.featureCollection([turf.feature(area), turf.feature(geometry)]) as never);
        overlap = intersection ? turf.area(intersection) : 0;
      } catch {
        overlap = 0;
      }
      if (turf.area(turf.feature(geometry)) <= 0 || overlap / turf.area(turf.feature(geometry)) < 0.3) {
        col++;
        continue;
      }
      const inside = relevant.filter((event) => turf.booleanPointInPolygon(event.centroid, geometry));
      let watched = false;
      for (const existing of watchAreas) {
        try {
          const inter = turf.intersect(turf.featureCollection([turf.feature(existing.geometry), turf.feature(geometry)]) as never);
          if (inter && turf.area(inter) / turf.area(turf.feature(geometry)) > 0.5) {
            watched = true;
            break;
          }
        } catch {
          // Invalid existing geometry never blocks suggestions.
        }
      }
      const score = inside.reduce(
        (sum, event) => sum + (event.class === "builtup_increase" ? 1.5 : 1) * ((event.confidence ?? 55) / 100) * Math.max(0.25, event.areaHa),
        0,
      );
      const classMix: Record<string, number> = {};
      for (const event of inside) classMix[event.class] = (classMix[event.class] ?? 0) + 1;
      out.push({
        id: `w-${row}-${col}`,
        geometry,
        bbox: [west, south, east, north],
        count: inside.length,
        totalHa: inside.reduce((sum, event) => sum + event.areaHa, 0),
        score: Number(score.toFixed(3)),
        alreadyWatched: watched,
        classMix,
      });
      col++;
    }
    row++;
  }
  return out.sort((a, b) => b.score - a.score).slice(0, limit);
}
