"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import maplibregl, { type Map as MapLibreMap } from "maplibre-gl";
import { POSITRON_STYLE_URL, SATELLITE_BASEMAP } from "@/lib/map/constants";
import { boundsForAreas, visibleAreas } from "@/lib/monitor/mapView";
import { cn } from "@/components/ui/cn";
import { colorFor, legendFor, STATUS_COLORS, statusOutline, type ColorMode } from "@/lib/monitor/style";
import { districtsFc, tehsilsFc } from "@/lib/data/boundaries";
import type { EventCluster } from "@/lib/monitor/clusters";
import type { ChangeEventRow, WatchArea } from "@/lib/monitor/types";

const SRC = {
  areas: "mon-areas",
  areaCircles: "mon-area-circles",
  events: "mon-events",
  clusters: "mon-cluster-polys",
  clusterCircles: "mon-cluster-circles",
  highlight: "mon-highlight",
  satellite: "mon-satellite",
  imagery: "mon-imagery",
  districts: "mon-districts",
  tehsils: "mon-tehsils",
  nativeClusters: "mon-native-clusters",
};
const LAYER = {
  areasFill: "mon-areas-fill",
  areasLine: "mon-areas-line",
  areaCircles: "mon-area-circles-layer",
  eventsFill: "mon-events-fill",
  eventsLine: "mon-events-line",
  clustersFill: "mon-cluster-fill",
  clustersLine: "mon-cluster-line",
  clusterCircles: "mon-cluster-circles-layer",
  highlight: "mon-highlight-layer",
  satellite: "mon-satellite-layer",
  imagery: "mon-imagery-layer",
  districts: "mon-districts-line",
  districtsLabel: "mon-districts-label",
  tehsils: "mon-tehsils-line",
  nativeCluster: "mon-native-cluster",
  nativeClusterCount: "mon-native-cluster-count",
  nativePoints: "mon-native-points",
};

function fc(features: GeoJSON.Feature[]): GeoJSON.FeatureCollection {
  return { type: "FeatureCollection", features };
}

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

function imageCoords(bbox: [number, number, number, number]) {
  const [west, south, east, north] = bbox;
  return [
    [west, north],
    [east, north],
    [east, south],
    [west, south],
  ] as [[number, number], [number, number], [number, number], [number, number]];
}

function eventsCollection(events: ChangeEventRow[], mode: ColorMode): GeoJSON.FeatureCollection {
  return fc(
    events.map((event) => {
      const outline = statusOutline(event.status);
      return {
        type: "Feature",
        properties: {
          id: event.id,
          fill: colorFor(mode, event),
          stroke: outline.color,
          width: outline.width,
          dash: outline.dash,
          opacity: outline.opacity,
          status: event.status,
        },
        geometry: event.geometry,
      };
    }),
  );
}

function eventPoints(events: ChangeEventRow[]): GeoJSON.FeatureCollection {
  return fc(
    events.map((event) => ({
      type: "Feature",
      properties: {
        id: event.id,
        class: event.class,
        fill: colorFor("class", event),
        count: 1,
      },
      geometry: { type: "Point", coordinates: [event.centroid_lng, event.centroid_lat] },
    })),
  );
}

function clusterCollection(clusters: EventCluster[], polygons: boolean): GeoJSON.FeatureCollection {
  return fc(
    clusters.map((cluster) => ({
      type: "Feature",
      properties: {
        id: cluster.id,
        count: cluster.count,
        bbox: cluster.bbox,
        fill: STATUS_COLORS[cluster.worstStatus] ?? "#f59e0b",
        label: `${cluster.count}`,
      },
      geometry: polygons
        ? cluster.geometry
        : { type: "Point", coordinates: cluster.centroid },
    })),
  );
}

