import * as turf from "@turf/turf";

export type RoadPreset = "conservative" | "balanced" | "sensitive";

export interface RoadConfig {
  minLengthM: number;
  minWidthM: number;
  maxWidthM: number;
  minElongation: number;
  minStraightness: number;
  maxJunctionsPer500m: number;
}

export const ROAD_PRESETS: Record<RoadPreset, RoadConfig> = {
  conservative: { minLengthM: 400, minWidthM: 8, maxWidthM: 60, minElongation: 8, minStraightness: 0.6, maxJunctionsPer500m: 3 },
  balanced: { minLengthM: 250, minWidthM: 8, maxWidthM: 60, minElongation: 5, minStraightness: 0.6, maxJunctionsPer500m: 3 },
  sensitive: { minLengthM: 150, minWidthM: 8, maxWidthM: 60, minElongation: 4, minStraightness: 0.6, maxJunctionsPer500m: 3 },
};

export interface RoadInput {
  width: number;
  height: number;
  /** 1 = bare/built-up or vegetation-loss change. */
  changeMask: Uint8Array;
  deltaBrightness: Float32Array | null;
  deltaBsi: Float32Array | null;
  pixelSizeM: number;
  /** Analysis-grid bbox [west, south, east, north] for GeoJSON output. */
  bbox?: [number, number, number, number];
}

export interface RoadCandidate {
  id: string;
  centerline: GeoJSON.LineString;
  polygon: GeoJSON.Polygon;
  lengthM: number;
  meanWidthM: number;
  elongation: number;
  straightness: number;
  junctionsPer500m: number;
  areaHa: number;
  confidence: number;
  context: "new" | "widening" | "unavailable" | "canal_rail";
  contextLabel: string;
  center: [number, number];
}

export interface OsmContext {
  roads: GeoJSON.LineString[];
  waterRails: GeoJSON.LineString[];
}

function closeMask(mask: Uint8Array, width: number, height: number): Uint8Array {
  const dilate = (src: Uint8Array): Uint8Array => {
    const out = new Uint8Array(src.length);
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
      const i = y * width + x;
      if (!src[i]) continue;
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        const xx = x + dx; const yy = y + dy;
        if (xx >= 0 && yy >= 0 && xx < width && yy < height) out[yy * width + xx] = 1;
      }
    }
    return out;
  };
  const erode = (src: Uint8Array): Uint8Array => {
    const out = new Uint8Array(src.length);
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
      let keep = 1;
      for (let dy = -1; dy <= 1 && keep; dy++) for (let dx = -1; dx <= 1 && keep; dx++) {
        const xx = x + dx; const yy = y + dy;
        if (xx < 0 || yy < 0 || xx >= width || yy >= height || !src[yy * width + xx]) keep = 0;
      }
      out[y * width + x] = keep;
    }
    return out;
  };
  return erode(dilate(mask));
}

function components(mask: Uint8Array, width: number, height: number): number[][] {
  const seen = new Uint8Array(mask.length);
  const out: number[][] = [];
  for (let start = 0; start < mask.length; start++) {
    if (!mask[start] || seen[start]) continue;
    const queue = [start]; seen[start] = 1; const pixels: number[] = [];
    while (queue.length) {
      const i = queue.pop()!; pixels.push(i);
      const x = i % width; const y = Math.floor(i / width);
      for (const [dx, dy] of [[1,0],[-1,0],[0,1],[0,-1]] as const) {
        const xx = x + dx; const yy = y + dy;
        if (xx < 0 || yy < 0 || xx >= width || yy >= height) continue;
        const j = yy * width + xx;
        if (!seen[j] && mask[j]) { seen[j] = 1; queue.push(j); }
      }
    }
    out.push(pixels);
  }
  return out;
}

