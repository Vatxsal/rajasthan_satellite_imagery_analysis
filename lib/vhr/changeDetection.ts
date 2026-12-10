import * as turf from "@turf/turf";
import {
  VHR_MIN_PATCH_FLOOR,
  VHR_PRESET_MULTIPLIER,
  VHR_THRESHOLD_FLOORS,
  type VhrSettings,
} from "./constants";

export interface RasterGrid {
  width: number;
  height: number;
  /** Reflectance/DN scaled to 0..1, RGB order, optional 4th NIR. */
  bands: Float32Array[];
  bbox: [number, number, number, number];
  resolutionM: number;
}

export interface VhrDetectedEvent {
  classKey: "builtup_increase" | "veg_loss" | "veg_gain";
  geometry: GeoJSON.Polygon;
  centroid: [number, number];
  areaHa: number;
  confidence: number;
  tier: "high" | "medium" | "low";
  evidence: Record<string, unknown>;
}

export interface FeatureStack {
  brightness: Float32Array;
  saturation: Float32Array;
  greyness: Float32Array;
  exg: Float32Array;
  vari: Float32Array;
  ndvi: Float32Array | null;
  texture: Float32Array;
  edge: Float32Array;
  shadow: Uint8Array;
}

function mean(values: number[]): number {
  return values.reduce((sum, value) => sum + value, 0) / Math.max(1, values.length);
}

function median(values: Float32Array | number[]): number {
  if (!values.length) return 0;
  const sorted = Array.from(values).sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)] ?? 0;
}

function mad(values: Float32Array | number[]): number {
  if (!values.length) return 0;
  const m = median(values);
  return median(Array.from(values, (value) => Math.abs(value - m)));
}

function percentile(values: Float32Array, p: number): number {
  if (!values.length) return 0;
  const sorted = Array.from(values).sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p))] ?? 0;
}

export function stackFeatures(grid: RasterGrid): FeatureStack {
  const n = grid.width * grid.height;
  const brightness = new Float32Array(n);
  const saturation = new Float32Array(n);
  const greyness = new Float32Array(n);
  const exg = new Float32Array(n);
  const vari = new Float32Array(n);
  const ndvi = grid.bands.length >= 4 ? new Float32Array(n) : null;
  const shadow = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    const r = grid.bands[0]?.[i] ?? 0;
    const g = grid.bands[1]?.[i] ?? r;
    const b = grid.bands[2]?.[i] ?? r;
    const br = (r + g + b) / 3;
    brightness[i] = br;
    const max = Math.max(r, g, b);
    const min = Math.min(r, g, b);
    saturation[i] = max <= 0 ? 0 : 1 - min / max;
    greyness[i] = 1 - saturation[i];
    exg[i] = 2 * g - r - b;
    const denom = g + r - b;
    vari[i] = Math.abs(denom) < 1e-6 ? 0 : (g - r) / denom;
    if (ndvi) {
      const nir = grid.bands[3]?.[i] ?? 0;
      const sum = nir + r;
      ndvi[i] = Math.abs(sum) < 1e-6 ? 0 : (nir - r) / sum;
    }
    shadow[i] = br < 0.22 && exg[i] < 0.02 ? 1 : 0;
  }

  const texture = new Float32Array(n);
  const edge = new Float32Array(n);
  const window = 2;
  for (let y = 0; y < grid.height; y++) {
    for (let x = 0; x < grid.width; x++) {
      const values: number[] = [];
      let gx = 0;
      let gy = 0;
      for (let dy = -window; dy <= window; dy++) {
        for (let dx = -window; dx <= window; dx++) {
          const xx = Math.min(grid.width - 1, Math.max(0, x + dx));
          const yy = Math.min(grid.height - 1, Math.max(0, y + dy));
          const value = brightness[yy * grid.width + xx] ?? 0;
          values.push(value);
          gx += dx * value;
          gy += dy * value;
        }
      }
      const m = mean(values);
      const variance = values.reduce((sum, value) => sum + (value - m) ** 2, 0) / values.length;
      texture[y * grid.width + x] = Math.sqrt(variance);
      edge[y * grid.width + x] = Math.hypot(gx, gy) / 25;
    }
  }
  return { brightness, saturation, greyness, exg, vari, ndvi, texture, edge, shadow };
}

export interface RegistrationResult {
  dx: number;
  dy: number;
  residualM: number;
  score: number;
}

