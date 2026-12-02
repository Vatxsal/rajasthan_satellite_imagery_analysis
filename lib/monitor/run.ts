/**
 * Monitoring orchestration.
 *
 * The run is finalized (run succeeded + area last_run_at/last_scene/next_run +
 * lease released) as soon as events are stored; evidence and digests then run
 * as pending work within the invocation budget, and are retried at the start
 * of the next cron/Run now call.
 */

import { searchCatalog, type CatalogHit } from "@/lib/cdse/catalog";
import { sanitizeUpstreamMessage } from "@/lib/cdse/errors";
import { ensureAdminRecipient } from "./recipients";
import { bboxFromGeometry } from "@/lib/cdse/geometry";
import type { ServerEnv } from "@/lib/env";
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
} from "./emails";
import type {
  ChangeEventRow,
  CronSummary,
  MonitorAreaResult,
  MonitorRun,
  MonitorSettings,
  WatchArea,
} from "./types";

/** Hard ceiling for a single upstream call (catalogue/process/evidence). */
export const MONITOR_UPSTREAM_TIMEOUT_MS = 60_000;

export class MonitorTimeoutError extends Error {
  readonly code = "MONITOR_TIMEOUT";

  constructor(stage: string) {
    super(`Timed out at stage ${stage}`);
    Object.setPrototypeOf(this, MonitorTimeoutError.prototype);
    this.name = "MonitorTimeoutError";
  }
}

export function assertDeadline(deadlineAt: number | undefined, stage: string, nowMs = Date.now()): void {
  if (deadlineAt !== undefined && nowMs >= deadlineAt) {
    throw new MonitorTimeoutError(stage);
  }
}

