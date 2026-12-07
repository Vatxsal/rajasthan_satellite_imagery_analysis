import { NextResponse } from "next/server";
import { apiError, errorResponse, rateLimitGuard } from "@/lib/server/api";
import { searchCatalog } from "@/lib/cdse/catalog";
import { isMonitorError, requireMonitor } from "@/lib/monitor/api";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/** GET /api/monitor/areas/[id]/scenes?from&to — clear scenes for the timeline. */
export async function GET(
  request: Request,
  { params }: { params: { id: string } },
): Promise<Response> {
  const limited = rateLimitGuard(request, "tiles");
  if (limited) return limited;
  const access = await requireMonitor(request, "monitor.view");
  if (isMonitorError(access)) return access;
  try {
    const area = await access.store.getArea(params.id);
    if (!area) throw apiError(404, "AREA_NOT_FOUND", "Watch area not found.");
    const search = new URL(request.url).searchParams;
    const from = search.get("from");
    const to = search.get("to");
    if (!from || !to || !DATE_RE.test(from) || !DATE_RE.test(to)) {
      throw apiError(400, "INVALID_DATE", "from and to must be YYYY-MM-DD.");
    }
    const hits = await searchCatalog({
      bbox: [area.min_lng, area.min_lat, area.max_lng, area.max_lat],
      from,
      to,
      maxCloud: 20,
      limit: 100,
    });
    const scenes = hits
      .filter((hit) => hit.cloudCover <= 20)
      .sort((a, b) => a.date.localeCompare(b.date))
      .map((hit) => ({ date: hit.date, cloudCover: Math.round(hit.cloudCover * 10) / 10 }));
    return NextResponse.json({ from, to, scenes });
  } catch (error) {
    return errorResponse(error);
  }
}
