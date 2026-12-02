import { NextResponse } from "next/server";
import { z } from "zod";
import { apiError, errorResponse, readJsonBody } from "@/lib/server/api";
import { isMonitorError, requireMonitor } from "@/lib/monitor/api";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const patchSchema = z.object({
  status: z.enum(["new", "confirmed", "field_check", "false_positive", "resolved"]).optional(),
  notes: z.string().max(2000).optional(),
  authorityRequested: z.boolean().optional(),
});

/** GET /api/monitor/events/[id] — event + its observation series. */
export async function GET(
  request: Request,
  { params }: { params: { id: string } },
): Promise<Response> {
  const access = await requireMonitor(request, "monitor.view");
  if (isMonitorError(access)) return access;
  try {
    const event = await access.store.getEvent(params.id);
    if (!event) throw apiError(404, "EVENT_NOT_FOUND", "Event not found.");
    const observations = await access.store.listObservations(params.id);
    return NextResponse.json({ event, observations });
  } catch (error) {
    return errorResponse(error);
  }
}

/** PATCH /api/monitor/events/[id] — status, notes and authority approval. */
export async function PATCH(
  request: Request,
  { params }: { params: { id: string } },
): Promise<Response> {
  const access = await requireMonitor(request, "monitor.manage", { mutating: true });
  if (isMonitorError(access)) return access;
  try {
    const patch = await readJsonBody(request, (raw) => patchSchema.parse(raw));
    const current = await access.store.getEvent(params.id);
    if (!current) throw apiError(404, "EVENT_NOT_FOUND", "Event not found.");

    const update: Record<string, unknown> = {};
    if (patch.notes !== undefined) update.notes = patch.notes;
    if (patch.status !== undefined) {
      update.status = patch.status;
      update.reviewed_by = access.auth.sub;
      update.reviewed_at = new Date().toISOString();
    }
    if (patch.authorityRequested !== undefined) {
      if (patch.authorityRequested) {
        const nextStatus = patch.status ?? current.status;
        if (nextStatus !== "confirmed") {
          throw apiError(
            400,
            "CONFIRM_FIRST",
            "Confirm the event before sending it to an authority.",
          );
        }
      }
      update.evidence = {
        ...(current.evidence ?? {}),
        authority_requested: patch.authorityRequested,
      };
    }
    await access.store.updateEvent(params.id, update);
    const event = await access.store.getEvent(params.id);
    return NextResponse.json({ event });
  } catch (error) {
    return errorResponse(error);
  }
}
