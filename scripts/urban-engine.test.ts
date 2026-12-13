import test from "node:test";
import assert from "node:assert/strict";
import { runUrbanEngine, type UrbanBands } from "../lib/analysis/urban/engine";

function bands(width: number, fill: (i: number) => number[]): UrbanBands {
  const out = {
    b02: new Float32Array(width * width), b03: new Float32Array(width * width), b04: new Float32Array(width * width),
    b08: new Float32Array(width * width), b11: new Float32Array(width * width), b12: new Float32Array(width * width),
  };
  for (let i = 0; i < width * width; i++) {
    const [b2, b3, b4, b8, b11, b12] = fill(i);
    out.b02[i] = b2!; out.b03[i] = b3!; out.b04[i] = b4!; out.b08[i] = b8!; out.b11[i] = b11!; out.b12[i] = b12!;
  }
  return out;
}

test("new roof on bare soil becomes a construction patch", () => {
  const clean = new Uint8Array(40 * 40);
  const a = bands(40, () => [0.15, 0.2, 0.2, 0.5, 0.2, 0.2]);
  const b = bands(40, (i) => {
    const x = i % 40, y = Math.floor(i / 40);
    return x > 15 && x < 25 && y > 15 && y < 25 ? [0.42, 0.45, 0.42, 0.3, 0.55, 0.6] : [0.15, 0.2, 0.2, 0.5, 0.2, 0.2];
  });
  const result = runUrbanEngine({ a, b, sclA: clean, sclB: clean, width: 40, height: 40, minPatchPx: 20 });
  assert.ok(result.patches.length >= 1);
  assert.equal(result.patches[0]!.subLabel, "new built surface");
});

test("receding water and still-vegetated checks are excluded", () => {
  const clean = new Uint8Array(20 * 20);
  const waterA = bands(20, () => [0.1, 0.2, 0.12, 0.1, 0.1, 0.08]);
  const waterB = bands(20, () => [0.3, 0.32, 0.3, 0.25, 0.35, 0.3]);
  const result = runUrbanEngine({ a: waterA, b: waterB, sclA: clean, sclB: clean, width: 20, height: 20, minPatchPx: 4 });
  assert.equal(result.patches.length, 0);
});

test("cloud/shadow masks are dilated and reduce valid %", () => {
  const scl = new Uint8Array(20 * 20);
  scl[10 * 20 + 10] = 9;
  const a = bands(20, () => [0.25, 0.25, 0.25, 0.3, 0.3, 0.3]);
  const result = runUrbanEngine({ a, b: a, sclA: scl, sclB: scl, width: 20, height: 20 });
  assert.ok(result.validPct < 100);
});