export function estimateRegistration(
  a: FeatureStack,
  b: FeatureStack,
  width: number,
  height: number,
  maxShift: number,
  resolutionM: number,
): RegistrationResult {
  const factor = Math.max(1, Math.ceil(Math.max(width, height) / 1024));
  const sw = Math.max(1, Math.floor(width / factor));
  const sh = Math.max(1, Math.floor(height / factor));
  const sample = (stack: FeatureStack): Float32Array => {
    const out = new Float32Array(sw * sh);
    for (let y = 0; y < sh; y++) {
      for (let x = 0; x < sw; x++) {
        out[y * sw + x] = stack.brightness[Math.min(height - 1, y * factor) * width + Math.min(width - 1, x * factor)] ?? 0;
      }
    }
    return out;
  };
  const aa = sample(a);
  const bb = sample(b);
  let best = { dx: 0, dy: 0, score: -Infinity };
  const search = Math.max(0, maxShift);
  for (let dy = -search; dy <= search; dy++) {
    for (let dx = -search; dx <= search; dx++) {
      let sumA = 0;
      let sumB = 0;
      let sumAA = 0;
      let sumBB = 0;
      let sumAB = 0;
      let count = 0;
      for (let y = Math.max(0, dy); y < Math.min(sh, sh + dy); y++) {
        for (let x = Math.max(0, dx); x < Math.min(sw, sw + dx); x++) {
          const va = aa[y * sw + x] ?? 0;
          const vb = bb[(y - dy) * sw + (x - dx)] ?? 0;
          sumA += va;
          sumB += vb;
          sumAA += va * va;
          sumBB += vb * vb;
          sumAB += va * vb;
          count++;
        }
      }
      if (!count) continue;
      const numerator = sumAB / count - (sumA / count) * (sumB / count);
      const denominator = Math.sqrt(
        Math.max(1e-9, sumAA / count - (sumA / count) ** 2) *
          Math.max(1e-9, sumBB / count - (sumB / count) ** 2),
      );
      const score = numerator / denominator;
      if (score > best.score) best = { dx, dy, score };
    }
  }
  const confident = best.score > 0.1;
  return {
    dx: confident ? best.dx : 0,
    dy: confident ? best.dy : 0,
    residualM: Math.max(Math.abs(best.dx), Math.abs(best.dy)) * factor * resolutionM,
    score: best.score,
  };
}

function shiftGrid(grid: RasterGrid, dx: number, dy: number): RasterGrid {
  const bands = grid.bands.map((band) => {
    const out = new Float32Array(band.length);
    for (let y = 0; y < grid.height; y++) {
      for (let x = 0; x < grid.width; x++) {
        const sx = x - dx;
        const sy = y - dy;
        out[y * grid.width + x] =
          sx >= 0 && sx < grid.width && sy >= 0 && sy < grid.height
            ? band[sy * grid.width + sx] ?? 0
            : 0;
      }
    }
    return out;
  });
  return { ...grid, bands };
}

export interface NormalisationResult {
  slopes: number[];
  offsets: number[];
  pixels: number;
}

export function normaliseB(
  a: FeatureStack,
  b: FeatureStack,
  aGrid: RasterGrid,
  bGrid: RasterGrid,
): NormalisationResult {
  const n = Math.min(aGrid.width * aGrid.height, bGrid.width * bGrid.height);
  const diff = new Float32Array(n);
  for (let i = 0; i < n; i++) diff[i] = Math.abs((b.brightness[i] ?? 0) - (a.brightness[i] ?? 0));
  const cutoff = percentile(diff, 0.4);
  const slopes: number[] = [];
  const offsets: number[] = [];
  for (let band = 0; band < bGrid.bands.length; band++) {
    const xs: number[] = [];
    const ys: number[] = [];
    for (let i = 0; i < n; i++) {
      if (diff[i]! > cutoff) continue;
      if (a.exg[i]! > 0.08 || b.exg[i]! > 0.08) continue;
      if (a.shadow[i] || b.shadow[i]) continue;
      xs.push(aGrid.bands[band]?.[i] ?? 0);
      ys.push(bGrid.bands[band]?.[i] ?? 0);
    }
    if (xs.length < 8) {
      slopes.push(1);
      offsets.push(0);
      continue;
    }
    const mx = mean(xs);
    const my = mean(ys);
    let num = 0;
    let den = 0;
    for (let i = 0; i < xs.length; i++) {
      num += (xs[i]! - mx) * (ys[i]! - my);
      den += (xs[i]! - mx) ** 2;
    }
    const slope = den > 1e-9 ? num / den : 1;
    slopes.push(Number.isFinite(slope) && slope > 0 ? slope : 1);
    offsets.push(my - slope * mx);
  }
  for (let band = 0; band < bGrid.bands.length; band++) {
    const slope = slopes[band]!;
    const offset = offsets[band]!;
    const out = bGrid.bands[band]!;
    for (let i = 0; i < out.length; i++) out[i] = Math.max(0, Math.min(1, slope * (out[i] ?? 0) + offset));
  }
  return { slopes, offsets, pixels: n };
}

