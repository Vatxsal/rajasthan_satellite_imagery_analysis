/**
 * Area-id normalisation and the legacy-id alias map.
 *
 * The 2026 administrative dataset uses slug ids: districts are `ajmer`,
 * `sri-ganganagar`…; tehsils are `<district>--<tehsil>` (`ajmer--kishangarh`).
 * Older links, saved queries and shared shapes used the Census-era ids:
 * `d-jalor`, `t-ganganagar-anupgarh`, … — every incoming id is resolved here
 * through name normalisation (diacritics/case/punctuation-insensitive) plus a
 * small alias table for the districts that were renamed.
 *
 * Client-safe: imports only the JSON hierarchy (no server modules).
 */
import master from "@/data/admin/rajasthan_admin_master.json";

export type AdminBoundaryStatus =
  | "census2011_historic"
  | "pending_official_boundary"
  | "official";

export interface AdminTehsilRecord {
  id: string;
  name: string;
  name_hi?: string;
  boundary_status: AdminBoundaryStatus;
}

export interface AdminDistrictRecord {
  id: string;
  name: string;
  name_hi?: string;
  tehsils: AdminTehsilRecord[];
}

export interface AdminHierarchy {
  version?: string;
  source?: string;
  districts: AdminDistrictRecord[];
}

export const ADMIN_HIERARCHY = master as unknown as AdminHierarchy;

/** Lowercase, strip diacritics and every non-alphanumeric character. */
export function normalizeName(value: string): string {
  return String(value)
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]/g, "");
}

/**
 * Census-era district slug → 2026 slug. Only the renames; everything else
 * keeps its slug (d-ajmer → ajmer). Verified against the previous dataset:
 * 41 old ids ↔ 41 new ids, all matched by normalised name.
 */
const OLD_DISTRICT_SLUG_ALIASES: Record<string, string> = {
  chittaurgarh: "chittorgarh",
  dhaulpur: "dholpur",
  jalor: "jalore",
  jhunjhunun: "jhunjhunu",
  ganganagar: "sri-ganganagar",
  salumber: "salumbar",
};

const DISTRICT_BY_ID = new Map(ADMIN_HIERARCHY.districts.map((d) => [d.id, d]));
const DISTRICT_BY_NORM_NAME = new Map(
  ADMIN_HIERARCHY.districts.map((d) => [normalizeName(d.name), d]),
);

/**
 * Census-era tehsil spellings → 2026 master names (normalised keys). Curated
 * by diffing the previous dataset's 224 tehsil ids against the master; the
 * rest resolve by normalised name directly. Tehsils that no longer exist
 * (Vijainagar, Kalinjara, Khandar) intentionally stay unresolved.
 */
export const TEHSIL_NAME_ALIASES: Record<string, string> = {
  karanpur: "Sri Karanpur",
  srimadhopur: "Shri Madhopur",
  ladnu: "Ladnun",
  dungargarh: "Sri Dungargarh",
  gharsana: "Ghadsana",
  jhunjhunun: "Jhunjhunu",
  barisadri: "Badi Sadri",
  chhotisadri: "Chhoti Sadri",
  railmagra: "Relmagra",
  dhaulpur: "Dholpur",
  amber: "Amer",
  phulerahqsambhar: "Phulera",
  phalsiya: "Phalasia",
  reodar: "Revdar",
  gangapur: "Gangapur City",
  gudhamalani: "Gudha Malani",
  jalor: "Jalore",
  sheoganj: "Shivganj",
  lachhmangarh: "Laxmangarh",
};

/** Resolve a tehsil NAME (not id) through the alias table + normalisation. */
export function resolveTehsilName(name: string): string {
  const normalized = normalizeName(name);
  return TEHSIL_NAME_ALIASES[normalized] ?? name;
}

/** Drop legacy disambiguation suffixes like `-2`, `-1`, `-1-2`, `1`. */
function stripLegacySuffix(slug: string): string {
  return slug.replace(/-(1|2)(-1|-2)?$/i, "").replace(/[0-9]+$/i, "");
}

interface TehsilLookup {
  id: string;
  districtId: string;
  record: AdminTehsilRecord;
}

const TEHSILS: TehsilLookup[] = ADMIN_HIERARCHY.districts.flatMap((district) =>
  district.tehsils.map((record) => ({ id: record.id, districtId: district.id, record })),
);
const TEHSIL_BY_ID = new Map(TEHSILS.map((t) => [t.id, t]));
const TEHSILS_BY_DISTRICT = new Map<string, TehsilLookup[]>();
const TEHSILS_BY_NORM_NAME = new Map<string, TehsilLookup[]>();
for (const tehsil of TEHSILS) {
  const list = TEHSILS_BY_DISTRICT.get(tehsil.districtId) ?? [];
  list.push(tehsil);
  TEHSILS_BY_DISTRICT.set(tehsil.districtId, list);
  const key = normalizeName(tehsil.record.name);
  const byName = TEHSILS_BY_NORM_NAME.get(key) ?? [];
  byName.push(tehsil);
  TEHSILS_BY_NORM_NAME.set(key, byName);
}

