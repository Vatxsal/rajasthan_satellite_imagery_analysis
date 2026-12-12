import "./alias-hook";

import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  URBAN_SIGNATURE_DEFAULTS,
  median,
  patchSignatureMetrics,
  scoreUrbanSignature,
  type SignatureInput,
} from "../lib/analysis/urbanSignature";
import {
  changedDetectionKeys,
  isCustomDetection,
  presetDetectionSettings,
  resolveDetectionSettings,
} from "../lib/monitor/detectionSettings";

const read = (...parts: string[]) => readFileSync(join(process.cwd(), ...parts), "utf8");

function input(overrides: Partial<SignatureInput> = {}): SignatureInput {
  return {
    dNdvi: -0.1,
    dNdbi: 0.15,
    dBsi: 0.1,
    brightnessPct: 20,
    greynessDelta: 0.05,
    mndwiAfter: -0.2,
    radarDb: 3,
    patchHa: 0.4,
    patchPixels: 400,
    compactness: 0.6,
    rectangularity: 0.8,
    seenCount: 1,
    croplandSeason: false,
    shadow: false,
    edge: false,
    ...overrides,
  };
}

test("urban signature: new roof on bare soil scores high and labels built surface", () => {
  const result = scoreUrbanSignature(
    input({ dNdbi: 0.22, dNdvi: -0.05, brightnessPct: 35, greynessDelta: 0.08 }),
  );
  assert.ok(result.score >= 60, `score ${result.score}`);
  assert.ok(["likely new built surface", "possible new construction"].includes(result.subLabel));
  assert.equal(result.factors.find((factor) => factor.key === "ndbiRise")?.active, true);
});

test("urban signature: new roof replacing vegetation scores high", () => {
  const result = scoreUrbanSignature(
    input({ dNdvi: -0.3, dNdbi: 0.18, brightnessPct: 25, radarDb: 4, seenCount: 2 }),
  );
  assert.ok(result.score >= 70, `score ${result.score}`);
  assert.equal(result.subLabel, "likely new built surface");
});

test("urban signature: harvested cropland is labelled seasonal with a penalty", () => {
  const result = scoreUrbanSignature(
    input({ dNdvi: -0.22, dNdbi: 0.05, brightnessPct: 8, croplandSeason: true, radarDb: null }),
  );
  assert.equal(result.subLabel, "likely seasonal crop change");
  assert.ok(result.penaltiesTotal >= URBAN_SIGNATURE_DEFAULTS.penalties.croplandSeason);
});

test("urban signature: ploughed bare field, shallow water and shadow behave", () => {
  const ploughed = scoreUrbanSignature(
    input({ dNdvi: -0.3, dNdbi: 0.05, brightnessPct: 45, radarDb: null, seenCount: 2 }),
  );
  assert.ok(ploughed.factors.find((factor) => factor.key === "radar")?.active === false);
  assert.ok(ploughed.score > 0, "missing radar redistributes rather than zeroing");
  const water = scoreUrbanSignature(input({ mndwiAfter: 0.25 }));
  assert.ok(water.penaltiesTotal >= URBAN_SIGNATURE_DEFAULTS.penalties.waterAfter);
  const clear = scoreUrbanSignature(input({ shadow: false }));
  const shadow = scoreUrbanSignature(input({ shadow: true }));
  assert.ok(shadow.score <= clear.score - URBAN_SIGNATURE_DEFAULTS.penalties.shadow);
});

test("patch metrics: per-patch medians from reflectance", () => {
  const before = {
    b02: new Float32Array([0.1, 0.1]),
    b03: new Float32Array([0.15, 0.15]),
    b04: new Float32Array([0.2, 0.2]),
    b08: new Float32Array([0.35, 0.35]),
    b11: new Float32Array([0.3, 0.3]),
  };
  const after = {
    b02: new Float32Array([0.2, 0.2]),
    b03: new Float32Array([0.25, 0.25]),
    b04: new Float32Array([0.3, 0.3]),
    b08: new Float32Array([0.3, 0.3]),
    b11: new Float32Array([0.45, 0.45]),
  };
  const metrics = patchSignatureMetrics({
    before,
    after,
    pixels: [0, 1],
    patchHa: 0.2,
    compactness: 0.6,
    rectangularity: 0.8,
    radarDb: 3,
    seenCount: 1,
    croplandSeason: false,
    shadow: false,
    edge: false,
  });
  assert.ok(metrics.dNdbi > 0);
  assert.ok(metrics.dNdvi < 0);
  assert.ok(metrics.brightnessPct > 0);
  assert.equal(median([1, 3, 2]), 2);
});

test("detection settings: defaults, presets, clamps and custom diff", () => {
  const defaults = resolveDetectionSettings({});
  assert.equal(defaults.maxCloud, 20);
  assert.equal(defaults.minValidPct, 70);
  assert.equal(isCustomDetection(defaults), false);
  const conservative = presetDetectionSettings("conservative");
  assert.ok(conservative.minConfidence > 0);
  assert.ok(changedDetectionKeys(conservative).length > 0);
  assert.equal(resolveDetectionSettings({ maxCloud: 999 }).maxCloud, 20);
  const custom = resolveDetectionSettings({ minConfidence: 60, maxCloud: 30 });
  assert.ok(isCustomDetection(custom));
  assert.ok(changedDetectionKeys(custom).includes("minConfidence"));
});

test("UI/API expose Why flagged, detection settings and dry-run preview", () => {
  const drawer = read("components", "monitoring", "EventDrawer.tsx");
  assert.match(drawer, /Why flagged/);
  assert.match(drawer, /not a building footprint or a/);
  assert.match(drawer, /Spectral evidence score/);
  const dashboard = read("components", "monitoring", "MonitoringDashboard.tsx");
  assert.match(dashboard, /Advanced detection settings/);
  assert.match(dashboard, /Preview with these settings/);
  assert.match(dashboard, /Custom detection settings/);
  const preview = read(
    "app",
    "api",
    "monitor",
    "areas",
    "[id]",
    "preview-settings",
    "route.ts",
  );
  assert.match(preview, /dryRun: true/);
  assert.match(preview, /monitor\.manage/);
  const batch = read("lib", "monitor", "eventsBatch.ts");
  assert.match(batch, /candidate\.signature/);
});
