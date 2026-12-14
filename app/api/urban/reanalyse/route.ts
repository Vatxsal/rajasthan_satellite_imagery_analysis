import { NextResponse } from "next/server";
import { errorResponse } from "@/lib/server/api";
import { isMonitorError, requireMonitor } from "@/lib/monitor/api";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export async function GET(request: Request): Promise<Response> {
  const access = await requireMonitor(request, "monitor.manage");
  if (isMonitorError(access)) return access;
  try {
    const areas = (await access.store.listAreas()).filter((area) => area.kind === "watch" && (area.classes ?? []).includes("builtup_increase") && (area.classes ?? []).includes("road_candidate"));
    return NextResponse.json({ areas, estimatePerArea: 1 });
  } catch (error) { return errorResponse(error); }
}

