import { fromArrayBuffer } from "geotiff";
import proj4 from "proj4";
import { type WorkingGrid } from "./grid";
import type { RasterGrid } from "./changeDetection";
import type { VhrImageRow } from "./types";

export { buildWorkingGrid, type WorkingGrid } from "./grid";

export async function readGrid(
  buffer: Buffer,
  row: VhrImageRow,
  grid: WorkingGrid,
): Promise<RasterGrid> {
  const tiff = await fromArrayBuffer(
    buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength) as ArrayBuffer,
  );
  const image = await tiff.getImage();
  const nativeBbox = image.getBoundingBox();
  const origin = image.getOrigin();
  const resolution = image.getResolution();
  if (!origin || !resolution || resolution[0] === 0 || resolution[1] === 0) {
    throw new Error("Not georeferenced — image has no usable geotransform.");
  }
  const nativeCrs = row.crs ?? "EPSG:4326";
  const corners: [number, number][] = [
    [grid.bbox[0], grid.bbox[1]],
    [grid.bbox[2], grid.bbox[1]],
    [grid.bbox[2], grid.bbox[3]],
    [grid.bbox[0], grid.bbox[3]],
  ];
  const nativeCorners = corners.map(
    (corner) => proj4("EPSG:4326", nativeCrs, corner) as [number, number],
  );
  const px = nativeCorners.map(
    (corner) => (corner[0] - origin[0]) / resolution[0]!,
  );
  const py = nativeCorners.map(
    (corner) => (origin[1]! - corner[1]) / Math.abs(resolution[1]!),
  );
  const x0 = Math.max(0, Math.floor(Math.min(...px)));
  const x1 = Math.min(image.getWidth(), Math.ceil(Math.max(...px)));
  const y0 = Math.max(0, Math.floor(Math.min(...py)));
  const y1 = Math.min(image.getHeight(), Math.ceil(Math.max(...py)));
  const window: [number, number, number, number] = [x0, y0, Math.max(x0 + 1, x1), Math.max(y0 + 1, y1)];
  const bands = image.getSamplesPerPixel();
  const raw = (await image.readRasters({ window, interleave: true })) as ArrayLike<number>;
  const sourceWidth = window[2] - window[0];
  const out = Array.from({ length: Math.min(4, bands) }, () => new Float32Array(grid.width * grid.height));
  const toNative: [number, number][] = [];
  const from = `EPSG:${grid.epsg}`;
  for (let y = 0; y < grid.height; y++) {
    for (let x = 0; x < grid.width; x++) {
      const ux = grid.bbox[0] + ((x + 0.5) / grid.width) * (grid.bbox[2] - grid.bbox[0]);
      const uy = grid.bbox[1] + ((y + 0.5) / grid.height) * (grid.bbox[3] - grid.bbox[1]);
      const lngLat = proj4(from, "EPSG:4326", [ux, uy]) as [number, number];
      const native = proj4("EPSG:4326", nativeCrs, lngLat) as [number, number];
      toNative.push(native);
    }
  }
  for (let i = 0; i < grid.width * grid.height; i++) {
    const native = toNative[i]!;
    const sx = Math.floor((native[0] - origin[0]) / resolution[0]!);
    const sy = Math.floor((origin[1]! - native[1]) / Math.abs(resolution[1]!));
    if (sx < window[0] || sx >= window[2] || sy < window[1] || sy >= window[3]) continue;
    const local = (sy - window[1]) * sourceWidth + (sx - window[0]);
    for (let band = 0; band < out.length; band++) {
      const value = Number(raw[local * bands + band] ?? 0);
      out[band]![i] = value > 1 ? value / (value > 255 ? 65535 : 255) : value;
    }
  }
  return {
    width: grid.width,
    height: grid.height,
    bands: out,
    bbox: [nativeBbox[0], nativeBbox[1], nativeBbox[2], nativeBbox[3]],
    resolutionM: grid.resolutionM,
  };
}
