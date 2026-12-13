import * as turf from "@turf/turf";

export interface PlanningEvent {
  lng: number;
  lat: number;
  class: string;
  areaHa: number;
  confidence: number;
}

export interface PlannedZone {
  id: string;
  geometry: GeoJSON.Polygon;
  bbox: [number, number, number, number];
  areaKm2: number;
  score: number;
  builtUpPct: number;
  eventCount: number;
  changedHa: number;
  watched: boolean;
  renders: number;
  pu: number;
}

const MAX_ZONE_KM2 = 100;
const MAX_SIDE_KM = 25;
const TARGET_CELL_KM = 9;

function bboxOf(geometry: GeoJSON.Geometry): [number, number, number, number] {
  return turf.bbox(geometry) as [number, number, number, number];
}

function intersectArea(a: GeoJSON.Geometry, b: GeoJSON.Geometry): GeoJSON.Geometry | null {
  try {
    const inter = turf.intersect(turf.featureCollection([turf.feature(a), turf.feature(b)]) as never);
    return inter ? inter.geometry : null;
  } catch {
    return null;
  }
}

function polygonal(geometry: GeoJSON.Geometry | null): geometry is GeoJSON.Polygon | GeoJSON.MultiPolygon {
  return Boolean(geometry && (geometry.type === "Polygon" || geometry.type === "MultiPolygon"));
}

export function planZones(input: {
  geometry: GeoJSON.Polygon | GeoJSON.MultiPolygon;
  events: PlanningEvent[];
  builtUpPoints: Array<[number, number]>;
  existingAreas: Array<{ geometry: GeoJSON.Polygon | GeoJSON.MultiPolygon }>;
  puFor: (areaKm2: number) => { renders: number; pu: number };
}): PlannedZone[] {
  const areaKm2 = turf.area(turf.feature(input.geometry)) / 1_000_000;
  const box = bboxOf(input.geometry);
  const midLat = ((box[1] + box[3]) / 2) * Math.PI / 180;
  const widthKm = (box[2] - box[0]) * 111.32 * Math.cos(midLat);
  const heightKm = (box[3] - box[1]) * 110.57;
  const small = areaKm2 <= MAX_ZONE_KM2 && Math.max(widthKm, heightKm) <= MAX_SIDE_KM;
  const seeds: GeoJSON.Geometry[] = [];
  if (!small) {
    for (const point of input.builtUpPoints.slice(0, 400)) {
      seeds.push(turf.buffer(turf.point(point), 1.5, { units: "kilometers" })!.geometry);
    }
    const relevant = input.events.filter(
      (event) => event.class === "builtup_increase" || event.class === "veg_loss",
    );
    const cellLng = TARGET_CELL_KM / (111.32 * Math.max(0.2, Math.cos((midLat * Math.PI) / 180)));
    const cellLat = TARGET_CELL_KM / 110.57;
    const cells = new Map<string, PlanningEvent[]>();
    for (const event of relevant) {
      const key = `${Math.floor(event.lng / cellLng)}:${Math.floor(event.lat / cellLat)}`;
      const list = cells.get(key) ?? [];
      list.push(event);
      cells.set(key, list);
    }
    for (const list of cells.values()) {
      const ha = list.reduce((sum, event) => sum + event.areaHa, 0);
      if (list.length < 3 && ha < 1) continue;
      const west = Math.floor(list[0]!.lng / cellLng) * cellLng;
      const south = Math.floor(list[0]!.lat / cellLat) * cellLat;
      seeds.push(turf.bboxPolygon([west, south, west + cellLng, south + cellLat]).geometry);
    }
  }

  let pieces: Array<GeoJSON.Polygon | GeoJSON.MultiPolygon> = [];
  if (small) pieces = [input.geometry];
  else {
    for (const seed of seeds) {
      const clipped = intersectArea(seed, input.geometry);
      if (polygonal(clipped)) pieces.push(clipped);
    }
  }

  const split: GeoJSON.Polygon[] = [];
  for (const piece of pieces) {
    const pieceArea = turf.area(turf.feature(piece)) / 1_000_000;
    const b = bboxOf(piece);
    const wKm = (b[2] - b[0]) * 111.32 * Math.cos(midLat);
    const hKm = (b[3] - b[1]) * 110.57;
    if (pieceArea <= MAX_ZONE_KM2 && Math.max(wKm, hKm) <= MAX_SIDE_KM) {
      if (piece.type === "Polygon") split.push(piece);
      else for (const polygon of piece.coordinates) split.push({ type: "Polygon", coordinates: polygon });
      continue;
    }
    const dLng = TARGET_CELL_KM / (111.32 * Math.max(0.2, Math.cos((midLat * Math.PI) / 180)));
    const dLat = TARGET_CELL_KM / 110.57;
    for (let west = b[0]; west < b[2]; west += dLng) {
      for (let south = b[1]; south < b[3]; south += dLat) {
        const cell = turf.bboxPolygon([west, south, Math.min(b[2], west + dLng), Math.min(b[3], south + dLat)]);
        const clipped = intersectArea(cell.geometry, piece);
        if (!polygonal(clipped)) continue;
        const km2 = turf.area(turf.feature(clipped)) / 1_000_000;
        if (km2 < 0.2) continue;
        if (clipped.type === "Polygon") split.push(clipped);
        else for (const polygon of clipped.coordinates) split.push({ type: "Polygon", coordinates: polygon });
      }
    }
  }

  const zones = split.map((geometry, index) => {
    const km2 = turf.area(turf.feature(geometry)) / 1_000_000;
    const zbox = bboxOf(geometry);
    const inside = input.events.filter((event) => turf.booleanPointInPolygon([event.lng, event.lat], geometry));
    const builtPct = Math.min(100, (input.builtUpPoints.filter((point) => turf.booleanPointInPolygon(point, geometry)).length / Math.max(1, input.builtUpPoints.length)) * 100);
    const changedHa = inside.reduce((sum, event) => sum + event.areaHa, 0);
    const confidence = inside.reduce((sum, event) => sum + event.confidence, 0);
    const watched = input.existingAreas.some((area) => {
      try {
        const inter = turf.intersect(turf.featureCollection([turf.feature(area.geometry), turf.feature(geometry)]) as never);
        return Boolean(inter && turf.area(inter) / turf.area(turf.feature(geometry)) > 0.5);
      } catch {
        return false;
      }
    });
    const cost = input.puFor(km2);
    return {
      id: `zone-${index + 1}`,
      geometry,
      bbox: zbox,
      areaKm2: Math.round(km2 * 100) / 100,
      score: Math.round((builtPct * 1.5 + inside.length * 2 + changedHa * 3 + confidence / 100) * 10) / 10,
      builtUpPct: Math.round(builtPct),
      eventCount: inside.length,
      changedHa: Math.round(changedHa * 10) / 10,
      watched,
      renders: cost.renders,
      pu: cost.pu,
    };
  });
  return zones.sort((a, b) => b.score - a.score);
}
