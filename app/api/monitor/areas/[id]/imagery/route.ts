import { NextResponse } from "next/server";
import { apiError, binaryStreamResponse, errorResponse, rateLimitGuard, sameOriginGuard } from "@/lib/server/api";
import { searchCatalog } from "@/lib/cdse/catalog";
import { renderSceneImage } from "@/lib/cdse/process";
import { bboxFromGeometry } from "@/lib/cdse/geometry";
import { areaImagerySize, selectLatestClearScene } from "@/lib/monitor/areaImagery";
import { imageryCache, imageryCacheKey } from "@/lib/cache";
import { bumpGlobalCounter } from "@/lib/auth/quota";
import { isMonitorError, requireMonitor } from "@/lib/monitor/api";
import { addDays, isoDate } from "@/lib/monitor/plan";
import { sharedInstance } from "@/lib/singleton";

export const runtime = "nodejs";
export const maxDuration = 120;
export const dynamic = "force-dynamic";

const LATEST_TTL_MS = 6 * 3_600_000;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

interface LatestScene {
  date: string;
  cloudCover: number;
  bounds: [number, number, number, number];
  at: number;
}

const latestCache = sharedInstance(
  "rse.monitorAreaLatestScene",
  () => new Map<string, LatestScene>(),
);

/**
 * GET /api/monitor/areas/[id]/imagery
 *  - without date: latest clear Sentinel-2 date for the watch-area polygon.
 *  - with ?date=YYYY-MM-DD: true-colour PNG clipped to the polygon.
 */
export async function GET(
  request: Request,
  { params }: { params: { id: string } },
): Promise<Response> {
  const origin = sameOriginGuard(request);
  if (origin) return origin;
  const limited = rateLimitGuard(request, "tiles");
  if (limited) return limited;

  const access = await requireMonitor(request, "monitor.view");
  if (isMonitorError(access)) return access;

  try {
    const area = await access.store.getArea(params.id);
    if (!area) throw apiError(404, "AREA_NOT_FOUND", "Watch area not found.");
    const search = new URL(request.url).searchParams;
    const date = search.get("date");
    const compositeParam = search.get("composite") ?? "true-color";
    const composite =
      compositeParam === "false-color" || compositeParam === "ndvi"
        ? compositeParam
        : "true-color";
    const bounds: [number, number, number, number] = [
      Number(area.min_lng),
      Number(area.min_lat),
      Number(area.max_lng),
      Number(area.max_lat),
    ];

    if (!date) {
      const cached = latestCache.get(params.id);
      if (cached && Date.now() - cached.at < LATEST_TTL_MS) {
        return NextResponse.json({ ...cached, cached: true });
      }
      const to = isoDate(new Date());
      const hits = await searchCatalog({
        bbox: bounds,
        from: addDays(to, -30),
        to,
        maxCloud: 20,
        limit: 100,
      });
      const latest = selectLatestClearScene(hits);
      if (!latest) {
        throw apiError(404, "NO_CLEAR_SCENE", "No clear scene in the last 30 days. Try again later.");
      }
      const payload: LatestScene = {
        date: latest.date,
        cloudCover: Math.round(latest.cloudCover * 10) / 10,
        bounds,
        at: Date.now(),
      };
      latestCache.set(params.id, payload);
      if (latestCache.size > 200) {
        const oldest = [...latestCache.entries()].sort((a, b) => a[1].at - b[1].at)[0];
        if (oldest) latestCache.delete(oldest[0]);
      }
      return NextResponse.json({ ...payload, cached: false });
    }

    if (!DATE_RE.test(date)) {
      throw apiError(400, "INVALID_DATE", "date must be YYYY-MM-DD.");
    }
    const bbox = bboxFromGeometry(area.geometry) ?? bounds;
    const size = areaImagerySize(bbox);
    const key = imageryCacheKey({
      geometry: area.geometry,
      date,
      composite,
      size,
      format: "png",
    });
    let buffer = imageryCache.get(key);
    const hit = Boolean(buffer);
    if (!buffer) {
      buffer = await renderSceneImage({
        geometry: area.geometry,
        date,
        composite,
        maxSize: size,
        format: "png",
      });
      imageryCache.set(key, buffer, 6 * 3_600);
      bumpGlobalCounter("render");
    }
    return binaryStreamResponse(buffer, {
      "Content-Type": "image/png",
      "Cache-Control": "private, max-age=21600",
      "X-Imagery-Cache": hit ? "hit" : "miss",
      "X-Imagery-Date": date,
      "X-Imagery-Size": String(size),
    });
  } catch (error) {
    return errorResponse(error);
  }
}
