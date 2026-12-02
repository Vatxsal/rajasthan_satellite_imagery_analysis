/**
 * Pure monitoring logic: scene/baseline selection, retry backoff, time budget,
 * event de-duplication and digest selection. Kept free of Supabase/network so
 * the node test runner exercises exactly what the cron job runs.
 */

import { area as turfArea, booleanIntersects, intersect } from "@turf/turf";
import type { CatalogHit } from "@/lib/cdse/catalog";
import { CLASS, classLabel } from "@/lib/analysis/config";
import type {
  ChangeEventRow,
  ConfidenceTier,
  EventCandidate,
  MonitorSettings,
} from "./types";

export const MONITOR_CLOUD_MAX = 20;
export const MONITOR_BASELINE_TOLERANCE_DAYS = 10;
export const MONITOR_MIN_VALID_PCT = 70;
export const MONITOR_DUPLICATE_IOU = 0.4;
export const MONITOR_DUPLICATE_CENTROID_M = 30;
export const MONITOR_MAX_NEW_EVIDENCE = 10;
export const MONITOR_MAX_FAILURES = 5;
export const MONITOR_SKIP_RECHECK_HOURS = 48;
export const MONITOR_LEASE_MINUTES = 15;

const DAY_MS = 86_400_000;

/** Semantic class keys stored on watch_areas.classes / change_events.class. */
export const MONITOR_CLASS_KEYS = [
  "builtup_increase",
  "veg_loss",
  "veg_gain",
  "water_gain",
  "water_loss",
] as const;

export type MonitorClassKey = (typeof MONITOR_CLASS_KEYS)[number];

const CODE_BY_CLASS_KEY: Record<string, number> = {
  builtup_increase: CLASS.bareBuilt,
  veg_loss: CLASS.vegLoss,
  veg_gain: CLASS.vegGain,
  water_gain: CLASS.waterGain,
  water_loss: CLASS.waterLoss,
};

/** Engine class code -> monitoring class key. */
export function classKeyForCode(code: number): string | null {
  switch (code) {
    case CLASS.bareBuilt:
      return "builtup_increase";
    case CLASS.vegLoss:
      return "veg_loss";
    case CLASS.vegGain:
      return "veg_gain";
    case CLASS.waterGain:
      return "water_gain";
    case CLASS.waterLoss:
      return "water_loss";
    default:
      return null;
  }
}

/** Monitoring class keys -> engine class codes (unknown keys ignored). */
export function codesForClassKeys(keys: readonly string[]): number[] {
  return keys
    .map((key) => CODE_BY_CLASS_KEY[key])
    .filter((code): code is number => typeof code === "number");
}

/** Plain-language copy used in the dashboard and digests. */
export function plainClassKey(key: string): string {
  switch (key) {
    case "builtup_increase":
      return "Possible new built-up area";
    case "veg_loss":
      return "Vegetation loss";
    case "veg_gain":
      return "Vegetation gain";
    case "water_gain":
      return "Water gain";
    case "water_loss":
      return "Water loss";
    default:
      return key.replace(/_/g, " ").replace(/^./, (char) => char.toUpperCase());
  }
}

/** Plain-language class copy for an engine class code. */
export function plainClass(code: number): string {
  const key = classKeyForCode(code);
  return key ? plainClassKey(key) : classLabel(code);
}

/** ISO date (YYYY-MM-DD) of an instant. */
export function isoDate(value: Date | string | number): string {
  const date = value instanceof Date ? value : new Date(value);
  return date.toISOString().slice(0, 10);
}

/** UTC day key used by alert caps and render budgets. */
export function utcDay(value: Date | string | number): string {
  return isoDate(value);
}

export function addDays(iso: string, days: number): string {
  return isoDate(Date.parse(`${iso}T00:00:00Z`) + days * DAY_MS);
}

/** Whole days between two YYYY-MM-DD dates (b - a). */
export function dayDiff(a: string, b: string): number {
  return Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / DAY_MS);
}

/** Latest scene at or below the cloud limit; null when none is newer than `lastDate`. */
export function latestScene(
  hits: readonly CatalogHit[],
  lastDate: string | null,
): CatalogHit | null {
  const clear = hits.filter((hit) => hit.cloudCover <= MONITOR_CLOUD_MAX);
  if (clear.length === 0) return null;
  const latest = clear.reduce((best, hit) => (hit.date > best.date ? hit : best));
  if (lastDate && latest.date <= lastDate) return null;
  return latest;
}

/**
 * Clear scene closest to `dateB - baselineDays`, within ±10 days, strictly
 * before date B. Returns null when the catalogue has no usable baseline.
 */
export function selectBaseline(
  hits: readonly CatalogHit[],
  dateB: string,
  baselineDays: number,
): CatalogHit | null {
  const target = addDays(dateB, -baselineDays);
  const candidates = hits.filter(
    (hit) =>
      hit.cloudCover <= MONITOR_CLOUD_MAX &&
      hit.date < dateB &&
      Math.abs(dayDiff(target, hit.date)) <= MONITOR_BASELINE_TOLERANCE_DAYS,
  );
  if (candidates.length === 0) return null;
  return candidates.reduce((best, hit) =>
    Math.abs(dayDiff(target, hit.date)) < Math.abs(dayDiff(target, best.date)) ? hit : best,
  );
}

/** Success schedule: cadence days plus up to 12 h of jitter. */
export function nextSuccessAt(
  now: Date,
  cadenceDays: number,
  random: () => number = Math.random,
): string {
  const jitterMs = Math.floor(random() * 12 * 3_600_000);
  return new Date(now.getTime() + cadenceDays * DAY_MS + jitterMs).toISOString();
}

