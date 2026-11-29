/**
 * Landing-page facts, computed from the shipped admin dataset (never
 * hard-coded): 41 districts, 424 tehsils, of which those with a polygon can be
 * analysed. Server-only (reads the files with fs); guarded by
 * scripts/boundaries.test.ts.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";

export interface LandingFacts {
  districtCount: number;
  tehsilCount: number;
  tehsilsWithBoundary: number;
}

interface AdminMasterFile {
  districts: Array<{ id: string; tehsils: Array<{ id: string; boundary_status: string }> }>;
}

let cached: LandingFacts | null = null;

export function loadLandingFacts(root: string = process.cwd()): LandingFacts {
  if (cached) return cached;
  const master = JSON.parse(
    readFileSync(join(root, "data", "admin", "rajasthan_admin_master.json"), "utf8"),
  ) as AdminMasterFile;
  const tehsils = master.districts.flatMap((district) => district.tehsils);
  cached = {
    districtCount: master.districts.length,
    tehsilCount: tehsils.length,
    tehsilsWithBoundary: tehsils.filter(
      (tehsil) => tehsil.boundary_status !== "pending_official_boundary",
    ).length,
  };
  return cached;
}
