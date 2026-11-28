import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";

/**
 * Part A regression: the detection preset has exactly ONE selector (inside
 * the Thresholds card), the old Sensitivity duplicate is gone, guests see a
 * read-only preset line, and every preset writer goes through the shared
 * compare-store state (never a private copy).
 */

const read = (...parts: string[]): string => readFileSync(join(process.cwd(), ...parts), "utf8");

test("one preset selector: only the Thresholds card owns the control", () => {
  const stats = read("components", "compare", "CompareStatsTab.tsx");
  // The old duplicate Sensitivity selector is gone…
  assert.doesNotMatch(stats, /ariaLabel="Change detection sensitivity"/);
  assert.doesNotMatch(stats, />Sensitivity</);
  // …replaced by the single reporting line + link to the card.
  assert.match(stats, /Detection preset:/);
  assert.match(stats, /change it in Thresholds below/);
  assert.match(stats, /id="thresholds-card"/);
  assert.match(stats, /scrollIntoView/);

  const editor = read("components", "compare", "ThresholdEditor.tsx");
  assert.match(editor, /ariaLabel="Threshold preset"/, "the single selector lives here");
});

test("guests see the preset as read-only text", () => {
  const stats = read("components", "compare", "CompareStatsTab.tsx");
  assert.match(stats, /lockedThresholds/);
  assert.match(stats, /\(default\)/);
  assert.match(stats, /View thresholds/);
  // The guest path never renders an editable preset control.
  const editor = read("components", "compare", "ThresholdEditor.tsx");
  assert.match(editor, /lockedThresholds/);
  assert.match(editor, /disabled=\{lockedThresholds \|\| running\}/);
});

test("every preset writer shares the compare-store state", () => {
  // The Thresholds card fills the sliders from the selected preset.
  const editor = read("components", "compare", "ThresholdEditor.tsx");
  assert.match(editor, /setSensitivity\(value as Sensitivity\)/);
  assert.match(editor, /clearThresholds\(\)/);
  // Saved queries store + apply sensitivity AND thresholds together.
  const save = read("components", "filters", "SaveQueryDialog.tsx");
  assert.match(save, /compare: \{[\s\S]*?sensitivity,[\s\S]*?thresholds/);
  const panel = read("components", "filters", "SavedQueriesPanel.tsx");
  assert.match(panel, /setSensitivity\(query\.compare\.sensitivity\)/);
  assert.match(panel, /replaceThresholds\(query\.compare\.thresholds \?\? null\)/);
  // Shared links carry the preset and the Custom overrides together.
  const share = read("lib", "compare", "shareLink.ts");
  assert.match(share, /query\.set\("s", params\.sensitivity\)/);
  assert.match(share, /query\.set\("t", JSON\.stringify\(params\.thresholds\)\)/);
  const loader = read("components", "ShareLinkLoader.tsx");
  assert.match(loader, /setSensitivity\(link\.sensitivity\)/);
  assert.match(loader, /replaceThresholds\(link\.thresholds \?\? null\)/);
  // The probe's "re-run with higher sensitivity" also writes the same state.
  const inspector = read("components", "map", "MapInspector.tsx");
  assert.match(inspector, /setSensitivity\(higher\)/);
});

test("the label always matches the thresholds actually used", () => {
  const stats = read("components", "compare", "CompareStatsTab.tsx");
  // Custom label derives from the STORE overrides (next run)…
  assert.match(stats, /thresholds\s*\?\s*`Custom \(from/);
  // …and the result header derives from the RUN's recorded provenance.
  assert.match(stats, /metadata\.thresholdsCustom/);
  assert.match(stats, /metadata\.thresholdsPreset/);
  // Staleness compares the store overrides with the run's recorded ones.
  assert.match(stats, /overridesEqual\(metadata\.thresholdOverrides \?\? null, thresholds\)/);
});
