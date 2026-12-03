import "./alias-hook";

import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { computeOutputSize } from "../lib/cdse/geometry";
import { buildCatalogSearchBody } from "../lib/cdse/catalog";
import { searchCatalog } from "../lib/cdse/catalog";
import {
  buildCompareCompositeRequest,
  buildCompareSingleRequest,
} from "../lib/analysis/fetch";
import {
  EVENT_STATUSES,
  MONITOR_CLASS_KEYS,
  MONITOR_LIMITS,
  PRESET_DB_VALUES,
  RECIPIENT_ROLES,
  RUN_STATUSES,
  RUN_TRIGGERS,
  toDbPreset,
  toUiPreset,
} from "../lib/monitor/constants";
import { createMonitorStore, mapPostgrestError } from "../lib/monitor/store";
import { areaUpdateSchema } from "../lib/monitor/validate";

const SQL = readFileSync(
  join(process.cwd(), "supabase", "migrations", "monitoring_schema.sql"),
  "utf8",
);

function constraintBody(name: string): string {
  const marker = `constraint ${name}`;
  const at = SQL.indexOf(marker);
  assert.ok(at >= 0, `constraint ${name} not found in monitoring_schema.sql`);
  const checkAt = SQL.indexOf("check (", at);
  assert.ok(checkAt >= 0, `constraint ${name} has no check`);
  let depth = 0;
  const start = checkAt + "check (".length;
  for (let i = start; i < SQL.length; i += 1) {
    if (SQL[i] === "(") depth += 1;
    else if (SQL[i] === ")") {
      if (depth === 0) return SQL.slice(start, i);
      depth -= 1;
    }
  }
  throw new Error(`unbalanced constraint ${name}`);
}

function constraintEnum(name: string): string[] {
  return [...constraintBody(name).matchAll(/'([^']+)'/g)].map((entry) => entry[1]);
}

function sorted(values: readonly string[]): string[] {
  return [...values].sort();
}

test("migration enum CHECKs match the shared monitoring constants", () => {
  assert.deepEqual(sorted(constraintEnum("watch_areas_preset_check")), sorted(PRESET_DB_VALUES));
  assert.deepEqual(sorted(constraintEnum("monitor_runs_status_check")), sorted(RUN_STATUSES));
  assert.deepEqual(sorted(constraintEnum("monitor_runs_trigger_check")), sorted(RUN_TRIGGERS));
  assert.deepEqual(sorted(constraintEnum("change_events_status_check")), sorted(EVENT_STATUSES));
  assert.deepEqual(sorted(constraintEnum("alert_recipients_role_check")), sorted(RECIPIENT_ROLES));
  assert.deepEqual(
    sorted(constraintEnum("watch_areas_classes_check")),
    sorted(MONITOR_CLASS_KEYS),
  );
});

test("migration numeric limits match the shared monitoring limits", () => {
  const nameCheck = SQL.match(/char_length\(name\) between (\d+) and (\d+)/i);
  assert.ok(nameCheck);
  assert.equal(Number(nameCheck[1]), 1);
  assert.equal(Number(nameCheck[2]), MONITOR_LIMITS.nameMax);
  const cadence = SQL.match(/cadence_days between (\d+) and (\d+)/i);
  assert.ok(cadence);
  assert.equal(Number(cadence[1]), MONITOR_LIMITS.cadenceMin);
  assert.equal(Number(cadence[2]), MONITOR_LIMITS.cadenceMax);
  const baseline = SQL.match(/baseline_days between (\d+) and (\d+)/i);
  assert.ok(baseline);
  assert.equal(Number(baseline[1]), MONITOR_LIMITS.baselineMin);
  assert.equal(Number(baseline[2]), MONITOR_LIMITS.baselineMax);
  const patch = SQL.match(/min_patch_ha between ([\d.]+) and ([\d.]+)/i);
  assert.ok(patch);
  assert.equal(Number(patch[1]), MONITOR_LIMITS.minPatchMin);
  assert.equal(Number(patch[2]), MONITOR_LIMITS.minPatchMax);
});

test("preset spellings normalise in one place and invalid values are refused", () => {
  assert.equal(toDbPreset("veryhigh"), "very_high");
  assert.equal(toDbPreset("very_high"), "very_high");
  assert.equal(toDbPreset("VERY-HIGH"), "very_high");
  assert.equal(toUiPreset("very_high"), "veryhigh");
  assert.equal(toUiPreset("medium"), "medium");
  assert.equal(toDbPreset("bogus"), null);
  assert.equal(toDbPreset(""), null);
});

