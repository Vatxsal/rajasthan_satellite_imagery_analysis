import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { suggestWindows } from "../lib/monitor/suggestWindows";
import { CLASS_COLORS } from "../lib/monitor/style";

const area: GeoJSON.Polygon = {
  type: "Polygon",
  coordinates: [[[75.8, 26.9], [75.9, 26.9], [75.9, 27.0], [75.8, 27.0], [75.8, 26.9]]],
};

test("suggest windows scores built-up/veg loss and flags watched windows", () => {
  const windows = suggestWindows(
    area,
    [
      { id: "a", class: "builtup_increase", areaHa: 2, confidence: 90, centroid: [75.82, 26.92] },
      { id: "b", class: "veg_loss", areaHa: 1, confidence: 60, centroid: [75.82, 26.92] },
      { id: "c", class: "veg_gain", areaHa: 5, confidence: 90, centroid: [75.88, 26.98] },
    ],
    [{ geometry: area }],
  );
  assert.ok(windows.length > 0);
  assert.ok(windows[0]!.count >= 1);
  assert.ok(windows[0]!.score > 0);
  assert.ok(windows.every((window) => window.alreadyWatched));
});

test("empty comparisons produce no scored windows", () => {
  const windows = suggestWindows(area, [], []);
  assert.ok(windows.every((window) => window.count === 0 && window.score === 0));
});

test("monitoring class colours and unlock/routing contracts are present", () => {
  assert.equal(CLASS_COLORS.builtup_increase, "#c026d3");
  assert.equal(CLASS_COLORS.veg_loss, "#f97316");
  const rail = readFileSync(join(process.cwd(), "components", "shell", "Rail.tsx"), "utf8");
  assert.match(rail, /Compare two dates to unlock urban monitoring/);
  assert.match(rail, /Available with an SSO ID/);
  const page = readFileSync(join(process.cwd(), "app", "monitoring", "page.tsx"), "utf8");
  assert.match(page, /panel=monitoring/);
  const emails = readFileSync(join(process.cwd(), "lib", "monitor", "emails.ts"), "utf8");
  assert.match(emails, /\/\?panel=monitoring/);
  const run = readFileSync(join(process.cwd(), "lib", "monitor", "run.ts"), "utf8");
  assert.match(run, /options\.dateA \? \{\} : \{ last_scene_date/);
  const engine = readFileSync(join(process.cwd(), "lib", "monitor", "engine.ts"), "utf8");
  assert.match(engine, /areaHaValue < 0\.05 \? 40 : 55/);
});
