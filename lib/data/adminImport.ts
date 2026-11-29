/**
 * Official administrative-layer importer (Phase 3 readiness).
 *
 * Takes a district GeoJSON + tehsil GeoJSON from the state GIS (EPSG:4326, or
 * EPSG:3857 which is converted) with arbitrary property names (mapped via a
 * JSON file), validates them against the master hierarchy
 * (data/admin/rajasthan_admin_master.json), fixes winding order, normalises
 * the properties to our schema with boundary_status "official", and reports a
 * diff (new / missing / renamed / area changes) against the shipped files.
 *
 * Pure and offline: no network access anywhere in this module.
 */
import { area, bbox, booleanValid, feature, kinks } from "@turf/turf";
import {
  ADMIN_HIERARCHY,
  normalizeName,
  resolveDistrictId,
  type AdminBoundaryStatus,
} from "./areaIds";

type Feature = GeoJSON.Feature;
type FeatureCollection = GeoJSON.FeatureCollection;
type ClipGeometry = GeoJSON.Polygon | GeoJSON.MultiPolygon;

/** Property-name mapping for the incoming files (all optional). */
export interface ImportMapping {
  /** Property holding the English name (default: tries name/NAME/tehsil…). */
  name?: string;
  /** Property holding the district name on the tehsil layer. */
  districtName?: string;
  /** Property holding an id (optional; names are the primary match). */
  id?: string;
  /** Additional name aliases: incoming name → master name. */
  aliases?: Record<string, string>;
}

export interface ImportOptions {
  districtsFc: FeatureCollection;
  tehsilsFc: FeatureCollection;
  districtsMapping?: ImportMapping;
  tehsilsMapping?: ImportMapping;
  /** CRS of the inputs — only 4326/3857 supported (3857 is converted). */
  crs?: string;
  /** Expected counts: 41 districts, at least 424 tehsils. */
  expected?: { districts: number; tehsils: number };
}

export interface AreaChange {
  id: string;
  name: string;
  beforeKm2: number;
  afterKm2: number;
  deltaPct: number;
}

export interface ImportReport {
  ok: boolean;
  errors: string[];
  warnings: string[];
  districts: {
    matched: number;
    unmatched: string[];
    newIds: string[];
    missingIds: string[];
    renamed: Array<{ id: string; from: string; to: string }>;
    areaChanges: AreaChange[];
  };
  tehsils: {
    matched: number;
    unmatched: string[];
    newIds: string[];
    missingIds: string[];
    renamed: Array<{ id: string; from: string; to: string }>;
    areaChanges: AreaChange[];
    /** Master tehsils with honour status that the file omits (expected for
     *  boundary-pending tehsils). */
    masterWithoutPolygon: number;
  };
}

const NAME_PROPS = ["name", "NAME", "tehsil", "TEHSIL", "district", "DISTRICT", "sub_district"];

function propString(
  properties: Record<string, unknown> | null | undefined,
  mapping: ImportMapping | undefined,
  kind: "name" | "district" | "id",
): string | null {
  if (!properties) return null;
  const mapped = mapping?.[kind === "district" ? "districtName" : kind];
  if (mapped && typeof properties[mapped] === "string") return String(properties[mapped]);
  if (mapped && typeof properties[mapped] === "number") return String(properties[mapped]);
  for (const candidate of NAME_PROPS) {
    if (typeof properties[candidate] === "string") return String(properties[candidate]);
  }
  if (kind === "id") {
    for (const candidate of ["id", "ID", "code", "CODE"]) {
      if (typeof properties[candidate] === "string") return String(properties[candidate]);
    }
  }
  return null;
}

function ringSignedArea(ring: number[][]): number {
  let sum = 0;
  for (let i = 0; i < ring.length - 1; i += 1) {
    sum += ring[i]![0]! * ring[i + 1]![1]! - ring[i + 1]![0]! * ring[i]![1]!;
  }
  return sum;
}

function orientRing(ring: number[][], exterior: boolean): number[][] {
  const isCcw = ringSignedArea(ring) > 0;
  return isCcw === exterior ? ring : [...ring].reverse();
}

/** RFC 7946 winding + EPSG:3857 → EPSG:4326 when requested. */
function normaliseGeometry(geometry: GeoJSON.Geometry, crs: string): GeoJSON.Geometry {
  const mercator = /3857|900913/i.test(crs);
  const project = (pos: number[]): number[] => {
    const [x, y] = pos as [number, number];
    if (!mercator) return [x, y];
    const lon = (x / 20037508.34) * 180;
    const lat = (Math.atan(Math.exp((y / 20037508.34) * Math.PI)) * 360) / Math.PI - 90;
    return [lon, lat];
  };
  const fixRing = (ring: number[][], exterior: boolean): number[][] =>
    orientRing(ring.map(project), exterior);
  if (geometry.type === "Polygon") {
    return {
      type: "Polygon",
      coordinates: geometry.coordinates.map((ring, i) => fixRing(ring, i === 0)),
    };
  }
  if (geometry.type === "MultiPolygon") {
    return {
      type: "MultiPolygon",
      coordinates: geometry.coordinates.map((poly) =>
        poly.map((ring, i) => fixRing(ring, i === 0)),
      ),
    };
  }
  return geometry;
}

