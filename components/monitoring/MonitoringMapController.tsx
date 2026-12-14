"use client";

import { useEffect, useRef } from "react";
import { usePathname } from "next/navigation";
import type { Map as MapLibreMap } from "maplibre-gl";
import { getMainMap } from "@/lib/compare/bridge";
import { CLASS_COLORS, CONFIDENCE_COLORS, STATUS_COLORS, statusOutline } from "@/lib/monitor/style";
import type { ChangeEventRow, WatchArea } from "@/lib/monitor/types";
import { useCan } from "@/store/useSession";
import { useAppStore } from "@/store/useAppStore";

const SRC = {
  events: "mon-main-events",
  clusters: "mon-main-clusters",
  areas: "mon-main-areas",
  selected: "mon-main-selected",
  roads: "mon-main-road-lines",
};
const LAYER = {
  areaFill: "mon-main-area-fill",
  areaLine: "mon-main-area-line",
  areaLabel: "mon-main-area-label",
  cluster: "mon-main-cluster",
  clusterCount: "mon-main-cluster-count",
  points: "mon-main-points",
  fill: "mon-main-event-fill",
  line: "mon-main-event-line",
  selected: "mon-main-selected-line",
  selectedFill: "mon-main-selected-fill",
  roads: "mon-main-road-lines-layer",
};

function eventColor(event: ChangeEventRow, mode: "class" | "status" | "confidence"): string {
  if (mode === "status") return STATUS_COLORS[event.status] ?? "#f59e0b";
  if (mode === "confidence") return CONFIDENCE_COLORS[event.tier ?? "low"] ?? "#94a3b8";
  return CLASS_COLORS[event.class] ?? "#c026d3";
}

