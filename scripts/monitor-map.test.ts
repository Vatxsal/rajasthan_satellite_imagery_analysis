import "./alias-hook";

import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { chartGeometry } from "../lib/monitor/chart";
import { clusterEvents } from "../lib/monitor/clusters";
import { boundsForAreas, visibleAreas } from "../lib/monitor/mapView";
import { colorFor, legendFor, statusOutline } from "../lib/monitor/style";
import {
  EVIDENCE_PER_HOUR,
  consumeEvidenceBudget,
  resetEvidenceBudget,
} from "../lib/monitor/evidenceRate";
import { paddedEventBbox, ringToPercent } from "../lib/monitor/evidenceGeometry";
import { evidenceWindow, readableDate } from "../lib/monitor/evidenceWindow";
import { areaImagerySize, selectLatestClearScene } from "../lib/monitor/areaImagery";
import type { ChangeEventRow, WatchArea } from "../lib/monitor/types";

function event(
  id: string,
  lng: number,
  lat: number,
  overrides: Partial<ChangeEventRow> = {},
): ChangeEventRow {
  return {
    id,
    area_id: "area-1",
    first_run_id: null,
    last_run_id: null,
    class: "builtup_increase",
    sub_label: null,
    geometry: {
      type: "Polygon",
      coordinates: [
        [
          [lng - 0.0005, lat - 0.0005],
          [lng + 0.0005, lat - 0.0005],
          [lng + 0.0005, lat + 0.0005],
          [lng - 0.0005, lat + 0.0005],
          [lng - 0.0005, lat - 0.0005],
        ],
      ],
    },
    centroid_lng: lng,
    centroid_lat: lat,
    area_ha: 2,
    peak_area_ha: 2,
    confidence: 80,
    tier: "high",
    evidence: {},
    observations: 1,
    persisted: false,
    status: "new",
    notes: null,
    reviewed_by: null,
    reviewed_at: null,
    first_date: "2026-05-20",
    last_date: "2026-05-20",
    first_detected_at: "2026-05-21T00:00:00Z",
    last_seen_at: "2026-05-21T00:00:00Z",
    admin_notified_at: null,
    authority_notified_at: null,
    before_path: null,
    after_path: null,
    created_at: "2026-05-21T00:00:00Z",
    updated_at: "2026-05-21T00:00:00Z",
    ...overrides,
  };
}

function area(id: string, lng: number, lat: number): WatchArea {
  return {
    id,
    name: id,
    description: null,
    geometry: event(id, lng, lat).geometry as GeoJSON.Polygon,
    area_km2: 1,
    min_lng: lng - 0.01,
    min_lat: lat - 0.01,
    max_lng: lng + 0.01,
    max_lat: lat + 0.01,
    district: null,
    tehsil: null,
    classes: ["builtup_increase"],
    enabled: true,
    cadence_days: 14,
    baseline_days: 45,
    preset: "medium",
    min_patch_ha: 0.25,
    next_run_at: "2026-06-01T00:00:00Z",
    last_run_at: null,
    last_scene_date: null,
    running_since: null,
    consecutive_failures: 0,
    created_by: null,
    created_at: "2026-06-01T00:00:00Z",
    updated_at: "2026-06-01T00:00:00Z",
  };
}

test("chart geometry handles 1, 2 and 5 observations", () => {
  const one = chartGeometry([{ date: "2026-05-20", value: 2 }]);
  assert.equal(one.points.length, 1);
  assert.equal(one.linePath, null);
  assert.equal(one.areaPath, null);
  assert.equal(one.xLabels.length, 1);
  assert.equal(one.yTicks.length, 3);

  const two = chartGeometry([
    { date: "2026-05-20", value: 2 },
    { date: "2026-06-20", value: 4 },
  ]);
  assert.equal(two.points.length, 2);
  assert.ok(two.linePath && two.linePath.startsWith("M"));
  assert.equal(two.xLabels.length, 2);

  const five = chartGeometry(
    ["2026-01-01", "2026-02-01", "2026-03-01", "2026-04-01", "2026-05-01"].map((date, index) => ({
      date,
      value: index + 1,
    })),
  );
  assert.equal(five.points.length, 5);
  assert.equal(five.xLabels.length, 5);
  assert.ok(five.points.every((point) => Number.isFinite(point.x) && Number.isFinite(point.y)));
});

test("colour mapping: class/status/confidence and status outline styles", () => {
  assert.equal(
    colorFor("class", { class: "builtup_increase", status: "new", tier: "high" }),
    "#c026d3",
  );
  assert.equal(
    colorFor("status", { class: "veg_loss", status: "confirmed", tier: "high" }),
    "#16a34a",
  );
  assert.equal(
    colorFor("confidence", { class: "veg_loss", status: "new", tier: "medium" }),
    "#f59e0b",
  );
  assert.deepEqual(statusOutline("confirmed").dash, [1, 0]);
  assert.deepEqual(statusOutline("false_positive").dash, [2, 2]);
  assert.deepEqual(statusOutline("field_check").dash, [1, 1]);
  assert.equal(statusOutline("resolved").opacity < 0.5, true);
  assert.equal(legendFor("class").length, 5);
  assert.equal(legendFor("status").length, 5);
  assert.equal(legendFor("confidence").length, 3);
});

