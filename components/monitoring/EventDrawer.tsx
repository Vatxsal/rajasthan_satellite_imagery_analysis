"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useAppStore } from "@/store/useAppStore";
import Link from "next/link";
import { ArrowLeft, X } from "lucide-react";
import Button from "@/components/ui/Button";
import { cn } from "@/components/ui/cn";
import HelpTip from "./HelpTip";
import { GLOSSARY } from "@/lib/monitor/glossary";
import { plainClassKey } from "@/lib/monitor/plan";
import { chartGeometry } from "@/lib/monitor/chart";
import { bboxFromGeometry } from "@/lib/cdse/geometry";
import { ringToPercent } from "@/lib/monitor/evidenceGeometry";
import { evidenceWindow } from "@/lib/monitor/evidenceWindow";
import { confidenceTier, eventDateRange, formatMonitorDate } from "@/lib/monitor/eventDates";
import { districtsFc, tehsilsFc } from "@/lib/data/boundaries";
import type {
  EventObservation,
  ChangeEventRow,
  MonitorSettings,
  WatchArea,
} from "@/lib/monitor/types";

const STATUS_LABEL: Record<string, string> = {
  new: "New",
  confirmed: "Confirmed",
  field_check: "Needs field check",
  false_positive: "False positive",
  resolved: "Resolved",
};

function ObservationChart({ observations }: { observations: EventObservation[] }) {
  const points = observations
    .filter((row) => typeof row.area_ha === "number")
    .map((row) => ({ date: row.scene_date ?? row.created_at.slice(0, 10), value: row.area_ha ?? 0 }))
    .sort((a, b) => a.date.localeCompare(b.date));
  const geo = chartGeometry(points, 320, 104);
  if (points.length === 0) {
    return <p className="text-[11px] text-muted">No observations yet.</p>;
  }
  return (
    <div>
      <svg
        viewBox={`0 0 ${geo.width} ${geo.height}`}
        className="h-[104px] w-full"
        role="img"
        aria-label="Area over time"
      >
        {geo.yTicks.map((tick) => (
          <g key={tick.value}>
            <line x1={34} x2={geo.width - 10} y1={tick.y} y2={tick.y} stroke="#e2e8f0" strokeWidth={1} />
            <text x={30} y={tick.y + 3} textAnchor="end" fontSize={8} fill="#64748b">
              {tick.label}
            </text>
          </g>
        ))}
        {geo.areaPath && <path d={geo.areaPath} fill="#dbeafe" opacity={0.7} />}
        {geo.linePath && (
          <path d={geo.linePath} fill="none" stroke="#1d4ed8" strokeWidth={2} strokeLinejoin="round" />
        )}
        {geo.points.map((point) => (
          <circle key={`${point.date}-${point.x}`} cx={point.x} cy={point.y} r={3} fill="#1d4ed8">
            <title>{`${point.date}: ${point.value.toFixed(2)} ha`}</title>
          </circle>
        ))}
        {geo.xLabels.map((label, index) => (
          <text
            key={`${label.date}-${index}`}
            x={label.x}
            y={geo.height - 6}
            textAnchor={index === 0 ? "start" : index === geo.xLabels.length - 1 ? "end" : "middle"}
            fontSize={8}
            fill="#64748b"
          >
            {label.date}
          </text>
        ))}
      </svg>
      {points.length === 1 && <p className="text-[10px] text-muted">Seen once</p>}
    </div>
  );
}

const FACTOR_HELP: Record<string, keyof typeof GLOSSARY> = {
  ndbiRise: "ndbi",
  ndviDrop: "ndvi",
  brightness: "brightness",
  greyness: "brightness",
  shape: "shape",
  radar: "radar",
  seen: "timesSeen",
};

