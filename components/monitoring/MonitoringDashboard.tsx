"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { AlertTriangle, ArrowLeft, Plus, Radar, RefreshCw } from "lucide-react";
import Button from "@/components/ui/Button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "@/components/ui/Dialog";
import { cn } from "@/components/ui/cn";
import { useCan } from "@/store/useSession";
import { useDrawStore } from "@/store/useDrawStore";
import MonitorMap from "./MonitorMap";
import EventDrawer from "./EventDrawer";
import { plainClassKey } from "@/lib/monitor/plan";
import {
  CLASS_LABELS,
  EVENT_STATUSES,
  EVENT_STATUS_LABELS,
  MONITOR_CLASS_KEYS,
  MONITOR_LIMITS,
  PRESET_UI_VALUES,
  RECIPIENT_ROLES,
  toUiPreset,
} from "@/lib/monitor/constants";
import type {
  AlertRecipient,
  ChangeEventRow,
  MonitorRun,
  MonitorSettings,
  WatchArea,
} from "@/lib/monitor/types";

interface Summary {
  settings: MonitorSettings;
  counts: {
    areas: number;
    enabledAreas: number;
    dueAreas: number;
    failingAreas: number;
    newEvents: number;
    confirmedEvents: number;
    highConfidenceEvents: number;
    runs: number;
  };
  lastCronAt: string | null;
  lastCronStatus: string | null;
  nextRunAt: string | null;
  areas: WatchArea[];
  events: ChangeEventRow[];
  runs: MonitorRun[];
}

const CLASS_LABEL = CLASS_LABELS as Record<string, string>;
const STATUS_LABEL = EVENT_STATUS_LABELS as Record<string, string>;
const PRESETS = PRESET_UI_VALUES;

function formatDate(value: string | null | undefined): string {
  if (!value) return "—";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleString("en", { dateStyle: "medium", timeStyle: "short" });
}

function shortDate(value: string | null | undefined): string {
  if (!value) return "—";
  return value.slice(0, 10);
}

function StatCard({ label, value, hint }: { label: string; value: string | number; hint?: string }) {
  return (
    <div className="rounded border border-border bg-surface px-3 py-2">
      <p className="mono-nums text-xl font-semibold leading-tight text-text">{value}</p>
      <p className="text-[10px] uppercase tracking-wide text-muted">{label}</p>
      {hint && <p className="mt-0.5 text-[10px] text-muted">{hint}</p>}
    </div>
  );
}

async function api<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, {
    ...init,
    credentials: "same-origin",
    headers: { "Content-Type": "application/json", ...(init?.headers ?? {}) },
  });
  const body = await response.json().catch(() => null);
  if (!response.ok) {
    throw new Error((body as { message?: string } | null)?.message ?? `Request failed (${response.status}).`);
  }
  return body as T;
}

