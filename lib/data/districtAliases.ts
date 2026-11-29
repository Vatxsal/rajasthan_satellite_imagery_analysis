/**
 * Legacy area-id compatibility — Census-era ids (`d-jalor`,
 * `t-ganganagar-anupgarh`) keep resolving against the 2026 dataset through
 * normalised names + the district rename aliases. The full mapping lives in
 * lib/data/areaIds.ts (shared with the client).
 */
export {
  normalizeName,
  resolveAreaId,
  resolveDistrictId,
  resolveTehsilId,
} from "./areaIds";
