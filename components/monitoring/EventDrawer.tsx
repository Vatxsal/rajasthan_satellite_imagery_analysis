"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { X } from "lucide-react";
import Button from "@/components/ui/Button";
import { cn } from "@/components/ui/cn";
import { plainClassKey } from "@/lib/monitor/plan";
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
    .map((row) => ({ date: row.scene_date ?? row.created_at.slice(0, 10), value: row.area_ha ?? 0 }));
  if (points.length < 2) {
    return <p className="text-[11px] text-muted">Not enough observations for a trend yet.</p>;
  }
  const width = 300;
  const height = 70;
  const max = Math.max(...points.map((p) => p.value), 0.01);
  const step = width / Math.max(points.length - 1, 1);
  const path = points
    .map((point, index) => `${index === 0 ? "M" : "L"}${(index * step).toFixed(1)},${(height - (point.value / max) * (height - 8) - 4).toFixed(1)}`)
    .join(" ");
  return (
    <svg viewBox={`0 0 ${width} ${height}`} className="h-[70px] w-full" role="img" aria-label="Area over time">
      <path d={`${path} L${width},${height} L0,${height} Z`} fill="var(--accent-soft, #dbeafe)" opacity="0.6" />
      <path d={path} fill="none" stroke="var(--accent, #1d4ed8)" strokeWidth="2" />
    </svg>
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
        <div className="fixed inset-0 z-[60] bg-black/30" onClick={onClose} />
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

  const hasEvidence = Boolean(event.before_path || event.after_path);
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
  const compareHref =
    linkedId && event.first_date && event.last_date
      ? `/?a=${encodeURIComponent(linkedId.id)}&l=${linkedId.level}&A=${event.first_date}&B=${event.last_date}&tab=change-map`
      : null;

  return (
    <>
      <div className="fixed inset-0 z-[60] bg-black/30" onClick={onClose} />
      <aside className="fixed right-0 top-0 z-[61] flex h-full w-full max-w-md flex-col overflow-y-auto border-l border-border bg-surface shadow-float">
        <div className="sticky top-0 z-10 flex items-center justify-between border-b border-border bg-surface px-4 py-3">
          <div>
            <h2 className="text-sm font-semibold text-text">{plainClassKey(event.class)}</h2>
            <p className="text-[11px] text-muted">
              {area?.name ?? "Watch area"} · {STATUS_LABEL[event.status] ?? event.status}
            </p>
          </div>
          <Button variant="ghost" size="icon" aria-label="Close event" onClick={onClose}>
            <X size={14} />
          </Button>
        </div>

        <div className="flex flex-col gap-4 p-4">
          {error && <p className="rounded border border-danger/30 bg-danger/10 px-2 py-1 text-[11px] text-danger">{error}</p>}

          {hasEvidence ? (
            <div className="relative overflow-hidden rounded border border-border">
              {event.after_path && (
                <img
                  src={`/api/monitor/evidence/${event.id}/after`}
                  alt={`After ${event.last_date ?? ""}`}
                  className="h-44 w-full object-cover"
                />
              )}
              {event.before_path && (
                <img
                  src={`/api/monitor/evidence/${event.id}/before`}
                  alt={`Before ${event.first_date ?? ""}`}
                  className="absolute inset-0 h-44 w-full object-cover"
                  style={{ clipPath: `inset(0 ${100 - split}% 0 0)` }}
                />
              )}
              <div className="absolute bottom-1 left-1 rounded bg-black/60 px-1.5 py-0.5 text-[10px] text-white">
                {event.before_path ? `before · ${event.first_date ?? ""}` : "after only"}
              </div>
              <div className="absolute bottom-1 right-1 rounded bg-black/60 px-1.5 py-0.5 text-[10px] text-white">
                after · {event.last_date ?? ""}
              </div>
              <input
                type="range"
                min={0}
                max={100}
                value={split}
                onChange={(e) => setSplit(Number(e.target.value))}
                aria-label="Before/after swipe"
                className="absolute bottom-0 left-0 w-full accent-accent"
              />
            </div>
          ) : (
            <p className="rounded border border-border bg-surface-2 px-2 py-1 text-[11px] text-muted">
              No evidence images for this event yet (new detections get them on the next run).
            </p>
          )}

          <div className="grid grid-cols-2 gap-2 text-[11px]">
            <div className="rounded border border-border px-2 py-1">
              <p className="text-[10px] uppercase tracking-wide text-muted">Area</p>
              <p className="mono-nums text-text">{event.area_ha?.toFixed(2) ?? "—"} ha</p>
            </div>
            <div className="rounded border border-border px-2 py-1">
              <p className="text-[10px] uppercase tracking-wide text-muted">Confidence</p>
              <p className="text-text">
                {event.tier ?? "—"}
                {event.confidence !== null ? ` (${event.confidence}%)` : ""}
              </p>
            </div>
            <div className="rounded border border-border px-2 py-1">
              <p className="text-[10px] uppercase tracking-wide text-muted">First detected</p>
              <p className="text-text">{event.first_date ?? event.first_detected_at.slice(0, 10)}</p>
            </div>
            <div className="rounded border border-border px-2 py-1">
              <p className="text-[10px] uppercase tracking-wide text-muted">Last seen</p>
              <p className="text-text">{event.last_date ?? "—"}</p>
            </div>
            <div className="rounded border border-border px-2 py-1">
              <p className="text-[10px] uppercase tracking-wide text-muted">Observations</p>
              <p className="text-text">
                {event.observations} {event.persisted ? "· persisted" : "· not yet repeated"}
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