/** Failure backoff: min(2^failures hours, 48 h). `failures` is the NEW count. */
export function nextRetryAt(now: Date, failures: number): string {
  const hours = Math.min(2 ** Math.max(failures, 1), 48);
  return new Date(now.getTime() + hours * 3_600_000).toISOString();
}

/** Skip re-check: 2 days for scene/baseline/coverage, tomorrow for budget. */
export function nextSkipAt(now: Date, reason: string): string {
  const days = reason === "BUDGET" ? 1 : 2;
  return new Date(now.getTime() + days * DAY_MS).toISOString();
}

export function shouldSkipCoverage(validPct: number): boolean {
  return !(validPct >= MONITOR_MIN_VALID_PCT);
}

/** True when the invocation should stop before starting another area. */
export function timeBudgetExhausted(
  startedAtMs: number,
  budgetSeconds: number,
  nowMs: number = Date.now(),
  reserveMs = 15_000,
): boolean {
  return nowMs - startedAtMs >= Math.max(0, budgetSeconds * 1000 - reserveMs);
}

/** Typed geometry area in hectares. */
export function geometryAreaHa(geometry: GeoJSON.Geometry): number {
  return turfArea({ type: "Feature", properties: {}, geometry }) / 10_000;
}

function polygonIoU(a: GeoJSON.Geometry, b: GeoJSON.Geometry): number {
  try {
    if (!booleanIntersects(a as never, b as never)) return 0;
    const intersection = intersect(a as never, b as never);
    if (!intersection) return 0;
    const inter = turfArea(intersection);
    const union = turfArea(a as never) + turfArea(b as never) - inter;
    return union > 0 ? inter / union : 0;
  } catch {
    return 0;
  }
}

/** Centroid distance in metres (haversine, small distances fine). */
export function centroidDistanceM(
  a: [number, number],
  b: [number, number],
): number {
  const rad = Math.PI / 180;
  const dLat = (b[1] - a[1]) * rad;
  const dLon = (b[0] - a[0]) * rad;
  const lat = ((a[1] + b[1]) / 2) * rad;
  const x = dLon * Math.cos(lat);
  const y = dLat;
  return Math.sqrt(x * x + y * y) * 6_371_000;
}

/** Existing event matched by geometry (IoU or centroid + overlap). */
export function findDuplicate(
  candidate: Pick<EventCandidate, "geometry" | "centroid">,
  existing: readonly { geometry: GeoJSON.Geometry; centroid: [number, number] }[],
): number | null {
  for (let i = 0; i < existing.length; i += 1) {
    const other = existing[i];
    const iou = polygonIoU(candidate.geometry, other.geometry);
    if (iou >= MONITOR_DUPLICATE_IOU) return i;
    if (
      centroidDistanceM(candidate.centroid, other.centroid) <= MONITOR_DUPLICATE_CENTROID_M &&
      booleanIntersects(candidate.geometry as never, other.geometry as never)
    ) {
      return i;
    }
  }
  return null;
}

/** Per-class min confidence (events without a numeric confidence never qualify). */
export function tierRank(tier: ConfidenceTier | null): number {
  return tier === "high" ? 3 : tier === "medium" ? 2 : tier === "low" ? 1 : 0;
}

export interface DigestEvent {
  id: string;
  areaName: string;
  classCode: number;
  classLabel: string;
  subLabel: string | null;
  status: string;
  confidence: number | null;
  confidenceTier: ConfidenceTier | null;
  areaHa: number | null;
  centroid: [number, number];
  persisted: boolean;
  firstDate: string | null;
  lastDate: string | null;
  beforePath: string | null;
  afterPath: string | null;
}

/**
 * Admin digest selection (Phase 3 rules): unnotified, status new, above the
 * minimum confidence, and either persisted or immediately strong (or
 * persistence not required). Strongest first, then largest, capped.
 */
export function selectDigestEvents<
  T extends Pick<
    ChangeEventRow,
    | "id"
    | "admin_notified_at"
    | "status"
    | "confidence"
    | "tier"
    | "persisted"
    | "area_ha"
  >,
>(events: readonly T[], settings: MonitorSettings): T[] {
  return events
    .filter((event) => {
      if (event.admin_notified_at) return false;
      if (event.status !== "new") return false;
      const confidence = event.confidence ?? 0;
      if (confidence < settings.digest_min_confidence) return false;
      const strongNow = confidence >= settings.digest_immediate_confidence;
      return event.persisted || strongNow || !settings.require_persistence;
    })
    .sort(
      (a, b) =>
        (b.confidence ?? 0) - (a.confidence ?? 0) || (b.area_ha ?? 0) - (a.area_ha ?? 0),
    )
    .slice(0, Math.max(1, settings.digest_max_events));
}

/** True when another digest email may be sent today. */
export function emailCapAllows(sentToday: number, cap: number): boolean {
  return cap > 0 && sentToday < cap;
}

/** Render budget pre-flight (monitoring keeps its own daily ceiling). */
export function rendersWithinBudget(
  usedToday: number,
  planned: number,
  cap: number,
): boolean {
  return cap <= 0 ? false : usedToday + planned <= cap;
}

/** Short, safe failure text for monitor_runs.error (no tokens, no addresses). */
export function sanitizeErrorMessage(error: unknown): string {
  const raw =
    error instanceof Error ? error.message : typeof error === "string" ? error : "Unknown error";
  return raw
    .replace(/\bBearer\s+[A-Za-z0-9._~+/=-]+/gi, "Bearer <redacted>")
    .replace(/\bapikey=[^\s&]+/gi, "apikey=<redacted>")
    .replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, "<address>")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 300);
}
