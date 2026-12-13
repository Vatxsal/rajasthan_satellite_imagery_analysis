import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { planZones } from "../lib/monitor/zones";

const small: GeoJSON.Polygon = {
  type: "Polygon",
  coordinates: [[[75.8, 26.9], [75.82, 26.9], [75.82, 26.92], [75.8, 26.92], [75.8, 26.9]]],
};
const large: GeoJSON.Polygon = {
  type: "Polygon",
  coordinates: [[[75.6, 26.7], [76.2, 26.7], [76.2, 27.2], [75.6, 27.2], [75.6, 26.7]]],
};
const puFor = () => ({ renders: 2, pu: 1.2 });

test("small ILR is one zone", () => {
  const zones = planZones({ geometry: small, events: [], builtUpPoints: [], existingAreas: [], puFor });
  assert.equal(zones.length, 1);
  assert.equal(zones[0]!.watched, false);
});

test("large tehsil splits urban seeds and marks already watched zones", () => {
  const zones = planZones({
    geometry: large,
    events: [
      { lng: 75.8, lat: 26.9, class: "builtup_increase", areaHa: 1.2, confidence: 80 },
      { lng: 75.81, lat: 26.91, class: "veg_loss", areaHa: 0.8, confidence: 70 },
      { lng: 75.82, lat: 26.9, class: "builtup_increase", areaHa: 0.5, confidence: 75 },
    ],
    builtUpPoints: [[75.8, 26.9], [75.95, 27.0]],
    existingAreas: [{ geometry: large }],
    puFor,
  });
  assert.ok(zones.length > 1);
  assert.ok(zones.some((zone) => zone.watched));
  assert.ok(zones[0]!.score >= zones[zones.length - 1]!.score);
});

test("no seeds means no large-area zones", () => {
  const zones = planZones({ geometry: large, events: [], builtUpPoints: [], existingAreas: [], puFor });
  assert.equal(zones.length, 0);
});

test("zone creation uses analysis kind and scheduler cleanup ignores analysis", () => {
  const create = readFileSync(join(process.cwd(), "app", "api", "monitor", "zones", "route.ts"), "utf8");
  assert.match(create, /kind: "analysis"/);
  assert.match(create, /enabled: false/);
  assert.match(create, /road_candidate/);
  const run = readFileSync(join(process.cwd(), "lib", "monitor", "run.ts"), "utf8");
  assert.match(run, /area\.kind === "analysis"/);
  assert.match(run, /deleteArea/);
});