export default function MonitoringMapController() {
  const pathname = usePathname();
  const urban = Boolean(pathname?.startsWith("/urban"));
  const canView = useCan("monitor.view");
  const unlocked = useAppStore((s) => s.monitoringUnlocked);
  const visible = useAppStore((s) => s.monitoringMapVisible);
  const colorMode = useAppStore((s) => s.monitoringColorMode);
  const selectedId = useAppStore((s) => s.monitoringEventId);
  const setSelected = useAppStore((s) => s.setMonitoringEventId);
  const setTab = useAppStore((s) => s.setSidebarTab);
  const setCount = useAppStore((s) => s.setMonitoringNewEvents);
  const dataRef = useRef<{ events: ChangeEventRow[]; areas: WatchArea[] }>({ events: [], areas: [] });
  const mapRef = useRef<MapLibreMap | null>(null);

  useEffect(() => {
    if (!urban || !canView || !unlocked) return;
    let cancelled = false;
    const load = async () => {
      try {
        const response = await fetch("/api/monitor/summary", { credentials: "same-origin" });
        if (!response.ok) return;
        const body = (await response.json()) as { events?: ChangeEventRow[]; areas?: WatchArea[]; counts?: { newEvents?: number } };
        if (cancelled) return;
        dataRef.current = {
          events: (body.events ?? []).filter((event) => event.class === "builtup_increase" || event.class === "road_candidate"),
          areas: (body.areas ?? []).filter((area) => area.kind !== "analysis" || true),
        };
        setCount(body.counts?.newEvents ?? 0);
        const map = mapRef.current;
        if (map) apply(map);
      } catch {
        // Monitoring layers simply stay empty; the panel shows the error.
      }
    };
    void load();
    const timer = window.setInterval(load, 60_000);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [urban, canView, unlocked, setCount]);

  useEffect(() => {
    if (!urban || !canView) return;
    let disposed = false;
    const attach = (): void => {
      const map = getMainMap();
      if (!map || disposed) return;
      mapRef.current = map;
      const setup = () => {
        if (disposed) return;
        addLayers(map);
        apply(map);
      };
      if (map.isStyleLoaded()) setup();
      map.on("style.load", setup);
      map.on("click", LAYER.points, (event) => {
        const id = String((event.features?.[0]?.properties as { eventId?: string } | undefined)?.eventId ?? "");
        if (!id) return;
        setSelected(id);
        setTab("monitoring");
      });
      map.on("click", LAYER.fill, (event) => {
        const id = String((event.features?.[0]?.properties as { eventId?: string } | undefined)?.eventId ?? "");
        if (!id) return;
        setSelected(id);
        setTab("monitoring");
      });
      map.on("click", LAYER.cluster, (event) => {
        const feature = event.features?.[0];
        const clusterId = Number((feature?.properties as { cluster_id?: number } | undefined)?.cluster_id);
        if (!Number.isFinite(clusterId)) return;
        const source = map.getSource(SRC.clusters) as { getClusterExpansionZoom?: (id: number) => Promise<number> } | undefined;
        void source?.getClusterExpansionZoom?.(clusterId).then((zoom) => {
          const coords = (feature?.geometry as GeoJSON.Point | undefined)?.coordinates as [number, number] | undefined;
          if (coords) map.easeTo({ center: coords, zoom });
        });
      });
      for (const layer of [LAYER.points, LAYER.fill, LAYER.cluster]) {
        map.on("mouseenter", layer, () => { map.getCanvas().style.cursor = "pointer"; });
        map.on("mouseleave", layer, () => { map.getCanvas().style.cursor = ""; });
      }
    };
    if (getMainMap()) attach();
    else {
      const timer = window.setInterval(() => {
        if (getMainMap()) {
          window.clearInterval(timer);
          attach();
        }
      }, 250);
      return () => {
        disposed = true;
        window.clearInterval(timer);
      };
    }
    return () => { disposed = true; };
  }, [urban, canView, setSelected, setTab]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    const id = selectedId;
    if (!id) {
      if (map.getSource(SRC.selected)) (map.getSource(SRC.selected) as unknown as { setData: (d: GeoJSON.FeatureCollection) => void }).setData({ type: "FeatureCollection", features: [] });
      return;
    }
    const event = dataRef.current.events.find((row) => row.id === id);
    if (!event) return;
    const map2 = map;
    const geometry = event.geometry;
    if (map2.getSource(SRC.selected)) {
      (map2.getSource(SRC.selected) as unknown as { setData: (d: GeoJSON.FeatureCollection) => void }).setData({
        type: "FeatureCollection",
        features: [{ type: "Feature", geometry, properties: { eventId: id } }],
      });
    }
    for (const layer of [LAYER.selectedFill, LAYER.selected]) {
      if (map2.getLayer(layer)) map2.moveLayer(layer);
    }
    const coords: number[][] = [];
    const walk = (value: unknown): void => {
      if (Array.isArray(value) && typeof value[0] === "number") coords.push(value as number[]);
      else if (Array.isArray(value)) value.forEach(walk);
    };
    walk((geometry as { coordinates?: unknown }).coordinates);
    if (coords.length) {
      const lngs = coords.map((c) => c[0]!);
      const lats = coords.map((c) => c[1]!);
      map2.fitBounds(
        [[Math.min(...lngs), Math.min(...lats)], [Math.max(...lngs), Math.max(...lats)]],
        { padding: 90, maxZoom: 16, duration: 700 },
      );
    }
  }, [selectedId]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    for (const [id, visibleNow] of [
      [LAYER.areaFill, visible.areas],
      [LAYER.areaLine, visible.areas],
      [LAYER.areaLabel, visible.areas],
      [LAYER.cluster, visible.events],
      [LAYER.clusterCount, visible.events],
      [LAYER.points, visible.events],
      [LAYER.fill, visible.events],
      [LAYER.line, visible.events],
    ] as const) {
      if (map.getLayer(id)) map.setLayoutProperty(id, "visibility", visibleNow ? "visible" : "none");
    }
  }, [visible]);

  useEffect(() => {
    const map = mapRef.current;
    if (map) apply(map);
  }, [colorMode]);

  return null;

  function addLayers(map: MapLibreMap): void {
    if (!map.getSource(SRC.areas)) {
      map.addSource(SRC.areas, { type: "geojson", data: { type: "FeatureCollection", features: [] } });
    }
    if (!map.getLayer(LAYER.areaFill)) {
      map.addLayer({
        id: LAYER.areaFill, type: "fill", source: SRC.areas,
        paint: { "fill-color": "#0ea5e9", "fill-opacity": 0.05 },
      });
      map.addLayer({
        id: LAYER.areaLine, type: "line", source: SRC.areas,
        paint: { "line-color": "#0284c7", "line-width": 1.5, "line-dasharray": [2, 1] },
      });
      map.addLayer({
        id: LAYER.areaLabel, type: "symbol", source: SRC.areas, minzoom: 10,
        layout: { "text-field": ["get", "name"], "text-size": 11, "text-offset": [0, 1.1] },
        paint: { "text-color": "#0369a1", "text-halo-color": "#ffffff", "text-halo-width": 1.2 },
      });
    }
    if (!map.getSource(SRC.clusters)) {
      map.addSource(SRC.clusters, {
        type: "geojson",
        data: { type: "FeatureCollection", features: [] },
        cluster: true,
        clusterRadius: 46,
        clusterMaxZoom: 11,
      });
      map.addLayer({
        id: LAYER.cluster, type: "circle", source: SRC.clusters, filter: ["has", "point_count"],
        paint: {
          "circle-color": "#c026d3",
          "circle-radius": ["step", ["get", "point_count"], 16, 10, 20, 50, 26],
          "circle-opacity": 0.85,
          "circle-stroke-color": "#ffffff",
          "circle-stroke-width": 1.5,
        },
      });
      map.addLayer({
        id: LAYER.clusterCount, type: "symbol", source: SRC.clusters, filter: ["has", "point_count"],
        layout: { "text-field": ["get", "point_count_abbreviated"], "text-size": 11, "text-font": ["Noto Sans Regular"] },
        paint: { "text-color": "#ffffff" },
      });
      map.addLayer({
        id: LAYER.points, type: "circle", source: SRC.clusters, filter: ["!", ["has", "point_count"]],
        paint: {
          "circle-radius": 6,
          "circle-color": ["get", "color"],
          "circle-stroke-color": "#ffffff",
          "circle-stroke-width": 1.2,
        },
      });
    }
    if (!map.getSource(SRC.events)) {
      map.addSource(SRC.events, { type: "geojson", data: { type: "FeatureCollection", features: [] } });
      map.addLayer({
        id: LAYER.fill, type: "fill", source: SRC.events, minzoom: 12,
        paint: { "fill-color": ["get", "color"], "fill-opacity": 0.35 },
      });
      map.addLayer({
        id: LAYER.line, type: "line", source: SRC.events, minzoom: 12,
        paint: { "line-color": ["get", "outline"], "line-width": ["get", "width"], "line-dasharray": [1, 0] },
      });
    }
    if (!map.getSource(SRC.roads)) {
      map.addSource(SRC.roads, { type: "geojson", data: { type: "FeatureCollection", features: [] } });
      map.addLayer({
        id: LAYER.roads, type: "line", source: SRC.roads,
        paint: { "line-color": "#22d3ee", "line-width": 2.5, "line-opacity": 0.95 },
      });
    }
    if (!map.getSource(SRC.selected)) {
      map.addSource(SRC.selected, { type: "geojson", data: { type: "FeatureCollection", features: [] } });
      map.addLayer({
        id: LAYER.selectedFill, type: "fill", source: SRC.selected,
        paint: { "fill-color": "#c026d3", "fill-opacity": 0.2 },
      });
      map.addLayer({
        id: LAYER.selected, type: "line", source: SRC.selected,
        paint: { "line-color": "#c026d3", "line-width": 3, "line-opacity": 1 },
      });
    }
  }

  function apply(map: MapLibreMap): void {
    const { events, areas } = dataRef.current;
    const areaSource = map.getSource(SRC.areas) as unknown as { setData: (d: unknown) => void } | undefined;
    areaSource?.setData({
      type: "FeatureCollection",
      features: areas.map((area) => ({
        type: "Feature", geometry: area.geometry, properties: { id: area.id, name: area.name },
      })),
    });
    const eventSource = map.getSource(SRC.events) as unknown as { setData: (d: unknown) => void } | undefined;
    const pointSource = map.getSource(SRC.clusters) as unknown as { setData: (d: unknown) => void } | undefined;
    eventSource?.setData({
      type: "FeatureCollection",
      features: events.map((event) => {
        const outline = statusOutline(event.status);
        return {
          type: "Feature",
          geometry: event.geometry,
          properties: {
            eventId: event.id,
            areaId: event.area_id,
            class: event.class,
            status: event.status,
            confidence: event.confidence,
            color: eventColor(event, colorMode),
            outline: outline.color,
            width: outline.width,
            dash: outline.dash,
          },
        };
      }),
    });
    const roadSource = map.getSource(SRC.roads) as unknown as { setData: (d: unknown) => void } | undefined;
    roadSource?.setData({
      type: "FeatureCollection",
      features: events
        .map((event) => {
          const road = (event.evidence ?? {}).road as { centerline?: GeoJSON.LineString } | undefined;
          return road?.centerline
            ? { type: "Feature", geometry: road.centerline, properties: { eventId: event.id } }
            : null;
        })
        .filter((feature) => feature !== null),
    });
    pointSource?.setData({
      type: "FeatureCollection",
      features: events.map((event) => ({
        type: "Feature",
        geometry: { type: "Point", coordinates: [event.centroid_lng, event.centroid_lat] },
        properties: { eventId: event.id, color: eventColor(event, colorMode), class: event.class },
      })),
    });
  }
}
