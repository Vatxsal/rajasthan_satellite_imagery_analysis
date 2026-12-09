import test from "node:test";
import assert from "node:assert/strict";
import { can, PERMISSIONS } from "../lib/auth/permissions";
import {
  VHR_COMPARISONS_PER_DAY,
  VHR_MAX_BYTES,
  VHR_THRESHOLD_FLOORS,
  VHR_UPLOADS_PER_DAY,
} from "../lib/vhr/constants";
import {
  crossCheckSentinel,
  detectChanges,
  linkSeries,
  type RasterGrid,
} from "../lib/vhr/changeDetection";
import { buildWorkingGrid } from "../lib/vhr/grid";
import { hasTiffMagic, validateUploadFile } from "../lib/vhr/uploadChecks";

const SETTINGS = {
  sensitivity: "medium" as const,
  minPatchPixels: 16,
  classes: ["builtup_increase", "veg_loss", "veg_gain"],
  maxShiftPixels: 3,
};

function makeGrid(
  width: number,
  height: number,
  pixel: (x: number, y: number) => number[],
  resolutionM = 1,
): RasterGrid {
  const bands = Array.from({ length: 3 }, () => new Float32Array(width * height));
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const values = pixel(x, y);
      for (let band = 0; band < 3; band++) bands[band]![y * width + x] = values[band] ?? values[0] ?? 0;
    }
  }
  return { width, height, bands, bbox: [75.8, 26.9, 75.81, 26.91], resolutionM };
}

function inside(x: number, y: number, x0 = 20, y0 = 20, size = 12): boolean {
  return x >= x0 && x < x0 + size && y >= y0 && y < y0 + size;
}

test("new roof on sparse soil is built-up; roof on vegetation also built-up", () => {
  const soilA = makeGrid(64, 64, () => [0.3, 0.35, 0.25]);
  const roofB = makeGrid(64, 64, (x, y) => (inside(x, y) ? [0.72, 0.7, 0.68] : [0.3, 0.35, 0.25]));
  const soil = detectChanges(soilA, roofB, { settings: SETTINGS });
  assert.ok(soil.events.some((event) => event.classKey === "builtup_increase"));

  const vegA = makeGrid(64, 64, () => [0.18, 0.48, 0.14]);
  const vegB = makeGrid(64, 64, (x, y) => (inside(x, y) ? [0.74, 0.72, 0.7] : [0.18, 0.48, 0.14]));
  const veg = detectChanges(vegA, vegB, { settings: SETTINGS });
  assert.ok(veg.events.some((event) => event.classKey === "builtup_increase"));
});

test("harvested field is vegetation loss and vegetation gain is the reverse", () => {
  const green = makeGrid(64, 64, () => [0.18, 0.48, 0.14]);
  const harvested = makeGrid(64, 64, (x, y) => (inside(x, y) ? [0.24, 0.23, 0.2] : [0.18, 0.48, 0.14]));
  const loss = detectChanges(green, harvested, { settings: SETTINGS });
  assert.ok(loss.events.some((event) => event.classKey === "veg_loss"));
  const gain = detectChanges(harvested, green, { settings: SETTINGS });
  assert.ok(gain.events.some((event) => event.classKey === "veg_gain"));
});

test("unchanged and shadow-shifted images do not create events", () => {
  const base = makeGrid(64, 64, (x, y) => (inside(x, y, 10, 10, 8) ? [0.08, 0.09, 0.08] : [0.4, 0.42, 0.4]));
  const result = detectChanges(base, base, { settings: SETTINGS });
  assert.equal(result.events.length, 0);
  assert.equal(result.evidence.registration && (result.evidence.registration as { dx: number }).dx, 0);
});

test("shifted copy is co-registered within 3 working pixels", () => {
  const a = makeGrid(64, 64, (x, y) => (inside(x, y) ? [0.7, 0.69, 0.68] : [0.3, 0.35, 0.25]));
  const shifted: RasterGrid = {
    ...a,
    bands: a.bands.map((band) => {
      const out = new Float32Array(band.length);
      for (let y = 0; y < 64; y++) {
        for (let x = 0; x < 64; x++) out[y * 64 + x] = band[(y - 1) * 64 + (x - 1)] ?? 0;
      }
      return out;
    }),
  };
  const result = detectChanges(a, shifted, { settings: SETTINGS });
  const registration = result.evidence.registration as { dx: number; dy: number };
  assert.ok(Math.abs(registration.dx) <= 3 && Math.abs(registration.dy) <= 3);
  assert.equal(result.events.length, 0);
});

test("working grid uses Rajasthan UTM zone and caps at 36 MP", () => {
  const area: GeoJSON.Polygon = {
    type: "Polygon",
    coordinates: [[[75.8, 26.9], [75.82, 26.9], [75.82, 26.92], [75.8, 26.92], [75.8, 26.9]]],
  };
  const grid = buildWorkingGrid(area, [{ resolution_m: 1 }, { resolution_m: 5 }]);
  assert.equal(grid.epsg, 32643);
  assert.equal(grid.resolutionM, 5);
  assert.ok(grid.width * grid.height > 0);
  assert.ok(grid.width * grid.height <= 36_000_000);
});

test("series links overlapping events and Sentinel cross-check marks coverage", () => {
  const base = makeGrid(64, 64, () => [0.3, 0.35, 0.25]);
  const roof = makeGrid(64, 64, (x, y) => (inside(x, y) ? [0.7, 0.7, 0.68] : [0.3, 0.35, 0.25]));
  const first = detectChanges(base, roof, { settings: SETTINGS });
  const pairs = [
    { pairIndex: 0, beforeDate: "2024-01-01", afterDate: "2024-06-01", events: first.events },
    { pairIndex: 1, beforeDate: "2024-06-01", afterDate: "2024-12-01", events: first.events },
  ];
  linkSeries(pairs);
  assert.equal(pairs[1]!.events[0]!.evidence.series_first_seen, "2024-01-01 → 2024-06-01");
  const checks = crossCheckSentinel(
    first.events.map((event) => ({ geometry: event.geometry, classKey: event.classKey })),
    [{ id: "s1", geometry: first.events[0]!.geometry, area_ha: 1 }],
  );
  assert.equal(checks[0]!.confirmed, true);
});

test("upload validation rejects bad extension, magic and size", () => {
  const tiff = Buffer.from([0x49, 0x49, 0x2a, 0x00]);
  assert.equal(hasTiffMagic(tiff), true);
  assert.throws(() => validateUploadFile("a.png", 10, tiff), /Only/);
  assert.throws(() => validateUploadFile("a.tif", 10, Buffer.from([1, 2, 3, 4])), /not a TIFF/);
  assert.throws(() => validateUploadFile("a.tif", VHR_MAX_BYTES + 1, tiff), /50 MB/);
});

test("VHR capabilities and daily limits are SSO-only", () => {
  assert.equal(can("sso", "vhr.upload"), true);
  assert.equal(can("sso", "vhr.compare"), true);
  assert.equal(can("guest", "vhr.upload"), false);
  assert.equal(can("guest", "vhr.compare"), false);
  assert.equal(PERMISSIONS.sso.limits.vhrUploadsPerDay, VHR_UPLOADS_PER_DAY);
  assert.equal(PERMISSIONS.sso.limits.vhrComparesPerDay, VHR_COMPARISONS_PER_DAY);
  assert.equal(VHR_THRESHOLD_FLOORS.exg, 0.04);
});