/** Zhang-Suen thinning. */
function thin(mask: Uint8Array, width: number, height: number): Uint8Array {
  const img = new Uint8Array(mask);
  const at = (x: number, y: number): number => (x >= 0 && y >= 0 && x < width && y < height ? img[y * width + x]! : 0);
  let changed = true;
  const passes = [
    (p2: number, p3: number, p4: number, p5: number, p6: number, p7: number, p8: number, p9: number) =>
      p9 >= 0 && p2 * p3 * p4 === 0 && p6 * p7 * p8 === 0 && p2 * p4 * p6 === 0 && p4 * p6 * p8 === 0,
    (p2: number, p3: number, p4: number, p5: number, p6: number, p7: number, p8: number, p9: number) =>
      p9 >= 0 && p2 * p3 * p4 === 0 && p6 * p7 * p8 === 0 && p2 * p4 * p8 === 0 && p2 * p6 * p8 === 0,
  ];
  while (changed) {
    changed = false;
    for (const cond of passes) {
      const remove: number[] = [];
      for (let y = 1; y < height - 1; y++) for (let x = 1; x < width - 1; x++) {
        if (!img[y * width + x]) continue;
        const p2 = at(x, y - 1), p3 = at(x + 1, y - 1), p4 = at(x + 1, y), p5 = at(x + 1, y + 1);
        const p6 = at(x, y + 1), p7 = at(x - 1, y + 1), p8 = at(x - 1, y), p9 = at(x - 1, y - 1);
        const neighbors = p2 + p3 + p4 + p5 + p6 + p7 + p8 + p9;
        if (neighbors < 2 || neighbors > 6) continue;
        const transitions = [p2,p3,p4,p5,p6,p7,p8,p9,p2].reduce((n, v, i, arr) => n + (v === 0 && arr[i + 1] === 1 ? 1 : 0), 0);
        if (transitions !== 1) continue;
        if (cond(p2, p3, p4, p5, p6, p7, p8, p9)) remove.push(y * width + x);
      }
      if (remove.length) { changed = true; for (const i of remove) img[i] = 0; }
    }
  }
  return img;
}

function principal(component: number[], width: number, pixelSizeM: number): { elongation: number; chordM: number; lengthM: number } {
  let sx = 0, sy = 0;
  for (const i of component) { sx += i % width; sy += Math.floor(i / width); }
  const mx = sx / component.length, my = sy / component.length;
  let xx = 0, yy = 0, xy = 0;
  for (const i of component) {
    const dx = (i % width) - mx; const dy = Math.floor(i / width) - my;
    xx += dx * dx; yy += dy * dy; xy += dx * dy;
  }
  xx /= component.length; yy /= component.length; xy /= component.length;
  const tr = xx + yy; const det = xx * yy - xy * xy;
  const l1 = tr / 2 + Math.sqrt(Math.max(0, tr * tr / 4 - det));
  const l2 = tr / 2 - Math.sqrt(Math.max(0, tr * tr / 4 - det));
  const elongation = l2 > 0 ? Math.sqrt(l1 / l2) : l1 > 0 ? 99 : 1;
  return { elongation, chordM: 4 * Math.sqrt(Math.max(l1, 0)) * pixelSizeM, lengthM: component.length * pixelSizeM };
}

