import { apiError, binaryStreamResponse, errorResponse } from "@/lib/server/api";
import { isMonitorError, requireMonitor } from "@/lib/monitor/api";
import { MONITOR_EVIDENCE_BUCKET } from "@/lib/monitor/evidence";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * GET /api/monitor/evidence/[id]/[side] — authenticated evidence JPEG.
 * The bucket is private; this route is the only read path (never a public URL).
 */
export async function GET(
  request: Request,
  { params }: { params: { id: string; side: string } },
): Promise<Response> {
  const access = await requireMonitor(request, "monitor.view");
  if (isMonitorError(access)) return access;
  try {
    if (params.side !== "before" && params.side !== "after") {
      throw apiError(400, "INVALID_SIDE", "Evidence side must be before or after.");
    }
    const event = await access.store.getEvent(params.id);
    if (!event) throw apiError(404, "EVENT_NOT_FOUND", "Event not found.");
    const path = params.side === "before" ? event.before_path : event.after_path;
    if (!path) throw apiError(404, "EVIDENCE_MISSING", "No evidence image for this event.");
    const buffer = await access.store.downloadObject(MONITOR_EVIDENCE_BUCKET, path);
    return binaryStreamResponse(buffer, {
      "Content-Type": "image/jpeg",
      "Cache-Control": "private, max-age=86400",
      "Content-Disposition": `inline; filename="${params.side}.jpg"`,
      "X-Content-Type-Options": "nosniff",
    });
  } catch (error) {
    return errorResponse(error);
  }
}
