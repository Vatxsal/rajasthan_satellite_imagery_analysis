import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { urbanEvalscript } from "../lib/analysis/urban/evalscript";
import { estimateAnalysisPu } from "../lib/analysis/pu";

test("urban Process request uses UINT16, SCL/dataMask and conditional B12", () => {
  const withSwir = urbanEvalscript(true);
  const noSwir = urbanEvalscript(false);
  for (const band of ["B02", "B03", "B04", "B08", "B11", "SCL", "dataMask"]) {
    assert.match(withSwir, new RegExp(band));
  }
  assert.match(withSwir, /B12/);
  assert.doesNotMatch(noSwir, /B12/);
  assert.match(withSwir, /UINT16/);
  assert.match(withSwir, /bands: 8/);
  assert.match(noSwir, /bands: 7/);
});

test("urban analyze route keeps run dates, limits and only urban classes", () => {
  const route = readFileSync(join(process.cwd(), "app", "api", "urban", "analyze", "route.ts"), "utf8");
  assert.match(route, /date_a: input\.dateA/);
  assert.match(route, /date_b: input\.dateB/);
  assert.match(route, /classKey: "builtup_increase"/);
  assert.match(route, /classKey: "road_candidate"/);
  assert.doesNotMatch(route, /veg_loss|veg_gain|water_gain|water_loss/);
  assert.match(route, /acquireLease/);
  assert.match(route, /URBAN_MAX_AREA_KM2/);
  assert.match(route, /mosaickingOrder: "simple"/);
  assert.match(route, /runUrbanEngine/);
  assert.match(route, /detectRoadCandidates/);
});

test("urban PU formula grows with output pixels and stays below 120 for 625 km2", () => {
  const pu100 = estimateAnalysisPu({ width: 1000, height: 1000, inputBands: 7, float: false, samples: 1 });
  const pu300 = estimateAnalysisPu({ width: 1732, height: 1732, inputBands: 7, float: false, samples: 1 });
  const pu625 = estimateAnalysisPu({ width: 2500, height: 2500, inputBands: 7, float: false, samples: 1 });
  assert.ok(pu100 < pu300 && pu300 < pu625);
  assert.ok(pu625 < 120);
});
