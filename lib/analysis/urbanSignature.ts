/**
 * Explainable urban-signature scoring (0-100). All defaults live here.
 *
 * This does NOT replace CHANGE_RULES classification: the existing engine still
 * decides whether a patch is a change candidate. The signature adds a
 * transparent, tunable "how urban does this look" score and sub-label on top.
 */

export interface SignatureWeights {
  ndbiRise: number;
  ndviDrop: number;
  brightnessRise: number;
  greynessRise: number;
  shape: number;
  radarRise: number;
  seenTwice: number;
}

export interface SignaturePenalties {
  croplandSeason: number;
  waterAfter: number;
  shadow: number;
  edge: number;
}

export interface UrbanSignatureConfig {
  weights: SignatureWeights;
  penalties: SignaturePenalties;
  thresholds: {
    ndbiRise: number;
    ndviDrop: number;
    brightnessRise: number;
    greynessRise: number;
    radarRiseDb: number;
    minShapeHa: number;
    minCompactness: number;
    waterAfterMndwi: number;
    highBrightnessPct: number;
  };
}

/** Commented defaults: weights sum to 100 (radar is redistributed when absent). */
export const MONITORING_MIN_PATCH_HA = 0.04;
export const MONITORING_CONFIDENCE_CAP_SMALL = 55;
export const MONITORING_CONFIDENCE_CAP_TINY = 40;

export const URBAN_SIGNATURE_DEFAULTS: UrbanSignatureConfig = {
  weights: {
    ndbiRise: 25,
    ndviDrop: 20,
    brightnessRise: 15,
    greynessRise: 5,
    shape: 10,
    radarRise: 15,
    seenTwice: 10,
  },
  penalties: {
    croplandSeason: 15,
    waterAfter: 40,
    shadow: 30,
    edge: 10,
  },
  thresholds: {
    ndbiRise: 0.1,
    ndviDrop: 0.15,
    brightnessRise: 0.2,
    greynessRise: 0.1,
    radarRiseDb: 2,
    minShapeHa: 0.1,
    minCompactness: 0.2,
    waterAfterMndwi: 0.07,
    highBrightnessPct: 15,
  },
};

export interface SignatureInput {
  dNdvi: number;
  dNdbi: number;
  dBsi: number;
  brightnessPct: number;
  greynessDelta: number;
  mndwiAfter: number;
  radarDb: number | null;
  patchHa: number;
  patchPixels: number;
  compactness: number;
  rectangularity: number;
  seenCount: number;
  croplandSeason: boolean;
  shadow: boolean;
  edge: boolean;
}

export interface SignatureFactor {
  key: string;
  label: string;
  contribution: number;
  max: number;
  value: number;
  unit: string;
  active: boolean;
}

export interface SignatureResult {
  score: number;
  subLabel:
    | "likely new built surface"
    | "possible new construction"
    | "bare surface or soil works"
    | "likely seasonal crop change"
    | "possible change";
  factors: SignatureFactor[];
  positiveTotal: number;
  penaltiesTotal: number;
}

function clamp01(value: number): number {
  return Math.max(0, Math.min(1, Number.isFinite(value) ? value : 0));
}

/** Weighted 0-100 score with penalty deductions. */
export function scoreUrbanSignature(
  input: SignatureInput,
  config: UrbanSignatureConfig = URBAN_SIGNATURE_DEFAULTS,
): SignatureResult {
  const { weights, thresholds } = config;
  const shapeOk = input.patchHa >= thresholds.minShapeHa;
  const shape = shapeOk
    ? clamp01(0.5 + 0.5 * clamp01(input.compactness / Math.max(thresholds.minCompactness, 1e-6)))
    : 0;

  const factors: SignatureFactor[] = [
    {
      key: "ndbiRise",
      label: "NDBI rise",
      contribution: clamp01(input.dNdbi / thresholds.ndbiRise) * weights.ndbiRise,
      max: weights.ndbiRise,
      value: input.dNdbi,
      unit: "",
      active: true,
    },
    {
      key: "ndviDrop",
      label: "NDVI drop",
      contribution: clamp01(-input.dNdvi / thresholds.ndviDrop) * weights.ndviDrop,
      max: weights.ndviDrop,
      value: input.dNdvi,
      unit: "",
      active: true,
    },
    {
      key: "brightness",
      label: "Brightness rise",
      contribution: clamp01(input.brightnessPct / 100 / thresholds.brightnessRise) * weights.brightnessRise,
      max: weights.brightnessRise,
      value: input.brightnessPct,
      unit: "%",
      active: true,
    },
    {
      key: "greyness",
      label: "Greyness rise",
      contribution: clamp01(input.greynessDelta / thresholds.greynessRise) * weights.greynessRise,
      max: weights.greynessRise,
      value: input.greynessDelta,
      unit: "",
      active: true,
    },
    {
      key: "shape",
      label: "Shape (compact, >= 0.1 ha)",
      contribution: shape * weights.shape,
      max: weights.shape,
      value: input.patchHa,
      unit: "ha",
      active: shapeOk,
    },
    {
      key: "radar",
      label: "Radar rise",
      contribution:
        input.radarDb !== null
          ? clamp01(input.radarDb / thresholds.radarRiseDb) * weights.radarRise
          : 0,
      max: weights.radarRise,
      value: input.radarDb ?? 0,
      unit: "dB",
      active: input.radarDb !== null,
    },
    {
      key: "seen",
      label: "Seen in 2+ checks",
      contribution: input.seenCount >= 2 ? weights.seenTwice : 0,
      max: weights.seenTwice,
      value: input.seenCount,
      unit: "checks",
      active: true,
    },
  ];

  // Missing radar weight is redistributed proportionally across active factors.
  if (input.radarDb === null) {
    const active = factors.filter((factor) => factor.active && factor.key !== "radar");
    const activeMax = active.reduce((sum, factor) => sum + factor.max, 0);
    if (activeMax > 0) {
      const scale = (activeMax + weights.radarRise) / activeMax;
      for (const factor of active) factor.contribution *= scale;
    }
  }

  const positiveTotal = Math.min(
    100,
    factors.reduce((sum, factor) => sum + (factor.active ? factor.contribution : 0), 0),
  );

  let penaltiesTotal = 0;
  if (input.croplandSeason) penaltiesTotal += config.penalties.croplandSeason;
  if (input.mndwiAfter >= thresholds.waterAfterMndwi) penaltiesTotal += config.penalties.waterAfter;
  if (input.shadow) penaltiesTotal += config.penalties.shadow;
  if (input.edge) penaltiesTotal += config.penalties.edge;

  const score = Math.round(Math.max(0, Math.min(100, positiveTotal - penaltiesTotal)));
  let subLabel: SignatureResult["subLabel"];
  if (input.croplandSeason) subLabel = "likely seasonal crop change";
  else if (score >= 70) subLabel = "likely new built surface";
  else if (score >= 45) subLabel = "possible new construction";
  else if (input.brightnessPct >= thresholds.highBrightnessPct) subLabel = "bare surface or soil works";
  else subLabel = "possible change";

  return { score, subLabel, factors, positiveTotal, penaltiesTotal };
}

