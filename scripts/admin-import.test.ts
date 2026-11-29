import "./alias-hook"; // must be first: "@/…" resolution for lib modules

import assert from "node:assert/strict";
import test from "node:test";
import {
  formatImportReport,
  planAdminImport,
  type ImportOptions,
} from "../lib/data/adminImport";

/**
 * Official-layer import (scripts/import-official-boundaries): validation,
 * name matching, winding fixes, CRS conversion, diff report and refusal on
 * bad input. Pure — no files are written here.
 */

type Fc = GeoJSON.FeatureCollection;

function square(west: number, south: number, size = 0.1): GeoJSON.Polygon {
  return {
    type: "Polygon",
    coordinates: [
      [
        [west, south],
        [west + size, south],
        [west + size, south + size],
        [west, south + size],
        [west, south],
      ],
    ],
  };
}

/** CCW exterior — the importer must also accept CW input and fix it. */
function clockwiseSquare(west: number, south: number, size = 0.1): GeoJSON.Polygon {
  return {
    type: "Polygon",
    coordinates: [[...square(west, south, size).coordinates[0]!].reverse()],
  };
}

function feature(
  name: string,
  geometry: GeoJSON.Polygon,
  extra: Record<string, unknown> = {},
): GeoJSON.Feature {
  return { type: "Feature", properties: { NAME: name, ...extra }, geometry };
}

function options(overrides: Partial<ImportOptions> = {}): ImportOptions {
  return {
    districtsFc: {
      type: "FeatureCollection",
      features: [
        feature("Ajmer", clockwiseSquare(74.0, 26.0)),
        feature("Alwar", clockwiseSquare(76.0, 27.0)),
      ],
    },
    tehsilsFc: {
      type: "FeatureCollection",
      features: [
        feature("Ajmer", square(74.0, 26.0, 0.05), { DISTRICT: "Ajmer" }),
        feature("Alwar", square(76.0, 27.0, 0.05), { DISTRICT: "Alwar" }),
      ],
    },
    districtsMapping: { name: "NAME" },
    tehsilsMapping: { name: "NAME", districtName: "DISTRICT" },
    expected: { districts: 2, tehsils: 2 },
    ...overrides,
  };
}

test("a valid official layer imports: winding fixed, status official, names matched", () => {
  const { report, files } = planAdminImport(options());
  assert.equal(report.ok, true, JSON.stringify(report.errors));
  assert.equal(report.districts.matched, 2);
  assert.equal(report.tehsils.matched, 2);
  assert.ok(files);
  const district = files!.districts.features[0]!;
  assert.equal(district.properties?.boundary_status, "official");
  assert.equal(district.properties?.id, "ajmer");
  // Winding was fixed to CCW exterior.
  const ring = (district.geometry as GeoJSON.Polygon).coordinates[0]!;
  let sum = 0;
  for (let i = 0; i < ring.length - 1; i++) {
    sum += ring[i]![0]! * ring[i + 1]![1]! - ring[i + 1]![0]! * ring[i]![1]!;
  }
  assert.ok(sum > 0, "exterior ring is counter-clockwise");
  // Tehsils carry district_id + official status.
  const tehsil = files!.tehsils.features[0]!;
  assert.equal(tehsil.properties?.district_id, "ajmer");
  assert.equal(tehsil.properties?.boundary_status, "official");
  assert.match(formatImportReport(report), /Import OK/);
});

test("wrong district count is refused", () => {
  const { report, files } = planAdminImport(
    options({
      districtsFc: {
        type: "FeatureCollection",
        features: [feature("Ajmer", square(74, 26))],
      },
    }),
  );
  assert.equal(report.ok, false);
  assert.equal(files, null);
  assert.ok(report.errors.some((e) => /expected exactly 2 districts/.test(e)));
});

test("too few tehsils is refused", () => {
  const { report } = planAdminImport(
    options({
      tehsilsFc: {
        type: "FeatureCollection",
        features: [feature("Ajmer", square(74, 26), { DISTRICT: "Ajmer" })],
      },
      expected: { districts: 2, tehsils: 2 },
    }),
  );
  assert.equal(report.ok, false);
  assert.ok(report.errors.some((e) => /expected at least 2/.test(e)));
});

