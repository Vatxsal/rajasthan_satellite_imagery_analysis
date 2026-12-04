"use client";

import { useEffect, useId, useRef, useState } from "react";
import { GLOSSARY } from "@/lib/monitor/glossary";

/** Small keyboard-accessible "?" popover backed by the shared glossary. */
export default function HelpTip({
  term,
  label,
  className,
}: {
  term: keyof typeof GLOSSARY;
  label?: string;
  className?: string;
}) {
  const entry = GLOSSARY[term];
  const [open, setOpen] = useState(false);
  const id = useId();
  const ref = useRef<HTMLSpanElement | null>(null);

  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    const onClick = (event: MouseEvent) => {
      if (ref.current && !ref.current.contains(event.target as Node)) setOpen(false);
    };
    window.addEventListener("keydown", onKey);
    window.addEventListener("mousedown", onClick);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("mousedown", onClick);
    };
  }, [open]);

  return (
    <span ref={ref} className={`relative inline-flex align-middle ${className ?? ""}`}>
      <button
        type="button"
        aria-label={`Help: ${entry.term}`}
        aria-expanded={open}
        aria-controls={id}
        onClick={() => setOpen((value) => !value)}
        className="ml-1 grid h-4 w-4 shrink-0 place-items-center rounded-full border border-border bg-surface text-[9px] font-semibold text-muted hover:text-text focus-visible:outline focus-visible:outline-1 focus-visible:outline-accent"
      >
        ?
      </button>
      {open && (
        <span
          id={id}
          role="note"
          className="absolute left-0 top-5 z-[80] w-64 rounded border border-border bg-surface p-2 text-left text-[11px] font-normal leading-snug text-text shadow-float"
        >
          <strong className="block text-[11px]">{entry.term}</strong>
          <span className="mt-0.5 block text-muted">{entry.short}</span>
          {entry.detail && <span className="mt-1 block">{entry.detail}</span>}
          {label && <span className="mt-1 block text-[10px] text-muted">{label}</span>}
        </span>
      )}
    </span>
  );
}
