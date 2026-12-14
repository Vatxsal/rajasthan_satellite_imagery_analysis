import { NextResponse } from "next/server";
import { errorResponse } from "@/lib/server/api";
import { isMonitorError, requireMonitor } from "@/lib/monitor/api";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export async function POST(request: Request): Promise<Response> {
  const access = await requireMonitor(request, "monitor.manage", { mutating: true });
  if (isMonitorError(access)) return access;
  try {
    const deleted = await access.store.deleteNonUrbanEngineEvents();
    return NextResponse.json({ deleted });
  } catch (error) { return errorResponse(error); }
}

