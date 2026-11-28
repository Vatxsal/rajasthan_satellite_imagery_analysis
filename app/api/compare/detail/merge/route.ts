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
  compareParamsQueryString,
  compareParamsSchema,
  MOCK_SOURCE_MESSAGE,
  resolveCompareParams,
} from "@/lib/server/compareRun";
import { finalizeDetail } from "@/lib/server/detailRun";
import { ANALYZE_EVENTS_CAP } from "@/lib/analysis/events";
import { z } from "zod";

export const runtime = "nodejs";
export const maxDuration = 300;

const mergeBodySchema = z.object({
  params: compareParamsSchema,
  indexes: z.array(z.coerce.number().int().min(0)).max(5_000),
  failed: z.array(z.coerce.number().int().min(0)).max(5_000).optional(),
});

/**
 * POST /api/compare/detail/merge { params, indexes, failed? }
 *
 * The last step of a client-orchestrated detail run — NEVER renders. Merges
 * the CACHED blocks: seam union-find over neighbour labels, merged events,
 * stats, the ≤1500 px preview artifacts, and the cache entry the tile/events
 * routes read. Streams NDJSON so no large response is ever buffered:
 *   {"type":"stage","stage":"merge"}
 *   {"type":"events","features":[…]}   (batches of ≤50, several frames)
 *   {"type":"result","key","overlayUrl","aiEnabled","stats","eventsTotal",
 *    "detail":{mode,blocks,blocksTotal,failedBlocks,tiles}}
 *   {"type":"error","code","message"}
 */
export async function POST(request: Request): Promise<Response> {
  const originGuard = sameOriginGuard(request);
  if (originGuard) return originGuard;
  const guard = rateLimitGuard(request, "compareBlock");
  if (guard) return guard;

  const auth = await authorize(request);
  if (auth instanceof NextResponse) return auth;

  try {
    const body = await readJsonBody(request, (raw) => mergeBodySchema.parse(raw));
    if (body.params.detail === "quick") {
      throw apiError(400, "INVALID_REQUEST", "detail must be detailed or smart to merge.");
    }
    if (!can(auth.role, "compare.detailed")) return forbiddenRoleResponse("compare.detailed");
    if (dataSource === "mock") {
      throw apiError(400, "CDSE_CONFIG", MOCK_SOURCE_MESSAGE);
    }
    const tuned = clampCompareTuning(auth.role, body.params);
    const resolved = resolveCompareParams(tuned, { role: auth.role });

    const encoder = new TextEncoder();
    const stream = new ReadableStream<Uint8Array>({
      async start(controller) {
        let closed = false;
        const send = (frame: unknown): void => {
          if (closed) return;
          try {
            controller.enqueue(encoder.encode(`${JSON.stringify(frame)}\n`));
          } catch {
            closed = true;
          }
        };
        try {
          send({ type: "stage", stage: "merge" });
          const entry = finalizeDetail(resolved, {
            indexes: body.indexes,
            failedBlocks: body.failed,
            onEventBatch: (features) => send({ type: "events", features }),
          });
          send({
            type: "result",
            key: resolved.key,
            overlayUrl: `/api/compare/overlay?key=${resolved.key}&${compareParamsQueryString(resolved)}`,
            aiEnabled: resolved.aiEnabled,
            stats: entry.stats,
            eventsTotal: entry.events.features.length,
            eventsCap: ANALYZE_EVENTS_CAP,
            detail: {
              mode: entry.detail?.mode ?? "detailed",
              blocks: entry.detail?.blocks.length ?? 0,
              blocksTotal: entry.detail?.blocksTotal ?? 0,
              failedBlocks: entry.detail?.failedBlocks ?? [],
              tiles: `/api/compare/tiles/{z}/{x}/{y}?key=${resolved.key}&${compareParamsQueryString(resolved)}`,
            },
          });
          controller.close();
        } catch (error) {
          const err = error as { code?: string; message?: string };
          send({
            type: "error",
            code: typeof err.code === "string" ? err.code : "MERGE_FAILED",
            message:
              typeof err.message === "string" && err.message
                ? err.message
                : "Merging the blocks failed. Next step: press \"Retry failed blocks\", or use Quick mode.",
          });
          try {
            controller.close();
          } catch {
            // client already gone
          }
        }
      },
      cancel() {
        // client disconnected — nothing else to release (blocks are cached)
      },
    });
    return new Response(stream, {
      status: 200,
      headers: {
        "Content-Type": "application/x-ndjson; charset=utf-8",
        "Cache-Control": "no-store",
        "X-Accel-Buffering": "no",
      },
    });
  } catch (error) {
    return errorResponse(error);
  }
}
