import "./alias-hook"; // must be first: "@/…" resolution for lib modules

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { validateAdminBoundaries } from "../validation/boundaries";
import {
  ADMIN_COUNTS,
  ADMIN_HIERARCHY,
  districtRecord,
  districtsFc,
  resolveAreaId,
  stateOutline,
  tehsilsFc,
} from "../lib/data/boundaries";
import { mockAdapter } from "../lib/data/mockAdapter";
import { loadLandingFacts } from "../lib/data/adminFacts";

/**
 * 2026 administrative dataset (data/admin): counts, unique slug ids, hierarchy
 * integrity, polygon validity, legacy id aliases, dropdown states, landing
 * counts and the UI copy that explains pending/historic boundaries.
 */

const root = process.cwd();
let cached: ReturnType<typeof validateAdminBoundaries> | null = null;
const result = (): ReturnType<typeof validateAdminBoundaries> =>
  (cached ??= validateAdminBoundaries(root));

const read = (...parts: string[]): string => readFileSync(join(root, ...parts), "utf8");

test("admin dataset validates with no errors", () => {
  assert.deepEqual(result().errors, []);
});

test("counts derive from the files: 41 districts, 424 tehsils, 313 polygons", () => {
  const { metrics } = result();
  assert.equal(metrics.districtCount, 41);
  assert.equal(metrics.tehsilCount, 424);
  assert.equal(metrics.tehsilsWithBoundary, 313);
  assert.equal(metrics.tehsilsPending, 111);
  assert.equal(metrics.districtPolygons, 41);
  assert.equal(metrics.tehsilPolygons, 313);
  // ADMIN_COUNTS (what the UI/README use) agrees with the validator.
  assert.deepEqual(ADMIN_COUNTS, {
    districts: 41,
    tehsils: 424,
    tehsilsWithBoundary: 313,
    tehsilsPending: 111,
    districtPolygons: 41,
    tehsilPolygons: 313,
  });
});

test("ids are unique and tehsil ids follow <district>--<tehsil>", () => {
  const { metrics } = result();
  assert.equal(metrics.uniqueDistrictIds, 41);
  assert.equal(metrics.uniqueTehsilIds, 424);
  assert.deepEqual(metrics.orphanTehsils, []);
  for (const district of ADMIN_HIERARCHY.districts) {
    for (const tehsil of district.tehsils) {
      assert.ok(
        tehsil.id.startsWith(`${district.id}--`),
        `${tehsil.id} prefixed by ${district.id}`,
      );
    }
  }
});

test("every polygon is valid and every polygon id exists in the master", () => {
  const { metrics } = result();
  // One shipped district (Beawar) self-intersects — reported, kept as shipped
  // (buffer repairs distorted it; see docs/admin-data.md).
  assert.deepEqual(metrics.invalidGeometries, ["district:beawar"]);
  assert.deepEqual(metrics.polygonsWithoutMaster, []);
  assert.deepEqual(metrics.pendingWithPolygon, []);
  assert.equal(metrics.districtStatusOk, true);
  assert.equal(metrics.tehsilStatusOk, true);
  // Runtime collections match the files.
  assert.equal(districtsFc.features.length, 41);
  assert.equal(tehsilsFc.features.length, 313);
  assert.equal(stateOutline.features.length, 1);
});

test("legacy district ids resolve to the 2026 slugs", () => {
  // All 41 Census-era district ids (verified against the previous dataset).
  const oldDistrictIds = [
    "d-ajmer", "d-alwar", "d-balotra", "d-banswara", "d-baran", "d-barmer",
    "d-beawar", "d-bharatpur", "d-bhilwara", "d-bikaner", "d-bundi",
    "d-chittaurgarh", "d-churu", "d-dausa", "d-deeg", "d-dhaulpur",
    "d-didwana-kuchaman", "d-dungarpur", "d-hanumangarh", "d-jaipur",
    "d-jaisalmer", "d-jalor", "d-jhalawar", "d-jhunjhunu", "d-jodhpur",
    "d-karauli", "d-khairthal-tijara", "d-kota", "d-kotputli-behror",
    "d-nagaur", "d-pali", "d-phalodi", "d-pratapgarh", "d-rajsamand",
    "d-salumber", "d-sawai-madhopur", "d-sikar", "d-sirohi", "d-ganganagar",
    "d-tonk", "d-udaipur",
  ];
  for (const id of oldDistrictIds) {
    const resolved = resolveAreaId("district", id);
    assert.ok(resolved, `${id} resolves`);
    assert.ok(districtRecord(resolved!), `${id} -> ${resolved} exists`);
  }
  assert.equal(resolveAreaId("district", "d-jalor"), "jalore");
  assert.equal(resolveAreaId("district", "d-ganganagar"), "sri-ganganagar");
  assert.equal(resolveAreaId("district", "d-dhaulpur"), "dholpur");
  assert.equal(resolveAreaId("district", "d-jhunjhunun"), "jhunjhunu");
  assert.equal(resolveAreaId("district", "d-chittaurgarh"), "chittorgarh");
  // Plain and new-form ids pass through.
  assert.equal(resolveAreaId("district", "jalor"), "jalore");
  assert.equal(resolveAreaId("district", "bhilwara"), "bhilwara");
});

