import { NextResponse } from "next/server";
import { z } from "zod";
import { apiError, errorResponse, readJsonBody } from "@/lib/server/api";
import { isMonitorError, requireMonitor } from "@/lib/monitor/api";
import { candidatesFromArtifact, runMonitorAnalysis } from "@/lib/monitor/engine";
import { detectionSettingsSchema, resolveDetectionSettings } from "@/lib/monitor/detectionSettings";
import { findDuplicate } from "@/lib/monitor/plan";
import type { WatchArea } from "@/lib/monitor/types";

export const runtime = "nodejs";
export const maxDuration = 120;
export const dynamic = "force-dynamic";

const bodySchema = z
  .object({ detectionSettings: detectionSettingsSchema.optional() })
  .strict();

/**
 * POST /api/monitor/areas/[id]/preview-settings — dry run of the area's last
 * successful date pair with proposed settings. No events saved, no email.
 */
export async function POST(
  request: Request,
  { params }: { params: { id: string } },
): Promise<Response> {
  const access = await requireMonitor(request, "monitor.manage", {
    mutating: true,
    rateKind: "compare",
  });
  if (isMonitorError(access)) return access;
  try {
    const body = await readJsonBody(request, (raw) => bodySchema.parse(raw));
    const area = await access.store.getArea(params.id);
    if (!area) throw apiError(404, "AREA_NOT_FOUND", "Watch area not found.");
    const runs = await access.store.listRuns(area.id, 5);
    const run = runs.find(
      (item) => item.status === "succeeded" && item.date_a && item.date_b,
    );
    if (!run?.date_a || !run.date_b) {
      throw apiError(409, "NO_SUCCESSFUL_RUN", "This area has no successful run to preview yet.");
    }
    const proposed: WatchArea = {
      ...area,
      detection_settings: {
        ...(area.detection_settings ?? {}),
        ...(body.detectionSettings ?? {}),
      },
    };
    const detection = resolveDetectionSettings(proposed.detection_settings);
    const analysis = await runMonitorAnalysis(proposed, run.date_a, run.date_b);
    const candidates = candidatesFromArtifact(analysis.artifact, area.classes).filter(
      (candidate) =>
        candidate.areaHa >= detection.minEventHa &&
        (candidate.confidence ?? 0) >= detection.minConfidence,
    );
    const existing = await access.store.listAreaEvents(area.id);
    const matches = existing.map((event) => ({
      geometry: event.geometry,
      centroid: [event.centroid_lng, event.centroid_lat] as [number, number],
    }));
    let stayCount = 0;
    const newCandidates = [];
    for (const candidate of candidates) {
      const match = findDuplicate(candidate, matches);
      if (match !== null) stayCount += 1;
      else newCandidates.push(candidate);
    }
    const matchedIds = new Set<number>();
    for (const candidate of candidates) {
      const match = findDuplicate(candidate, matches);
      if (match !== null) matchedIds.add(match);
    }
    const removedCount = existing.filter((_, index) => !matchedIds.has(index)).length;
    return NextResponse.json({
      dryRun: true,
      dateA: run.date_a,
      dateB: run.date_b,
      newCount: newCandidates.length,
      removedCount,
      stayCount,
      puEstimate: analysis.artifact.result.metadata.estimatedPu ?? null,
      analysedPct: analysis.validPct,
      events: newCandidates.slice(0, 50).map((candidate) => ({
        centroid: candidate.centroid,
        areaHa: candidate.areaHa,
        classKey: candidate.classKey,
        confidence: candidate.confidence,
      })),
    });
  } catch (error) {
    return errorResponse(error);
  }
}