test("clusters group events within 150 m and summarise class/confidence/bbox", () => {
  const events = [
    event("a", 73.8, 26.9, { class: "builtup_increase", area_ha: 4, confidence: 70, tier: "medium" }),
    event("b", 73.8005, 26.9, { class: "builtup_increase", area_ha: 3, confidence: 90, tier: "high" }),
    event("c", 73.8008, 26.9002, { class: "veg_loss", area_ha: 1, confidence: 60, tier: "medium", status: "confirmed" }),
    event("far", 74.5, 27.5, { confidence: 50, tier: "low" }),
  ];
  const clusters = clusterEvents(events);
  assert.equal(clusters.length, 2);
  const near = clusters.find((cluster) => cluster.count === 3)!;
  assert.deepEqual(near.eventIds, ["a", "b", "c"]);
  assert.equal(near.dominantClass, "builtup_increase");
  assert.equal(near.maxConfidence, 90);
  assert.equal(near.maxTier, "high");
  assert.equal(near.worstStatus, "confirmed");
  assert.ok(near.totalHa >= 8);
  assert.ok(near.bbox[0] <= 73.8005 && near.bbox[2] >= 73.8008);
  const filtered = clusterEvents(events, { minConfidence: 80 });
  assert.equal(filtered.length, 1);
});

test("map view fits all watch areas and respects the area filter", () => {
  const areas = [area("a", 73.8, 26.9), area("b", 75.8, 26.9)];
  const bounds = boundsForAreas(areas);
  assert.ok(bounds);
  assert.ok(Math.abs(bounds![0] - 73.79) < 1e-9);
  assert.ok(Math.abs(bounds![2] - 75.81) < 1e-9);
  assert.equal(visibleAreas(areas, "a").length, 1);
  assert.equal(visibleAreas(areas, "").length, 2);
  assert.equal(boundsForAreas([]), null);
  const mapSource = readFileSync(
    join(process.cwd(), "components", "monitoring", "MonitorMap.tsx"),
    "utf8",
  );
  assert.match(mapSource, /boundsForAreas/);
  assert.match(mapSource, /maxZoom: 12/);
  assert.match(mapSource, /zoom >= 11/);
});

test("evidence budget allows 30 per hour and reports retry", () => {
  resetEvidenceBudget();
  const now = Date.parse("2026-06-01T00:00:00Z");
  for (let i = 0; i < EVIDENCE_PER_HOUR; i += 1) {
    assert.equal(consumeEvidenceBudget("user", now + i).ok, true);
  }
  const blocked = consumeEvidenceBudget("user", now + EVIDENCE_PER_HOUR);
  assert.equal(blocked.ok, false);
  assert.equal(blocked.retryAfterSeconds > 0, true);
  assert.equal(consumeEvidenceBudget("other", now).ok, true);
  resetEvidenceBudget();
});

test("evidence bbox padding and outline projection are numeric percentages", () => {
  const padded = paddedEventBbox([73.8, 26.9, 73.81, 26.91]);
  assert.ok(padded[0] < 73.8 && padded[2] > 73.81);
  const ring = ringToPercent(
    [
      [73.8, 26.9],
      [73.81, 26.9],
      [73.81, 26.91],
      [73.8, 26.91],
      [73.8, 26.9],
    ],
    padded,
  );
  const values = ring.split(" ").flatMap((pair) => pair.split(",").map(Number));
  assert.ok(values.every((value) => Number.isFinite(value) && value >= 0 && value <= 100));
});

test("evidence window: tiny events get a >=600 m window and >=480 px output", () => {
  const tiny: [number, number, number, number] = [73.8, 26.9, 73.8006, 26.9006];
  const window = evidenceWindow(tiny);
  assert.ok(window.pixelWidth >= 60 && window.pixelHeight >= 60);
  assert.equal(Number.isInteger(window.pixelWidth), true);
  assert.equal(Number.isInteger(window.pixelHeight), true);
  assert.ok(window.outputMaxSize >= 480 && window.outputMaxSize <= 2500);
  assert.ok(window.bbox[2] - window.bbox[0] > tiny[2] - tiny[0]);
  assert.equal(readableDate("2026-10-18"), "18 Oct 2026");
});

