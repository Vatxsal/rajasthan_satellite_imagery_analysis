import { NextResponse } from "next/server";
import { z } from "zod";
import { errorResponse } from "@/lib/server/api";
import { isMonitorError, requireMonitor } from "@/lib/monitor/api";
import { MONITOR_CLASS_KEYS } from "@/lib/monitor/plan";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const querySchema = z.object({
  areaId: z.string().uuid().optional(),
  status: z.enum(["new", "confirmed", "field_check", "false_positive", "resolved"]).optional(),
  classKey: z.enum(MONITOR_CLASS_KEYS).optional(),
  source: z.enum(["sentinel2", "vhr"]).optional(),
  tier: z.enum(["high", "medium", "low"]).optional(),
  minConfidence: z.coerce.number().int().min(0).max(100).optional(),
  minArea: z.coerce.number().min(0).max(1000).optional(),
  from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
  offset: z.coerce.number().int().min(0).default(0),
});

/** GET /api/monitor/events — paged/filterable event list (monitor.view). */
export async function GET(request: Request): Promise<Response> {
  const access = await requireMonitor(request, "monitor.view");
  if (isMonitorError(access)) return access;
  try {
    const url = new URL(request.url);
    const query = querySchema.parse(Object.fromEntries(url.searchParams.entries()));
    const { rows, total } = await access.store.queryEvents(
      {
        areaId: query.areaId,
        status: query.status,
        classKey: query.classKey,
        source: query.source,
        tier: query.tier,
        minConfidence: query.minConfidence,
        minAreaHa: query.minArea,
        from: query.from ? `${query.from}T00:00:00.000Z` : undefined,
        to: query.to ? `${query.to}T23:59:59.999Z` : undefined,
      },
      query.limit,
      query.offset,
    );
    return NextResponse.json({ items: rows, total, limit: query.limit, offset: query.offset });
  } catch (error) {
    return errorResponse(error);
  }
}
