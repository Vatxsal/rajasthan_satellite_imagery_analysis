import "./alias-hook";

import assert from "node:assert/strict";
import test from "node:test";
import { verifyCronAuthorization, timingSafeStringEqual } from "../lib/monitor/auth";
import {
  emailCapAllows,
  findDuplicate,
  latestScene,
  nextRetryAt,
  selectBaseline,
  selectDigestEvents,
  shouldSkipCoverage,
  timeBudgetExhausted,
} from "../lib/monitor/plan";
import { candidatesFromArtifact } from "../lib/monitor/engine";
import { writeAreaEvents } from "../lib/monitor/eventsBatch";
import { generateEventEvidence } from "../lib/monitor/evidenceService";
import { isLeaseActive, leaseRemainingMinutes } from "../lib/monitor/constants";
import {
  adminRepairPlan,
  ensureAdminRecipient,
  maskEmail,
  recipientConflict,
} from "../lib/monitor/recipients";
import {
  MonitorTimeoutError,
  cleanupStaleWork,
  processPendingWork,
  releaseAreaLock,
  runMonitorArea,
  runMonitorBatch,
  type MonitorDeps,
} from "../lib/monitor/run";
import { createMonitorStore, mapPostgrestError, type MonitorStore } from "../lib/monitor/store";
import type {
  AlertLogRow,
  AlertRecipient,
  ChangeEventRow,
  EventObservation,
  MonitorRun,
  MonitorSettings,
  WatchArea,
} from "../lib/monitor/types";
import type { CatalogHit } from "../lib/cdse/catalog";
import type { ServerEnv } from "../lib/env";
import { renderMonitoringEmail } from "../lib/email/template/monitoring";
import { sendAdminDigest } from "../lib/monitor/emails";

/** In-memory MonitorStore for the cron-flow tests (no network). */
class MemoryStore implements MonitorStore {
  settings: MonitorSettings = {
    id: 1,
    monitoring_enabled: true,
    admin_digest_enabled: true,
    authority_alerts_enabled: false,
    digest_min_confidence: 60,
    digest_immediate_confidence: 80,
    digest_max_events: 10,
    require_persistence: true,
    last_cron_at: null,
    last_cron_status: null,
    updated_at: new Date().toISOString(),
  };
  areas: WatchArea[] = [];
  runs: MonitorRun[] = [];
  events: ChangeEventRow[] = [];
  observations: EventObservation[] = [];
  recipients: AlertRecipient[] = [];
  alerts: AlertLogRow[] = [];
  released: string[] = [];
  rendersTodayValue = 0;
  alertsTodayValue = 0;
  claimBefore = "2026-06-01T00:00:00Z";
  failureNotices = new Set<string>();
  bulkDelayMs = 0;
  bulkCalls: string[] = [];
  failObservationUpsert = false;
  afterBulk?: () => void;
  cron: Array<{ status: string; at: string }> = [];
  private seq = 1;

  private id(prefix: string): string {
    this.seq += 1;
    return `${prefix}-${this.seq}`;
  }

  async getSettings() {
    return this.settings;
  }
  async updateSettings(patch: Partial<MonitorSettings>) {
    this.settings = { ...this.settings, ...patch };
    return this.settings;
  }
  async recordCron(status: "ok" | "partial" | "error", at: string) {
    this.cron.push({ status, at });
    this.settings.last_cron_at = at;
    this.settings.last_cron_status = status;
  }
  async claimAreas(limit: number) {
    const claimed = this.areas
      .filter(
        (a) =>
          a.enabled &&
          !isLeaseActive(a.running_since) &&
          Date.parse(a.next_run_at) <= Date.parse(this.claimBefore),
      )
      .slice(0, limit);
    for (const area of claimed) area.running_since = new Date().toISOString();
    return claimed.map((area) => ({ ...area }));
  }
  async releaseArea(id: string) {
    this.released.push(id);
    const area = this.areas.find((a) => a.id === id);
    if (area) area.running_since = null;
  }
  async acquireLease(id: string, now: Date) {
    const area = this.areas.find((a) => a.id === id);
    if (!area) return false;
    if (isLeaseActive(area.running_since, now)) return false;
    area.running_since = now.toISOString();
    return true;
  }
  async leaseArea(id: string) {
    return this.acquireLease(id, new Date());
  }
  async cleanupStale(now: Date, leaseMinutes: number) {
    const cutoff = now.getTime() - leaseMinutes * 60_000;
    let runs = 0;
    let areas = 0;
    for (const run of this.runs) {
      if (run.status === "running" && Date.parse(run.started_at) < cutoff) {
        run.status = "failed";
        run.error = "Interrupted or timed out";
        run.finished_at = now.toISOString();
        runs += 1;
      }
    }
    for (const area of this.areas) {
      if (area.running_since && Date.parse(area.running_since) < cutoff) {
        area.running_since = null;
        areas += 1;
      }
    }
    return { runs, areas };
  }
  async markAreaRunsFailed(areaId: string, message: string) {
    for (const run of this.runs) {
      if (run.area_id === areaId && run.status === "running") {
        run.status = "failed";
        run.error = message;
        run.finished_at = new Date().toISOString();
      }
    }
  }
  async getArea(id: string) {
    return this.areas.find((a) => a.id === id) ?? null;
  }
  async listAreas() {
    return this.areas;
  }
  async createArea(input: Partial<WatchArea>) {
    const area = { id: this.id("area"), ...input } as WatchArea;
    this.areas.push(area);
    return area;
  }
  async updateArea(id: string, patch: Partial<WatchArea>) {
    const area = this.areas.find((a) => a.id === id);
    if (!area) return null;
    Object.assign(area, patch);
    return area;
  }
  async deleteArea(id: string) {
    this.areas = this.areas.filter((a) => a.id !== id);
  }
  async countDueAreas() {
    return this.areas.filter((a) => a.enabled).length;
  }
  async createRun(areaId: string, trigger: "cron" | "manual", stage: string) {
    const run: MonitorRun = {
      id: this.id("run"),
      area_id: areaId,
      status: "running",
      trigger,
      stage,
      started_at: new Date().toISOString(),
      finished_at: null,
      date_a: null,
      date_b: null,
      scene_info: null,
      analysed_pct: null,
      events_new: 0,
      events_seen: 0,
      pu_estimate: null,
      stats: {},
      error: null,
      created_at: new Date().toISOString(),
    };
    this.runs.push(run);
    return run;
  }
  async updateRun(id: string, patch: Partial<MonitorRun>) {
    const run = this.runs.find((r) => r.id === id);
    if (run) Object.assign(run, patch);
  }
  async listRuns(areaId: string | null, limit: number) {
    return [...this.runs]
      .filter((r) => !areaId || r.area_id === areaId)
      .sort((a, b) => Date.parse(b.started_at) - Date.parse(a.started_at))
      .slice(0, limit);
  }
  async getRun(id: string) {
    return this.runs.find((r) => r.id === id) ?? null;
  }
  async rendersToday() {
    return this.rendersTodayValue;
  }
  async listAreaEvents(areaId: string) {
    return this.events.filter((e) => e.area_id === areaId).map((e) => ({ ...e }));
  }
  async listMatchableEvents(areaId: string) {
    return this.events.filter((e) => e.area_id === areaId).map((e) => ({ ...e }));
  }
  async listObservationsForEvents(eventIds: string[]) {
    const ids = new Set(eventIds);
    return this.observations.filter((o) => ids.has(o.event_id)).map((o) => ({ ...o }));
  }
  async bulkInsertEvents(rows: Array<Omit<ChangeEventRow, "id" | "created_at" | "updated_at" | "first_detected_at"> & { first_detected_at?: string }>) {
    this.bulkCalls.push("insertEvents");
    if (this.bulkDelayMs) await new Promise((r) => setTimeout(r, this.bulkDelayMs));
    this.afterBulk?.();
    const inserted = rows.map((input) => {
      const now = new Date().toISOString();
      const row: ChangeEventRow = {
        id: this.id("ev"),
        first_detected_at: input.first_detected_at ?? now,
        created_at: now,
        updated_at: now,
        ...input,
      };
      this.events.push(row);
      return { ...row };
    });
    return inserted;
  }
  async bulkUpdateEvents(updates: Array<{ id: string; patch: Partial<ChangeEventRow> }>) {
    this.bulkCalls.push("updateEvents");
    if (this.bulkDelayMs) await new Promise((r) => setTimeout(r, this.bulkDelayMs));
    this.afterBulk?.();
    for (const update of updates) {
      const row = this.events.find((e) => e.id === update.id);
      if (row) Object.assign(row, update.patch);
    }
  }
  async bulkUpsertObservations(rows: Array<Omit<EventObservation, "id" | "created_at"> & { created_at?: string }>) {
    this.bulkCalls.push("upsertObservations");
    if (this.bulkDelayMs) await new Promise((r) => setTimeout(r, this.bulkDelayMs));
    this.afterBulk?.();
    if (this.failObservationUpsert) {
      throw Object.assign(new Error("duplicate key value violates unique constraint"), {
        code: "23505",
      });
    }
    for (const input of rows) {
      const existing = this.observations.find(
        (o) => o.event_id === input.event_id && o.run_id === input.run_id,
      );
      if (existing) {
        Object.assign(existing, input);
      } else {
        this.observations.push({
          id: this.id("obs"),
          created_at: input.created_at ?? new Date().toISOString(),
          ...input,
        });
      }
    }
  }
  async deleteNonUrbanEngineEvents() {
    return 0;
  }