function majority3(grid: Uint8Array, width: number, height: number): Uint8Array {
  const out = new Uint8Array(grid.length);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const counts = new Map<number, number>();
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          const xx = Math.max(0, Math.min(width - 1, x + dx));
          const yy = Math.max(0, Math.min(height - 1, y + dy));
          const value = grid[yy * width + xx] ?? 0;
          if (value) counts.set(value, (counts.get(value) ?? 0) + 1);
        }
      }
      let best = 0;
      let bestCount = 0;
      counts.forEach((count, value) => {
        if (count > bestCount) {
          best = value;
          bestCount = count;
        }
      });
      out[y * width + x] = bestCount >= 3 ? best : 0;
    }
  }
  return out;
}

function opening(grid: Uint8Array, width: number, height: number): Uint8Array {
  const eroded = new Uint8Array(grid.length);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const value = grid[y * width + x] ?? 0;
      if (!value) continue;
      let keep = true;
      for (let dy = -1; dy <= 1 && keep; dy++) {
        for (let dx = -1; dx <= 1 && keep; dx++) {
          const xx = Math.max(0, Math.min(width - 1, x + dx));
          const yy = Math.max(0, Math.min(height - 1, y + dy));
          if (grid[yy * width + xx] !== value) keep = false;
        }
      }
      eroded[y * width + x] = keep ? value : 0;
    }
  }
  const dilated = new Uint8Array(grid.length);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const value = eroded[y * width + x] ?? 0;
      if (!value) continue;
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          const xx = Math.max(0, Math.min(width - 1, x + dx));
          const yy = Math.max(0, Math.min(height - 1, y + dy));
          if (!dilated[yy * width + xx]) dilated[yy * width + xx] = value;
        }
      }
    }
  }
  return dilated;
}

function components(
  mask: Uint8Array,
  width: number,
  height: number,
  classKey: number,
): { x0: number; y0: number; x1: number; y1: number; count: number }[] {
  const seen = new Uint8Array(mask.length);
  const out: { x0: number; y0: number; x1: number; y1: number; count: number }[] = [];
  for (let start = 0; start < mask.length; start++) {
    if (mask[start] !== classKey || seen[start]) continue;
    const queue = [start];
    seen[start] = 1;
    let x0 = width;
    let y0 = height;
    let x1 = 0;
    let y1 = 0;
    let count = 0;
    while (queue.length) {
      const index = queue.pop()!;
      const x = index % width;
      const y = Math.floor(index / width);
      x0 = Math.min(x0, x);
      y0 = Math.min(y0, y);
      x1 = Math.max(x1, x);
      y1 = Math.max(y1, y);
      count++;
      for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
        const xx = x + dx;
        const yy = y + dy;
        if (xx < 0 || yy < 0 || xx >= width || yy >= height) continue;
        const next = yy * width + xx;
        if (!seen[next] && mask[next] === classKey) {
          seen[next] = 1;
          queue.push(next);
        }
      }
    }
    out.push({ x0, y0, x1, y1, count });
  }
  return out;
}

function threshold(delta: Float32Array, floor: number, multiplier: number, override?: number): number {
  const abs = delta;
  const t = Math.max(floor, 3 * 1.4826 * mad(abs));
  return (override && override > 0 ? override : t) * multiplier;
}

export interface DetectOptions {
  settings: VhrSettings;
  /** Per-feature threshold overrides in original units. */
  overrides?: Partial<Record<"exg" | "brightness" | "greyness" | "texture" | "edge", number>>;
}

