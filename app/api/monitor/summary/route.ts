import { NextResponse } from "next/server";
import { errorResponse } from "@/lib/server/api";
import { isMonitorError, requireMonitor } from "@/lib/monitor/api";
import { cleanupStaleWork } from "@/lib/monitor/run";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * GET /api/monitor/summary — overview cards, map rows, latest run per area and
 * the recent runs for the dashboard's landing tab.
 */
export async function GET(request: Request): Promise<Response> {
  const access = await requireMonitor(request, "monitor.view");
  if (isMonitorError(access)) return access;
  try {
    await cleanupStaleWork(access.store, new Date()).catch(() => undefined);
    const [settings, areas, runs, allEvents, newEvents, confirmedEvents, persistedEvents] =
      await Promise.all([
        access.store.getSettings(),
        access.store.listAreas(),
        access.store.listRuns(null, 20),
        access.store.queryEvents({}, 400, 0),
        access.store.queryEvents({ status: "new" }, 1, 0),
        access.store.queryEvents({ status: "confirmed" }, 1, 0),
        access.store.queryEvents({ tier: "high" }, 1, 0),
      ]);

    const latestRuns = (
      await Promise.all(areas.map((area) => access.store.listRuns(area.id, 1)))
    )
      .map((rows) => rows[0])
      .filter((row): row is NonNullable<typeof row> => Boolean(row));

    const now = Date.now();
    const due = areas.filter(
      (area) => area.enabled && Date.parse(area.next_run_at) <= now,
    ).length;
    // "Failing" counts an area only when its LAST run failed.
    const failing = latestRuns.filter((run) => run.status === "failed").length;
    const nextRunAt =
      areas
        .filter((area) => area.enabled)
        .map((area) => area.next_run_at)
        .sort()[0] ?? null;

    return NextResponse.json({
      generatedAt: new Date().toISOString(),
      settings,
      counts: {
        areas: areas.length,
        enabledAreas: areas.filter((area) => area.enabled).length,
        dueAreas: due,
        failingAreas: failing,
        newEvents: newEvents.total,
        confirmedEvents: confirmedEvents.total,
        highConfidenceEvents: persistedEvents.total,
        runs: runs.length,
      },
      lastCronAt: settings.last_cron_at,
      lastCronStatus: settings.last_cron_status,
      nextRunAt,
      areas,
      events: allEvents.rows,
      runs,
      latestRuns,
    });
  } catch (error) {
    return errorResponse(error);
  }
}