  async resetAreaResults(areaId: string) {
    const eventIds = new Set(this.events.filter((e) => e.area_id === areaId).map((e) => e.id));
    const events = eventIds.size;
    const runs = this.runs.filter((r) => r.area_id === areaId).length;
    this.events = this.events.filter((e) => e.area_id !== areaId);
    this.observations = this.observations.filter((o) => !eventIds.has(o.event_id));
    this.runs = this.runs.filter((r) => r.area_id !== areaId);
    const area = this.areas.find((a) => a.id === areaId);
    if (area) {
      area.last_scene_date = null;
      area.last_run_at = null;
    }
    return { events, runs };
  }
  async insertEvent(input: Partial<ChangeEventRow> & Pick<ChangeEventRow, "area_id" | "class" | "geometry" | "centroid_lng" | "centroid_lat" | "status">) {
    const now = new Date().toISOString();
    const row: ChangeEventRow = {
      id: this.id("ev"),
      area_id: input.area_id,
      first_run_id: input.first_run_id ?? null,
      last_run_id: input.last_run_id ?? null,
      class: input.class,
      sub_label: input.sub_label ?? null,
      geometry: input.geometry,
      centroid_lng: input.centroid_lng,
      centroid_lat: input.centroid_lat,
      area_ha: input.area_ha ?? 0,
      peak_area_ha: input.peak_area_ha ?? null,
      confidence: input.confidence ?? null,
      tier: input.tier ?? null,
      evidence: input.evidence ?? {},
      observations: input.observations ?? 1,
      persisted: input.persisted ?? false,
      status: input.status,
      notes: input.notes ?? null,
      reviewed_by: input.reviewed_by ?? null,
      reviewed_at: input.reviewed_at ?? null,
      first_date: input.first_date ?? null,
      last_date: input.last_date ?? null,
      first_detected_at: input.first_detected_at ?? now,
      last_seen_at: input.last_seen_at ?? now,
      admin_notified_at: input.admin_notified_at ?? null,
      authority_notified_at: input.authority_notified_at ?? null,
      before_path: input.before_path ?? null,
      after_path: input.after_path ?? null,
      created_at: now,
      updated_at: now,
    };
    this.events.push(row);
    return { ...row };
  }
  async updateEvent(id: string, patch: Partial<ChangeEventRow>) {
    const row = this.events.find((e) => e.id === id);
    if (row) Object.assign(row, patch);
  }
  async getEvent(id: string) {
    return this.events.find((e) => e.id === id) ?? null;
  }
  async queryEvents() {
    return { rows: this.events, total: this.events.length };
  }
  async addObservation(input: Omit<EventObservation, "id" | "created_at"> & { created_at?: string }) {
    this.observations.push({
      id: this.id("obs"),
      created_at: input.created_at ?? new Date().toISOString(),
      ...input,
    });
  }
  async listObservations(eventId: string) {
    return this.observations.filter((o) => o.event_id === eventId);
  }
  async listRecipients(role?: string, activeOnly?: boolean) {
    return this.recipients.filter(
      (r) => (!role || r.role === role) && (!activeOnly || r.active),
    );
  }
  async addRecipient(input: Partial<AlertRecipient> & Pick<AlertRecipient, "email" | "role">) {
    const row: AlertRecipient = {
      id: this.id("recipient"),
      area_id: input.area_id ?? null,
      name: input.name ?? input.email.split("@")[0],
      organisation: input.organisation ?? null,
      email: input.email,
      role: input.role,
      active: input.active ?? true,
      created_at: new Date().toISOString(),
    };
    this.recipients.push(row);
    return row;
  }
  async updateRecipient(id: string, patch: Partial<AlertRecipient>) {
    const row = this.recipients.find((r) => r.id === id);
    if (row) Object.assign(row, patch);
  }
  async deleteRecipient(id: string) {
    this.recipients = this.recipients.filter((r) => r.id !== id);
  }
  async logAlert(input: Omit<AlertLogRow, "id" | "created_at">) {
    this.alerts.push({ id: this.id("alert"), created_at: new Date().toISOString(), ...input });
    if (input.kind === "failure" && input.area_id) this.failureNotices.add(input.area_id);
  }
  async alertsToday() {
    return this.alertsTodayValue;
  }
  async failureNoticeSent(areaId: string) {
    return this.failureNotices.has(areaId);
  }
  async ensureBucket() {}
  async uploadObject() {}
  async downloadObject() {
    return Buffer.from("jpeg");
  }
}

