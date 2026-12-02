import { NextResponse } from "next/server";
import { z } from "zod";
import { apiError, errorResponse, readJsonBody } from "@/lib/server/api";
import { isValidEmail } from "@/lib/email/address";
import { isMonitorError, requireMonitor } from "@/lib/monitor/api";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const createSchema = z.object({
  email: z.string().trim().max(254),
  role: z.enum(["admin", "authority"]),
  name: z.string().trim().max(120).optional(),
  organisation: z.string().trim().max(160).optional(),
  consent: z.boolean().default(false),
});

/** GET /api/monitor/recipients — alert recipients (both roles). */
export async function GET(request: Request): Promise<Response> {
  const access = await requireMonitor(request, "monitor.view");
  if (isMonitorError(access)) return access;
  try {
    return NextResponse.json({ items: await access.store.listRecipients() });
  } catch (error) {
    return errorResponse(error);
  }
}

/** POST /api/monitor/recipients — authority recipients require explicit consent. */
export async function POST(request: Request): Promise<Response> {
  const access = await requireMonitor(request, "monitor.manage", { mutating: true });
  if (isMonitorError(access)) return access;
  try {
    const input = await readJsonBody(request, (raw) => createSchema.parse(raw));
    if (!isValidEmail(input.email)) {
      throw apiError(400, "EMAIL_INVALID", "Enter a valid email address.");
    }
    if (input.role === "authority" && !input.consent) {
      throw apiError(
        400,
        "CONSENT_REQUIRED",
        "Confirm that this person has agreed to receive these alerts.",
      );
    }
    const email = input.email.toLowerCase();
    const recipient = await access.store.addRecipient({
      email,
      role: input.role,
      name: input.name?.trim() || email.split("@")[0],
      organisation: input.organisation?.trim() || null,
      active: true,
      area_id: null,
    });
    return NextResponse.json(recipient, { status: 201 });
  } catch (error) {
    return errorResponse(error);
  }
}
