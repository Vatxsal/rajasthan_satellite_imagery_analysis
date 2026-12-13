import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { clampLeftPanelWidth, LEFT_PANEL_MIN, LEFT_PANEL_MAX } from "../lib/layout/panelResize";
import { migratePreferences } from "../store/usePreferencesStore";

test("left panel clamping respects limits, viewport, tablet and drawer reserve", () => {
  assert.equal(clampLeftPanelWidth(100, { viewport: 1280, tablet: false, rightDrawer: 0, collapsed: false }), LEFT_PANEL_MIN);
  assert.equal(clampLeftPanelWidth(999, { viewport: 1280, tablet: false, rightDrawer: 0, collapsed: false }), LEFT_PANEL_MAX);
  assert.equal(clampLeftPanelWidth(640, { viewport: 1000, tablet: false, rightDrawer: 420, collapsed: false }), 320);
  assert.equal(clampLeftPanelWidth(640, { viewport: 800, tablet: true, rightDrawer: 0, collapsed: false }), 440);
});

test("panel widths persist per tab under the layout preference section", () => {
  const migrated = migratePreferences({
    version: 1,
    layout: { panelWidths: { filters: 520, layers: 340 } },
  });
  assert.equal(migrated.layout.panelWidths.filters, 520);
  assert.equal(migrated.layout.panelWidths.layers, 340);
});

test("left panel uses shared handle, CSS width and phone has no handle", () => {
  const panel = readFileSync(join(process.cwd(), "components", "shell", "Panel.tsx"), "utf8");
  assert.match(panel, /PanelResizeHandle/);
  assert.match(panel, /--left-panel-w/);
  assert.match(panel, /panel-scroll/);
  const handle = readFileSync(join(process.cwd(), "components", "ui", "PanelResizeHandle.tsx"), "utf8");
  assert.match(handle, /setPointerCapture/);
  assert.match(handle, /requestAnimationFrame/);
  assert.match(handle, /ArrowRight/);
  assert.match(handle, /removeEventListener\("pointermove"/);
  const phone = panel.slice(panel.indexOf("function PhonePanelSheet"));
  assert.doesNotMatch(phone, /PanelResizeHandle/);
});

test("current comparison uses calendar-date helper, not Date formatting", () => {
  const dashboard = readFileSync(join(process.cwd(), "components", "monitoring", "MonitoringDashboard.tsx"), "utf8");
  assert.match(dashboard, /formatMonitorDate\(compareResult\.stats\.metadata\.dateA\)/);
});
