import "./alias-hook";

import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { GLOSSARY } from "../lib/monitor/glossary";
import {
  buildInsight,
  classTotals,
  confidenceDistribution,
  healthForRun,
  lowConfidenceVegEvents,
  reviewQueue,
  statusStepper,
} from "../lib/monitor/insights";
import type { ChangeEventRow, MonitorRun, WatchArea } from "../lib/monitor/types";

const read = (...parts: string[]) => readFileSync(join(process.cwd(), ...parts), "utf8");

function event(id: string, overrides: Partial<ChangeEventRow> = {}): ChangeEventRow {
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
          [73.8, 26.9],
          [73.801, 26.9],
          [73.801, 26.901],
          [73.8, 26.901],
          [73.8, 26.9],
        ],
      ],
    },
    centroid_lng: 73.8005,
    centroid_lat: 26.9005,
    area_ha: 2,
    peak_area_ha: 2,
    confidence: 80,
    tier: "high",
    evidence: {},
    observations: 2,
    persisted: true,
    status: "new",
    notes: null,
    reviewed_by: null,
    reviewed_at: null,
    first_date: "2025-11-29",
    last_date: "2026-12-01",
    first_detected_at: "2026-12-01T00:00:00Z",
    last_seen_at: "2026-12-01T00:00:00Z",
    admin_notified_at: null,
    authority_notified_at: null,
    before_path: null,
    after_path: null,
    created_at: "2026-12-01T00:00:00Z",
    updated_at: "2026-12-01T00:00:00Z",
    ...overrides,
  };
}

function area(): WatchArea {
  return {
    id: "area-1",
    name: "Jaipur city area",
    description: null,
    geometry: event("x").geometry as GeoJSON.Polygon,
    area_km2: 81,
    min_lng: 73.79,
    min_lat: 26.89,
    max_lng: 73.81,
    max_lat: 26.91,
    district: "Jaipur",
    tehsil: "Jaipur",
    classes: ["builtup_increase", "veg_loss"],
    enabled: true,
    cadence_days: 14,
    baseline_days: 45,
    preset: "medium",
    min_patch_ha: 0.25,
    next_run_at: "2026-12-05T00:00:00Z",
    last_run_at: null,
    last_scene_date: null,
    running_since: null,
    consecutive_failures: 0,
    created_by: null,
    created_at: "2026-12-01T00:00:00Z",
    updated_at: "2026-12-01T00:00:00Z",
  };
}

test("glossary covers the required terms and the explainer states the disclaimer", () => {
  for (const term of [
    "watchArea",
    "checkEvery",
    "compareWith",
    "sensitivity",
    "minimumPatch",
    "classes",
    "confidence",
    "timesSeen",
    "analysed",
    "statusNew",
    "statusConfirmed",
    "statusField",
    "statusFalse",
    "statusResolved",
    "authorityAlerts",
  ]) {
    assert.ok(GLOSSARY[term], term);
    assert.ok(GLOSSARY[term].short.length > 0, term);
  }
  assert.match(GLOSSARY.confidence.detail ?? "", /not.*legal|does NOT/i);
  const explainer = read("components", "monitoring", "MonitoringExplainer.tsx");
  assert.match(explainer, /candidates for field verification, not legal findings/);
  assert.match(explainer, /Choose areas to watch/);
  const help = read("components", "monitoring", "HelpTip.tsx");
  assert.match(help, /aria-expanded/);
  assert.match(help, /aria-label=/);
});

test("insight sentences are rule-based and include counts/largest/high confidence", () => {
  const events = [
    event("a", { class: "builtup_increase", area_ha: 252 }),
    event("b", { class: "veg_loss", tier: "low", confidence: 40, area_ha: 1 }),
    event("c", { class: "veg_loss", tier: "medium", confidence: 60, area_ha: 2 }),
  ];
  const insight = buildInsight([area()], events, "area-1");
  assert.ok(insight.sentences.some((line) => line.includes("Jaipur city area")));
  assert.ok(insight.sentences.some((line) => line.includes("possible new construction")));
  assert.ok(insight.sentences.some((line) => line.includes("high-confidence")));
  assert.ok(insight.sentences.some((line) => line.includes("Largest change: 252.0 ha")));
  assert.equal(insight.largestHa, 252);
  const empty = buildInsight([area()], [], "area-1");
  assert.match(empty.sentences[0], /no changes detected yet/i);
});

test("class totals, confidence, stepper, low-confidence veg and review priority", () => {
  const events = [
    event("a", { status: "new", class: "builtup_increase", tier: "high", area_ha: 5 }),
    event("b", { status: "confirmed", class: "veg_loss", tier: "low", area_ha: 1, authority_notified_at: "2026-12-02T00:00:00Z" }),
    event("c", { status: "resolved", class: "veg_loss", tier: "low", area_ha: 2 }),
    event("d", { status: "field_check", class: "veg_loss", tier: "low", area_ha: 0.5 }),
  ];
  const totals = classTotals(events);
  assert.equal(totals[0].classKey, "builtup_increase");
  assert.equal(totals[0].color, "#c026d3");
  const dist = confidenceDistribution(events);
  assert.deepEqual(dist.map((row) => row.count), [1, 0, 3]);
  assert.deepEqual(statusStepper(events), { detected: 2, reviewed: 1, alerted: 1, resolved: 1 });
  const lowNew = event("e", { class: "veg_loss", tier: "low", status: "new" });
  assert.equal(lowConfidenceVegEvents([...events, lowNew]).length, 1);
  const queue = reviewQueue(events);
  assert.equal(queue[0].id, "b"); // confirmed first
  assert.equal(queue.some((row) => row.id === "c"), false); // resolved excluded
});

test("health chips explain success/skip/failure and what to do", () => {
  const run = (status: MonitorRun["status"], error: string | null = null, stats: MonitorRun["stats"] = {}) =>
    ({ id: "r", status, error, stats } as MonitorRun);
  assert.equal(healthForRun(null).label, "No checks yet");
  assert.equal(healthForRun(run("succeeded")).tone, "green");
  const skipped = healthForRun(run("skipped", null, { skip_reason: "NO_NEW_SCENE" }));
  assert.equal(skipped.tone, "amber");
  assert.match(skipped.detail, /NO_NEW_SCENE/);
  const failed = healthForRun(run("failed", "Timed out at stage events"));
  assert.equal(failed.tone, "red");
  assert.match(failed.action, /History/);
});

test("dashboard uses plain labels, wizard and review controls", () => {
  const dashboard = read("components", "monitoring", "MonitoringDashboard.tsx");
  assert.match(dashboard, /Dashboard/);
  assert.match(dashboard, /History/);
  assert.match(dashboard, /What is this\?/);
  assert.match(dashboard, /Glossary/);
  assert.match(dashboard, /Check every/);
  assert.match(dashboard, /Compare with/);
  assert.match(dashboard, /Sensitivity/);
  assert.match(dashboard, /Step \{step \+ 1\} of 3/);
  assert.match(dashboard, /low-confidence vegetation changes as false positive/);
  const review = read("components", "monitoring", "ReviewMode.tsx");
  assert.match(review, /text size|key === "c"/);
  assert.match(review, /Escape/);
  assert.match(review, /Undo/);
  assert.match(review, /Before/);
});
