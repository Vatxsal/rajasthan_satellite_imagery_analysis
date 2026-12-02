import { NextResponse } from "next/server";
import { getServerEnv } from "@/lib/env";
import { verifyCronAuthorization } from "@/lib/monitor/auth";
import { monitorStoreFromEnv, MonitorStoreError } from "@/lib/monitor/store";
import { runMonitorBatch } from "@/lib/monitor/run";

export const runtime = "nodejs";
// The batch loop stops at MONITOR_TIME_BUDGET_SECONDS (default 240) so it
// always finishes inside this ceiling.
export const maxDuration = 300;
export const dynamic = "force-dynamic";

function unauthorized(): NextResponse {
  return NextResponse.json(
    { code: "UNAUTHORIZED", message: "Invalid cron secret." },
    { status: 401, headers: { "cache-control": "no-store" } },
  );
}

/**
 * GET /api/cron/monitor — Vercel cron entry point.
 *
 * Auth is the shared CRON_SECRET (constant-time Bearer check), never a session.
 * The route returns a small summary (no addresses, no secrets).
 */
export async function GET(request: Request): Promise<Response> {
  const env = getServerEnv();
  if (!verifyCronAuthorization(request.headers.get("authorization"), env.CRON_SECRET)) {
    return unauthorized();
  }

  let store;
  try {
    store = monitorStoreFromEnv(env);
  } catch (error) {
    if (error instanceof MonitorStoreError) {
      return NextResponse.json(
        { code: error.code, message: error.message },
        { status: error.status, headers: { "cache-control": "no-store" } },
      );
    }
    return NextResponse.json(
      { code: "MONITOR_NOT_CONFIGURED", message: "Monitoring is not configured." },
      { status: 503, headers: { "cache-control": "no-store" } },
    );
  }

  try {
    const summary = await runMonitorBatch({ store, env, now: () => new Date() });
    return NextResponse.json(summary, { headers: { "cache-control": "no-store" } });
  } catch {
    // Best effort: record a failed cron tick, never leak internals.
    try {
      await store.recordCron("error", new Date().toISOString());
    } catch {
      // ignore
    }
    return NextResponse.json(
      {
        code: "MONITOR_CRON_FAILED",
        message: "The monitoring cron invocation failed.",
      },
      { status: 500, headers: { "cache-control": "no-store" } },
    );
  }
}