test("area imagery helpers: latest clear scene and integer native size", () => {
  const hits = [
    { date: "2026-11-01", cloudCover: 40 },
    { date: "2026-10-18", cloudCover: 10 },
    { date: "2026-12-02", cloudCover: 20 },
  ] as never[];
  assert.equal(selectLatestClearScene(hits)?.date, "2026-12-02");
  const size = areaImagerySize([75.74, 26.87, 75.84, 26.95]);
  assert.equal(Number.isInteger(size), true);
  assert.ok(size >= 1 && size <= 2500);
  const map = readFileSync(join(process.cwd(), "components", "monitoring", "MonitorMap.tsx"), "utf8");
  assert.match(map, /Select one watch area first/);
  assert.match(map, /style\.load/);
  assert.match(map, /Latest Sentinel-2/);
  const route = readFileSync(
    join(process.cwd(), "app", "api", "monitor", "areas", "[id]", "imagery", "route.ts"),
    "utf8",
  );
  assert.match(route, /monitor\.view/);
  assert.match(route, /renderSceneImage/);
  assert.match(route, /private, max-age=21600/);
  const evidenceRoute = readFileSync(
    join(process.cwd(), "app", "api", "monitor", "events", "[id]", "evidence", "route.ts"),
    "utf8",
  );
  assert.match(evidenceRoute, /status: "ready"/);
  assert.match(evidenceRoute, /status: "pending"/);
  assert.match(evidenceRoute, /status: "failed"/);
  const imageRoute = readFileSync(
    join(process.cwd(), "app", "api", "monitor", "evidence", "[id]", "[side]", "route.ts"),
    "utf8",
  );
  assert.match(imageRoute, /private, max-age=86400/);
  assert.match(imageRoute, /image\/jpeg/);
});

test("map-first layout, native clustering and swipe/timeline controls are wired", () => {
  const frame = readFileSync(join(process.cwd(), "components", "monitoring", "MapFrame.tsx"), "utf8");
  assert.match(frame, /0\.62/);
  assert.match(frame, /0\.5/);
  assert.match(frame, /requestFullscreen/);
  assert.match(frame, /Resize map height/);
  const map = readFileSync(join(process.cwd(), "components", "monitoring", "MonitorMap.tsx"), "utf8");
  assert.match(map, /clusterRadius: 50/);
  assert.match(map, /clusterMaxZoom: 10/);
  assert.match(map, /zoom >= 12/);
  assert.match(map, /zoom >= 11/);
  assert.match(map, /districtsFc/);
  assert.match(map, /tehsilsFc/);
  assert.match(map, /#c026d3/);
  assert.match(map, /Swipe \(Before \| After\)/);
  assert.match(map, /Select one watch area first/);
  assert.match(map, /Zoom to all events/);
  const dashboard = readFileSync(join(process.cwd(), "components", "monitoring", "MonitoringDashboard.tsx"), "utf8");
  assert.match(dashboard, /Dock events beside the map/);
  assert.match(dashboard, /lg:col-start-2/);
  assert.match(dashboard, /SceneTimeline/);
  assert.match(dashboard, /canvas|map/i);
  assert.match(dashboard, /True colour/);
  const route = readFileSync(
    join(process.cwd(), "app", "api", "monitor", "areas", "[id]", "scenes", "route.ts"),
    "utf8",
  );
  assert.match(route, /monitor\.view/);
  const imagery = readFileSync(
    join(process.cwd(), "app", "api", "monitor", "areas", "[id]", "imagery", "route.ts"),
    "utf8",
  );
  assert.match(imagery, /false-color/);
  assert.match(imagery, /ndvi/);
});

test("pluralCount keeps labels grammatical", async () => {
  const { pluralCount } = await import("../lib/monitor/insights");
  assert.equal(pluralCount(1, "change"), "1 change");
  assert.equal(pluralCount(2, "change"), "2 changes");
  assert.equal(pluralCount(1, "hotspot"), "1 hotspot");
});

test("noise floor and confidence caps are enforced in code paths", () => {
  const engine = readFileSync(join(process.cwd(), "lib", "monitor", "engine.ts"), "utf8");
  assert.match(engine, /Math\.max\(area\.min_patch_ha, 0\.04\)/);
  assert.match(engine, /areaHaValue < 0\.05 \? 40 : 55/);
  const run = readFileSync(join(process.cwd(), "lib", "monitor", "run.ts"), "utf8");
  assert.match(run, /Math\.max\(detection\.minEventHa, 0\.04\)/);
  const processFile = readFileSync(join(process.cwd(), "lib", "analysis", "process.ts"), "utf8");
  assert.match(processFile, /Math\.max\(4, minPatchPixels/);
  const drawer = readFileSync(join(process.cwd(), "components", "monitoring", "EventDrawer.tsx"), "utf8");
  assert.match(drawer, /Confidence capped at/);
  assert.match(drawer, /Compared/);
  assert.match(drawer, /pointer-events-none fixed inset-0/);
  const evidence = readFileSync(
    join(process.cwd(), "app", "api", "monitor", "events", "[id]", "evidence", "route.ts"),
    "utf8",
  );
  assert.match(evidence, /before_path: null/);
});