test("invalid (self-intersecting) geometry is refused", () => {
  const bowtie: GeoJSON.Polygon = {
    type: "Polygon",
    coordinates: [
      [
        [74.0, 26.0],
        [74.2, 26.2],
        [74.2, 26.0],
        [74.0, 26.2],
        [74.0, 26.0],
      ],
    ],
  };
  const { report } = planAdminImport(
    options({
      districtsFc: {
        type: "FeatureCollection",
        features: [feature("Ajmer", bowtie), feature("Alwar", square(76, 27))],
      },
    }),
  );
  assert.equal(report.ok, false);
  assert.ok(report.errors.some((e) => /invalid/i.test(e)));
});

test("unmatched names are reported and refused", () => {
  const { report } = planAdminImport(
    options({
      tehsilsFc: {
        type: "FeatureCollection",
        features: [
          feature("Ajmer", square(74, 26), { DISTRICT: "Ajmer" }),
          feature("Atlantis", square(76, 27), { DISTRICT: "Alwar" }),
        ],
      },
    }),
  );
  assert.equal(report.ok, false);
  assert.deepEqual(report.tehsils.unmatched, ["Atlantis"]);
  assert.ok(report.errors.some((e) => /Atlantis/.test(e)));
});

test("EPSG:3857 input is converted to lon/lat", () => {
  const mercator = (lon: number, lat: number): [number, number] => [
    (lon / 180) * 20037508.34,
    (Math.log(Math.tan(((90 + lat) * Math.PI) / 360)) / Math.PI) * 20037508.34,
  ];
  const ring = [
    mercator(74, 26),
    mercator(74.1, 26),
    mercator(74.1, 26.1),
    mercator(74, 26.1),
    mercator(74, 26),
  ];
  const mercatorPolygon: GeoJSON.Polygon = { type: "Polygon", coordinates: [ring] };
  const { report, files } = planAdminImport(
    options({
      districtsFc: {
        type: "FeatureCollection",
        features: [feature("Ajmer", mercatorPolygon), feature("Alwar", mercatorPolygon)],
      },
      tehsilsFc: {
        type: "FeatureCollection",
        features: [
          feature("Ajmer", mercatorPolygon, { DISTRICT: "Ajmer" }),
          feature("Alwar", mercatorPolygon, { DISTRICT: "Alwar" }),
        ],
      },
      crs: "EPSG:3857",
    }),
  );
  assert.equal(report.ok, true, JSON.stringify(report.errors));
  const coords = (files!.districts.features[0]!.geometry as GeoJSON.Polygon).coordinates[0]!;
  for (const [lon, lat] of coords) {
    assert.ok(lon! >= 73 && lon! <= 75, `lon ${lon}`);
    assert.ok(lat! >= 25 && lat! <= 27, `lat ${lat}`);
  }
});

test("an unsupported CRS is refused with guidance", () => {
  const { report } = planAdminImport(options({ crs: "EPSG:24378" }));
  assert.equal(report.ok, false);
  assert.ok(report.errors.some((e) => /Reproject .* EPSG:4326/.test(e)));
});

test("diff report lists area changes against the shipped files", () => {
  const current: Fc = {
    type: "FeatureCollection",
    features: [feature("Ajmer", square(74.0, 26.0, 0.2), { id: "ajmer" })],
  };
  const { report } = planAdminImport(options(), {
    districtsFc: current,
    tehsilsFc: { type: "FeatureCollection", features: [] },
  });
  // The imported Ajmer square (0.1 deg) is a quarter of the shipped one (0.2).
  const change = report.districts.areaChanges.find((c) => c.id === "ajmer");
  assert.ok(change, "ajmer area change reported");
  assert.ok(change!.deltaPct < -50, `delta ${change!.deltaPct}%`);
  assert.match(formatImportReport(report), /area change/);
});
