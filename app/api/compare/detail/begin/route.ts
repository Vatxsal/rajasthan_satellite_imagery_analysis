import { NextResponse } from "next/server";
import {
  apiError,
  errorResponse,
  rateLimitGuard,
  readJsonBody,
  sameOriginGuard,
} from "@/lib/server/api";
import { authorize, consumeRoleQuota, forbiddenRoleResponse } from "@/lib/auth/guard";
import { bumpGlobalCounter } from "@/lib/auth/quota";
import { can, clampCompareTuning } from "@/lib/auth/permissions";
import { dataSource } from "@/lib/env";
import {
  compareParamsSchema,
  MOCK_SOURCE_MESSAGE,
  resolveCompareParams,
} from "@/lib/server/compareRun";
import { beginDetail, estimateDetail } from "@/lib/server/detailRun";

export const runtime = "nodejs";
export const maxDuration = 300;

/**
 * POST /api/compare/detail/begin { …analysis params, detail: smart|detailed }
 *
 * After the user confirmed the (pure) estimate: consumes the daily compare +
 * detailed quotas, checks today's render budget can host the run, and for
 * Smart runs the ONE coarse screening pass (≤2000 px/side) to pick the hot
 * blocks. Answers the block indexes the client should fetch through
 * /api/compare/detail/block.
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
      throw apiError(400, "INVALID_REQUEST", "detail must be detailed or smart to begin a detail run.");
    }
    if (!can(auth.role, "compare.detailed")) return forbiddenRoleResponse("compare.detailed");
    if (dataSource === "mock") {
      throw apiError(400, "CDSE_CONFIG", MOCK_SOURCE_MESSAGE);
    }
    const tuned = clampCompareTuning(auth.role, body);
    const resolved = resolveCompareParams(tuned, { role: auth.role });

    // Quotas first (compare + the scarcer detailed bucket).
    const compareDenied = consumeRoleQuota(auth, "compare");
    if (compareDenied) return compareDenied;
    const detailDenied = consumeRoleQuota(auth, "detailed");
    if (detailDenied) return detailDenied;

    // Budget pre-flight (PURE arithmetic): a run that cannot fit today fails
    // HERE with the remaining count instead of dying mid-blocks.
    const estimate = estimateDetail(resolved);
    if (!estimate.fitsBudget) {
      throw apiError(
        429,
        "BUDGET_EXCEEDED",
        `This run needs about ${estimate.rendersNeeded} renders but only ` +
          `${estimate.budgetRemainingRenders ?? 0} of today's ${estimate.budgetLimitRenders} remain ` +
          `(resets at 00:00 UTC). Next step: use Quick mode, pick a smaller tehsil, or try again later.`,
      );
    }

    let begin;
    try {
      begin = await beginDetail(resolved);
    } catch (error) {
      if ((error as { code?: string }).code) throw error;
      throw apiError(
        502,
        "SCREENING_FAILED",
        "The Smart screening pass failed upstream. Next step: try again in a minute, use Detailed mode, or pick a smaller tehsil.",
      );
    }
    bumpGlobalCounter("analyze");
    return NextResponse.json(begin, { headers: { "cache-control": "no-store" } });
  } catch (error) {
    return errorResponse(error);
  }
}
