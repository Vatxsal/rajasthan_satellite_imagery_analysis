export type VhrImageStatus = "uploaded" | "validated" | "failed";

export interface VhrImageRow {
  id: string;
  area_id: string;
  name: string;
  sensor: string | null;
  acquired_at: string;
  resolution_m: number | null;
  band_order: string | null;
  crs: string | null;
  min_lng: number | null;
  min_lat: number | null;
  max_lng: number | null;
  max_lat: number | null;
  width_px: number | null;
  height_px: number | null;
  size_bytes: number | null;
  storage_path: string;
  preview_path: string | null;
  status: VhrImageStatus;
  error: string | null;
  license_note: string | null;
  uploaded_by: string | null;
  created_at: string;
}

export interface VhrComparisonRow {
  id: string;
  area_id: string;
  image_a: string;
  image_b: string;
  status: "running" | "succeeded" | "failed";
  stage: string | null;
  settings: Record<string, unknown> | null;
  stats: Record<string, unknown> | null;
  events_found: number;
  error: string | null;
  created_by: string | null;
  created_at: string;
  finished_at: string | null;
}

export interface VhrEventRow {
  id: string;
  area_id: string;
  class: string;
  sub_label: string | null;
  geometry: GeoJSON.Geometry;
  centroid_lng: number;
  centroid_lat: number;
  area_ha: number | null;
  confidence: number | null;
  tier: string | null;
  evidence: Record<string, unknown> | null;
  source: "vhr";
  comparison_id: string | null;
  first_date: string | null;
  last_date: string | null;
  created_at: string;
}

/** XYZ bounding box: [minLng, minLat, maxLng, maxLat] (EPSG:4326). */
export type VhrBBox = [number, number, number, number];

export interface VhrScene {
  id: string;
  sensor: string;
  acquiredAt: string;
  resolutionM: number;
  minZoom: number;
  maxZoom: number;
  bbox: VhrBBox;
  bands: string[];
  licenseNote: string;
}

export interface VhrScenesResponse {
  scenes: VhrScene[];
}