/** Pure candidate detector used by monitoring and interactive comparison. */
export function detectRoadCandidates(input: RoadInput, preset: RoadPreset = "balanced", context?: OsmContext): RoadCandidate[] {
  const cfg = ROAD_PRESETS[preset];
  const closed = closeMask(input.changeMask, input.width, input.height);
  const out: RoadCandidate[] = [];
  for (const component of components(closed, input.width, input.height)) {
    if (component.length < 20) continue;
    const stats = principal(component, input.width, input.pixelSizeM);
    if (stats.elongation < cfg.minElongation) continue;
    const local = new Uint8Array(input.width * input.height);
    for (const i of component) local[i] = 1;
    const skel = thin(local, input.width, input.height);
    let skeletonPixels: number[] = [];
    for (let i = 0; i < skel.length; i++) if (skel[i]) skeletonPixels.push(i);
    const fallbackSkeleton = skeletonPixels.length < 10;
    if (fallbackSkeleton) skeletonPixels = component;
    const skeletonM = fallbackSkeleton ? stats.chordM : skeletonPixels.length * input.pixelSizeM;
    if (skeletonM < cfg.minLengthM) continue;
    let junctions = 0;
    for (const i of skeletonPixels) {
      const x = i % input.width; const y = Math.floor(i / input.width);
      let degree = 0;
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        if (!dx && !dy) continue;
        const xx = x + dx; const yy = y + dy;
        if (xx >= 0 && yy >= 0 && xx < input.width && yy < input.height && skel[yy * input.width + xx]) degree++;
      }
      if (degree >= 3) junctions++;
    }
    const areaM2 = component.length * input.pixelSizeM * input.pixelSizeM;
    const junctionsPer500m = skeletonM > 0 ? junctions * 500 / skeletonM : 0;
    const meanWidthM = areaM2 / Math.max(1, skeletonM);
    const straightness = fallbackSkeleton ? 1 : skeletonM > 0 ? Math.min(1, stats.chordM / skeletonM) : 0;
    if (meanWidthM < cfg.minWidthM || meanWidthM > cfg.maxWidthM) continue;
    if (straightness < cfg.minStraightness || junctionsPer500m > cfg.maxJunctionsPer500m) continue;

    const xs = component.map((i) => i % input.width);
    const ys = component.map((i) => Math.floor(i / input.width));
    const [gWest, gSouth, gEast, gNorth] = input.bbox ?? [0, 0, input.width * 0.0001, input.height * 0.0001];
    const toLng = (x: number): number => gWest + (x / input.width) * (gEast - gWest);
    const toLat = (y: number): number => gNorth - (y / input.height) * (gNorth - gSouth);
    const west = Math.min(...xs) * input.pixelSizeM; const east = (Math.max(...xs) + 1) * input.pixelSizeM;
    const north = Math.max(...ys) * input.pixelSizeM; const south = (Math.min(...ys) + 1) * input.pixelSizeM;
    const w = Math.max(1, east - west); const h = Math.max(1, north - south);
    const orientation = w >= h ? 0 : 90;
    const lng = toLng((Math.min(...xs) + Math.max(...xs) + 1) / 2);
    const lat = toLat((Math.min(...ys) + Math.max(...ys) + 1) / 2);
    const half = stats.chordM / 2;
    const line: GeoJSON.LineString = {
      type: "LineString",
      coordinates: orientation === 0
        ? [[lng - half / 100000, lat], [lng + half / 100000, lat]]
        : [[lng, lat - half / 110000], [lng, lat + half / 110000]],
    };
    const polygon = turf.buffer(turf.feature(line), Math.max(4, meanWidthM / 2), { units: "meters" }) as GeoJSON.Feature<GeoJSON.Polygon>;
    const candidate: RoadCandidate = {
      id: `road-${component[0]}`,
      centerline: line,
      polygon: polygon.geometry,
      lengthM: skeletonM,
      meanWidthM,
      elongation: stats.elongation,
      straightness,
      junctionsPer500m,
      areaHa: areaM2 / 10_000,
      confidence: 0,
      context: context ? "new" : "unavailable",
      contextLabel: context ? "possible new or unmapped road" : "context unavailable",
      center: [lng, lat],
    };
    if (context) {
      let nearRoad = 0; let nearWaterRail = 0;
      for (const point of line.coordinates) {
        const pt = turf.point(point);
        if (context.roads.some((road) => turf.pointToLineDistance(pt, turf.feature(road), { units: "meters" }) <= 20)) nearRoad++;
        if (context.waterRails.some((line2) => turf.pointToLineDistance(pt, turf.feature(line2), { units: "meters" }) <= 20)) nearWaterRail++;
      }
      const roadShare = nearRoad / line.coordinates.length;
      if (nearWaterRail / line.coordinates.length > 0.3) {
        candidate.context = "canal_rail";
        candidate.contextLabel = "canal or rail work";
        continue;
      }
      if (roadShare > 0.7) {
        candidate.context = "widening";
        candidate.contextLabel = "widening or resurfacing of an existing road";
      }
    }
    const confidence = Math.round(Math.max(0, Math.min(100,
      35 + Math.min(25, stats.chordM / 40) + straightness * 20 +
      (meanWidthM >= 8 && meanWidthM <= 60 ? 10 : 0) +
      (candidate.context === "new" ? 10 : candidate.context === "widening" ? 4 : 0),
    )));
    candidate.confidence = confidence;
    out.push(candidate);
  }
  return out;
}