const ENV: ServerEnv = {
  CDSE_CLIENT_ID: undefined,
  CDSE_CLIENT_SECRET: undefined,
  CDSE_TOKEN_URL: "https://identity.example/token",
  CDSE_SH_BASE_URL: "https://sh.example",
  CDSE_WMTS_INSTANCE_ID: undefined,
  MAX_AOI_KM2: 70_000,
  IMAGERY_CACHE_TTL_SECONDS: 86_400,
  RATE_LIMIT_PER_MIN: 30,
  RATE_LIMIT_TILES_PER_MIN: 240,
  TILE_CACHE_DIR: undefined,
  DAILY_RENDER_BUDGET: 3000,
  COMPARE_MAX_PX: 1500,
  PER_ANALYSIS_PU_LIMIT: 700,
  CHANGE_ENGINE: "v1",
  CHANGE_RULES: "fused",
  S1_ENABLED: false,
  S1_WINDOW_DAYS: 6,
  WORLDCOVER_ENABLED: false,
  SHARPEN_SWIR: false,
  COMPARE_RATE_LIMIT_PER_MIN: 6,
  AI_SUMMARY_RATE_LIMIT_PER_MIN: 5,
  GEMINI_API_KEY: undefined,
  GEMINI_MODEL: "gemini-2.5-flash",
  EMAIL_PROVIDER: "console",
  EMAIL_FROM: "Explorer <reports@example.org>",
  SMTP_HOST: undefined,
  SMTP_PORT: 587,
  SMTP_SECURE: false,
  SMTP_USER: undefined,
  SMTP_PASS: undefined,
  RESEND_API_KEY: undefined,
  EMAIL_RATE_LIMIT_PER_ADDRESS_PER_DAY: 3,
  EMAIL_RATE_LIMIT_PER_IP_PER_DAY: 10,
  EMAIL_DAILY_CAP: 80,
  EMAIL_ATTACH_CSV: true,
  EMAIL_FIXED_RECIPIENT: "admin@example.org",
  EMAIL_ALLOW_ANY_RECIPIENT: false,
  EMAIL_TEST_RECIPIENT: undefined,
  TURNSTILE_SITE_KEY: undefined,
  TURNSTILE_SECRET_KEY: undefined,
  AUTH_REQUIRED: false,
  GUEST_ENABLED: true,
  SESSION_SECRET: "x".repeat(40),
  SSO_USERS: undefined,
  SESSION_TTL_GUEST_HOURS: 12,
  SESSION_TTL_SSO_HOURS: 168,
  AUTH_GUEST_PER_IP_PER_HOUR: 20,
  ACCESS_REQUEST_PER_IP_PER_DAY: 3,
  ACCESS_REQUEST_DAILY_CAP: 10,
  NEXT_PUBLIC_SITE_URL: "https://example.org",
  FIELDS_ENABLED: false,
  FIELDS_MIN_CONFIDENCE: 69,
  FIELDS_MAX_KM2: 25,
  FIELDS_MAX_COUNT: 3000,
  FTW_PMTILES_URL: "https://example.org/a.pmtiles",
  FTW_CONFIDENCE_COG_URL: "https://example.org/b.tif",
  FIELDS_GROUPING: false,
  DRAW_MAX_KM2: 100,
  DRAW_MAX_BBOX_KM: 25,
  DRAW_MAX_VERTICES: 500,
  SAVED_QUERIES_STORE: "auto",
  SUPABASE_URL: undefined,
  SUPABASE_SERVICE_ROLE_KEY: undefined,
  CRON_SECRET: "cron-secret",
  MONITOR_ENABLED: true,
  MONITOR_TIME_BUDGET_SECONDS: 240,
  MONITOR_MAX_AREAS_PER_INVOCATION: 2,
  MONITOR_EMAIL_DAILY_CAP: 3,
  MONITOR_MAX_RENDERS_PER_DAY: 40,
  MONITOR_MAX_EVENTS_PER_RUN: 150,
};

function square(lng: number, lat: number, size = 0.001): GeoJSON.Polygon {
  return {
    type: "Polygon",
    coordinates: [
      [
        [lng, lat],
        [lng + size, lat],
        [lng + size, lat + size],
        [lng, lat + size],
        [lng, lat],
      ],
    ],
  };
}

function areaFixture(overrides: Partial<WatchArea> = {}): WatchArea {
  const geometry = square(73.8, 26.9);
  return {
    id: "area-1",
    name: "Test area",
    description: null,
    geometry,
    area_km2: 1.2,
    min_lng: 73.8,
    min_lat: 26.9,
    max_lng: 73.801,
    max_lat: 26.901,
    district: null,
    tehsil: null,
    classes: ["builtup_increase", "veg_loss"],
    enabled: true,
    cadence_days: 7,
    baseline_days: 60,
    preset: "medium",
    min_patch_ha: 0.05,
    next_run_at: new Date(0).toISOString(),
    last_run_at: null,
    last_scene_date: "2026-01-01",
    running_since: null,
    consecutive_failures: 0,
    created_by: "tester",
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
    ...overrides,
  };
}

function hit(date: string, cloud = 5): CatalogHit {
  return {
    id: `S2-${date}`,
    date,
    cloudCover: cloud,
    bbox: [73.8, 26.9, 73.801, 26.901],
    satellite: "sentinel-2",
    datetime: `${date}T05:30:00Z`,
    geometry: square(73.8, 26.9, 0.002),
  };
}

function artifactWith(features: GeoJSON.Feature[], validPct = 95) {
  return {
    artifact: {
      patchVectors: { type: "FeatureCollection", features },
      result: { validPct },
    },
    validPct,
  } as never;
}

function patchFeature(lng: number, lat: number, overrides: Record<string, unknown> = {}) {
  return {
    type: "Feature",
    properties: {
      classCode: 3,
      classLabel: "Bare / built-up increase",
      areaHa: 2.5,
      confidence: "high",
      confidencePct: 88,
      subLabel: null,
      centroid: [lng, lat],
      bbox: [lng - 0.001, lat - 0.001, lng + 0.001, lat + 0.001],
      ...overrides,
    },
    geometry: square(lng - 0.001, lat - 0.001, 0.002),
  } as GeoJSON.Feature;
}

function depsFor(store: MemoryStore, overrides: Partial<MonitorDeps> = {}): MonitorDeps {
  const now = () => new Date("2026-06-01T00:00:00Z");
  return {
    store,
    env: ENV,
    now,
    random: () => 0,
    searchCatalogImpl: async () => [hit("2026-05-20"), hit("2026-03-20")],
    analyzeImpl: async () => artifactWith([patchFeature(73.8, 26.9)]),
    captureEvidenceImpl: async () => ({
      beforePath: "area/before.jpg",
      afterPath: "area/after.jpg",
    }),
    sendAdminDigestImpl: async () => ({ sent: true, notified: 1, recipients: 1 }),
    sendAuthorityDigestImpl: async () => ({ sent: false, notified: 0, recipients: 0 }),
    sendFailureNoticeImpl: async () => true,
    ...overrides,
  };
}

// ---------------------------------------------------------------- auth tests

test("cron auth: only the exact Bearer secret passes, constant-time by construction", () => {
  assert.equal(verifyCronAuthorization("Bearer cron-secret", "cron-secret"), true);
  assert.equal(verifyCronAuthorization("Bearer nope", "cron-secret"), false);
  assert.equal(verifyCronAuthorization("cron-secret", "cron-secret"), false);
  assert.equal(verifyCronAuthorization(null, "cron-secret"), false);
  assert.equal(verifyCronAuthorization("Bearer cron-secret", undefined), false);
  assert.equal(timingSafeStringEqual("a", "a"), true);
  assert.equal(timingSafeStringEqual("a", "b"), false);
});

// ------------------------------------------------------- claim/lease tests

test("claim and lease: mocked Supabase client receives the RPC args and lease PATCH", async () => {
  const calls: Array<{ url: string; init?: RequestInit }> = [];
  const fakeFetch: typeof fetch = async (input, init) => {
    const url = String(input);
    calls.push({ url, init });
    if (url.endsWith("/rpc/claim_due_watch_areas")) {
      assert.deepEqual(JSON.parse(String(init?.body)), {
        p_limit: 2,
        p_lease_minutes: 15,
      });
      return new Response(JSON.stringify([areaFixture({ running_since: "2026-06-01T00:00:00Z" })]), {
        status: 200,
      });
    }
    if (url.includes("/watch_areas?id=eq.area-1") && url.includes("running_since.is.null")) {
      return new Response(JSON.stringify([{ id: "area-1" }]), { status: 200 });
    }
    return new Response("[]", { status: 200 });
  };
  const store = createMonitorStore(
    { url: "https://project.supabase.co", serviceRoleKey: "service-role" },
    fakeFetch,
  );
  const claimed = await store.claimAreas(2, 15);
  assert.equal(claimed.length, 1);
  assert.equal(claimed[0].id, "area-1");
  assert.equal(await store.leaseArea("area-1"), true);
  assert.match(calls[1].url, /running_since\.is\.null/);
});

