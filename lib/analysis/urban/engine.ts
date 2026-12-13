/** Urban-only change engine: new construction and new roads. */
export interface UrbanBands {
  b02: Float32Array; b03: Float32Array; b04: Float32Array;
  b08: Float32Array; b11: Float32Array; b12?: Float32Array;
}
export interface UrbanPairInput {
  a: UrbanBands; b: UrbanBands;
  sclA: Uint8Array; sclB: Uint8Array;
  width: number; height: number;
  preset?: "conservative" | "balanced" | "sensitive";
  worldCoverBuilt?: Uint8Array | null;
  worldCoverCrop?: Uint8Array | null;
  minPatchPx?: number;
  thresholds?: Partial<UrbanThresholds>;
}
export interface UrbanThresholds { dNdbi: number; dNdvi: number; brightnessRise: number; dBsi: number; dUi: number }
export const URBAN_FLOORS: UrbanThresholds = { dNdbi: 0.08, dNdvi: 0.05, brightnessRise: 0.08, dBsi: 0.05, dUi: 0.05 };
export const URBAN_PRESET_K = { conservative: 4, balanced: 3, sensitive: 2.5 } as const;

function index(b: Float32Array, i: number): number {
  return Number.isFinite(b[i]) ? b[i]! : 0;
}
export function ndvi(b: UrbanBands, i: number): number {
  const n = index(b.b08, i), r = index(b.b04, i);
  return n + r === 0 ? 0 : (n - r) / (n + r);
}
export function ndbi(b: UrbanBands, i: number): number {
  const s = index(b.b11, i), n = index(b.b08, i);
  return s + n === 0 ? 0 : (s - n) / (s + n);
}
export function bsi(b: UrbanBands, i: number): number {
  const s = index(b.b11, i), r = index(b.b04, i), n = index(b.b08, i), bl = index(b.b02, i);
  return (s + r) + (n + bl) === 0 ? 0 : ((s + r) - (n + bl)) / ((s + r) + (n + bl));
}
export function mndwi(b: UrbanBands, i: number): number {
  const g = index(b.b03, i), s = index(b.b11, i);
  return g + s === 0 ? 0 : (g - s) / (g + s);
}
export function ui(b: UrbanBands, i: number): number {
  if (!b.b12) return 0;
  const s = index(b.b12, i), n = index(b.b08, i);
  return s + n === 0 ? 0 : (s - n) / (s + n);
}
export function brightness(b: UrbanBands, i: number): number {
  return (index(b.b02, i) + index(b.b03, i) + index(b.b04, i)) / 3;
}
export function greyness(b: UrbanBands, i: number): number {
  const r = index(b.b04, i), g = index(b.b03, i), bl = index(b.b02, i);
  const max = Math.max(r, g, bl), min = Math.min(r, g, bl);
  return max <= 0 ? 1 : min / max;
}

function median(values: number[]): number {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)] ?? 0;
}
function mad(values: number[]): number {
  const m = median(values);
  return median(values.map((value) => Math.abs(value - m)));
}
function dilate(mask: Uint8Array, width: number, height: number, radius: number): Uint8Array {
  let src = mask;
  for (let step = 0; step < radius; step++) {
    const out = new Uint8Array(src.length);
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
      if (!src[y * width + x]) continue;
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        const xx = x + dx, yy = y + dy;
        if (xx >= 0 && yy >= 0 && xx < width && yy < height) out[yy * width + xx] = 1;
      }
    }
    src = out;
  }
  return src;
}
function components(mask: Uint8Array, width: number, height: number): number[][] {
  const seen = new Uint8Array(mask.length);
  const out: number[][] = [];
  for (let start = 0; start < mask.length; start++) {
    if (!mask[start] || seen[start]) continue;
    const queue = [start]; seen[start] = 1; const pixels: number[] = [];
    while (queue.length) {
      const i = queue.pop()!; pixels.push(i);
      const x = i % width, y = Math.floor(i / width);
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        if (!dx && !dy) continue;
        const xx = x + dx, yy = y + dy;
        if (xx < 0 || yy < 0 || xx >= width || yy >= height) continue;
        const j = yy * width + xx;
        if (!seen[j] && mask[j]) { seen[j] = 1; queue.push(j); }
      }
    }
    out.push(pixels);
  }
  return out;
}

export interface UrbanResult {
  mask: Uint8Array;
  thresholds: UrbanThresholds;
  validPct: number;
  excluded: Record<"harvest" | "receding_water" | "brightness_drop" | "still_vegetated", number>;
  patches: Array<{ pixels: number[]; areaHa: number; compact: number; meanDelta: number; subLabel: string }>;
}