function RoadEvidence({ event }: { event: ChangeEventRow }) {
  const road = (event.evidence ?? {}).road as Record<string, unknown> | undefined;
  if (!road) return null;
  const n = (key: string) => Number(road[key] ?? 0);
  return (
    <section className="rounded border border-border bg-surface-2 p-2 text-[11px]">
      <p className="section-label">Road evidence</p>
      <div className="mt-1 grid grid-cols-2 gap-x-2 gap-y-0.5 text-[10px] text-muted">
        <span>Length <b className="text-text">{(n("length_m") / 1000).toFixed(2)} km</b></span>
        <span>Mean width <b className="text-text">{n("mean_width_m").toFixed(1)} m</b></span>
        <span>Straightness <b className="text-text">{n("straightness").toFixed(2)}</b></span>
        <span>Junctions / 500 m <b className="text-text">{n("junctions_per_500m").toFixed(1)}</b></span>
        <span>Elongation <b className="text-text">{n("elongation").toFixed(1)}</b></span>
        <span>Context <b className="text-text">{String(road.context ?? "unavailable")}</b></span>
      </div>
      <p className="mt-1 text-[10px] text-muted">
        Context compares the centreline with OpenStreetMap roads, canals and railways. A match
        means widening/resurfacing; canals/rail are excluded. At 10 m narrow village roads are
        invisible and tracks or field boundaries can look similar. Context (c) OpenStreetMap contributors (ODbL).
      </p>
    </section>
  );
}

function WhyFlagged({ event }: { event: ChangeEventRow }) {
  const evidence = (event.evidence ?? {}) as Record<string, unknown>;
  const factors = Array.isArray(evidence.factors)
    ? (evidence.factors as Array<{ key?: string; label?: string; contribution?: number; max?: number; value?: number; unit?: string; active?: boolean }>)
    : [];
  const number = (key: string): number | null =>
    typeof evidence[key] === "number" ? (evidence[key] as number) : null;
  const score = number("score");
  const dates = eventDateRange(event);
  return (
    <section className="rounded border border-border bg-surface-2 p-2 text-[11px]">
      <p className="section-label flex items-center gap-1">
        Why flagged <HelpTip term="confidence" />
        {event.source === "vhr" && (
          <span className="rounded bg-accent-soft px-1 text-[9px] text-accent">VHR</span>
        )}
      </p>
      {event.source === "vhr" && Boolean(evidence.vhr_cross_check) && (
        <p className="mt-1 rounded border border-border bg-surface px-1.5 py-1 text-[10px] text-muted">
          {String((evidence.vhr_cross_check as { status?: string }).status ?? "")}
        </p>
      )}
      <p className="mt-0.5 text-muted">
        {dates.beforeLabel} → {dates.afterLabel} · patch{" "}
        {number("patchHa")?.toFixed(2) ?? event.area_ha?.toFixed(2) ?? "—"} ha (
        {number("patchPixels") ?? "—"} px)
      </p>
      <p className="mt-1 text-[11px] font-semibold text-text">
        Confidence {confidenceTier(event.confidence)} ({event.confidence ?? "—"}%)
      </p>
      <p className="text-[10px] leading-snug text-muted">
        Spectral evidence score is one factor. Confidence also applies penalties for tiny patches,
        missing radar and a change seen only once.
      </p>
      {score !== null ? (
        <>
          <div className="mt-1 flex items-center gap-2">
            <span className="text-xs font-semibold text-text">Spectral evidence score {score}/100</span>
            <span className="text-[10px] text-muted">{String(evidence.subLabel ?? "")}</span>
            {typeof evidence.confidenceCap === "number" && (
              <span className="rounded bg-warning/10 px-1 text-[10px] text-warning">
                Confidence capped at {evidence.confidenceCap}% (small patch)
              </span>
            )}
          </div>
          <div className="mt-1 flex flex-col gap-0.5">
            {factors.map((factor) => (
              <div key={factor.key ?? factor.label} className="flex items-center gap-1 text-[10px]">
                <span className="w-28 shrink-0 text-muted">
                  {factor.label}
                  {factor.key && FACTOR_HELP[factor.key] ? <HelpTip term={FACTOR_HELP[factor.key]} /> : null}
                </span>
                <span className="h-1.5 flex-1 overflow-hidden rounded bg-border">
                  <span
                    className="block h-full bg-accent"
                    style={{ width: Math.max(0, Math.min(100, ((factor.contribution ?? 0) / Math.max(factor.max ?? 1, 1e-6)) * 100)) + "%" }}
                  />
                </span>
                <span className="mono-nums w-10 text-right text-text">
                  {Math.round(factor.contribution ?? 0)}
                </span>
              </div>
            ))}
          </div>
          <div className="mt-1 grid grid-cols-2 gap-x-2 gap-y-0.5 text-[10px] text-muted">
            <span>ΔNDVI {number("dNdvi")?.toFixed(3) ?? "—"}</span>
            <span>ΔNDBI {number("dNdbi")?.toFixed(3) ?? "—"}</span>
            <span>ΔBSI {number("dBsi")?.toFixed(3) ?? "—"}</span>
            <span>Brightness {number("brightnessPct")?.toFixed(1) ?? "—"}%</span>
            <span>Greyness {number("greynessDelta")?.toFixed(3) ?? "—"}</span>
            <span>MNDWI after {number("mndwiAfter")?.toFixed(3) ?? "—"}</span>
            <span>Radar {number("radarDb") !== null ? number("radarDb")!.toFixed(1) + " dB" : "not available"}</span>
            <span>WorldCover {number("worldCoverBefore") ?? "—"}</span>
            <span>Compactness {number("compactness")?.toFixed(2) ?? "—"}</span>
            <span>Times seen {event.observations}</span>
          </div>
        </>
      ) : (
        <p className="mt-1 text-muted">
          Detailed evidence will appear after the next successful run with this feature enabled.
        </p>
      )}
      <p className="mt-1 text-[10px] text-muted">
        What this cannot tell you: this is a spectral change at 10 m, not a building footprint or a
        legal finding.
      </p>
    </section>
  );
}