// ------------------------------------------------------------ selection tests

test("scene selection: latest clear scene newer than the last seen date, baseline within ±10 days", () => {
  const hits = [hit("2026-05-20", 5), hit("2026-05-25", 45), hit("2026-04-01", 10)];
  assert.equal(latestScene(hits, "2026-05-01")?.date, "2026-05-20");
  assert.equal(latestScene(hits, "2026-05-20"), null);
  const baseline = selectBaseline(
    [hit("2026-03-20", 10), hit("2026-03-28", 5), hit("2026-05-20", 5)],
    "2026-05-20",
    60,
  );
  assert.equal(baseline?.date, "2026-03-20");
  assert.equal(selectBaseline([hit("2026-05-20")], "2026-05-20", 60), null);
});

test("skip and retry helpers: coverage threshold, backoff cap and email cap", () => {
  assert.equal(shouldSkipCoverage(69.9), true);
  assert.equal(shouldSkipCoverage(70), false);
  const now = new Date("2026-06-01T00:00:00Z");
  assert.equal(nextRetryAt(now, 1), "2026-06-01T02:00:00.000Z");
  assert.equal(nextRetryAt(now, 5), "2026-06-02T08:00:00.000Z");
  assert.equal(nextRetryAt(now, 9), "2026-06-03T00:00:00.000Z");
  assert.equal(emailCapAllows(2, 3), true);
  assert.equal(emailCapAllows(3, 3), false);
  assert.equal(emailCapAllows(0, 0), false);
  assert.equal(timeBudgetExhausted(0, 60, 44_999), false);
  assert.equal(timeBudgetExhausted(0, 60, 45_000), true);
});

test("digest selection: persistence/instant-strong rules, confidence sort and cap", () => {
  const settings = {
    digest_min_confidence: 60,
    digest_immediate_confidence: 80,
    require_persistence: true,
    digest_max_events: 2,
  } as MonitorSettings;
  const rows = [
    { id: "a", admin_notified_at: null, status: "new", confidence: 70, persisted: true, area_ha: 1, tier: "medium" },
    { id: "b", admin_notified_at: null, status: "new", confidence: 90, persisted: false, area_ha: 1, tier: "high" },
    { id: "c", admin_notified_at: null, status: "new", confidence: 65, persisted: false, area_ha: 1, tier: "low" },
    { id: "d", admin_notified_at: "2026-01-01", status: "new", confidence: 95, persisted: true, area_ha: 1, tier: "high" },
  ] as unknown as ChangeEventRow[];
  const picked = selectDigestEvents(rows, settings);
  assert.deepEqual(
    picked.map((row) => row.id),
    ["b", "a"],
  );
  const notRequired = selectDigestEvents(rows, { ...settings, require_persistence: false });
  assert.deepEqual(
    notRequired.map((row) => row.id),
    ["b", "a"],
  );
});

// --------------------------------------------------------------- flow tests

test("skip: no new scene finishes skipped without any render call or analysis", async () => {
  const store = new MemoryStore();
  const area = areaFixture({ last_scene_date: "2026-05-20" });
  store.areas.push(area);
  let analyzed = 0;
  const result = await runMonitorArea(
    area,
    "cron",
    depsFor(store, {
      analyzeImpl: async () => {
        analyzed += 1;
        return artifactWith([]);
      },
    }),
    store.settings,
  );
  assert.equal(result.status, "skipped");
  assert.equal(result.skipReason, "NO_NEW_SCENE");
  assert.equal(analyzed, 0);
  assert.equal(store.runs[0].status, "skipped");
  assert.ok(Date.parse(area.next_run_at) > Date.parse("2026-06-02T00:00:00Z"));
  assert.equal(store.released.includes(area.id), true);
});

test("skip: no baseline and low coverage both record reasons and retry in 2 days", async () => {
  const store = new MemoryStore();
  const area = areaFixture();
  store.areas.push(area);
  const noBaseline = await runMonitorArea(
    area,
    "cron",
    depsFor(store, { searchCatalogImpl: async () => [hit("2026-05-20")] }),
    store.settings,
  );
  assert.equal(noBaseline.skipReason, "NO_BASELINE");

  const low = await runMonitorArea(
    area,
    "cron",
    depsFor(store, { analyzeImpl: async () => artifactWith([], 55) }),
    store.settings,
  );
  assert.equal(low.skipReason, "LOW_COVERAGE");
});

test("skip: render budget reached before analysis answers BUDGET and retries tomorrow", async () => {
  const store = new MemoryStore();
  store.rendersTodayValue = ENV.MONITOR_MAX_RENDERS_PER_DAY;
  const area = areaFixture();
  store.areas.push(area);
  let analyzed = 0;
  const result = await runMonitorArea(
    area,
    "cron",
    depsFor(store, {
      analyzeImpl: async () => {
        analyzed += 1;
        return artifactWith([]);
      },
    }),
    store.settings,
  );
  assert.equal(result.skipReason, "BUDGET");
  assert.equal(analyzed, 0);
});

test("events: overlapping patch updates counters/persistence, new patch inserts", async () => {
  const store = new MemoryStore();
  const area = areaFixture();
  store.areas.push(area);
  const existing = {
    ...(await store.insertEvent({
      area_id: area.id,
      class: "builtup_increase",
      sub_label: null,
      status: "new",
      confidence: 70,
      tier: "medium",
      geometry: square(73.798, 26.898, 0.002),
      centroid_lng: 73.799,
      centroid_lat: 26.899,
      area_ha: 2,
      peak_area_ha: 2,
      first_detected_at: new Date().toISOString(),
      last_seen_at: new Date().toISOString(),
      first_date: "2026-05-01",
      last_date: "2026-05-01",
      observations: 1,
      persisted: false,
      before_path: null,
      after_path: null,
      first_run_id: null,
      last_run_id: null,
      evidence: {},
      admin_notified_at: null,
      reviewed_by: null,
      reviewed_at: null,
      notes: null,
    })),
  };
  await store.addObservation({
    event_id: existing.id,
    run_id: null,
    scene_date: "2026-05-01",
    area_ha: 2,
    confidence: 70,
  });
  const result = await runMonitorArea(
    area,
    "cron",
    depsFor(store, {
      analyzeImpl: async () =>
        artifactWith([
          patchFeature(73.799, 26.899),
          patchFeature(73.85, 26.95, { classCode: 2, classLabel: "Vegetation loss" }),
        ]),
    }),
    store.settings,
  );
  assert.equal(result.status, "succeeded");
  assert.equal(result.newEvents, 1);
  assert.equal(result.seenEvents, 1);
  const updated = store.events.find((row) => row.id === existing.id)!;
  assert.equal(updated.observations, 2);
  assert.equal(updated.persisted, true);
  assert.equal(updated.last_date, "2026-05-20");
  assert.equal(store.observations.filter((o) => o.event_id === existing.id).length, 2);
});