function km2(geometry: GeoJSON.Geometry): number | null {
  if (geometry.type !== "Polygon" && geometry.type !== "MultiPolygon") return null;
  try {
    return area(feature(geometry) as Parameters<typeof area>[0]) / 1e6;
  } catch {
    return null;
  }
}

function geometryOf(f: Feature): ClipGeometry | null {
  const g = f.geometry;
  return g && (g.type === "Polygon" || g.type === "MultiPolygon") ? g : null;
}

/**
 * Validates + normalises an official layer pair and returns the diff report
 * plus (when valid) the files to write. Never touches the disk.
 */
export function planAdminImport(
  options: ImportOptions,
  current?: { districtsFc: FeatureCollection; tehsilsFc: FeatureCollection },
): { report: ImportReport; files: { districts: FeatureCollection; tehsils: FeatureCollection } | null } {
  const errors: string[] = [];
  const warnings: string[] = [];
  const crs = options.crs ?? "EPSG:4326";
  const expected = options.expected ?? { districts: 41, tehsils: 424 };

  const report: ImportReport = {
    ok: false,
    errors,
    warnings,
    districts: { matched: 0, unmatched: [], newIds: [], missingIds: [], renamed: [], areaChanges: [] },
    tehsils: {
      matched: 0,
      unmatched: [],
      newIds: [],
      missingIds: [],
      renamed: [],
      areaChanges: [],
      masterWithoutPolygon: 0,
    },
  };

  if (!/^(EPSG:)?(4326|3857|900913)$/i.test(crs)) {
    errors.push(
      `Unsupported CRS "${crs}". Reproject the layer to EPSG:4326 (or 3857) before importing.`,
    );
  }

  // ------------------------------ districts
  if (options.districtsFc.features.length !== expected.districts) {
    errors.push(
      `District layer has ${options.districtsFc.features.length} features; expected exactly ${expected.districts} districts.`,
    );
  }
  const seenDistrictIds = new Set<string>();
  const districtFeatures: Feature[] = [];
  for (const f of options.districtsFc.features) {
    const geometry = geometryOf(f);
    if (!geometry) {
      errors.push("A district feature has no polygon geometry.");
      continue;
    }
    const normalised = normaliseGeometry(geometry, crs) as ClipGeometry;
    try {
      // booleanValid plus, for single polygons, the stricter bowtie check
      // (kinks over-reports on legitimate multi-part districts).
      const valid =
        booleanValid(feature(normalised) as Parameters<typeof booleanValid>[0]) &&
        (normalised.type !== "Polygon" ||
          kinks(feature(normalised) as Parameters<typeof kinks>[0]).features.length === 0);
      if (!valid) {
        errors.push(`District geometry is invalid (self-intersecting): ${JSON.stringify(bbox(normalised))}.`);
        continue;
      }
    } catch (error) {
      errors.push(`District geometry failed validation: ${String(error)}.`);
      continue;
    }
    const rawName = propString(f.properties as Record<string, unknown>, options.districtsMapping, "name");
    const aliasName = rawName ? options.districtsMapping?.aliases?.[rawName] ?? rawName : null;
    const id =
      (aliasName ? resolveDistrictId(aliasName) : null) ??
      (() => {
        const rawId = propString(f.properties as Record<string, unknown>, options.districtsMapping, "id");
        return rawId ? resolveDistrictId(rawId) : null;
      })();
    if (!id) {
      report.districts.unmatched.push(rawName ?? "(no name)");
      continue;
    }
    if (seenDistrictIds.has(id)) {
      errors.push(`Duplicate district id "${id}" in the import.`);
      continue;
    }
    seenDistrictIds.add(id);
    const record = ADMIN_HIERARCHY.districts.find((d) => d.id === id)!;
    report.districts.matched += 1;
    if (rawName && normalizeName(rawName) !== normalizeName(record.name)) {
      report.districts.renamed.push({ id, from: rawName, to: record.name });
    }
    const tehsils = record.tehsils;
    districtFeatures.push({
      type: "Feature",
      properties: {
        id,
        name: record.name,
        name_hi: record.name_hi ?? null,
        tehsils_total: tehsils.length,
        tehsils_with_boundary: tehsils.filter(
          (t) => t.boundary_status !== "pending_official_boundary",
        ).length,
        area_km2_derived: Math.round(km2(normalised) ?? 0),
        boundary_status: "official" as AdminBoundaryStatus,
      },
      geometry: normalised,
    });
  }
  for (const district of ADMIN_HIERARCHY.districts) {
    if (!seenDistrictIds.has(district.id)) report.districts.missingIds.push(district.id);
  }

  // ------------------------------ tehsils
  if (options.tehsilsFc.features.length < expected.tehsils) {
    errors.push(
      `Tehsil layer has ${options.tehsilsFc.features.length} features; expected at least ${expected.tehsils} tehsils.`,
    );
  }
  const seenTehsilIds = new Set<string>();
  const tehsilFeatures: Feature[] = [];
  for (const f of options.tehsilsFc.features) {
    const properties = f.properties as Record<string, unknown>;
    const geometry = geometryOf(f);
    if (!geometry) {
      errors.push("A tehsil feature has no polygon geometry.");
      continue;
    }
    const normalised = normaliseGeometry(geometry, crs) as ClipGeometry;
    try {
      const validTehsil =
        booleanValid(feature(normalised) as Parameters<typeof booleanValid>[0]) &&
        (normalised.type !== "Polygon" ||
          kinks(feature(normalised) as Parameters<typeof kinks>[0]).features.length === 0);
      if (!validTehsil) {
        errors.push(`Tehsil geometry is invalid (self-intersecting): ${JSON.stringify(bbox(normalised))}.`);
        continue;
      }
    } catch (error) {
      errors.push(`Tehsil geometry failed validation: ${String(error)}.`);
      continue;
    }
    const rawName = propString(properties, options.tehsilsMapping, "name");
    const rawDistrict = propString(properties, options.tehsilsMapping, "district");
    const distributedHint = rawDistrict
      ? (options.tehsilsMapping?.aliases?.[rawDistrict] ?? rawDistrict)
      : null;
    const districtId = distributedHint ? resolveDistrictId(distributedHint) : null;
    const aliasName = rawName ? options.tehsilsMapping?.aliases?.[rawName] ?? rawName : null;
    const wanted = aliasName ? normalizeName(aliasName) : "";
    const match = wanted
      ? ADMIN_HIERARCHY.districts
          .flatMap((d) => d.tehsils.map((t) => ({ district: d, tehsil: t })))
          .filter(
            (entry) =>
              normalizeName(entry.tehsil.name) === wanted &&
              (!districtId || entry.district.id === districtId),
          )
      : [];
    if (match.length !== 1) {
      report.tehsils.unmatched.push(rawName ?? "(no name)");
      continue;
    }
    const { district, tehsil } = match[0]!;
    if (seenTehsilIds.has(tehsil.id)) {
      errors.push(`Duplicate tehsil id "${tehsil.id}" in the import.`);
      continue;
    }
    seenTehsilIds.add(tehsil.id);
    report.tehsils.matched += 1;
    if (rawName && normalizeName(rawName) !== normalizeName(tehsil.name)) {
      report.tehsils.renamed.push({ id: tehsil.id, from: rawName, to: tehsil.name });
    }
    tehsilFeatures.push({
      type: "Feature",
      properties: {
        id: tehsil.id,
        name: tehsil.name,
        name_hi: tehsil.name_hi ?? null,
        district: district.name,
        district_id: district.id,
        district_hi: district.name_hi ?? null,
        boundary_status: "official" as AdminBoundaryStatus,
      },
      geometry: normalised,
    });
  }
  for (const district of ADMIN_HIERARCHY.districts) {
    for (const tehsil of district.tehsils) {
      if (!seenTehsilIds.has(tehsil.id)) {
        report.tehsils.missingIds.push(tehsil.id);
        report.tehsils.masterWithoutPolygon += 1;
      }
    }
  }

  if (report.districts.unmatched.length > 0) {
    errors.push(
      `Unmatched district names (fix the mapping file or the layer): ${report.districts.unmatched.join(", ")}.`,
    );
  }
  if (report.tehsils.unmatched.length > 0) {
    errors.push(
      `${report.tehsils.unmatched.length} unmatched tehsil names — map them in the mapping file: ` +
        report.tehsils.unmatched.slice(0, 10).join(", ") +
        (report.tehsils.unmatched.length > 10 ? ", …" : "."),
    );
  }
  if (report.tehsils.masterWithoutPolygon > 0) {
    warnings.push(
      `${report.tehsils.masterWithoutPolygon} master tehsils have no polygon in this layer (fine while boundaries are pending).`,
    );
  }

  // ------------------------------ diff vs the shipped files
  if (current) {
    const currentDistricts = new Map(
      current.districtsFc.features.map((f) => [String(f.properties?.id ?? ""), f]),
    );
    for (const f of districtFeatures) {
      const id = String(f.properties?.id ?? "");
      if (id && !currentDistricts.has(id)) report.districts.newIds.push(id);
    }
    // area changes (district)
    for (const f of districtFeatures) {
      const id = String(f.properties?.id ?? "");
      const before = currentDistricts.get(id);
      if (!before) continue;
      const beforeKm2 = km2(before.geometry as GeoJSON.Geometry);
      const afterKm2 = km2(f.geometry as GeoJSON.Geometry);
      if (beforeKm2 == null || afterKm2 == null) continue;
      const deltaPct = beforeKm2 === 0 ? 0 : ((afterKm2 - beforeKm2) / beforeKm2) * 100;
      if (Math.abs(deltaPct) >= 1) {
        report.districts.areaChanges.push({
          id,
          name: String(f.properties?.name ?? id),
          beforeKm2: Math.round(beforeKm2 * 10) / 10,
          afterKm2: Math.round(afterKm2 * 10) / 10,
          deltaPct: Math.round(deltaPct * 10) / 10,
        });
      }
    }
    const currentTehsils = new Map(
      current.tehsilsFc.features.map((f) => [String(f.properties?.id ?? ""), f]),
    );
    for (const f of tehsilFeatures) {
      const id = String(f.properties?.id ?? "");
      if (id && !currentTehsils.has(id)) report.tehsils.newIds.push(id);
    }
    for (const f of tehsilFeatures) {
      const id = String(f.properties?.id ?? "");
      const before = currentTehsils.get(id);
      if (!before) continue;
      const beforeKm2 = km2(before.geometry as GeoJSON.Geometry);
      const afterKm2 = km2(f.geometry as GeoJSON.Geometry);
      if (beforeKm2 == null || afterKm2 == null) continue;
      const deltaPct = beforeKm2 === 0 ? 0 : ((afterKm2 - beforeKm2) / beforeKm2) * 100;
      if (Math.abs(deltaPct) >= 5) {
        report.tehsils.areaChanges.push({
          id,
          name: String(f.properties?.name ?? id),
          beforeKm2: Math.round(beforeKm2 * 10) / 10,
          afterKm2: Math.round(afterKm2 * 10) / 10,
          deltaPct: Math.round(deltaPct * 10) / 10,
        });
      }
    }
  }

  report.ok = errors.length === 0;
  return {
    report,
    files: report.ok
      ? {
          districts: { type: "FeatureCollection", features: districtFeatures },
          tehsils: { type: "FeatureCollection", features: tehsilFeatures },
        }
      : null,
  };
}

