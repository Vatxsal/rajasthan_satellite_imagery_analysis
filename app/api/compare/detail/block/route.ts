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
import { planDetail } from "@/lib/analysis/detail";
import { ensureDetailBlock } from "@/lib/server/detailRun";
import { z } from "zod";

export const runtime = "nodejs";
export const maxDuration = 300;

const blockBodySchema = z.object({
  params: compareParamsSchema,
  index: z.coerce.number().int().min(0),
});

/**
 * POST /api/compare/detail/block { params, index }
 *
 * ONE native block: renders + classifies it (two Process renders, well under
 * maxDuration) and caches it per (analysis, index) — client retries and
 * re-runs are free. Uses the dedicated compareBlock rate-limit bucket
 * (COMPARE_BLOCK_RATE_LIMIT_PER_MIN, default 180) so a legitimate Detailed
 * run is never throttled by the 6/min analyze bucket.
 */
export async function POST(request: Request): Promise<Response> {
  const originGuard = sameOriginGuard(request);
  if (originGuard) return originGuard;
  const guard = rateLimitGuard(request, "compareBlock");
  if (guard) return guard;

  const auth = await authorize(request);
  if (auth instanceof NextResponse) return auth;

  try {
    const body = await readJsonBody(request, (raw) => blockBodySchema.parse(raw));
    if (body.params.detail === "quick") {
      throw apiError(400, "INVALID_REQUEST", "detail must be detailed or smart for block requests.");
    }
    if (!can(auth.role, "compare.detailed")) return forbiddenRoleResponse("compare.detailed");
    if (dataSource === "mock") {
      throw apiError(400, "CDSE_CONFIG", MOCK_SOURCE_MESSAGE);
    }
    const tuned = clampCompareTuning(auth.role, body.params);
    const resolved = resolveCompareParams(tuned, { role: auth.role });
    const plan = planDetail(resolved.area.bbox);
    const block = plan.blocks[body.index];
    if (!block) {
      throw apiError(
        400,
        "INVALID_REQUEST",
        `Block ${body.index} is outside this area's lattice (0…${plan.blocks.length - 1}).`,
      );
    }
    try {
      const entry = await ensureDetailBlock(resolved, block);
      return NextResponse.json(
        {
          index: entry.index,
          events: entry.events.features.length,
          counts: entry.counts,
          estimatedPu: entry.estimatedPu,
          width: entry.width,
          height: entry.height,
          cached: true,
        },
        { headers: { "cache-control": "no-store" } },
      );
    } catch (error) {
      const code = (error as { code?: string }).code;
      if (code === "CDSE_QUOTA") throw error; // global quota — stop the run
      if (code) throw error;
      throw apiError(
        502,
        "BLOCK_FAILED",
        `Block ${body.index} failed upstream. Next step: retry the failed blocks, or use Quick mode.`,
      );
    }
  } catch (error) {
    return errorResponse(error);
  }
}