test("false positives stay suppressed: matches update counters but never re-enter the digest", async () => {
  const store = new MemoryStore();
  const area = areaFixture();
  store.areas.push(area);
  const suppressed = await store.insertEvent({
    area_id: area.id,
    class: "builtup_increase",
    sub_label: null,
    status: "false_positive",
    confidence: 90,
    tier: "high",
    geometry: square(73.798, 26.898, 0.002),
    centroid_lng: 73.799,
    centroid_lat: 26.899,
    area_ha: 2,
    peak_area_ha: 2,
    first_detected_at: new Date().toISOString(),
    last_seen_at: new Date().toISOString(),
    first_date: "2026-05-01",
    last_date: "2026-05-01",
    observations: 1,
    persisted: false,
    before_path: null,
    after_path: null,
    last_run_id: null,
    admin_notified_at: null,
    reviewed_by: "tester",
    reviewed_at: new Date().toISOString(),
    notes: null,
  });
  await store.addObservation({
    event_id: suppressed.id,
    run_id: null,
    scene_date: "2026-05-01",
    area_ha: 2,
    confidence: 90,
  });
  let digestIds: string[] = [];
  const result = await runMonitorArea(
    area,
    "cron",
    depsFor(store, {
      analyzeImpl: async () => artifactWith([patchFeature(73.799, 26.899)]),
      sendAdminDigestImpl: async ({ events }) => {
        digestIds = events.map((event) => event.id);
        return { sent: false, notified: 0, recipients: 0 };
      },
    }),
    store.settings,
  );
  assert.equal(result.seenEvents, 1);
  const row = store.events.find((event) => event.id === suppressed.id)!;
  assert.equal(row.observations, 2);
  assert.equal(row.status, "false_positive");
  assert.ok(!digestIds.includes(suppressed.id));
});

test("manual failure: records the stage but leaves schedule/failure counters untouched", async () => {
  const store = new MemoryStore();
  const area = areaFixture({
    consecutive_failures: 2,
    next_run_at: "2026-06-10T00:00:00Z",
  });
  store.areas.push(area);
  const result = await runMonitorArea(
    area,
    "manual",
    depsFor(store, {
      analyzeImpl: async () => {
        throw Object.assign(new Error("Copernicus says no"), {
          upstream: "Parameter 'limit' must be less than or equal to 100.",
        });
      },
    }),
    store.settings,
  );
  assert.equal(result.status, "failed");
  assert.equal(result.stage, "analyze");
  assert.match(result.error ?? "", /limit.*100/i);
  assert.equal(area.consecutive_failures, 2);
  assert.equal(area.next_run_at, "2026-06-10T00:00:00Z");
  const run = store.runs[0];
  assert.equal(run.status, "failed");
  assert.equal(run.stage, "analyze");
  assert.equal((run.stats?.debug as { stage?: string }).stage, "analyze");
  assert.match((run.stats?.debug as { upstream?: string }).upstream ?? "", /limit/);
  assert.equal(store.released.includes(area.id), true);
});

test("failure: 5th consecutive failure disables the area, backs off and mails once", async () => {
  const store = new MemoryStore();
  const area = areaFixture({ consecutive_failures: 4 });
  store.areas.push(area);
  let notices = 0;
  const result = await runMonitorArea(
    area,
    "cron",
    depsFor(store, {
      analyzeImpl: async () => {
        throw new Error("Copernicus failed for user@example.org Bearer abc.def");
      },
      sendFailureNoticeImpl: async () => {
        notices += 1;
        store.failureNotices.add(area.id);
        return true;
      },
    }),
    store.settings,
  );
  assert.equal(result.status, "failed");
  assert.equal(area.enabled, false);
  assert.equal(area.consecutive_failures, 5);
  assert.ok(Date.parse(area.next_run_at) <= Date.parse("2026-06-03T00:00:00Z"));
  assert.equal(notices, 1);
  assert.equal(store.failureNotices.has(area.id), true);
  assert.doesNotMatch(store.runs[0].error ?? "", /user@example\.org/);
  assert.equal(store.released.includes(area.id), true);

  // Already notified: a further failure does not send a second notice.
  const updated = store.areas.find((a) => a.id === area.id)!;
  await runMonitorArea(
    updated,
    "cron",
    depsFor(store, {
      analyzeImpl: async () => {
        throw new Error("still failing");
      },
      sendFailureNoticeImpl: async () => {
        notices += 1;
        return true;
      },
    }),
    store.settings,
  );
  assert.equal(notices, 1);
});

test("time budget: stops before the next area and releases its lease", async () => {
  const store = new MemoryStore();
  const first = areaFixture({ id: "area-a" });
  const second = areaFixture({ id: "area-b" });
  store.areas.push(first, second);
  let clock = Date.parse("2026-06-01T00:00:00Z");
  const result = await runMonitorBatch(
    depsFor(store, {
      now: () => new Date(clock),
      env: { ...ENV, MONITOR_TIME_BUDGET_SECONDS: 240 },
      analyzeImpl: async () => {
        clock += 400_000;
        return artifactWith([patchFeature(73.8, 26.9)]);
      },
    }),
  );
  assert.equal(result.areas, 2);
  assert.equal(result.succeeded, 0);
  assert.equal(result.failed, 1);
  assert.equal(result.status, "error");
  assert.match(store.runs[0].error ?? "", /Timed out at stage/);
  assert.ok(store.released.includes("area-b"));
  const secondRun = store.runs.filter((run) => run.area_id === "area-b");
  assert.equal(secondRun.length, 0);
});

test("idempotent double invocation: a second cron tick claims nothing while leased", async () => {
  const store = new MemoryStore();
  store.areas.push(areaFixture());
  const deps = depsFor(store, {
    analyzeImpl: async () => artifactWith([patchFeature(73.8, 26.9)]),
  });
  const first = await runMonitorBatch(deps);
  assert.equal(first.areas, 1);
  assert.equal(first.succeeded, 1);
  // Next run is scheduled in the future; nothing is due.
  const second = await runMonitorBatch(deps);
  assert.equal(second.areas, 0);
});

// ------------------------------------------------- lease / pending / stale

test("lease helpers: 15-minute window, stale is not running", () => {
  const now = new Date("2026-06-01T12:00:00Z");
  const fresh = new Date(now.getTime() - 5 * 60_000).toISOString();
  const stale = new Date(now.getTime() - 16 * 60_000).toISOString();
  assert.equal(isLeaseActive(fresh, now), true);
  assert.equal(isLeaseActive(stale, now), false);
  assert.equal(isLeaseActive(null, now), false);
  assert.equal(leaseRemainingMinutes(fresh, now), 10);
  assert.equal(leaseRemainingMinutes(stale, now), 0);
});

test("acquireLease takes over a stale lock but refuses a fresh one", async () => {
  const store = new MemoryStore();
  const area = areaFixture();
  store.areas.push(area);
  const now = new Date("2026-06-01T12:00:00Z");
  assert.equal(await store.acquireLease(area.id, now), true);
  assert.equal(await store.acquireLease(area.id, new Date(now.getTime() + 5 * 60_000)), false);
  area.running_since = new Date(now.getTime() - 20 * 60_000).toISOString();
  assert.equal(await store.acquireLease(area.id, now), true);
});

test("finalize-before-evidence: a killed evidence step still leaves a succeeded, scheduled run", async () => {
  const store = new MemoryStore();
  const area = areaFixture({ next_run_at: "2026-06-01T00:00:00Z" });
  store.areas.push(area);
  const result = await runMonitorArea(
    area,
    "cron",
    depsFor(store, {
      captureEvidenceImpl: async () => {
        throw new Error("render killed");
      },
    }),
    store.settings,
  );
  assert.equal(result.status, "succeeded");
  assert.equal(area.last_run_at !== null, true);
  assert.equal(area.running_since, null);
  assert.notEqual(area.next_run_at, "2026-06-01T00:00:00Z");
  const run = store.runs[0];
  assert.equal(run.status, "succeeded");
  assert.equal(run.stats?.evidence_pending, true);
  assert.equal(run.stats?.notify_pending, true);
});

