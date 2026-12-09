import { NextResponse } from "next/server";
import { apiError, errorResponse } from "@/lib/server/api";
import { bboxFromGeometry } from "@/lib/cdse/geometry";
import { sanitizeUpstreamMessage } from "@/lib/cdse/errors";
import { estimateRenderPu } from "@/lib/analysis/pu";
import { isMonitorError, requireMonitor } from "@/lib/monitor/api";
import { consumeEvidenceBudget } from "@/lib/monitor/evidenceRate";
import { generateEventEvidence, resolveEvidenceDates } from "@/lib/monitor/evidenceService";
import { evidenceWindow } from "@/lib/monitor/evidenceWindow";
import { withUpstreamTimeout } from "@/lib/monitor/run";
import { captureEvidence } from "@/lib/monitor/evidence";
import { sharedInstance } from "@/lib/singleton";

export const runtime = "nodejs";
export const maxDuration = 120;
export const dynamic = "force-dynamic";

const inFlight = sharedInstance("rse.monitorEvidenceInFlight", () => new Set<string>());

function urls(eventId: string) {
  return {
    beforeUrl: `/api/monitor/evidence/${eventId}/before`,
    afterUrl: `/api/monitor/evidence/${eventId}/after`,
  };
}

/** GET — current evidence state + run dates (never generates, never costs PU). */
export async function GET(
  request: Request,
  { params }: { params: { id: string } },
): Promise<Response> {
  const access = await requireMonitor(request, "monitor.view");
  if (isMonitorError(access)) return access;
  try {
    const event = await access.store.getEvent(params.id);
    if (!event) throw apiError(404, "EVENT_NOT_FOUND", "Event not found.");
    const dates = await resolveEvidenceDates(access.store, event);
    if (event.before_path && event.after_path) {
      return NextResponse.json({
        status: "ready",
        ...urls(event.id),
        before_date: dates?.dateA ?? null,
        after_date: dates?.dateB ?? null,
        cached: true,
      });
    }
    if (!dates) {
      return NextResponse.json({
        status: "failed",
        reason: "This event has no scene dates to render.",
      });
    }
    if (dates.dateA === dates.dateB) {
      return NextResponse.json({
        status: "failed",
        reason: "Same date: nothing to compare.",
        before_date: dates.dateA,
        after_date: dates.dateB,
      });
    }
    return NextResponse.json({
      status: inFlight.has(event.id) ? "pending" : "pending",
      before_date: dates.dateA,
      after_date: dates.dateB,
    });
  } catch (error) {
    return errorResponse(error);
  }
}

/** POST — generate (idempotent) or return cached evidence. */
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

    const dates = await resolveEvidenceDates(access.store, event);
    if (event.before_path && event.after_path) {
      return NextResponse.json({
        status: "ready",
        ...urls(event.id),
        before_date: dates?.dateA ?? null,
        after_date: dates?.dateB ?? null,
        cached: true,
        renders: 0,
        puEstimate: 0,
      });
    }
    if (!dates) {
      return NextResponse.json(
        { status: "failed", reason: "This event has no scene dates to render." },
        { status: 200 },
      );
    }
    if (dates.dateA === dates.dateB) {
      return NextResponse.json(
        {
          status: "failed",
          reason: "Same date: nothing to compare.",
          before_date: dates.dateA,
          after_date: dates.dateB,
        },
        { status: 200 },
      );
    }
    if (inFlight.has(event.id)) {
      return NextResponse.json(
        { status: "pending", before_date: dates.dateA, after_date: dates.dateB },
        { status: 202 },
      );
    }

    const budget = consumeEvidenceBudget(access.auth.sub);
    if (!budget.ok) {
      return NextResponse.json(
        {
          status: "failed",
          reason: `Evidence generation is limited to 30 per hour. Try again in ${Math.ceil(
            budget.retryAfterSeconds / 60,
          )} min.`,
        },
        { status: 429, headers: { "Retry-After": String(budget.retryAfterSeconds) } },
      );
    }

    if (event.before_path || event.after_path) {
      await access.store.updateEvent(event.id, { before_path: null, after_path: null });
    }
    const bbox = bboxFromGeometry(event.geometry);
    if (!bbox) {
      return NextResponse.json({ status: "failed", reason: "The event has no geometry." });
    }
    const window = evidenceWindow(bbox);
    const puEstimate =
      Math.round(
        estimateRenderPu({
          width: window.outputMaxSize,
          height: window.outputMaxSize,
          inputBands: 3,
          float: false,
          samples: 1,
        }) *
          2 *
          100,
      ) / 100;

    inFlight.add(event.id);
    try {
      const evidence = await withUpstreamTimeout(
        generateEventEvidence({
          store: access.store,
          area,
          event,
          capture: captureEvidence,
        }),
        "evidence",
      );
      return NextResponse.json({
        status: "ready",
        ...urls(event.id),
        before_date: evidence.dates.dateA,
        after_date: evidence.dates.dateB,
        cached: evidence.cached,
        renders: evidence.cached ? 0 : 2,
        puEstimate: evidence.cached ? 0 : puEstimate,
        remaining: budget.remaining,
      });
    } catch (error) {
      return NextResponse.json(
        {
          status: "failed",
          reason:
            sanitizeUpstreamMessage((error as { upstream?: string }).upstream ?? error) ||
            "Could not generate evidence images.",
        },
        { status: 200 },
      );
    } finally {
      inFlight.delete(event.id);
    }
  } catch (error) {
    return errorResponse(error);
  }
}
