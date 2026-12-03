/** Pure nearby-event clustering (union-find, 150 m centroid distance). */

import { convex, featureCollection, point } from "@turf/turf";
import { bboxFromGeometry } from "@/lib/cdse/geometry";
import { STATUS_SEVERITY } from "./style";
import type { ChangeEventRow } from "./types";

export const CLUSTER_DISTANCE_M = 150;

export interface EventCluster {
  id: string;
  eventIds: string[];
  count: number;
  totalHa: number;
  dominantClass: string;
  maxConfidence: number;
  maxTier: "high" | "medium" | "low" | null;
  severity: number;
  worstStatus: string;
  bbox: [number, number, number, number];
  centroid: [number, number];
  geometry: GeoJSON.Polygon;
}

function distanceM(a: [number, number], b: [number, number]): number {
  const rad = Math.PI / 180;
  const dLat = (b[1] - a[1]) * rad;
  const dLon = (b[0] - a[0]) * rad;
  const lat = ((a[1] + b[1]) / 2) * rad;
  const x = dLon * Math.cos(lat);
  const y = dLat;
  return Math.sqrt(x * x + y * y) * 6_371_000;
}

function bboxPolygon(bbox: [number, number, number, number]): GeoJSON.Polygon {
  const [west, south, east, north] = bbox;
  return {
    type: "Polygon",
    coordinates: [
      [
        [west, south],
        [east, south],
        [east, north],
        [west, north],
        [west, south],
      ],
    ],
  };
}

function clusterId(ids: string[]): string {
  let hash = 0x811c9dc5;
  const input = [...ids].sort().join("|");
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return `cl_${(hash >>> 0).toString(16).padStart(8, "0")}`;
}

const TIER_RANK = { high: 3, medium: 2, low: 1 } as const;

export function clusterEvents(
  events: readonly ChangeEventRow[],
  options: {
    distanceM?: number;
    minConfidence?: number;
    minAreaHa?: number;
  } = {},
): EventCluster[] {
  const distance = options.distanceM ?? CLUSTER_DISTANCE_M;
  const filtered = events.filter((event) => {
    if (event.centroid_lng === null || event.centroid_lat === null) return false;
    if (options.minConfidence !== undefined && (event.confidence ?? 0) < options.minConfidence) {
      return false;
    }
    if (options.minAreaHa !== undefined && (event.area_ha ?? 0) < options.minAreaHa) return false;
    return true;
  });
  if (filtered.length === 0) return [];

  const parent = filtered.map((_, index) => index);
  const find = (index: number): number => {
    let root = index;
    while (parent[root] !== root) root = parent[root];
    while (parent[index] !== index) {
      const next = parent[index];
      parent[index] = root;
      index = next;
    }
    return root;
  };
  const union = (a: number, b: number): void => {
    const rootA = find(a);
    const rootB = find(b);
    if (rootA !== rootB) parent[rootB] = rootA;
  };

  for (let i = 0; i < filtered.length; i += 1) {
    for (let j = i + 1; j < filtered.length; j += 1) {
      const a: [number, number] = [filtered[i].centroid_lng, filtered[i].centroid_lat];
      const b: [number, number] = [filtered[j].centroid_lng, filtered[j].centroid_lat];
      if (distanceM(a, b) <= distance) union(i, j);
    }
  }

  const groups = new Map<number, ChangeEventRow[]>();
  filtered.forEach((event, index) => {
    const root = find(index);
    const list = groups.get(root) ?? [];
    list.push(event);
    groups.set(root, list);
  });

  const clusters: EventCluster[] = [];
  for (const group of groups.values()) {
    const eventIds = group.map((event) => event.id).sort();
    let west = Infinity;
    let south = Infinity;
    let east = -Infinity;
    let north = -Infinity;
    let totalHa = 0;
    let maxConfidence = 0;
    let maxTier: EventCluster["maxTier"] = null;
    let severity = 0;
    let worstStatus = "new";
    const classHa = new Map<string, number>();
    const centroids: Array<[number, number]> = [];
    for (const event of group) {
      const bbox = bboxFromGeometry(event.geometry);
      if (bbox) {
        west = Math.min(west, bbox[0]);
        south = Math.min(south, bbox[1]);
        east = Math.max(east, bbox[2]);
        north = Math.max(north, bbox[3]);
      }
      const ha = event.area_ha ?? 0;
      totalHa += ha;
      classHa.set(event.class, (classHa.get(event.class) ?? 0) + ha);
      maxConfidence = Math.max(maxConfidence, event.confidence ?? 0);
      if (event.tier && (!maxTier || TIER_RANK[event.tier] > TIER_RANK[maxTier])) {
        maxTier = event.tier;
      }
      const eventSeverity =
        (STATUS_SEVERITY[event.status] ?? 0) * 10 + (event.tier ? TIER_RANK[event.tier] : 0);
      if (eventSeverity > severity) {
        severity = eventSeverity;
        worstStatus = event.status;
      }
      centroids.push([event.centroid_lng, event.centroid_lat]);
    }
    const bbox: [number, number, number, number] = [west, south, east, north];
    const centroid: [number, number] = [
      centroids.reduce((sum, c) => sum + c[0], 0) / centroids.length,
      centroids.reduce((sum, c) => sum + c[1], 0) / centroids.length,
    ];
    let geometry: GeoJSON.Polygon = bboxPolygon(bbox);
    if (centroids.length >= 3) {
      try {
        const hull = convex(
          featureCollection(centroids.map(([lng, lat]) => point([lng, lat]))),
        );
        if (hull?.geometry?.type === "Polygon") geometry = hull.geometry;
      } catch {
        geometry = bboxPolygon(bbox);
      }
    }
    let dominantClass = "builtup_increase";
    let dominantHa = -1;
    for (const [key, ha] of classHa) {
      if (ha > dominantHa) {
        dominantHa = ha;
        dominantClass = key;
      }
    }
    clusters.push({
      id: clusterId(eventIds),
      eventIds,
      count: group.length,
      totalHa: Math.round(totalHa * 100) / 100,
      dominantClass,
      maxConfidence,
      maxTier,
      severity,
      worstStatus,
      bbox,
      centroid,
      geometry,
    });
  }
  return clusters.sort((a, b) => b.severity - a.severity || b.totalHa - a.totalHa);
}