test("area PATCH schema accepts both preset spellings and does not inject defaults", () => {
  const ui = areaUpdateSchema.parse({ preset: "veryhigh" });
  assert.equal(ui.preset, "very_high");
  const db = areaUpdateSchema.parse({ preset: "very_high" });
  assert.equal(db.preset, "very_high");
  const rename = areaUpdateSchema.parse({ name: "Renamed area" });
  assert.equal(rename.preset, undefined);
  assert.equal(rename.cadenceDays, undefined);
  assert.equal(rename.baselineDays, undefined);
  assert.equal(areaUpdateSchema.safeParse({ preset: "bogus" }).success, false);
  assert.equal(areaUpdateSchema.safeParse({ name: "x".repeat(101) }).success, false);
});

test("Postgres failures map to specific sanitised messages", () => {
  const preset = mapPostgrestError(
    400,
    {
      code: "23514",
      message: 'new row for relation "watch_areas" violates check constraint "watch_areas_preset_check"',
    },
    "watch_areas",
  );
  assert.equal(preset.code, "INVALID_FIELD");
  assert.equal(preset.message, "Preset is not valid.");
  assert.equal(preset.httpStatus, 400);

  const unique = mapPostgrestError(
    409,
    {
      code: "23505",
      message: 'duplicate key value violates unique constraint "watch_areas_name_key"',
      details: "Key (name)=(Secret address row) already exists.",
    },
    "watch_areas",
  );
  assert.equal(unique.code, "NAME_TAKEN");
  assert.equal(unique.message, "An area with this name already exists.");
  assert.doesNotMatch(unique.message, /Secret address/);

  const permission = mapPostgrestError(403, { code: "42501" }, "watch_areas");
  assert.equal(permission.code, "MONITOR_STORAGE_FORBIDDEN");
});

test("catalogue payload: clamped to 100, RFC 3339 window, bbox only", () => {
  const body = buildCatalogSearchBody({
    bbox: [75.74197, 26.8717, 75.83263, 26.9531],
    from: "2026-11-08",
    to: "2026-12-02",
    maxCloud: 100,
    limit: 200,
  });
  assert.equal(body.limit, 100);
  assert.equal(body.datetime, "2026-11-08T00:00:00Z/2026-12-02T23:59:59Z");
  assert.deepEqual(body.collections, ["sentinel-2-l2a"]);
  assert.deepEqual(body.filter, { op: "<=", args: [{ property: "eo:cloud_cover" }, 100] });
  assert.equal(body["filter-lang"], "cql2-json");
  assert.deepEqual(body.bbox, [75.74197, 26.8717, 75.83263, 26.9531]);
  assert.equal("intersects" in body, false);
});

test("catalogue client sends the clamped golden body (mocked Copernicus)", async () => {
  const calls: Array<{ url: string; body: unknown; auth: string | null }> = [];
  const hits = await searchCatalog(
    {
      bbox: [75.74197, 26.8717, 75.83263, 26.9531],
      from: "2026-11-08",
      to: "2026-12-02",
      maxCloud: 100,
      limit: 200,
    },
    {
      token: "test-token",
      fetchImpl: (async (input: RequestInfo | URL, init?: RequestInit) => {
        calls.push({
          url: String(input),
          body: JSON.parse(String(init?.body)),
          auth: new Headers(init?.headers).get("authorization"),
        });
        return new Response(JSON.stringify({ features: [] }), { status: 200 });
      }) as typeof fetch,
    },
  );
  assert.deepEqual(hits, []);
  assert.equal(calls.length, 1);
  const captured = calls[0];
  assert.match(captured.url, /\/catalog\/v1\/search$/);
  assert.equal(captured.auth, "Bearer test-token");
  assert.deepEqual(captured.body, buildCatalogSearchBody({
    bbox: [75.74197, 26.8717, 75.83263, 26.9531],
    from: "2026-11-08",
    to: "2026-12-02",
    maxCloud: 100,
    limit: 200,
  }));
  assert.equal((captured.body as { limit: number }).limit, 100);
});

const JAIPUR_RING_CLOCKWISE: GeoJSON.Polygon = {
  type: "Polygon",
  coordinates: [
    [
      [75.74197, 26.9531],
      [75.83263, 26.9531],
      [75.83263, 26.8717],
      [75.74197, 26.8717],
      [75.74197, 26.9531],
    ],
  ],
};

function signedArea(ring: number[][]): number {
  let sum = 0;
  for (let i = 0; i < ring.length - 1; i += 1) {
    const [x1, y1] = ring[i];
    const [x2, y2] = ring[i + 1];
    sum += x1 * y2 - x2 * y1;
  }
  return sum / 2;
}

