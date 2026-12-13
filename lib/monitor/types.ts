/** Shared row/contract types for urban change monitoring (matches the
 *  monitoring_schema.sql tables provisioned in Supabase). */

import type { PresetDb } from "./constants";

export type MonitorRunStatus = "running" | "succeeded" | "failed" | "skipped";
export type MonitorTrigger = "cron" | "manual";
export type MonitorEventStatus = "new" | "confirmed" | "field_check" | "false_positive" | "resolved";
export type ConfidenceTier = "high" | "medium" | "low";

export interface MonitorSettings {
  id: number;
  monitoring_enabled: boolean;
  admin_digest_enabled: boolean;
  authority_alerts_enabled: boolean;
  digest_min_confidence: number;
  digest_immediate_confidence: number;
  digest_max_events: number;
  require_persistence: boolean;
  last_cron_at: string | null;
  last_cron_status: "ok" | "partial" | "error" | null;
  updated_at: string;
}

export interface WatchArea {
  id: string;
  name: string;
  description: string | null;
  geometry: GeoJSON.Polygon;
  area_km2: number | null;
  min_lng: number;
  min_lat: number;
  max_lng: number;
  max_lat: number;
  district: string | null;
  tehsil: string | null;
  /** Semantic class keys, e.g. builtup_increase / veg_loss. */
  classes: string[];
  enabled: boolean;
  cadence_days: number;
  baseline_days: number;
  preset: PresetDb;
  min_patch_ha: number;
  next_run_at: string;
  last_run_at: string | null;
  last_scene_date: string | null;
  running_since: string | null;
  consecutive_failures: number;
  /** Per-area detection overrides (jsonb; defaults when missing). */
  detection_settings?: Record<string, unknown> | null;
  kind?: "watch" | "analysis";
  analysis_group?: string | null;
  source_label?: string | null;
  created_by: string | null;
  created_at: string;
  updated_at: string;
}

/** Free-form run bookkeeping stored in monitor_runs.stats. */
export interface RunStats {
  renders_used?: number;
  notified?: number;
  skip_reason?: string;
  [key: string]: unknown;
}

export interface MonitorRun {
  id: string;
  area_id: string;
  status: MonitorRunStatus;
  stage: string | null;
  trigger: MonitorTrigger;
  started_at: string;
  finished_at: string | null;
  date_a: string | null;
  date_b: string | null;
  scene_info: Record<string, unknown> | null;
  analysed_pct: number | null;
  events_new: number;
  events_seen: number;
  pu_estimate: number | null;
  stats: RunStats | null;
  error: string | null;
  created_at: string;
}

export interface ChangeEventRow {
  id: string;
  area_id: string;
  first_run_id: string | null;
  last_run_id: string | null;
  /** Semantic class key (builtup_increase, veg_loss, ...). */
  class: string;
  sub_label: string | null;
  geometry: GeoJSON.Geometry;
  centroid_lng: number;
  centroid_lat: number;
  area_ha: number | null;
  peak_area_ha: number | null;
  confidence: number | null;
  tier: ConfidenceTier | null;
  /** Extra flags: authority_requested lives here (no dedicated column). */
  evidence: Record<string, unknown> | null;
  observations: number;
  persisted: boolean;
  status: MonitorEventStatus;
  notes: string | null;
  reviewed_by: string | null;
  reviewed_at: string | null;
  first_date: string | null;
  last_date: string | null;
  first_detected_at: string;
  last_seen_at: string | null;
  admin_notified_at: string | null;
  authority_notified_at: string | null;
  before_path: string | null;
  after_path: string | null;
  created_at: string;
  updated_at: string;
  source?: "sentinel2" | "vhr";
  comparison_id?: string | null;
}

export interface EventObservation {
  id: string;
  event_id: string;
  run_id: string | null;
  scene_date: string | null;
  area_ha: number | null;
  confidence: number | null;
  created_at: string;
}

export interface AlertRecipient {
  id: string;
  area_id: string | null;
  name: string;
  organisation: string | null;
  email: string;
  /** "admin" or "authority". */
  role: string;
  active: boolean;
  created_at: string;
}

export interface AlertLogRow {
  id: string;
  area_id: string | null;
  run_id: string | null;
  kind: string;
  recipient_hash: string;
  event_ids: string[];
  status: string;
  created_at: string;
}

/** One candidate patch extracted from an analysis run. */
export interface EventCandidate {
  classKey: string;
  confidence: number | null;
  tier: ConfidenceTier | null;
  geometry: GeoJSON.Geometry;
  centroid: [number, number];
  bbox: [number, number, number, number];
  areaHa: number;
}

export interface MonitorAreaResult {
  runId: string;
  areaId: string;
  status: MonitorRunStatus;
  skipReason: string | null;
  newEvents: number;
  seenEvents: number;
  notified: number;
  rendersUsed: number;
  error?: string;
  stage?: string;
}

export interface CronSummary {
  ok: boolean;
  status: "ok" | "partial" | "error";
  areas: number;
  succeeded: number;
  failed: number;
  skipped: number;
  durationMs: number;
  /** Set when the whole invocation failed before looping (config/storage). */
  reason?: string;
}
