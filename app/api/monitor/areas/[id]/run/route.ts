import { NextResponse } from "next/server";
import { z } from "zod";
import { apiError, errorResponse } from "@/lib/server/api";
import { isMonitorError, requireMonitor } from "@/lib/monitor/api";
import {
  cleanupStaleWork,
  processPendingWork,
  runMonitorArea,
} from "@/lib/monitor/run";

export const runtime = "nodejs";
export const maxDuration = 300;
export const dynamic = "force-dynamic";

const bodySchema = z
  .object({
    dateA: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
    dateB: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  })
  .refine((value) => Boolean(value.dateA) === Boolean(value.dateB), {
    message: "Provide both dateA and dateB, or neither.",
  });

/**
 * POST /api/monitor/areas/[id]/run — run the same job for one area now.
 * Stale locks/runs are cleaned first, pending evidence/digests are completed,
 * then the 15-minute lease is taken (409 only while a fresh lease is held).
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
    const body = bodySchema.parse(await request.json().catch(() => ({})));
    await cleanupStaleWork(access.store, new Date());
    const area = await access.store.getArea(params.id);
    if (!area) throw apiError(404, "AREA_NOT_FOUND", "Watch area not found.");
    const settings = await access.store.getSettings();
    const deadlineAt = Date.now() + access.env.MONITOR_TIME_BUDGET_SECONDS * 1000;
    const deps = { store: access.store, env: access.env, now: () => new Date() };
    // Finish anything left pending by a killed run before starting new work.
    await processPendingWork(
      access.store,
      access.env,
      settings,
      new Date(),
      deadlineAt,
      deps,
      params.id,
    );
    const leased = await access.store.acquireLease(params.id, new Date());
    if (!leased) throw apiError(409, "ALREADY_RUNNING", "This area is already being analysed.");
    const result = await runMonitorArea(area, "manual", deps, settings, {
      deadlineAt,
      dateA: body.dateA,
      dateB: body.dateB,
    });
    return NextResponse.json(result);
  } catch (error) {
    return errorResponse(error);
  }
}
