import proj4 from "proj4";
import * as turf from "@turf/turf";
import { VHR_BUFFER_M, VHR_MAX_MEGAPIXELS } from "./constants";
import type { VhrImageRow } from "./types";

export interface WorkingGrid {
  width: number;
  height: number;
  resolutionM: number;
  bbox: [number, number, number, number];
  epsg: number;
  coarsened: boolean;
}

export function epsgForCentroid(lng: number): number {
  const zone = Math.floor((lng + 180) / 6) + 1;
  return zone === 42 ? 32642 : 32643;
}

export function buildWorkingGrid(
  areaGeometry: GeoJSON.Geometry,
  images: Pick<VhrImageRow, "resolution_m">[],
): WorkingGrid {
  const centroid = turf.centroid(turf.feature(areaGeometry));
  const lng = centroid.geometry.coordinates[0] ?? 75;
  const epsg = epsgForCentroid(lng);
  const from = `EPSG:${epsg}`;
  const areaBox = turf.bbox(areaGeometry) as [number, number, number, number];
  const corners: [number, number][] = [
    [areaBox[0], areaBox[1]],
    [areaBox[2], areaBox[1]],
    [areaBox[2], areaBox[3]],
    [areaBox[0], areaBox[3]],
  ];
  const projected = corners.map((corner) => proj4("EPSG:4326", from, corner) as [number, number]);
  const xs = projected.map((point) => point[0]);
  const ys = projected.map((point) => point[1]);
  const minX = Math.min(...xs) - VHR_BUFFER_M;
  const maxX = Math.max(...xs) + VHR_BUFFER_M;
  const minY = Math.min(...ys) - VHR_BUFFER_M;
  const maxY = Math.max(...ys) + VHR_BUFFER_M;
  let resolutionM = Math.max(0.1, ...images.map((image) => Number(image.resolution_m ?? 0) || 0.1));
  let width = Math.ceil((maxX - minX) / resolutionM);
  let height = Math.ceil((maxY - minY) / resolutionM);
  let coarsened = false;
  if (width * height > VHR_MAX_MEGAPIXELS) {
    const factor = Math.sqrt((width * height) / VHR_MAX_MEGAPIXELS);
    resolutionM *= factor;
    width = Math.ceil((maxX - minX) / resolutionM);
    height = Math.ceil((maxY - minY) / resolutionM);
    coarsened = true;
  }
  const sw = proj4(from, "EPSG:4326", [minX, minY]) as [number, number];
  const ne = proj4(from, "EPSG:4326", [maxX, maxY]) as [number, number];
  return {
    width,
    height,
    resolutionM,
    bbox: [sw[0], sw[1], ne[0], ne[1]],
    epsg,
    coarsened,
  };
}