/** Median helper (ignores NaN/undefined). */
export function median(values: readonly number[]): number {
  const valid = values.filter((value) => Number.isFinite(value)).sort((a, b) => a - b);
  if (valid.length === 0) return 0;
  const mid = Math.floor(valid.length / 2);
  return valid.length % 2 === 0 ? (valid[mid - 1] + valid[mid]) / 2 : valid[mid];
}

export interface Bands {
  b02: Float32Array;
  b03: Float32Array;
  b04: Float32Array;
  b08: Float32Array;
  b11: Float32Array;
  b12?: Float32Array;
}

function pixelIndicesFrom(values: readonly number[]): {
  brightness: number;
  ndvi: number;
  ndbi: number;
  bsi: number;
  mndwi: number;
  saturation: number;
} {
  const b2 = values[0];
  const b3 = values[1];
  const b4 = values[2];
  const b8 = values[3];
  const b11 = values[4];
  const b12 = values[5];
  const brightness = (b2 + b3 + b4) / 3;
  const ndvi = (b8 - b4) / Math.max(b8 + b4, 1e-6);
  const ndbi = (b11 - b8) / Math.max(b11 + b8, 1e-6);
  const bsi = (b11 + b4 - (b8 + b2)) / Math.max(b11 + b4 + b8 + b2, 1e-6);
  const mndwi = (b3 - b11) / Math.max(b3 + b11, 1e-6);
  const max = Math.max(b2, b3, b4);
  const min = Math.min(b2, b3, b4);
  const saturation = max > 1e-6 ? 1 - min / max : 0;
  void b12;
  return { brightness, ndvi, ndbi, bsi, mndwi, saturation };
}

/** Per-patch medians from before/after reflectance cubes. */
export function patchSignatureMetrics(args: {
  before: Bands;
  after: Bands;
  pixels: readonly number[];
  patchHa: number;
  compactness: number;
  rectangularity: number;
  radarDb: number | null;
  seenCount: number;
  croplandSeason: boolean;
  shadow: boolean;
  edge: boolean;
}): SignatureInput {
  const sample = (bands: Bands, index: number) =>
    pixelIndicesFrom([
      bands.b02[index],
      bands.b03[index],
      bands.b04[index],
      bands.b08[index],
      bands.b11[index],
      bands.b12?.[index] ?? Number.NaN,
    ]);
  const beforeSamples = args.pixels.map((index) => sample(args.before, index));
  const afterSamples = args.pixels.map((index) => sample(args.after, index));
  const bh = median(beforeSamples.map((sample) => sample.brightness));
  const ah = median(afterSamples.map((sample) => sample.brightness));
  const dNdvi = median(afterSamples.map((s) => s.ndvi)) - median(beforeSamples.map((s) => s.ndvi));
  const dNdbi = median(afterSamples.map((s) => s.ndbi)) - median(beforeSamples.map((s) => s.ndbi));
  const dBsi = median(afterSamples.map((s) => s.bsi)) - median(beforeSamples.map((s) => s.bsi));
  const greyBefore = 1 - median(beforeSamples.map((s) => s.saturation));
  const greyAfter = 1 - median(afterSamples.map((s) => s.saturation));
  return {
    dNdvi,
    dNdbi,
    dBsi,
    brightnessPct: bh > 1e-6 ? ((ah - bh) / bh) * 100 : 0,
    greynessDelta: greyAfter - greyBefore,
    mndwiAfter: median(afterSamples.map((s) => s.mndwi)),
    radarDb: args.radarDb,
    patchHa: args.patchHa,
    patchPixels: args.pixels.length,
    compactness: args.compactness,
    rectangularity: args.rectangularity,
    seenCount: args.seenCount,
    croplandSeason: args.croplandSeason,
    shadow: args.shadow,
    edge: args.edge,
  };
}