test("pending work: next pass stores evidence and sends the digest", async () => {
  const store = new MemoryStore();
  const area = areaFixture();
  store.areas.push(area);
  const run = await store.createRun(area.id, "cron", "done");
  await store.updateRun(run.id, {
    status: "succeeded",
    date_a: "2026-03-20",
    date_b: "2026-05-20",
    analysed_pct: 95,
  });
  const event = await store.insertEvent({
    area_id: area.id,
    class: "builtup_increase",
    geometry: square(73.8, 26.9, 0.001),
    centroid_lng: 73.8005,
    centroid_lat: 26.9005,
    status: "new",
    confidence: 90,
    tier: "high",
    area_ha: 1,
    peak_area_ha: 1,
    first_date: "2026-05-20",
    last_date: "2026-05-20",
    observations: 2,
    persisted: true,
  });
  let captured = 0;
  let digests = 0;
  const result = await processPendingWork(
    store,
    ENV,
    store.settings,
    new Date("2026-06-01T00:00:00Z"),
    Date.now() + 120_000,
    depsFor(store, {
      captureEvidenceImpl: async () => {
        captured += 1;
        return { beforePath: "a/before.jpg", afterPath: "a/after.jpg" };
      },
      sendAdminDigestImpl: async () => {
        digests += 1;
        return { sent: true, notified: 1, recipients: 1 };
      },
    }),
  );
  assert.equal(captured, 1);
  assert.equal(digests, 1);
  assert.equal(result.notified, 1);
  const updated = store.events.find((row) => row.id === event.id)!;
  assert.equal(updated.before_path, "a/before.jpg");
  assert.equal(updated.after_path, "a/after.jpg");
});

test("stale cleanup marks old running rows failed and clears areas", async () => {
  const store = new MemoryStore();
  const area = areaFixture();
  store.areas.push(area);
  const old = new Date(Date.now() - 20 * 60_000).toISOString();
  area.running_since = old;
  const run = await store.createRun(area.id, "cron", "analyze");
  await store.updateRun(run.id, { started_at: old, status: "running" });
  const result = await cleanupStaleWork(store, new Date());
  assert.equal(result.runs, 1);
  assert.equal(result.areas, 1);
  assert.equal(store.runs[0].status, "failed");
  assert.equal(store.runs[0].error, "Interrupted or timed out");
  assert.equal(area.running_since, null);
});

test("timeout marks the run failed with the stage and releases the lock", async () => {
  const store = new MemoryStore();
  const area = areaFixture();
  store.areas.push(area);
  await store.acquireLease(area.id, new Date());
  const result = await runMonitorArea(
    area,
    "manual",
    depsFor(store, {
      analyzeImpl: async () => {
        throw new MonitorTimeoutError("analyze");
      },
    }),
    store.settings,
  );
  assert.equal(result.status, "failed");
  assert.match(result.error ?? "", /Timed out at stage analyze/);
  assert.equal(store.released.includes(area.id), true);
});

test("manual success never changes next_run_at or consecutive_failures", async () => {
  const store = new MemoryStore();
  const area = areaFixture({
    next_run_at: "2026-06-10T00:00:00Z",
    consecutive_failures: 3,
  });
  store.areas.push(area);
  const result = await runMonitorArea(
    area,
    "manual",
    depsFor(store, { analyzeImpl: async () => artifactWith([], 95) }),
    store.settings,
  );
  assert.equal(result.status, "succeeded");
  assert.equal(area.next_run_at, "2026-06-10T00:00:00Z");
  assert.equal(area.consecutive_failures, 3);
  assert.equal(area.last_run_at !== null, true);
});

test("release lock clears the lease and marks its run failed", async () => {
  const store = new MemoryStore();
  const area = areaFixture();
  store.areas.push(area);
  await store.acquireLease(area.id, new Date());
  const run = await store.createRun(area.id, "cron", "events");
  await releaseAreaLock(store, area.id);
  assert.equal(area.running_since, null);
  const updated = store.runs.find((row) => row.id === run.id)!;
  assert.equal(updated.status, "failed");
  assert.equal(updated.error, "Released manually");
});

// ------------------------------------------------------- batched events stage

function patches(count: number) {
  const out: ReturnType<typeof patchFeature>[] = [];
  for (let i = 0; i < count; i += 1) {
    const lng = 73.7 + (i % 25) * 0.004;
    const lat = 26.8 + Math.floor(i / 25) * 0.004;
    out.push(patchFeature(lng, lat));
  }
  return out;
}

test("500 patches under 150 ms latency: chunked writes stay well under 20 s", async () => {
  const store = new MemoryStore();
  const area = areaFixture();
  store.areas.push(area);
  store.bulkDelayMs = 150;
  const features = patches(500);
  const started = Date.now();
  const result = await runMonitorArea(
    area,
    "cron",
    depsFor(store, {
      env: { ...ENV, MONITOR_MAX_EVENTS_PER_RUN: 600 },
      analyzeImpl: async () => artifactWith(features),
    }),
    store.settings,
  );
  const elapsed = Date.now() - started;
  assert.equal(result.status, "succeeded");
  assert.equal(result.newEvents, 500);
  assert.ok(elapsed < 20_000, `expected <20 s, took ${elapsed} ms`);
  assert.ok(store.bulkCalls.length <= 20, `too many bulk calls: ${store.bulkCalls.length}`);
  assert.ok(store.bulkCalls.filter((call) => call === "insertEvents").length <= 5);
  const timing = store.runs[0].stats?.timing as Record<string, number> | undefined;
  assert.ok(timing && timing.total_events_ms !== undefined);
});

test("many-to-one: several patches matching one event keep the largest and write one observation", async () => {
  const store = new MemoryStore();
  const area = areaFixture();
  store.areas.push(area);
  const event = await store.insertEvent({
    area_id: area.id,
    class: "builtup_increase",
    geometry: square(73.798, 26.898, 0.004),
    centroid_lng: 73.8,
    centroid_lat: 26.9,
    status: "new",
    confidence: 70,
    tier: "medium",
    area_ha: 2,
    peak_area_ha: 2,
    first_date: "2026-03-20",
    last_date: "2026-03-20",
    observations: 1,
  });
  await store.addObservation({
    event_id: event.id,
    run_id: null,
    scene_date: "2026-03-20",
    area_ha: 3,
    confidence: 70,
  });
  const candidates: GeoJSON.Feature[] = [];
  for (let i = 0; i < 200; i += 1) {
    candidates.push(patchFeature(73.8 + i * 0.000001, 26.9 + i * 0.000001, { areaHa: 1 + i * 0.01 }));
  }
  const result = await runMonitorArea(
    area,
    "cron",
    depsFor(store, {
      env: { ...ENV, MONITOR_MAX_EVENTS_PER_RUN: 600 },
      analyzeImpl: async () => artifactWith(candidates),
    }),
    store.settings,
  );
  assert.equal(result.newEvents, 0);
  assert.equal(result.seenEvents, 1);
  assert.equal(store.events.length, 1);
  assert.equal(store.observations.filter((o) => o.event_id === event.id).length, 2);
  assert.ok((store.events[0].area_ha ?? 0) > 2);
});

