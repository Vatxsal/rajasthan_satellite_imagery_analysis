/** CLI: validate the administrative boundary dataset (see validation/boundaries.ts). */
import { validateAdminBoundaries } from "../validation/boundaries";

const { errors, warnings, metrics } = validateAdminBoundaries();
console.log("Administrative boundaries — data/admin");
console.log(
  `  districts ${metrics.districtCount} (polygons ${metrics.districtPolygons}) · ` +
    `tehsils ${metrics.tehsilCount} (${metrics.tehsilsWithBoundary} with boundary, ` +
    `${metrics.tehsilsPending} pending) · tehsil polygons ${metrics.tehsilPolygons}`,
);
if (warnings.length > 0) {
  console.log("\nWarnings:");
  for (const warning of warnings) console.log(`  ! ${warning}`);
}
if (errors.length > 0) {
  console.error("\nErrors:");
  for (const error of errors) console.error(`  ✗ ${error}`);
  process.exit(1);
}
console.log("\nAll boundary checks passed.");
