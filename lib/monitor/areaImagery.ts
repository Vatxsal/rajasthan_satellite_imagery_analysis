/** Pure helpers for the watch-area imagery route. */

import { nativeLongSidePx } from "@/lib/analysis/grid";
import { PROCESS_MAX_OUTPUT_PX } from "@/lib/cdse/geometry";
import type { CatalogHit } from "@/lib/cdse/catalog";
import type { BBox } from "@/lib/data";

export const AREA_IMAGERY_MAX_CLOUD = 20;

/** Latest scene at or below 20% cloud (null when none). */
export function selectLatestClearScene(hits: readonly CatalogHit[]): CatalogHit | null {
  const clear = hits.filter((hit) => hit.cloudCover <= AREA_IMAGERY_MAX_CLOUD);
  if (clear.length === 0) return null;
  return clear.reduce((best, hit) => (hit.date > best.date ? hit : best));
}

/** Integer native-10 m output size, capped at the Process API limit. */
export function areaImagerySize(bbox: BBox): number {
  const native = Math.round(nativeLongSidePx(bbox));
  return Math.max(1, Math.min(PROCESS_MAX_OUTPUT_PX, Number.isFinite(native) ? native : 1024));
}
