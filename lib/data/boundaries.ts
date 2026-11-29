import { booleanValid, feature } from "@turf/turf";
import masterDistrictsFc from "@/data/admin/districts_41_derived.geojson";
import masterTehsilsFc from "@/data/admin/tehsils_census2011_matched.geojson";
import stateOutlineFc from "@/data/admin/rajasthan_outline.geojson";
import mockIlrsFc from "@/data/mock/ilrs.geojson";
import { ADMIN_HIERARCHY, districtRecord, isBoundaryPending } from "./areaIds";

export {
  ADMIN_HIERARCHY,
  districtRecord,
  isBoundaryPending,
  normalizeName,
  resolveAreaId,
  resolveDistrictId,
  resolveTehsilId,
  tehsilRecord,
  tehsilRecordsForDistrict,
  type AdminBoundaryStatus,
  type AdminDistrictRecord,
  type AdminTehsilRecord,
} from "./areaIds";

/**
 * Active administrative boundaries (2026 dataset, prepared from
 * District_Tehsil_Master.xlsx + Census 2011 / LGD polygons):
 *
 *  - 41 districts     -> data/admin/districts_41_derived.geojson
 *                        (derived by dissolving Census 2011 sub-district
 *                         polygons - NOT the official district layer)
 *  - 424 tehsils      -> data/admin/rajasthan_admin_master.json (hierarchy,
 *                        names, boundary_status; 111 pending, no polygon)
 *  - 313 tehsil polys -> data/admin/tehsils_census2011_matched.geojson
 *                        (historic Census 2011 extents, marked as such)
 *  - state outline    -> data/admin/rajasthan_outline.geojson
 *
 * Every count shown in the UI/README derives from these files through
 * ADMIN_COUNTS - never hard-coded.
 */

type FeatureCollection = GeoJSON.FeatureCollection;

/**
 * GeoJSON RFC 7946 winding: exterior rings CCW, holes CW. Sentinel Hub's
 * geometry mask treats clockwise exteriors as holes - yielding fully
 * transparent renders - so normalise once at load.
 */
function ringSignedArea(ring: number[][]): number {
  let sum = 0;
  for (let i = 0; i < ring.length - 1; i += 1) {
    sum += ring[i]![0]! * ring[i + 1]![1]! - ring[i + 1]![0]! * ring[i]![1]!;
  }
  return sum;
}

function orientRing(ring: number[][], exterior: boolean): number[][] {
  const isCcw = ringSignedArea(ring) > 0;
  const wantCcw = exterior;
  return isCcw === wantCcw ? ring : [...ring].reverse();
}

function normalizeGeometry(geometry: GeoJSON.Geometry): GeoJSON.Geometry {
  if (geometry.type === "Polygon") {
    return {
      type: "Polygon",
      coordinates: geometry.coordinates.map((ring, i) => orientRing(ring, i === 0)),
    };
  }
  if (geometry.type === "MultiPolygon") {
    return {
      type: "MultiPolygon",
      coordinates: geometry.coordinates.map((poly) =>
        poly.map((ring, i) => orientRing(ring, i === 0)),
      ),
    };
  }
  return geometry;
}

/**
 * NOTE: one shipped district polygon (the Beawar district) self-intersects in
 * the prepared dataset (reported by the validator, see docs/admin-data.md).
 * It is kept as shipped - buffer repairs were tested and distorted its area
 * by hundreds of km2 - so the defect stays visible instead of silent.
 */
function orientFeatureCollection(fc: FeatureCollection): FeatureCollection {
  return {
    type: "FeatureCollection",
    features: fc.features.map((f) => ({
      ...f,
      geometry: f.geometry ? normalizeGeometry(f.geometry) : f.geometry,
    })),
  };
}

/** District polygons with the master hierarchy counts merged into properties. */
const districtFeatures = (masterDistrictsFc as FeatureCollection).features.map((f) => {
  const props = (f.properties ?? {}) as Record<string, unknown>;
  const id = String(props.id ?? "");
  const record = districtRecord(id);
  const tehsils = record?.tehsils ?? [];
  return {
    ...f,
    properties: {
      ...props,
      id,
      name: String(props.name ?? record?.name ?? id),
      name_hi: props.name_hi ?? record?.name_hi ?? null,
      boundary_status: "derived_from_census2011_tehsils",
      tehsils_total: tehsils.length,
      tehsils_with_boundary: tehsils.filter(
        (t) => !isBoundaryPending(t.boundary_status),
      ).length,
    },
  };
});

export const districtsFc: FeatureCollection = orientFeatureCollection({
  type: "FeatureCollection",
  features: districtFeatures,
});

export const tehsilsFc: FeatureCollection = orientFeatureCollection(
  masterTehsilsFc as FeatureCollection,
);

export const ilrsFc: FeatureCollection = mockIlrsFc as FeatureCollection;
export const stateOutline: FeatureCollection = stateOutlineFc as FeatureCollection;

/** Dataset counts - every displayed number derives from these. */
export const ADMIN_COUNTS = (() => {
  const districts = ADMIN_HIERARCHY.districts.length;
  let tehsils = 0;
  let tehsilsWithBoundary = 0;
  for (const district of ADMIN_HIERARCHY.districts) {
    tehsils += district.tehsils.length;
    tehsilsWithBoundary += district.tehsils.filter(
      (t) => !isBoundaryPending(t.boundary_status),
    ).length;
  }
  return {
    districts,
    tehsils,
    tehsilsWithBoundary,
    tehsilsPending: tehsils - tehsilsWithBoundary,
    districtPolygons: districtsFc.features.length,
    tehsilPolygons: tehsilsFc.features.length,
  } as const;
})();

/** True when the shipped dataset provides real polygons (always, since 2026). */
export const usingRealBoundaries = districtsFc.features.length > 0;

/**
 * Warn (once per load) about invalid or self-intersecting boundary geometry
 * so bad source data is visible in the console instead of failing renders.
 */
function warnInvalidGeometries(fc: FeatureCollection, label: string): void {
  const seen = new Set<string>();
  for (const f of fc.features) {
    if (!f.geometry) continue;
    const name = String((f.properties as Record<string, unknown> | null)?.name ?? "?");
    const key = `${label}:${name}`;
    if (seen.has(key)) continue;
    seen.add(key);
    try {
      const valid = booleanValid(feature(f.geometry) as Parameters<typeof booleanValid>[0]);
      if (!valid) {
        // eslint-disable-next-line no-console -- data-quality warning
        console.warn(`[boundaries] ${label} "${name}" geometry is invalid or self-intersecting.`);
      }
    } catch (error) {
      // eslint-disable-next-line no-console -- data-quality warning
      console.warn(`[boundaries] ${label} "${name}" geometry failed validation:`, error);
    }
  }
}

warnInvalidGeometries(districtsFc, "district");
warnInvalidGeometries(tehsilsFc, "tehsil");
