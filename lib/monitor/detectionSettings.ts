/** Per-watch-area detection overrides (watch_areas.detection_settings jsonb). */

import { z } from "zod";
import { URBAN_SIGNATURE_DEFAULTS, type SignatureWeights } from "@/lib/analysis/urbanSignature";

const weightSchema = z.object({
  ndbiRise: z.number().min(0).max(100),
  ndviDrop: z.number().min(0).max(100),
  brightnessRise: z.number().min(0).max(100),
  greynessRise: z.number().min(0).max(100),
  shape: z.number().min(0).max(100),
  radarRise: z.number().min(0).max(100),
  seenTwice: z.number().min(0).max(100),
});

export const detectionSettingsSchema = z
  .object({
    dNdbi: z.number().min(0.03).max(0.3).optional(),
    dNdviMax: z.number().min(-0.3).max(0).optional(),
    maxMndwi: z.number().min(-0.2).max(0.3).optional(),
    minBrightnessRise: z.number().min(0).max(1).optional(),
    maxCloud: z.number().int().min(5).max(40).default(20),
    minValidPct: z.number().min(50).max(95).default(70),
    minConfidence: z.number().int().min(0).max(100).default(0),
    minEventHa: z.number().min(0.01).max(100).default(0.01),
    requirePersistence: z.boolean().default(false),
    weights: weightSchema.partial().optional(),
    roadPreset: z.enum(["conservative", "balanced", "sensitive"]).default("balanced"),
    roadMinLengthM: z.number().min(150).max(1000).default(250),
    roadMinWidthM: z.number().min(4).max(30).default(8),
    roadMaxWidthM: z.number().min(20).max(100).default(60),
    roadMinElongation: z.number().min(2).max(20).default(5),
    roadMinStraightness: z.number().min(0.3).max(1).default(0.6),
    roadMaxJunctionsPer500m: z.number().min(0).max(10).default(3),
  })
  .strict();

export type DetectionSettings = z.infer<typeof detectionSettingsSchema>;

export const DEFAULT_DETECTION_SETTINGS: DetectionSettings = {
  maxCloud: 20,
  minValidPct: 70,
  minConfidence: 0,
  minEventHa: 0.01,
  requirePersistence: false,
  roadPreset: "balanced",
  roadMinLengthM: 250,
  roadMinWidthM: 8,
  roadMaxWidthM: 60,
  roadMinElongation: 5,
  roadMinStraightness: 0.6,
  roadMaxJunctionsPer500m: 3,
  weights: {},
};

export type DetectionPreset = "conservative" | "balanced" | "sensitive";

export function presetDetectionSettings(preset: DetectionPreset): DetectionSettings {
  if (preset === "conservative") {
    return {
      ...DEFAULT_DETECTION_SETTINGS,
      dNdbi: 0.15,
      dNdviMax: -0.08,
      maxMndwi: 0.05,
      minBrightnessRise: 0.12,
      maxCloud: 10,
      minValidPct: 80,
      minConfidence: 55,
      minEventHa: 0.25,
      weights: { ...URBAN_SIGNATURE_DEFAULTS.weights, radarRise: 20, seenTwice: 15 },
    };
  }
  if (preset === "sensitive") {
    return {
      ...DEFAULT_DETECTION_SETTINGS,
      dNdbi: 0.06,
      dNdviMax: -0.03,
      maxMndwi: 0.15,
      minBrightnessRise: 0.04,
      maxCloud: 30,
      minValidPct: 60,
      minConfidence: 0,
      minEventHa: 0.05,
      weights: { ...URBAN_SIGNATURE_DEFAULTS.weights, ndbiRise: 20, ndviDrop: 15 },
    };
  }
  return { ...DEFAULT_DETECTION_SETTINGS, weights: { ...URBAN_SIGNATURE_DEFAULTS.weights } };
}

/** Merge stored jsonb with defaults; malformed values fall back safely. */
export function resolveDetectionSettings(value: unknown): DetectionSettings {
  const parsed = detectionSettingsSchema.safeParse(value ?? {});
  const partial: Partial<DetectionSettings> = parsed.success ? parsed.data : {};
  return {
    ...DEFAULT_DETECTION_SETTINGS,
    ...partial,
    weights: { ...URBAN_SIGNATURE_DEFAULTS.weights, ...(partial.weights ?? {}) },
  };
}

export function changedDetectionKeys(
  settings: DetectionSettings,
  defaults: DetectionSettings = resolveDetectionSettings({}),
): string[] {
  const keys: string[] = [];
  for (const key of Object.keys(settings) as Array<keyof DetectionSettings>) {
    if (key === "weights") {
      const weights = settings.weights ?? {};
      for (const [weight, value] of Object.entries(weights)) {
        const base = (defaults.weights as SignatureWeights)[weight as keyof SignatureWeights];
        if (value !== base) keys.push(`weights.${weight}`);
      }
      continue;
    }
    if (settings[key] !== defaults[key]) keys.push(key);
  }
  return keys;
}

export function isCustomDetection(settings: DetectionSettings): boolean {
  return changedDetectionKeys(settings).length > 0;
}
