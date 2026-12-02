import { NextResponse } from "next/server";
import { z } from "zod";
import { errorResponse, readJsonBody } from "@/lib/server/api";
import { isMonitorError, requireMonitor } from "@/lib/monitor/api";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const patchSchema = z.object({ active: z.boolean() });

/** PATCH /api/monitor/recipients/[id] — activate/deactivate. */
export async function PATCH(
  request: Request,
  { params }: { params: { id: string } },
): Promise<Response> {
  const access = await requireMonitor(request, "monitor.manage", { mutating: true });
  if (isMonitorError(access)) return access;
  try {
    const patch = await readJsonBody(request, (raw) => patchSchema.parse(raw));
    await access.store.updateRecipient(params.id, { active: patch.active });
    return NextResponse.json({ ok: true });
  } catch (error) {
    return errorResponse(error);
  }
}

/** DELETE /api/monitor/recipients/[id]. */
export async function DELETE(
  request: Request,
  { params }: { params: { id: string } },
): Promise<Response> {
  const access = await requireMonitor(request, "monitor.manage", { mutating: true });
  if (isMonitorError(access)) return access;
  try {
    await access.store.deleteRecipient(params.id);
    return NextResponse.json({ ok: true });
  } catch (error) {
    return errorResponse(error);
  }
}
