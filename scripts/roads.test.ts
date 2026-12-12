import test from "node:test";
import assert from "node:assert/strict";
import { detectRoadCandidates } from "../lib/analysis/roads";

function mask(width: number, height: number, fill: (x: number, y: number) => boolean): Uint8Array {
  const out = new Uint8Array(width * height);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) out[y * width + x] = fill(x, y) ? 1 : 0;
  return out;
}

const bbox: [number, number, number, number] = [75.8, 26.9, 75.82, 26.92];

function detect(m: Uint8Array, width = 100, height = 100) {
  return detectRoadCandidates(
    { width, height, changeMask: m, deltaBrightness: null, deltaBsi: null, pixelSizeM: 10, bbox },
    "balanced",
  );
}

test("straight new road corridor is detected instead of a rectangular plot", () => {
  const road = mask(100, 100, (x, y) => x >= 48 && x <= 50 && y >= 10 && y <= 89);
  const roads = detect(road);
  assert.ok(roads.length >= 1);
  assert.ok(roads[0]!.lengthM >= 250);
  const plot = mask(100, 100, (x, y) => x >= 30 && x <= 70 && y >= 30 && y <= 70);
  assert.equal(detect(plot).length, 0);
});

test("diagonal road and a 1-pixel gap are detected", () => {
  const diagonal = mask(100, 100, (x, y) => Math.abs(x - y) <= 1 && x > 10 && x < 90);
  assert.ok(detect(diagonal).length >= 1);
  const gap = mask(100, 100, (x, y) => x >= 48 && x <= 50 && y > 10 && y < 90 && y !== 50);
  assert.ok(detect(gap).length >= 1);
});

test("curved track, field patch and sparse noise are not straight road candidates", () => {
  const curve = mask(100, 100, (x, y) => (y < 35 && Math.abs(x - 20) <= 1) || (x > 20 && x < 80 && Math.abs(y - 35) <= 1));
  assert.equal(detect(curve, 100, 100).length, 0);
  const fieldEdge = mask(100, 100, (x, y) => (y === 40 || x === 40) && x > 5 && x < 95 && y > 5 && y < 95);
  assert.ok(detect(fieldEdge).length === 0 || detect(fieldEdge)[0]!.straightness < 0.6);
  const noise = mask(100, 100, (x, y) => (x * 7 + y * 13) % 97 < 2);
  assert.equal(detect(noise).length, 0);
});

test("OSM context marks widening and excludes canals", () => {
  const road = mask(100, 100, (x, y) => x >= 48 && x <= 50 && y >= 10 && y <= 89);
  const corridor = detect(road)[0]!;
  assert.ok(corridor);
  const roadLine: GeoJSON.LineString = {
    type: "LineString",
    coordinates: [corridor.centerline.coordinates[0]!, corridor.centerline.coordinates[1]!],
  };
  const widened = detectRoadCandidates(
    { width: 100, height: 100, changeMask: road, deltaBrightness: null, deltaBsi: null, pixelSizeM: 10, bbox },
    "balanced",
    { roads: [roadLine], waterRails: [] },
  );
  assert.equal(widened[0]!.context, "widening");
  const canal = detectRoadCandidates(
    { width: 100, height: 100, changeMask: road, deltaBrightness: null, deltaBsi: null, pixelSizeM: 10, bbox },
    "balanced",
    { roads: [], waterRails: [roadLine] },
  );
  assert.equal(canal.length, 0);
});
