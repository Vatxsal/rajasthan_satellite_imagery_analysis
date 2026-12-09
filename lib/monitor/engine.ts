/** Direct engine call for one watch area (no HTTP). Areas are <=100 km², so a
 *  native 10 m grid stays under the 2500 px Process API limit. */

import { runCompare, type CompareArtifact } from "@/lib/analysis/analyze";
import {
  CLASS,
  COMPOSITE_WINDOW_DAYS_DEFAULT,
  type CompareSpeckle,
  type Sensitivity,
} from "@/lib/analysis/config";
import type { ConfidenceTier } from "@/lib/analysis/types";
import { getServerEnv, resolveChangeRules } from "@/lib/env";
import { toUiPreset } from "./constants";
import { resolveDetectionSettings } from "./detectionSettings";
import { classKeyForCode, codesForClassKeys } from "./plan";
import type { WatchArea } from "./types";

export interface MonitorAnalysisResult {
  artifact: CompareArtifact;
  validPct: number;
}

function tierFromConfidence(confidence: number | null): ConfidenceTier | null {
  if (confidence === null) return null;
  if (confidence >= 75) return "high";
  if (confidence >= 55) return "medium";
  return "low";
}

function tierConfidence(tier: unknown): number | null {
  return tier === "high" ? 85 : tier === "medium" ? 65 : tier === "low" ? 45 : null;
}

export interface CandidatePatch {
  classKey: string;
  confidence: number | null;
  tier: ConfidenceTier | null;
  geometry: GeoJSON.Geometry;
  centroid: [number, number];
  bbox: [number, number, number, number];
  areaHa: number;
  signature?: Record<string, unknown> | null;
}

/** Converts the engine's patch vectors into monitoring candidates. */
export function candidatesFromArtifact(
  artifact: CompareArtifact,
  classes: readonly string[],
): CandidatePatch[] {
  const allowedCodes = new Set(
    codesForClassKeys(classes.length > 0 ? classes : ["builtup_increase", "veg_loss"]),
  );
  const out: CandidatePatch[] = [];
  for (const feature of artifact.patchVectors.features) {
    const props = (feature.properties ?? {}) as Record<string, unknown>;
    const classCode = Number(props.classCode);
    if (!allowedCodes.has(classCode) || classCode === CLASS.noChange || classCode === CLASS.masked) {
      continue;
    }
    const classKey = classKeyForCode(classCode);
    if (!classKey) continue;
    const geometry = feature.geometry;
    if (!geometry || (geometry.type !== "Polygon" && geometry.type !== "MultiPolygon")) continue;
    const centroid = Array.isArray(props.centroid) ? (props.centroid as number[]) : null;
    const bbox = Array.isArray(props.bbox) ? (props.bbox as number[]) : null;
    if (!centroid || centroid.length < 2 || !bbox || bbox.length < 4) continue;
    const areaHaValue = Number(props.areaHa) || 0;
    const confidencePct =
      typeof props.confidencePct === "number" && Number.isFinite(props.confidencePct)
        ? Math.round(props.confidencePct)
        : tierConfidence(props.confidence);
    const tier =
      (typeof props.confidence === "string" ? props.confidence : null) as ConfidenceTier | null;
    out.push({
      classKey,
      confidence: areaHaValue < 0.1 ? Math.min(confidencePct ?? 100, areaHaValue < 0.05 ? 40 : 55) : confidencePct,
      tier: tier ?? tierFromConfidence(confidencePct),
      geometry,
      centroid: [Number(centroid[0]), Number(centroid[1])],
      bbox: [Number(bbox[0]), Number(bbox[1]), Number(bbox[2]), Number(bbox[3])],
      areaHa: Number(props.areaHa) || 0,
      signature: props.signature
        ? {
            ...(props.signature as Record<string, unknown>),
            confidenceCap: areaHaValue < 0.1 ? (areaHaValue < 0.05 ? 40 : 55) : null,
          }
        : { confidenceCap: areaHaValue < 0.1 ? (areaHaValue < 0.05 ? 40 : 55) : null },
    });
  }
  return out;
}

export async function runMonitorAnalysis(
  area: WatchArea,
  dateA: string,
  dateB: string,
  onStage?: (stage: string) => void,
): Promise<MonitorAnalysisResult> {
  const env = getServerEnv();
  const { rules, engine } = resolveChangeRules(env);
  const detection = resolveDetectionSettings(area.detection_settings);
  const speckle: CompareSpeckle = "gentle";
  const artifact = await runCompare(
    {
      geometry: area.geometry,
      dateA,
      dateB,
      areaName: area.name,
      areaLevel: area.district ? "district" : "tehsil",
      areaId: area.id,
      sensitivity: (toUiPreset(area.preset) ?? "medium") as Sensitivity,
      minPatchHa: Math.max(area.min_patch_ha, 0.04),
      speckle,
      zones: null,
      engine,
      inputMode: "composite",
      compositeWindowDays: COMPOSITE_WINDOW_DAYS_DEFAULT,
      rules,
      sharpen: env.SHARPEN_SWIR,
      thresholds:
        detection.dNdbi !== undefined ||
        detection.dNdviMax !== undefined ||
        detection.maxMndwi !== undefined
          ? {
              ...(detection.dNdbi !== undefined ? { bareBuiltD: detection.dNdbi } : {}),
              ...(detection.dNdviMax !== undefined
                ? { bareBuiltNdviMax: detection.dNdviMax }
                : {}),
              ...(detection.maxMndwi !== undefined
                ? { bareBuiltMaxMndwi: detection.maxMndwi }
                : {}),
            }
          : undefined,
      evidencePlan:
        rules !== "legacy"
          ? { s1WindowDays: env.S1_ENABLED ? env.S1_WINDOW_DAYS : null, terrain: true }
          : null,
    },
    (stage) => onStage?.(stage),
  );
  return { artifact, validPct: artifact.result.validPct };
}