/** Pure pixel rule. WorldCover arrays are optional built/crop masks. */
export function runUrbanEngine(input: UrbanPairInput): UrbanResult {
  const { width, height } = input;
  const n = width * height;
  const invalid = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    const clsA = input.sclA[i] ?? 0, clsB = input.sclB[i] ?? 0;
    if ([3, 8, 9, 10, 11, 6].includes(clsA) || [3, 8, 9, 10, 11, 6].includes(clsB)) invalid[i] = 1;
  }
  const masked = dilate(invalid, width, height, 2);
  const valid = masked.reduce((sum, v) => sum + (v ? 0 : 1), 0);
  const dNdbi: number[] = [], dNdvi: number[] = [], dBright: number[] = [], dBsi: number[] = [], dUi: number[] = [], dGrey: number[] = [];
  const relBright = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    if (masked[i]) continue;
    dNdbi.push(ndbi(input.b, i) - ndbi(input.a, i));
    dNdvi.push(ndvi(input.b, i) - ndvi(input.a, i));
    const brA = brightness(input.a, i), brB = brightness(input.b, i);
    relBright[i] = brA > 0 ? (brB - brA) / brA : 0;
    dBright.push(brB - brA);
    dBsi.push(bsi(input.b, i) - bsi(input.a, i));
    dUi.push(ui(input.b, i) - ui(input.a, i));
    dGrey.push(greyness(input.b, i) - greyness(input.a, i));
  }
  const k = URBAN_PRESET_K[input.preset ?? "balanced"];
  const thresholds: UrbanThresholds = {
    dNdbi: Math.max(URBAN_FLOORS.dNdbi, k * 1.4826 * mad(dNdbi)),
    dNdvi: Math.max(URBAN_FLOORS.dNdvi, k * 1.4826 * mad(dNdvi)),
    brightnessRise: Math.max(URBAN_FLOORS.brightnessRise, k * 1.4826 * mad(dBright)),
    dBsi: Math.max(URBAN_FLOORS.dBsi, k * 1.4826 * mad(dBsi)),
    dUi: input.a.b12 && input.b.b12 ? Math.max(URBAN_FLOORS.dUi, k * 1.4826 * mad(dUi)) : Number.POSITIVE_INFINITY,
  };
  Object.assign(thresholds, input.thresholds ?? {});
  const excluded = { harvest: 0, receding_water: 0, brightness_drop: 0, still_vegetated: 0 };
  const mask = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    if (masked[i]) continue;
    const ndviA = ndvi(input.a, i), ndviB = ndvi(input.b, i);
    const ndbiA = ndbi(input.a, i), ndbiB = ndbi(input.b, i);
    const rel = relBright[i]!;
    const dG = greyness(input.b, i) - greyness(input.a, i);
    const dU = ui(input.b, i) - ui(input.a, i);
    const openBefore = ndviA >= 0.15 || bsi(input.a, i) >= 0.05;
    const builtBefore = input.worldCoverBuilt?.[i] === 1;
    if (!openBefore || builtBefore) continue;
    const rule =
      ndbiB - ndbiA >= thresholds.dNdbi &&
      rel >= thresholds.brightnessRise &&
      (ndviB - ndviA <= -thresholds.dNdvi || ndviA < 0.15) &&
      (dG >= 0 || dU >= thresholds.dUi) &&
      mndwi(input.b, i) < 0 &&
      ndviB < 0.30;
    if (!rule) continue;
    if (input.worldCoverCrop?.[i] === 1 && ndviB - ndviA <= -thresholds.dNdvi && ndbiB - ndbiA < thresholds.dNdbi && rel < thresholds.brightnessRise) { excluded.harvest++; continue; }
    if (mndwi(input.a, i) > 0 && mndwi(input.b, i) < 0) { excluded.receding_water++; continue; }
    if (rel < -thresholds.brightnessRise) { excluded.brightness_drop++; continue; }
    if (ndviB >= 0.30) { excluded.still_vegetated++; continue; }
    mask[i] = 1;
  }
  const minPatch = input.minPatchPx ?? 100;
  const patches: UrbanResult["patches"] = [];
  for (const pixels of components(mask, width, height)) {
    if (pixels.length < Math.max(4, minPatch)) continue;
    let delta = 0;
    for (const i of pixels) delta += ndbi(input.b, i) - ndbi(input.a, i);
    const xs = pixels.map((i) => i % width), ys = pixels.map((i) => Math.floor(i / width));
    const compact = pixels.length / ((Math.max(...xs) - Math.min(...xs) + 1) * (Math.max(...ys) - Math.min(...ys) + 1));
    const meanDelta = delta / pixels.length;
    const meanGrey = pixels.reduce((sum, i) => sum + greyness(input.b, i) - greyness(input.a, i), 0) / pixels.length;
    patches.push({
      pixels,
      areaHa: pixels.length * 0.01,
      compact,
      meanDelta,
      subLabel: meanGrey > 0.08 ? "new built surface" : bsi(input.b, pixels[0]!) > 0.1 ? "land clearing or earthwork" : "construction in progress",
    });
  }
  return { mask, thresholds, validPct: (100 * valid) / Math.max(1, n), excluded, patches };
}