export default function MonitoringDashboard() {
  const canView = useCan("monitor.view");
  const canManage = useCan("monitor.manage");
  const shapes = useDrawStore((state) => state.shapes);
  const savedShapes = useDrawStore((state) => state.savedShapes);

  const [summary, setSummary] = useState<Summary | null>(null);
  const [recipients, setRecipients] = useState<AlertRecipient[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [tab, setTab] = useState<"overview" | "areas" | "runs" | "settings">("overview");
  const [selected, setSelected] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const [filters, setFilters] = useState({
    areaId: "",
    status: "",
    classKey: "",
    tier: "",
    from: "",
    to: "",
  });
  const [sort, setSort] = useState<{ key: "last_seen_at" | "confidence" | "area_ha"; dir: "asc" | "desc" }>({
    key: "last_seen_at",
    dir: "desc",
  });
  const [page, setPage] = useState(0);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [summaryBody, recipientBody] = await Promise.all([
        api<Summary>("/api/monitor/summary"),
        api<{ items: AlertRecipient[] }>("/api/monitor/recipients"),
      ]);
      setSummary(summaryBody);
      setRecipients(recipientBody.items);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't load monitoring data.");
      setSummary(null);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (canView) void load();
  }, [canView, load]);

  const events = useMemo(() => {
    const rows = summary?.events ?? [];
    const filtered = rows.filter((event) => {
      if (filters.areaId && event.area_id !== filters.areaId) return false;
      if (filters.status && event.status !== filters.status) return false;
      if (filters.classKey && event.class !== filters.classKey) return false;
      if (filters.tier && event.tier !== filters.tier) return false;
      if (filters.from && (event.last_date ?? event.first_date ?? "") < filters.from) return false;
      if (filters.to && (event.last_date ?? event.first_date ?? "") > filters.to) return false;
      return true;
    });
    const sorted = [...filtered].sort((a, b) => {
      const direction = sort.dir === "asc" ? 1 : -1;
      if (sort.key === "confidence") return ((a.confidence ?? 0) - (b.confidence ?? 0)) * direction;
      if (sort.key === "area_ha") return ((a.area_ha ?? 0) - (b.area_ha ?? 0)) * direction;
      return (Date.parse(a.last_seen_at ?? a.first_detected_at) - Date.parse(b.last_seen_at ?? b.first_detected_at)) * direction;
    });
    return sorted;
  }, [summary, filters, sort]);

  const pageCount = Math.max(1, Math.ceil(events.length / 20));
  const currentPage = Math.min(page, pageCount - 1);
  const pageRows = events.slice(currentPage * 20, currentPage * 20 + 20);
  const areaById = useMemo(
    () => new Map((summary?.areas ?? []).map((area) => [area.id, area])),
    [summary],
  );

  const mutation = useCallback(
    async (label: string, fn: () => Promise<unknown>) => {
      setBusy(label);
      setError(null);
      try {
        await fn();
        await load();
      } catch (err) {
        setError(err instanceof Error ? err.message : "Action failed.");
      } finally {
        setBusy(null);
      }
    },
    [load],
  );

  if (!canView) {
    return (
      <main className="grid min-h-screen place-items-center bg-bg p-6 text-text">
        <div className="max-w-sm rounded border border-border bg-surface p-6 text-center">
          <Radar className="mx-auto mb-2 text-muted" size={22} />
          <h1 className="text-base font-semibold">Monitoring needs an SSO ID</h1>
          <p className="mt-1 text-xs text-muted">
            Sign in with an SSO account to view watch areas, change events and digests.
          </p>
          <Link href="/login?next=/monitoring" className="mt-3 inline-block rounded bg-accent px-3 py-1.5 text-xs text-accent-fg">
            Sign in
          </Link>
        </div>
      </main>
    );
  }

  const settings = summary?.settings ?? null;

  return (
    <main className="min-h-screen bg-bg text-text">
      <header className="border-b border-border bg-surface">
        <div className="mx-auto flex max-w-[1400px] flex-wrap items-center gap-2 px-3 py-2">
          <Link
            href="/"
            aria-label="Back to the map"
            className="grid h-7 w-7 place-items-center rounded border border-border text-muted hover:text-text"
          >
            <ArrowLeft size={14} />
          </Link>
          <h1 className="flex items-center gap-1.5 text-sm font-semibold">
            <Radar size={15} className="text-accent" /> Urban change monitoring
          </h1>
          <span className="text-[11px] text-muted">
            Last cron {formatDate(summary?.lastCronAt)}
            {summary?.lastCronStatus ? ` · ${summary.lastCronStatus}` : ""}
          </span>
          <div className="ml-auto flex items-center gap-2">
            <nav aria-label="Monitoring tabs" className="flex rounded border border-border">
              {(["overview", "areas", "runs", "settings"] as const).map((item) => (
                <button
                  key={item}
                  type="button"
                  onClick={() => setTab(item)}
                  aria-pressed={tab === item}
                  className={cn(
                    "px-2.5 py-1 text-[11px] capitalize transition-colors duration-150",
                    tab === item ? "bg-accent-soft text-accent" : "text-muted hover:text-text",
                  )}
                >
                  {item}
                </button>
              ))}
            </nav>
            <Button
              type="button"
              variant="ghost"
              size="icon"
              aria-label="Refresh monitoring"
              disabled={loading}
              onClick={() => void load()}
            >
              <RefreshCw size={14} className={loading ? "animate-spin" : undefined} />
            </Button>
          </div>
        </div>
      </header>

      <div className="mx-auto flex max-w-[1400px] flex-col gap-3 p-3">
        {error && (
          <p role="alert" className="flex items-center gap-1.5 rounded border border-danger/30 bg-danger/10 px-2 py-1.5 text-[11px] text-danger">
            <AlertTriangle size={13} /> {error}
          </p>
        )}

        {loading && !summary && <p className="text-xs text-muted">Loading monitoring data…</p>}

        {summary && tab === "overview" && (
          <>
            <section className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-5">
              <StatCard label="Watch areas" value={summary.counts.areas} hint={`${summary.counts.enabledAreas} enabled · ${summary.counts.dueAreas} due`} />
              <StatCard label="New events" value={summary.counts.newEvents} />
              <StatCard label="Confirmed" value={summary.counts.confirmedEvents} />
              <StatCard label="High confidence" value={summary.counts.highConfidenceEvents} />
              <StatCard label="Next run" value={summary.nextRunAt ? formatDate(summary.nextRunAt) : "—"} hint={`${summary.counts.failingAreas} area(s) failing`} />
            </section>

            <section className="grid gap-3 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.1fr)]">
              <div className="h-[340px]">
                <MonitorMap areas={summary.areas} events={summary.events} onSelectEvent={setSelected} />
              </div>

              <div className="min-w-0 rounded border border-border bg-surface">
                <div className="flex flex-wrap items-end gap-1.5 border-b border-border px-2 py-1.5">
                  <label className="flex flex-col gap-0.5 text-[10px] text-muted">
                    Area
                    <select
                      value={filters.areaId}
                      onChange={(e) => {
                        setFilters((f) => ({ ...f, areaId: e.target.value }));
                        setPage(0);
                      }}
                      className="h-6 rounded border border-border bg-surface px-1 text-[11px] text-text"
                    >
                      <option value="">All areas</option>
                      {summary.areas.map((area) => (
                        <option key={area.id} value={area.id}>
                          {area.name}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="flex flex-col gap-0.5 text-[10px] text-muted">
                    Status
                    <select
                      value={filters.status}
                      onChange={(e) => {
                        setFilters((f) => ({ ...f, status: e.target.value }));
                        setPage(0);
                      }}
                      className="h-6 rounded border border-border bg-surface px-1 text-[11px] text-text"
                    >
                      <option value="">All</option>
                      {EVENT_STATUSES.map((value) => (
                        <option key={value} value={value}>
                          {STATUS_LABEL[value]}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="flex flex-col gap-0.5 text-[10px] text-muted">
                    Class
                    <select
                      value={filters.classKey}
                      onChange={(e) => {
                        setFilters((f) => ({ ...f, classKey: e.target.value }));
                        setPage(0);
                      }}
                      className="h-6 rounded border border-border bg-surface px-1 text-[11px] text-text"
                    >
                      <option value="">All</option>
                      {Object.keys(CLASS_LABEL).map((value) => (
                        <option key={value} value={value}>
                          {CLASS_LABEL[value]}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="flex flex-col gap-0.5 text-[10px] text-muted">
                    Confidence
                    <select
                      value={filters.tier}
                      onChange={(e) => {
                        setFilters((f) => ({ ...f, tier: e.target.value }));
                        setPage(0);
                      }}
                      className="h-6 rounded border border-border bg-surface px-1 text-[11px] text-text"
                    >
                      <option value="">All</option>
                      <option value="high">High</option>
                      <option value="medium">Medium</option>
                      <option value="low">Low</option>
                    </select>
                  </label>
                  <label className="flex flex-col gap-0.5 text-[10px] text-muted">
                    From
                    <input
                      type="date"
                      value={filters.from}
                      onChange={(e) => {
                        setFilters((f) => ({ ...f, from: e.target.value }));
                        setPage(0);
                      }}
                      className="h-6 rounded border border-border bg-surface px-1 text-[11px] text-text"
                    />
                  </label>
                  <label className="flex flex-col gap-0.5 text-[10px] text-muted">
                    To
                    <input
                      type="date"
                      value={filters.to}
                      onChange={(e) => {
                        setFilters((f) => ({ ...f, to: e.target.value }));
                        setPage(0);
                      }}
                      className="h-6 rounded border border-border bg-surface px-1 text-[11px] text-text"
                    />
                  </label>
                  <span className="ml-auto text-[10px] text-muted">{events.length} events</span>
                </div>

                <div className="overflow-x-auto">
                  <table className="w-full min-w-[520px] border-collapse text-[11px]">
                    <thead>
                      <tr className="text-left text-[10px] uppercase tracking-wide text-muted">
                        <th className="px-2 py-1">Change</th>
                        <th className="px-2 py-1">Area</th>
                        <th className="px-2 py-1">
                          <button
                            type="button"
                            className="uppercase tracking-wide"
                            onClick={() => setSort((s) => ({ key: "area_ha", dir: s.key === "area_ha" && s.dir === "desc" ? "asc" : "desc" }))}
                          >
                            ha {sort.key === "area_ha" ? (sort.dir === "desc" ? "↓" : "↑") : ""}
                          </button>
                        </th>
                        <th className="px-2 py-1">Confidence</th>
                        <th className="px-2 py-1">
                          <button
                            type="button"
                            className="uppercase tracking-wide"
                            onClick={() => setSort((s) => ({ key: "last_seen_at", dir: s.key === "last_seen_at" && s.dir === "desc" ? "asc" : "desc" }))}
                          >
                            Last seen {sort.key === "last_seen_at" ? (sort.dir === "desc" ? "↓" : "↑") : ""}
                          </button>
                        </th>
                      </tr>
                    </thead>
                    <tbody>
                      {pageRows.map((event) => (
                        <tr
                          key={event.id}
                          tabIndex={0}
                          role="button"
                          onClick={() => setSelected(event.id)}
                          onKeyDown={(e) => {
                            if (e.key === "Enter" || e.key === " ") setSelected(event.id);
                          }}
                          className="cursor-pointer border-t border-border hover:bg-surface-2"
                        >
                          <td className="px-2 py-1">
                            <span className="text-text">{plainClassKey(event.class)}</span>
                            <span className="ml-1 text-[10px] text-muted">{STATUS_LABEL[event.status] ?? event.status}</span>
                          </td>
                          <td className="max-w-[9rem] truncate px-2 py-1 text-muted">{areaById.get(event.area_id)?.name ?? "—"}</td>
                          <td className="mono-nums px-2 py-1">{event.area_ha?.toFixed(2) ?? "—"}</td>
                          <td className="px-2 py-1 capitalize">{event.tier ?? "—"}</td>
                          <td className="mono-nums px-2 py-1 text-muted">{shortDate(event.last_date)}</td>
                        </tr>
                      ))}
                      {pageRows.length === 0 && (
                        <tr>
                          <td colSpan={5} className="px-2 py-4 text-center text-[11px] text-muted">
                            No events match these filters.
                          </td>
                        </tr>
                      )}
                    </tbody>
                  </table>
                </div>

                <div className="flex items-center justify-between border-t border-border px-2 py-1.5 text-[10px] text-muted">
                  <span>
                    Page {currentPage + 1} of {pageCount}
                  </span>
                  <div className="flex gap-1">
                    <Button size="sm" className="h-6 px-2 text-[10px]" disabled={currentPage === 0} onClick={() => setPage(currentPage - 1)}>
                      Prev
                    </Button>
                    <Button size="sm" className="h-6 px-2 text-[10px]" disabled={currentPage >= pageCount - 1} onClick={() => setPage(currentPage + 1)}>
                      Next
                    </Button>
                  </div>
                </div>
              </div>
            </section>
          </>
        )}

        {summary && tab === "areas" && (
          <AreasTab
            areas={summary.areas}
            canManage={canManage}
            busy={busy}
            shapes={shapes}
            savedShapes={savedShapes}
            onMutate={mutation}
            onRefresh={() => void load()}
          />
        )}

        {summary && tab === "runs" && <RunsTab runs={summary.runs} areas={areaById} />}

        {summary && tab === "settings" && (
          <SettingsTab
            settings={settings}
            recipients={recipients}
            areas={summary.areas}
            canManage={canManage}
            busy={busy}
            onMutate={mutation}
          />
        )}
      </div>

      {selected && summary && (
        <EventDrawer
          eventId={selected}
          areas={summary.areas}
          settings={settings}
          canManage={canManage}
          authorityConfigured={recipients.some((r) => r.role === "authority" && r.active)}
          onClose={() => setSelected(null)}
          onChanged={() => void load()}
        />
      )}
    </main>
  );
}

/* ------------------------------------------------------------------ areas */

function skipText(reason: string | null): string {
  switch (reason) {
    case "NO_NEW_SCENE":
      return "no newer clear scene";
    case "NO_BASELINE":
      return "no clear baseline scene";
    case "LOW_COVERAGE":
      return "too little valid data";
    case "BUDGET":
      return "monitoring render budget reached";
    default:
      return reason ?? "no change detected";
  }
}

function AreasTab({
  areas,
  canManage,
  busy,
  shapes,
  savedShapes,
  onMutate,
  onRefresh,
}: {
  areas: WatchArea[];
  canManage: boolean;
  busy: string | null;
  shapes: { id: string; geometry: GeoJSON.Polygon; name?: string }[];
  savedShapes: { id: string; geometry: GeoJSON.Polygon; name: string }[];
  onMutate: (label: string, fn: () => Promise<unknown>) => Promise<void>;
  onRefresh: () => void;
}) {
  const [addOpen, setAddOpen] = useState(false);
  const [editing, setEditing] = useState<WatchArea | null>(null);
  const [runningId, setRunningId] = useState<string | null>(null);
  const [results, setResults] = useState<Record<string, string>>({});

  const runNow = async (area: WatchArea) => {
    setRunningId(area.id);
    setResults((current) => ({ ...current, [area.id]: "" }));
    try {
      const outcome = await api<{
        status: string;
        newEvents: number;
        seenEvents: number;
        skipReason: string | null;
        error?: string;
        stage?: string;
      }>(`/api/monitor/areas/${area.id}/run`, { method: "POST" });
      const text =
        outcome.status === "skipped"
          ? `Skipped: ${skipText(outcome.skipReason)}.`
          : outcome.status === "failed"
            ? `Failed while ${outcome.stage ?? "running"}: ${outcome.error ?? "Copernicus rejected the request"}.`
            : `Done: ${outcome.newEvents} new, ${outcome.seenEvents} seen events.`;
      setResults((current) => ({ ...current, [area.id]: text }));
    } catch (error) {
      const message = error instanceof Error ? error.message : "Run failed.";
      setResults((current) => ({
        ...current,
        [area.id]: /already/i.test(message) ? "Already running" : message,
      }));
    } finally {
      setRunningId(null);
      onRefresh();
    }
  };

  return (
    <section className="flex flex-col gap-2">
      <div className="flex items-center gap-2">
        <h2 className="section-label">Watch areas</h2>
        <Button
          size="sm"
          className="ml-auto h-7 px-2 text-[11px]"
          disabled={!canManage}
          onClick={() => setAddOpen(true)}
        >
          <Plus size={12} /> Add area
        </Button>
      </div>

      <div className="overflow-x-auto rounded border border-border bg-surface">
        <table className="w-full min-w-[760px] border-collapse text-[11px]">
          <thead>
            <tr className="text-left text-[10px] uppercase tracking-wide text-muted">
              <th className="px-2 py-1.5">Area</th>
              <th className="px-2 py-1.5">Status</th>
              <th className="px-2 py-1.5">Cadence</th>
              <th className="px-2 py-1.5">Last run</th>
              <th className="px-2 py-1.5">Next run</th>
              <th className="px-2 py-1.5">Failures</th>
              <th className="px-2 py-1.5">Actions</th>
            </tr>
          </thead>
          <tbody>
            {areas.map((area) => (
              <tr key={area.id} className="border-t border-border align-top">
                <td className="px-2 py-1.5">
                  <p className="font-medium text-text">{area.name}</p>
                  <p className="text-[10px] text-muted">
                    {((area.area_km2 ?? 0) * 100).toFixed(1)} ha · {toUiPreset(area.preset) ?? area.preset} · min {area.min_patch_ha} ha · classes{" "}
                    {area.classes.join(", ")}
                  </p>
                  {(results[area.id] || area.running_since) && (
                    <p className="mt-0.5 text-[10px] text-accent" role="status">
                      {results[area.id] || "Already running"}
                    </p>
                  )}
                </td>
                <td className="px-2 py-1.5">
                  <span className={cn("rounded px-1.5 py-0.5 text-[10px]", area.enabled ? "bg-accent-soft text-accent" : "bg-surface-2 text-muted")}>
                    {area.enabled ? "enabled" : "disabled"}
                  </span>
                </td>
                <td className="mono-nums px-2 py-1.5">{area.cadence_days}d</td>
                <td className="px-2 py-1.5 text-muted">{formatDate(area.last_run_at)}</td>
                <td className="px-2 py-1.5 text-muted">{formatDate(area.next_run_at)}</td>
                <td className={cn("mono-nums px-2 py-1.5", area.consecutive_failures > 0 && "text-warning")}>
                  {area.consecutive_failures}
                </td>
                <td className="px-2 py-1.5">
                  {canManage && (
                    <div className="flex flex-wrap gap-1">
                      <Button
                        size="sm"
                        className="h-6 px-1.5 text-[10px]"
                        disabled={Boolean(area.running_since) || runningId === area.id}
                        title={area.running_since ? "A run already holds the lease for this area" : undefined}
                        onClick={() => {
                          if (!window.confirm(`Run ${area.name} now?`)) return;
                          void runNow(area);
                        }}
                      >
                        {area.running_since
                          ? "Already running"
                          : runningId === area.id
                            ? "Running…"
                            : "Run now"}
                      </Button>
                      <Button size="sm" className="h-6 px-1.5 text-[10px]" onClick={() => setEditing(area)}>
                        Edit
                      </Button>
                      <Button
                        size="sm"
                        className="h-6 px-1.5 text-[10px]"
                        disabled={busy === `toggle-${area.id}`}
                        onClick={() =>
                          void onMutate(`toggle-${area.id}`, () =>
                            api(`/api/monitor/areas/${area.id}`, {
                              method: "PATCH",
                              body: JSON.stringify({ enabled: !area.enabled }),
                            }),
                          )
                        }
                      >
                        {area.enabled ? "Disable" : "Enable"}
                      </Button>
                      <Button
                        size="sm"
                        className="h-6 px-1.5 text-[10px] text-danger"
                        disabled={busy === `delete-${area.id}`}
                        onClick={() => {
                          if (!window.confirm(`Delete ${area.name} and all its events?`)) return;
                          void onMutate(`delete-${area.id}`, () =>
                            api(`/api/monitor/areas/${area.id}`, { method: "DELETE" }),
                          );
                        }}
                      >
                        Delete
                      </Button>
                    </div>
                  )}
                </td>
              </tr>
            ))}
            {areas.length === 0 && (
              <tr>
                <td colSpan={7} className="px-2 py-4 text-center text-[11px] text-muted">
                  No watch areas yet. Add one from a drawn or saved shape.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>

      <AreaDialog
        open={addOpen}
        onOpenChange={setAddOpen}
        shapes={shapes}
        savedShapes={savedShapes}
        onSave={(body) =>
          onMutate("add-area", () =>
            api("/api/monitor/areas", { method: "POST", body: JSON.stringify(body) }),
          ).then(() => setAddOpen(false))
        }
      />
      {editing && (
        <EditAreaDialog
          area={editing}
          onClose={() => setEditing(null)}
          onSave={async (patch) => {
            await onMutate(`edit-${editing.id}`, () =>
              api(`/api/monitor/areas/${editing.id}`, {
                method: "PATCH",
                body: JSON.stringify(patch),
              }),
            );
            setEditing(null);
          }}
        />
      )}
    </section>
  );
}

const AREA_DEFAULTS = {
  cadenceDays: 14,
  baselineDays: 45,
  preset: "medium" as (typeof PRESETS)[number],
  minPatchHa: 0.1,
  enabled: true,
};

function areaFormError(values: {
  name: string;
  cadenceDays: number;
  baselineDays: number;
  minPatchHa: number;
  classes: readonly string[];
}): string | null {
  const name = values.name.trim();
  if (name.length < 1 || name.length > MONITOR_LIMITS.nameMax) {
    return `Name must be 1-${MONITOR_LIMITS.nameMax} characters.`;
  }
  if (
    !Number.isFinite(values.cadenceDays) ||
    values.cadenceDays < MONITOR_LIMITS.cadenceMin ||
    values.cadenceDays > MONITOR_LIMITS.cadenceMax
  ) {
    return `Cadence must be ${MONITOR_LIMITS.cadenceMin}-${MONITOR_LIMITS.cadenceMax} days.`;
  }
  if (
    !Number.isFinite(values.baselineDays) ||
    values.baselineDays < MONITOR_LIMITS.baselineMin ||
    values.baselineDays > MONITOR_LIMITS.baselineMax
  ) {
    return `Baseline must be ${MONITOR_LIMITS.baselineMin}-${MONITOR_LIMITS.baselineMax} days.`;
  }
  if (
    !Number.isFinite(values.minPatchHa) ||
    values.minPatchHa < MONITOR_LIMITS.minPatchMin ||
    values.minPatchHa > MONITOR_LIMITS.minPatchMax
  ) {
    return `Minimum patch must be ${MONITOR_LIMITS.minPatchMin}-${MONITOR_LIMITS.minPatchMax} ha.`;
  }
  if (values.classes.length === 0) return "Choose at least one class.";
  return null;
}

function ShapeChoice({
  shapes,
  savedShapes,
  value,
  onChange,
}: {
  shapes: { id: string; geometry: GeoJSON.Polygon; name?: string }[];
  savedShapes: { id: string; geometry: GeoJSON.Polygon; name: string }[];
  value: string;
  onChange: (value: string) => void;
}) {
  return (
    <select
      value={value}
      onChange={(e) => onChange(e.target.value)}
      className="h-7 w-full rounded border border-border bg-surface px-2 text-xs text-text"
    >
      <option value="">Choose a drawn or saved shape…</option>
      {shapes.map((shape) => (
        <option key={`d-${shape.id}`} value={`d:${shape.id}`}>
          Drawn · {shape.name || shape.id}
        </option>
      ))}
      {savedShapes.map((shape) => (
        <option key={`s-${shape.id}`} value={`s:${shape.id}`}>
          Saved · {shape.name}
        </option>
      ))}
    </select>
  );
}

function AreaDialog({
  open,
  onOpenChange,
  shapes,
  savedShapes,
  onSave,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  shapes: { id: string; geometry: GeoJSON.Polygon; name?: string }[];
  savedShapes: { id: string; geometry: GeoJSON.Polygon; name: string }[];
  onSave: (body: Record<string, unknown>) => Promise<void>;
}) {
  const [shapeKey, setShapeKey] = useState("");
  const [name, setName] = useState("");
  const [cadenceDays, setCadenceDays] = useState(AREA_DEFAULTS.cadenceDays);
  const [baselineDays, setBaselineDays] = useState(AREA_DEFAULTS.baselineDays);
  const [preset, setPreset] = useState<(typeof PRESETS)[number]>(AREA_DEFAULTS.preset);
  const [minPatchHa, setMinPatchHa] = useState(AREA_DEFAULTS.minPatchHa);
  const [classes, setClasses] = useState<string[]>(["builtup_increase", "veg_loss"]);
  const [saving, setSaving] = useState(false);

  const formError = areaFormError({ name, cadenceDays, baselineDays, minPatchHa, classes });

  const pickGeometry = (): GeoJSON.Polygon | null => {
    if (!shapeKey) return null;
    const [kind, id] = shapeKey.split(":");
    const source = kind === "d" ? shapes : savedShapes;
    return source.find((shape) => shape.id === id)?.geometry ?? null;
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogTitle>Add a watch area</DialogTitle>
        <DialogDescription>
          Pick a drawn or saved shape. Areas are limited to 100 km² and 25 km per bounding-box side.
        </DialogDescription>
        <div className="mt-3 flex flex-col gap-2">
          <label className="flex flex-col gap-0.5 text-[11px] text-muted">
            Shape
            <ShapeChoice shapes={shapes} savedShapes={savedShapes} value={shapeKey} onChange={setShapeKey} />
          </label>
          <label className="flex flex-col gap-0.5 text-[11px] text-muted">
            Name
            <input
              value={name}
              onChange={(e) => setName(e.target.value)}
              maxLength={MONITOR_LIMITS.nameMax}
              className="h-7 rounded border border-border bg-surface px-2 text-xs text-text"
            />
          </label>
          <div className="grid grid-cols-2 gap-2">
            <label className="flex flex-col gap-0.5 text-[11px] text-muted">
              Cadence (days)
              <input type="number" min={MONITOR_LIMITS.cadenceMin} max={MONITOR_LIMITS.cadenceMax} value={cadenceDays} onChange={(e) => setCadenceDays(Number(e.target.value))} className="h-7 rounded border border-border bg-surface px-2 text-xs text-text" />
            </label>
            <label className="flex flex-col gap-0.5 text-[11px] text-muted">
              Baseline (days)
              <input type="number" min={MONITOR_LIMITS.baselineMin} max={MONITOR_LIMITS.baselineMax} value={baselineDays} onChange={(e) => setBaselineDays(Number(e.target.value))} className="h-7 rounded border border-border bg-surface px-2 text-xs text-text" />
            </label>
            <label className="flex flex-col gap-0.5 text-[11px] text-muted">
              Preset
              <select value={preset} onChange={(e) => setPreset(e.target.value as (typeof PRESETS)[number])} className="h-7 rounded border border-border bg-surface px-2 text-xs text-text">
                {PRESETS.map((value) => (
                  <option key={value}>{value}</option>
                ))}
              </select>
            </label>
            <label className="flex flex-col gap-0.5 text-[11px] text-muted">
              Minimum patch (ha)
              <input type="number" min={MONITOR_LIMITS.minPatchMin} max={MONITOR_LIMITS.minPatchMax} step={0.01} value={minPatchHa} onChange={(e) => setMinPatchHa(Number(e.target.value))} className="h-7 rounded border border-border bg-surface px-2 text-xs text-text" />
            </label>
          </div>
          <fieldset className="text-[11px] text-muted">
            <legend className="mb-1">Classes</legend>
            <div className="flex flex-wrap gap-2">
              {MONITOR_CLASS_KEYS.map((key) => (
                <label key={key} className="inline-flex items-center gap-1 text-text">
                  <input
                    type="checkbox"
                    checked={classes.includes(key)}
                    onChange={(e) =>
                      setClasses((current) =>
                        e.target.checked ? [...current, key] : current.filter((item) => item !== key),
                      )
                    }
                  />
                  {CLASS_LABEL[key] ?? key}
                </label>
              ))}
            </div>
          </fieldset>
          {formError && (
            <p className="text-[10px] text-danger" role="alert">
              {formError}
            </p>
          )}
          <Button
            variant="primary"
            size="sm"
            className="mt-1 h-7 self-end px-2 text-[11px]"
            disabled={saving || !shapeKey || formError !== null}
            onClick={() => {
              const geometry = pickGeometry();
              if (!geometry) return;
              setSaving(true);
              void onSave({
                name: name.trim(),
                geometry,
                cadenceDays,
                baselineDays,
                preset,
                minPatchHa,
                classes,
                level: "custom",
              }).finally(() => setSaving(false));
            }}
          >
            {saving ? "Saving…" : "Add area"}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

function EditAreaDialog({
  area,
  onClose,
  onSave,
}: {
  area: WatchArea;
  onClose: () => void;
  onSave: (patch: Record<string, unknown>) => Promise<void>;
}) {
  const [name, setName] = useState(area.name);
  const [cadenceDays, setCadenceDays] = useState(area.cadence_days);
  const [baselineDays, setBaselineDays] = useState(area.baseline_days);
  const [preset, setPreset] = useState<(typeof PRESETS)[number]>(toUiPreset(area.preset) ?? "medium");
  const [minPatchHa, setMinPatchHa] = useState(area.min_patch_ha);
  const [classes, setClasses] = useState<string[]>(area.classes);
  const [saving, setSaving] = useState(false);
  const formError = areaFormError({ name, cadenceDays, baselineDays, minPatchHa, classes });

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent>
        <DialogTitle>Edit {area.name}</DialogTitle>
        <div className="mt-3 flex flex-col gap-2">
          <label className="flex flex-col gap-0.5 text-[11px] text-muted">
            Name
            <input value={name} onChange={(e) => setName(e.target.value)} maxLength={MONITOR_LIMITS.nameMax} className="h-7 rounded border border-border bg-surface px-2 text-xs text-text" />
          </label>
          <div className="grid grid-cols-2 gap-2">
            <label className="flex flex-col gap-0.5 text-[11px] text-muted">
              Cadence (days)
              <input type="number" min={MONITOR_LIMITS.cadenceMin} max={MONITOR_LIMITS.cadenceMax} value={cadenceDays} onChange={(e) => setCadenceDays(Number(e.target.value))} className="h-7 rounded border border-border bg-surface px-2 text-xs text-text" />
            </label>
            <label className="flex flex-col gap-0.5 text-[11px] text-muted">
              Baseline (days)
              <input type="number" min={MONITOR_LIMITS.baselineMin} max={MONITOR_LIMITS.baselineMax} value={baselineDays} onChange={(e) => setBaselineDays(Number(e.target.value))} className="h-7 rounded border border-border bg-surface px-2 text-xs text-text" />
            </label>
            <label className="flex flex-col gap-0.5 text-[11px] text-muted">
              Preset
              <select value={preset} onChange={(e) => setPreset(e.target.value as (typeof PRESETS)[number])} className="h-7 rounded border border-border bg-surface px-2 text-xs text-text">
                {PRESETS.map((value) => (
                  <option key={value}>{value}</option>
                ))}
              </select>
            </label>
            <label className="flex flex-col gap-0.5 text-[11px] text-muted">
              Minimum patch (ha)
              <input type="number" min={MONITOR_LIMITS.minPatchMin} max={MONITOR_LIMITS.minPatchMax} step={0.01} value={minPatchHa} onChange={(e) => setMinPatchHa(Number(e.target.value))} className="h-7 rounded border border-border bg-surface px-2 text-xs text-text" />
            </label>
          </div>
          <fieldset className="text-[11px] text-muted">
            <legend className="mb-1">Classes</legend>
            <div className="flex flex-wrap gap-2">
              {MONITOR_CLASS_KEYS.map((key) => (
                <label key={key} className="inline-flex items-center gap-1 text-text">
                  <input
                    type="checkbox"
                    checked={classes.includes(key)}
                    onChange={(e) =>
                      setClasses((current) =>
                        e.target.checked ? [...current, key] : current.filter((item) => item !== key),
                      )
                    }
                  />
                  {CLASS_LABEL[key] ?? key}
                </label>
              ))}
            </div>
          </fieldset>
          {formError && (
            <p className="text-[10px] text-danger" role="alert">
              {formError}
            </p>
          )}
          <Button
            variant="primary"
            size="sm"
            className="mt-1 h-7 self-end px-2 text-[11px]"
            disabled={saving || formError !== null}
            onClick={() => {
              setSaving(true);
              void onSave({
                name: name.trim(),
                cadenceDays,
                baselineDays,
                preset,
                minPatchHa,
                classes,
              }).finally(() => setSaving(false));
            }}
          >
            {saving ? "Saving…" : "Save changes"}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

/* ------------------------------------------------------------------- runs */

function RunsTab({ runs, areas }: { runs: MonitorRun[]; areas: Map<string, WatchArea> }) {
  return (
    <section className="overflow-x-auto rounded border border-border bg-surface">
      <table className="w-full min-w-[760px] border-collapse text-[11px]">
        <thead>
          <tr className="text-left text-[10px] uppercase tracking-wide text-muted">
            <th className="px-2 py-1.5">Started</th>
            <th className="px-2 py-1.5">Area</th>
            <th className="px-2 py-1.5">Status</th>
            <th className="px-2 py-1.5">Trigger</th>
            <th className="px-2 py-1.5">Dates</th>
            <th className="px-2 py-1.5">Analysed</th>
            <th className="px-2 py-1.5">New / seen</th>
            <th className="px-2 py-1.5">Detail</th>
          </tr>
        </thead>
        <tbody>
          {runs.map((run) => (
            <tr key={run.id} className="border-t border-border align-top">
              <td className="px-2 py-1.5 text-muted">{formatDate(run.started_at)}</td>
              <td className="px-2 py-1.5">{areas.get(run.area_id)?.name ?? run.area_id.slice(0, 8)}</td>
              <td className="px-2 py-1.5 capitalize">
                <span
                  className={cn(
                    "rounded px-1.5 py-0.5 text-[10px]",
                    run.status === "succeeded"
                      ? "bg-accent-soft text-accent"
                      : run.status === "failed"
                        ? "bg-danger/10 text-danger"
                        : "bg-surface-2 text-muted",
                  )}
                >
                  {run.status}
                </span>
              </td>
              <td className="px-2 py-1.5 text-muted">{run.trigger}</td>
              <td className="mono-nums px-2 py-1.5 text-muted">
                {run.date_a ?? "—"} → {run.date_b ?? "—"}
              </td>
              <td className="mono-nums px-2 py-1.5">{run.analysed_pct !== null ? `${run.analysed_pct.toFixed(1)}%` : "—"}</td>
              <td className="mono-nums px-2 py-1.5">
                {run.events_new} / {run.events_seen}
              </td>
              <td className="max-w-[18rem] px-2 py-1.5 text-[10px] text-muted">
                {run.error
                  ? `Stage: ${
                      (run.stats?.debug as { stage?: string } | undefined)?.stage ??
                      run.stage ??
                      "unknown"
                    }. Copernicus said: ${
                      (run.stats?.debug as { upstream?: string } | undefined)?.upstream ??
                      run.error
                    }`
                  : String(run.stats?.skip_reason ?? "—")}
              </td>
            </tr>
          ))}
          {runs.length === 0 && (
            <tr>
              <td colSpan={8} className="px-2 py-4 text-center text-[11px] text-muted">
                No runs yet.
              </td>
            </tr>
          )}
        </tbody>
      </table>
    </section>
  );
}

/* --------------------------------------------------------------- settings */

function SettingsTab({
  settings,
  recipients,
  areas,
  canManage,
  busy,
  onMutate,
}: {
  settings: MonitorSettings | null;
  recipients: AlertRecipient[];
  areas: WatchArea[];
  canManage: boolean;
  busy: string | null;
  onMutate: (label: string, fn: () => Promise<unknown>) => Promise<void>;
}) {
  const [form, setForm] = useState<Partial<MonitorSettings>>(settings ?? {});
  const [email, setEmail] = useState("");
  const [kind, setKind] = useState<"admin" | "authority">("authority");
  const [consent, setConsent] = useState(false);
  const [checkAreaId, setCheckAreaId] = useState(areas[0]?.id ?? "");
  const [checking, setChecking] = useState(false);
  const [checkResult, setCheckResult] = useState<{
    catalogue?: { ok: boolean; scenes?: number; from?: string | null; to?: string | null; message?: string; stage?: string };
    storage?: { ok: boolean; message: string } | null;
  } | null>(null);

  useEffect(() => {
    if (!checkAreaId && areas[0]) setCheckAreaId(areas[0].id);
  }, [areas, checkAreaId]);

  const runConnectionCheck = async () => {
    if (!checkAreaId) return;
    setChecking(true);
    setCheckResult(null);
    try {
      const result = await api<{
        catalogue: { ok: boolean; scenes?: number; from?: string | null; to?: string | null; message?: string; stage?: string };
        storage: { ok: boolean; message: string } | null;
      }>("/api/monitor/check", {
        method: "POST",
        body: JSON.stringify({ areaId: checkAreaId, storage: true }),
      });
      setCheckResult(result);
    } catch (error) {
      setCheckResult({
        catalogue: {
          ok: false,
          stage: "check",
          message: error instanceof Error ? error.message : "Check failed.",
        },
      });
    } finally {
      setChecking(false);
    }
  };

  useEffect(() => {
    setForm(settings ?? {});
  }, [settings]);

  if (!settings) return null;
  const toggle = (key: keyof MonitorSettings) => (event: React.ChangeEvent<HTMLInputElement>) =>
    setForm((current) => ({ ...current, [key]: event.target.checked }));
  const number = (key: keyof MonitorSettings) => (event: React.ChangeEvent<HTMLInputElement>) =>
    setForm((current) => ({ ...current, [key]: Number(event.target.value) }));

  return (
    <section className="grid gap-3 lg:grid-cols-2">
      <div className="rounded border border-border bg-surface p-3 lg:col-span-2">
        <h2 className="section-label mb-2">Check connection</h2>
        <div className="flex flex-wrap items-end gap-2 text-[11px]">
          <label className="flex flex-col gap-0.5 text-muted">
            Watch area
            <select
              value={checkAreaId}
              onChange={(e) => setCheckAreaId(e.target.value)}
              className="h-7 min-w-[12rem] rounded border border-border bg-surface px-2 text-xs text-text"
            >
              {areas.map((area) => (
                <option key={area.id} value={area.id}>
                  {area.name}
                </option>
              ))}
            </select>
          </label>
          <Button
            size="sm"
            className="h-7 px-2 text-[11px]"
            disabled={checking || !checkAreaId}
            onClick={() => void runConnectionCheck()}
          >
            {checking ? "Checking…" : "Check connection"}
          </Button>
          <span className="text-[10px] text-muted">
            Catalogue-only search (no processing units) plus a temporary storage write/delete.
          </span>
        </div>
        {checkResult && (
          <div className="mt-2 flex flex-col gap-1 text-[11px]">
            {checkResult.catalogue && (
              <p className={checkResult.catalogue.ok ? "text-text" : "text-danger"}>
                {checkResult.catalogue.ok
                  ? `Found ${checkResult.catalogue.scenes ?? 0} clear scenes between ${
                      checkResult.catalogue.from ?? "—"
                    } and ${checkResult.catalogue.to ?? "—"}.`
                  : `Failed while ${checkResult.catalogue.stage ?? "catalogue"}: ${
                      checkResult.catalogue.message ?? "unknown error"
                    }`}
              </p>
            )}
            {checkResult.storage && (
              <p className={checkResult.storage.ok ? "text-text" : "text-danger"}>
                Storage: {checkResult.storage.message}
              </p>
            )}
          </div>
        )}
      </div>
      <div className="rounded border border-border bg-surface p-3">
        <h2 className="section-label mb-2">Monitor settings</h2>
        <div className="flex flex-col gap-2 text-[11px]">
          {[
            ["monitoring_enabled", "Monitoring enabled (cron runs watch areas)"],
            ["admin_digest_enabled", "Admin digest emails"],
            ["authority_alerts_enabled", "Authority alerts (requires a consented recipient)"],
            ["require_persistence", "Require persistence (seen twice) before the digest"],
          ].map(([key, label]) => (
            <label key={key} className="flex items-center gap-2 text-text">
              <input
                type="checkbox"
                checked={Boolean(form[key as keyof MonitorSettings])}
                onChange={toggle(key as keyof MonitorSettings)}
                disabled={!canManage}
              />
              {label}
            </label>
          ))}
          <div className="grid grid-cols-2 gap-2">
            <label className="flex flex-col gap-0.5 text-muted">
              Digest min confidence
              <input type="number" min={0} max={100} value={Number(form.digest_min_confidence ?? 60)} onChange={number("digest_min_confidence")} disabled={!canManage} className="h-7 rounded border border-border bg-surface px-2 text-xs text-text" />
            </label>
            <label className="flex flex-col gap-0.5 text-muted">
              Immediate confidence
              <input type="number" min={0} max={100} value={Number(form.digest_immediate_confidence ?? 80)} onChange={number("digest_immediate_confidence")} disabled={!canManage} className="h-7 rounded border border-border bg-surface px-2 text-xs text-text" />
            </label>
            <label className="flex flex-col gap-0.5 text-muted">
              Max events per digest
              <input type="number" min={1} max={50} value={Number(form.digest_max_events ?? 10)} onChange={number("digest_max_events")} disabled={!canManage} className="h-7 rounded border border-border bg-surface px-2 text-xs text-text" />
            </label>
          </div>
          <Button
            size="sm"
            variant="primary"
            className="h-7 self-start px-2 text-[11px]"
            disabled={!canManage || busy === "settings"}
            onClick={() =>
              void onMutate("settings", () =>
                api("/api/monitor/settings", {
                  method: "PATCH",
                  body: JSON.stringify({
                    monitoringEnabled: form.monitoring_enabled,
                    adminDigestEnabled: form.admin_digest_enabled,
                    authorityAlertsEnabled: form.authority_alerts_enabled,
                    requirePersistence: form.require_persistence,
                    digestMinConfidence: form.digest_min_confidence,
                    digestImmediateConfidence: form.digest_immediate_confidence,
                    digestMaxEvents: form.digest_max_events,
                  }),
                }),
              )
            }
          >
            Save settings
          </Button>
          <p className="text-[10px] text-muted">
            Authority alerts stay off by default. Enabling them only affects events an SSO user has
            confirmed and explicitly approved for an authority.
          </p>
        </div>
      </div>

      <div className="rounded border border-border bg-surface p-3">
        <h2 className="section-label mb-2">Alert recipients</h2>
        <ul className="flex flex-col gap-1 text-[11px]">
          {recipients.map((recipient) => (
            <li key={recipient.id} className="flex items-center gap-2 rounded border border-border px-2 py-1">
              <span className="min-w-0 flex-1 truncate text-text">{recipient.email}</span>
              <span className="rounded bg-surface-2 px-1 py-0.5 text-[10px] text-muted">{recipient.role}</span>
              <span className={cn("rounded px-1 py-0.5 text-[10px]", recipient.active ? "bg-accent-soft text-accent" : "bg-surface-2 text-muted")}>
                {recipient.active ? "active" : "inactive"}
              </span>
              {canManage && (
                <Button
                  size="sm"
                  className="h-5 px-1 text-[10px]"
                  disabled={busy === `recipient-${recipient.id}`}
                  onClick={() =>
                    void onMutate(`recipient-${recipient.id}`, () =>
                      api(`/api/monitor/recipients/${recipient.id}`, {
                        method: "PATCH",
                        body: JSON.stringify({ active: !recipient.active }),
                      }),
                    )
                  }
                >
                  {recipient.active ? "Deactivate" : "Activate"}
                </Button>
              )}
            </li>
          ))}
          {recipients.length === 0 && <li className="text-muted">No recipients yet.</li>}
        </ul>

        {canManage && (
          <div className="mt-2 flex flex-col gap-1.5 border-t border-border pt-2 text-[11px]">
            <input
              type="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="name@organisation.org"
              className="h-7 rounded border border-border bg-surface px-2 text-xs text-text"
            />
            <select value={kind} onChange={(e) => setKind(e.target.value as (typeof RECIPIENT_ROLES)[number])} className="h-7 rounded border border-border bg-surface px-2 text-xs text-text">
              <option value="authority">Authority recipient</option>
              <option value="admin">Admin recipient</option>
            </select>
            {kind === "authority" && (
              <label className="flex items-start gap-1.5 text-text">
                <input type="checkbox" checked={consent} onChange={(e) => setConsent(e.target.checked)} className="mt-0.5" />
                This person has agreed to receive these alerts
              </label>
            )}
            <Button
              size="sm"
              className="h-7 self-start px-2 text-[10px]"
              disabled={busy === "add-recipient" || !email.trim() || (kind === "authority" && !consent)}
              onClick={() =>
                void onMutate("add-recipient", () =>
                  api("/api/monitor/recipients", {
                    method: "POST",
                    body: JSON.stringify({ email: email.trim(), role: kind, consent }),
                  }),
                ).then(() => {
                  setEmail("");
                  setConsent(false);
                })
              }
            >
              Add recipient
            </Button>
          </div>
        )}
      </div>
    </section>
  );
}
