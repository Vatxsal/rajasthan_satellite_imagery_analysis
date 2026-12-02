import { NextResponse } from "next/server";
import { z } from "zod";
import { apiError, errorResponse, readJsonBody } from "@/lib/server/api";
import { searchCatalog } from "@/lib/cdse/catalog";
import { sanitizeUpstreamMessage } from "@/lib/cdse/errors";
import { isMonitorError, requireMonitor } from "@/lib/monitor/api";
import { addDays, isoDate } from "@/lib/monitor/plan";
import type { WatchArea } from "@/lib/monitor/types";

export const runtime = "nodejs";
export const maxDuration = 120;
export const dynamic = "force-dynamic";

const bodySchema = z.object({
  areaId: z.string().uuid(),
  storage: z.boolean().default(true),
});

function areaBbox(area: WatchArea): [number, number, number, number] {
  return [Number(area.min_lng), Number(area.min_lat), Number(area.max_lng), Number(area.max_lat)];
}

/**
 * POST /api/monitor/check — SSO diagnostics.
 * Catalogue-only search (no processing units) for one watch area + an optional
 * database read/write probe using a temporary, inactive recipient row.
 */
export async function POST(request: Request): Promise<Response> {
  const access = await requireMonitor(request, "monitor.view", {
    mutating: true,
    rateKind: "compare",
  });
  if (isMonitorError(access)) return access;
  try {
    const input = await readJsonBody(request, (raw) => bodySchema.parse(raw));
    const area = await access.store.getArea(input.areaId);
    if (!area) throw apiError(404, "AREA_NOT_FOUND", "Watch area not found.");

    const now = new Date();
    const from = addDays(isoDate(now), -(area.cadence_days + 10));
    const to = isoDate(now);
    let catalogue:
      | { ok: true; scenes: number; from: string | null; to: string | null; windowFrom: string; windowTo: string }
      | { ok: false; stage: string; code: string; message: string };
    try {
      const hits = await searchCatalog({
        bbox: areaBbox(area),
        from,
        to,
        maxCloud: 20,
        limit: 100,
      });
      const dates = hits.map((hit) => hit.date).sort();
      catalogue = {
        ok: true,
        scenes: hits.length,
        from: dates[0] ?? null,
        to: dates[dates.length - 1] ?? null,
        windowFrom: from,
        windowTo: to,
      };
    } catch (error) {
      const err = error as { code?: string; upstream?: string; message?: string };
      catalogue = {
        ok: false,
        stage: "catalogue",
        code: typeof err.code === "string" ? err.code : "CDSE_UPSTREAM",
        message: sanitizeUpstreamMessage(err.upstream ?? err.message ?? "Catalogue search failed."),
      };
    }

    let storage: { ok: boolean; message: string } | null = null;
    if (input.storage) {
      try {
        await access.store.getSettings();
        const probe = await access.store.addRecipient({
          email: `storage-check+${Date.now()}@example.invalid`,
          role: "admin",
          name: "Storage check",
          organisation: null,
          active: false,
          area_id: null,
        });
        await access.store.deleteRecipient(probe.id);
        storage = { ok: true, message: "Storage read/write OK." };
      } catch (error) {
        storage = {
          ok: false,
          message:
            error instanceof Error
              ? error.message.slice(0, 300)
              : "Monitoring storage is unavailable.",
        };
      }
    }

    return NextResponse.json({ catalogue, storage });
  } catch (error) {
    return errorResponse(error);
  }
}