/** Rejects when an upstream promise exceeds the 60 s call ceiling. */
export async function withUpstreamTimeout<T>(
  promise: Promise<T>,
  stage: string,
  ms = MONITOR_UPSTREAM_TIMEOUT_MS,
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<T>((_, reject) => {
        timer = setTimeout(() => reject(new MonitorTimeoutError(stage)), ms);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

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

function bboxOfArea(area: WatchArea): [number, number, number, number] {
  return [Number(area.min_lng), Number(area.min_lat), Number(area.max_lng), Number(area.max_lat)];
}

function needsEvidence(events: readonly ChangeEventRow[]): boolean {
  return events.some((event) => !event.before_path || !event.after_path);
}

function needsNotify(events: readonly ChangeEventRow[], settings: MonitorSettings): boolean {
  const admin = selectDigestEvents(events, settings).length > 0;
  const authority =
    settings.authority_alerts_enabled &&
    events.some(
      (event) =>
        event.status === "confirmed" &&
        event.evidence?.authority_requested === true &&
        !event.authority_notified_at,
    );
  return admin || authority;
}

/** Marks running runs/areas past the 15-minute lease as interrupted. */
export async function cleanupStaleWork(
  store: MonitorStore,
  now: Date,
  leaseMinutes = MONITOR_LEASE_MINUTES,
): Promise<{ runs: number; areas: number }> {
  return store.cleanupStale(now, leaseMinutes);
}

/** Clears a lock and marks its running runs failed (Release lock button). */
export async function releaseAreaLock(
  store: MonitorStore,
  areaId: string,
  message = "Released manually",
): Promise<void> {
  await store.markAreaRunsFailed(areaId, message);
  await store.updateArea(areaId, { running_since: null });
}

interface PostWorkResult {
  notified: number;
  evidencePending: boolean;
  notifyPending: boolean;
}

/** Evidence + digests for one area (best effort, deadline-aware). */
async function completeAreaPostWork(args: {
  store: MonitorStore;
  env: ServerEnv;
  settings: MonitorSettings;
  area: WatchArea;
  run: MonitorRun | null;
  deps: MonitorDeps;
  deadlineAt: number;
  now: Date;
}): Promise<PostWorkResult> {
  const { store, env, settings, area, run, deps, deadlineAt, now } = args;
  const clock = () => deps.now().getTime();
  const capture = deps.captureEvidenceImpl ?? captureEvidence;
  const adminDigest = deps.sendAdminDigestImpl ?? sendAdminDigest;
  const authorityDigest = deps.sendAuthorityDigestImpl ?? sendAuthorityDigest;

  let events = await store.listAreaEvents(area.id);
  const dayStart = dayStartIso(now);
  let budgetUsed = await store.rendersToday(dayStart);

  const missing = events.filter((event) => !event.before_path || !event.after_path);
  let attempted = 0;
  for (const event of missing) {
    if (attempted >= MONITOR_MAX_NEW_EVIDENCE) break;
    if (clock() >= deadlineAt) break;
    if (!rendersWithinBudget(budgetUsed, 2, env.MONITOR_MAX_RENDERS_PER_DAY)) break;
    const bbox = bboxFromGeometry(event.geometry);
    if (!bbox) continue;
    attempted += 1;
    const dateA = event.first_date ?? run?.date_a ?? isoDate(now);
    const dateB = event.last_date ?? run?.date_b ?? isoDate(now);
    try {
      const paths = await withUpstreamTimeout(
        capture(store, area, event.id, bbox, dateA, dateB),
        "evidence",
      );
      await store.updateEvent(event.id, {
        before_path: paths.beforePath,
        after_path: paths.afterPath,
      });
      budgetUsed += 2;
    } catch {
      // Evidence is optional and retried on the next pending pass.
    }
  }

  events = await store.listAreaEvents(area.id);
  let notified = 0;
  if (run && clock() < deadlineAt) {
    try {
      const result = await adminDigest({
        env,
        store,
        settings,
        area,
        run,
        events: selectDigestEvents(events, settings),
        now,
      });
      notified = result.notified;
    } catch {
      notified = 0;
    }
  }
  if (run && clock() < deadlineAt) {
    try {
      await authorityDigest({ env, store, settings, area, run, events });
    } catch {
      // best effort
    }
  }

  const refreshed = await store.listAreaEvents(area.id);
  return {
    notified,
    evidencePending: needsEvidence(refreshed),
    notifyPending: needsNotify(refreshed, settings),
  };
}

/**
 * Completes unfinished evidence/digests (start of every cron call and every
 * Run now, before claiming new areas). No-op when nothing is pending.
 */
export async function processPendingWork(
  store: MonitorStore,
  env: ServerEnv,
  settings: MonitorSettings,
  now: Date,
  deadlineAt: number,
  deps: MonitorDeps,
  areaId?: string,
): Promise<{ areas: number; notified: number; evidencePending: number }> {
  const area = areaId ? await store.getArea(areaId) : null;
  const areas = areaId ? (area ? [area] : []) : await store.listAreas();
  let processed = 0;
  let notified = 0;
  let evidencePending = 0;
  for (const candidate of areas) {
    if (deps.now().getTime() >= deadlineAt) break;
    const events = await store.listAreaEvents(candidate.id);
    if (events.length === 0) continue;
    const run = (await store.listRuns(candidate.id, 1))[0] ?? null;
    const pending =
      needsEvidence(events) || needsNotify(events, settings);
    if (!pending) continue;
    const result = await completeAreaPostWork({
      store,
      env,
      settings,
      area: candidate,
      run,
      deps,
      deadlineAt,
      now,
    });
    processed += 1;
    notified += result.notified;
    if (result.evidencePending) evidencePending += 1;
    if (run) {
      const stats = run.stats ?? {};
      await store
        .updateRun(run.id, {
          stats: {
            ...stats,
            notified: Number(stats.notified ?? 0) + result.notified,
            evidence_pending: result.evidencePending,
            notify_pending: result.notifyPending,
          },
        })
        .catch(() => undefined);
    }
  }
  return { areas: processed, notified, evidencePending };
}

/** Runs one area; never throws (failures are recorded on the run/area). */
export async function runMonitorArea(
  area: WatchArea,
  trigger: "cron" | "manual",
  deps: MonitorDeps,
  settings: MonitorSettings,
  options: { deadlineAt?: number } = {},
): Promise<MonitorAreaResult> {
  const { store, env } = deps;
  const now = deps.now();
  const deadlineAt =
    options.deadlineAt ?? now.getTime() + env.MONITOR_TIME_BUDGET_SECONDS * 1000;
  const random = deps.random ?? Math.random;
  const search = deps.searchCatalogImpl ?? searchCatalog;
  const analyze = deps.analyzeImpl ?? runMonitorAnalysis;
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
      stage: "search",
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
  let lockReleased = false;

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
    if (trigger === "cron") {
      await store.updateArea(area.id, { next_run_at: nextAt });
    }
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
    assertDeadline(deadlineAt, "search", deps.now().getTime());
    const searchFrom = addDays(isoDate(now), -(area.cadence_days + 10));
    const hits = await withUpstreamTimeout(
      search({
        bbox: bboxOfArea(area),
        from: searchFrom,
        to: isoDate(now),
        maxCloud: 100,
        limit: 100,
      }),
      "search",
    );
    const sceneB = latestScene(hits, area.last_scene_date);
    if (!sceneB) {
      return await finishSkip("NO_NEW_SCENE", nextSkipAt(now, "NO_NEW_SCENE"));
    }
    ctx.dateB = sceneB.date;

    ctx.stage = "baseline";
    assertDeadline(deadlineAt, "baseline", deps.now().getTime());
    await store.updateRun(run.id, { stage: "baseline" });
    const target = addDays(sceneB.date, -area.baseline_days);
    const baselineHits = await withUpstreamTimeout(
      search({
        bbox: bboxOfArea(area),
        from: addDays(target, -MONITOR_BASELINE_TOLERANCE_DAYS),
        to: sceneB.date,
        maxCloud: 100,
        limit: 100,
      }),
      "baseline",
    );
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
    if (!rendersWithinBudget(usedToday, 2, env.MONITOR_MAX_RENDERS_PER_DAY)) {
      return await finishSkip("BUDGET", nextSkipAt(now, "BUDGET"));
    }

    ctx.stage = "analyze";
    assertDeadline(deadlineAt, "analyze", deps.now().getTime());
    let analysis;
    try {
      analysis = await withUpstreamTimeout(
        analyze(area, baseline.date, sceneB.date, (stage) => {
          void store.updateRun(run.id, { stage });
        }),
        "analyze",
      );
      ctx.rendersUsed += 2;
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
      assertDeadline(deadlineAt, "events", deps.now().getTime());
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

    // FINISH EARLY: finalize the run + schedule + lease before evidence/email.
    const allRows = await store.listAreaEvents(area.id);
    const evidencePending = needsEvidence(allRows);
    const notifyPending = needsNotify(allRows, settings);
    const finished = deps.now().toISOString();
    await store.updateRun(run.id, {
      status: "succeeded",
      stage: "done",
      date_a: baseline.date,
      date_b: sceneB.date,
      analysed_pct: analysis.validPct,
      events_new: newCount,
      events_seen: seenCount,
      stats: {
        renders_used: ctx.rendersUsed,
        notified: 0,
        evidence_pending: evidencePending,
        notify_pending: notifyPending,
      },
      finished_at: finished,
    });
    await store.updateArea(area.id, {
      last_run_at: finished,
      last_scene_date: sceneB.date,
      running_since: null,
      // Only the cron path advances the schedule / resets the counter.
      ...(trigger === "cron"
        ? {
            next_run_at: nextSuccessAt(now, area.cadence_days, random),
            consecutive_failures: 0,
          }
        : {}),
    });
    lockReleased = true;
    await store.releaseArea(area.id).catch(() => undefined);

    // Pending work (evidence, digests) runs after finalization, best effort.
    let post: PostWorkResult = {
      notified: 0,
      evidencePending,
      notifyPending,
    };
    if (deps.now().getTime() < deadlineAt) {
      try {
        post = await completeAreaPostWork({
          store,
          env,
          settings,
          area,
          run: { ...run, date_a: baseline.date, date_b: sceneB.date, analysed_pct: analysis.validPct },
          deps,
          deadlineAt,
          now: deps.now(),
        });
      } catch {
        // Pending flags stay true for the next cron/Run now pass.
      }
    }
    try {
      const current = (await store.listRuns(area.id, 1))[0];
      const stats = current?.stats ?? {};
      await store.updateRun(run.id, {
        stats: {
          ...stats,
          renders_used: ctx.rendersUsed,
          notified: post.notified,
          evidence_pending: post.evidencePending,
          notify_pending: post.notifyPending,
        },
      });
    } catch {
      // The run is already finalized; pending flags remain for the next pass.
    }

    return {
      runId: run.id,
      areaId: area.id,
      status: "succeeded",
      skipReason: null,
      newEvents: newCount,
      seenEvents: seenCount,
      notified: post.notified,
      rendersUsed: ctx.rendersUsed,
    };
  } catch (error) {
    const isTimeout =
      (error as { code?: string } | null)?.code === "MONITOR_TIMEOUT" ||
      error instanceof MonitorTimeoutError;
    const upstream = sanitizeUpstreamMessage(
      (error as { upstream?: string } | null)?.upstream ?? (isTimeout ? "" : error),
    );
    const message = isTimeout
      ? `Timed out at stage ${ctx.stage}`
      : upstream || sanitizeErrorMessage(error);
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
    if (!lockReleased) await store.releaseArea(area.id).catch(() => undefined);
  }
}

/** Claims due areas and runs them within the invocation budget. */
export async function runMonitorBatch(deps: MonitorDeps): Promise<CronSummary> {
  const { store, env } = deps;
  const startedAt = deps.now().getTime();
  const startedIso = deps.now().toISOString();
  const deadlineAt = startedAt + env.MONITOR_TIME_BUDGET_SECONDS * 1000;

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

  // Admin mailbox must never silently pause digests.
  await ensureAdminRecipient(store, env.EMAIL_FIXED_RECIPIENT).catch(() => undefined);

  // Stale locks + pending evidence/digests come before new work.
  await cleanupStaleWork(store, deps.now()).catch(() => undefined);
  if (!timeBudgetExhausted(startedAt, env.MONITOR_TIME_BUDGET_SECONDS, deps.now().getTime())) {
    await processPendingWork(store, env, settings, deps.now(), deadlineAt, deps).catch(
      () => undefined,
    );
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
      const result = await runMonitorArea(area, "cron", deps, settings, { deadlineAt });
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