/** Resolve any district id (new slug, old `d-` slug, or plain old slug). */
export function resolveDistrictId(rawId: string): string | null {
  const id = String(rawId ?? "").trim();
  if (!id) return null;
  if (DISTRICT_BY_ID.has(id)) return id;
  const stripped = id.replace(/^d-/, "");
  if (DISTRICT_BY_ID.has(stripped)) return stripped;
  const aliased = OLD_DISTRICT_SLUG_ALIASES[stripped] ?? stripped;
  if (DISTRICT_BY_ID.has(aliased)) return aliased;
  const byName = DISTRICT_BY_NORM_NAME.get(normalizeName(aliased));
  return byName?.id ?? null;
}

/**
 * Resolve any tehsil id: the new `<district>--<tehsil>` form, or a legacy
 * `t-<district>-<tehsil>` id. Legacy names match by normalised name (plus the
 * alias table) inside the (aliased) district first, then uniquely across the
 * state. Returns null for ids that no longer exist (e.g. Khandar).
 */
export function resolveTehsilId(rawId: string): string | null {
  const id = String(rawId ?? "").trim();
  if (!id) return null;
  if (TEHSIL_BY_ID.has(id)) return id;
  if (!id.startsWith("t-")) return null;
  const body = id.slice(2);

  const lookupName = (rawName: string): TehsilLookup[] => {
    const cleaned = stripLegacySuffix(rawName);
    const alias = resolveTehsilName(cleaned.replace(/-/g, " "));
    const matches = TEHSILS_BY_NORM_NAME.get(normalizeName(alias)) ?? [];
    if (matches.length > 0) return matches;
    // Undashed spelling variants ("Kishangarh Bas" ↔ "kishangarh-bas").
    return TEHSILS_BY_NORM_NAME.get(normalizeName(cleaned)) ?? [];
  };

  // Pass 1: legacy ids are `t-<district-slug>-<tehsil-slug>`; both slugs may
  // contain hyphens, so try every split and prefer a resolvable district.
  let hintedDistrict: string | null = null;
  for (let cut = 1; cut < body.length - 1; cut++) {
    if (body[cut] !== "-") continue;
    const districtId = resolveDistrictId(`d-${body.slice(0, cut)}`);
    if (!districtId) continue;
    hintedDistrict ??= districtId;
    const inDistrict = lookupName(body.slice(cut + 1)).find(
      (t) => t.districtId === districtId,
    );
    if (inDistrict) return inDistrict.id;
  }

  // Pass 2: unique state-wide match on the name part of any split.
  for (let cut = 1; cut < body.length - 1; cut++) {
    if (body[cut] !== "-") continue;
    const matches = lookupName(body.slice(cut + 1));
    if (matches.length === 1) return matches[0]!.id;
    if (matches.length > 1) {
      if (hintedDistrict) {
        const hit = matches.find((m) => m.districtId === hintedDistrict);
        if (hit) return hit.id;
      }
      // Same-name district (e.g. Pratapgarh tehsil inside Pratapgarh district)
      // beats same-name tehsils elsewhere.
      const sameNameDistrict = matches.find(
        (m) =>
          normalizeName(DISTRICT_BY_ID.get(m.districtId)?.name ?? "") ===
          normalizeName(m.record.name),
      );
      if (sameNameDistrict) return sameNameDistrict.id;
    }
  }
  // Pass 3: the whole body minus the district prefix already tried above —
  // last resort, a unique match on the final segment (tehsil-only ids).
  const tailMatches = lookupName(body.slice(body.lastIndexOf("-") + 1));
  if (tailMatches.length === 1) return tailMatches[0]!.id;
  return null;
}

/** Resolve either level ('district' | 'tehsil') of legacy/new id. */
export function resolveAreaId(
  level: "district" | "tehsil",
  rawId: string,
): string | null {
  return level === "district" ? resolveDistrictId(rawId) : resolveTehsilId(rawId);
}

/** Master district record (all tehsils, including boundary-pending ones). */
export function districtRecord(districtId: string): AdminDistrictRecord | null {
  return DISTRICT_BY_ID.get(districtId) ?? null;
}

/** Master tehsil record + its district (all tehsils, polygons or not). */
export function tehsilRecord(
  tehsilId: string,
): { districtId: string; record: AdminTehsilRecord } | null {
  const hit = TEHSIL_BY_ID.get(tehsilId);
  return hit ? { districtId: hit.districtId, record: hit.record } : null;
}

/** All tehsils of a district from the master (pending ones included). */
export function tehsilRecordsForDistrict(districtId: string): AdminTehsilRecord[] {
  return (TEHSILS_BY_DISTRICT.get(districtId) ?? []).map((t) => t.record);
}

/** True when a tehsil has no official/loaded polygon (cannot be analysed). */
export function isBoundaryPending(status: AdminBoundaryStatus): boolean {
  return status === "pending_official_boundary";
}
