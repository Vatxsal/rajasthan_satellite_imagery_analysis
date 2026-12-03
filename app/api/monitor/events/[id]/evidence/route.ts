import { NextResponse } from "next/server";
import { apiError, errorResponse } from "@/lib/server/api";
import { bboxFromGeometry, computeOutputSize } from "@/lib/cdse/geometry";
import { sanitizeUpstreamMessage } from "@/lib/cdse/errors";
import { estimateRenderPu } from "@/lib/analysis/pu";
import { isMonitorError, requireMonitor } from "@/lib/monitor/api";
import { captureEvidence, paddedEventBbox } from "@/lib/monitor/evidence";
import { consumeEvidenceBudget } from "@/lib/monitor/evidenceRate";
import { withUpstreamTimeout } from "@/lib/monitor/run";

export const runtime = "nodejs";
export const maxDuration = 120;
export const dynamic = "force-dynamic";

/**
 * POST /api/monitor/events/[id]/evidence — generate/cache before+after JPEGs
 * for one event (640 px, padded bbox, the run's dates). SSO, 30/hour, private
 * bucket; the returned URLs are authenticated monitoring routes.
 */
export async function POST(
  request: Request,
  { params }: { params: { id: string } },
): Promise<Response> {
  const access = await requireMonitor(request, "monitor.view", {
    mutating: true,
    rateKind: "api",
  });
  if (isMonitorError(access)) return access;
  try {
    const event = await access.store.getEvent(params.id);
    if (!event) throw apiError(404, "EVENT_NOT_FOUND", "Event not found.");
    const area = await access.store.getArea(event.area_id);
    if (!area) throw apiError(404, "AREA_NOT_FOUND", "Watch area not found.");

    const urls = {
      beforeUrl: `/api/monitor/evidence/${event.id}/before`,
      afterUrl: `/api/monitor/evidence/${event.id}/after`,
    };
    if (event.before_path && event.after_path) {
      return NextResponse.json({ ...urls, cached: true, renders: 0, puEstimate: 0 });
    }

    const budget = consumeEvidenceBudget(access.auth.sub);
    if (!budget.ok) {
      return NextResponse.json(
        {
          code: "EVIDENCE_RATE_LIMITED",
          message: `Evidence generation is limited to 30 per hour. Try again in ${Math.ceil(
            budget.retryAfterSeconds / 60,
          )} min.`,
        },
        {
          status: 429,
          headers: {
            "Retry-After": String(budget.retryAfterSeconds),
            "cache-control": "no-store",
          },
        },
      );
    }

    const runs = await access.store.listRuns(area.id, 1);
    const run = runs[0] ?? null;
    const dateA = run?.date_a ?? event.first_date;
    const dateB = run?.date_b ?? event.last_date;
    if (!dateA || !dateB) {
      throw apiError(400, "EVIDENCE_NO_DATES", "This event has no scene dates to render.");
    }
    const rawBbox = bboxFromGeometry(event.geometry);
    if (!rawBbox) throw apiError(400, "INVALID_GEOMETRY", "The event has no geometry.");

    const padded = paddedEventBbox(rawBbox);
    const size = computeOutputSize(padded, 640);
    const puEstimate =
      Math.round(
        estimateRenderPu({
          width: size.width,
          height: size.height,
          inputBands: 3,
          float: false,
          samples: 1,
        }) *
          2 *
          100,
      ) / 100;

    try {
      const paths = await withUpstreamTimeout(
        captureEvidence(access.store, area, event.id, rawBbox, dateA, dateB),
        "evidence",
      );
      await access.store.updateEvent(event.id, {
        before_path: paths.beforePath,
        after_path: paths.afterPath,
      });
    } catch (error) {
      return NextResponse.json(
        {
          code: "EVIDENCE_FAILED",
          message: `Could not generate evidence images. ${
            sanitizeUpstreamMessage((error as { upstream?: string }).upstream ?? error) || ""
          }`.trim(),
        },
        { status: 502, headers: { "cache-control": "no-store" } },
      );
    }

    return NextResponse.json({
      ...urls,
      cached: false,
      renders: 2,
      puEstimate,
      dates: { dateA, dateB },
      remaining: budget.remaining,
    });
  } catch (error) {
    return errorResponse(error);
  }
}
