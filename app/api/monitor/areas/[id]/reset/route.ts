import { NextResponse } from "next/server";
import { apiError, errorResponse } from "@/lib/server/api";
import { isMonitorError, requireMonitor } from "@/lib/monitor/api";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET /api/monitor/areas/[id]/reset — counts for the confirmation dialog. */
export async function GET(
  request: Request,
  { params }: { params: { id: string } },
): Promise<Response> {
  const access = await requireMonitor(request, "monitor.manage");
  if (isMonitorError(access)) return access;
  try {
    const area = await access.store.getArea(params.id);
    if (!area) throw apiError(404, "AREA_NOT_FOUND", "Watch area not found.");
    const events = await access.store.queryEvents({ areaId: params.id }, 1, 0);
    const runs = await access.store.listRuns(params.id, 1000);
    return NextResponse.json({ area: area.name, events: events.total, runs: runs.length });
  } catch (error) {
    return errorResponse(error);
  }
}

/** POST /api/monitor/areas/[id]/reset — delete events/observations/runs. */
export async function POST(
  request: Request,
  { params }: { params: { id: string } },
): Promise<Response> {
  const access = await requireMonitor(request, "monitor.manage", { mutating: true });
  if (isMonitorError(access)) return access;
  try {
    const area = await access.store.getArea(params.id);
    if (!area) throw apiError(404, "AREA_NOT_FOUND", "Watch area not found.");
    const deleted = await access.store.resetAreaResults(params.id);
    return NextResponse.json({ ok: true, ...deleted });
  } catch (error) {
    return errorResponse(error);
  }
}
