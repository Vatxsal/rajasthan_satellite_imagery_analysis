/**
 * Administrative-boundary validation (2026 dataset in data/admin/).
 *
 * Checks the master hierarchy (41 districts, 424 tehsils, unique slug ids,
 * `<district>--<tehsil>` tehsil ids, every tehsil's district exists), the
 * polygon files (41 districts, 313 tehsils, every polygon id in the master,
 * boundary_status values, RFC 7946 winding, valid geometry) and the library
 * attribution strings. Read-only.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { booleanValid, feature } from "@turf/turf";

export interface AdminBoundaryMetrics {
  districtCount: number;
  tehsilCount: number;
  tehsilsWithBoundary: number;
  tehsilsPending: number;
  districtPolygons: number;
  tehsilPolygons: number;
  uniqueDistrictIds: number;
  uniqueTehsilIds: number;
  /** Tehsil ids whose prefix district is not in the master. */
  orphanTehsils: string[];
  /** Pending tehsils that still carry a polygon (must be none). */
  pendingWithPolygon: string[];
  /** Polygon ids missing from the master. */
  polygonsWithoutMaster: string[];
  /** Invalid / self-intersecting polygons in the shipped files. */
  invalidGeometries: string[];
  /** Exterior rings NOT counter-clockwise (RFC 7946) in the shipped files. */
  windingIssues: string[];
  districtStatusOk: boolean;
  tehsilStatusOk: boolean;
}

export interface AdminBoundaryResult {
  errors: string[];
  warnings: string[];
  metrics: AdminBoundaryMetrics;
}

interface MasterFile {
  districts: Array<{
    id: string;
    name: string;
    tehsils: Array<{ id: string; name: string; boundary_status: string }>;
  }>;
}

interface Fc {
  features: Array<{
    geometry: GeoJSON.Geometry | null;
    properties: Record<string, unknown> | null;
  }>;
}

function readJson(root: string, ...parts: string[]): unknown {
  return JSON.parse(readFileSync(join(root, ...parts), "utf8"));
}

function ringSignedArea(ring: number[][]): number {
  let sum = 0;
  for (let i = 0; i < ring.length - 1; i += 1) {
    sum += ring[i]![0]! * ring[i + 1]![1]! - ring[i + 1]![0]! * ring[i]![1]!;
  }
  return sum;
}

/** RFC 7946: exteriors counter-clockwise. */
function windingOk(geometry: GeoJSON.Geometry | null): boolean {
  if (!geometry) return false;
  const polygons =
    geometry.type === "Polygon"
      ? [geometry.coordinates]
      : geometry.type === "MultiPolygon"
        ? geometry.coordinates
        : null;
  if (!polygons) return false;
  return polygons.every((polygon) =>
    polygon.every((ring, i) => {
      const ccw = ringSignedArea(ring as number[][]) > 0;
      return i === 0 ? ccw : !ccw;
    }),
  );
}

/** Geometry validity (turf booleanValid - the repo's established check). */
function valid(geometry: GeoJSON.Geometry | null): boolean {
  if (!geometry) return false;
  try {
    return booleanValid(feature(geometry) as Parameters<typeof booleanValid>[0]);
  } catch {
    return false;
  }
}

