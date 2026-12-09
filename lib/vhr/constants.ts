export const VHR_BUCKET = "vhr-uploads";
export const VHR_MAX_BYTES = 50 * 1024 * 1024;
export const VHR_MAX_IMAGES_PER_AREA = 12;
export const VHR_UPLOADS_PER_DAY = 20;
export const VHR_COMPARISONS_PER_DAY = 10;
export const VHR_MAX_MEGAPIXELS = 36_000_000;
export const VHR_DEADLINE_MS = 240_000;
export const VHR_MIN_PATCH_FLOOR = 16;
export const VHR_BUFFER_M = 50;

export type VhrBandOrder = "RGB" | "RGBN" | "GRAY";
export type VhrSensitivity = "low" | "medium" | "high";

export interface VhrSettings {
  sensitivity: VhrSensitivity;
  minPatchPixels: number;
  classes: string[];
  maxShiftPixels: number;
}

export const DEFAULT_VHR_SETTINGS: VhrSettings = {
  sensitivity: "medium",
  minPatchPixels: 16,
  classes: ["builtup_increase", "veg_loss", "veg_gain"],
  maxShiftPixels: 3,
};

export const VHR_PRESET_MULTIPLIER: Record<VhrSensitivity, number> = {
  low: 1.5,
  medium: 1,
  high: 0.7,
};

export const VHR_THRESHOLD_FLOORS = {
  exg: 0.04,
  brightness: 0.05,
  greyness: 0.05,
  texture: 0.02,
  edge: 0.03,
} as const;

export function bandOrderFromCount(count: number): VhrBandOrder {
  if (count === 1) return "GRAY";
  if (count === 4) return "RGBN";
  return "RGB";
}
