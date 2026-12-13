import { NextResponse } from "next/server";
import { apiError, errorResponse } from "@/lib/server/api";
import { isMonitorError, requireMonitor } from "@/lib/monitor/api";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Promote an analysis zone to a normal watch area, or delete it. */
export async function PATCH(
  request: Request,
  { params }: { params: { id: string } },
): Promise<Response> {
  const access = await requireMonitor(request, "monitor.manage", { mutating: true });
  if (isMonitorError(access)) return access;
  try {
    const area = await access.store.getArea(params.id);
    if (!area) throw apiError(404, "AREA_NOT_FOUND", "Zone not found.");
    const next = new Date(Date.now() + 14 * 86_400_000).toISOString();
    const updated = await access.store.updateArea(params.id, {
      kind: "watch",
      enabled: true,
      next_run_at: next,
      analysis_group: null,
      source_label: null,
    });
    return NextResponse.json({ item: updated });
  } catch (error) {
    return errorResponse(error);
  }
}

export async function DELETE(
  request: Request,
  { params }: { params: { id: string } },
): Promise<Response> {
  const access = await requireMonitor(request, "monitor.manage", { mutating: true });
  if (isMonitorError(access)) return access;
  try {
    const area = await access.store.getArea(params.id);
    if (!area) throw apiError(404, "AREA_NOT_FOUND", "Zone not found.");
    await access.store.deleteArea(params.id);
    return NextResponse.json({ ok: true });
  } catch (error) {
    return errorResponse(error);
  }
}