test("Process payload (B, later date): counter-clockwise geometry, typed ints, RFC 3339", () => {
  const bbox: [number, number, number, number] = [75.74197, 26.8717, 75.83263, 26.9531];
  const size = computeOutputSize(bbox, 2500);
  const body = buildCompareCompositeRequest(
    JAIPUR_RING_CLOCKWISE,
    "2026-11-25",
    size,
    7,
    "2026-03-15",
  ) as {
    input: {
      bounds: { properties: { crs: string }; geometry: GeoJSON.Polygon };
      data: Array<{ type: string; dataFilter: { timeRange: { from: string; to: string } }; processing: Record<string, string> }>;
    };
    output: { width: number; height: number; responses: Array<{ format: { type: string } }> };
    evalscript: string;
  };

  assert.equal(body.input.bounds.properties.crs, "http://www.opengis.net/def/crs/EPSG/0/4326");
  const ring = body.input.bounds.geometry.coordinates[0];
  assert.ok(ring.every(([lng, lat]) => typeof lng === "number" && typeof lat === "number"));
  assert.ok(signedArea(ring) > 0, "exterior ring must be counter-clockwise");

  assert.equal(body.output.width, Math.round(size.width));
  assert.equal(body.output.height, Math.round(size.height));
  assert.equal(Number.isInteger(body.output.width), true);
  assert.equal(Number.isInteger(body.output.height), true);
  assert.ok(body.output.width >= 1 && body.output.width <= 2500);
  assert.ok(body.output.height >= 1 && body.output.height <= 2500);
  assert.equal(body.output.responses[0].format.type, "image/tiff");

  assert.equal(body.input.data[0].type, "sentinel-2-l2a");
  assert.deepEqual(body.input.data[0].processing, {
    upsampling: "BICUBIC",
    downsampling: "BILINEAR",
  });
  const { from, to } = body.input.data[0].dataFilter.timeRange;
  assert.equal(from, "2026-11-18T00:00:00Z");
  assert.equal(to, "2026-11-25T23:59:59Z");
  assert.ok(Date.parse(from) < Date.parse(to));
  assert.match(body.evalscript, /function setup/);

  const json = JSON.stringify(body);
  assert.doesNotMatch(json, /"width":"\d+"/);
  assert.doesNotMatch(json, /"height":"\d+"/);
});

test("Process payload (A, earlier date): window capped at the midpoint, single-date day window", () => {
  const bbox: [number, number, number, number] = [75.74197, 26.8717, 75.83263, 26.9531];
  const size = computeOutputSize(bbox, 2500);
  const composite = buildCompareCompositeRequest(
    JAIPUR_RING_CLOCKWISE,
    "2026-03-15",
    size,
    7,
    "2026-11-25",
  ) as { input: { data: Array<{ dataFilter: { timeRange: { from: string; to: string } } }> } };
  const range = composite.input.data[0].dataFilter.timeRange;
  assert.match(range.from, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/);
  assert.match(range.to, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/);
  assert.ok(Date.parse(range.from) < Date.parse(range.to));
  assert.equal(range.from, "2026-03-08T00:00:00Z");

  const single = buildCompareSingleRequest(JAIPUR_RING_CLOCKWISE, "2026-03-15", size) as {
    input: { data: Array<{ dataFilter: { timeRange: { from: string; to: string } } }> };
  };
  assert.deepEqual(single.input.data[0].dataFilter.timeRange, {
    from: "2026-03-15T00:00:00Z",
    to: "2026-03-15T23:59:59Z",
  });
});

test("dashboard shows the empty state and read-only admin mailbox copy", () => {
  const dashboard = readFileSync(
    join(process.cwd(), "components", "monitoring", "MonitoringDashboard.tsx"),
    "utf8",
  );
  assert.match(dashboard, /No events yet\. Events appear after a successful run\./);
  assert.match(dashboard, /Admin digest mailbox/);
  assert.match(dashboard, /Admin digests go here while/);
  assert.match(dashboard, /Read-only|read-only/);
  assert.match(dashboard, /Release lock/);
  assert.match(dashboard, /lock expires in/);
});

test("events pagination keeps limit/offset and the exact server total", async () => {
  let url = "";
  const store = createMonitorStore(
    { url: "https://project.supabase.co", serviceRoleKey: "service-role" },
    (async (input: RequestInfo | URL) => {
      url = String(input);
      return new Response(JSON.stringify([{ id: "e1" }]), {
        status: 200,
        headers: { "content-range": "40-59/476" },
      });
    }) as typeof fetch,
  );
  const page = await store.queryEvents({}, 20, 40);
  assert.equal(page.total, 476);
  assert.match(url, /limit=20/);
  assert.match(url, /offset=40/);
});