test("same-date idempotency: repeats update, create no events and never inflate observations", async () => {
  const store = new MemoryStore();
  const area = areaFixture();
  store.areas.push(area);
  const run = await store.createRun(area.id, "cron", "events");
  const candidates = candidatesFromArtifact(
    { patchVectors: { type: "FeatureCollection", features: patches(5) } } as never,
    area.classes,
  );
  const first = await writeAreaEvents({
    store,
    run,
    areaId: area.id,
    dateA: "2026-05-20",
    dateB: "2026-05-20",
    candidates,
    maxEvents: 150,
    deadlineAt: Date.now() + 60_000,
    clock: () => Date.now(),
    baseStats: { renders_used: 2 },
  });
  const second = await writeAreaEvents({
    store,
    run: { ...run, id: "run-second" },
    areaId: area.id,
    dateA: "2026-05-20",
    dateB: "2026-05-20",
    candidates,
    maxEvents: 150,
    deadlineAt: Date.now() + 60_000,
    clock: () => Date.now(),
    baseStats: { renders_used: 2 },
  });
  assert.equal(first.newCount, 5);
  assert.equal(second.newCount, 0);
  assert.equal(second.seenCount, 5);
  assert.equal(store.events.length, 5);
  assert.equal(store.observations.length, 5);
  for (const event of store.events) {
    assert.equal(event.observations, 1);
    assert.equal(event.persisted, false);
  }
});

test("unique violation never fails a run; the error is logged and counted", async () => {
  const store = new MemoryStore();
  const area = areaFixture();
  store.areas.push(area);
  store.failObservationUpsert = true;
  const result = await runMonitorArea(
    area,
    "cron",
    depsFor(store, { analyzeImpl: async () => artifactWith(patches(3)) }),
    store.settings,
  );
  assert.equal(result.status, "succeeded");
  assert.equal(result.newEvents, 3);
  assert.ok((store.runs[0].stats?.unique_errors as number) >= 1);
});

test("cap: stores MONITOR_MAX_EVENTS_PER_RUN and records the remainder", async () => {
  const store = new MemoryStore();
  const area = areaFixture();
  store.areas.push(area);
  const result = await runMonitorArea(
    area,
    "cron",
    depsFor(store, {
      env: { ...ENV, MONITOR_MAX_EVENTS_PER_RUN: 150 },
      analyzeImpl: async () => artifactWith(patches(300)),
    }),
    store.settings,
  );
  assert.equal(result.newEvents, 150);
  assert.equal(store.runs[0].stats?.events_below_cap, 150);
  assert.equal((store.runs[0].stats?.timing as { below_cap?: number }).below_cap, 150);
});

test("partial finish: budget after the first chunk leaves a succeeded partial run", async () => {
  const store = new MemoryStore();
  const area = areaFixture();
  store.areas.push(area);
  const base = Date.parse("2026-06-01T00:00:00Z");
  let clock = base;
  const deadlineAt = base + 60_000;
  store.afterBulk = () => {
    clock = deadlineAt + 1;
  };
  const result = await runMonitorArea(
    area,
    "cron",
    depsFor(store, {
      now: () => new Date(clock),
      env: { ...ENV, MONITOR_MAX_EVENTS_PER_RUN: 600 },
      analyzeImpl: async () => artifactWith(patches(250)),
    }),
    store.settings,
    { deadlineAt },
  );
  assert.equal(result.status, "succeeded");
  assert.equal(store.runs[0].stats?.partial, true);
  assert.equal(store.runs[0].stats?.events_written, 100);
  assert.equal(store.runs[0].stats?.remaining, 150);
  assert.equal(result.newEvents, 100);
});

test("reset results: deletes events/observations/runs and clears the area scene date", async () => {
  const store = new MemoryStore();
  const area = areaFixture({ last_scene_date: "2026-05-20", last_run_at: "2026-05-20T00:00:00Z" });
  store.areas.push(area);
  const run = await store.createRun(area.id, "cron", "done");
  const event = await store.insertEvent({
    area_id: area.id,
    class: "builtup_increase",
    geometry: square(73.8, 26.9, 0.001),
    centroid_lng: 73.8005,
    centroid_lat: 26.9005,
    status: "new",
  });
  await store.addObservation({
    event_id: event.id,
    run_id: run.id,
    scene_date: "2026-05-20",
    area_ha: 1,
    confidence: 80,
  });
  const deleted = await store.resetAreaResults(area.id);
  assert.deepEqual(deleted, { events: 1, runs: 1 });
  assert.equal(store.events.length, 0);
  assert.equal(store.observations.length, 0);
  assert.equal(store.runs.length, 0);
  assert.equal(area.last_scene_date, null);
});

test("evidence service: renders missing images once, then serves the cached paths", async () => {
  const store = new MemoryStore();
  const area = areaFixture();
  store.areas.push(area);
  const event = await store.insertEvent({
    area_id: area.id,
    class: "builtup_increase",
    geometry: square(73.8, 26.9, 0.001),
    centroid_lng: 73.8005,
    centroid_lat: 26.9005,
    status: "new",
    first_date: "2026-03-20",
    last_date: "2026-05-20",
  });
  const run = await store.createRun(area.id, "cron", "done");
  await store.updateRun(run.id, { date_a: "2026-03-20", date_b: "2026-05-20" });
  let calls = 0;
  const capture = async (
    _store: MonitorStore,
    _area: WatchArea,
    _id: string,
    bbox: [number, number, number, number],
    dateA: string,
    dateB: string,
  ) => {
    calls += 1;
    assert.equal(dateA, "2026-03-20");
    assert.equal(dateB, "2026-05-20");
    assert.ok(bbox[0] <= 73.8 && bbox[2] >= 73.801);
    return { beforePath: "area/before.jpg", afterPath: "area/after.jpg" };
  };
  const first = await generateEventEvidence({
    store,
    area,
    event,
    capture: capture as never,
  });
  assert.equal(first.cached, false);
  assert.equal(calls, 1);
  const second = await generateEventEvidence({
    store,
    area,
    event: { ...event, before_path: "area/before.jpg", after_path: "area/after.jpg" },
    capture: capture as never,
  });
  assert.equal(second.cached, true);
  assert.equal(calls, 1);
  assert.equal(store.events[0].before_path, "area/before.jpg");
});

test("evidence dates: first run date_a + last run date_b, with area fallback", async () => {
  const store = new MemoryStore();
  const area = areaFixture();
  store.areas.push(area);
  const first = await store.createRun(area.id, "cron", "done");
  await store.updateRun(first.id, {
    date_a: "2025-11-29",
    date_b: "2026-01-10",
    started_at: "2026-01-01T00:00:00Z",
  });
  const last = await store.createRun(area.id, "cron", "done");
  await store.updateRun(last.id, {
    date_a: "2026-10-18",
    date_b: "2026-12-02",
    started_at: "2026-12-02T00:00:00Z",
  });
  const { resolveEvidenceDates } = await import("../lib/monitor/evidenceService");
  const dates = await resolveEvidenceDates(store, {
    area_id: area.id,
    first_run_id: first.id,
    last_run_id: last.id,
    evidence: {},
  });
  assert.equal(dates?.dateA, "2025-11-29");
  assert.equal(dates?.dateB, "2026-12-02");
  const fallback = await resolveEvidenceDates(store, {
    area_id: area.id,
    first_run_id: null,
    last_run_id: null,
    evidence: {},
  });
  assert.equal(fallback?.dateA, "2026-10-18");
  assert.equal(fallback?.dateB, "2026-12-02");
});

