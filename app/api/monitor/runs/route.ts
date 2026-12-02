import { NextResponse } from "next/server";
import { z } from "zod";
import { errorResponse } from "@/lib/server/api";
import { isMonitorError, requireMonitor } from "@/lib/monitor/api";
import { cleanupStaleWork } from "@/lib/monitor/run";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const querySchema = z.object({
  areaId: z.string().uuid().optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
});

/** GET /api/monitor/runs — recent run history (monitor.view). */
export async function GET(request: Request): Promise<Response> {
  const access = await requireMonitor(request, "monitor.view");
  if (isMonitorError(access)) return access;
  try {
    const url = new URL(request.url);
    const query = querySchema.parse(Object.fromEntries(url.searchParams.entries()));
    await cleanupStaleWork(access.store, new Date());
    const items = await access.store.listRuns(query.areaId ?? null, query.limit);
    return NextResponse.json({ items });
  } catch (error) {
    return errorResponse(error);
  }
}