export function detectChanges(
  aGrid: RasterGrid,
  bGrid: RasterGrid,
  options: DetectOptions,
): { events: VhrDetectedEvent[]; evidence: Record<string, unknown> } {
  const maxShift = Math.max(0, Math.floor(options.settings.maxShiftPixels || 3));
  const a = stackFeatures(aGrid);
  const rawB = stackFeatures(bGrid);
  const registration = estimateRegistration(a, rawB, aGrid.width, aGrid.height, maxShift, aGrid.resolutionM);
  if (Math.abs(registration.dx) > maxShift || Math.abs(registration.dy) > maxShift) {
    throw new Error(
      `Images do not align (about ${registration.residualM.toFixed(1)} m); use orthorectified products.`,
    );
  }
  const bGridShifted = shiftGrid(bGrid, registration.dx, registration.dy);
  const b = stackFeatures(bGridShifted);
  const normalisation = normaliseB(a, b, aGrid, bGridShifted);
  const bAfter = stackFeatures(bGridShifted);

  const n = aGrid.width * aGrid.height;
  const dExg = new Float32Array(n);
  const dBright = new Float32Array(n);
  const dGrey = new Float32Array(n);
  const dTexture = new Float32Array(n);
  const dEdge = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    dExg[i] = (bAfter.exg[i] ?? 0) - (a.exg[i] ?? 0);
    dBright[i] = (bAfter.brightness[i] ?? 0) - (a.brightness[i] ?? 0);
    dGrey[i] = (bAfter.greyness[i] ?? 0) - (a.greyness[i] ?? 0);
    dTexture[i] = (bAfter.texture[i] ?? 0) - (a.texture[i] ?? 0);
    dEdge[i] = (bAfter.edge[i] ?? 0) - (a.edge[i] ?? 0);
  }
  const multiplier = VHR_PRESET_MULTIPLIER[options.settings.sensitivity] ?? 1;
  const thresholds = {
    exg: threshold(dExg, VHR_THRESHOLD_FLOORS.exg, multiplier, options.overrides?.exg),
    brightness: threshold(dBright, VHR_THRESHOLD_FLOORS.brightness, multiplier, options.overrides?.brightness),
    greyness: threshold(dGrey, VHR_THRESHOLD_FLOORS.greyness, multiplier, options.overrides?.greyness),
    texture: threshold(dTexture, VHR_THRESHOLD_FLOORS.texture, multiplier, options.overrides?.texture),
    edge: threshold(dEdge, VHR_THRESHOLD_FLOORS.edge, multiplier, options.overrides?.edge),
  };

  const classes = new Set(options.settings.classes);
  const raw = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    if (a.shadow[i] || bAfter.shadow[i]) continue;
    const vegFall = dExg[i]! <= -thresholds.exg;
    const brightOrGrey = dBright[i]! >= thresholds.brightness || dGrey[i]! >= thresholds.greyness;
    const textureOrEdge = dTexture[i]! >= thresholds.texture || dEdge[i]! >= thresholds.edge;
    if (classes.has("builtup_increase") && vegFall && brightOrGrey && textureOrEdge) raw[i] = 1;
    else if (classes.has("veg_loss") && vegFall) raw[i] = 2;
    else if (classes.has("veg_gain") && dExg[i]! >= thresholds.exg) raw[i] = 3;
  }
  const majority = majority3(raw, aGrid.width, aGrid.height);
  const cleaned = opening(majority, aGrid.width, aGrid.height);
  const minPatch = Math.max(VHR_MIN_PATCH_FLOOR, options.settings.minPatchPixels || 0);
  const labels: Record<number, ["builtup_increase" | "veg_loss" | "veg_gain", string]> = {
    1: ["builtup_increase", "possible new construction"],
    2: ["veg_loss", "vegetation loss / cleared land"],
    3: ["veg_gain", "vegetation gain"],
  };
  const events: VhrDetectedEvent[] = [];
  for (const [classKey, [key, label]] of Object.entries(labels)) {
    for (const component of components(cleaned, aGrid.width, aGrid.height, Number(classKey))) {
      if (component.count < minPatch) continue;
      const w = component.x1 - component.x0 + 1;
      const h = component.y1 - component.y0 + 1;
      const west = aGrid.bbox[0] + (component.x0 / aGrid.width) * (aGrid.bbox[2] - aGrid.bbox[0]);
      const east = aGrid.bbox[0] + ((component.x1 + 1) / aGrid.width) * (aGrid.bbox[2] - aGrid.bbox[0]);
      const north = aGrid.bbox[3] - (component.y0 / aGrid.height) * (aGrid.bbox[3] - aGrid.bbox[1]);
      const south = aGrid.bbox[3] - ((component.y1 + 1) / aGrid.height) * (aGrid.bbox[3] - aGrid.bbox[1]);
      const geometry = turf.bboxPolygon([west, south, east, north]).geometry;
      const compactness = Math.min(1, component.count / (w * h + 1));
      const areaHa = (component.count * aGrid.resolutionM * aGrid.resolutionM) / 10_000;
      let magnitude = 0;
      for (let y = component.y0; y <= component.y1; y++) {
        for (let x = component.x0; x <= component.x1; x++) {
          const i = y * aGrid.width + x;
          if (cleaned[i] !== Number(classKey)) continue;
          magnitude += Math.abs(dExg[i] ?? 0) + Math.abs(dBright[i] ?? 0) + Math.abs(dEdge[i] ?? 0);
        }
      }
      magnitude /= component.count;
      const confidence = Math.round(
        Math.max(
          0,
          Math.min(
            100,
            40 +
              Math.min(20, magnitude * 80) +
              Math.min(15, (dTexture[component.y0 * aGrid.width + component.x0] ?? 0) * 120) +
              Math.min(10, component.count / Math.max(1, minPatch) * 3) +
              compactness * 10 -
              (a.shadow[component.y0 * aGrid.width + component.x0] ? 10 : 0) -
              Math.min(15, registration.residualM / Math.max(0.01, aGrid.resolutionM)),
          ),
        ),
      );
      events.push({
        classKey: key,
        geometry,
        centroid: [(west + east) / 2, (south + north) / 2],
        areaHa,
        confidence,
        tier: confidence >= 75 ? "high" : confidence >= 55 ? "medium" : "low",
        evidence: {
          class_label: label,
          thresholds,
          registration: { ...registration, applied_dx: registration.dx, applied_dy: registration.dy },
          normalisation,
          deltas: {
            exg: dExg[component.y0 * aGrid.width + component.x0],
            brightness: dBright[component.y0 * aGrid.width + component.x0],
            greyness: dGrey[component.y0 * aGrid.width + component.x0],
            texture: dTexture[component.y0 * aGrid.width + component.x0],
            edge: dEdge[component.y0 * aGrid.width + component.x0],
          },
          compactness,
          rectangularity: compactness,
          pixels: component.count,
          working_resolution_m: aGrid.resolutionM,
        },
      });
    }
  }
  return {
    events,
    evidence: {
      registration,
      normalisation,
      thresholds,
      working_resolution_m: aGrid.resolutionM,
      raw_counts: { builtup: raw.filter((v) => v === 1).length, veg_loss: raw.filter((v) => v === 2).length, veg_gain: raw.filter((v) => v === 3).length },
      cleaned_counts: { builtup: cleaned.filter((v) => v === 1).length, veg_loss: cleaned.filter((v) => v === 2).length, veg_gain: cleaned.filter((v) => v === 3).length },
      shift_note:
        registration.dx || registration.dy
          ? `Aligned by ${registration.dx},${registration.dy} working pixels.`
          : "No registration shift applied.",
    },
  };
}