/** Human-readable diff report (printed by the CLI). */
export function formatImportReport(report: ImportReport): string {
  const lines: string[] = [];
  lines.push(`Import ${report.ok ? "OK" : "REFUSED"} — ${report.errors.length} error(s), ${report.warnings.length} warning(s)`);
  if (report.errors.length > 0) {
    lines.push("", "Errors:");
    for (const error of report.errors) lines.push(`  ✗ ${error}`);
  }
  if (report.warnings.length > 0) {
    lines.push("", "Warnings:");
    for (const warning of report.warnings) lines.push(`  ! ${warning}`);
  }
  lines.push(
    "",
    `Districts: ${report.districts.matched} matched, ${report.districts.unmatched.length} unmatched, ` +
      `${report.districts.renamed.length} renamed, ${report.districts.areaChanges.length} area change(s) ≥1%`,
  );
  for (const change of report.districts.areaChanges) {
    lines.push(
      `  ~ ${change.id}: ${change.beforeKm2} → ${change.afterKm2} km² (${change.deltaPct > 0 ? "+" : ""}${change.deltaPct}%)`,
    );
  }
  for (const rename of report.districts.renamed) {
    lines.push(`  ✎ ${rename.id}: "${rename.from}" → "${rename.to}"`);
  }
  lines.push(
    "",
    `Tehsils: ${report.tehsils.matched} matched, ${report.tehsils.unmatched.length} unmatched, ` +
      `${report.tehsils.renamed.length} renamed, ${report.tehsils.areaChanges.length} area change(s) ≥5%`,
  );
  for (const change of report.tehsils.areaChanges.slice(0, 15)) {
    lines.push(
      `  ~ ${change.id}: ${change.beforeKm2} → ${change.afterKm2} km² (${change.deltaPct > 0 ? "+" : ""}${change.deltaPct}%)`,
    );
  }
  if (report.tehsils.missingIds.length > 0) {
    lines.push(
      `  - ${report.tehsils.missingIds.length} master tehsils have no polygon in this layer (boundary-pending).`,
    );
  }
  if (report.districts.missingIds.length > 0) {
    lines.push(`  - missing districts: ${report.districts.missingIds.join(", ")}`);
  }
  return lines.join("\n");
}
