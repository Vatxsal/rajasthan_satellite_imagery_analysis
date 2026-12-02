import { NextResponse } from "next/server";
import { apiError, errorResponse } from "@/lib/server/api";
import { isMonitorError, requireMonitor } from "@/lib/monitor/api";
import { runMonitorArea } from "@/lib/monitor/run";

export const runtime = "nodejs";
export const maxDuration = 300;
export const dynamic = "force-dynamic";

/**
 * POST /api/monitor/areas/[id]/run — run the same job for one area now.
 * Uses the same DB lease as the cron (409 when another run holds it) and the
 * analyze rate bucket; the loop itself is not involved.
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
    const area = await access.store.getArea(params.id);
    if (!area) throw apiError(404, "AREA_NOT_FOUND", "Watch area not found.");
    const leased = await access.store.leaseArea(params.id);
    if (!leased) throw apiError(409, "ALREADY_RUNNING", "This area is already being analysed.");
    const settings = await access.store.getSettings();
    const result = await runMonitorArea(area, "manual", {
      store: access.store,
      env: access.env,
      now: () => new Date(),
    }, settings);
    return NextResponse.json(result);
  } catch (error) {
    return errorResponse(error);
  }
}
