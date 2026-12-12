/**
 * Single source of truth for every monitoring enum shared by the UI, zod
 * validation and the repository. The database stores presets with an
 * underscore (`very_high`); the engine/UI spell it `veryhigh`.
 */

export const PRESET_DB_VALUES = ["low", "medium", "high", "very_high", "auto"] as const;
export const PRESET_UI_VALUES = ["low", "medium", "high", "veryhigh", "auto"] as const;

export type PresetDb = (typeof PRESET_DB_VALUES)[number];
export type PresetUi = (typeof PRESET_UI_VALUES)[number];

export function toDbPreset(value: string | null | undefined): PresetDb | null {
  const key = value?.trim().toLowerCase().replace(/-/g, "_");
  if (!key) return null;
  if (key === "veryhigh") return "very_high";
  return (PRESET_DB_VALUES as readonly string[]).includes(key) ? (key as PresetDb) : null;
}

export function toUiPreset(value: string | null | undefined): PresetUi | null {
  const db = toDbPreset(value);
  if (!db) return null;
  return db === "very_high" ? "veryhigh" : (db as PresetUi);
}

export const MONITOR_CLASS_KEYS = [
  "builtup_increase",
  "veg_loss",
  "veg_gain",
  "water_gain",
  "water_loss",
  "road_candidate",
] as const;

export type MonitorClassKey = (typeof MONITOR_CLASS_KEYS)[number];

export const EVENT_STATUSES = [
  "new",
  "confirmed",
  "field_check",
  "false_positive",
  "resolved",
] as const;

export const RUN_STATUSES = ["running", "succeeded", "failed", "skipped"] as const;

export const RUN_TRIGGERS = ["cron", "manual"] as const;

export const RECIPIENT_ROLES = ["admin", "authority"] as const;

export const CONFIDENCE_TIERS = ["high", "medium", "low"] as const;

/** Field limits shared by zod, the dialogs and the migration comments. */
export const MONITOR_LIMITS = {
  nameMax: 100,
  descriptionMax: 500,
  cadenceMin: 3,
  cadenceMax: 90,
  baselineMin: 14,
  baselineMax: 365,
  minPatchMin: 0.05,
  minPatchMax: 100,
  maxAreaKm2: 100,
  maxBboxKm: 25,
} as const;

export const MONITOR_LEASE_MINUTES = 15;

export function leaseCutoff(now: Date, minutes = MONITOR_LEASE_MINUTES): string {
  return new Date(now.getTime() - minutes * 60_000).toISOString();
}

export function isLeaseActive(
  runningSince: string | null | undefined,
  now: Date = new Date(),
  minutes = MONITOR_LEASE_MINUTES,
): boolean {
  if (!runningSince) return false;
  const since = Date.parse(runningSince);
  if (Number.isNaN(since)) return false;
  return since > now.getTime() - minutes * 60_000;
}

export function leaseRemainingMinutes(
  runningSince: string | null | undefined,
  now: Date = new Date(),
  minutes = MONITOR_LEASE_MINUTES,
): number {
  if (!runningSince) return 0;
  const since = Date.parse(runningSince);
  if (Number.isNaN(since)) return 0;
  return Math.max(0, Math.ceil((since + minutes * 60_000 - now.getTime()) / 60_000));
}

export const PRESET_LABELS: Record<PresetUi, string> = {
  low: "Low",
  medium: "Medium",
  high: "High",
  veryhigh: "Very high",
  auto: "Auto",
};

export const EVENT_STATUS_LABELS: Record<(typeof EVENT_STATUSES)[number], string> = {
  new: "New",
  confirmed: "Confirmed",
  field_check: "Needs field check",
  false_positive: "False positive",
  resolved: "Resolved",
};

export const CLASS_LABELS: Record<MonitorClassKey, string> = {
  builtup_increase: "Possible new construction",
  veg_loss: "Vegetation loss",
  veg_gain: "Vegetation gain",
  water_gain: "Water gain",
  water_loss: "Water loss",
  road_candidate: "Possible new road",
};
