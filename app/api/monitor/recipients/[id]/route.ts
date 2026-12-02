import { NextResponse } from "next/server";
import { z } from "zod";
import { apiError, errorResponse, readJsonBody } from "@/lib/server/api";
import { isMonitorError, requireMonitor } from "@/lib/monitor/api";
import { recipientConflict } from "@/lib/monitor/recipients";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const patchSchema = z
  .object({
    name: z.string().trim().min(1).max(120).optional(),
    organisation: z.string().trim().max(160).nullish(),
    areaId: z.string().uuid().nullish(),
    active: z.boolean().optional(),
  })
  .refine((value) => Object.values(value).some((item) => item !== undefined), {
    message: "Provide at least one field.",
  });

/** PATCH /api/monitor/recipients/[id] — edit/activate an authority recipient. */
export async function PATCH(
  request: Request,
  { params }: { params: { id: string } },
): Promise<Response> {
  const access = await requireMonitor(request, "monitor.manage", { mutating: true });
  if (isMonitorError(access)) return access;
  try {
    const patch = await readJsonBody(request, (raw) => patchSchema.parse(raw));
    const rows = await access.store.listRecipients();
    const current = rows.find((row) => row.id === params.id);
    if (!current) throw apiError(404, "RECIPIENT_NOT_FOUND", "Recipient not found.");
    if (current.role === "admin") {
      throw apiError(
        403,
        "ADMIN_READ_ONLY",
        "The admin digest mailbox is managed in server settings and cannot be edited.",
      );
    }

    const nextArea =
      patch.areaId !== undefined ? patch.areaId ?? null : current.area_id ?? null;
    if (nextArea !== (current.area_id ?? null)) {
      const conflict = recipientConflict(
        rows.filter((row) => row.id !== current.id),
        current.email,
        nextArea,
      );
      if (conflict) throw apiError(409, "EMAIL_TAKEN", conflict.message);
    }

    const update: Record<string, unknown> = {};
    if (patch.name !== undefined) update.name = patch.name;
    if (patch.organisation !== undefined) update.organisation = patch.organisation;
    if (patch.areaId !== undefined) update.area_id = patch.areaId ?? null;
    if (patch.active !== undefined) update.active = patch.active;
    await access.store.updateRecipient(params.id, update);
    return NextResponse.json({ ok: true });
  } catch (error) {
    return errorResponse(error);
  }
}

/** DELETE /api/monitor/recipients/[id] — authority recipients only. */
export async function DELETE(
  request: Request,
  { params }: { params: { id: string } },
): Promise<Response> {
  const access = await requireMonitor(request, "monitor.manage", { mutating: true });
  if (isMonitorError(access)) return access;
  try {
    const rows = await access.store.listRecipients();
    const current = rows.find((row) => row.id === params.id);
    if (!current) throw apiError(404, "RECIPIENT_NOT_FOUND", "Recipient not found.");
    if (current.role === "admin") {
      throw apiError(
        403,
        "ADMIN_READ_ONLY",
        "The admin digest mailbox is managed in server settings and cannot be deleted.",
      );
    }
    await access.store.deleteRecipient(params.id);
    return NextResponse.json({ ok: true });
  } catch (error) {
    return errorResponse(error);
  }
}
