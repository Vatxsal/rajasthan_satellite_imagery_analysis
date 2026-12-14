"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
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
import { useCan, useSession } from "@/store/useSession";
import { useDrawStore } from "@/store/useDrawStore";
import { useAppStore } from "@/store/useAppStore";
import { usePathname } from "next/navigation";
import { useCompareStore } from "@/store/useCompareStore";
import * as turf from "@turf/turf";
import { suggestWindows, type SuggestedWindow } from "@/lib/monitor/suggestWindows";
import { confidenceTier, formatMonitorDate } from "@/lib/monitor/eventDates";
import MonitorMap from "./MonitorMap";
import EventDrawer from "./EventDrawer";
import HelpTip from "./HelpTip";
import MonitoringExplainer from "./MonitoringExplainer";
import ReviewMode from "./ReviewMode";
import HighResTab from "./HighResTab";
import MapFrame from "./MapFrame";
import { plainClassKey } from "@/lib/monitor/plan";
import {
  CLASS_LABELS,
  EVENT_STATUSES,
  EVENT_STATUS_LABELS,
  MONITOR_CLASS_KEYS,
  isLeaseActive,
  leaseRemainingMinutes,
  MONITOR_LIMITS,
  PRESET_UI_VALUES,
  toUiPreset,
} from "@/lib/monitor/constants";
import type { EventCluster } from "@/lib/monitor/clusters";
import type { ColorMode } from "@/lib/monitor/style";
import { CLASS_COLORS, STATUS_COLORS } from "@/lib/monitor/style";
import { GLOSSARY } from "@/lib/monitor/glossary";
import {
  changedDetectionKeys,
  isCustomDetection,
  presetDetectionSettings,
  resolveDetectionSettings,
} from "@/lib/monitor/detectionSettings";
import {
  buildInsight,
  classTotals,
  confidenceDistribution,
  healthForRun,
  lowConfidenceVegEvents,
  pluralCount,
  reviewQueue,
  statusStepper,
} from "@/lib/monitor/insights";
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
  latestRuns: MonitorRun[];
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

