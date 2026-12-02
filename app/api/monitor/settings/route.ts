import { NextResponse } from "next/server";
import { z } from "zod";
import { errorResponse, readJsonBody } from "@/lib/server/api";
import { isMonitorError, requireMonitor } from "@/lib/monitor/api";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const patchSchema = z
  .object({
    monitoringEnabled: z.boolean().optional(),
    adminDigestEnabled: z.boolean().optional(),
    authorityAlertsEnabled: z.boolean().optional(),
    digestMinConfidence: z.coerce.number().int().min(0).max(100).optional(),
    digestImmediateConfidence: z.coerce.number().int().min(0).max(100).optional(),
    requirePersistence: z.boolean().optional(),
    digestMaxEvents: z.coerce.number().int().min(1).max(50).optional(),
  })
  .refine((value) => Object.values(value).some((item) => item !== undefined), {
    message: "Provide at least one setting.",
  });

/** GET /api/monitor/settings. */
export async function GET(request: Request): Promise<Response> {
  const access = await requireMonitor(request, "monitor.view");
  if (isMonitorError(access)) return access;
  try {
    return NextResponse.json(await access.store.getSettings());
  } catch (error) {
    return errorResponse(error);
  }
}

/** PATCH /api/monitor/settings — toggles + digest thresholds. */
export async function PATCH(request: Request): Promise<Response> {
  const access = await requireMonitor(request, "monitor.manage", { mutating: true });
  if (isMonitorError(access)) return access;
  try {
    const patch = await readJsonBody(request, (raw) => patchSchema.parse(raw));
    const saved = await access.store.updateSettings({
      ...(patch.monitoringEnabled !== undefined
        ? { monitoring_enabled: patch.monitoringEnabled }
        : {}),
      ...(patch.adminDigestEnabled !== undefined
        ? { admin_digest_enabled: patch.adminDigestEnabled }
        : {}),
      ...(patch.authorityAlertsEnabled !== undefined
        ? { authority_alerts_enabled: patch.authorityAlertsEnabled }
        : {}),
      ...(patch.digestMinConfidence !== undefined
        ? { digest_min_confidence: patch.digestMinConfidence }
        : {}),
      ...(patch.digestImmediateConfidence !== undefined
        ? { digest_immediate_confidence: patch.digestImmediateConfidence }
        : {}),
      ...(patch.requirePersistence !== undefined
        ? { require_persistence: patch.requirePersistence }
        : {}),
      ...(patch.digestMaxEvents !== undefined
        ? { digest_max_events: patch.digestMaxEvents }
        : {}),
    });
    return NextResponse.json(saved);
  } catch (error) {
    return errorResponse(error);
  }
}
