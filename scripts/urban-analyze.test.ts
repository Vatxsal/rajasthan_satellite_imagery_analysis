import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { URBAN_EVALSCRIPT } from "../lib/analysis/urban/evalscript";

test("urban Process request asks for the six bands, SCL, dataMask and FLOAT32", () => {
  for (const band of ["B02", "B03", "B04", "B08", "B11", "B12", "SCL", "dataMask"]) {
    assert.match(URBAN_EVALSCRIPT, new RegExp(band));
  }
  assert.match(URBAN_EVALSCRIPT, /FLOAT32/);
  assert.match(URBAN_EVALSCRIPT, /bands: 8/);
});

test("urban analyze route keeps run dates and stores only urban classes", () => {
  const route = readFileSync(join(process.cwd(), "app", "api", "urban", "analyze", "route.ts"), "utf8");
  assert.match(route, /date_a: input\.dateA/);
  assert.match(route, /date_b: input\.dateB/);
  assert.match(route, /classKey: "builtup_increase"/);
  assert.match(route, /classKey: "road_candidate"/);
  assert.doesNotMatch(route, /veg_loss|veg_gain|water_gain|water_loss/);
  assert.match(route, /acquireLease/);
});

test("urban engine is the only construction/road classifier in the route", () => {
  const route = readFileSync(join(process.cwd(), "app", "api", "urban", "analyze", "route.ts"), "utf8");
  assert.match(route, /runUrbanEngine/);
  assert.match(route, /detectRoadCandidates/);
});
