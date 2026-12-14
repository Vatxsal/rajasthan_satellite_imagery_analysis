/**
 * Server-only persistence for monitoring (PostgREST + Storage REST with the
 * service-role key; RLS is enabled and only that key may touch these tables).
 * Columns match monitoring_schema.sql exactly.
 */

import { getServerEnv, type ServerEnv } from "@/lib/env";
import { supabaseConnection, supabaseConfigured } from "@/lib/server/supabase";
import type { SupabaseConnection } from "@/lib/queries/repository";
import { MONITOR_LEASE_MINUTES } from "./constants";
import type {
  AlertLogRow,
  AlertRecipient,
  ChangeEventRow,
  EventObservation,
  MonitorRun,
  MonitorSettings,
  WatchArea,
} from "./types";

export class MonitorStoreError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(code: string, message: string, status = 502) {
    super(message);
    Object.setPrototypeOf(this, MonitorStoreError.prototype);
    this.name = "MonitorStoreError";
    this.status = status;
    this.code = code;
  }
}

interface PostgrestFailure {
  code: string;
  message: string;
  httpStatus: number;
  /** Constraint/column for server-side logging only (never sent to the UI). */
  field?: string;
}

function constraintField(constraint: string | undefined, column: string | undefined): string | null {
  const text = (constraint ?? column ?? "").toLowerCase();
  if (text.includes("preset")) return "preset";
  if (text.includes("classes") || text.includes("class")) return "classes";
  if (text.includes("cadence")) return "cadence";
  if (text.includes("baseline")) return "baseline";
  if (text.includes("min_patch")) return "min_patch_ha";
  if (text.includes("email")) return "email";
  if (text.includes("name")) return "name";
  if (text.includes("status")) return "status";
  if (text.includes("trigger")) return "trigger";
  if (text.includes("role")) return "role";
  if (text.includes("tier")) return "tier";
  if (text.includes("geometry") || text.includes("area")) return "geometry";
  return null;
}

function fieldMessage(field: string | null): string {
  switch (field) {
    case "preset":
      return "Preset is not valid.";
    case "classes":
      return "One of the selected classes is not valid.";
    case "cadence":
      return "Cadence must be between 3 and 90 days.";
    case "baseline":
      return "Baseline must be between 14 and 365 days.";
    case "min_patch_ha":
      return "Minimum patch must be between 0.01 and 100 ha.";
    case "name":
      return "Name must be between 1 and 100 characters.";
    case "email":
      return "Email is not valid.";
    case "status":
      return "Event status is not valid.";
    case "trigger":
      return "Run trigger is not valid.";
    case "role":
      return "Recipient role is not valid.";
    case "tier":
      return "Confidence tier is not valid.";
    case "geometry":
      return "Area geometry is not valid.";
    default:
      return "Some fields are not valid for this record.";
  }
}

/**
 * Maps a PostgREST/Postgres failure to a short, sanitised contract. The raw
 * message/details may contain row values (including addresses), so they are
 * never returned or logged — only the code/constraint/table go to the log.
 */
