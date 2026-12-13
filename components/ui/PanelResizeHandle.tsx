"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { cn } from "@/components/ui/cn";
import { getMainMap } from "@/lib/compare/bridge";

interface Props {
  value: number;
  min: number;
  max: number;
  defaultValue: number;
  onCommit: (width: number) => void;
  edge?: "left" | "right";
  cssVar?: string;
  label?: string;
  className?: string;
}

/**
 * Shared vertical resize handle. During a drag the width is written straight to
 * a CSS variable in requestAnimationFrame; React only sees the committed width.
 * A full-screen transparent overlay keeps the map/canvas from stealing events.
 */
export default function PanelResizeHandle({
  value,
  min,
  max,
  defaultValue,
  onCommit,
  edge = "left",
  cssVar = "--left-panel-w",
  label = "Resize panel",
  className,
}: Props) {
  const dragging = useRef(false);
  const start = useRef({ x: 0, width: 0 });
  const latest = useRef(value);
  const frame = useRef<number | null>(null);
  const lastMapResize = useRef(0);
  const overlay = useRef<HTMLDivElement | null>(null);
  const [active, setActive] = useState(false);

  const preview = useCallback(
    (width: number) => {
      latest.current = Math.max(min, Math.min(max, Math.round(width)));
      if (frame.current !== null) return;
      frame.current = window.requestAnimationFrame(() => {
        frame.current = null;
        document.documentElement.style.setProperty(cssVar, `${latest.current}px`);
        const now = performance.now();
        if (now - lastMapResize.current > 100) {
          lastMapResize.current = now;
          getMainMap()?.resize();
        }
      });
    },
    [cssVar, max, min],
  );

  useEffect(() => {
    document.documentElement.style.setProperty(cssVar, `${value}px`);
  }, [cssVar, value]);

  useEffect(
    () => () => {
      if (frame.current !== null) window.cancelAnimationFrame(frame.current);
      overlay.current?.remove();
      document.body.style.cursor = "";
      document.body.style.userSelect = "";
    },
    [],
  );

  function endDrag(): void {
    if (!dragging.current) return;
    dragging.current = false;
    setActive(false);
    overlay.current?.remove();
    overlay.current = null;
    document.body.style.cursor = "";
    document.body.style.userSelect = "";
    if (frame.current !== null) {
      window.cancelAnimationFrame(frame.current);
      frame.current = null;
    }
    document.documentElement.style.setProperty(cssVar, `${latest.current}px`);
    onCommit(latest.current);
  }

  function startDrag(event: React.PointerEvent<HTMLDivElement>): void {
    if (event.button !== 0 && event.pointerType === "mouse") return;
    event.preventDefault();
    event.stopPropagation();
    (event.currentTarget as HTMLElement).setPointerCapture?.(event.pointerId);
    dragging.current = true;
    setActive(true);
    start.current = { x: event.clientX, width: value };
    latest.current = value;
    document.body.style.cursor = "col-resize";
    document.body.style.userSelect = "none";
    const shield = document.createElement("div");
    shield.setAttribute("aria-hidden", "true");
    Object.assign(shield.style, {
      position: "fixed",
      inset: "0",
      zIndex: "9999",
      cursor: "col-resize",
      background: "transparent",
      touchAction: "none",
    });
    const onMove = (move: PointerEvent): void => {
      if (!dragging.current) return;
      const delta = move.clientX - start.current.x;
      preview(edge === "right" ? start.current.width + delta : start.current.width - delta);
    };
    const onUp = (): void => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onUp);
      endDrag();
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onUp);
    document.body.appendChild(shield);
    overlay.current = shield;
  }

  function stepWidth(delta: number): void {
    const next = Math.max(min, Math.min(max, value + delta));
    preview(next);
    onCommit(next);
  }

  function onKeyDown(event: React.KeyboardEvent<HTMLDivElement>): void {
    const step = event.shiftKey ? 64 : 16;
    const forward = edge === "right" ? step : -step;
    if (event.key === "ArrowRight") {
      event.preventDefault();
      stepWidth(forward);
    } else if (event.key === "ArrowLeft") {
      event.preventDefault();
      stepWidth(-forward);
    } else if (event.key === "Home") {
      event.preventDefault();
      preview(min);
      onCommit(min);
    } else if (event.key === "End") {
      event.preventDefault();
      preview(max);
      onCommit(max);
    } else if (event.key === "Enter") {
      event.preventDefault();
      preview(defaultValue);
      onCommit(defaultValue);
    }
  }

  return (
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label={label}
      aria-valuemin={min}
      aria-valuemax={max}
      aria-valuenow={value}
      aria-keyshortcuts="ArrowLeft ArrowRight Home End Enter"
      tabIndex={0}
      onPointerDown={startDrag}
      onDoubleClick={() => {
        preview(defaultValue);
        onCommit(defaultValue);
      }}
      onKeyDown={onKeyDown}
      title="Drag to resize. Double-click to reset."
      className={cn(
        "group absolute inset-y-0 z-20 w-2 cursor-col-resize touch-none focus:outline-none",
        edge === "right" ? "-right-1" : "-left-1",
        className,
      )}
    >
      <span
        aria-hidden
        className={cn(
          "absolute inset-y-0 left-1/2 w-0.5 -translate-x-1/2 bg-transparent transition-colors duration-100",
          active ? "bg-accent" : "group-hover:bg-accent group-focus-visible:bg-accent",
        )}
      />
      <span
        aria-hidden
        className="absolute left-1/2 top-1/2 flex -translate-x-1/2 -translate-y-1/2 flex-col gap-0.5 rounded border border-border bg-surface px-0.5 py-1 opacity-0 shadow-sm transition-opacity group-hover:opacity-100 group-focus-visible:opacity-100"
      >
        <span className="h-0.5 w-0.5 rounded-full bg-muted" />
        <span className="h-0.5 w-0.5 rounded-full bg-muted" />
        <span className="h-0.5 w-0.5 rounded-full bg-muted" />
      </span>
    </div>
  );
}