export default function EventDrawer({
  eventId,
  areas,
  settings,
  canManage,
  authorityConfigured,
  onClose,
  onChanged,
}: {
  eventId: string;
  areas: WatchArea[];
  settings: MonitorSettings | null;
  canManage: boolean;
  authorityConfigured: boolean;
  onClose: () => void;
  onChanged: () => void;
}) {
  const [event, setEvent] = useState<ChangeEventRow | null>(null);
  const [observations, setObservations] = useState<EventObservation[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [notes, setNotes] = useState("");
  const [busy, setBusy] = useState(false);
  const [split, setSplit] = useState(50);
  const [outline, setOutline] = useState(true);
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [fullscreen, setFullscreen] = useState(false);
  const [evidence, setEvidence] = useState<{
    beforeUrl: string;
    afterUrl: string;
    beforeDate: string | null;
    afterDate: string | null;
  } | null>(null);
  const [evidenceLoading, setEvidenceLoading] = useState(false);
  const [evidenceError, setEvidenceError] = useState<string | null>(null);
  const [evidencePu, setEvidencePu] = useState<number | null>(null);
  const [imageFailed, setImageFailed] = useState(false);
  const autoEvidence = useRef(false);

  const load = useCallback(async () => {
    try {
      const response = await fetch(`/api/monitor/events/${eventId}`, { credentials: "same-origin" });
      const body = await response.json().catch(() => null);
      if (!response.ok) {
        setError(body?.message ?? "Couldn't load the event.");
        return;
      }
      setEvent(body.event);
      setObservations(body.observations ?? []);
      setNotes(body.event?.notes ?? "");
    } catch {
      setError("Couldn't reach the server.");
    }
  }, [eventId]);

  useEffect(() => {
    void load();
  }, [load]);

  const loadEvidenceState = useCallback(async () => {
    try {
      const response = await fetch(`/api/monitor/events/${eventId}/evidence`, {
        credentials: "same-origin",
      });
      const body = (await response.json().catch(() => null)) as {
        status?: string;
        reason?: string;
        beforeUrl?: string;
        afterUrl?: string;
        before_date?: string | null;
        after_date?: string | null;
      } | null;
      if (!response.ok || !body) return;
      if (body.status === "ready" && body.beforeUrl && body.afterUrl) {
        setEvidence({
          beforeUrl: body.beforeUrl,
          afterUrl: body.afterUrl,
          beforeDate: body.before_date ?? null,
          afterDate: body.after_date ?? null,
        });
      } else if (body.status === "failed" && body.reason) {
        setEvidenceError(body.reason);
      }
    } catch {
      // The generate path will surface the real error.
    }
  }, [eventId]);

  const generateEvidence = useCallback(async () => {
    setEvidenceLoading(true);
    setEvidenceError(null);
    setImageFailed(false);
    try {
      const response = await fetch(`/api/monitor/events/${eventId}/evidence`, {
        method: "POST",
        credentials: "same-origin",
      });
      const body = (await response.json().catch(() => null)) as {
        status?: string;
        reason?: string;
        beforeUrl?: string;
        afterUrl?: string;
        before_date?: string | null;
        after_date?: string | null;
        puEstimate?: number;
      } | null;
      if (body?.status === "pending") {
        window.setTimeout(() => void generateEvidence(), 4000);
        return;
      }
      if (!response.ok || body?.status !== "ready" || !body.beforeUrl || !body.afterUrl) {
        throw new Error(body?.reason ?? "Could not generate evidence images.");
      }
      setEvidence({
        beforeUrl: body.beforeUrl,
        afterUrl: body.afterUrl,
        beforeDate: body.before_date ?? null,
        afterDate: body.after_date ?? null,
      });
      setEvidencePu(body.puEstimate ?? null);
      onChanged();
    } catch (err) {
      setEvidenceError(err instanceof Error ? err.message : "Could not generate evidence images.");
    } finally {
      setEvidenceLoading(false);
    }
  }, [eventId, onChanged]);

  useEffect(() => {
    if (!event) return;
    void loadEvidenceState();
    if (!event.before_path && !event.after_path && !autoEvidence.current) {
      autoEvidence.current = true;
      void generateEvidence();
    }
  }, [event, loadEvidenceState, generateEvidence]);

  const area = useMemo(
    () => (event ? areas.find((row) => row.id === event.area_id) ?? null : null),
    [areas, event],
  );

  const patch = useCallback(
    async (body: Record<string, unknown>) => {
      setBusy(true);
      try {
        const response = await fetch(`/api/monitor/events/${eventId}`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          credentials: "same-origin",
          body: JSON.stringify(body),
        });
        const payload = await response.json().catch(() => null);
        if (!response.ok) {
          setError(payload?.message ?? "Couldn't update the event.");
          return;
        }
        await load();
        onChanged();
      } finally {
        setBusy(false);
      }
    },
    [eventId, load, onChanged],
  );

  if (!event) {
    return (
      <>
        <div className="pointer-events-none fixed inset-0 z-[60]" aria-hidden />
        <aside className="fixed right-0 top-0 z-[61] flex h-full w-full max-w-md flex-col border-l border-border bg-surface p-4 shadow-float">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-semibold text-text">Event</h2>
            <Button variant="ghost" size="icon" aria-label="Close" onClick={onClose}>
              <X size={14} />
            </Button>
          </div>
          {error ? <p className="mt-3 text-xs text-danger">{error}</p> : <p className="mt-3 text-xs text-muted">Loading…</p>}
        </aside>
      </>
    );
  }

  const canSendAuthority =
    settings?.authority_alerts_enabled === true && authorityConfigured;
  const linkedId = (() => {
    if (!area) return null;
    if (area.tehsil) {
      const match = tehsilsFc.features.find(
        (feature) => String(feature.properties?.name ?? "").toLowerCase() === area.tehsil!.toLowerCase(),
      );
      if (match) return { id: String(match.properties?.id), level: "tehsil" };
    }
    if (area.district) {
      const match = districtsFc.features.find(
        (feature) => String(feature.properties?.name ?? "").toLowerCase() === area.district!.toLowerCase(),
      );
      if (match) return { id: String(match.properties?.id), level: "district" };
    }
    return null;
  })();
  const dates = eventDateRange(event);
  const evidenceBeforeDate = dates.before;
  const evidenceAfterDate = dates.after;
  const sameDate =
    Boolean(evidenceBeforeDate) &&
    Boolean(evidenceAfterDate) &&
    evidenceBeforeDate === evidenceAfterDate;

  const compareHref =
    linkedId && event.first_date && event.last_date
      ? `/?a=${encodeURIComponent(linkedId.id)}&l=${linkedId.level}&A=${event.first_date}&B=${event.last_date}&tab=change-map`
      : null;

  return (
    <>
      <div className="pointer-events-none fixed inset-0 z-[60]" aria-hidden />
      <aside className="fixed right-0 top-0 z-[61] flex h-full w-full max-w-md flex-col overflow-y-auto border-l border-border bg-surface shadow-float">
        <div className="sticky top-0 z-10 flex items-center justify-between border-b border-border bg-surface px-4 py-3">
          <div>
            <h2 className="text-sm font-semibold text-text">{plainClassKey(event.class)}</h2>
            <p className="text-[11px] text-muted">
              {area?.name ?? "Watch area"} · {STATUS_LABEL[event.status] ?? event.status}
            </p>
            <details className="mt-0.5 text-[10px] text-muted">
              <summary className="cursor-pointer text-accent">
                Compared {dates.beforeLabel} → {dates.afterLabel}
              </summary>
              <p className="mt-0.5">
                Scene A {dates.beforeLabel} · Scene B {dates.afterLabel} ·
                confidence {event.confidence ?? "—"}% ({confidenceTier(event.confidence)}) · times seen{" "}
                {event.observations} · persisted {event.persisted ? "yes" : "no"}
              </p>
              <p>Run {event.last_run_id ?? "—"} · analysed at 10 m per pixel</p>
            </details>
          </div>
          <Button variant="ghost" size="sm" aria-label="Back" onClick={onClose} className="gap-1">
            <ArrowLeft size={14} /> Back
          </Button>
        </div>

        <div className="flex flex-col gap-4 p-4">
          {error && <p className="rounded border border-danger/30 bg-danger/10 px-2 py-1 text-[11px] text-danger">{error}</p>}

          {area && (
            <Button size="sm" className="justify-center" onClick={() => {
              const bbox = bboxFromGeometry(area.geometry);
              if (!bbox) return;
              useAppStore.getState().setUrbanSwipe({ eventId: event.id, areaId: area.id, areaGeometry: area.geometry, areaBbox: bbox, eventGeometry: event.geometry, dateA: dates.before, dateB: dates.after, composite: "true-color" });
            }}>
              Open swipe on map
            </Button>
          )}
          <RoadEvidence event={event} />
          <WhyFlagged event={event} />

          {evidence && !imageFailed && !sameDate ? (
            <div className={`relative h-48 overflow-hidden rounded border border-border ${fullscreen ? "fixed inset-4 z-[90] h-auto bg-surface" : ""}`} onWheel={(e) => { e.preventDefault(); setZoom((z) => Math.max(1, Math.min(6, z + (e.deltaY < 0 ? 0.25 : -0.25)))); }} onPointerDown={(e) => { if (zoom <= 1) return; e.currentTarget.setPointerCapture(e.pointerId); const start = { x: e.clientX, y: e.clientY, px: pan.x, py: pan.y }; const move = (m: PointerEvent) => setPan({ x: start.px + m.clientX - start.x, y: start.py + m.clientY - start.y }); const up = () => { window.removeEventListener("pointermove", move); window.removeEventListener("pointerup", up); }; window.addEventListener("pointermove", move); window.addEventListener("pointerup", up); }}>
              <img
                src={evidence.afterUrl}
                alt={"After " + dates.afterLabel}
                className="h-full w-full object-cover" style={{ transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom})` }}
                onError={() => setImageFailed(true)}
              />
              <img
                src={evidence.beforeUrl}
                alt={"Before " + dates.beforeLabel}
                className="absolute inset-0 h-full w-full object-cover"
                style={{ clipPath: "inset(0 " + (100 - split) + "% 0 0)", transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom})` }}
                onError={() => setImageFailed(true)}
              />
              {outline && event.geometry.type === "Polygon" && (() => {
                const bbox = bboxFromGeometry(event.geometry);
                if (!bbox) return null;
                const ring = ringToPercent(
                  (event.geometry as GeoJSON.Polygon).coordinates[0] ?? [],
                  evidenceWindow(bbox).bbox,
                );
                return (
                  <svg
                    viewBox="0 0 100 100"
                    preserveAspectRatio="none"
                    className="pointer-events-none absolute inset-0 h-full w-full" style={{ transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom})` }}
                    aria-hidden
                  >
                    <polygon points={ring} fill="none" stroke="#facc15" strokeWidth={0.8} />
                  </svg>
                );
              })()}
              <div className="absolute left-1 top-1 rounded bg-black/60 px-1.5 py-0.5 text-[10px] text-white">
                Before · {dates.beforeLabel}
              </div>
              <div className="absolute right-1 top-1 rounded bg-black/60 px-1.5 py-0.5 text-[10px] text-white">
                After · {dates.afterLabel}
              </div>
              <input
                type="range"
                min={0}
                max={100}
                value={split}
                onChange={(e) => setSplit(Number(e.target.value))}
                aria-label="Before/after swipe"
                className="absolute bottom-0 left-0 w-full accent-accent"
                style={{ touchAction: "none" }}
              />
              <label className="absolute bottom-5 left-1 flex items-center gap-1 rounded bg-black/60 px-1.5 py-0.5 text-[10px] text-white">
                <input type="checkbox" checked={outline} onChange={(e) => setOutline(e.target.checked)} />
                Outline
              </label>
              <div className="absolute right-1 top-7 flex gap-1">
                <button type="button" className="rounded bg-black/60 px-1.5 text-white" aria-label="Zoom in" onClick={() => setZoom((z) => Math.min(6, z + 0.5))}>+</button>
                <button type="button" className="rounded bg-black/60 px-1.5 text-white" aria-label="Zoom out" onClick={() => setZoom((z) => Math.max(1, z - 0.5))}>-</button>
                <button type="button" className="rounded bg-black/60 px-1.5 text-[10px] text-white" onClick={() => { setZoom(1); setPan({ x: 0, y: 0 }); }}>Reset</button>
                <button type="button" className="rounded bg-black/60 px-1.5 text-[10px] text-white" onClick={() => setFullscreen((v) => !v)}>{fullscreen ? "Close" : "Fullscreen"}</button>
              </div>
              {evidencePu !== null && (
                <p className="absolute bottom-1 right-1 rounded bg-black/60 px-1.5 py-0.5 text-[10px] text-white">
                  About {evidencePu.toFixed(2)} PU
                </p>
              )}
            </div>
          ) : (
            <div className="rounded border border-border bg-surface-2 px-2 py-2 text-[11px] text-muted">
              {sameDate ? (
                <p>Same date: nothing to compare.</p>
              ) : evidenceLoading ? (
                <div aria-live="polite">
                  <div className="flex items-center gap-2">
                    <span className="h-3 w-3 animate-pulse rounded-full bg-accent" />
                    <span>Preparing before and after images (about 10 to 30 seconds)…</span>
                  </div>
                  <div className="mt-2 h-24 animate-pulse rounded bg-surface" />
                </div>
              ) : (
                <>
                  <p>
                    {imageFailed
                      ? "The images could not be displayed. " + (evidenceError ?? "The file may be missing.")
                      : evidenceError ??
                        "No evidence images yet. Generate them from the run dates."}
                  </p>
                  <div className="mt-1 flex items-center gap-2">
                    <Button
                      size="sm"
                      className="h-6 px-2 text-[10px]"
                      disabled={evidenceLoading}
                      onClick={() => void generateEvidence()}
                    >
                      {imageFailed ? "Retry" : "Generate evidence"}
                    </Button>
                    {imageFailed && (
                      <Button size="sm" className="h-6 px-2 text-[10px]" onClick={() => void generateEvidence()}>
                        Generate again
                      </Button>
                    )}
                    <span className="text-[10px]">About 3 PU · 30/hour</span>
                  </div>
                </>
              )}
            </div>
          )}
          <p className="text-[10px] text-muted">
            Sentinel-2 pixels are 10 m. Small changes look blurry.
          </p>

          <div className="grid grid-cols-2 gap-2 text-[11px]">
            <div className="rounded border border-border px-2 py-1">
              <p className="text-[10px] uppercase tracking-wide text-muted">Area</p>
              <p className="mono-nums text-text">{event.area_ha?.toFixed(2) ?? "—"} ha</p>
            </div>
            <div className="rounded border border-border px-2 py-1">
              <p className="flex items-center text-[10px] uppercase tracking-wide text-muted">
                Confidence <HelpTip term="confidence" />
              </p>
              <p className="text-text">
                {confidenceTier(event.confidence)}
                {event.confidence !== null ? ` (${event.confidence}%)` : ""}
              </p>
            </div>
            <div className="rounded border border-border px-2 py-1">
              <p className="text-[10px] uppercase tracking-wide text-muted">First detected</p>
              <p className="text-text">{formatMonitorDate(event.first_date)}</p>
            </div>
            <div className="rounded border border-border px-2 py-1">
              <p className="text-[10px] uppercase tracking-wide text-muted">Last seen</p>
              <p className="text-text">{formatMonitorDate(event.last_date)}</p>
            </div>
            <div className="rounded border border-border px-2 py-1">
              <p className="flex items-center text-[10px] uppercase tracking-wide text-muted">
                Times seen <HelpTip term="timesSeen" />
              </p>
              <p className="text-text">
                {event.observations}{" "}
                {event.persisted ? "· Seen in 2 or more checks" : "· Seen once"}
              </p>
            </div>
            <div className="rounded border border-border px-2 py-1">
              <p className="text-[10px] uppercase tracking-wide text-muted">Coordinates</p>
              <p className="mono-nums text-text">
                {event.centroid_lat.toFixed(4)}N {event.centroid_lng.toFixed(4)}E
              </p>
            </div>
          </div>

          {event.sub_label && (
            <p className="rounded border border-border bg-surface-2 px-2 py-1 text-[11px] text-text">
              Evidence: {event.sub_label}
              {event.persisted ? " · seen on multiple dates" : ""}
              {event.peak_area_ha ? ` · peak ${event.peak_area_ha.toFixed(2)} ha` : ""}
            </p>
          )}

          <div>
            <p className="section-label mb-1">Area over time</p>
            <ObservationChart observations={observations} />
          </div>

          <div>
            <label className="section-label" htmlFor="monitor-notes">
              Notes
            </label>
            <textarea
              id="monitor-notes"
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              rows={3}
              maxLength={2000}
              className="mt-1 w-full rounded border border-border bg-surface px-2 py-1 text-xs text-text focus-visible:outline focus-visible:outline-1 focus-visible:outline-accent"
            />
            <Button
              size="sm"
              className="mt-1 h-7 px-2 text-[11px]"
              disabled={!canManage || busy || notes === (event.notes ?? "")}
              onClick={() => void patch({ notes })}
            >
              Save notes
            </Button>
          </div>

          {canManage && (
            <div>
              <p className="section-label mb-1">Status</p>
              <div className="flex flex-wrap gap-1.5">
                {(["confirmed", "field_check", "false_positive", "resolved"] as const).map((status) => (
                  <button
                    key={status}
                    type="button"
                    disabled={busy}
                    onClick={() => void patch({ status })}
                    className={cn(
                      "rounded border px-2 py-1 text-[11px] transition-colors duration-150",
                      event.status === status
                        ? "border-accent bg-accent-soft text-accent"
                        : "border-border bg-surface text-muted hover:text-text",
                    )}
                  >
                    {STATUS_LABEL[status]}
                  </button>
                ))}
              </div>
              {event.reviewed_by && (
                <p className="mt-1 text-[10px] text-muted">
                  Reviewed by {event.reviewed_by}
                  {event.reviewed_at ? ` · ${event.reviewed_at.slice(0, 16).replace("T", " ")}` : ""}
                </p>
              )}
            </div>
          )}

          <div className="flex flex-col gap-1.5">
            <p className="section-label">Actions</p>
            {compareHref ? (
              <Link
                href={compareHref}
                className="inline-flex h-7 items-center justify-center rounded border border-border px-2 text-[11px] text-text hover:bg-surface-2"
              >
                Open full comparison
              </Link>
            ) : (
              <p className="text-[10px] text-muted">
                Full comparison is available when the watch area is linked to an official area.
              </p>
            )}
            <button
              type="button"
              disabled={!canManage || !canSendAuthority || busy}
              onClick={() => void patch({ status: "confirmed", authorityRequested: true })}
              className="inline-flex h-7 items-center justify-center rounded border border-border px-2 text-[11px] text-text disabled:cursor-not-allowed disabled:opacity-50"
              title={
                canSendAuthority
                  ? "Include this confirmed event in the next authority digest"
                  : "Authority alerts are off or no active recipient has been added"
              }
            >
              Send to authority
            </button>
            {!canSendAuthority && (
              <p className="text-[10px] text-muted">
                Authority alerts are off or no active recipient exists. Enable them in Settings and
                add a recipient who has agreed to receive them.
              </p>
            )}
            {event.evidence?.authority_requested === true && (
              <p className="text-[10px] text-accent">Approved for the next authority digest.</p>
            )}
          </div>

          <p className="rounded border border-border bg-surface-2 px-2 py-1 text-[10px] text-muted">
            Satellite-derived change candidates. They require field verification and are not a legal
            determination.
          </p>
        </div>
      </aside>
    </>
  );
}
