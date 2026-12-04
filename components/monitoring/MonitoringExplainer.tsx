"use client";

import { useEffect, useState } from "react";
import { Radar } from "lucide-react";
import Button from "@/components/ui/Button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "@/components/ui/Dialog";

const STORAGE_KEY = "rie-monitor-explainer-v1";

const STEPS = [
  {
    title: "Choose areas to watch",
    body: "Pick a city, tehsil or shape you care about. The system remembers it.",
  },
  {
    title: "We compare the latest clear image with an earlier one",
    body: "Every few days, clouds permitting, the newest Sentinel-2 image is compared with an earlier baseline.",
  },
  {
    title: "Changes are listed for you",
    body: "Possible new construction, vegetation loss and other classes appear as candidates with evidence.",
  },
  {
    title: "You review and alert the right authority",
    body: "Confirm, flag or resolve each candidate. Approved items can go to an authority digest.",
  },
];

function Diagram() {
  return (
    <svg viewBox="0 0 320 92" className="h-24 w-full" role="img" aria-label="Monitoring flow: watch, compare, list, review">
      {STEPS.map((_, index) => {
        const x = 8 + index * 78;
        return (
          <g key={index}>
            <rect x={x} y={20} width={58} height={44} rx={8} fill="var(--accent-soft,#dbeafe)" stroke="var(--accent,#1d4ed8)" strokeWidth={1.2} />
            <text x={x + 29} y={46} textAnchor="middle" fontSize={16} fill="#1d4ed8" fontWeight="bold">
              {index + 1}
            </text>
            {index < STEPS.length - 1 && (
              <path d={`M${x + 60} 42 L${x + 74} 42`} stroke="#64748b" strokeWidth={1.5} markerEnd="url(#arrow)" />
            )}
          </g>
        );
      })}
      <defs>
        <marker id="arrow" markerWidth="6" markerHeight="6" refX="5" refY="3" orient="auto">
          <path d="M0,0 L6,3 L0,6 Z" fill="#64748b" />
        </marker>
      </defs>
    </svg>
  );
}

/** First-visit explainer, reopenable from the Dashboard header. */
export default function MonitoringExplainer({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const [seen, setSeen] = useState(true);

  useEffect(() => {
    try {
      const dismissed = window.localStorage.getItem(STORAGE_KEY) === "1";
      setSeen(dismissed);
      if (!dismissed) onOpenChange(true);
    } catch {
      setSeen(false);
      onOpenChange(true);
    }
  }, [onOpenChange]);

  const dismiss = () => {
    try {
      window.localStorage.setItem(STORAGE_KEY, "1");
    } catch {
      // ignore
    }
    setSeen(true);
    onOpenChange(false);
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (next) onOpenChange(true);
        else dismiss();
      }}
    >
      <DialogContent className="w-[min(38rem,calc(100vw-2rem))]">
        <DialogTitle className="flex items-center gap-2">
          <Radar size={16} className="text-accent" /> What is this?
        </DialogTitle>
        <DialogDescription>
          Urban change monitoring watches a few places for you using free satellite imagery.
        </DialogDescription>
        <Diagram />
        <ol className="mt-2 grid gap-2 sm:grid-cols-2">
          {STEPS.map((step, index) => (
            <li key={step.title} className="rounded border border-border bg-surface-2 p-2">
              <p className="text-[11px] font-semibold text-text">
                {index + 1}. {step.title}
              </p>
              <p className="mt-0.5 text-[11px] leading-snug text-muted">{step.body}</p>
            </li>
          ))}
        </ol>
        <p className="mt-3 rounded border border-warning/40 bg-warning/10 px-2 py-1.5 text-[11px] text-text">
          These are candidates for field verification, not legal findings.
        </p>
        <div className="mt-3 flex items-center justify-between gap-2">
          <Button size="sm" variant="ghost" className="h-7 px-2 text-[11px]" onClick={() => onOpenChange(true)}>
            {seen ? "Read again" : "Keep open"}
          </Button>
          <Button size="sm" variant="primary" className="h-7 px-3 text-[11px]" onClick={dismiss}>
            Got it
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

export { STORAGE_KEY as EXPLAINER_STORAGE_KEY };