export function mapPostgrestError(
  status: number,
  body: unknown,
  table: string,
): PostgrestFailure {
  const record = (body && typeof body === "object" ? body : {}) as {
    code?: string;
    message?: string;
    details?: string;
    constraint?: string;
    column?: string;
  };
  const pgCode = record.code ?? "";
  const message = record.message ?? "";
  const constraint =
    record.constraint ?? message.match(/constraint "([^"]+)"/i)?.[1];
  const column = record.column ?? message.match(/column "([^"]+)"/i)?.[1];

  if (pgCode === "23505") {
    const isArea = table === "watch_areas" || /watch_areas/i.test(constraint ?? "");
    const isRecipient =
      table === "alert_recipients" || /alert_recipients/i.test(constraint ?? "");
    return {
      code: isRecipient ? "EMAIL_TAKEN" : "NAME_TAKEN",
      message: isArea
        ? "An area with this name already exists."
        : isRecipient
          ? "This email is already in the list for that area scope. Edit it instead."
          : "A record with this value already exists.",
      httpStatus: 409,
      field: isRecipient ? "email" : "name",
    };
  }
  if (pgCode === "23514") {
    const field = constraintField(constraint, column);
    return {
      code: "INVALID_FIELD",
      message: fieldMessage(field),
      httpStatus: 400,
      field: field ?? undefined,
    };
  }
  if (pgCode === "23502") {
    const match = message.match(/column "([^"]+)"/i);
    const field = constraintField(constraint, match?.[1] ?? column);
    return {
      code: "FIELD_REQUIRED",
      message: field ? `${fieldMessage(field)} It is required.` : "A required field is missing.",
      httpStatus: 400,
      field: field ?? undefined,
    };
  }
  if (pgCode === "23503") {
    return {
      code: "REFERENCE_MISSING",
      message: "The related record no longer exists.",
      httpStatus: 400,
    };
  }
  if (pgCode === "42501" || status === 401 || status === 403) {
    return {
      code: "MONITOR_STORAGE_FORBIDDEN",
      message: "Monitoring storage rejected the server credentials.",
      httpStatus: 503,
    };
  }
  return {
    code: "MONITOR_STORAGE_ERROR",
    message: "Monitoring storage rejected the request. Check the entered values.",
    httpStatus: 400,
  };
}

function logPostgrestFailure(table: string, status: number, failure: PostgrestFailure): void {
  console.warn(
    `[monitor:storage] table=${table} status=${status} code=${failure.code} field=${failure.field ?? "-"}`,
  );
}

type Query = Record<string, string | number | boolean | undefined>;

/** Bulk write chunk size (PostgREST payloads and per-row PATCH batches). */
export const MONITOR_WRITE_CHUNK = 100;

export interface EventFilters {
  areaId?: string;
  status?: string;
  classKey?: string;
  source?: string;
  tier?: string;
  minConfidence?: number;
  minAreaHa?: number;
  from?: string;
  to?: string;
}

export interface MonitorStore {
  getSettings(): Promise<MonitorSettings>;
  updateSettings(patch: Partial<MonitorSettings>): Promise<MonitorSettings>;
  recordCron(status: "ok" | "partial" | "error", at: string): Promise<void>;

  claimAreas(limit: number, leaseMinutes: number): Promise<WatchArea[]>;
  releaseArea(id: string): Promise<void>;
  /**
   * Takes the 15-minute lease when it is free or stale. Returns false only
   * while a fresh lease is held.
   */
  acquireLease(id: string, now: Date): Promise<boolean>;
  /** Back-compat alias used by older callers/tests. */
  leaseArea(id: string): Promise<boolean>;
  /** Marks running rows/areas older than the lease as interrupted. */
  cleanupStale(now: Date, leaseMinutes: number): Promise<{ runs: number; areas: number }>;
  markAreaRunsFailed(areaId: string, message: string): Promise<void>;
  getArea(id: string): Promise<WatchArea | null>;
  listAreas(): Promise<WatchArea[]>;
  createArea(input: Partial<WatchArea>): Promise<WatchArea>;
  updateArea(id: string, patch: Partial<WatchArea>): Promise<WatchArea | null>;
  deleteArea(id: string): Promise<void>;
  countDueAreas(nowIso: string): Promise<number>;

  createRun(areaId: string, trigger: "cron" | "manual", stage: string): Promise<MonitorRun>;
  updateRun(id: string, patch: Partial<MonitorRun>): Promise<void>;
  listRuns(areaId: string | null, limit: number): Promise<MonitorRun[]>;
  getRun(id: string): Promise<MonitorRun | null>;
  rendersToday(dayStartIso: string): Promise<number>;

