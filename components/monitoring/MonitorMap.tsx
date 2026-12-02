"use client";

import { useEffect, useRef } from "react";
import maplibregl, { type Map as MapLibreMap } from "maplibre-gl";
import { POSITRON_STYLE_URL } from "@/lib/map/constants";
import type { ChangeEventRow, WatchArea } from "@/lib/monitor/types";

const STATUS_COLORS: Record<string, string> = {
  new: "#f59e0b",
  confirmed: "#16a34a",
  field_check: "#3b82f6",
  false_positive: "#94a3b8",
  resolved: "#64748b",
};

const SRC = { areas: "mon-areas", events: "mon-events" };
const LAYER = { areasFill: "mon-areas-fill", areasLine: "mon-areas-line", eventsFill: "mon-events-fill", eventsLine: "mon-events-line" };

function bboxOfGeometry(geometry: GeoJSON.Geometry): [number, number, number, number] | null {
  let west = Infinity;
  let south = Infinity;
  let east = -Infinity;
  let north = -Infinity;
  const visit = (coords: unknown): void => {
    if (!Array.isArray(coords)) return;
    if (typeof coords[0] === "number" && typeof coords[1] === "number") {
      west = Math.min(west, coords[0]);
      south = Math.min(south, coords[1]);
      east = Math.max(east, coords[0]);
      north = Math.max(north, coords[1]);
      return;
    }
    for (const child of coords) visit(child);
  };
  visit((geometry as GeoJSON.Polygon).coordinates);
  return Number.isFinite(west) ? [west, south, east, north] : null;
}

function featureCollection(features: GeoJSON.Feature[]): GeoJSON.FeatureCollection {
  return { type: "FeatureCollection", features };
}

function areasCollection(areas: WatchArea[]): GeoJSON.FeatureCollection {
  return featureCollection(
    areas.map((area) => ({
      type: "Feature",
      properties: { id: area.id, name: area.name },
      geometry: area.geometry,
    })),
  );
}

function eventsCollection(events: ChangeEventRow[]): GeoJSON.FeatureCollection {
  return featureCollection(
    events
      .filter((event) => event.geometry)
      .map((event) => ({
        type: "Feature",
        properties: {
          id: event.id,
          status: event.status,
          classKey: event.class,
          color: STATUS_COLORS[event.status] ?? "#64748b",
        },
        geometry: event.geometry,
      })),
  );
}

export default function MonitorMap({
  areas,
  events,
  onSelectEvent,
}: {
  areas: WatchArea[];
  events: ChangeEventRow[];
  onSelectEvent: (id: string) => void;
}) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<MapLibreMap | null>(null);
  const selectRef = useRef(onSelectEvent);
  selectRef.current = onSelectEvent;

  useEffect(() => {
    if (!containerRef.current || mapRef.current) return;
    const map = new maplibregl.Map({
      container: containerRef.current,
      style: POSITRON_STYLE_URL,
      center: [73.8, 26.6],
      zoom: 5.2,
      attributionControl: false,
    });
    map.addControl(new maplibregl.NavigationControl({ showCompass: false }), "top-right");
    map.addControl(new maplibregl.AttributionControl({ compact: true }));
    map.on("load", () => {
      map.addSource(SRC.areas, { type: "geojson", data: featureCollection([]) });
      map.addLayer({
        id: LAYER.areasFill,
        type: "fill",
        source: SRC.areas,
        paint: { "fill-color": "#1d4ed8", "fill-opacity": 0.05 },
      });
      map.addLayer({
        id: LAYER.areasLine,
        type: "line",
        source: SRC.areas,
        paint: { "line-color": "#1d4ed8", "line-width": 1.5, "line-dasharray": [2, 2] },
      });
      map.addSource(SRC.events, { type: "geojson", data: featureCollection([]) });
      map.addLayer({
        id: LAYER.eventsFill,
        type: "fill",
        source: SRC.events,
        paint: { "fill-color": ["get", "color"], "fill-opacity": 0.55 },
      });
      map.addLayer({
        id: LAYER.eventsLine,
        type: "line",
        source: SRC.events,
        paint: { "line-color": ["get", "color"], "line-width": 1 },
      });
      map.on("click", LAYER.eventsFill, (event) => {
        const id = event.features?.[0]?.properties?.id;
        if (typeof id === "string") selectRef.current(id);
      });
      map.on("mouseenter", LAYER.eventsFill, () => {
        map.getCanvas().style.cursor = "pointer";
      });
      map.on("mouseleave", LAYER.eventsFill, () => {
        map.getCanvas().style.cursor = "";
      });
    });
    mapRef.current = map;
    return () => {
      map.remove();
      mapRef.current = null;
    };
  }, []);

  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    const apply = () => {
      const areaSource = map.getSource(SRC.areas) as maplibregl.GeoJSONSource | undefined;
      const eventSource = map.getSource(SRC.events) as maplibregl.GeoJSONSource | undefined;
      areaSource?.setData(areasCollection(areas));
      eventSource?.setData(eventsCollection(events));
      if (areas.length + events.length > 0) {
        const bounds = new maplibregl.LngLatBounds();
        for (const area of areas) bounds.extend([area.min_lng, area.min_lat]).extend([area.max_lng, area.max_lat]);
        for (const event of events) {
          const bbox = bboxOfGeometry(event.geometry);
          if (bbox) bounds.extend([bbox[0], bbox[1]]).extend([bbox[2], bbox[3]]);
        }
        if (!bounds.isEmpty()) map.fitBounds(bounds, { padding: 48, maxZoom: 12, duration: 0 });
      }
    };
    if (map.isStyleLoaded()) apply();
    else map.once("load", apply);
  }, [areas, events]);

  return (
    <div className="relative h-full min-h-[260px] w-full overflow-hidden rounded border border-border">
      <div ref={containerRef} className="absolute inset-0" />
      <div className="pointer-events-none absolute bottom-2 left-2 z-10 flex flex-wrap gap-2 rounded border border-border bg-surface/95 px-2 py-1 text-[10px] text-text shadow-sm">
        {Object.entries(STATUS_COLORS).map(([status, color]) => (
          <span key={status} className="inline-flex items-center gap-1">
            <span className="inline-block h-2 w-2 rounded-sm" style={{ backgroundColor: color }} />
            {status.replace("_", " ")}
          </span>
        ))}
        <span className="inline-flex items-center gap-1">
          <span className="inline-block h-2 w-2 rounded-sm border border-dashed border-accent" />
          watch area
        </span>
      </div>
    </div>
  );
}
