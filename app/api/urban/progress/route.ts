import { NextResponse } from "next/server";
import { z } from "zod";
import { errorResponse } from "@/lib/server/api";
import { isMonitorError, requireMonitor } from "@/lib/monitor/api";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request): Promise<Response> {
  const access = await requireMonitor(request, "monitor.view");
  if (isMonitorError(access)) return access;
  try {
    const areaId = z.string().uuid().parse(new URL(request.url).searchParams.get("areaId"));
    const runs = await access.store.listRuns(areaId, 1);
    const run = runs[0] ?? null;
    return NextResponse.json({
      run: run
        ? {
            id: run.id,
            status: run.status,
            stage: run.stage,
            error: run.error,
            date_a: run.date_a,
            date_b: run.date_b,
            finished_at: run.finished_at,
          }
        : null,
    });
  } catch (error) {
    return errorResponse(error);
  }
}