test("evidence: same dates and failed uploads never save paths", async () => {
  const store = new MemoryStore();
  const area = areaFixture();
  store.areas.push(area);
  const run = await store.createRun(area.id, "cron", "done");
  await store.updateRun(run.id, { date_a: "2026-12-02", date_b: "2026-12-02" });
  const event = await store.insertEvent({
    area_id: area.id,
    class: "builtup_increase",
    geometry: square(73.8, 26.9, 0.001),
    centroid_lng: 73.8005,
    centroid_lat: 26.9005,
    status: "new",
  });
  await assert.rejects(
    generateEventEvidence({
      store,
      area,
      event,
      capture: (async () => ({ beforePath: "a/b.jpg", afterPath: "a/c.jpg" })) as never,
    }),
    /Same date/,
  );
  await store.updateRun(run.id, { date_a: "2026-10-18", date_b: "2026-12-02" });
  await assert.rejects(
    generateEventEvidence({
      store,
      area,
      event,
      capture: (async () => {
        throw new Error("upload failed");
      }) as never,
    }),
    /upload failed/,
  );
  const row = store.events.find((item) => item.id === event.id)!;
  assert.equal(row.before_path, null);
  assert.equal(row.after_path, null);
});

// ---------------------------------------------------------------- recipients

test("admin repair: insert when missing, activate when inactive, keep one row", () => {
  assert.deepEqual(adminRepairPlan([], "admin@example.org"), { action: "insert" });
  const inactive = {
    id: "r1",
    email: "admin@example.org",
    role: "admin",
    active: false,
  } as AlertRecipient;
  assert.deepEqual(adminRepairPlan([inactive], "admin@example.org"), {
    action: "activate",
    id: "r1",
  });
  const active = { ...inactive, active: true };
  assert.deepEqual(adminRepairPlan([active], "admin@example.org"), { action: "none" });
  const wrongEmail = { ...inactive, email: "old@example.org" };
  assert.deepEqual(adminRepairPlan([wrongEmail], "admin@example.org"), {
    action: "replace-email",
    id: "r1",
  });
});

test("recipient conflicts name the existing role/state; other area scopes are allowed", () => {
  const rows = [
    {
      id: "r1",
      email: "Person@Example.org",
      role: "authority",
      active: false,
      area_id: null,
    },
  ] as AlertRecipient[];
  const conflict = recipientConflict(rows, "person@example.org", null);
  assert.equal(
    conflict?.message,
    "This email is already in the list (as authority, inactive). Edit it instead.",
  );
  assert.equal(recipientConflict(rows, "person@example.org", "area-1"), null);
  assert.equal(maskEmail("person@example.org"), "per***@example.org");
});

test("ensureAdminRecipient repairs an inactive admin row", async () => {
  const store = new MemoryStore();
  const row = await store.addRecipient({
    email: "admin@example.org",
    role: "admin",
    name: "Admin",
    active: false,
    area_id: null,
  });
  await ensureAdminRecipient(store, "admin@example.org");
  assert.equal(store.recipients.find((item) => item.id === row.id)?.active, true);
});

test("recipient unique violation maps to the specific EMAIL_TAKEN message", () => {
  const failure = mapPostgrestError(
    409,
    {
      code: "23505",
      message:
        'duplicate key value violates unique constraint "alert_recipients_area_email_key"',
    },
    "alert_recipients",
  );
  assert.equal(failure.code, "EMAIL_TAKEN");
  assert.match(failure.message, /already in the list for that area scope/i);
});

// -------------------------------------------------------------- email tests

test("monitoring digest: escaping, table and disclaimer survive HTML + text render", async () => {
  const rendered = await renderMonitoringEmail({
    kind: "admin",
    areaName: "<b>Bad</b> area & co",
    dateA: "2026-03-20",
    dateB: "2026-05-20",
    analysedPct: 93.2,
    events: [
      {
        rank: 1,
        id: "ev-1",
        plainClass: "Possible new built-up area",
        subLabel: null,
        areaHa: 2.5,
        tier: "high",
        centroid: [73.8, 26.9],
        link: "https://example.org/monitoring?event=ev-1",
      },
    ],
    thumbs: [{ cid: "mon-1", label: "After" }],
    dashboardUrl: "https://example.org/monitoring",
    notice: "Auto-generated",
    disclaimer: "Satellite-derived change candidates.",
  });
  assert.match(rendered.subject, /Monitoring digest/);
  assert.match(rendered.html, /&lt;b&gt;Bad&lt;\/b&gt;/);
  assert.doesNotMatch(rendered.html, /<b>Bad<\/b>/);
  assert.match(rendered.html, /Possible new built-up area/);
  assert.match(rendered.html, /cid:mon-1/);
  assert.match(rendered.text, /Satellite-derived change candidates\./);
  assert.ok(Buffer.byteLength(rendered.html) < 100_000);
});

test("monitoring digest: cap reached sends nothing and leaves events unmarked", async () => {
  const store = new MemoryStore();
  store.alertsTodayValue = ENV.MONITOR_EMAIL_DAILY_CAP;
  store.areas.push(areaFixture());
  const event = await store.insertEvent({
    area_id: "area-1",
    class: "builtup_increase",
    sub_label: null,
    status: "new",
    confidence: 90,
    tier: "high",
    geometry: square(73.8, 26.9, 0.001),
    centroid_lng: 73.8005,
    centroid_lat: 26.9005,
    area_ha: 1,
    peak_area_ha: 1,
    first_detected_at: new Date().toISOString(),
    last_seen_at: new Date().toISOString(),
    first_date: "2026-05-20",
    last_date: "2026-05-20",
    observations: 2,
    persisted: true,
    before_path: null,
    after_path: null,
    last_run_id: null,
    admin_notified_at: null,
    reviewed_by: null,
    reviewed_at: null,
    notes: null,
  });
  const result = await sendAdminDigest({
    env: ENV,
    store,
    settings: store.settings,
    area: areaFixture(),
    run: {
      id: "run-x",
      area_id: "area-1",
      status: "running",
      trigger: "cron",
      stage: null,
      date_a: "2026-03-20",
      date_b: "2026-05-20",
      analysed_pct: 92,
      scene_info: null,
      events_new: 0,
      events_seen: 0,
      pu_estimate: null,
      stats: {},
      error: null,
      started_at: new Date().toISOString(),
      finished_at: null,
      created_at: new Date().toISOString(),
    },
    events: [event],
    now: new Date("2026-06-01T00:00:00Z"),
  });
  assert.equal(result.sent, false);
  assert.equal(result.reason, "CAP");
  assert.equal(store.events[0].admin_notified_at, null);
  assert.equal(store.alerts.length, 0);
});

test("event evidence helper: IoU/centroid duplicates are recognised", () => {
  const base = {
    geometry: square(73.8, 26.9, 0.002),
    centroid: [73.801, 26.901] as [number, number],
  };
  const same = findDuplicate(base, [base]);
  assert.equal(same, 0);
  const far = findDuplicate(base, [
    { geometry: square(74.5, 27.5, 0.002), centroid: [74.501, 27.501] },
  ]);
  assert.equal(far, null);
});

test("candidate extraction keeps only the area's classes and derives tiers", () => {
  const artifact = {
    patchVectors: {
      type: "FeatureCollection",
      features: [
        patchFeature(73.8, 26.9),
        patchFeature(73.81, 26.91, { classCode: 1 }),
      ],
    },
  } as never;
  const candidates = candidatesFromArtifact(artifact, ["builtup_increase"]);
  assert.equal(candidates.length, 1);
  assert.equal(candidates[0].classKey, "builtup_increase");
  assert.equal(candidates[0].tier, "high");
  assert.equal(candidates[0].confidence, 88);
});
