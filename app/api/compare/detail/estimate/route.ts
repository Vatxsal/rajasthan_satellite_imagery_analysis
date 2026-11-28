import { NextResponse } from "next/server";
import {
  apiError,
  errorResponse,
  rateLimitGuard,
  readJsonBody,
  sameOriginGuard,
} from "@/lib/server/api";
import { authorize, forbiddenRoleResponse } from "@/lib/auth/guard";
import { can, clampCompareTuning } from "@/lib/auth/permissions";
import { dataSource } from "@/lib/env";
import {
  compareParamsSchema,
  MOCK_SOURCE_MESSAGE,
  resolveCompareParams,
} from "@/lib/server/compareRun";
import { estimateDetail } from "@/lib/server/detailRun";

export const runtime = "nodejs";
export const maxDuration = 60;

/**
 * POST /api/compare/detail/estimate
 *
 * The confirm-card numbers — PURE ARITHMETIC, no Copernicus calls:
 * block lattice + polygon intersection counts, PU per block, Smart's
 * screening + 0…100% block range, wall-clock range, and today's remaining
 * render budget. The screening render only happens in /detail/begin after
 * the user confirms, so a quota/upstream hiccup can never masquerade as
 * "could not estimate".
 */
export async function POST(request: Request): Promise<Response> {
  const originGuard = sameOriginGuard(request);
  if (originGuard) return originGuard;
  const guard = rateLimitGuard(request, "compare");
  if (guard) return guard;

  const auth = await authorize(request);
  if (auth instanceof NextResponse) return auth;

  try {
    const body = await readJsonBody(request, (raw) => compareParamsSchema.parse(raw));
    if (body.detail === "quick") {
      throw apiError(400, "INVALID_REQUEST", "detail must be detailed or smart for an estimate.");
    }
    if (!can(auth.role, "compare.detailed")) return forbiddenRoleResponse("compare.detailed");
    if (dataSource === "mock") {
      throw apiError(400, "CDSE_CONFIG", MOCK_SOURCE_MESSAGE);
    }
    const tuned = clampCompareTuning(auth.role, body);
    const resolved = resolveCompareParams(tuned, { role: auth.role });
    try {
      const estimate = estimateDetail(resolved);
      return NextResponse.json(estimate, { headers: { "cache-control": "no-store" } });
    } catch (error) {
      // Only programming errors can land here — the estimate is offline.
      if ((error as { code?: string }).code) throw error;
      throw apiError(
        500,
        "ESTIMATE_FAILED",
        "Could not compute the cost estimate. Next step: try again, or use Quick mode.",
      );
    }
  } catch (error) {
    return errorResponse(error);
  }
}
