/** zod validation for watch-area creation/editing (matches monitoring_schema.sql). */

import { z } from "zod";
import { bboxAreaKm2, bboxFromGeometry } from "@/lib/cdse/geometry";
import {
  MONITOR_CLASS_KEYS,
  MONITOR_LIMITS,
  PRESET_DB_VALUES,
  toDbPreset,
} from "./constants";
import { geometryAreaHa } from "./plan";
import { detectionSettingsSchema } from "./detectionSettings";

export const polygonSchema = z.object({
  type: z.literal("Polygon"),
  coordinates: z.array(z.array(z.array(z.number()))).min(1),
});

const presetSchema = z.preprocess(
  (value) => toDbPreset(typeof value === "string" ? value : undefined),
  z.enum(PRESET_DB_VALUES),
);

const baseAreaSchema = z.object({
  name: z.string().trim().min(1, "Name is required").max(MONITOR_LIMITS.nameMax),
  description: z.string().trim().max(MONITOR_LIMITS.descriptionMax).optional(),
  geometry: polygonSchema,
  district: z.string().trim().max(120).nullish(),
  tehsil: z.string().trim().max(120).nullish(),
  cadenceDays: z.coerce
    .number()
    .int()
    .min(MONITOR_LIMITS.cadenceMin)
    .max(MONITOR_LIMITS.cadenceMax)
    .default(14),
  baselineDays: z.coerce
    .number()
    .int()
    .min(MONITOR_LIMITS.baselineMin)
    .max(MONITOR_LIMITS.baselineMax)
    .default(45),
  preset: presetSchema.default("medium"),
  minPatchHa: z.coerce
    .number()
    .min(MONITOR_LIMITS.minPatchMin)
    .max(MONITOR_LIMITS.minPatchMax)
    .default(0.25),
  classes: z
    .array(z.enum(MONITOR_CLASS_KEYS))
    .min(1, "Choose at least one class")
    .default(["builtup_increase", "veg_loss"]),
  enabled: z.boolean().default(true),
  detectionSettings: detectionSettingsSchema.optional(),
});

export type AreaInput = z.infer<typeof baseAreaSchema>;

export const areaCreateSchema = baseAreaSchema;
export const areaUpdateSchema = baseAreaSchema.partial();

function ringClosed(coords: number[][]): boolean {
  if (coords.length < 4) return false;
  const first = coords[0];
  const last = coords[coords.length - 1];
  return first[0] === last[0] && first[1] === last[1];
}

export interface DerivedArea {
  bbox: [number, number, number, number];
  areaHa: number;
  areaKm2: number;
}

/** Validates the polygon + size limits and derives bbox/area. */
export function deriveArea(
  geometry: GeoJSON.Polygon,
  limits: { maxKm2: number; maxSideKm: number },
): DerivedArea {
  if (!geometry.coordinates.every(ringClosed)) {
    throw Object.assign(new Error("The area outline is not a closed polygon."), {
      status: 400,
      code: "INVALID_GEOMETRY",
    });
  }
  const bbox = bboxFromGeometry(geometry);
  if (!bbox) {
    throw Object.assign(new Error("The area outline has no coordinates."), {
      status: 400,
      code: "INVALID_GEOMETRY",
    });
  }
  const areaKm2 = bboxAreaKm2(bbox);
  if (areaKm2 > limits.maxKm2) {
    throw Object.assign(new Error(`Watch areas are limited to ${limits.maxKm2} km².`), {
      status: 400,
      code: "AREA_TOO_LARGE",
    });
  }
  const midLat = (((bbox[1] + bbox[3]) / 2) * Math.PI) / 180;
  const widthKm = ((bbox[2] - bbox[0]) * 111_320 * Math.cos(midLat)) / 1000;
  const heightKm = ((bbox[3] - bbox[1]) * 110_574) / 1000;
  if (Math.max(widthKm, heightKm) > limits.maxSideKm) {
    throw Object.assign(
      new Error(`The area's bounding box may be at most ${limits.maxSideKm} km per side.`),
      { status: 400, code: "AREA_TOO_LARGE" },
    );
  }
  const areaHa = geometryAreaHa(geometry);
  if (!(areaHa > 0)) {
    throw Object.assign(new Error("The area outline is empty."), {
      status: 400,
      code: "INVALID_GEOMETRY",
    });
  }
  return { bbox, areaHa: Math.round(areaHa * 100) / 100, areaKm2: Math.round(areaKm2 * 100) / 100 };
}
