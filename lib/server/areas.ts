import { districtsFc, ilrsFc, resolveAreaId, tehsilsFc } from "@/lib/data/boundaries";
import type { AreaLevel, BBox } from "@/lib/data";
import { bboxFromGeometry } from "@/lib/cdse/geometry";
import { apiError } from "./api";

/**
 * Server-side area lookup shared by /api/scenes, /api/imagery and
 * /api/tiles. Boundaries come from data/admin (41 districts, 424 tehsils —
 * 313 with Census-2011 polygons; boundary-pending tehsils have no polygon and
 * therefore cannot be resolved as areas).
 *
 * Legacy Census-era ids (`d-jalor`, `t-ganganagar-anupgarh`) are mapped to
 * the current slug ids through lib/data/areaIds before lookup.
 */

export interface ResolvedArea {
  level: AreaLevel;
  id: string;
  name: string;
  districtId: string;
  geometry: GeoJSON.Polygon | GeoJSON.MultiPolygon;
  bbox: BBox;
}

/** Shown when a legacy id cannot be mapped onto the 2026 dataset. */
export const AREA_GONE_MESSAGE =
  "This area no longer exists in the current (2026) boundary dataset. " +
  "Pick a current district or tehsil, or draw an area with the Draw tool.";

/** 404 for an unknown/legacy area — names the removal when the id is legacy. */
export function areaLookupError(level: AreaLevel, areaId: string): Error {
  const legacyShape = /^[dt]-/.test(String(areaId ?? ""));
  return apiError(
    404,
    legacyShape ? "AREA_REMOVED" : "AREA_NOT_FOUND",
    legacyShape
      ? AREA_GONE_MESSAGE
      : "Unknown area. Pick a district or tehsil from the list, or draw an area with the Draw tool.",
  );
}

export function resolveArea(level: AreaLevel, areaId: string): ResolvedArea | null {
  if (level === "ilr") {
    const feature = ilrsFc.features.find((f) => f.properties?.id === areaId);
    if (!feature) return null;
    const geometry = feature.geometry as GeoJSON.Polygon;
    const bbox = bboxFromGeometry(geometry);
    if (!bbox) return null;
    return {
      level,
      id: areaId,
      name: String(feature.properties?.name ?? areaId),
      districtId: String(feature.properties?.districtId ?? ""),
      geometry,
      bbox,
    };
  }
  if (level === "tehsil") {
    const tehsilId = resolveAreaId("tehsil", areaId);
    if (!tehsilId) return null;
    const feature = tehsilsFc.features.find((f) => f.properties?.id === tehsilId);
    if (!feature || !feature.geometry) return null;
    const geometry = feature.geometry as GeoJSON.Polygon;
    const bbox = bboxFromGeometry(geometry);
    if (!bbox) return null;
    return {
      level,
      id: tehsilId,
      name: String(feature.properties?.name ?? tehsilId),
      districtId: String(feature.properties?.district_id ?? feature.properties?.districtId ?? ""),
      geometry,
      bbox,
    };
  }
  const districtId = resolveAreaId("district", areaId);
  if (!districtId) return null;
  const feature = districtsFc.features.find((f) => f.properties?.id === districtId);
  if (!feature || !feature.geometry) return null;
  const geometry = feature.geometry as GeoJSON.Polygon | GeoJSON.MultiPolygon;
  const bbox = bboxFromGeometry(geometry);
  if (!bbox) return null;
  return {
    level: "district",
    id: districtId,
    name: String(feature.properties?.name ?? districtId),
    districtId,
    geometry,
    bbox,
  };
}
