"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import { Maximize2, Minimize2 } from "lucide-react";
import { cn } from "@/components/ui/cn";

/** Map-first frame: 62vh desktop / 50vh narrow, drag handle + fullscreen. */
export default function MapFrame({ children }: { children: ReactNode }) {
  const frameRef = useRef<HTMLDivElement | null>(null);
  const [height, setHeight] = useState<number | null>(null);
  const [narrow, setNarrow] = useState(false);
  const [full, setFull] = useState(false);

  useEffect(() => {
    const media = window.matchMedia("(max-width: 1023px)");
    const apply = () => setNarrow(media.matches);
    apply();
    media.addEventListener("change", apply);
    return () => media.removeEventListener("change", apply);
  }, []);

  const defaultHeight = () => {
    if (typeof window === "undefined") return 480;
    return narrow ? Math.max(280, window.innerHeight * 0.5) : Math.max(480, window.innerHeight * 0.62);
  };

  const startDrag = (event: React.PointerEvent) => {
    event.preventDefault();
    const startY = event.clientY;
    const startHeight = height ?? defaultHeight();
    const onMove = (move: PointerEvent) => {
      const next = Math.max(280, Math.min(window.innerHeight - 80, startHeight + move.clientY - startY));
      setHeight(next);
    };
    const onUp = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  };

  const toggleFullscreen = async () => {
    if (!frameRef.current) return;
    try {
      if (document.fullscreenElement) {
        await document.exitFullscreen();
        setFull(false);
      } else {
        await frameRef.current.requestFullscreen();
        setFull(true);
      }
    } catch {
      // Fullscreen may be blocked; keep the normal frame.
    }
  };

  return (
    <div
      ref={frameRef}
      className={cn(
        "relative overflow-hidden rounded border border-border bg-surface",
        full && "fixed inset-0 z-[70] rounded-none",
      )}
      style={{ height: full ? "100vh" : height ?? defaultHeight() }}
    >
      <div className="absolute inset-x-0 top-0 z-20 flex justify-end p-1">
        <button
          type="button"
          onClick={() => void toggleFullscreen()}
          aria-label={full ? "Exit fullscreen map" : "Fullscreen map"}
          className="grid h-8 w-8 place-items-center rounded border border-border bg-surface/95 text-muted hover:text-text"
        >
          {full ? <Minimize2 size={14} /> : <Maximize2 size={14} />}
        </button>
      </div>
      <div className="absolute inset-0">{children}</div>
      {!full && (
        <div
          role="separator"
          aria-orientation="horizontal"
          aria-label="Resize map height"
          onPointerDown={startDrag}
          className="absolute inset-x-0 bottom-0 z-20 flex h-4 cursor-ns-resize items-center justify-center bg-gradient-to-t from-black/10 to-transparent"
        >
          <span className="h-1 w-12 rounded-full bg-muted/60" />
        </div>
      )}
    </div>
  );
}
