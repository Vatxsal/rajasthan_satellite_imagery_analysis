import { fromArrayBuffer } from "geotiff";
import proj4 from "proj4";
import { PNG } from "pngjs";
import * as turf from "@turf/turf";
import { VhrValidationError, validateUploadFile } from "./uploadChecks";
export { sanitizeFileName, hasTiffMagic, validateUploadFile, VhrValidationError } from "./uploadChecks";

export interface VhrMetadata {
  crs: string;
  bbox: [number, number, number, number];
  width: number;
  height: number;
  bands: number;
  resolutionM: number;
  preview: Buffer;
}

proj4.defs("EPSG:32642", "+proj=utm +zone=42 +datum=WGS84 +units=m +no_defs");
proj4.defs("EPSG:32643", "+proj=utm +zone=43 +datum=WGS84 +units=m +no_defs");

function projFor(epsg: number): string | null {
  if (epsg === 4326) return "EPSG:4326";
  if (epsg === 3857) return "EPSG:3857";
  if (epsg === 32642 || epsg === 32643) return `EPSG:${epsg}`;
  const def = proj4.defs(`EPSG:${epsg}`);
  return def ? `EPSG:${epsg}` : null;
}

function toWgs84(bbox: number[], from: string): [number, number, number, number] {
  const corners: [number, number][] = [
    [bbox[0], bbox[1]],
    [bbox[2], bbox[1]],
    [bbox[2], bbox[3]],
    [bbox[0], bbox[3]],
  ];
  const out = corners.map(([x, y]) => proj4(from, "EPSG:4326", [x, y]) as [number, number]);
  const xs = out.map((c) => c[0]);
  const ys = out.map((c) => c[1]);
  return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
}

export async function readTiffMetadata(
  buffer: Buffer,
  areaGeometry: GeoJSON.Geometry,
): Promise<VhrMetadata> {
  validateUploadFile("upload.tif", buffer.byteLength, buffer.subarray(0, 4));
  let image;
  try {
    const tiff = await fromArrayBuffer(buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength) as ArrayBuffer);
    image = await tiff.getImage();
  } catch {
    throw new VhrValidationError("This TIFF could not be read. Save it as a standard GeoTIFF.");
  }
  let bbox: number[];
  try {
    bbox = image.getBoundingBox();
  } catch {
    throw new VhrValidationError("Not georeferenced — add a CRS and coordinates before uploading.");
  }
  if (!bbox || bbox.length !== 4 || bbox.some((v) => !Number.isFinite(v))) {
    throw new VhrValidationError("Not georeferenced — add a CRS and coordinates before uploading.");
  }
  const geoKeys = (image.getGeoKeys() ?? {}) as Record<string, number>;
  const epsg = Number(geoKeys.ProjectedCSTypeGeoKey ?? geoKeys.GeographicTypeGeoKey ?? 0);
  if (!epsg) throw new VhrValidationError("Not georeferenced — add a CRS and coordinates before uploading.");
  const crs = projFor(epsg);
  if (!crs) throw new VhrValidationError(`CRS EPSG:${epsg} is not supported. Use WGS84 or UTM 42N/43N.`);

  const width = image.getWidth();
  const height = image.getHeight();
  const wgs84 = toWgs84(bbox, crs);
  const imagePoly = turf.bboxPolygon(wgs84);
  let overlap = 0;
  try {
    const intersection = turf.intersect(turf.featureCollection([turf.feature(areaGeometry), imagePoly]) as never);
    overlap = intersection ? turf.area(intersection) : 0;
  } catch {
    overlap = 0;
  }
  const areaArea = turf.area(turf.feature(areaGeometry));
  if (!areaArea || overlap / areaArea < 0.5) {
    throw new VhrValidationError("Area not covered — at least 50% of the watch area must overlap the image.");
  }

  const nativeRes = Math.sqrt(Math.abs((bbox[2] - bbox[0]) * (bbox[3] - bbox[1])) / (width * height));
  const resolutionM =
    epsg === 4326 ? nativeRes * 111_320 : nativeRes;
  const rgb = await image.readRasters({ width: Math.min(width, 2048), height: Math.min(height, 2048), interleave: true });
  const bands = image.getSamplesPerPixel();
  const preview = buildPreview(rgb as ArrayLike<number>, Math.min(width, 2048), Math.min(height, 2048), bands);
  return {
    crs: `EPSG:${epsg}`,
    bbox: wgs84,
    width,
    height,
    bands,
    resolutionM,
    preview,
  };
}

function buildPreview(data: ArrayLike<number>, width: number, height: number, bands: number): Buffer {
  const png = new PNG({ width, height });
  const use = Math.min(3, Math.max(1, bands));
  const stride = Math.max(1, Math.floor((width * height) / 250_000));
  for (let i = 0; i < width * height; i++) {
    let r = 0;
    let g = 0;
    let b = 0;
    if (use === 1) {
      r = g = b = Number(data[i] ?? 0);
    } else {
      const base = i * bands;
      r = Number(data[base] ?? 0);
      g = Number(data[base + 1] ?? r);
      b = Number(data[base + 2] ?? r);
    }
    if (i % stride !== 0) {
      r = (r + g + b) / 3;
      g = r;
      b = r;
    }
    const scale = r > 1 || g > 1 || b > 1 ? 255 : 1;
    png.data[i * 4] = Math.max(0, Math.min(255, r * scale));
    png.data[i * 4 + 1] = Math.max(0, Math.min(255, g * scale));
    png.data[i * 4 + 2] = Math.max(0, Math.min(255, b * scale));
    png.data[i * 4 + 3] = 255;
  }
  return PNG.sync.write(png);
}
