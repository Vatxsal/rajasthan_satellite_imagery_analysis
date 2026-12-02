/**
 * Monitoring orchestration (Phase 1). One cron invocation claims due areas
 * through the DB lease function, then runs each within the time budget:
 * search → baseline → analyze → events → evidence → notify → finish.
 * Every claimed area is released in a finally block so nothing stays locked.
 */

import { searchCatalog, type CatalogHit } from "@/lib/cdse/catalog";
import type { ServerEnv } from "@/lib/env";
import { sanitizeUpstreamMessage } from "@/lib/cdse/errors";
import type { MonitorStore } from "./store";
import {
  MONITOR_BASELINE_TOLERANCE_DAYS,
  MONITOR_LEASE_MINUTES,
  MONITOR_MAX_FAILURES,
  MONITOR_MAX_NEW_EVIDENCE,
  addDays,
  findDuplicate,
  isoDate,
  latestScene,
  nextRetryAt,
  nextSkipAt,
  nextSuccessAt,
  rendersWithinBudget,
  sanitizeErrorMessage,
  selectBaseline,
  selectDigestEvents,
  shouldSkipCoverage,
  timeBudgetExhausted,
} from "./plan";
import { candidatesFromArtifact, runMonitorAnalysis } from "./engine";
import { captureEvidence, type EvidencePaths } from "./evidence";
import {
  dayStartIso,
  sendAdminDigest,
  sendAuthorityDigest,
  sendFailureNotice,
  type DigestResult,
} from "./emails";
import type {
  ChangeEventRow,
  CronSummary,
  MonitorAreaResult,
  MonitorRun,
  MonitorSettings,
  WatchArea,
} from "./types";

export interface MonitorDeps {
  store: MonitorStore;
  env: ServerEnv;
  now: () => Date;
  random?: () => number;
  searchCatalogImpl?: (query: {
    bbox: [number, number, number, number];
    from: string;
    to: string;
    maxCloud: number;
    limit?: number;
  }) => Promise<CatalogHit[]>;
  analyzeImpl?: typeof runMonitorAnalysis;
  captureEvidenceImpl?: (
    store: MonitorStore,
    area: WatchArea,
    eventId: string,
    bbox: [number, number, number, number],
    dateA: string,
    dateB: string,
  ) => Promise<EvidencePaths>;
  sendAdminDigestImpl?: typeof sendAdminDigest;
  sendAuthorityDigestImpl?: typeof sendAuthorityDigest;
  sendFailureNoticeImpl?: typeof sendFailureNotice;
  log?: (line: string) => void;
}

interface AreaContext {
  run: MonitorRun;
  dateA: string | null;
  dateB: string | null;
  analysedPct: number | null;
  rendersUsed: number;
  stage: string;
}

function noDigest(reason: string): DigestResult {
  return { sent: false, notified: 0, recipients: 0, reason };
}

function bboxOfArea(area: WatchArea): [number, number, number, number] {
  return [area.min_lng, area.min_lat, area.max_lng, area.max_lat];
}

