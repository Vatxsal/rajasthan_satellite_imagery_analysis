/**
 * Import an OFFICIAL district + tehsil layer (Rajasthan State GIS) into
 * data/admin/. Offline: reads local GeoJSON files only.
 *
 *   node .test-build/scripts/import-official-boundaries.js \
 *     --districts path/to/districts.geojson \
 *     --tehsils   path/to/tehsils.geojson \
 *     [--mapping path/to/mapping.json] \
 *     [--crs EPSG:4326|EPSG:3857] \
 *     [--out-dir data/admin] [--dry-run]
 *
 * The mapping file maps arbitrary incoming property names (and name
 * aliases) to ours, e.g.:
 *   { "name": "tehsil_name", "districtName": "district_name", "id": "code",
 *     "aliases": { "Sri Ganganagar": "Sri Ganganagar" } }
 *
 * Validation (geometry validity, 41 districts, ≥424 tehsils, names matched
 * to the master hierarchy) must pass, otherwise NOTHING is written and the
 * script exits 1. On success it prints a diff report and writes
 * districts_41_derived.geojson + tehsils_census2011_matched.geojson with
 * boundary_status "official".
 */
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  formatImportReport,
  planAdminImport,
  type ImportMapping,
} from "../lib/data/adminImport";

function arg(name: string): string | null {
  const index = process.argv.indexOf(`--${name}`);
  if (index < 0) return null;
  return process.argv[index + 1] ?? null;
}

const has = (name: string): boolean => process.argv.includes(`--${name}`);

function readJson(path: string): unknown {
  return JSON.parse(readFileSync(path, "utf8"));
}

function main(): void {
  const districtsPath = arg("districts");
  const tehsilsPath = arg("tehsils");
  if (!districtsPath || !tehsilsPath) {
    console.error(
      "Usage: import-official-boundaries --districts <file> --tehsils <file> " +
        "[--mapping <file>] [--crs EPSG:4326|EPSG:3857] [--out-dir data/admin] [--dry-run]",
    );
    process.exit(2);
  }
  const mapping = arg("mapping")
    ? (readJson(arg("mapping")!) as {
        districts?: ImportMapping;
        tehsils?: ImportMapping;
      })
    : {};
  const outDir = arg("out-dir") ?? join(process.cwd(), "data", "admin");
  const dryRun = has("dry-run");

  let current: {
    districtsFc: GeoJSON.FeatureCollection;
    tehsilsFc: GeoJSON.FeatureCollection;
  } | null = null;
  try {
    current = {
      districtsFc: readJson(join(outDir, "districts_41_derived.geojson")) as GeoJSON.FeatureCollection,
      tehsilsFc: readJson(join(outDir, "tehsils_census2011_matched.geojson")) as GeoJSON.FeatureCollection,
    };
  } catch {
    console.log("No existing files in the output directory — the diff will show everything as new.");
  }

  const { report, files } = planAdminImport(
    {
      districtsFc: readJson(districtsPath) as GeoJSON.FeatureCollection,
      tehsilsFc: readJson(tehsilsPath) as GeoJSON.FeatureCollection,
      districtsMapping: mapping.districts,
      tehsilsMapping: mapping.tehsils,
      crs: arg("crs") ?? "EPSG:4326",
      expected: { districts: 41, tehsils: 424 },
    },
    current ?? undefined,
  );

  console.log(formatImportReport(report));

  if (!report.ok || !files) {
    console.error("\nRefusing to overwrite: fix the errors above and re-run.");
    process.exit(1);
  }
  if (dryRun) {
    console.log("\n--dry-run: nothing written.");
    process.exit(0);
  }
  const districtsOut = join(outDir, "districts_41_derived.geojson");
  const tehsilsOut = join(outDir, "tehsils_census2011_matched.geojson");
  writeFileSync(districtsOut, JSON.stringify(files.districts));
  writeFileSync(tehsilsOut, JSON.stringify(files.tehsils));
  // The app reads tsconfig-resolved JSON imports; keep them on one line.
  console.log(`\nWrote ${districtsOut} (${files.districts.features.length} districts)`);
  console.log(`Wrote ${tehsilsOut} (${files.tehsils.features.length} tehsils)`);
  console.log("boundary_status: official. Run scripts/validate-boundaries + npm test next.");
}

main();