export function linkSeries(
  pairs: { pairIndex: number; beforeDate: string; afterDate: string; events: VhrDetectedEvent[] }[],
): void {
  for (let p = 1; p < pairs.length; p++) {
    const previous = pairs[p - 1]!;
    const current = pairs[p]!;
    for (const event of current.events) {
      const match = previous.events.find((candidate) => {
        try {
          const inter = turf.intersect(turf.featureCollection([turf.feature(event.geometry), turf.feature(candidate.geometry)]) as never);
          if (!inter) return false;
          const unionArea =
            turf.area(turf.feature(event.geometry)) +
            turf.area(turf.feature(candidate.geometry)) -
            turf.area(inter);
          return unionArea > 0 && turf.area(inter) / unionArea >= 0.4;
        } catch {
          return false;
        }
      });
      event.evidence.series_first_seen = match
        ? (match.evidence.series_first_seen ?? `${previous.beforeDate} → ${previous.afterDate}`)
        : `${current.beforeDate} → ${current.afterDate}`;
    }
  }
}

export function crossCheckSentinel(
  vhrEvents: { geometry: GeoJSON.Geometry; classKey: string }[],
  sentinelEvents: { id: string; geometry: GeoJSON.Geometry; area_ha: number | null }[],
): { id: string; text: string; confirmed: boolean; fraction: number }[] {
  const built = vhrEvents.filter((event) => event.classKey === "builtup_increase");
  return sentinelEvents.map((sentinel) => {
    let covered = 0;
    for (const event of built) {
      try {
        const inter = turf.intersect(
          turf.featureCollection([turf.feature(event.geometry), turf.feature(sentinel.geometry)]) as never,
        );
        if (inter) covered += turf.area(inter);
      } catch {
        // Ignore invalid geometry; treat as no overlap.
      }
    }
    const total = turf.area(turf.feature(sentinel.geometry));
    const fraction = total > 0 ? covered / total : 0;
    const confirmed = fraction >= 0.4;
    return {
      id: sentinel.id,
      fraction,
      confirmed,
      text: confirmed
        ? "Confirmed by high-resolution imagery"
        : "Not seen in high-resolution imagery",
    };
  });
}
