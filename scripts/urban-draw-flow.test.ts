import test from "node:test";
import assert from "node:assert/strict";
import { chooseUrbanDates, type ClearScene } from "../lib/urban/dates";

const scene = (date: string, cloudCover = 5, coverage = 98): ClearScene => ({ date, cloudCover, coverage });

test("automatic dates prefer the same season last year", () => {
  const dates = chooseUrbanDates(
    [scene("2026-12-01"), scene("2025-11-28", 8), scene("2025-06-01", 2)],
    "2026-12-10",
  );
  assert.ok(dates);
  assert.equal(dates!.dateB, "2026-12-01");
  assert.equal(dates!.dateA, "2025-11-28");
  assert.equal(dates!.rule, "same season last year");
});

test("widened 45-day window is used before six-month fallback", () => {
  const dates = chooseUrbanDates(
    [scene("2026-12-01"), scene("2025-10-20", 6), scene("2025-06-01", 1)],
    "2026-12-10",
  );
  assert.equal(dates!.dateA, "2025-10-20");
  assert.equal(dates!.rule, "same season last year");
});

test("six months earlier fallback", () => {
  const dates = chooseUrbanDates(
    [scene("2026-12-01"), scene("2026-06-01", 4)],
    "2026-12-10",
  );
  assert.equal(dates!.dateA, "2026-06-01");
  assert.equal(dates!.rule, "six months earlier");
});

test("no after scene means no dates", () => {
  assert.equal(chooseUrbanDates([scene("2026-09-01")], "2026-12-10"), null);
});

test("urban area and analyze routes exist with fixed classes and engine marker", () => {
  const areas = require("node:fs").readFileSync("app/api/urban/areas/route.ts", "utf8");
  const analyze = require("node:fs").readFileSync("app/api/urban/analyze/route.ts", "utf8");
  assert.match(areas, /builtup_increase.*road_candidate/);
  assert.match(areas, /cadence_days: 14/);
  assert.match(analyze, /engine: "urban-v1"/);
  assert.match(analyze, /optional\(\)/);
});
