import { NextResponse } from "next/server";
import { z } from "zod";
import { errorResponse } from "@/lib/server/api";
import { isMonitorError, requireMonitor } from "@/lib/monitor/api";
import { clusterEvents } from "@/lib/monitor/clusters";
import { sharedInstance } from "@/lib/singleton";
import type { ChangeEventRow } from "@/lib/monitor/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const querySchema = z.object({
  areaId: z.string().uuid(),
  minConfidence: z.coerce.number().int().min(0).max(100).optional(),
  minArea: z.coerce.number().min(0).max(1000).optional(),
});

interface CachedClusters {
  signature: string;
  clusters: ReturnType<typeof clusterEvents>;
  events: ChangeEventRow[];
  at: number;
}

const cache = sharedInstance(
  "rse.monitorClusterCache",
  () => new Map<string, CachedClusters>(),
);
const TTL_MS = 60_000;

/** GET /api/monitor/clusters — nearby events grouped (150 m, union-find). */
export async function GET(request: Request): Promise<Response> {
  const access = await requireMonitor(request, "monitor.view");
  if (isMonitorError(access)) return access;
  try {
    const url = new URL(request.url);
    const query = querySchema.parse(Object.fromEntries(url.searchParams.entries()));
    const rows = await access.store.listAreaEvents(query.areaId);
    const signature = `${rows.length}|${rows.reduce((max, row) => (row.updated_at > max ? row.updated_at : max), "")}`;
    const key = `${query.areaId}|${query.minConfidence ?? ""}|${query.minArea ?? ""}`;
    const hit = cache.get(key);
    if (hit && hit.signature === signature && Date.now() - hit.at < TTL_MS) {
      return NextResponse.json({ clusters: hit.clusters, events: hit.events, cached: true });
    }
    const events = rows.filter((row) => {
      if (query.minConfidence !== undefined && (row.confidence ?? 0) < query.minConfidence) {
        return false;
      }
      if (query.minArea !== undefined && (row.area_ha ?? 0) < query.minArea) return false;
      return true;
    });
    const clusters = clusterEvents(events, {
      minConfidence: query.minConfidence,
      minAreaHa: query.minArea,
    });
    cache.set(key, { signature, clusters, events, at: Date.now() });
    if (cache.size > 60) {
      const oldest = [...cache.entries()].sort((a, b) => a[1].at - b[1].at)[0];
      if (oldest) cache.delete(oldest[0]);
    }
    return NextResponse.json({ clusters, events, cached: false });
  } catch (error) {
    return errorResponse(error);
  }
}