/** Runs one area; never throws (failures are recorded on the run/area). */
export async function runMonitorArea(
  area: WatchArea,
  trigger: "cron" | "manual",
  deps: MonitorDeps,
  settings: MonitorSettings,
): Promise<MonitorAreaResult> {
  const { store, env } = deps;
  const now = deps.now();
  const random = deps.random ?? Math.random;
  const search = deps.searchCatalogImpl ?? searchCatalog;
  const analyze = deps.analyzeImpl ?? runMonitorAnalysis;
  const capture = deps.captureEvidenceImpl ?? captureEvidence;
  const adminDigest = deps.sendAdminDigestImpl ?? sendAdminDigest;
  const authorityDigest = deps.sendAuthorityDigestImpl ?? sendAuthorityDigest;
  const failureNotice = deps.sendFailureNoticeImpl ?? sendFailureNotice;

  let run: MonitorRun;
  try {
    run = await store.createRun(area.id, trigger, "search");
  } catch (error) {
    await store.releaseArea(area.id).catch(() => undefined);
    return {
      runId: "",
      areaId: area.id,
      status: "failed",
      skipReason: null,
      newEvents: 0,
      seenEvents: 0,
      notified: 0,
      rendersUsed: 0,
      error: sanitizeErrorMessage(error),
    };
  }

  const ctx: AreaContext = {
    run,
    dateA: null,
    dateB: null,
    analysedPct: null,
    rendersUsed: 0,
    stage: "search",
  };

  const finishSkip = async (reason: string, nextAt: string): Promise<MonitorAreaResult> => {
    const finished = deps.now().toISOString();
    await store.updateRun(run.id, {
      status: "skipped",
      stage: reason,
      date_a: ctx.dateA,
      date_b: ctx.dateB,
      analysed_pct: ctx.analysedPct,
      stats: { renders_used: ctx.rendersUsed, skip_reason: reason },
      error: reason,
      finished_at: finished,
    });
    await store.updateArea(area.id, { next_run_at: nextAt });
    return {
      runId: run.id,
      areaId: area.id,
      status: "skipped",
      skipReason: reason,
      newEvents: 0,
      seenEvents: 0,
      notified: 0,
      rendersUsed: ctx.rendersUsed,
    };
  };

  try {
    ctx.stage = "search";
    const searchFrom = addDays(isoDate(now), -(area.cadence_days + 10));
    const hits = await search({
      bbox: bboxOfArea(area),
      from: searchFrom,
      to: isoDate(now),
      maxCloud: 100,
      // CDSE STAC rejects limit > 100 (the monitoring failure).
      limit: 100,
    });
    const sceneB = latestScene(hits, area.last_scene_date);
    if (!sceneB) {
      return await finishSkip("NO_NEW_SCENE", nextSkipAt(now, "NO_NEW_SCENE"));
    }
    ctx.dateB = sceneB.date;

    ctx.stage = "baseline";
    await store.updateRun(run.id, { stage: "baseline" });
    const target = addDays(sceneB.date, -area.baseline_days);
    const baselineHits = await search({
      bbox: bboxOfArea(area),
      from: addDays(target, -MONITOR_BASELINE_TOLERANCE_DAYS),
      to: sceneB.date,
      maxCloud: 100,
      limit: 100,
    });
    const baseline = selectBaseline(baselineHits, sceneB.date, area.baseline_days);
    if (!baseline) {
      return await finishSkip("NO_BASELINE", nextSkipAt(now, "NO_BASELINE"));
    }
    ctx.dateA = baseline.date;
    await store.updateRun(run.id, {
      stage: "analyze",
      date_a: baseline.date,
      date_b: sceneB.date,
      scene_info: {
        b: { date: sceneB.date, cloud: sceneB.cloudCover, id: sceneB.id },
        a: { date: baseline.date, cloud: baseline.cloudCover, id: baseline.id },
      },
    });

    const dayStart = dayStartIso(now);
    const usedToday = await store.rendersToday(dayStart);
    const planned = 2;
    if (!rendersWithinBudget(usedToday, planned, env.MONITOR_MAX_RENDERS_PER_DAY)) {
      return await finishSkip("BUDGET", nextSkipAt(now, "BUDGET"));
    }

    ctx.stage = "analyze";
    let analysis;
    try {
      analysis = await analyze(area, baseline.date, sceneB.date, (stage) => {
        void store.updateRun(run.id, { stage });
      });
      ctx.rendersUsed += planned;
    } catch (error) {
      const code = (error as { code?: string }).code;
      if (code === "DAILY_BUDGET_EXCEEDED") {
        return await finishSkip("BUDGET", nextSkipAt(now, "BUDGET"));
      }
      throw error;
    }
    ctx.analysedPct = analysis.validPct;
    ctx.stage = "events";
    await store.updateRun(run.id, { stage: "events", analysed_pct: analysis.validPct });

    if (shouldSkipCoverage(analysis.validPct)) {
      return await finishSkip("LOW_COVERAGE", nextSkipAt(now, "LOW_COVERAGE"));
    }

    const candidates = candidatesFromArtifact(analysis.artifact, area.classes);
    const existing = await store.listAreaEvents(area.id);
    const matches = existing.map((row) => ({
      geometry: row.geometry,
      centroid: [row.centroid_lng, row.centroid_lat] as [number, number],
    }));
    const observedAt = deps.now().toISOString();
    const newRows: Array<{ row: ChangeEventRow; bbox: [number, number, number, number] }> = [];
    let newCount = 0;
    let seenCount = 0;

    for (const candidate of candidates) {
      const match = findDuplicate(candidate, matches);
      if (match !== null) {
        const row = existing[match];
        const observations = row.observations + 1;
        const persisted = observations >= 2;
        const peak = Math.max(row.peak_area_ha ?? 0, candidate.areaHa);
        await store.updateEvent(row.id, {
          last_run_id: run.id,
          last_date: sceneB.date,
          last_seen_at: observedAt,
          observations,
          persisted,
          area_ha: candidate.areaHa,
          peak_area_ha: peak,
          confidence: candidate.confidence,
          tier: candidate.tier,
        });
        await store.addObservation({
          event_id: row.id,
          run_id: run.id,
          scene_date: sceneB.date,
          area_ha: candidate.areaHa,
          confidence: candidate.confidence,
        });
        existing[match] = {
          ...row,
          observations,
          persisted,
          area_ha: candidate.areaHa,
          peak_area_ha: peak,
          last_date: sceneB.date,
          last_seen_at: observedAt,
          confidence: candidate.confidence,
          tier: candidate.tier,
        };
        matches[match] = { geometry: row.geometry, centroid: candidate.centroid };
        seenCount += 1;
      } else {
        const inserted = await store.insertEvent({
          area_id: area.id,
          first_run_id: run.id,
          last_run_id: run.id,
          class: candidate.classKey,
          sub_label: null,
          geometry: candidate.geometry,
          centroid_lng: candidate.centroid[0],
          centroid_lat: candidate.centroid[1],
          area_ha: candidate.areaHa,
          peak_area_ha: candidate.areaHa,
          confidence: candidate.confidence,
          tier: candidate.tier,
          evidence: {},
          observations: 1,
          persisted: false,
          status: "new",
          notes: null,
          reviewed_by: null,
          reviewed_at: null,
          first_date: sceneB.date,
          last_date: sceneB.date,
          first_detected_at: observedAt,
          last_seen_at: observedAt,
          admin_notified_at: null,
          authority_notified_at: null,
          before_path: null,
          after_path: null,
        });
        await store.addObservation({
          event_id: inserted.id,
          run_id: run.id,
          scene_date: sceneB.date,
          area_ha: candidate.areaHa,
          confidence: candidate.confidence,
        });
        existing.push(inserted);
        matches.push({ geometry: inserted.geometry, centroid: candidate.centroid });
        newRows.push({ row: inserted, bbox: candidate.bbox });
        newCount += 1;
      }
    }

    if (newRows.length > 0) {
      ctx.stage = "evidence";
      await store.updateRun(run.id, { stage: "evidence" });
      let budgetUsed = await store.rendersToday(dayStart);
      for (const entry of newRows.slice(0, MONITOR_MAX_NEW_EVIDENCE)) {
        if (!rendersWithinBudget(budgetUsed, 2, env.MONITOR_MAX_RENDERS_PER_DAY)) break;
        try {
          const paths = await capture(
            store,
            area,
            entry.row.id,
            entry.bbox,
            baseline.date,
            sceneB.date,
          );
          ctx.rendersUsed += 2;
          budgetUsed += 2;
          await store.updateEvent(entry.row.id, {
            before_path: paths.beforePath,
            after_path: paths.afterPath,
          });
        } catch {
          // Evidence is optional; the event stays without images.
        }
      }
    }

    ctx.stage = "notify";
    await store.updateRun(run.id, { stage: "notify" });
    const allRows = await store.listAreaEvents(area.id);
    let admin: DigestResult = noDigest("SKIPPED");
    try {
      admin = await adminDigest({
        env,
        store,
        settings,
        area,
        run,
        events: selectDigestEvents(allRows, settings),
        now: deps.now(),
      });
    } catch {
      admin = noDigest("SEND_FAILED");
    }
    try {
      await authorityDigest({ env, store, settings, area, run, events: allRows });
    } catch {
      // Authority mail is best effort; the run still succeeds.
    }

    const finished = deps.now().toISOString();
    await store.updateRun(run.id, {
      status: "succeeded",
      stage: "done",
      date_a: baseline.date,
      date_b: sceneB.date,
      analysed_pct: analysis.validPct,
      events_new: newCount,
      events_seen: seenCount,
      stats: { renders_used: ctx.rendersUsed, notified: admin.notified },
      finished_at: finished,
    });
    await store.updateArea(area.id, {
      last_run_at: finished,
      last_scene_date: sceneB.date,
      next_run_at: nextSuccessAt(now, area.cadence_days, random),
      consecutive_failures: 0,
    });
    return {
      runId: run.id,
      areaId: area.id,
      status: "succeeded",
      skipReason: null,
      newEvents: newCount,
      seenEvents: seenCount,
      notified: admin.notified,
      rendersUsed: ctx.rendersUsed,
    };
  } catch (error) {
    const upstream = sanitizeUpstreamMessage(
      (error as { upstream?: string } | null)?.upstream ?? error,
    );
    const message = upstream || sanitizeErrorMessage(error);
    const failures = area.consecutive_failures + 1;
    const disable = failures >= MONITOR_MAX_FAILURES;
    const finished = deps.now().toISOString();
    try {
      await store.updateRun(run.id, {
        status: "failed",
        stage: ctx.stage,
        date_a: ctx.dateA,
        date_b: ctx.dateB,
        analysed_pct: ctx.analysedPct,
        stats: {
          renders_used: ctx.rendersUsed,
          debug: { stage: ctx.stage, upstream: message },
        },
        error: message.slice(0, 1000),
        finished_at: finished,
      });
      // Only the cron path advances the schedule / failure counter; a manual
      // "Run now" failure leaves them untouched.
      if (trigger === "cron") {
        await store.updateArea(area.id, {
          consecutive_failures: failures,
          next_run_at: nextRetryAt(now, failures),
          ...(disable ? { enabled: false } : {}),
        });
        if (disable) {
          const alreadySent = await store.failureNoticeSent(area.id).catch(() => true);
          if (!alreadySent) {
            await failureNotice({ env, store, area, message, now: deps.now() });
          }
        }
      }
    } catch {
      // Recording the failure must not mask the original error.
    }
    return {
      runId: run.id,
      areaId: area.id,
      status: "failed",
      skipReason: null,
      newEvents: 0,
      seenEvents: 0,
      notified: 0,
      rendersUsed: ctx.rendersUsed,
      error: message,
      stage: ctx.stage,
    };
  } finally {
    await store.releaseArea(area.id).catch(() => undefined);
  }
}

