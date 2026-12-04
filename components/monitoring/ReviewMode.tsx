"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ArrowLeft, ArrowRight, Check, Flag, HelpCircle, Undo2, X } from "lucide-react";
import Button from "@/components/ui/Button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/Dialog";
import MonitorMap from "@/components/monitoring/MonitorMap";
import HelpTip from "@/components/monitoring/HelpTip";
import { CLASS_LABELS } from "@/lib/monitor/constants";
import { formatDate, statusLabel } from "@/lib/monitor/insights";
import type { ChangeEventRow, MonitorEventStatus, WatchArea } from "@/lib/monitor/types";

export default function ReviewMode({
  events,
  areas,
  open,
  onClose,
  onChanged,
}: {
  events: ChangeEventRow[];
  areas: WatchArea[];
  open: boolean;
  onClose: () => void;
  onChanged: () => void;
}) {
  const [index, setIndex] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [split, setSplit] = useState(50);
  const [evidence, setEvidence] = useState<Record<string, { before: string; after: string }>>({});
  const [loadingEvidence, setLoadingEvidence] = useState(false);
  const [history, setHistory] = useState<Array<{ id: string; previous: MonitorEventStatus; index: number }>>([]);
  const requested = useRef(new Set<string>());

  const current = events[Math.min(index, Math.max(events.length - 1, 0))] ?? null;
  const area = current ? areas.find((row) => row.id === current.area_id) ?? null : null;
  const total = events.length;
  const progress = total === 0 ? 0 : Math.round(((index + 1) / total) * 100);
  const images = current ? evidence[current.id] : undefined;
  const before = images?.before ?? (current?.before_path ? `/api/monitor/evidence/${current.id}/before` : null);
  const after = images?.after ?? (current?.after_path ? `/api/monitor/evidence/${current.id}/after` : null);

  useEffect(() => {
    if (open) setIndex(0);
  }, [open]);

  const generateEvidence = useCallback(async (eventId: string) => {
    setLoadingEvidence(true);
    setError(null);
    try {
      const response = await fetch(`/api/monitor/events/${eventId}/evidence`, {
        method: "POST",
        credentials: "same-origin",
      });
      const body = await response.json().catch(() => null);
      if (!response.ok || !body?.beforeUrl || !body?.afterUrl) {
        throw new Error(body?.message ?? "Could not generate evidence images.");
      }
      setEvidence((current) => ({
        ...current,
        [eventId]: { before: body.beforeUrl, after: body.afterUrl },
      }));
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not generate evidence images.");
    } finally {
      setLoadingEvidence(false);
    }
  }, []);

  useEffect(() => {
    if (!open || !current) return;
    if ((current.before_path && current.after_path) || evidence[current.id]) return;
    if (requested.current.has(current.id)) return;
    requested.current.add(current.id);
    void generateEvidence(current.id);
  }, [open, current, evidence, generateEvidence]);

  const setStatus = useCallback(
    async (status: MonitorEventStatus, advance = true) => {
      if (!current || busy) return;
      setBusy(true);
      setError(null);
      try {
        const response = await fetch(`/api/monitor/events/${current.id}`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          credentials: "same-origin",
          body: JSON.stringify({ status }),
        });
        const body = await response.json().catch(() => null);
        if (!response.ok) throw new Error(body?.message ?? "Could not update the change.");
        setHistory((stack) => [
          ...stack,
          { id: current.id, previous: current.status, index },
        ]);
        onChanged();
        if (advance && index < total - 1) setIndex(index + 1);
      } catch (err) {
        setError(err instanceof Error ? err.message : "Could not update the change.");
      } finally {
        setBusy(false);
      }
    },
    [current, busy, index, total, onChanged],
  );

  const undo = useCallback(async () => {
    const last = history[history.length - 1];
    if (!last || busy) return;
    setBusy(true);
    try {
      await fetch(`/api/monitor/events/${last.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        credentials: "same-origin",
        body: JSON.stringify({ status: last.previous }),
      });
      setHistory((stack) => stack.slice(0, -1));
      setIndex(last.index);
      onChanged();
    } finally {
      setBusy(false);
    }
  }, [history, busy, onChanged]);

  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        onClose();
        return;
      }
      if (event.target instanceof HTMLElement && ["INPUT", "TEXTAREA", "SELECT"].includes(event.target.tagName)) {
        return;
      }
      const key = event.key.toLowerCase();
      if (key === "c") void setStatus("confirmed");
      else if (key === "f") void setStatus("false_positive");
      else if (key === "n") void setStatus("field_check");
      else if (event.key === "ArrowRight") setIndex((value) => Math.min(total - 1, value + 1));
      else if (event.key === "ArrowLeft") setIndex((value) => Math.max(0, value - 1));
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose, setStatus, total]);

  const miniEvents = useMemo(() => (current ? [current] : []), [current]);

  return (
    <Dialog open={open} onOpenChange={(next) => !next && onClose()}>
      <DialogContent className="h-[min(48rem,95vh)] w-[min(64rem,calc(100vw-1rem))] overflow-y-auto">
        <DialogTitle className="flex items-center gap-2">
          <Check size={16} className="text-accent" /> Review changes
        </DialogTitle>
        <DialogDescription>
          Keyboard: C confirm · F false positive · N needs field check · ←/→ move · Esc exit.
          Every result still needs field verification.
        </DialogDescription>
        <div className="mt-2 h-1.5 w-full overflow-hidden rounded bg-surface-2">
          <div className="h-full bg-accent transition-all" style={{ width: `${progress}%` }} />
        </div>
        <p className="mt-1 text-[10px] text-muted">
          {total === 0 ? "Nothing to review" : `${index + 1} of ${total} · ${progress}%`}
        </p>

        {!current ? (
          <div className="mt-4 rounded border border-border bg-surface-2 p-4 text-sm text-muted">
            <p className="font-medium text-text">Nothing needs review right now.</p>
            <p className="mt-1">
              Confirmed and false-positive changes are hidden from review. New changes appear after
              the next successful check.
            </p>
            <Button className="mt-2 h-7 px-2 text-[11px]" onClick={onClose}>
              Back to dashboard
            </Button>
          </div>
        ) : (
          <div className="mt-3 grid gap-3 lg:grid-cols-2">
            <div>
              {before && after ? (
                <div className="relative overflow-hidden rounded border border-border">
                  <img src={after} alt={`After ${current.last_date ?? ""}`} className="h-56 w-full object-cover" />
                  <img
                    src={before}
                    alt={`Before ${current.first_date ?? ""}`}
                    className="absolute inset-0 h-56 w-full object-cover"
                    style={{ clipPath: `inset(0 ${100 - split}% 0 0)` }}
                  />
                  <span className="absolute left-1 top-1 rounded bg-black/60 px-1.5 py-0.5 text-[10px] text-white">
                    Before · {current.first_date ?? "—"}
                  </span>
                  <span className="absolute right-1 top-1 rounded bg-black/60 px-1.5 py-0.5 text-[10px] text-white">
                    After · {current.last_date ?? "—"}
                  </span>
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
                <div className="rounded border border-border bg-surface-2 p-3 text-[11px] text-muted">
                  {loadingEvidence ? "Generating evidence images…" : error ?? "No evidence images yet."}
                  {!loadingEvidence && (
                    <Button className="ml-2 h-6 px-2 text-[10px]" onClick={() => void generateEvidence(current.id)}>
                      Generate evidence
                    </Button>
                  )}
                </div>
              )}
              <div className="mt-2 h-[170px]">
                <MonitorMap
                  areas={areas}
                  events={miniEvents}
                  clusters={[]}
                  grouping={false}
                  colorMode="class"
                  areaFilter={current.area_id}
                  selectedEventId={current.id}
                  selectedArea={area}
                  onSelectEvent={() => undefined}
                  onSelectArea={() => undefined}
                />
              </div>
            </div>
            <div className="flex flex-col gap-2 text-[11px]">
              <div>
                <p className="text-base font-semibold text-text">
                  {CLASS_LABELS[current.class as keyof typeof CLASS_LABELS] ?? current.class}
                  <HelpTip term="classes" />
                </p>
                <p className="text-muted">
                  {area?.name ?? "Area"} · {current.area_ha?.toFixed(2) ?? "—"} ha ·{" "}
                  {formatDate(current.last_date ?? current.first_date ?? "")}
                </p>
              </div>
              <div className="grid grid-cols-2 gap-1.5">
                <div className="rounded border border-border px-2 py-1">
                  <p className="text-[10px] text-muted">Confidence<HelpTip term="confidence" /></p>
                  <p className="capitalize text-text">
                    {current.tier ?? "—"}
                    {current.confidence !== null ? ` (${current.confidence}%)` : ""}
                  </p>
                </div>
                <div className="rounded border border-border px-2 py-1">
                  <p className="text-[10px] text-muted">Times seen<HelpTip term="timesSeen" /></p>
                  <p className="text-text">
                    {current.observations}
                    {current.persisted ? " · Seen in 2 or more checks" : ""}
                  </p>
                </div>
                <div className="rounded border border-border px-2 py-1">
                  <p className="text-[10px] text-muted">Status</p>
                  <p className="text-text">{statusLabel(current.status)}</p>
                </div>
                <div className="rounded border border-border px-2 py-1">
                  <p className="text-[10px] text-muted">Coordinates</p>
                  <p className="mono-nums text-text">
                    {current.centroid_lat.toFixed(4)}N {current.centroid_lng.toFixed(4)}E
                  </p>
                </div>
              </div>
              {current.sub_label && <p className="text-muted">Evidence: {current.sub_label}</p>}
              {error && <p className="text-danger">{error}</p>}
              <div className="mt-auto grid grid-cols-1 gap-1.5 sm:grid-cols-2">
                <Button
                  variant="primary"
                  className="h-9 justify-center text-xs"
                  disabled={busy}
                  onClick={() => void setStatus("confirmed")}
                >
                  <Check size={14} /> Confirm (C)
                </Button>
                <Button className="h-9 justify-center text-xs" disabled={busy} onClick={() => void setStatus("false_positive")}>
                  <X size={14} /> False positive (F)
                </Button>
                <Button className="h-9 justify-center text-xs" disabled={busy} onClick={() => void setStatus("field_check")}>
                  <Flag size={14} /> Needs field check (N)
                </Button>
                <Button className="h-9 justify-center text-xs" disabled={history.length === 0 || busy} onClick={() => void undo()}>
                  <Undo2 size={14} /> Undo
                </Button>
              </div>
              <div className="flex items-center justify-between gap-2">
                <Button className="h-7 px-2 text-[11px]" disabled={index === 0} onClick={() => setIndex(Math.max(0, index - 1))}>
                  <ArrowLeft size={13} /> Back
                </Button>
                <span className="inline-flex items-center gap-1 text-[10px] text-muted">
                  <HelpCircle size={11} /> Not sure? Choose Needs field check.
                </span>
                <Button
                  className="h-7 px-2 text-[11px]"
                  disabled={index >= total - 1}
                  onClick={() => setIndex(Math.min(total - 1, index + 1))}
                >
                  Next <ArrowRight size={13} />
                </Button>
              </div>
            </div>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