test("legacy tehsil ids resolve by name; removed ones return null", () => {
  assert.equal(resolveAreaId("tehsil", "t-jalor-ahore"), "jalore--ahore");
  assert.equal(resolveAreaId("tehsil", "t-ganganagar-anupgarh"), "sri-ganganagar--anupgarh");
  assert.equal(resolveAreaId("tehsil", "t-jaipur-amber"), "jaipur--amer");
  assert.equal(resolveAreaId("tehsil", "t-alwar-kishangarh-bas"), "khairthal-tijara--kishangarh-bas");
  assert.equal(resolveAreaId("tehsil", "t-nagaur-ladnu"), "didwana-kuchaman--ladnun");
  assert.equal(resolveAreaId("tehsil", "t-sikar-lachhmangarh"), "sikar--laxmangarh");
  assert.equal(resolveAreaId("tehsil", "t-bharatpur-weir-2"), "bharatpur--weir");
  assert.equal(resolveAreaId("tehsil", "t-jalor-jalor"), "jalore--jalore");
  assert.equal(resolveAreaId("tehsil", "t-chittaurgarh-pratapgarh"), "pratapgarh--pratapgarh");
  // New-form ids pass through.
  assert.equal(resolveAreaId("tehsil", "ajmer--ajmer"), "ajmer--ajmer");
  // Areas removed in the 2026 update resolve to null (-> "no longer exists").
  assert.equal(resolveAreaId("tehsil", "t-sawai-madhopur-khandar"), null);
  assert.equal(resolveAreaId("tehsil", "t-ganganagar-vijainagar"), null);
  assert.equal(resolveAreaId("tehsil", "t-totally-bogus"), null);
});

test("tehsil dropdown states: pending vs historic", async () => {
  const dausa = await mockAdapter.getTehsils("dausa");
  const pending = dausa.filter((t) => t.boundaryStatus === "pending_official_boundary");
  const historic = dausa.filter((t) => t.boundaryStatus === "census2011_historic");
  assert.ok(pending.length > 0, "Dausa has boundary-pending tehsils");
  assert.ok(historic.length > 0, "Dausa has historic tehsils");
  for (const tehsil of pending) {
    assert.equal(tehsil.geometry, null, `${tehsil.id} has no polygon`);
    assert.equal(tehsil.bbox, null);
  }
  for (const tehsil of historic) {
    assert.ok(tehsil.geometry, `${tehsil.id} has a polygon`);
    assert.ok(tehsil.bbox);
  }
  // The list covers the full master count for the district (dropdown counts).
  assert.equal(dausa.length, districtRecord("dausa")!.tehsils.length);
  // Selectable-only count matches the polygon file.
  const withPolygon = tehsilsFc.features.filter((f) => f.properties?.district_id === "dausa");
  assert.equal(historic.length, withPolygon.length);
});

test("landing page counts are computed, not hard-coded", () => {
  const facts = loadLandingFacts(root);
  assert.deepEqual(facts, { districtCount: 41, tehsilCount: 424, tehsilsWithBoundary: 313 });
});

test("UI copy explains pending/historic boundaries and the partial breakdown", () => {
  const filters = read("components", "filters", "FiltersPanel.tsx");
  assert.match(filters, /Boundary pending/);
  assert.match(filters, /Census 2011 boundary/);
  assert.match(filters, /created after 2011/);
  assert.match(filters, /Draw tool/);
  const stats = read("components", "compare", "CompareStatsTab.tsx");
  assert.match(stats, /tehsils have boundaries; the rest are included in their parent area/);
  assert.match(stats, /derived from Census 2011 tehsil polygons/);
  const legend = read("components", "layers", "Legend.tsx");
  assert.match(legend, /Tehsil boundary \(Census 2011\)/);
});

test("attribution credits the LGD/Census sources in-app and in the README", () => {
  const constants = read("lib", "map", "constants.ts");
  assert.match(constants, /Local Government Directory/);
  assert.match(constants, /ramSeraph\/indian_admin_boundaries \(CC0 1\.0\)/);
  assert.match(constants, /india-geodata \(CC BY 4\.0\)/);
  const readme = read("README.md");
  assert.match(readme, /Administrative boundaries/);
  assert.match(readme, /Local Government Directory \(Ministry of Panchayati Raj\)/);
  assert.match(readme, /docs\/admin-data\.md/);
});

test("docs carry the prepared data README (caveats, missing Khandar)", () => {
  const docs = read("docs", "admin-data.md");
  assert.match(docs, /Census 2011/);
  assert.match(docs, /Khandar/);
  assert.match(docs, /ramSeraph/);
});