/** Claims due areas and runs them within the invocation budget. */
export async function runMonitorBatch(deps: MonitorDeps): Promise<CronSummary> {
  const { store, env } = deps;
  const startedAt = deps.now().getTime();
  const startedIso = deps.now().toISOString();

  const settings = await store.getSettings();
  if (!env.MONITOR_ENABLED || !settings.monitoring_enabled) {
    await store.recordCron("ok", startedIso);
    return {
      ok: true,
      status: "ok",
      areas: 0,
      succeeded: 0,
      failed: 0,
      skipped: 0,
      durationMs: 0,
      reason: "DISABLED",
    };
  }

  let claimed: WatchArea[] = [];
  try {
    claimed = await store.claimAreas(env.MONITOR_MAX_AREAS_PER_INVOCATION, MONITOR_LEASE_MINUTES);
  } catch (error) {
    const message = sanitizeErrorMessage(error);
    await store.recordCron("error", deps.now().toISOString()).catch(() => undefined);
    return {
      ok: false,
      status: "error",
      areas: 0,
      succeeded: 0,
      failed: 0,
      skipped: 0,
      durationMs: deps.now().getTime() - startedAt,
      reason: message,
    };
  }

  let succeeded = 0;
  let failed = 0;
  let skipped = 0;
  let stoppedEarly = false;
  let processed = 0;

  for (const area of claimed) {
    if (timeBudgetExhausted(startedAt, env.MONITOR_TIME_BUDGET_SECONDS, deps.now().getTime())) {
      stoppedEarly = true;
      for (const remaining of claimed.slice(processed)) {
        await store.releaseArea(remaining.id).catch(() => undefined);
      }
      break;
    }
    try {
      const result = await runMonitorArea(area, "cron", deps, settings);
      if (result.status === "succeeded") succeeded += 1;
      else if (result.status === "skipped") skipped += 1;
      else failed += 1;
    } catch {
      failed += 1;
    }
    processed += 1;
  }

  const status: CronSummary["status"] =
    failed > 0 ? (succeeded + skipped > 0 ? "partial" : "error") : stoppedEarly ? "partial" : "ok";
  const durationMs = deps.now().getTime() - startedAt;
  try {
    await store.recordCron(status, deps.now().toISOString());
  } catch {
    // A settings write failure must not hide the run summary.
  }
  return {
    ok: status !== "error",
    status,
    areas: claimed.length,
    succeeded,
    failed,
    skipped,
    durationMs,
  };
}
