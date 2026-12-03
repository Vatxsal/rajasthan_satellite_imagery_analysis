/** Pure map-view helpers (fit bounds, filter areas) for the monitoring map. */

import type { WatchArea } from "./types";

export type Bounds = [number, number, number, number];

export function boundsForAreas(areas: readonly WatchArea[]): Bounds | null {
  if (areas.length === 0) return null;
  let west = Infinity;
  let south = Infinity;
  let east = -Infinity;
  let north = -Infinity;
  for (const area of areas) {
    west = Math.min(west, area.min_lng);
    south = Math.min(south, area.min_lat);
    east = Math.max(east, area.max_lng);
    north = Math.max(north, area.max_lat);
  }
  if (!Number.isFinite(west)) return null;
  return [west, south, east, north];
}

export function visibleAreas(areas: readonly WatchArea[], areaFilter: string): WatchArea[] {
  return areaFilter ? areas.filter((area) => area.id === areaFilter) : [...areas];
}