function shortDateTime(value: string | null | undefined): string {
  if (!value) return "—";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value.slice(0, 10);
  return date.toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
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

export default function MonitoringDashboard({ embedded = false }: { embedded?: boolean }) {
  const pathname = usePathname();
  const urbanOnly = Boolean(pathname?.startsWith("/urban"));
  const canView = useCan("monitor.view");
  const canManage = useCan("monitor.manage");
  const canUploadVhr = useCan("vhr.upload");
  const compareResult = useCompareStore((state) => state.result);
  const globalEventId = useAppStore((state) => state.monitoringEventId);
  const setGlobalEvent = useAppStore((state) => state.setMonitoringEventId);
  const districtSel = useAppStore((state) => state.districtSel);
  const tehsilSel = useAppStore((state) => state.tehsilSel);
  const ilrSel = useAppStore((state) => state.ilrSel);
  const [contextBusy, setContextBusy] = useState<string | null>(null);
  const [contextNote, setContextNote] = useState<string | null>(null);
  const [suggestions, setSuggestions] = useState<SuggestedWindow[]>([]);
  const [addedAreaId, setAddedAreaId] = useState<string | null>(null);
  const [zonePlan, setZonePlan] = useState<{
    zones: Array<{ id: string; areaKm2: number; score: number; builtUpPct: number; eventCount: number; watched: boolean; pu: number; renders: number; geometry: GeoJSON.Polygon }>;
    selected: string[];
    totalPu: number;
    rendersPerZone: number;
    urbanRemaining: number;
    dailyRemaining: number;
    maxPerRun: number;
    hardMax: number;
    worldCoverAvailable: boolean;
    message: string | null;
  } | null>(null);
  const [zoneSelection, setZoneSelection] = useState<Set<string>>(new Set());
  const [zoneBusy, setZoneBusy] = useState(false);
  const [zoneProgress, setZoneProgress] = useState<string | null>(null);
  const [zoneSummary, setZoneSummary] = useState<string | null>(null);
  const [urbanResult, setUrbanResult] = useState<{ dateA?: string; dateB?: string; rule?: string } | null>(null);
  const zoneCancel = useRef(false);
  const compareGeometry = useMemo<GeoJSON.Polygon | null>(() => {
    if (!compareResult) return null;
    const selected = ilrSel ?? tehsilSel ?? districtSel;
    if (selected?.geometry && selected.geometry.type === "Polygon") return selected.geometry;
    return turf.bboxPolygon(compareResult.bbox).geometry;
  }, [compareResult, districtSel, tehsilSel, ilrSel]);
  const comparisonKm2 = compareGeometry ? turf.area(turf.feature(compareGeometry)) / 1_000_000 : null;
  const comparisonMaxSide = compareGeometry
    ? (() => {
        const box = turf.bbox(compareGeometry);
        const midLat = ((box[1] + box[3]) / 2) * Math.PI / 180;
        return Math.max(
          ((box[2] - box[0]) * 111.32 * Math.cos(midLat)),
          (box[3] - box[1]) * 110.57,
        );
      })()
    : null;
  const sessionStatus = useSession((state) => state.status);
  const fetchSession = useSession((state) => state.fetchSession);

  useEffect(() => {
    if (sessionStatus === "unknown") void fetchSession();
  }, [sessionStatus, fetchSession]);
  const shapes = useDrawStore((state) => state.shapes);
  const savedShapes = useDrawStore((state) => state.savedShapes);

  const [summary, setSummary] = useState<Summary | null>(null);
  const [recipients, setRecipients] = useState<AlertRecipient[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [tab, setTab] = useState<"overview" | "events" | "areas" | "vhr" | "runs" | "settings">("overview");
  const [explainerOpen, setExplainerOpen] = useState(false);
  const [glossaryOpen, setGlossaryOpen] = useState(false);
  const [reviewOpen, setReviewOpen] = useState(false);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [compareOpen, setCompareOpen] = useState(false);
  const [mobilePanel, setMobilePanel] = useState<"insights" | "events">("insights");
  const [dockEvents, setDockEvents] = useState(false);
  const [bulkBusy, setBulkBusy] = useState(false);
  const [selected, setSelected] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const [filters, setFilters] = useState({
    areaId: "",
    status: "",
    classKey: "",
    minConfidence: "55",
    minArea: "0.1",
    source: "",
    from: "",
    to: "",
  });
  const [colorMode, setColorMode] = useState<ColorMode>("class");
  const [grouping, setGrouping] = useState(true);
  const [clusters, setClusters] = useState<EventCluster[]>([]);
  const [clusterEvents, setClusterEvents] = useState<ChangeEventRow[]>([]);
  const [expandedCluster, setExpandedCluster] = useState<string | null>(null);
  const [selectedAreaId, setSelectedAreaId] = useState<string | null>(null);
  const [page, setPage] = useState(0);
  const [eventRows, setEventRows] = useState<ChangeEventRow[]>([]);
  const [eventTotal, setEventTotal] = useState(0);
  const [eventsLoading, setEventsLoading] = useState(false);
  const pageSize = 20;

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [summaryBody, recipientBody] = await Promise.all([
        api<Summary>("/api/monitor/summary"),
        api<{ items: AlertRecipient[] }>("/api/monitor/recipients"),
      ]);
      setSummary(urbanOnly ? { ...summaryBody, events: summaryBody.events.filter((event) => event.class === "builtup_increase" || event.class === "road_candidate") } : summaryBody);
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

  const loadEvents = useCallback(async () => {
    setEventsLoading(true);
    try {
      const params = new URLSearchParams({
        limit: String(pageSize),
        offset: String(page * pageSize),
      });
      if (filters.areaId) params.set("areaId", filters.areaId);
      if (filters.status) params.set("status", filters.status);
      if (filters.classKey) params.set("classKey", filters.classKey);
      if (filters.minConfidence) params.set("minConfidence", filters.minConfidence);
      if (filters.minArea && filters.minArea !== "0") params.set("minArea", filters.minArea);
      if (filters.from) params.set("from", filters.from);
      if (filters.to) params.set("to", filters.to);
      const body = await api<{ items: ChangeEventRow[]; total: number }>(
        `/api/monitor/events?${params.toString()}`,
      );
      setEventRows(body.items);
      setEventTotal(body.total);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't load events.");
      setEventRows([]);
      setEventTotal(0);
    } finally {
      setEventsLoading(false);
    }
  }, [filters, page]);

  useEffect(() => {
    if (canView && (tab === "overview" || tab === "events")) void loadEvents();
  }, [canView, tab, loadEvents]);
  useEffect(() => {
    if (!urbanOnly) return;
    const refresh = (event: Event) => {
      const detail = (event as CustomEvent<{ dateA?: string; dateB?: string; rule?: string }>).detail;
      if (detail?.dateA && detail.dateB) setUrbanResult(detail);
      void load();
      void loadEvents();
    };
    window.addEventListener("urban-results-updated", refresh);
    return () => window.removeEventListener("urban-results-updated", refresh);
  }, [urbanOnly, load, loadEvents]);

  useEffect(() => {
    if (globalEventId) setSelected(globalEventId);
  }, [globalEventId]);

  useEffect(() => {
    setSelectedAreaId(filters.areaId || null);
  }, [filters.areaId]);

  const pageCount = Math.max(1, Math.ceil(eventTotal / pageSize));
  const currentPage = Math.min(page, pageCount - 1);
  const pageRows = eventRows;
  const areaById = useMemo(
    () => new Map((summary?.areas ?? []).map((area) => [area.id, area])),
    [summary],
  );
  const latestByArea = useMemo(
    () => new Map((summary?.latestRuns ?? []).map((run) => [run.area_id, run])),
    [summary],
  );

  const selectedArea = useMemo(() => {
    const areas = summary?.areas ?? [];
    return areas.find((area) => area.id === selectedAreaId) ?? null;
  }, [summary, selectedAreaId]);

  const latestAreaRun = useMemo(() => {
    if (!selectedArea) return null;
    return (
      (summary?.latestRuns ?? []).find(
        (run) => run.area_id === selectedArea.id && run.status === "succeeded",
      ) ?? null
    );
  }, [summary, selectedArea]);

  const imageryDate = latestAreaRun?.date_b ?? selectedArea?.last_scene_date ?? null;

  useEffect(() => {
    if (!canView || !grouping || !summary) {
      setClusters([]);
      setClusterEvents([]);
      return;
    }
    const targets = filters.areaId
      ? [filters.areaId]
      : summary.areas.map((area) => area.id);
    let cancelled = false;
    void Promise.all(
      targets.map(async (areaId) => {
        const params = new URLSearchParams({ areaId });
        if (filters.minConfidence) params.set("minConfidence", filters.minConfidence);
    if (filters.minArea && filters.minArea !== "0") params.set("minArea", filters.minArea);
    if (filters.source) params.set("source", filters.source);
        return api<{ clusters: EventCluster[]; events: ChangeEventRow[] }>(
          `/api/monitor/clusters?${params.toString()}`,
        );
      }),
    )
      .then((results) => {
        if (!cancelled) {
          setClusters(results.flatMap((result) => result.clusters));
          setClusterEvents(results.flatMap((result) => result.events));
        }
      })
      .catch(() => {
        if (!cancelled) {
          setClusters([]);
          setClusterEvents([]);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [canView, grouping, summary, filters.areaId, filters.minConfidence, filters.minArea]);

  useEffect(() => {
    if (!summary) return;
    const live =
      (summary.latestRuns ?? []).some((run) => run.status === "running") ||
      summary.areas.some((area) => isLeaseActive(area.running_since));
    if (!live) return;
    const timer = window.setInterval(() => void load(), 10_000);
    return () => window.clearInterval(timer);
  }, [summary, load]);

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

  const scopedEvents = useMemo(() => {
    const rows = summary?.events ?? [];
    const areaId = filters.areaId || selectedAreaId;
    return rows.filter(
      (event) =>
        (!areaId || event.area_id === areaId) &&
        (event.confidence ?? 0) >= Number(filters.minConfidence || 0) &&
        (event.area_ha ?? 0) >= Number(filters.minArea || 0),
    );
  }, [summary, filters.areaId, filters.minConfidence, filters.minArea, selectedAreaId]);
  const insight = useMemo(
    () => buildInsight(summary?.areas ?? [], summary?.events ?? [], filters.areaId || selectedAreaId || ""),
    [summary, filters.areaId, selectedAreaId],
  );
  const totals = useMemo(() => classTotals(scopedEvents), [scopedEvents]);
  const confidence = useMemo(() => confidenceDistribution(scopedEvents), [scopedEvents]);
  const stepper = useMemo(() => statusStepper(scopedEvents), [scopedEvents]);
  const reviewEvents = useMemo(() => reviewQueue(scopedEvents), [scopedEvents]);
  const lowVeg = useMemo(() => lowConfidenceVegEvents(scopedEvents), [scopedEvents]);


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
  const bulkSetStatus = async (status: string, ids: string[]) => {
    if (ids.length === 0) return;
    setBulkBusy(true);
    try {
      for (const id of ids) {
        await api(`/api/monitor/events/${id}`, {
          method: "PATCH",
          body: JSON.stringify({ status }),
        });
      }
      setSelectedIds(new Set());
      await load();
      await loadEvents();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Bulk update failed.");
    } finally {
      setBulkBusy(false);
    }
  };

  const selectEvent = (id: string): void => {
    setSelected(id);
    setGlobalEvent(id);
  };

  async function addWatchArea(geometry: GeoJSON.Polygon, name: string): Promise<string | null> {
    setContextBusy("add");
    setContextNote(null);
    try {
      const body = await api<{ item?: { id?: string }; id?: string }>("/api/monitor/areas", {
        method: "POST",
        body: JSON.stringify({
          name,
          geometry,
          classes: ["builtup_increase", "veg_loss"],
          preset: "medium",
          minPatchHa: 0.05,
          enabled: true,
        }),
      });
      const id = body.item?.id ?? body.id ?? null;
      setAddedAreaId(id);
      setContextNote(`Added ${name}.`);
      await load();
      return id;
    } catch (caught) {
      setContextNote(caught instanceof Error ? caught.message : "Could not add the watch area.");
      return null;
    } finally {
      setContextBusy(null);
    }
  }

  async function planUrbanAnalysis(): Promise<void> {
    if (!compareGeometry || !compareResult) return;
    setZoneBusy(true);
    setZoneSummary(null);
    try {
      const events = compareResult.events
        .map((feature) => {
          const props = (feature.properties ?? {}) as Record<string, unknown>;
          const centroid = props.centroid as [number, number] | undefined;
          if (!centroid) return null;
          return {
            lng: centroid[0],
            lat: centroid[1],
            class: String(props.class ?? ""),
            areaHa: Number(props.areaHa ?? props.area_ha ?? 0),
            confidence: Number(props.confidence ?? 55),
          };
        })
        .filter((event): event is NonNullable<typeof event> => Boolean(event));
      const plan = await api<NonNullable<typeof zonePlan>>("/api/monitor/zones/plan", {
        method: "POST",
        body: JSON.stringify({
          name: compareResult.stats.metadata.areaName,
          geometry: compareGeometry,
          dateA: compareResult.stats.metadata.dateA,
          dateB: compareResult.stats.metadata.dateB,
          events,
        }),
      });
      setZonePlan(plan);
      setZoneSelection(new Set(plan.selected));
      if (plan.message) setZoneSummary(plan.message);
    } catch (caught) {
      setZoneSummary(caught instanceof Error ? caught.message : "Could not plan analysis zones.");
    } finally {
      setZoneBusy(false);
    }
  }

  async function runUrbanAnalysis(): Promise<void> {
    if (!zonePlan || !compareResult || !compareGeometry) return;
    const chosen = zonePlan.zones.filter((zone) => zoneSelection.has(zone.id) && !zone.watched);
    if (!chosen.length) return;
    setZoneBusy(true);
    zoneCancel.current = false;
    const date = formatMonitorDate(compareResult.stats.metadata.dateB).replace(/ /g, " ");
    let completed = 0;
    let events = 0;
    let failed = 0;
    try {
      setZoneProgress("Creating analysis zones");
      const created = await api<{ groupId: string; areas: Array<{ id: string }> }>("/api/monitor/zones", {
        method: "POST",
        body: JSON.stringify({
          sourceLabel: compareResult.stats.metadata.areaName,
          zones: chosen.map((zone, index) => ({
            name: `${compareResult.stats.metadata.areaName} - zone ${index + 1} - ${date}`,
            geometry: zone.geometry,
            areaKm2: zone.areaKm2,
          })),
        }),
      });
      for (let i = 0; i < created.areas.length; i++) {
        if (zoneCancel.current) break;
        setZoneProgress(`Zone ${i + 1} of ${created.areas.length}: fetching scenes / analysing / roads / saving`);
        try {
          const result = await api<{ newEvents?: number; status?: string }>(
            `/api/monitor/areas/${created.areas[i]!.id}/run`,
            {
              method: "POST",
              body: JSON.stringify({
                dateA: compareResult.stats.metadata.dateA,
                dateB: compareResult.stats.metadata.dateB,
              }),
            },
          );
          if (result.status === "succeeded") {
            completed++;
            events += result.newEvents ?? 0;
          } else failed++;
        } catch {
          failed++;
        }
      }
      setZoneSummary(`${completed} zone(s) completed, ${events} events, ${failed} failed.`);
      setZonePlan(null);
      await load();
    } catch (caught) {
      setZoneSummary(caught instanceof Error ? caught.message : "Urban analysis failed.");
    } finally {
      setZoneBusy(false);
      setZoneProgress(null);
    }
  }

  async function watchComparison(): Promise<void> {
    if (!compareGeometry) return;
    await addWatchArea(compareGeometry, `${compareResult?.stats.metadata.areaName ?? "Compared area"} watch`);
  }

  function buildSuggestions(): void {
    if (!compareGeometry || !compareResult) return;
    const events = compareResult.events
      .map((feature) => {
        const props = (feature.properties ?? {}) as Record<string, unknown>;
        const centroid = props.centroid as [number, number] | undefined;
        if (!centroid) return null;
        return {
          id: String(props.id ?? ""),
          class: String(props.class ?? ""),
          areaHa: Number(props.areaHa ?? props.area_ha ?? 0),
          confidence: Number(props.confidence ?? 55),
          centroid,
        };
      })
      .filter((entry): entry is NonNullable<typeof entry> => Boolean(entry));
    if (!events.length) {
      setContextNote("This comparison has no built-up or vegetation-loss events to score windows.");
      setSuggestions([]);
      return;
    }
    setSuggestions(suggestWindows(compareGeometry, events, summary?.areas ?? [], 10));
  }

  async function addTopSuggestions(count: number): Promise<void> {
    for (const window of suggestions.slice(0, count)) {
      if (window.alreadyWatched) continue;
      await addWatchArea(window.geometry, `Suggested window ${window.id}`);
    }
  }

  async function analyseWithDates(): Promise<void> {
    if (!addedAreaId || !compareResult) return;
    setContextBusy("run");
    setContextNote(null);
    try {
      await api(`/api/monitor/areas/${addedAreaId}/run`, {
        method: "POST",
        body: JSON.stringify({
          dateA: compareResult.stats.metadata.dateA,
          dateB: compareResult.stats.metadata.dateB,
        }),
      });
      setContextNote("Manual analysis started with the compared dates. Automatic checks are unchanged.");
      await load();
    } catch (caught) {
      setContextNote(caught instanceof Error ? caught.message : "Could not start the analysis.");
    } finally {
      setContextBusy(null);
    }
  }


  return (
    <main className={embedded ? "flex min-h-0 flex-col bg-bg text-text" : "min-h-screen bg-bg text-text"}>
      <header className={embedded ? "border-b border-border bg-surface" : "border-b border-border bg-surface"}>
        <div className={embedded ? "flex flex-wrap items-center gap-1.5 px-2 py-1.5" : "mx-auto flex max-w-[1400px] flex-wrap items-center gap-2 px-3 py-2"}>
          {!embedded && (
          <Link
            href="/"
            aria-label="Back to the map"
            className="grid h-7 w-7 place-items-center rounded border border-border text-muted hover:text-text"
          >
            <ArrowLeft size={14} />
          </Link>
          )}
          {!embedded && (
          <h1 className="flex items-center gap-1.5 text-sm font-semibold">
            <Radar size={15} className="text-accent" /> Urban monitoring
          </h1>
          )}
          {!embedded && (
          <span className="text-[11px] text-muted">
            Last cron {formatDate(summary?.lastCronAt)}
            {summary?.lastCronStatus ? ` · ${summary.lastCronStatus}` : ""}
          </span>
          )}
          <div className={embedded ? "flex w-full flex-col gap-1" : "ml-auto flex items-center gap-2"}>
            {embedded ? (
              <div className="flex items-center justify-between gap-1">
                <details className="relative">
                  <summary className="grid h-7 w-7 cursor-pointer list-none place-items-center rounded border border-border text-[12px] font-semibold text-muted" aria-label="Monitoring help">
                    ?
                  </summary>
                  <div className="absolute left-0 top-8 z-30 flex w-40 flex-col rounded border border-border bg-surface p-1 shadow-float">
                    <button type="button" className="rounded px-2 py-1 text-left text-[11px] hover:bg-surface-2" onClick={() => setExplainerOpen(true)}>
                      What is this?
                    </button>
                    <button type="button" className="rounded px-2 py-1 text-left text-[11px] hover:bg-surface-2" onClick={() => setGlossaryOpen(true)}>
                      Glossary
                    </button>
                  </div>
                </details>
                <Button type="button" variant="ghost" size="icon" aria-label="Refresh monitoring" disabled={loading} onClick={() => void load()}>
                  <RefreshCw size={13} className={loading ? "animate-spin" : undefined} />
                </Button>
              </div>
            ) : (
              <>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="h-7 px-2 text-[11px]"
              onClick={() => setExplainerOpen(true)}
            >
              What is this?
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="h-7 px-2 text-[11px]"
              onClick={() => setGlossaryOpen(true)}
            >
              Glossary
            </Button>
            {!embedded && (
            <label className="flex items-center gap-1 text-[10px] text-muted">
              <input
                type="checkbox"
                checked={dockEvents}
                onChange={(e) => setDockEvents(e.target.checked)}
              />
              Dock events beside the map
            </label>
            )}
              </>
            )}
            <nav
              aria-label="Monitoring tabs"
              className={embedded ? "grid w-full grid-cols-5 overflow-hidden rounded border border-border" : "flex rounded border border-border"}
            >
              {(embedded
                ? ([
                    ["overview", "Overview"],
                    ["events", "Events"],
                    ["areas", "Areas"],
                    ["runs", "Runs"],
                    ["settings", "Setup"],
                  ] as const)
                : ([
                    ["overview", "Dashboard"],
                    ["areas", "Areas"],
                    ["vhr", "High-resolution"],
                    ["runs", "History"],
                    ["settings", "Settings"],
                  ] as const)
              ).map(([item, label]) => (
                <button
                  key={item}
                  type="button"
                  onClick={() => setTab(item)}
                  aria-pressed={tab === item}
                  className={cn(
                    "min-w-0 px-1 py-1.5 text-[11px] transition-colors duration-150",
                    embedded ? "truncate border-r border-border last:border-r-0" : "px-2.5 py-1",
                    tab === item ? "bg-accent-soft text-accent" : "text-muted hover:text-text",
                  )}
                >
                  {label}
                </button>
              ))}
            </nav>
            {!embedded && (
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
            )}
          </div>
        </div>
      </header>

      <div className={embedded ? "flex flex-col gap-2 p-2" : "mx-auto flex max-w-[1400px] flex-col gap-3 p-3"}>
        {embedded && (
          <section className="rounded border border-border bg-surface px-2 py-1.5 text-[11px]">
            <p className="section-label">Current comparison</p>
            {urbanOnly ? (
              urbanResult?.dateA && urbanResult.dateB ? (
                <p className="mt-0.5 text-text">
                  Comparing {formatMonitorDate(urbanResult.dateA)} ? {formatMonitorDate(urbanResult.dateB)} ({urbanResult.rule ?? "automatic dates"})
                </p>
              ) : (
                <p className="mt-0.5 text-muted">Draw an area and run the urban analysis.</p>
              )
            ) : compareResult ? (
              <p className="mt-0.5 text-text">
                {compareResult.stats.metadata.areaName} - {formatMonitorDate(compareResult.stats.metadata.dateA)} → {formatMonitorDate(compareResult.stats.metadata.dateB)}
              </p>
            ) : (
              <p className="mt-0.5 text-muted">Compare two dates to create a current comparison.</p>
            )}
            {!urbanOnly && compareResult && compareGeometry && (
              <div className="mt-2 flex flex-col gap-1.5">
                {comparisonKm2 !== null && comparisonKm2 <= 100 && comparisonMaxSide !== null && comparisonMaxSide <= 25 ? (
                  <Button
                    size="sm"
                    className="h-7 justify-center text-[10px]"
                    disabled={Boolean(contextBusy)}
                    onClick={() => void watchComparison()}
                  >
                    Watch this area
                  </Button>
                ) : (
                  <Button
                    size="sm"
                    className="h-7 justify-center text-[10px]"
                    disabled={Boolean(contextBusy)}
                    onClick={buildSuggestions}
                  >
                    Suggest watch windows
                  </Button>
                )}
                {suggestions.length > 0 && (
                  <div className="max-h-44 overflow-y-auto rounded border border-border">
                    {suggestions.map((window) => (
                      <div key={window.id} className="flex items-center gap-1 border-b border-border px-1.5 py-1 last:border-0">
                        <span className="min-w-0 flex-1 truncate">
                          {window.count} events · {window.totalHa.toFixed(1)} ha · score {window.score}
                          {window.alreadyWatched ? " · already watched" : ""}
                        </span>
                        <button
                          type="button"
                          disabled={window.alreadyWatched}
                          onClick={() => void addWatchArea(window.geometry, `Suggested window ${window.id}`)}
                          className="rounded border border-border px-1 text-[9px] disabled:opacity-40"
                        >
                          Add
                        </button>
                      </div>
                    ))}
                    <div className="flex gap-1 p-1">
                      <Button size="sm" className="h-6 flex-1 text-[9px]" onClick={() => void addTopSuggestions(5)}>
                        Add top 5
                      </Button>
                      <Button size="sm" variant="ghost" className="h-6 flex-1 text-[9px]" onClick={() => setSuggestions([])}>
                        Close
                      </Button>
                    </div>
                  </div>
                )}
                {addedAreaId && (
                  <Button
                    size="sm"
                    variant="secondary"
                    className="h-7 justify-center text-[10px]"
                    disabled={Boolean(contextBusy)}
                    onClick={() => void analyseWithDates()}
                  >
                    Analyse now with these dates
                  </Button>
                )}
                <Button
                  size="sm"
                  variant="secondary"
                  className="h-7 justify-center text-[10px]"
                  disabled={zoneBusy}
                  onClick={() => void planUrbanAnalysis()}
                >
                  Run urban monitoring
                </Button>
                {zoneProgress && <p className="text-[10px] text-accent">{zoneProgress}</p>}
                {zonePlan && (
                  <div className="rounded border border-border bg-surface-2 p-1.5">
                    <p className="text-[10px] text-muted">
                      {zonePlan.worldCoverAvailable ? "WorldCover + comparison events" : "Comparison events only (WorldCover unavailable)"} · {zonePlan.urbanRemaining} renders left today
                    </p>
                    <div className="mt-1 max-h-48 overflow-y-auto">
                      {zonePlan.zones.slice(0, zonePlan.hardMax).map((zone, index) => {
                        const checked = zoneSelection.has(zone.id);
                        return (
                          <label key={zone.id} className="flex items-center gap-1 border-b border-border py-1 text-[10px] last:border-0">
                            <input
                              type="checkbox"
                              checked={checked}
                              disabled={zone.watched}
                              onChange={() => setZoneSelection((current) => {
                                const next = new Set(current);
                                if (next.has(zone.id)) next.delete(zone.id); else next.add(zone.id);
                                return next;
                              })}
                            />
                            <span className="min-w-0 flex-1 truncate">
                              Zone {index + 1} · {zone.areaKm2} km² · score {zone.score} · {zone.eventCount} events · {zone.pu} PU
                              {zone.watched ? " · Already watched" : ""}
                            </span>
                          </label>
                        );
                      })}
                    </div>
                    <p className="mt-1 text-[10px] text-muted">
                      Selected {zoneSelection.size} · about {zonePlan.zones.filter((z) => zoneSelection.has(z.id)).reduce((sum, z) => sum + z.pu, 0)} PU · {zonePlan.rendersPerZone} renders/zone.
                      {zoneSelection.size > zonePlan.maxPerRun ? " More zones cost more. Each zone is about two renders." : ""}
                    </p>
                    <div className="mt-1 flex flex-wrap gap-1">
                      <Button size="sm" className="h-6 text-[9px]" disabled={zoneBusy || !zoneSelection.size} onClick={() => void runUrbanAnalysis()}>
                        Run {zoneSelection.size} zones
                      </Button>
                      <Button size="sm" variant="ghost" className="h-6 text-[9px]" onClick={() => setZoneSelection(new Set(zonePlan.zones.slice(0, 5).map((z) => z.id)))}>Select top 5</Button>
                      <Button size="sm" variant="ghost" className="h-6 text-[9px]" onClick={() => setZoneSelection(new Set(zonePlan.zones.slice(0, zonePlan.hardMax).filter((z) => !z.watched).map((z) => z.id)))}>Select all</Button>
                      <Button size="sm" variant="ghost" className="h-6 text-[9px]" onClick={() => setZonePlan(null)}>Cancel</Button>
                    </div>
                  </div>
                )}
                {zoneSummary && <p className="text-[10px] text-muted">{zoneSummary}</p>}
                {contextNote && <p className="text-[10px] text-muted">{contextNote}</p>}
              </div>
            )}
          </section>
        )}
        {error && (
          <p role="alert" className="flex items-center gap-1.5 rounded border border-danger/30 bg-danger/10 px-2 py-1.5 text-[11px] text-danger">
            <AlertTriangle size={13} /> {error}
          </p>
        )}

        {loading && !summary && <p className="text-xs text-muted">Loading monitoring data…</p>}

        {summary && (tab === "overview" || tab === "events") && (
          <div className={embedded ? "flex flex-col gap-2" : "flex flex-col gap-3 lg:grid lg:grid-cols-[minmax(0,7fr)_minmax(0,3fr)] lg:items-start"}>
            <div className="order-2 flex rounded border border-border bg-surface p-0.5 text-[11px] lg:hidden">
              {(["insights", "events"] as const).map((item) => (
                <button
                  key={item}
                  type="button"
                  aria-pressed={mobilePanel === item}
                  onClick={() => setMobilePanel(item)}
                  className={cn(
                    "flex-1 rounded px-3 py-2 capitalize",
                    mobilePanel === item ? "bg-accent-soft text-accent" : "text-muted",
                  )}
                >
                  {item}
                </button>
              ))}
            </div>
            <section className={`order-2 rounded border border-border bg-surface p-3 ${embedded ? "" : "lg:col-start-1 lg:row-start-2 lg:grid lg:grid-cols-[minmax(0,2fr)_minmax(0,1fr)] lg:gap-3"} ${!embedded && mobilePanel === "events" ? "hidden lg:grid" : ""} ${urbanOnly ? "hidden" : ""}`}>
              <div>
                <p className="section-label">{insight.headline}</p>
                {insight.sentences.map((sentence) => (
                  <p key={sentence} className="mt-1 text-[12px] leading-relaxed text-text">
                    {sentence}
                  </p>
                ))}
                <div className="mt-2 flex flex-wrap gap-1.5">
                  {totals.slice(0, 5).map((total) => (
                    <span
                      key={total.classKey}
                      className="inline-flex items-center gap-1 rounded border border-border px-1.5 py-0.5 text-[10px]"
                    >
                      <span className="h-2 w-2 rounded-sm" style={{ backgroundColor: total.color }} />
                      {total.label}: {total.count}
                    </span>
                  ))}
                </div>
                <p className="mt-2 text-[10px] text-muted">
                  These are candidates for field verification, not legal findings.
                </p>
              </div>
              <div className="rounded border border-border bg-surface-2 p-2">
                <p className="section-label flex items-center gap-1">
                  Next step <HelpTip term="confidence" />
                </p>
                <p className="mt-1 text-[11px] text-text">
                  {reviewEvents.length > 0
                    ? `${pluralCount(reviewEvents.length, "change candidate")} waiting for review.`
                    : "Nothing is waiting — the next check will add new candidates."}
                </p>
                <Button
                  variant="primary"
                  className="mt-2 h-8 w-full justify-center text-[11px]"
                  disabled={reviewEvents.length === 0}
                  onClick={() => setReviewOpen(true)}
                >
                  {reviewEvents.length > 0
                    ? `Review ${Math.min(10, reviewEvents.length)} high-confidence ${
                      Math.min(10, reviewEvents.length) === 1 ? "hotspot" : "hotspots"
                    }`
                    : "Nothing to review"}
                </Button>
                <div className="mt-2 grid grid-cols-4 gap-1 text-center text-[9px]">
                  {[
                    ["Found", stepper.detected],
                    ["Reviewed", stepper.reviewed],
                    ["Alerted", stepper.alerted],
                    ["Done", stepper.resolved],
                  ].map(([label, value]) => (
                    <div key={label} className="rounded border border-border bg-surface px-1 py-0.5">
                      <p className="mono-nums text-sm font-semibold text-text">{value}</p>
                      <p className="text-muted">{label}</p>
                    </div>
                  ))}
                </div>
              </div>
            </section>

            <section className={`mon-kpis order-3 grid grid-cols-2 gap-2 ${embedded ? "" : "sm:grid-cols-3 lg:col-start-1 lg:row-start-3 lg:grid-cols-5"} ${!embedded && mobilePanel === "events" ? "hidden lg:grid" : ""} ${urbanOnly ? "hidden" : ""}`}>
              <StatCard label="Watch areas" value={summary.counts.areas} hint={`${summary.counts.enabledAreas} enabled · ${summary.counts.dueAreas} due`} />
              <StatCard label="New changes" value={summary.counts.newEvents} />
              <StatCard label="Confirmed" value={summary.counts.confirmedEvents} />
              <StatCard label="High confidence" value={summary.counts.highConfidenceEvents} />
              <StatCard label="Next run" value={summary.nextRunAt ? shortDateTime(summary.nextRunAt) : "—"} hint={`${pluralCount(summary.counts.failingAreas, "area")} failing`} />
            </section>

            <section className={`order-4 grid gap-3 ${embedded ? "" : "lg:col-start-1 lg:row-start-4 lg:grid-cols-3"} ${!embedded && mobilePanel === "events" ? "hidden lg:grid" : ""} ${urbanOnly ? "hidden" : ""}`}>
              <div className="rounded border border-border bg-surface p-2">
                <p className="section-label mb-1">Changes by class and area</p>
                {summary.areas.slice(0, 6).map((area) => {
                  const rows = summary.events.filter((event) => event.area_id === area.id);
                  const byClass = classTotals(rows);
                  const total = Math.max(1, rows.length);
                  const health = healthForRun(latestByArea.get(area.id) ?? null);
                  return (
                    <div key={area.id} className="mb-1.5">
                      <div className="flex items-center gap-1 text-[10px]">
                        <span
                          className="h-2 w-2 rounded-full"
                          style={{ backgroundColor: health.color }}
                          title={health.label + ": " + health.detail + " " + health.action}
                        />
                        <span className="min-w-0 flex-1 truncate text-text">{area.name}</span>
                        <span className="text-muted">{rows.length}</span>
                      </div>
                      <div className="mt-0.5 flex h-2 overflow-hidden rounded bg-surface-2">
                        {byClass.map((entry) => (
                          <span
                            key={entry.classKey}
                            title={entry.label + ": " + entry.count}
                            style={{
                              backgroundColor: entry.color,
                              width: String((entry.count / total) * 100) + "%",
                            }}
                          />
                        ))}
                      </div>
                    </div>
                  );
                })}
              </div>

              <div className="rounded border border-border bg-surface p-2">
                <p className="section-label mb-1">Confidence distribution</p>
                {confidence.map((entry) => {
                  const total = Math.max(1, confidence.reduce((sum, row) => sum + row.count, 0));
                  return (
                    <div key={entry.tier} className="mb-1 flex items-center gap-1 text-[10px]">
                      <span className="w-12 capitalize text-muted">{entry.tier}</span>
                      <span className="h-2.5 flex-1 overflow-hidden rounded bg-surface-2">
                        <span
                          className="block h-full"
                          style={{
                            backgroundColor: entry.color,
                            width: String((entry.count / total) * 100) + "%",
                          }}
                        />
                      </span>
                      <span className="mono-nums w-6 text-right text-text">{entry.count}</span>
                    </div>
                  );
                })}
                <p className="mt-1 text-[10px] text-muted">
                  High confidence is strong evidence, not a legal finding.
                </p>
              </div>

              <div className="rounded border border-border bg-surface p-2">
                <p className="section-label mb-1">Recent checks</p>
                <ul className="flex flex-col gap-1 text-[10px]">
                  {summary.areas.slice(0, 6).map((area) => {
                    const health = healthForRun(latestByArea.get(area.id) ?? null);
                    const dots = summary.runs.filter((run) => run.area_id === area.id).slice(0, 8);
                    return (
                      <li
                        key={area.id}
                        className="flex items-center gap-1"
                        title={health.label + ": " + health.detail + " " + health.action}
                      >
                        <span className="min-w-0 flex-1 truncate text-text">{area.name}</span>
                        <span className="flex gap-0.5">
                          {dots.map((run) => (
                            <span
                              key={run.id}
                              className="h-2 w-2 rounded-full"
                              style={{
                                backgroundColor:
                                  run.status === "succeeded"
                                    ? STATUS_COLORS.confirmed
                                    : run.status === "skipped"
                                      ? STATUS_COLORS.new
                                      : "#ef4444",
                              }}
                              title={run.status + ": " + (run.error ?? String(run.stats?.skip_reason ?? "ok"))}
                            />
                          ))}
                        </span>
                        <span style={{ color: health.color }}>{health.label}</span>
                      </li>
                    );
                  })}
                </ul>
              </div>
            </section>

            {summary.events.length === 0 && (
              <section className={`order-5 rounded border border-border bg-surface px-3 py-2 text-[11px] text-muted lg:col-start-1 lg:row-start-5 ${mobilePanel === "events" ? "hidden lg:block" : ""}`}>
                <p className="font-medium text-text">
                  No events yet. Events appear after a successful run.
                </p>
                <ul className="mt-1 flex flex-col gap-0.5">
                  {summary.areas.map((area) => {
                    const latest = latestByArea.get(area.id);
                    return (
                      <li key={area.id}>
                        <span className="text-text">{area.name}</span>:{" "}
                        {latest
                          ? `${latest.status}${latest.error ? ` — ${latest.error}` : ""}`
                          : "no runs yet"}
                      </li>
                    );
                  })}
                </ul>
                <button
                  type="button"
                  onClick={() => setTab("runs")}
                  className="mt-1 text-accent underline"
                >
                  Open the Runs tab
                </button>
              </section>
            )}

            <section className="contents">
              {!embedded && (
              <div className="order-1 lg:col-span-2 lg:row-start-1">
                <MapFrame>
                <MonitorMap
                  areas={summary.areas}
                  events={summary.events.filter(
                    (event) =>
                      (!filters.areaId || event.area_id === filters.areaId) &&
                      (event.confidence ?? 0) >= Number(filters.minConfidence || 0) &&
                      (event.area_ha ?? 0) >= Number(filters.minArea || 0),
                  )}
                  clusters={clusters}
                  grouping={grouping}
                  colorMode={colorMode}
                  onColorModeChange={setColorMode}
                  areaFilter={filters.areaId}
                  selectedEventId={selected}
                  selectedArea={selectedArea}
                  imageryDate={imageryDate}
                  onSelectEvent={selectEvent}
                  onSelectArea={setSelectedAreaId}
                  onCompareDates={() => setCompareOpen(true)}
                />
                </MapFrame>
                {selectedArea && latestAreaRun?.date_a && latestAreaRun?.date_b && (
                  <SceneTimeline area={selectedArea} dateA={latestAreaRun.date_a} dateB={latestAreaRun.date_b} />
                )}
              </div>
              )}

              <div className={`order-6 min-w-0 rounded border border-border bg-surface ${embedded ? "" : "lg:col-start-2 lg:row-span-4 lg:row-start-2"} ${dockEvents && !embedded ? "lg:sticky lg:top-2 lg:max-h-[calc(100vh-1rem)]" : ""} ${embedded ? "" : "lg:overflow-y-auto"} ${!embedded && mobilePanel === "insights" ? "hidden lg:block" : ""}`}>
                {!urbanOnly && grouping && clusters.length > 0 && (
                  <div className="border-b border-border px-2 py-1.5 text-[11px]">
                    <p className="section-label mb-1">Change clusters</p>
                    <ul className="flex max-h-32 flex-col gap-0.5 overflow-y-auto">
                      {clusters.map((cluster) => (
                        <li key={cluster.id} className="rounded border border-border px-1.5 py-1">
                          <button
                            type="button"
                            className="flex w-full flex-wrap items-center gap-2 text-left"
                            onClick={() =>
                              setExpandedCluster((current) => (current === cluster.id ? null : cluster.id))
                            }
                          >
                            <span className="font-medium text-text">{cluster.count} changes</span>
                            <span className="mono-nums text-muted">{cluster.totalHa.toFixed(1)} ha</span>
                            <span className="text-muted">{CLASS_LABEL[cluster.dominantClass] ?? cluster.dominantClass}</span>
                            <span className="text-muted">max {cluster.maxConfidence}%</span>
                            <span className="ml-auto text-muted">{expandedCluster === cluster.id ? "Hide" : "Show"}</span>
                          </button>
                          {expandedCluster === cluster.id && (
                            <ul className="mt-1 flex flex-col gap-0.5 border-t border-border pt-1">
                              {cluster.eventIds.map((eventId) => {
                                const event = clusterEvents.find((row) => row.id === eventId);
                                if (!event) return null;

  return (
                                  <li key={eventId}>
                                    <button
                                      type="button"
                                      className="text-left text-accent underline"
                                      onClick={() => selectEvent(eventId)}
                                    >
                                      {plainClassKey(event.class)}
                              {event.class === "road_candidate" && (
                                <span className="text-[10px] text-muted">
                                  � {(Number(((event.evidence ?? {}).road as { length_m?: number } | undefined)?.length_m ?? 0) / 1000).toFixed(1)} km
                                </span>
                              )} · {event.area_ha?.toFixed(2) ?? "—"} ha
                                    </button>
                                  </li>
                                );
                              })}
                            </ul>
                          )}
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
                {(selectedIds.size > 0 || lowVeg.length > 0) && (
                  <div className="flex flex-wrap items-center gap-1.5 border-b border-border bg-surface-2 px-2 py-1.5 text-[10px]">
                    <span className="text-text">{selectedIds.size} selected</span>
                    <Button
                      size="sm"
                      className="h-6 px-2 text-[10px]"
                      disabled={bulkBusy || selectedIds.size === 0}
                      onClick={() => void bulkSetStatus("false_positive", [...selectedIds])}
                    >
                      False positive
                    </Button>
                    <Button
                      size="sm"
                      className="h-6 px-2 text-[10px]"
                      disabled={bulkBusy || selectedIds.size === 0}
                      onClick={() => void bulkSetStatus("field_check", [...selectedIds])}
                    >
                      Needs field check
                    </Button>
                    <Button
                      size="sm"
                      className="h-6 px-2 text-[10px]"
                      disabled={bulkBusy || selectedIds.size === 0}
                      onClick={() => void bulkSetStatus("resolved", [...selectedIds])}
                    >
                      Resolved
                    </Button>
                    <Button
                      size="sm"
                      className="h-6 px-2 text-[10px]"
                      disabled={bulkBusy || selectedIds.size === 0}
                      onClick={() => setSelectedIds(new Set())}
                    >
                      Clear
                    </Button>
                    {lowVeg.length > 0 && (
                      <Button
                        size="sm"
                        className="ml-auto h-6 px-2 text-[10px]"
                        disabled={bulkBusy}
                        onClick={() => {
                          if (
                            !window.confirm(
                              "Mark " +
                                lowVeg.length +
                                " low-confidence vegetation changes as false positive?",
                            )
                          ) {
                            return;
                          }
                          void bulkSetStatus("false_positive", lowVeg.map((event) => event.id));
                        }}
                      >
                        Mark {lowVeg.length} low-confidence vegetation changes as false positive
                      </Button>
                    )}
                  </div>
                )}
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
                    Source
                    <select
                      value={filters.source}
                      onChange={(e) => {
                        setFilters((f) => ({ ...f, source: e.target.value }));
                        setPage(0);
                      }}
                      className="h-6 rounded border border-border bg-surface px-1 text-[11px] text-text"
                    >
                      <option value="">All sources</option>
                      <option value="sentinel2">Sentinel-2</option>
                      <option value="vhr">High-resolution</option>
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
                    Min confidence
                    <select
                      value={filters.minConfidence}
                      onChange={(e) => {
                        setFilters((f) => ({ ...f, minConfidence: e.target.value }));
                        setPage(0);
                      }}
                      className="h-6 rounded border border-border bg-surface px-1 text-[11px] text-text"
                    >
                      <option value="0">Any</option>
                      <option value="55">Medium+</option>
                      <option value="75">High</option>
                    </select>
                  </label>
                  <label className="flex flex-col gap-0.5 text-[10px] text-muted">
                    Min size
                    <select
                      value={filters.minArea}
                      onChange={(e) => {
                        setFilters((f) => ({ ...f, minArea: e.target.value }));
                        setPage(0);
                      }}
                      className="h-6 rounded border border-border bg-surface px-1 text-[11px] text-text"
                    >
                      <option value="0">Any</option>
                      <option value="0.1">0.1 ha (recommended)</option>
                      <option value="0.25">0.25 ha</option>
                      <option value="0.5">0.5 ha</option>
                      <option value="1">1 ha</option>
                      <option value="2">2 ha</option>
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
                  <label className="flex flex-col gap-0.5 text-[10px] text-muted">
                    Colour by
                    <select
                      value={colorMode}
                      onChange={(e) => setColorMode(e.target.value as ColorMode)}
                      className="h-6 rounded border border-border bg-surface px-1 text-[11px] text-text"
                    >
                      <option value="class">class</option>
                      <option value="status">status</option>
                      <option value="confidence">confidence</option>
                    </select>
                  </label>
                  <label className="flex items-center gap-1 pb-1 text-[10px] text-text">
                    <input type="checkbox" checked={grouping} onChange={(e) => setGrouping(e.target.checked)} />
                    Group nearby changes
                  </label>
                  <span className="ml-auto text-[10px] text-muted">
                    {eventsLoading ? "Loading…" : `${eventTotal} events`}
                  </span>
                </div>

                <div className="overflow-x-auto">
                  <table className="w-full min-w-[520px] border-collapse text-[11px]">
                    <thead>
                      <tr className="text-left text-[10px] uppercase tracking-wide text-muted">
                        <th className="px-1 py-1">
                          <span className="sr-only">Select</span>
                        </th>
                        <th className="px-2 py-1">Change</th>
                        <th className="px-2 py-1">Area</th>
                        <th className="px-2 py-1">ha</th>
                        <th className="px-2 py-1">Confidence</th>
                        <th className="px-2 py-1">Last seen</th>
                      </tr>
                    </thead>
                    <tbody>
                      {pageRows.map((event) => (
                        <tr
                          key={event.id}
                          tabIndex={0}
                          role="button"
                          onClick={() => selectEvent(event.id)}
                          onKeyDown={(e) => {
                            if (e.key === "Enter" || e.key === " ") selectEvent(event.id);
                          }}
                          className="cursor-pointer border-t border-border hover:bg-surface-2"
                        >
                          <td className="px-1 py-1">
                            <input
                              type="checkbox"
                              aria-label={"Select " + plainClassKey(event.class)}
                              checked={selectedIds.has(event.id)}
                              onClick={(click) => click.stopPropagation()}
                              onChange={(change) => {
                                const next = new Set(selectedIds);
                                if (change.target.checked) next.add(event.id);
                                else next.delete(event.id);
                                setSelectedIds(next);
                              }}
                            />
                          </td>
                          <td className="px-2 py-1">
                            <span className="inline-flex items-center gap-1 text-text">
                              <span
                                className="h-2 w-2 rounded-sm"
                                style={{ backgroundColor: CLASS_COLORS[event.class] ?? "#c026d3" }}
                              />
                              {plainClassKey(event.class)}
                              {event.class === "road_candidate" && (
                                <span className="text-[10px] text-muted">
                                  � {(Number(((event.evidence ?? {}).road as { length_m?: number } | undefined)?.length_m ?? 0) / 1000).toFixed(1)} km
                                </span>
                              )}
                            </span>
                            <span className="ml-1 text-[10px] text-muted">{STATUS_LABEL[event.status] ?? event.status}</span>
                          </td>
                          <td className="max-w-[9rem] truncate px-2 py-1 text-muted">{areaById.get(event.area_id)?.name ?? "—"}</td>
                          <td className="mono-nums px-2 py-1">{event.area_ha?.toFixed(2) ?? "—"}</td>
                        <td className="px-2 py-1 capitalize">{confidenceTier(event.confidence)}</td>
                          <td className="mono-nums px-2 py-1 text-muted">{shortDate(event.last_date)}</td>
                        </tr>
                      ))}
                      {pageRows.length === 0 && (
                        <tr>
                          <td colSpan={6} className="px-2 py-4 text-center text-[11px] text-muted">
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

            {compareOpen && selectedArea && latestAreaRun?.date_a && latestAreaRun?.date_b && (
              <AreaBeforeAfter
                area={selectedArea}
                dateA={latestAreaRun.date_a}
                dateB={latestAreaRun.date_b}
                events={summary.events.filter((event) => event.area_id === selectedArea.id)}
              />
            )}
          </div>
        )}

        {summary && tab === "areas" && (
          <AreasTab
            areas={summary.areas}
            canManage={canManage}
            busy={busy}
            shapes={shapes}
            savedShapes={savedShapes}
            onMutate={mutation}
            onRefresh={() => {
              void load();
              void loadEvents();
            }}
            latestRuns={latestByArea}
            urbanOnly={urbanOnly}
          />
        )}

        {summary && tab === "runs" && <RunsTab runs={summary.runs} areas={areaById} />}

        {summary && tab === "vhr" && (
          <HighResTab areas={summary.areas} canUpload={canUploadVhr} />
        )}

        {summary && tab === "settings" && (
          <SettingsTab
            settings={settings}
            recipients={recipients}
            areas={summary.areas}
            canManage={canManage}
            busy={busy}
            onMutate={mutation}
            onRefresh={() => void load()}
          />
        )}
      </div>

      <MonitoringExplainer open={explainerOpen} onOpenChange={setExplainerOpen} />
      <Dialog open={glossaryOpen} onOpenChange={setGlossaryOpen}>
        <DialogContent className="w-[min(36rem,calc(100vw-2rem))]">
          <DialogTitle>Monitoring glossary</DialogTitle>
          <DialogDescription>Short definitions for every monitoring term.</DialogDescription>
          <dl className="mt-2 flex max-h-[60vh] flex-col gap-2 overflow-y-auto text-[11px]">
            {Object.entries(GLOSSARY).map(([key, entry]) => (
              <div key={key} className="rounded border border-border px-2 py-1">
                <dt className="font-semibold text-text">{entry.term}</dt>
                <dd className="text-muted">{entry.short}</dd>
                {entry.detail && <dd className="mt-0.5 text-text">{entry.detail}</dd>}
              </div>
            ))}
          </dl>
        </DialogContent>
      </Dialog>
      {summary && (
        <ReviewMode
          events={reviewEvents}
          areas={summary.areas}
          open={reviewOpen}
          onClose={() => setReviewOpen(false)}
          onChanged={() => {
            void load();
            void loadEvents();
          }}
        />
      )}

      {selected && summary && (
        <EventDrawer
          eventId={selected}
          areas={summary.areas}
          settings={settings}
          canManage={canManage}
          authorityConfigured={recipients.some((r) => r.role === "authority" && r.active)}
          onClose={() => {
            setSelected(null);
            setGlobalEvent(null);
          }}
          onChanged={() => void load()}
        />
      )}
    </main>
  );
}

/* ------------------------------------------------------------------ areas */

function SceneTimeline({
  area,
  dateA,
  dateB,
}: {
  area: WatchArea;
  dateA: string;
  dateB: string;
}) {
  const [scenes, setScenes] = useState<Array<{ date: string; cloudCover: number }>>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [selected, setSelected] = useState<string[]>([]);
  useEffect(() => {
    let cancelled = false;
    const from = new Date(Date.parse(dateA + "T00:00:00Z") - 15 * 86400000).toISOString().slice(0, 10);
    const to = new Date(Date.parse(dateB + "T00:00:00Z") + 15 * 86400000).toISOString().slice(0, 10);
    setLoading(true);
    setError(null);
    fetch("/api/monitor/areas/" + area.id + "/scenes?from=" + from + "&to=" + to, {
      credentials: "same-origin",
    })
      .then(async (response) => {
        const body = await response.json().catch(() => null);
        if (!response.ok) throw new Error(body?.message ?? "Could not load scenes.");
        if (!cancelled) setScenes(body.scenes ?? []);
      })
      .catch((err) => {
        if (!cancelled) setError(err instanceof Error ? err.message : "Could not load scenes.");
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [area.id, dateA, dateB]);
  return (
    <section className="mt-2 rounded border border-border bg-surface p-2">
      <div className="flex items-center justify-between gap-2">
        <p className="section-label">
          Scene timeline · {dateA} → {dateB}
        </p>
        <span className="text-[10px] text-muted">
          {loading ? "Loading scenes…" : error ?? "Select two scenes"}
        </span>
      </div>
      <div className="mt-1 flex gap-1 overflow-x-auto pb-1">
        {scenes.map((scene) => (
          <button
            key={scene.date}
            type="button"
            onClick={() =>
              setSelected((current) =>
                current.includes(scene.date)
                  ? current.filter((date) => date !== scene.date)
                  : [...current, scene.date].slice(-2),
              )
            }
            className={
              "min-w-[92px] rounded border p-0.5 text-left text-[9px] " +
              (selected.includes(scene.date)
                ? "border-accent bg-accent-soft text-accent"
                : "border-border text-muted")
            }
            title={scene.date + " · " + scene.cloudCover + "% cloud"}
          >
            <img
              loading="lazy"
              src={"/api/monitor/areas/" + area.id + "/imagery?date=" + scene.date}
              alt={scene.date}
              className="h-12 w-full rounded object-cover"
            />
            <span className="mono-nums block">{scene.date.slice(5)}</span>
            <span className="block">{scene.cloudCover}% cloud</span>
          </button>
        ))}
        {!loading && scenes.length === 0 && !error && (
          <span className="text-[10px] text-muted">No clear scenes in this range.</span>
        )}
      </div>
      <p className="text-[9px] text-muted">
        Click scenes to select two; images are cached. Full comparison opens from an event.
      </p>
    </section>
  );
}

function AreaBeforeAfter({
  area,
  dateA,
  dateB,
  events,
}: {
  area: WatchArea;
  dateA: string;
  dateB: string;
  events: ChangeEventRow[];
}) {
  const [split, setSplit] = useState(50);
  const [composite, setComposite] = useState<"true-color" | "false-color" | "ndvi">("true-color");
  const [outlines, setOutlines] = useState(true);
  const bbox = [area.min_lng, area.min_lat, area.max_lng, area.max_lat];
  const url = (date: string) =>
    "/api/monitor/areas/" + area.id + "/imagery?date=" + date + "&composite=" + composite;
  const rings = events
    .filter((event) => event.geometry.type === "Polygon")
    .map((event) => (event.geometry as GeoJSON.Polygon).coordinates[0] ?? []);
  const project = (ring: number[][]) =>
    ring
      .map(([lng, lat]) => {
        const x = ((lng - bbox[0]) / Math.max(1e-9, bbox[2] - bbox[0])) * 100;
        const y = ((bbox[3] - lat) / Math.max(1e-9, bbox[3] - bbox[1])) * 100;
        return x.toFixed(2) + "," + y.toFixed(2);
      })
      .join(" ");
  return (
    <section className="rounded border border-border bg-surface p-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="section-label">{area.name} · last successful run</p>
        <div className="flex flex-wrap items-center gap-1 text-[10px]">
          <span className="text-muted">{dateA} → {dateB}</span>
          <select
            value={composite}
            onChange={(e) => setComposite(e.target.value as typeof composite)}
            className="h-6 rounded border border-border bg-surface px-1 text-[10px] text-text"
            aria-label="Imagery type"
          >
            <option value="true-color">True colour</option>
            <option value="false-color">False colour</option>
            <option value="ndvi">NDVI</option>
          </select>
          <label className="flex items-center gap-1 text-text">
            <input type="checkbox" checked={outlines} onChange={(e) => setOutlines(e.target.checked)} />
            Event outlines
          </label>
        </div>
      </div>
      <div className="relative mt-1 overflow-hidden rounded border border-border">
        <img src={url(dateB)} alt={"After " + dateB} className="h-40 w-full object-cover" />
        <img
          src={url(dateA)}
          alt={"Before " + dateA}
          className="absolute inset-0 h-40 w-full object-cover"
          style={{ clipPath: "inset(0 " + (100 - split) + "% 0 0)" }}
        />
        {outlines && (
          <svg viewBox="0 0 100 100" preserveAspectRatio="none" className="pointer-events-none absolute inset-0 h-40 w-full" aria-hidden>
            {rings.map((ring, index) => (
              <polygon key={index} points={project(ring)} fill="none" stroke="#facc15" strokeWidth={0.4} />
            ))}
          </svg>
        )}
        <span className="absolute left-1 top-1 rounded bg-black/60 px-1.5 py-0.5 text-[10px] text-white">
          Before · {dateA}
        </span>
        <span className="absolute right-1 top-1 rounded bg-black/60 px-1.5 py-0.5 text-[10px] text-white">
          After · {dateB}
        </span>
        <input
          type="range"
          min={0}
          max={100}
          value={split}
          onChange={(e) => setSplit(Number(e.target.value))}
          aria-label="Whole-area before/after swipe"
          className="absolute bottom-0 left-0 w-full accent-accent"
          style={{ touchAction: "none" }}
        />
      </div>
    </section>
  );
}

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
  latestRuns,
  urbanOnly = false,
}: {
  areas: WatchArea[];
  canManage: boolean;
  busy: string | null;
  shapes: { id: string; geometry: GeoJSON.Polygon; name?: string }[];
  savedShapes: { id: string; geometry: GeoJSON.Polygon; name: string }[];
  onMutate: (label: string, fn: () => Promise<unknown>) => Promise<void>;
  onRefresh: () => void;
  latestRuns: Map<string, MonitorRun>;
  urbanOnly?: boolean;
}) {
  const [addOpen, setAddOpen] = useState(false);
  const [urbanBusyArea, setUrbanBusyArea] = useState<string | null>(null);
  const [clearDates, setClearDates] = useState<Record<string, Array<{ date: string; cloudCover: number; coverage: number }>>>({});
  const [pickedDates, setPickedDates] = useState<Record<string, { a: string; b: string }>>({});

  const runUrbanArea = async (area: WatchArea, dates?: { dateA: string; dateB: string }) => {
    setUrbanBusyArea(area.id);
    try {
      await fetch("/api/urban/analyze", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ areaId: area.id, ...(dates ?? {}) }),
      });
      onRefresh();
    } finally {
      setUrbanBusyArea(null);
    }
  };
  const loadClearDates = async (areaId: string) => {
    const response = await fetch("/api/urban/clear-dates", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ areaId }),
    });
    const body = (await response.json().catch(() => null)) as { scenes?: Array<{ date: string; cloudCover: number; coverage: number }> } | null;
    setClearDates((current) => ({ ...current, [areaId]: body?.scenes ?? [] }));
  };
  const [editing, setEditing] = useState<WatchArea | null>(null);
  const [runningId, setRunningId] = useState<string | null>(null);
  const [results, setResults] = useState<Record<string, string>>({});

  const resetResults = async (area: WatchArea) => {
    setResults((current) => ({ ...current, [area.id]: "Loading counts…" }));
    try {
      const counts = await api<{ events: number; runs: number }>(`/api/monitor/areas/${area.id}/reset`);
      if (
        !window.confirm(
          `Delete ${counts.events} events, their observations and ${counts.runs} runs for ${area.name}? This cannot be undone.`,
        )
      ) {
        setResults((current) => ({ ...current, [area.id]: "" }));
        return;
      }
      const deleted = await api<{ events: number; runs: number }>(
        `/api/monitor/areas/${area.id}/reset`,
        { method: "POST" },
      );
      setResults((current) => ({
        ...current,
        [area.id]: `Reset: deleted ${deleted.events} events and ${deleted.runs} runs.`,
      }));
    } catch (error) {
      setResults((current) => ({
        ...current,
        [area.id]: error instanceof Error ? error.message : "Reset failed.",
      }));
    } finally {
      onRefresh();
    }
  };

  const releaseLock = async (area: WatchArea) => {
    if (!window.confirm(`Release the lock on ${area.name}? Its running run is marked failed.`)) return;
    setResults((current) => ({ ...current, [area.id]: "Releasing lock…" }));
    try {
      await api(`/api/monitor/areas/${area.id}/release`, { method: "POST" });
      setResults((current) => ({ ...current, [area.id]: "Lock released manually." }));
    } catch (error) {
      setResults((current) => ({
        ...current,
        [area.id]: error instanceof Error ? error.message : "Could not release the lock.",
      }));
    } finally {
      onRefresh();
    }
  };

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
            : `Done: ${pluralCount(outcome.newEvents, "new change")}, ${pluralCount(
                          outcome.seenEvents,
                          "seen change",
                        )}.`;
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
      {urbanOnly && (
        <div className="flex flex-col gap-1.5 rounded border border-border bg-surface p-2">
          <p className="section-label">Urban areas</p>
          {areas.map((area) => {
            const run = latestRuns.get(area.id);
            const dates = pickedDates[area.id] ?? { a: "", b: "" };
            return (
              <div key={area.id} className="rounded border border-border p-1.5 text-[11px]">
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="min-w-0 flex-1 truncate font-medium">{area.name}</span>
                  <span className="text-muted">{run ? run.status : "no runs"}</span>
                  <Button size="sm" className="h-6 text-[10px]" disabled={urbanBusyArea === area.id} onClick={() => void runUrbanArea(area)}>
                    {urbanBusyArea === area.id ? "Running..." : "Analyse again"}
                  </Button>
                </div>
                {run && <p className="text-[10px] text-muted">{run.date_a ?? "-"} → {run.date_b ?? "-"} · {run.events_new} events</p>}
                <details className="mt-1">
                  <summary className="cursor-pointer text-[10px] text-accent" onClick={() => { if (!clearDates[area.id]) void loadClearDates(area.id); }}>
                    Advanced: choose dates
                  </summary>
                  <div className="mt-1 flex flex-wrap items-end gap-1">
                    {(["a", "b"] as const).map((slot) => (
                      <label key={slot} className="text-[10px] text-muted">
                        {slot === "a" ? "Before" : "After"}
                        <select
                          className="h-7 rounded border border-border bg-surface text-[10px]"
                          value={dates[slot]}
                          onChange={(event) => setPickedDates((current) => ({ ...current, [area.id]: { ...dates, [slot]: event.target.value } }))}
                        >
                          <option value="">Choose</option>
                          {(clearDates[area.id] ?? []).map((scene) => (
                            <option key={scene.date} value={scene.date}>{scene.date} · {scene.cloudCover.toFixed(0)}% cloud · {scene.coverage.toFixed(0)}% cover</option>
                          ))}
                        </select>
                      </label>
                    ))}
                    <Button
                      size="sm"
                      className="h-7 text-[10px]"
                      disabled={!dates.a || !dates.b || dates.a === dates.b || urbanBusyArea === area.id}
                      onClick={() => void runUrbanArea(area, { dateA: dates.a, dateB: dates.b })}
                    >
                      Run dates
                    </Button>
                  </div>
                </details>
              </div>
            );
          })}
        </div>
      )}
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
              <th className="px-2 py-1.5">Check every</th>
              <th className="px-2 py-1.5">Last run</th>
              <th className="px-2 py-1.5">Next run</th>
              <th className="px-2 py-1.5">Failures</th>
              <th className="px-2 py-1.5">Actions</th>
            </tr>
          </thead>
          <tbody>
            {areas.map((area) => {
              const latest = latestRuns.get(area.id);
              const leaseActive = isLeaseActive(area.running_since);
              const lastReason = latest
                ? latest.error
                  ? `Stage: ${(latest.stats?.debug as { stage?: string } | undefined)?.stage ?? latest.stage ?? "unknown"}. ${latest.error}`
                  : String(latest.stats?.skip_reason ?? "")
                : "";
              return (
              <tr key={area.id} className="border-t border-border align-top">
                <td className="px-2 py-1.5">
                  <p className="font-medium text-text">{area.name}</p>
                  <p className="text-[10px] text-muted">
                    {((area.area_km2 ?? 0) * 100).toFixed(1)} ha · Sensitivity {toUiPreset(area.preset) ?? area.preset} · min {area.min_patch_ha} ha · classes{" "}
                    {area.classes.join(", ")}
                  </p>
                  {isCustomDetection(resolveDetectionSettings(area.detection_settings)) && (
                    <span
                      className="mt-0.5 inline-block rounded bg-accent-soft px-1 py-0.5 text-[9px] text-accent"
                      title={"Changed: " + changedDetectionKeys(resolveDetectionSettings(area.detection_settings)).join(", ")}
                    >
                      Custom detection settings
                    </span>
                  )}
                  {leaseActive && (
                    <p className="mt-0.5 text-[10px] text-accent" role="status">
                      Running since {formatDate(area.running_since)} (stage: {latest?.stage ?? "starting"}),
                      lock expires in {leaseRemainingMinutes(area.running_since)} min
                    </p>
                  )}
                  {!leaseActive && results[area.id] && (
                    <p className="mt-0.5 text-[10px] text-accent" role="status">
                      {results[area.id]}
                    </p>
                  )}
                  {lastReason && (
                    <p className="mt-0.5 max-w-[22rem] text-[10px] text-muted">{lastReason}</p>
                  )}
                </td>
                <td className="px-2 py-1.5">
                  <span className={cn("rounded px-1.5 py-0.5 text-[10px]", area.enabled ? "bg-accent-soft text-accent" : "bg-surface-2 text-muted")}>
                    {area.enabled ? "enabled" : "disabled"}
                  </span>
                </td>
                <td className="mono-nums px-2 py-1.5">{area.cadence_days}d</td>
                <td className="px-2 py-1.5">
                  <div className="text-muted">{formatDate(area.last_run_at)}</div>
                  {latest && (
                    <span
                      className={cn(
                        "mt-0.5 inline-block rounded px-1.5 py-0.5 text-[10px]",
                        latest.status === "succeeded"
                          ? "bg-accent-soft text-accent"
                          : latest.status === "failed"
                            ? "bg-danger/10 text-danger"
                            : latest.status === "running"
                              ? "bg-surface-2 text-warning"
                              : "bg-surface-2 text-muted",
                      )}
                    >
                      {latest.status}
                    </span>
                  )}
                </td>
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
                        disabled={leaseActive || runningId === area.id}
                        title={leaseActive ? "A run already holds the lease for this area" : undefined}
                        onClick={() => {
                          if (!window.confirm(`Run ${area.name} now?`)) return;
                          void runNow(area);
                        }}
                      >
                        {leaseActive ? "Already running" : runningId === area.id ? "Running…" : "Run now"}
                      </Button>
                      {canManage && leaseActive && (
                        <Button
                          size="sm"
                          className="h-6 px-1.5 text-[10px]"
                          onClick={() => void releaseLock(area)}
                        >
                          Release lock
                        </Button>
                      )}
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
                        className="h-6 px-1.5 text-[10px]"
                        disabled={busy === `reset-${area.id}` || runningId === area.id}
                        onClick={() => void resetResults(area)}
                      >
                        Reset results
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
              );
            })}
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
  minPatchHa: 0.25,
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
  const [step, setStep] = useState(0);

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
          Step {step + 1} of 3 · Areas are limited to 100 km² and 25 km per bounding-box side.
        </DialogDescription>
        <div className="mt-2 flex gap-1">
          {["Choose area", "How often", "What to look for"].map((label, index) => (
            <span
              key={label}
              className={cn(
                "flex-1 rounded px-1 py-0.5 text-center text-[10px]",
                index === step ? "bg-accent-soft text-accent" : "bg-surface-2 text-muted",
              )}
            >
              {index + 1}. {label}
            </span>
          ))}
        </div>
        <div className="mt-3 flex flex-col gap-2">
          {step === 0 && (
            <>
              <label className="flex flex-col gap-0.5 text-[11px] text-muted">
                <span className="flex items-center gap-1">Shape <HelpTip term="watchArea" /></span>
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
              <p className="text-[10px] text-muted">
                Tip: choose a saved shape or draw one on the main map first.
              </p>
            </>
          )}

          {step === 1 && (
            <>
              <label className="flex flex-col gap-0.5 text-[11px] text-muted">
                <span className="flex items-center gap-1">Check every <HelpTip term="checkEvery" /></span>
                <input
                  type="number"
                  min={MONITOR_LIMITS.cadenceMin}
                  max={MONITOR_LIMITS.cadenceMax}
                  value={cadenceDays}
                  onChange={(e) => setCadenceDays(Number(e.target.value))}
                  className="h-7 rounded border border-border bg-surface px-2 text-xs text-text"
                />
                <span className="text-[10px]">days · 14 is recommended</span>
              </label>
              <label className="flex flex-col gap-0.5 text-[11px] text-muted">
                <span className="flex items-center gap-1">Compare with <HelpTip term="compareWith" /></span>
                <select
                  value={baselineDays === 45 ? "45" : baselineDays === 365 ? "365" : "custom"}
                  onChange={(e) => {
                    const value = e.target.value;
                    setBaselineDays(value === "45" ? 45 : value === "365" ? 365 : Math.max(14, baselineDays));
                  }}
                  className="h-7 rounded border border-border bg-surface px-2 text-xs text-text"
                >
                  <option value="45">Recent (45 days)</option>
                  <option value="365">Same season last year (365 days, best for avoiding crop changes)</option>
                  <option value="custom">Custom days</option>
                </select>
                {baselineDays !== 45 && baselineDays !== 365 && (
                  <input
                    type="number"
                    min={MONITOR_LIMITS.baselineMin}
                    max={MONITOR_LIMITS.baselineMax}
                    value={baselineDays}
                    onChange={(e) => setBaselineDays(Number(e.target.value))}
                    className="mt-1 h-7 rounded border border-border bg-surface px-2 text-xs text-text"
                  />
                )}
              </label>
            </>
          )}

          {step === 2 && (
            <>
              <fieldset className="text-[11px] text-muted">
                <legend className="mb-1 flex items-center gap-1">What to look for <HelpTip term="classes" /></legend>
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
                <p className="mt-1 text-[10px]">
                  Recommended: Possible new construction and Vegetation loss.
                </p>
              </fieldset>
              <label className="flex flex-col gap-0.5 text-[11px] text-muted">
                <span className="flex items-center gap-1">Sensitivity <HelpTip term="sensitivity" /></span>
                <select
                  value={preset}
                  onChange={(e) => setPreset(e.target.value as (typeof PRESETS)[number])}
                  className="h-7 rounded border border-border bg-surface px-2 text-xs text-text"
                >
                  {PRESETS.map((value) => (
                    <option key={value}>{value}</option>
                  ))}
                </select>
                <span className="text-[10px]">Medium is recommended.</span>
              </label>
              <details className="rounded border border-border px-2 py-1 text-[11px]">
                <summary className="cursor-pointer text-muted">Advanced</summary>
                <label className="mt-1 flex flex-col gap-0.5 text-muted">
                  <span className="flex items-center gap-1">Minimum patch (ha) <HelpTip term="minimumPatch" /></span>
                  <input
                    type="number"
                    min={MONITOR_LIMITS.minPatchMin}
                    max={MONITOR_LIMITS.minPatchMax}
                    step={0.01}
                    value={minPatchHa}
                    onChange={(e) => setMinPatchHa(Number(e.target.value))}
                    className="h-7 rounded border border-border bg-surface px-2 text-xs text-text"
                  />
                  <span className="text-[10px]">0.25 ha is recommended. Under 0.1 ha is a few pixels and mostly noise.</span>
                </label>
              </details>
            </>
          )}

          {formError && (
            <p className="text-[10px] text-danger" role="alert">
              {formError}
            </p>
          )}

          <div className="mt-1 flex items-center justify-between gap-2">
            <Button
              size="sm"
              className="h-7 px-2 text-[11px]"
              disabled={step === 0}
              onClick={() => setStep((value) => Math.max(0, value - 1))}
            >
              Back
            </Button>
            {step < 2 ? (
              <Button
                variant="primary"
                size="sm"
                className="h-7 px-3 text-[11px]"
                disabled={(step === 0 && (!shapeKey || !name.trim())) || formError !== null}
                onClick={() => setStep((value) => Math.min(2, value + 1))}
              >
                Next
              </Button>
            ) : (
              <Button
                variant="primary"
                size="sm"
                className="h-7 px-3 text-[11px]"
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
            )}
          </div>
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
  const [detection, setDetection] = useState(() => resolveDetectionSettings(area.detection_settings));
  const [preview, setPreview] = useState<{
    loading: boolean;
    error: string | null;
    result: { newCount: number; removedCount: number; stayCount: number; puEstimate: number | null } | null;
  }>({ loading: false, error: null, result: null });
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
              Check every (days)
              <input type="number" min={MONITOR_LIMITS.cadenceMin} max={MONITOR_LIMITS.cadenceMax} value={cadenceDays} onChange={(e) => setCadenceDays(Number(e.target.value))} className="h-7 rounded border border-border bg-surface px-2 text-xs text-text" />
            </label>
            <label className="flex flex-col gap-0.5 text-[11px] text-muted">
              Compare with (days)
              <input type="number" min={MONITOR_LIMITS.baselineMin} max={MONITOR_LIMITS.baselineMax} value={baselineDays} onChange={(e) => setBaselineDays(Number(e.target.value))} className="h-7 rounded border border-border bg-surface px-2 text-xs text-text" />
            </label>
            <label className="flex flex-col gap-0.5 text-[11px] text-muted">
              Sensitivity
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
          <details className="rounded border border-border px-2 py-1 text-[11px]">
            <summary className="cursor-pointer text-muted">
              Advanced detection settings
              {isCustomDetection(detection) ? " · Custom" : ""}
            </summary>
            <div className="mt-1 flex flex-wrap gap-1">
              {(["conservative", "balanced", "sensitive"] as const).map((name) => (
                <Button key={name} size="sm" className="h-5 px-1 text-[10px]" onClick={() => setDetection(presetDetectionSettings(name))}>
                  {name}
                </Button>
              ))}
              <Button size="sm" className="h-5 px-1 text-[10px]" onClick={() => setDetection(resolveDetectionSettings({}))}>
                Reset
              </Button>
            </div>
            <fieldset className="mt-1 text-[11px] text-muted">
              <legend className="mb-0.5">Classes</legend>
              <div className="flex flex-wrap gap-2">
                {MONITOR_CLASS_KEYS.map((key) => (
                  <label key={key} className="inline-flex items-center gap-1 text-text">
                    <input
                      type="checkbox"
                      checked={classes.includes(key)}
                      onChange={(e) =>
                        setClasses((current) =>
                          e.target.checked
                            ? [...current, key]
                            : current.filter((item) => item !== key),
                        )
                      }
                    />
                    {CLASS_LABEL[key] ?? key}
                  </label>
                ))}
              </div>
            </fieldset>
            <div className="mt-1 grid grid-cols-2 gap-1.5">
              <label className="flex flex-col gap-0.5 text-muted">
                Max scene cloud (%)
                <input type="number" min={5} max={40} value={detection.maxCloud} onChange={(e) => setDetection((d) => ({ ...d, maxCloud: Number(e.target.value) }))} className="h-6 rounded border border-border bg-surface px-1 text-[11px] text-text" />
              </label>
              <label className="flex flex-col gap-0.5 text-muted">
                Min valid data (%)
                <input type="number" min={50} max={95} value={detection.minValidPct} onChange={(e) => setDetection((d) => ({ ...d, minValidPct: Number(e.target.value) }))} className="h-6 rounded border border-border bg-surface px-1 text-[11px] text-text" />
              </label>
              <label className="flex flex-col gap-0.5 text-muted">
                Min confidence to store
                <input type="number" min={0} max={100} value={detection.minConfidence} onChange={(e) => setDetection((d) => ({ ...d, minConfidence: Number(e.target.value) }))} className="h-6 rounded border border-border bg-surface px-1 text-[11px] text-text" />
              </label>
              <label className="flex flex-col gap-0.5 text-muted">
                Min event size (ha)
                <input type="number" min={0.01} max={100} step={0.01} value={detection.minEventHa} onChange={(e) => setDetection((d) => ({ ...d, minEventHa: Number(e.target.value) }))} className="h-6 rounded border border-border bg-surface px-1 text-[11px] text-text" />
              </label>
            </div>
            <label className="mt-1 flex items-center gap-1 text-text">
              <input type="checkbox" checked={detection.requirePersistence} onChange={(e) => setDetection((d) => ({ ...d, requirePersistence: e.target.checked }))} />
              Store only events seen in 2 or more checks
            </label>
            <p className="mt-1 text-[10px] text-muted">
              Weights: NDBI {detection.weights?.ndbiRise ?? 25} · NDVI {detection.weights?.ndviDrop ?? 20} · brightness {detection.weights?.brightnessRise ?? 15} · shape {detection.weights?.shape ?? 10} · radar {detection.weights?.radarRise ?? 15} · seen {detection.weights?.seenTwice ?? 10}
            </p>
            <p className="text-[10px] text-muted">
              Changed: {isCustomDetection(detection) ? changedDetectionKeys(detection).join(", ") : "defaults"} · changing settings never rewrites old events.
            </p>
          </details>
          <div className="rounded border border-border bg-surface-2 px-2 py-1 text-[10px]">
            <div className="flex items-center gap-2">
              <Button
                size="sm"
                className="h-6 px-2 text-[10px]"
                disabled={preview.loading}
                onClick={() => {
                  setPreview({ loading: true, error: null, result: null });
                  fetch("/api/monitor/areas/" + area.id + "/preview-settings", {
                    method: "POST",
                    headers: { "Content-Type": "application/json" },
                    credentials: "same-origin",
                    body: JSON.stringify({ detectionSettings: detection }),
                  })
                    .then(async (response) => {
                      const body = await response.json().catch(() => null);
                      if (!response.ok) throw new Error(body?.message ?? "Preview failed.");
                      setPreview({ loading: false, error: null, result: body });
                    })
                    .catch((error) => {
                      setPreview({
                        loading: false,
                        error: error instanceof Error ? error.message : "Preview failed.",
                        result: null,
                      });
                    });
                }}
              >
                {preview.loading ? "Previewing…" : "Preview with these settings"}
              </Button>
              {preview.result && (
                <span className="text-text">
                  {preview.result.newCount} new · {preview.result.removedCount} disappear ·{" "}
                  {preview.result.stayCount} stay
                  {preview.result.puEstimate !== null
                    ? " · ~" + preview.result.puEstimate.toFixed(1) + " PU"
                    : ""}
                </span>
              )}
              {preview.error && <span className="text-danger">{preview.error}</span>}
            </div>
            <p className="mt-0.5 text-muted">
              Dry run on the last successful date pair; nothing is saved or emailed.
            </p>
          </div>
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
                detectionSettings: detection,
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
            <th className="px-2 py-1.5">Stage</th>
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
              <td className="px-2 py-1.5 text-muted">{run.stage ?? "—"}</td>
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
              <td colSpan={9} className="px-2 py-4 text-center text-[11px] text-muted">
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
  onRefresh,
}: {
  settings: MonitorSettings | null;
  recipients: AlertRecipient[];
  areas: WatchArea[];
  canManage: boolean;
  busy: string | null;
  onMutate: (label: string, fn: () => Promise<unknown>) => Promise<void>;
  onRefresh: () => void;
}) {
  const [form, setForm] = useState<Partial<MonitorSettings>>(settings ?? {});
  const [email, setEmail] = useState("");
  const [addName, setAddName] = useState("");
  const [addOrg, setAddOrg] = useState("");
  const [addArea, setAddArea] = useState("");
  const [consent, setConsent] = useState(false);
  const [recipientError, setRecipientError] = useState<string | null>(null);
  const [recipientBusy, setRecipientBusy] = useState<string | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editName, setEditName] = useState("");
  const [editOrg, setEditOrg] = useState("");
  const [editArea, setEditArea] = useState("");
  const [editActive, setEditActive] = useState(true);
  const [checkAreaId, setCheckAreaId] = useState(areas[0]?.id ?? "");
  const [checking, setChecking] = useState(false);
  const [urbanOps, setUrbanOps] = useState<string | null>(null);
  const urbanCancel = useRef(false);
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

  const recipientAction = async (label: string, action: () => Promise<unknown>) => {
    setRecipientBusy(label);
    setRecipientError(null);
    try {
      await action();
      await Promise.resolve(onRefresh());
    } catch (error) {
      setRecipientError(error instanceof Error ? error.message : "Recipient action failed.");
    } finally {
      setRecipientBusy(null);
    }
  };

  const startEdit = (recipient: AlertRecipient) => {
    setEditingId(recipient.id);
    setEditName(recipient.name);
    setEditOrg(recipient.organisation ?? "");
    setEditArea(recipient.area_id ?? "");
    setEditActive(recipient.active);
    setRecipientError(null);
  };

  const removeNonUrban = async () => {
    if (!window.confirm("Remove every event not produced by urban-v1, including observations and evidence? This cannot be undone.")) return;
    setUrbanOps("Removing non-urban events...");
    try {
      const result = await api<{ deleted: number }>("/api/urban/cleanup", { method: "POST", body: "{}" });
      setUrbanOps(`Removed ${result.deleted} non-urban event(s).`);
      onRefresh();
    } catch (error) {
      setUrbanOps(error instanceof Error ? error.message : "Removal failed.");
    }
  };

  const reanalyseAll = async () => {
    setUrbanOps("Loading urban areas...");
    urbanCancel.current = false;
    try {
      const list = await api<{ areas: WatchArea[]; estimatePerArea: number }>("/api/urban/reanalyse");
      if (!list.areas.length) { setUrbanOps("No urban watch areas found."); return; }
      if (!window.confirm(`Re-analyse ${list.areas.length} urban area(s) sequentially? Estimated about ${list.areas.length * list.estimatePerArea} PU.`)) return;
      let done = 0;
      for (const area of list.areas) {
        if (urbanCancel.current) break;
        setUrbanOps(`Re-analysing ${done + 1} of ${list.areas.length}: ${area.name}`);
        await fetch("/api/urban/analyze", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ areaId: area.id }) });
        done++;
      }
      setUrbanOps(urbanCancel.current ? `Cancelled after ${done} area(s).` : `Re-analysed ${done} urban area(s).`);
      onRefresh();
    } catch (error) {
      setUrbanOps(error instanceof Error ? error.message : "Re-analysis failed.");
    }
  };

  const admin = recipients.find((recipient) => recipient.role === "admin");
  const authority = recipients.filter((recipient) => recipient.role !== "admin");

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
            {checking ? "Checking�?�" : "Check connection"}
          </Button>
          <Button
            size="sm"
            variant="ghost"
            className="h-7 px-2 text-[11px]"
            disabled={checking || !checkAreaId}
            onClick={async () => {
              setChecking(true);
              setCheckResult(null);
              try {
                const result = await api<typeof checkResult>("/api/monitor/check", {
                  method: "POST",
                  body: JSON.stringify({ areaId: checkAreaId, storage: false }),
                });
                setCheckResult(result ? { ...result, storage: null } : null);
              } catch (err) {
                setCheckResult({ catalogue: { ok: false, stage: "imagery", message: err instanceof Error ? err.message : "failed" } });
              } finally {
                setChecking(false);
              }
            }}
          >
            Check imagery
          </Button>
          <Button
            size="sm"
            variant="ghost"
            className="h-7 px-2 text-[11px]"
            disabled={checking || !checkAreaId}
            onClick={async () => {
              setChecking(true);
              setCheckResult(null);
              try {
                const result = await api<typeof checkResult>("/api/monitor/check", {
                  method: "POST",
                  body: JSON.stringify({ areaId: checkAreaId, storage: true }),
                });
                setCheckResult(result);
              } catch (err) {
                setCheckResult({ storage: { ok: false, message: err instanceof Error ? err.message : "failed" } });
              } finally {
                setChecking(false);
              }
            }}
          >
            Check evidence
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
        <div className="mb-2 flex flex-wrap gap-1.5">
          <Button size="sm" variant="secondary" className="text-[10px]" disabled={!canManage || Boolean(urbanOps)} onClick={() => void removeNonUrban()}>
            Remove events not produced by the urban engine
          </Button>
          <Button size="sm" variant="secondary" className="text-[10px]" disabled={!canManage || Boolean(urbanOps)} onClick={() => void reanalyseAll()}>
            Re-analyse all urban areas
          </Button>
          {urbanOps && <Button size="sm" variant="ghost" className="text-[10px]" onClick={() => { urbanCancel.current = true; }}>Cancel</Button>}
        </div>
        {urbanOps && <p className="mb-2 text-[10px] text-muted">{urbanOps}</p>}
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
        {recipientError && (
          <p className="mb-2 rounded border border-danger/30 bg-danger/10 px-2 py-1 text-[11px] text-danger" role="alert">
            {recipientError}
          </p>
        )}

        <div className="mb-2 rounded border border-border bg-surface-2 px-2 py-1.5 text-[11px]">
          <p className="font-medium text-text">Admin digest mailbox</p>
          <p className="mono-nums text-muted">{admin?.email ?? "Not configured in server settings"}</p>
          <p className="text-[10px] text-muted">
            Admin digests go here while &quot;Admin digest emails&quot; is checked. This row is
            read-only and repaired automatically from EMAIL_FIXED_RECIPIENT.
          </p>
          <span className={cn("mt-1 inline-block rounded px-1.5 py-0.5 text-[10px]", admin?.active ? "bg-accent-soft text-accent" : "bg-surface-2 text-muted")}>
            {admin ? (admin.active ? "active" : "inactive (repairing)") : "missing (repairing)"}
          </span>
        </div>

        <ul className="flex flex-col gap-1 text-[11px]">
          {authority.map((recipient) => (
            <li key={recipient.id} className="flex flex-col gap-1 rounded border border-border px-2 py-1">
              <div className="flex flex-wrap items-center gap-2">
                <span className="min-w-0 flex-1 truncate text-text">{recipient.email}</span>
                <span className="rounded bg-surface-2 px-1 py-0.5 text-[10px] text-muted">
                  {recipient.area_id ? areas.find((area) => area.id === recipient.area_id)?.name ?? "area" : "all areas"}
                </span>
                <span className={cn("rounded px-1 py-0.5 text-[10px]", recipient.active ? "bg-accent-soft text-accent" : "bg-surface-2 text-muted")}>
                  {recipient.active ? "active" : "inactive"}
                </span>
                {canManage && (
                  <div className="flex flex-wrap gap-1">
                    <Button
                      size="sm"
                      className="h-5 px-1 text-[10px]"
                      disabled={recipientBusy === "edit"}
                      onClick={() => startEdit(recipient)}
                    >
                      Edit
                    </Button>
                    <Button
                      size="sm"
                      className="h-5 px-1 text-[10px]"
                      disabled={recipientBusy === recipient.id}
                      onClick={() =>
                        void recipientAction(recipient.id, () =>
                          api(`/api/monitor/recipients/${recipient.id}`, {
                            method: "PATCH",
                            body: JSON.stringify({ active: !recipient.active }),
                          }),
                        )
                      }
                    >
                      {recipient.active ? "Deactivate" : "Activate"}
                    </Button>
                    <Button
                      size="sm"
                      className="h-5 px-1 text-[10px] text-danger"
                      disabled={recipientBusy === `del-${recipient.id}`}
                      onClick={() => {
                        if (!window.confirm(`Delete recipient ${recipient.email}?`)) return;
                        void recipientAction(`del-${recipient.id}`, () =>
                          api(`/api/monitor/recipients/${recipient.id}`, { method: "DELETE" }),
                        );
                      }}
                    >
                      Delete
                    </Button>
                  </div>
                )}
              </div>
              {(recipient.name || recipient.organisation) && (
                <p className="text-[10px] text-muted">
                  {[recipient.name, recipient.organisation].filter(Boolean).join(" · ")}
                </p>
              )}
              {editingId === recipient.id && (
                <div className="mt-1 flex flex-col gap-1.5 border-t border-border pt-1.5">
                  <input value={editName} onChange={(e) => setEditName(e.target.value)} placeholder="Name" className="h-7 rounded border border-border bg-surface px-2 text-xs text-text" />
                  <input value={editOrg} onChange={(e) => setEditOrg(e.target.value)} placeholder="Organisation" className="h-7 rounded border border-border bg-surface px-2 text-xs text-text" />
                  <select value={editArea} onChange={(e) => setEditArea(e.target.value)} className="h-7 rounded border border-border bg-surface px-2 text-xs text-text">
                    <option value="">All areas</option>
                    {areas.map((area) => (
                      <option key={area.id} value={area.id}>{area.name}</option>
                    ))}
                  </select>
                  <label className="flex items-center gap-1.5 text-text">
                    <input type="checkbox" checked={editActive} onChange={(e) => setEditActive(e.target.checked)} />
                    Active
                  </label>
                  <div className="flex gap-1">
                    <Button
                      size="sm"
                      className="h-6 px-2 text-[10px]"
                      disabled={recipientBusy === "save-edit"}
                      onClick={() =>
                        void recipientAction("save-edit", () =>
                          api(`/api/monitor/recipients/${recipient.id}`, {
                            method: "PATCH",
                            body: JSON.stringify({
                              name: editName.trim(),
                              organisation: editOrg.trim() || null,
                              areaId: editArea || null,
                              active: editActive,
                            }),
                          }),
                        ).then(() => setEditingId(null))
                      }
                    >
                      Save
                    </Button>
                    <Button size="sm" className="h-6 px-2 text-[10px]" onClick={() => setEditingId(null)}>
                      Cancel
                    </Button>
                  </div>
                </div>
              )}
            </li>
          ))}
          {authority.length === 0 && <li className="text-muted">No authority recipients yet.</li>}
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
            <div className="grid grid-cols-2 gap-1.5">
              <input value={addName} onChange={(e) => setAddName(e.target.value)} placeholder="Name" className="h-7 rounded border border-border bg-surface px-2 text-xs text-text" />
              <input value={addOrg} onChange={(e) => setAddOrg(e.target.value)} placeholder="Organisation" className="h-7 rounded border border-border bg-surface px-2 text-xs text-text" />
            </div>
            <select value={addArea} onChange={(e) => setAddArea(e.target.value)} className="h-7 rounded border border-border bg-surface px-2 text-xs text-text">
              <option value="">All areas</option>
              {areas.map((area) => (
                <option key={area.id} value={area.id}>{area.name}</option>
              ))}
            </select>
            <label className="flex items-start gap-1.5 text-text">
              <input type="checkbox" checked={consent} onChange={(e) => setConsent(e.target.checked)} className="mt-0.5" />
              This person has agreed to receive these alerts
            </label>
            <Button
              size="sm"
              className="h-7 self-start px-2 text-[10px]"
              disabled={recipientBusy === "add" || !email.trim() || !consent}
              onClick={() =>
                void recipientAction("add", () =>
                  api("/api/monitor/recipients", {
                    method: "POST",
                    body: JSON.stringify({
                      email: email.trim(),
                      role: "authority",
                      name: addName.trim() || undefined,
                      organisation: addOrg.trim() || undefined,
                      areaId: addArea || null,
                      consent,
                    }),
                  }),
                ).then(() => {
                  setEmail("");
                  setAddName("");
                  setAddOrg("");
                  setAddArea("");
                  setConsent(false);
                })
              }
            >
              Add authority recipient
            </Button>
            <p className="text-[10px] text-muted">
              Adding the admin address (or an email already listed for the same area scope) is
              rejected with a specific message.
            </p>
          </div>
        )}
      </div>
    </section>
  );
}