export function validateAdminBoundaries(root = process.cwd()): AdminBoundaryResult {
  const errors: string[] = [];
  const warnings: string[] = [];
  const master = readJson(root, "data", "admin", "rajasthan_admin_master.json") as MasterFile;
  const districtsFc = readJson(root, "data", "admin", "districts_41_derived.geojson") as Fc;
  const tehsilsFc = readJson(root, "data", "admin", "tehsils_census2011_matched.geojson") as Fc;

  const masterTehsils = master.districts.flatMap((d) =>
    d.tehsils.map((t) => ({ ...t, districtId: d.id })),
  );
  const tehsilById = new Map(masterTehsils.map((t) => [t.id, t]));

  const uniqueDistrictIds = new Set(master.districts.map((d) => d.id)).size;
  const uniqueTehsilIds = new Set(masterTehsils.map((t) => t.id)).size;
  if (uniqueDistrictIds !== master.districts.length) errors.push("duplicate district ids");
  if (uniqueTehsilIds !== masterTehsils.length) errors.push("duplicate tehsil ids");

  const orphanTehsils: string[] = [];
  for (const tehsil of masterTehsils) {
    if (!tehsil.id.startsWith(`${tehsil.districtId}--`)) {
      errors.push(`tehsil id "${tehsil.id}" is not <district>--<tehsil>`);
    }
    if (!master.districts.some((d) => d.id === tehsil.districtId)) {
      orphanTehsils.push(tehsil.id);
    }
  }

  const tehsilsPending = masterTehsils.filter(
    (t) => t.boundary_status === "pending_official_boundary",
  ).length;
  const tehsilsWithBoundary = masterTehsils.length - tehsilsPending;

  if (master.districts.length !== 41) {
    errors.push(`expected 41 districts, got ${master.districts.length}`);
  }
  if (masterTehsils.length !== 424) {
    errors.push(`expected 424 tehsils, got ${masterTehsils.length}`);
  }
  if (districtsFc.features.length !== 41) {
    errors.push(`expected 41 district polygons, got ${districtsFc.features.length}`);
  }
  if (tehsilsFc.features.length !== tehsilsWithBoundary) {
    errors.push(
      `expected ${tehsilsWithBoundary} tehsil polygons (one per non-pending tehsil), got ${tehsilsFc.features.length}`,
    );
  }

  const polygonsWithoutMaster: string[] = [];
  const pendingWithPolygon: string[] = [];
  const invalidGeometries: string[] = [];
  const windingIssues: string[] = [];
  let districtStatusOk = true;
  let tehsilStatusOk = true;

  for (const f of districtsFc.features) {
    const id = String(f.properties?.id ?? "");
    if (!master.districts.some((d) => d.id === id)) polygonsWithoutMaster.push(`district:${id}`);
    if (f.properties?.boundary_status !== "derived_from_census2011_tehsils") {
      districtStatusOk = false;
    }
    if (!valid(f.geometry)) invalidGeometries.push(`district:${id}`);
    if (!windingOk(f.geometry)) windingIssues.push(`district:${id}`);
  }
  for (const f of tehsilsFc.features) {
    const id = String(f.properties?.id ?? "");
    const record = tehsilById.get(id);
    if (!record) polygonsWithoutMaster.push(`tehsil:${id}`);
    else if (record.boundary_status === "pending_official_boundary") pendingWithPolygon.push(id);
    if (f.properties?.boundary_status !== "census2011_historic") tehsilStatusOk = false;
    if (!valid(f.geometry)) invalidGeometries.push(`tehsil:${id}`);
    if (!windingOk(f.geometry)) windingIssues.push(`tehsil:${id}`);
  }
  if (polygonsWithoutMaster.length > 0) {
    errors.push(`polygons without a master record: ${polygonsWithoutMaster.slice(0, 5).join(", ")}`);
  }
  if (pendingWithPolygon.length > 0) {
    errors.push(
      `boundary-pending tehsils still carry polygons: ${pendingWithPolygon.slice(0, 5).join(", ")}`,
    );
  }
  if (invalidGeometries.length > 0) {
    warnings.push(
      `${invalidGeometries.length} shipped polygon(s) are invalid (self-intersecting): ` +
        `${invalidGeometries.slice(0, 5).join(", ")} - kept as shipped; see docs/admin-data.md`,
    );
  }
  if (windingIssues.length > 0) {
    warnings.push(
      `${windingIssues.length} polygons are not RFC-7946 wound; the loader fixes them at runtime`,
    );
  }
  if (!districtStatusOk) {
    errors.push('district boundary_status must be "derived_from_census2011_tehsils"');
  }
  if (!tehsilStatusOk) errors.push('tehsil boundary_status must be "census2011_historic"');

  if (tehsilsPending === 0) warnings.push("no boundary-pending tehsils - did the master change?");

  return {
    errors,
    warnings,
    metrics: {
      districtCount: master.districts.length,
      tehsilCount: masterTehsils.length,
      tehsilsWithBoundary,
      tehsilsPending,
      districtPolygons: districtsFc.features.length,
      tehsilPolygons: tehsilsFc.features.length,
      uniqueDistrictIds,
      uniqueTehsilIds,
      orphanTehsils,
      pendingWithPolygon,
      polygonsWithoutMaster,
      invalidGeometries,
      windingIssues,
      districtStatusOk,
      tehsilStatusOk,
    },
  };
}
