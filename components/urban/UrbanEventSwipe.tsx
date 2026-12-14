"use client";

import { useEffect, useRef, useState } from "react";
import maplibregl, { type Map as MapLibreMap } from "maplibre-gl";
import { useAppStore } from "@/store/useAppStore";
import { getMainMap } from "@/lib/compare/bridge";
import { POSITRON_STYLE_URL } from "@/lib/map/constants";

const CONTAINER = "urban-swipe-map";

export default function UrbanEventSwipe() {
  const swipe = useAppStore((s) => s.urbanSwipe);
  const setSwipe = useAppStore((s) => s.setUrbanSwipe);
  const [divider, setDivider] = useState(50);
  const [composite, setComposite] = useState("true-color");
  const leftRef = useRef<HTMLDivElement>(null);
  const rightRef = useRef<HTMLDivElement>(null);
  const mapsRef = useRef<MapLibreMap[]>([]);

  useEffect(() => () => {
    for (const map of mapsRef.current) map.remove();
    mapsRef.current = [];
  }, []);

  useEffect(() => {
    if (!swipe) return;
    const main = getMainMap();
    const center = main?.getCenter() ?? { lng: 74.2, lat: 26.5 };
    const zoom = main?.getZoom() ?? 7;
    const maps: MapLibreMap[] = [];
    for (const [ref, slot] of [[leftRef, "left"], [rightRef, "right"]] as const) {
      if (!ref.current) continue;
      const map = new maplibregl.Map({
        container: ref.current,
        style: POSITRON_STYLE_URL,
        center: [center.lng, center.lat],
        zoom,
        attributionControl: false,
        interactive: false,
      });
      map.on("load", () => {
        const url = `/api/monitor/areas/${swipe.areaId}/imagery?date=${slot === "left" ? swipe.dateA : swipe.dateB}&composite=${composite}`;
        map.addSource("urban-imagery", { type: "image", url, coordinates: [ [swipe.areaBbox[0], swipe.areaBbox[3]], [swipe.areaBbox[2], swipe.areaBbox[3]], [swipe.areaBbox[2], swipe.areaBbox[1]], [swipe.areaBbox[0], swipe.areaBbox[1]] ] });
        map.addLayer({ id: "urban-imagery-layer", type: "raster", source: "urban-imagery", paint: { "raster-opacity": 1 } });
        map.addSource("urban-outline", { type: "geojson", data: { type: "Feature", geometry: swipe.eventGeometry, properties: {} } });
        map.addLayer({ id: "urban-outline-line", type: "line", source: "urban-outline", paint: { "line-color": "#c026d3", "line-width": 3 } });
      });
      maps.push(map);
    }
    mapsRef.current = maps;
    const sync = (): void => {
      if (!main) return;
      for (const map of maps) map.jumpTo({ center: main.getCenter(), zoom: main.getZoom() });
    };
    main?.on("move", sync);
    return () => {
      main?.off("move", sync);
      for (const map of maps) map.remove();
      mapsRef.current = [];
    };
  }, [swipe, swipe?.eventId, swipe?.dateA, swipe?.dateB, composite]);

  const startDrag = (event: React.PointerEvent<HTMLDivElement>): void => {
    const root = document.getElementById(CONTAINER);
    if (!root) return;
    const rect = root.getBoundingClientRect();
    const moveTo = (x: number): void => setDivider(Math.max(0, Math.min(100, ((x - rect.left) / rect.width) * 100)));
    moveTo(event.clientX);
    const move = (e: PointerEvent): void => moveTo(e.clientX);
    const up = (): void => { window.removeEventListener("pointermove", move); window.removeEventListener("pointerup", up); };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  };

  if (!swipe) return null;
  return (
    <div id={CONTAINER} className="absolute inset-0 z-[16] bg-surface">
      <div ref={leftRef} className="absolute inset-0" style={{ clipPath: `inset(0 ${100 - divider}% 0 0)` }} />
      <div ref={rightRef} className="absolute inset-0" style={{ clipPath: `inset(0 0 0 ${divider}%)` }} />
      <span className="absolute left-2 top-2 rounded bg-black/70 px-1.5 py-0.5 text-[11px] text-white">Before · {swipe.dateA}</span>
      <span className="absolute right-2 top-2 rounded bg-black/70 px-1.5 py-0.5 text-[11px] text-white">After · {swipe.dateB}</span>
      <div className="absolute right-2 top-10 flex gap-1">
        {[["true-color", "True colour"], ["false-color", "False colour"], ["ndvi", "NDVI"]].map(([id, label]) => (
          <button key={id} type="button" onClick={() => setComposite(id)} className={`rounded px-1.5 py-1 text-[10px] ${composite === id ? "bg-accent text-white" : "bg-surface text-text"}`}>{label}</button>
        ))}
      </div>
      <div
        role="slider"
        tabIndex={0}
        aria-label="Before after divider"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.round(divider)}
        onPointerDown={startDrag}
        onKeyDown={(e) => {
          if (e.key === "ArrowLeft") setDivider((v) => Math.max(0, v - 2));
          if (e.key === "ArrowRight") setDivider((v) => Math.min(100, v + 2));
          if (e.key === "Escape") setSwipe(null);
        }}
        className="absolute bottom-0 top-0 -ml-4 w-8 cursor-ew-resize"
        style={{ left: `${divider}%` }}
      >
        <span className="absolute inset-y-0 left-1/2 w-0.5 -translate-x-1/2 bg-accent" />
        <span className="absolute left-1/2 top-1/2 grid h-11 w-11 -translate-x-1/2 -translate-y-1/2 place-items-center rounded-full border border-border bg-surface shadow-float">
          ↔
        </span>
      </div>
      <button type="button" onClick={() => setSwipe(null)} className="absolute bottom-3 left-1/2 -translate-x-1/2 rounded border border-border bg-surface px-3 py-2 text-xs text-text shadow-float">
        Exit swipe
      </button>
    </div>
  );
}