  listAreaEvents(areaId: string): Promise<ChangeEventRow[]>;
  /** All events that can receive a patch match (false positives excluded). */
  listMatchableEvents(areaId: string): Promise<ChangeEventRow[]>;
  insertEvent(
    input: Omit<ChangeEventRow, "id" | "created_at" | "updated_at" | "first_detected_at"> & {
      first_detected_at?: string;
    },
  ): Promise<ChangeEventRow>;
  updateEvent(id: string, patch: Partial<ChangeEventRow>): Promise<void>;
  getEvent(id: string): Promise<ChangeEventRow | null>;
  queryEvents(
    filters: EventFilters,
    limit: number,
    offset: number,
  ): Promise<{ rows: ChangeEventRow[]; total: number }>;
  addObservation(
    input: Omit<EventObservation, "id" | "created_at"> & { created_at?: string },
  ): Promise<void>;
  listObservations(eventId: string): Promise<EventObservation[]>;
  /** Observations for many events in one (chunked) round trip. */
  listObservationsForEvents(eventIds: string[]): Promise<EventObservation[]>;
  bulkInsertEvents(
    rows: Array<Omit<ChangeEventRow, "id" | "created_at" | "updated_at" | "first_detected_at"> & { first_detected_at?: string }>,
  ): Promise<ChangeEventRow[]>;
  bulkUpdateEvents(updates: Array<{ id: string; patch: Partial<ChangeEventRow> }>): Promise<void>;
  bulkUpsertObservations(
    rows: Array<Omit<EventObservation, "id" | "created_at"> & { created_at?: string }>,
  ): Promise<void>;
  resetAreaResults(areaId: string): Promise<{ events: number; runs: number }>;
  deleteNonUrbanEngineEvents(): Promise<number>;

  listRecipients(role?: string, activeOnly?: boolean): Promise<AlertRecipient[]>;
  addRecipient(input: Partial<AlertRecipient> & Pick<AlertRecipient, "email" | "role">): Promise<AlertRecipient>;
  updateRecipient(id: string, patch: Partial<AlertRecipient>): Promise<void>;
  deleteRecipient(id: string): Promise<void>;
  logAlert(input: Omit<AlertLogRow, "id" | "created_at">): Promise<void>;
  alertsToday(kind: string, dayStartIso: string): Promise<number>;
  failureNoticeSent(areaId: string): Promise<boolean>;

  ensureBucket(bucket: string): Promise<void>;
  uploadObject(bucket: string, path: string, body: Buffer, contentType: string): Promise<void>;
  downloadObject(bucket: string, path: string): Promise<Buffer>;
}

function buildQuery(query: Query): string {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    if (value === undefined) continue;
    params.set(key, String(value));
  }
  const text = params.toString();
  return text ? `?${text}` : "";
}

