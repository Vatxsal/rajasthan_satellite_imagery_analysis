import { NextResponse } from "next/server";
import { z } from "zod";
import { apiError, errorResponse, readJsonBody } from "@/lib/server/api";
import { isValidEmail } from "@/lib/email/address";
import { isMonitorError, requireMonitor } from "@/lib/monitor/api";
import {
  ensureAdminRecipient,
  maskEmail,
  recipientConflict,
} from "@/lib/monitor/recipients";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const createSchema = z.object({
  email: z.string().trim().max(254),
  role: z.enum(["authority"]),
  name: z.string().trim().max(120).optional(),
  organisation: z.string().trim().max(160).optional(),
  areaId: z.string().uuid().nullish(),
  consent: z.boolean().default(false),
});

/** GET /api/monitor/recipients — admin mailbox (read-only, masked) + authority rows. */
export async function GET(request: Request): Promise<Response> {
  const access = await requireMonitor(request, "monitor.view");
  if (isMonitorError(access)) return access;
  try {
    await ensureAdminRecipient(access.store, access.env.EMAIL_FIXED_RECIPIENT);
    const rows = await access.store.listRecipients();
    const items = rows.map((row) =>
      row.role === "admin"
        ? { ...row, email: maskEmail(row.email), masked: true, readOnly: true }
        : { ...row, masked: false, readOnly: false },
    );
    return NextResponse.json({
      items,
      adminEmailMasked: access.env.EMAIL_FIXED_RECIPIENT
        ? maskEmail(access.env.EMAIL_FIXED_RECIPIENT)
        : null,
    });
  } catch (error) {
    return errorResponse(error);
  }
}

/** POST /api/monitor/recipients — authority recipients only (admin is server-managed). */
export async function POST(request: Request): Promise<Response> {
  const access = await requireMonitor(request, "monitor.manage", { mutating: true });
  if (isMonitorError(access)) return access;
  try {
    const input = await readJsonBody(request, (raw) => createSchema.parse(raw));
    if (!isValidEmail(input.email)) {
      throw apiError(400, "EMAIL_INVALID", "Enter a valid email address.");
    }
    if (!input.consent) {
      throw apiError(
        400,
        "CONSENT_REQUIRED",
        "Confirm that this person has agreed to receive these alerts.",
      );
    }
    await ensureAdminRecipient(access.store, access.env.EMAIL_FIXED_RECIPIENT);
    const rows = await access.store.listRecipients();
    const conflict = recipientConflict(rows, input.email, input.areaId ?? null);
    if (conflict) throw apiError(409, "EMAIL_TAKEN", conflict.message);

    const email = input.email.toLowerCase();
    const recipient = await access.store.addRecipient({
      email,
      role: "authority",
      name: input.name?.trim() || email.split("@")[0],
      organisation: input.organisation?.trim() || null,
      active: true,
      area_id: input.areaId ?? null,
    });
    return NextResponse.json(recipient, { status: 201 });
  } catch (error) {
    return errorResponse(error);
  }
}