export default function MonitorMap({
  areas,
  events,
  clusters,
  grouping,
  colorMode,
  onColorModeChange,
  areaFilter,
  selectedEventId,
  selectedArea,
  onSelectEvent,
  onSelectArea,
  onCompareDates,
}: {
  areas: WatchArea[];
  events: ChangeEventRow[];
  clusters: EventCluster[];
  grouping: boolean;
  colorMode: ColorMode;
  onColorModeChange?: (mode: ColorMode) => void;
  areaFilter: string;
  selectedEventId: string | null;
  selectedArea: WatchArea | null;
  imageryDate?: string | null;
  onSelectEvent: (id: string) => void;
  onSelectArea: (id: string) => void;
  onCompareDates?: () => void;
}) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<MapLibreMap | null>(null);
  const selectEventRef = useRef(onSelectEvent);
  const selectAreaRef = useRef(onSelectArea);
  selectEventRef.current = onSelectEvent;
  selectAreaRef.current = onSelectArea;
  const [basemap, setBasemap] = useState<"map" | "satellite">("map");
  const [imageryOn, setImageryOn] = useState(false);
  const [imageryOpacity, setImageryOpacity] = useState(0.75);
  const [legendOpen, setLegendOpen] = useState(true);
  const [layersOpen, setLayersOpen] = useState(false);
  const [showDistricts, setShowDistricts] = useState(true);
  const [showTehsils, setShowTehsils] = useState(true);
  const [imageryMeta, setImageryMeta] = useState<{
    loading: boolean;
    error: string | null;
    date: string | null;
    cloud: number | null;
  }>({ loading: false, error: null, date: null, cloud: null });
  const [zoom, setZoom] = useState(5.2);
  const areaMarkersRef = useRef<maplibregl.Marker[]>([]);
  const clusterMarkersRef = useRef<maplibregl.Marker[]>([]);

  const visible = useMemo(() => visibleAreas(areas, areaFilter), [areas, areaFilter]);
  const areaCounts = useMemo(() => {
    const counts = new Map<string, { count: number; severity: number; status: string }>();
    for (const event of events) {
      const current = counts.get(event.area_id) ?? { count: 0, severity: 0, status: "new" };
      current.count += 1;
      const severity =
        (event.status === "confirmed" ? 5 : event.status === "field_check" ? 4 : event.status === "resolved" ? 2 : event.status === "false_positive" ? 1 : 3) * 10 +
        (event.tier === "high" ? 3 : event.tier === "medium" ? 2 : 1);
      if (severity > current.severity) {
        current.severity = severity;
        current.status = event.status;
      }
      counts.set(event.area_id, current);
    }
    return counts;
  }, [events]);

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
      map.addSource(SRC.satellite, {
        type: "raster",
        tiles: [...SATELLITE_BASEMAP.tiles],
        tileSize: 256,
        maxzoom: SATELLITE_BASEMAP.maxzoom,
      });
      map.addLayer(
        { id: LAYER.satellite, type: "raster", source: SRC.satellite, layout: { visibility: "none" }, paint: { "raster-opacity": 1 } },
        firstSymbolId(map),
      );
      map.addSource(SRC.districts, { type: "geojson", data: districtsFc as GeoJSON.FeatureCollection });
      map.addLayer({
        id: LAYER.districts,
        type: "line",
        source: SRC.districts,
        paint: { "line-color": "#64748b", "line-width": 1, "line-opacity": 0.55 },
      });
      safeAddLayer(map, {
        id: LAYER.districtsLabel,
        type: "symbol",
        source: SRC.districts,
        minzoom: 4,
        maxzoom: 9,
        layout: {
          "text-field": ["coalesce", ["get", "name"], ""],
          "text-size": 10,
          "text-font": ["Noto Sans Regular"],
        },
        paint: { "text-color": "#475569", "text-halo-color": "#ffffff", "text-halo-width": 1 },
      });
      map.addSource(SRC.tehsils, { type: "geojson", data: tehsilsFc as GeoJSON.FeatureCollection });
      map.addLayer({
        id: LAYER.tehsils,
        type: "line",
        source: SRC.tehsils,
        minzoom: 9,
        paint: { "line-color": "#94a3b8", "line-width": 0.7, "line-opacity": 0.55 },
      });
      map.addSource(SRC.nativeClusters, {
        type: "geojson",
        data: fc([]),
        cluster: true,
        clusterRadius: 50,
        clusterMaxZoom: 10,
      });
      map.addLayer({
        id: LAYER.nativeCluster,
        type: "circle",
        source: SRC.nativeClusters,
        filter: ["has", "point_count"],
        paint: {
          "circle-color": "#c026d3",
          "circle-radius": ["step", ["get", "point_count"], 14, 10, 20, 50, 28],
          "circle-opacity": 0.85,
          "circle-stroke-color": "#ffffff",
          "circle-stroke-width": 1.5,
        },
      });
      safeAddLayer(map, {
        id: LAYER.nativeClusterCount,
        type: "symbol",
        source: SRC.nativeClusters,
        filter: ["has", "point_count"],
        layout: {
          "text-field": ["to-string", ["get", "point_count"]],
          "text-size": 11,
          "text-font": ["Noto Sans Regular"],
          "text-allow-overlap": true,
        },
        paint: { "text-color": "#ffffff" },
      });
      map.addLayer({
        id: LAYER.nativePoints,
        type: "circle",
        source: SRC.nativeClusters,
        filter: ["!", ["has", "point_count"]],
        minzoom: 11,
        paint: {
          "circle-color": ["get", "fill"],
          "circle-radius": 5,
          "circle-stroke-color": "#ffffff",
          "circle-stroke-width": 1,
        },
      });
      map.addSource(SRC.areas, { type: "geojson", data: fc([]) });
      map.addLayer({ id: LAYER.areasFill, type: "fill", source: SRC.areas, paint: { "fill-color": "#1d4ed8", "fill-opacity": 0.03 } });
      map.addLayer({ id: LAYER.areasLine, type: "line", source: SRC.areas, paint: { "line-color": "#1d4ed8", "line-width": 1.2, "line-dasharray": [2, 2] } });
      map.addSource(SRC.events, { type: "geojson", data: fc([]) });
      map.addLayer({
        id: LAYER.eventsFill,
        type: "fill",
        source: SRC.events,
        paint: { "fill-color": ["get", "fill"], "fill-opacity": 0.35 },
      });
      map.addLayer({
        id: LAYER.eventsLine,
        type: "line",
        source: SRC.events,
        paint: {
          "line-color": ["get", "stroke"],
          "line-width": ["get", "width"],
          "line-opacity": ["get", "opacity"],
          "line-dasharray": [1, 0],
        },
      });
      map.addSource(SRC.clusters, { type: "geojson", data: fc([]) });
      map.addLayer({ id: LAYER.clustersFill, type: "fill", source: SRC.clusters, paint: { "fill-color": ["get", "fill"], "fill-opacity": 0.22 } });
      map.addLayer({ id: LAYER.clustersLine, type: "line", source: SRC.clusters, paint: { "line-color": ["get", "fill"], "line-width": 2 } });
      map.addSource(SRC.areaCircles, { type: "geojson", data: fc([]) });
      map.addLayer({
        id: LAYER.areaCircles,
        type: "circle",
        source: SRC.areaCircles,
        paint: {
          "circle-color": ["get", "fill"],
          "circle-radius": ["interpolate", ["linear"], ["get", "count"], 0, 12, 100, 26],
          "circle-opacity": 0.75,
          "circle-stroke-color": "#ffffff",
          "circle-stroke-width": 1.5,
        },
      });
      safeAddLayer(map, {
        id: `${LAYER.areaCircles}-label`,
        type: "symbol",
        source: SRC.areaCircles,
        layout: {
          "text-field": ["to-string", ["get", "count"]],
          "text-size": 11,
          "text-font": ["Noto Sans Regular"],
          "text-allow-overlap": true,
        },
        paint: { "text-color": "#ffffff" },
      });
      map.addSource(SRC.clusterCircles, { type: "geojson", data: fc([]) });
      map.addLayer({
        id: LAYER.clusterCircles,
        type: "circle",
        source: SRC.clusterCircles,
        paint: {
          "circle-color": ["get", "fill"],
          "circle-radius": ["interpolate", ["linear"], ["get", "count"], 1, 10, 60, 22],
          "circle-opacity": 0.8,
          "circle-stroke-color": "#ffffff",
          "circle-stroke-width": 1.5,
        },
      });
      safeAddLayer(map, {
        id: `${LAYER.clusterCircles}-label`,
        type: "symbol",
        source: SRC.clusterCircles,
        layout: {
          "text-field": ["to-string", ["get", "count"]],
          "text-size": 11,
          "text-font": ["Noto Sans Regular"],
          "text-allow-overlap": true,
        },
        paint: { "text-color": "#ffffff" },
      });
      map.addSource(SRC.highlight, { type: "geojson", data: fc([]) });
      map.addLayer({
        id: LAYER.highlight,
        type: "line",
        source: SRC.highlight,
        paint: { "line-color": "#facc15", "line-width": 4, "line-opacity": 0.95 },
      });

      map.on("click", LAYER.eventsFill, (event) => {
        const id = event.features?.[0]?.properties?.id;
        if (typeof id === "string") selectEventRef.current(id);
      });
      for (const layer of [LAYER.areaCircles, `${LAYER.areaCircles}-label`]) {
        map.on("click", layer, (event) => {
          const id = event.features?.[0]?.properties?.id;
          if (typeof id === "string") selectAreaRef.current(id);
        });
      }
      for (const layer of [LAYER.clusterCircles, `${LAYER.clusterCircles}-label`, LAYER.clustersFill]) {
        map.on("click", layer, (event) => {
          const bbox = event.features?.[0]?.properties?.bbox;
          if (Array.isArray(bbox)) {
            map.fitBounds(
              [
                [bbox[0], bbox[1]],
                [bbox[2], bbox[3]],
              ],
              { padding: 60, maxZoom: 13, duration: 600 },
            );
          }
        });
      }
      map.on("mouseenter", LAYER.eventsFill, () => {
        map.getCanvas().style.cursor = "pointer";
      });
      map.on("mouseleave", LAYER.eventsFill, () => {
        map.getCanvas().style.cursor = "";
      });
      const syncZoom = () => setZoom(map.getZoom());
      map.on("zoom", syncZoom);
      syncZoom();
    });
    mapRef.current = map;
    return () => {
      map.remove();
      mapRef.current = null;
    };
  }, []);

  // Fit to all watch areas and events on load / filter changes.
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    const apply = () => {
      const bounds = new maplibregl.LngLatBounds();
      const areaBounds = boundsForAreas(visible);
      if (areaBounds) {
        bounds.extend([areaBounds[0], areaBounds[1]]).extend([areaBounds[2], areaBounds[3]]);
      }
      for (const event of events) {
        const bb = bboxOfGeometry(event.geometry);
        if (bb) bounds.extend([bb[0], bb[1]]).extend([bb[2], bb[3]]);
      }
      if (bounds.isEmpty()) return;
      map.fitBounds(bounds, { padding: 36, maxZoom: 12, duration: 350 });
    };
    if (map.isStyleLoaded()) apply();
    else map.once("load", apply);
  }, [visible, events, areaFilter]);

  // Boundary layer toggles (districts/tehsils).
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !map.isStyleLoaded()) return;
    const set = (id: string, visible: boolean) =>
      map.getLayer(id) && map.setLayoutProperty(id, "visibility", visible ? "visible" : "none");
    set(LAYER.districts, showDistricts);
    set(LAYER.districtsLabel, showDistricts);
    set(LAYER.tehsils, showTehsils);
  }, [showDistricts, showTehsils]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    const apply = () => {
      (map.getSource(SRC.areas) as maplibregl.GeoJSONSource | undefined)?.setData(
        fc(
          visible.map((area) => ({
            type: "Feature",
            properties: { id: area.id, name: area.name },
            geometry: area.geometry,
          })),
        ),
      );
      (map.getSource(SRC.events) as maplibregl.GeoJSONSource | undefined)?.setData(
        eventsCollection(events, colorMode),
      );
      const clusterPolys = grouping ? clusters : [];
      (map.getSource(SRC.clusters) as maplibregl.GeoJSONSource | undefined)?.setData(
        clusterCollection(clusterPolys, true),
      );
      (map.getSource(SRC.clusterCircles) as maplibregl.GeoJSONSource | undefined)?.setData(
        clusterCollection(clusterPolys, false),
      );
      (map.getSource(SRC.areaCircles) as maplibregl.GeoJSONSource | undefined)?.setData(
        fc(
          visible.map((area) => {
            const stats = areaCounts.get(area.id);
            return {
              type: "Feature" as const,
              properties: {
                id: area.id,
                count: stats?.count ?? 0,
                fill: STATUS_COLORS[stats?.status ?? "new"] ?? "#f59e0b",
              },
              geometry: {
                type: "Point" as const,
                coordinates: [(area.min_lng + area.max_lng) / 2, (area.min_lat + area.max_lat) / 2],
              },
            };
          }),
        ),
      );
    };
    if (map.isStyleLoaded()) apply();
    else map.once("load", apply);
  }, [visible, events, clusters, grouping, colorMode, areaCounts]);

  // Zoom-dependent layers: labelled circles below z11, polygons from z11.
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !map.isStyleLoaded()) return;
    const polygons = zoom >= 12;
    const points = zoom >= 11 && zoom < 12;
    const clustersVisible = zoom < 11;
    const set = (id: string, visible: boolean) =>
      map.getLayer(id) && map.setLayoutProperty(id, "visibility", visible ? "visible" : "none");
    set(LAYER.eventsFill, polygons);
    set(LAYER.eventsLine, polygons);
    set(LAYER.nativeCluster, clustersVisible);
    set(LAYER.nativeClusterCount, clustersVisible);
    set(LAYER.nativePoints, points);
    set(LAYER.areaCircles, zoom < 9);
    set(`${LAYER.areaCircles}-label`, zoom < 9);
    set(LAYER.clustersFill, false);
    set(LAYER.clustersLine, false);
    set(LAYER.clusterCircles, false);
    set(`${LAYER.clusterCircles}-label`, false);
  }, [zoom, grouping]);

  // DOM labels (independent of style glyphs): area/cluster counts below z11.
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    for (const marker of areaMarkersRef.current) marker.remove();
    for (const marker of clusterMarkersRef.current) marker.remove();
    areaMarkersRef.current = [];
    clusterMarkersRef.current = [];
    if (zoom >= 11) return;
    const addMarker = (
      lng: number,
      lat: number,
      count: number,
      color: string,
      onClick: () => void,
    ) => {
      const element = document.createElement("button");
      element.type = "button";
      element.textContent = String(count);
      element.title = `${count} changes`;
      element.style.cssText = "width:26px;height:26px;border-radius:9999px;border:2px solid #fff;background:" + color + ";color:#fff;font:600 11px Arial,sans-serif;box-shadow:0 1px 4px rgba(0,0,0,.35);cursor:pointer;";
      element.addEventListener("click", (event) => {
        event.stopPropagation();
        onClick();
      });
      return new maplibregl.Marker({ element }).setLngLat([lng, lat]).addTo(map);
    };
    if (grouping) {
      for (const cluster of clusters) {
        clusterMarkersRef.current.push(
          addMarker(
            cluster.centroid[0],
            cluster.centroid[1],
            cluster.count,
            STATUS_COLORS[cluster.worstStatus] ?? "#f59e0b",
            () =>
              map.fitBounds(
                [
                  [cluster.bbox[0], cluster.bbox[1]],
                  [cluster.bbox[2], cluster.bbox[3]],
                ],
                { padding: 60, maxZoom: 13, duration: 500 },
              ),
          ),
        );
      }
    } else {
      for (const area of visible) {
        const stats = areaCounts.get(area.id);
        areaMarkersRef.current.push(
          addMarker(
            (area.min_lng + area.max_lng) / 2,
            (area.min_lat + area.max_lat) / 2,
            stats?.count ?? 0,
            STATUS_COLORS[stats?.status ?? "new"] ?? "#f59e0b",
            () => selectAreaRef.current(area.id),
          ),
        );
      }
    }
    return () => {
      for (const marker of areaMarkersRef.current) marker.remove();
      for (const marker of clusterMarkersRef.current) marker.remove();
    };
  }, [zoom, grouping, clusters, visible, areaCounts]);

  // Satellite basemap + latest Sentinel-2 overlay.
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !map.isStyleLoaded()) return;
    if (!map.getSource(SRC.satellite)) {
      map.addSource(SRC.satellite, {
        type: "raster",
        tiles: [...SATELLITE_BASEMAP.tiles],
        tileSize: 256,
        maxzoom: SATELLITE_BASEMAP.maxzoom,
      });
    }
    if (!map.getLayer(LAYER.satellite)) {
      map.addLayer(
        {
          id: LAYER.satellite,
          type: "raster",
          source: SRC.satellite,
          layout: { visibility: "none" },
          paint: { "raster-opacity": 1 },
        },
        map.getLayer(LAYER.eventsFill) ? LAYER.eventsFill : undefined,
      );
    }
    map.setLayoutProperty(LAYER.satellite, "visibility", basemap === "satellite" ? "visible" : "none");
  }, [basemap]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    let cancelled = false;
    if (!imageryOn || !selectedArea) {
      if (map.getLayer(LAYER.imagery)) map.setLayoutProperty(LAYER.imagery, "visibility", "none");
      return;
    }
    setImageryMeta({ loading: true, error: null, date: null, cloud: null });
    void (async () => {
      try {
        const response = await fetch(
          `/api/monitor/areas/${selectedArea.id}/imagery`,
          { credentials: "same-origin" },
        );
        const body = (await response.json().catch(() => null)) as {
          date?: string;
          cloudCover?: number;
          message?: string;
        } | null;
        if (!response.ok || !body?.date) {
          throw new Error(body?.message ?? "No clear scene is available for this area.");
        }
        if (cancelled) return;
        setImageryMeta({
          loading: false,
          error: null,
          date: body.date,
          cloud: body.cloudCover ?? null,
        });
        const apply = () => {
          if (cancelled) return;
          if (!map.isStyleLoaded()) {
            map.once("style.load", apply);
            return;
          }
          const bbox: [number, number, number, number] = [
            selectedArea.min_lng,
            selectedArea.min_lat,
            selectedArea.max_lng,
            selectedArea.max_lat,
          ];
          const url = `/api/monitor/areas/${selectedArea.id}/imagery?date=${body.date}`;
          const source = map.getSource(SRC.imagery) as maplibregl.ImageSource | undefined;
          if (source) source.updateImage({ url, coordinates: imageCoords(bbox) });
          else map.addSource(SRC.imagery, { type: "image", url, coordinates: imageCoords(bbox) });
          if (!map.getLayer(LAYER.imagery)) {
            map.addLayer(
              {
                id: LAYER.imagery,
                type: "raster",
                source: SRC.imagery,
                paint: { "raster-opacity": imageryOpacity },
              },
              map.getLayer(LAYER.eventsFill) ? LAYER.eventsFill : undefined,
            );
          }
          map.setLayoutProperty(LAYER.imagery, "visibility", "visible");
          map.setPaintProperty(LAYER.imagery, "raster-opacity", imageryOpacity);
          map.fitBounds(
            [
              [bbox[0], bbox[1]],
              [bbox[2], bbox[3]],
            ],
            { padding: 40, maxZoom: 14, duration: 450 },
      );
      (map.getSource(SRC.nativeClusters) as maplibregl.GeoJSONSource | undefined)?.setData(
        eventPoints(events),
      );
    };
        apply();
      } catch (error) {
        if (!cancelled) {
          setImageryMeta({
            loading: false,
            error: error instanceof Error ? error.message : "Could not load the imagery.",
            date: null,
            cloud: null,
          });
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [imageryOn, selectedArea, imageryOpacity]);

  // Selected event: fly + highlight.
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !map.isStyleLoaded()) return;
    const event = events.find((row) => row.id === selectedEventId);
    const bbox = event ? bboxOfGeometry(event.geometry) : null;
    (map.getSource(SRC.highlight) as maplibregl.GeoJSONSource | undefined)?.setData(
      fc(event && bbox ? [{ type: "Feature", properties: {}, geometry: event.geometry }] : []),
    );
    if (!bbox) return;
    map.fitBounds(
      [
        [bbox[0], bbox[1]],
        [bbox[2], bbox[3]],
      ],
      { padding: 90, maxZoom: 16, duration: 600 },
    );
  }, [selectedEventId, events]);

  const fitAll = () => {
    const map = mapRef.current;
    if (!map) return;
    const b = boundsForAreas(visible);
    const bounds = new maplibregl.LngLatBounds();
    if (b) bounds.extend([b[0], b[1]]).extend([b[2], b[3]]);
    for (const event of events) {
      const bb = bboxOfGeometry(event.geometry);
      if (bb) bounds.extend([bb[0], bb[1]]).extend([bb[2], bb[3]]);
    }
    if (!bounds.isEmpty()) map.fitBounds(bounds, { padding: 36, maxZoom: 12, duration: 450 });
  };

  const fitSelectedArea = () => {
    const map = mapRef.current;
    if (!map || !selectedArea) return;
    map.fitBounds(
      [
        [selectedArea.min_lng, selectedArea.min_lat],
        [selectedArea.max_lng, selectedArea.max_lat],
      ],
      { padding: 40, maxZoom: 14, duration: 450 },
    );
  };

  return (
    <div className="relative h-full min-h-[300px] w-full overflow-hidden rounded border border-border">
      <div ref={containerRef} className="absolute inset-0" />
      <div className="absolute left-2 top-2 z-10 flex flex-col gap-1 rounded border border-border bg-surface/95 p-1.5 text-[10px] text-text shadow-sm">
        <div className="flex gap-1">
          {(["map", "satellite"] as const).map((item) => (
            <button
              key={item}
              type="button"
              onClick={() => setBasemap(item)}
              className={cn(
                "rounded px-1.5 py-0.5 capitalize",
                basemap === item ? "bg-accent-soft text-accent" : "text-muted hover:text-text",
              )}
            >
              {item}
            </button>
          ))}
        </div>
        <label
          className="flex items-center gap-1 text-muted"
          title={selectedArea ? undefined : "Select one watch area first"}
        >
          <input
            type="checkbox"
            checked={imageryOn}
            disabled={!selectedArea || imageryMeta.loading}
            onChange={(e) => setImageryOn(e.target.checked)}
          />
          Latest Sentinel-2
        </label>
        {imageryMeta.loading && <span className="text-muted">Loading imagery…</span>}
        {imageryMeta.error && <span className="max-w-[10rem] text-danger">{imageryMeta.error}</span>}
        {imageryMeta.date && (
          <span className="text-muted">
            True colour, {imageryMeta.date}
            {imageryMeta.cloud !== null ? `, cloud ${imageryMeta.cloud}%` : ""}
          </span>
        )}
        {imageryOn && selectedArea && imageryMeta.date && (
          <input
            type="range"
            min={0}
            max={100}
            value={Math.round(imageryOpacity * 100)}
            onChange={(e) => setImageryOpacity(Number(e.target.value) / 100)}
            aria-label="Imagery opacity"
            className="h-3"
          />
        )}
        {onColorModeChange && (
          <label className="flex items-center gap-1 text-muted">
            Colour by
            <select
              value={colorMode}
              onChange={(e) => onColorModeChange(e.target.value as ColorMode)}
              className="h-5 rounded border border-border bg-surface px-1 text-[10px] text-text"
            >
              <option value="class">class</option>
              <option value="status">status</option>
              <option value="confidence">confidence</option>
            </select>
          </label>
        )}
        <button
          type="button"
          onClick={() => setLayersOpen((value) => !value)}
          className="rounded px-1.5 py-0.5 text-left text-muted underline"
          aria-expanded={layersOpen}
        >
          Layers
        </button>
        {layersOpen && (
          <div className="flex flex-col gap-0.5 rounded border border-border bg-surface p-1">
            <label className="flex items-center gap-1">
              <input type="checkbox" checked={showDistricts} onChange={(e) => setShowDistricts(e.target.checked)} />
              Districts
            </label>
            <label className="flex items-center gap-1">
              <input type="checkbox" checked={showTehsils} onChange={(e) => setShowTehsils(e.target.checked)} />
              Tehsils
            </label>
          </div>
        )}
        <div className="flex flex-wrap gap-1">
          <button type="button" onClick={fitAll} className="rounded px-1.5 py-0.5 text-accent underline">
            Zoom to all events
          </button>
          <button
            type="button"
            onClick={fitSelectedArea}
            disabled={!selectedArea}
            className="rounded px-1.5 py-0.5 text-accent underline disabled:text-muted"
          >
            Zoom to selected area
          </button>
        </div>
        {selectedArea && onCompareDates && (
          <button
            type="button"
            onClick={onCompareDates}
            className="rounded px-1.5 py-0.5 text-left text-accent underline"
          >
            Swipe (Before | After)
          </button>
        )}
      </div>
      <div className="absolute bottom-2 left-2 z-10 max-w-[15rem] rounded border border-border bg-surface/95 px-2 py-1 text-[10px] text-text shadow-sm">
        <button
          type="button"
          onClick={() => setLegendOpen((value) => !value)}
          aria-expanded={legendOpen}
          className="flex w-full items-center justify-between gap-2 text-left"
        >
          <span>Colour by {colorMode}</span>
          <span className="text-muted">{legendOpen ? "Hide" : "Show"}</span>
        </button>
        {legendOpen && (
          <>
            <div className="mt-0.5 flex flex-wrap gap-x-2 gap-y-0.5">
              {legendFor(colorMode).map((item) => (
                <span key={item.label} className="inline-flex items-center gap-1">
                  <span className="inline-block h-2 w-2 rounded-sm" style={{ backgroundColor: item.color }} />
                  {item.label}
                </span>
              ))}
            </div>
            <p className="mt-0.5 text-[9px] text-muted">
              Outlines: confirmed thick · field check dotted · false positive dashed · resolved faded.
            </p>
          </>
        )}
      </div>
    </div>
  );
}

function safeAddLayer(map: MapLibreMap, spec: maplibregl.LayerSpecification): void {
  try {
    map.addLayer(spec);
  } catch (error) {
    console.warn("[monitor:map] layer skipped", (error as Error).message);
  }
}

function firstSymbolId(map: MapLibreMap): string | undefined {
  return (map.getStyle().layers ?? []).find((layer) => layer.type === "symbol")?.id;
}
