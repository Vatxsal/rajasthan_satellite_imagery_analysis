"use client";

import { useEffect, useRef, useState } from "react";

const STAGES = ["dates", "fetch-after", "fetch-before", "analyse", "roads", "saving"] as const;
const LABELS: Record<string, string> = {
  dates: "Finding dates",
  "fetch-after": "Fetching after",
  "fetch-before": "Fetching before",
  analyse: "Analysing",
  roads: "Roads",
  saving: "Saving",
  fetch: "Finding dates",
};

/** Dedicated urban analysis progress/error panel (desktop top of results, phone sheet). */
export default function UrbanProgressPanel() {
  const [areaId, setAreaId] = useState<string | null>(null);
  const [status, setStatus] = useState<string | null>(null);
  const [stage, setStage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [elapsed, setElapsed] = useState(0);
  const started = useRef(0);

  useEffect(() => {
    const begin = (event: Event) => {
      const detail = (event as CustomEvent<{ areaId: string }>).detail;
      if (!detail?.areaId) return;
      setAreaId(detail.areaId);
      setStatus("running");
      setStage("dates");
      setError(null);
      started.current = Date.now();
      setElapsed(0);
    };
    const done = () => {
      setStatus("done");
      setStage("saving");
    };
    window.addEventListener("urban-analysis-start", begin);
    window.addEventListener("urban-results-updated", done);
    return () => {
      window.removeEventListener("urban-analysis-start", begin);
      window.removeEventListener("urban-results-updated", done);
    };
  }, []);

  useEffect(() => {
    if (!areaId || status !== "running") return;
    const timer = window.setInterval(async () => {
      setElapsed(Math.round((Date.now() - started.current) / 1000));
      try {
        const response = await fetch(`/api/urban/progress?areaId=${encodeURIComponent(areaId)}`);
        const body = (await response.json().catch(() => null)) as { run?: { status: string; stage: string | null; error: string | null } } | null;
        if (body?.run) {
          setStage(body.run.stage);
          if (body.run.status === "failed") {
            setStatus("failed");
            setError(body.run.error ?? "Urban analysis failed.");
          } else if (body.run.status === "succeeded") {
            setStatus("done");
          }
        }
      } catch {
        // Keep polling; the toast/error path still reports a hard failure.
      }
    }, 2000);
    return () => window.clearInterval(timer);
  }, [areaId, status]);

  if (!areaId || (!status && !error)) return null;
  const activeIndex = Math.max(0, STAGES.indexOf(stage as (typeof STAGES)[number]));
  return (
    <section className="pointer-events-auto fixed left-1/2 top-16 z-[70] w-[min(92vw,26rem)] -translate-x-1/2 rounded border border-border bg-surface p-2 text-[11px] shadow-float lg:left-auto lg:right-[calc(var(--right-panel-w,420px)+1rem)] lg:translate-x-0">
      <div className="flex items-center justify-between">
        <p className="font-semibold text-text">Urban analysis</p>
        <span className="text-muted">{elapsed}s</span>
      </div>
      <ol className="mt-1 grid grid-cols-3 gap-1">
        {STAGES.map((item, index) => (
          <li key={item} className={index <= activeIndex ? "text-accent" : "text-muted"}>
            {index <= activeIndex ? "✓" : "○"} {LABELS[item]}
          </li>
        ))}
      </ol>
      {status === "failed" && (
        <div className="mt-1 rounded border border-danger/40 bg-danger/10 p-1 text-danger">
          <p>{error}</p>
          <button
            type="button"
            className="mt-1 rounded border border-danger/40 px-2 py-1"
            onClick={async () => {
              if (!areaId) return;
              setStatus("running");
              setError(null);
              setStage("dates");
              started.current = Date.now();
              try {
                const response = await fetch("/api/urban/analyze", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ areaId }) });
                if (!response.ok) {
                  const body = (await response.json().catch(() => null)) as { message?: string } | null;
                  setStatus("failed");
                  setError(body?.message ?? "Urban analysis failed.");
                } else setStatus("done");
              } catch (caught) {
                setStatus("failed");
                setError(caught instanceof Error ? caught.message : "Urban analysis failed.");
              }
            }}
          >
            Retry
          </button>
        </div>
      )}
      {status === "done" && <p className="mt-1 text-success">Analysis complete.</p>}
    </section>
  );
}