export function createMonitorStore(
  connection: SupabaseConnection,
  fetchImpl: typeof fetch = fetch,
): MonitorStore {
  const root = connection.url.replace(/\/+$/, "");
  const restBase = `${root}/rest/v1`;
  const storageBase = `${root}/storage/v1`;
  const headers: Record<string, string> = {
    apikey: connection.serviceRoleKey,
    Authorization: `Bearer ${connection.serviceRoleKey}`,
    "Content-Type": "application/json",
    Prefer: "return=representation",
  };

  async function request(
    url: string,
    init: RequestInit = {},
  ): Promise<{ response: Response; body: unknown }> {
    let response: Response;
    try {
      response = await fetchImpl(url, {
        ...init,
        headers: { ...headers, ...(init.headers ?? {}) },
        cache: "no-store",
      });
    } catch {
      throw new MonitorStoreError(
        "MONITOR_STORAGE_UNREACHABLE",
        "Monitoring storage is unreachable. Try again shortly.",
        503,
      );
    }
    const text = await response.text();
    let body: unknown = null;
    if (text) {
      try {
        body = JSON.parse(text);
      } catch {
        body = text;
      }
    }
    return { response, body };
  }

  async function rest(path: string, init: RequestInit = {}): Promise<unknown> {
    const { response, body } = await request(`${restBase}${path}`, init);
    if (!response.ok) {
      const table = path.split("?")[0].replace(/^\//, "").split("/")[0] || "monitoring";
      const failure = mapPostgrestError(response.status, body, table);
      logPostgrestFailure(table, response.status, failure);
      throw new MonitorStoreError(failure.code, failure.message, failure.httpStatus);
    }
    return body;
  }

  async function one<T>(path: string): Promise<T> {
    const body = (await rest(path)) as T[] | null;
    if (!Array.isArray(body) || body.length === 0) {
      throw new MonitorStoreError("MONITOR_NOT_FOUND", "Row not found.", 404);
    }
    return body[0];
  }

  async function maybeOne<T>(path: string): Promise<T | null> {
    const body = (await rest(path)) as T[] | null;
    return Array.isArray(body) && body.length > 0 ? body[0] : null;
  }

  async function count(path: string, query: Query): Promise<number> {
    const { response } = await request(
      `${restBase}/${path}${buildQuery({ ...query, select: "id" })}`,
      { method: "HEAD", headers: { Prefer: "count=exact" } },
    );
    if (!response.ok) return 0;
    const range = response.headers.get("content-range");
    const total = range?.split("/")[1];
    return total ? Number(total) : 0;
  }

  return {
    async getSettings() {
      const row = await maybeOne<MonitorSettings>(
        "/monitor_settings?id=eq.1&select=*&limit=1",
      );
      if (!row) {
        throw new MonitorStoreError(
          "MONITOR_NOT_CONFIGURED",
          "monitor_settings is missing. Run supabase/migrations/monitoring_schema.sql.",
          503,
        );
      }
      return row;
    },

    async updateSettings(patch) {
      await rest("/monitor_settings?id=eq.1", {
        method: "PATCH",
        body: JSON.stringify({ ...patch, updated_at: new Date().toISOString() }),
      });
      return one<MonitorSettings>("/monitor_settings?id=eq.1&select=*");
    },

    async recordCron(status, at) {
      await rest("/monitor_settings?id=eq.1", {
        method: "PATCH",
        body: JSON.stringify({ last_cron_at: at, last_cron_status: status }),
      });
    },

    async claimAreas(limit, leaseMinutes) {
      const body = await rest("/rpc/claim_due_watch_areas", {
        method: "POST",
        body: JSON.stringify({ p_limit: limit, p_lease_minutes: leaseMinutes }),
      });
      return Array.isArray(body) ? (body as WatchArea[]) : [];
    },

    async releaseArea(id) {
      await rest(`/watch_areas?id=eq.${encodeURIComponent(id)}`, {
        method: "PATCH",
        body: JSON.stringify({ running_since: null }),
      });
    },

    async acquireLease(id, now) {
      const cutoff = new Date(
        now.getTime() - MONITOR_LEASE_MINUTES * 60_000,
      ).toISOString();
      const body = (await rest(
        `/watch_areas?id=eq.${encodeURIComponent(id)}&or=(running_since.is.null,running_since.lt.${encodeURIComponent(
          cutoff,
        )})&select=id`,
        {
          method: "PATCH",
          body: JSON.stringify({ running_since: now.toISOString() }),
        },
      )) as Array<{ id: string }> | null;
      return Array.isArray(body) && body.length > 0;
    },

    async leaseArea(id) {
      return this.acquireLease(id, new Date());
    },

    async cleanupStale(now, leaseMinutes) {
      const cutoff = new Date(now.getTime() - leaseMinutes * 60_000).toISOString();
      const runs = (await rest(
        `/monitor_runs?status=eq.running&started_at=lt.${encodeURIComponent(cutoff)}&select=id`,
        {
          method: "PATCH",
          body: JSON.stringify({
            status: "failed",
            error: "Interrupted or timed out",
            finished_at: now.toISOString(),
            stats: { debug: { stage: "interrupted", upstream: "Interrupted or timed out" } },
          }),
        },
      )) as Array<{ id: string }> | null;
      const areas = (await rest(
        `/watch_areas?running_since=lt.${encodeURIComponent(cutoff)}&select=id`,
        {
          method: "PATCH",
          body: JSON.stringify({ running_since: null }),
        },
      )) as Array<{ id: string }> | null;
      return {
        runs: Array.isArray(runs) ? runs.length : 0,
        areas: Array.isArray(areas) ? areas.length : 0,
      };
    },

    async markAreaRunsFailed(areaId, message) {
      await rest(
        `/monitor_runs?area_id=eq.${encodeURIComponent(areaId)}&status=eq.running`,
        {
          method: "PATCH",
          body: JSON.stringify({
            status: "failed",
            error: message.slice(0, 1000),
            finished_at: new Date().toISOString(),
          }),
          headers: { Prefer: "return=minimal" },
        },
      );
    },

    async getArea(id) {
      return maybeOne<WatchArea>(
        `/watch_areas?id=eq.${encodeURIComponent(id)}&select=*&limit=1`,
      );
    },

    async listAreas() {
      const body = (await rest("/watch_areas?select=*&order=name.asc")) as WatchArea[] | null;
      return body ?? [];
    },

    async createArea(input) {
      const body = (await rest("/watch_areas", {
        method: "POST",
        body: JSON.stringify(input),
      })) as WatchArea[] | null;
      if (!Array.isArray(body) || body.length === 0) {
        throw new MonitorStoreError("MONITOR_WRITE_FAILED", "Could not create the watch area.");
      }
      return body[0];
    },

    async updateArea(id, patch) {
      const body = (await rest(`/watch_areas?id=eq.${encodeURIComponent(id)}&select=*`, {
        method: "PATCH",
        body: JSON.stringify({ ...patch, updated_at: new Date().toISOString() }),
      })) as WatchArea[] | null;
      return Array.isArray(body) && body.length > 0 ? body[0] : null;
    },

    async deleteArea(id) {
      await rest(`/watch_areas?id=eq.${encodeURIComponent(id)}`, {
        method: "DELETE",
        headers: { Prefer: "return=minimal" },
      });
    },

    async countDueAreas(nowIso) {
      return count("watch_areas", { enabled: "eq.true", next_run_at: `lte.${nowIso}` });
    },

    async createRun(areaId, trigger, stage) {
      const body = (await rest("/monitor_runs", {
        method: "POST",
        body: JSON.stringify({
          area_id: areaId,
          trigger,
          stage,
          status: "running",
          started_at: new Date().toISOString(),
          stats: {},
        }),
      })) as MonitorRun[] | null;
      if (!Array.isArray(body) || body.length === 0) {
        throw new MonitorStoreError("MONITOR_WRITE_FAILED", "Could not create the run.");
      }
      return body[0];
    },

    async updateRun(id, patch) {
      await rest(`/monitor_runs?id=eq.${encodeURIComponent(id)}`, {
        method: "PATCH",
        body: JSON.stringify(patch),
        headers: { Prefer: "return=minimal" },
      });
    },

    async listRuns(areaId, limit) {
      const query: Query = { select: "*", order: "started_at.desc", limit };
      if (areaId) query.area_id = `eq.${areaId}`;
      const body = (await rest(`/monitor_runs${buildQuery(query)}`)) as MonitorRun[] | null;
      return body ?? [];
    },

    async getRun(id) {
      return maybeOne<MonitorRun>(
        `/monitor_runs?id=eq.${encodeURIComponent(id)}&select=*&limit=1`,
      );
    },

    async rendersToday(dayStartIso) {
      const body = (await rest(
        `/monitor_runs?select=stats&started_at=gte.${encodeURIComponent(dayStartIso)}&limit=1000`,
      )) as Array<{ stats: { renders_used?: number } | null }> | null;
      return (body ?? []).reduce(
        (sum, row) => sum + (Number(row.stats?.renders_used) || 0),
        0,
      );
    },

    async listAreaEvents(areaId) {
      const body = (await rest(
        `/change_events?area_id=eq.${encodeURIComponent(areaId)}&select=*&limit=2000`,
      )) as ChangeEventRow[] | null;
      return body ?? [];
    },

    async listMatchableEvents(areaId) {
      const body = (await rest(
        `/change_events?area_id=eq.${encodeURIComponent(
          areaId,
        )}&status=neq.false_positive&select=*&limit=5000`,
      )) as ChangeEventRow[] | null;
      return body ?? [];
    },

    async insertEvent(input) {
      const body = (await rest("/change_events", {
        method: "POST",
        body: JSON.stringify({
          first_detected_at: new Date().toISOString(),
          ...input,
        }),
      })) as ChangeEventRow[] | null;
      if (!Array.isArray(body) || body.length === 0) {
        throw new MonitorStoreError("MONITOR_WRITE_FAILED", "Could not insert the event.");
      }
      return body[0];
    },

    async updateEvent(id, patch) {
      await rest(`/change_events?id=eq.${encodeURIComponent(id)}`, {
        method: "PATCH",
        body: JSON.stringify({ ...patch, updated_at: new Date().toISOString() }),
        headers: { Prefer: "return=minimal" },
      });
    },

    async getEvent(id) {
      return maybeOne<ChangeEventRow>(
        `/change_events?id=eq.${encodeURIComponent(id)}&select=*&limit=1`,
      );
    },

    async queryEvents(filters, limit, offset) {
      const query: Query = {
        select: "*",
        order: "last_seen_at.desc.nullslast",
        limit,
        offset,
      };
      if (filters.areaId) query.area_id = `eq.${filters.areaId}`;
      if (filters.status) query.status = `eq.${filters.status}`;
      if (filters.classKey) query.class = `eq.${filters.classKey}`;
      if (filters.source) query.source = `eq.${filters.source}`;
      if (filters.tier) query.tier = `eq.${filters.tier}`;
      if (filters.minConfidence !== undefined) {
        query.confidence = `gte.${filters.minConfidence}`;
      }
      if (filters.minAreaHa !== undefined) {
        query.area_ha = `gte.${filters.minAreaHa}`;
      }
      if (filters.from) query.last_seen_at = `gte.${filters.from}`;
      if (filters.to) query.first_detected_at = `lte.${filters.to}`;
      const { response, body } = await request(
        `${restBase}/change_events${buildQuery(query)}`,
        { headers: { Prefer: "count=exact" } },
      );
      if (!response.ok) {
        throw new MonitorStoreError("MONITOR_STORAGE_ERROR", "Could not list events.");
      }
      const total = Number(response.headers.get("content-range")?.split("/")[1] ?? 0);
      return { rows: Array.isArray(body) ? (body as ChangeEventRow[]) : [], total };
    },

    async addObservation(input) {
      await rest("/event_observations", {
        method: "POST",
        body: JSON.stringify({ created_at: new Date().toISOString(), ...input }),
        headers: { Prefer: "return=minimal" },
      });
    },

    async listObservations(eventId) {
      const body = (await rest(
        `/event_observations?event_id=eq.${encodeURIComponent(eventId)}&select=*&order=scene_date.asc&limit=500`,
      )) as EventObservation[] | null;
      return body ?? [];
    },

    async listObservationsForEvents(eventIds) {
      const unique = [...new Set(eventIds)];
      const out: EventObservation[] = [];
      for (let i = 0; i < unique.length; i += MONITOR_WRITE_CHUNK) {
        const chunk = unique.slice(i, i + MONITOR_WRITE_CHUNK);
        const body = (await rest(
          `/event_observations?event_id=in.(${chunk.join(",")})&select=*&limit=20000`,
        )) as EventObservation[] | null;
        if (Array.isArray(body)) out.push(...body);
      }
      return out;
    },

    async bulkInsertEvents(rows) {
      if (rows.length === 0) return [];
      const body = (await rest("/change_events", {
        method: "POST",
        body: JSON.stringify(rows),
      })) as ChangeEventRow[] | null;
      return Array.isArray(body) ? body : [];
    },

    async bulkUpdateEvents(updates) {
      for (let i = 0; i < updates.length; i += MONITOR_WRITE_CHUNK) {
        const chunk = updates.slice(i, i + MONITOR_WRITE_CHUNK);
        await Promise.all(
          chunk.map((update) =>
            rest(`/change_events?id=eq.${encodeURIComponent(update.id)}`, {
              method: "PATCH",
              body: JSON.stringify({
                ...update.patch,
                updated_at: new Date().toISOString(),
              }),
              headers: { Prefer: "return=minimal" },
            }),
          ),
        );
      }
    },

    async bulkUpsertObservations(rows) {
      if (rows.length === 0) return;
      for (let i = 0; i < rows.length; i += MONITOR_WRITE_CHUNK) {
        const chunk = rows.slice(i, i + MONITOR_WRITE_CHUNK);
        await rest("/event_observations?on_conflict=event_id,run_id", {
          method: "POST",
          body: JSON.stringify(
            chunk.map((row) => ({ created_at: new Date().toISOString(), ...row })),
          ),
          headers: {
            Prefer: "resolution=merge-duplicates,return=minimal",
          },
        });
      }
    },

    async deleteNonUrbanEngineEvents() {
      const filter = "or=(evidence.is.null,evidence->>engine.neq.urban-v1)";
      const total = await count("change_events", { [filter]: undefined } as never);
      await rest(`/change_events?${filter}`, { method: "DELETE", headers: { Prefer: "return=minimal" } });
      return total;
    },

    async resetAreaResults(areaId) {
      // Explicit observation delete keeps old databases without ON DELETE
      // CASCADE clean too; events are removed afterwards.
      const existing = (await rest(
        `/change_events?area_id=eq.${encodeURIComponent(areaId)}&select=id&limit=5000`,
      )) as Array<{ id: string }> | null;
      const ids = (existing ?? []).map((row) => row.id);
      for (let i = 0; i < ids.length; i += MONITOR_WRITE_CHUNK) {
        const chunk = ids.slice(i, i + MONITOR_WRITE_CHUNK);
        await rest(`/event_observations?event_id=in.(${chunk.join(",")})`, {
          method: "DELETE",
          headers: { Prefer: "return=minimal" },
        });
      }
      const events = (await rest(
        `/change_events?area_id=eq.${encodeURIComponent(areaId)}&select=id`,
        { method: "DELETE" },
      )) as Array<{ id: string }> | null;
      const runs = (await rest(
        `/monitor_runs?area_id=eq.${encodeURIComponent(areaId)}&select=id`,
        { method: "DELETE" },
      )) as Array<{ id: string }> | null;
      await rest(`/watch_areas?id=eq.${encodeURIComponent(areaId)}`, {
        method: "PATCH",
        body: JSON.stringify({ last_scene_date: null, last_run_at: null }),
        headers: { Prefer: "return=minimal" },
      });
      return {
        events: Array.isArray(events) ? events.length : 0,
        runs: Array.isArray(runs) ? runs.length : 0,
      };
    },

    async listRecipients(role, activeOnly) {
      const query: Query = { select: "*", order: "created_at.asc" };
      if (role) query.role = `eq.${role}`;
      if (activeOnly) query.active = "eq.true";
      const body = (await rest(`/alert_recipients${buildQuery(query)}`)) as
        | AlertRecipient[]
        | null;
      return body ?? [];
    },

    async addRecipient(input) {
      const body = (await rest("/alert_recipients", {
        method: "POST",
        body: JSON.stringify(input),
      })) as AlertRecipient[] | null;
      if (!Array.isArray(body) || body.length === 0) {
        throw new MonitorStoreError("MONITOR_WRITE_FAILED", "Could not add the recipient.");
      }
      return body[0];
    },

    async updateRecipient(id, patch) {
      await rest(`/alert_recipients?id=eq.${encodeURIComponent(id)}`, {
        method: "PATCH",
        body: JSON.stringify(patch),
        headers: { Prefer: "return=minimal" },
      });
    },

    async deleteRecipient(id) {
      await rest(`/alert_recipients?id=eq.${encodeURIComponent(id)}`, {
        method: "DELETE",
        headers: { Prefer: "return=minimal" },
      });
    },

    async logAlert(input) {
      await rest("/alert_log", {
        method: "POST",
        body: JSON.stringify(input),
        headers: { Prefer: "return=minimal" },
      });
    },

    async alertsToday(kind, dayStartIso) {
      return count("alert_log", {
        kind: `eq.${kind}`,
        status: "eq.sent",
        created_at: `gte.${dayStartIso}`,
      });
    },

    async failureNoticeSent(areaId) {
      const total = await count("alert_log", {
        kind: "eq.failure",
        status: "eq.sent",
        area_id: `eq.${areaId}`,
      });
      return total > 0;
    },

    async ensureBucket(bucket) {
      const { response } = await request(`${storageBase}/bucket`, {
        method: "POST",
        body: JSON.stringify({
          id: bucket,
          name: bucket,
          public: false,
          file_size_limit: 2_000_000,
          allowed_mime_types: ["image/jpeg"],
        }),
      });
      if (response.status === 401 || response.status === 403) {
        throw new MonitorStoreError(
          "MONITOR_STORAGE_FORBIDDEN",
          "Monitoring storage rejected the server credentials.",
          503,
        );
      }
    },

    async uploadObject(bucket, path, body, contentType) {
      const { response } = await request(
        `${storageBase}/object/${bucket}/${path
          .split("/")
          .map(encodeURIComponent)
          .join("/")}`,
        {
          method: "POST",
          headers: { "Content-Type": contentType, "x-upsert": "true" },
          body: new Uint8Array(body),
        },
      );
      if (!response.ok) {
        throw new MonitorStoreError("MONITOR_STORAGE_ERROR", "Could not store evidence.");
      }
    },

    async downloadObject(bucket, path) {
      let response: Response;
      try {
        response = await fetchImpl(
          `${storageBase}/object/${bucket}/${path
            .split("/")
            .map(encodeURIComponent)
            .join("/")}`,
          {
            method: "GET",
            headers: {
              apikey: connection.serviceRoleKey,
              Authorization: `Bearer ${connection.serviceRoleKey}`,
              Accept: "image/jpeg",
            },
            cache: "no-store",
          },
        );
      } catch {
        throw new MonitorStoreError(
          "MONITOR_STORAGE_UNREACHABLE",
          "Monitoring storage is unreachable. Try again shortly.",
          503,
        );
      }
      if (response.status === 401 || response.status === 403) {
        throw new MonitorStoreError(
          "MONITOR_STORAGE_FORBIDDEN",
          "Monitoring storage rejected the server credentials.",
          503,
        );
      }
      if (!response.ok) {
        throw new MonitorStoreError("MONITOR_EVIDENCE_MISSING", "Evidence image not found.", 404);
      }
      return Buffer.from(await response.arrayBuffer());
    },
  };
}

export function monitorStoreFromEnv(env: ServerEnv = getServerEnv()): MonitorStore {
  if (!supabaseConfigured(env)) {
    throw new MonitorStoreError(
      "MONITOR_NOT_CONFIGURED",
      "Monitoring needs SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY.",
      503,
    );
  }
  return createMonitorStore(supabaseConnection(env));
}
