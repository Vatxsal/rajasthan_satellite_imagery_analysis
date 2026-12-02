import { NextResponse } from "next/server";
import { apiError, errorResponse } from "@/lib/server/api";
import { isMonitorError, requireMonitor } from "@/lib/monitor/api";
import { releaseAreaLock } from "@/lib/monitor/run";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** POST /api/monitor/areas/[id]/release — clears a lock (Release lock button). */
export async function POST(
  request: Request,
  { params }: { params: { id: string } },
): Promise<Response> {
  const access = await requireMonitor(request, "monitor.manage", { mutating: true });
  if (isMonitorError(access)) return access;
  try {
    const area = await access.store.getArea(params.id);
    if (!area) throw apiError(404, "AREA_NOT_FOUND", "Watch area not found.");
    await releaseAreaLock(access.store, params.id, "Released manually");
    return NextResponse.json({ ok: true });
  } catch (error) {
    return errorResponse(error);
  }
}
