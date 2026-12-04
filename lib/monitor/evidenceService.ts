/** Evidence generation service (dates, cache, store update) — testable. */

import { bboxFromGeometry } from "@/lib/cdse/geometry";
import type { captureEvidence } from "./evidence";
import type { MonitorStore } from "./store";
import type { ChangeEventRow, MonitorRun, WatchArea } from "./types";

export interface EvidenceDates {
  dateA: string;
  dateB: string;
  firstRun: MonitorRun | null;
  lastRun: MonitorRun | null;
}

/** Dates from the first/last detecting run, then the area's latest run. */
export async function resolveEvidenceDates(
  store: MonitorStore,
  event: Pick<
    ChangeEventRow,
    "area_id" | "first_run_id" | "last_run_id" | "evidence"
  >,
): Promise<EvidenceDates | null> {
  const firstRun = event.first_run_id ? await store.getRun(event.first_run_id) : null;
  const lastRun = event.last_run_id ? await store.getRun(event.last_run_id) : null;
  const fallback = (await store.listRuns(event.area_id, 1))[0] ?? null;
  const stored = (event.evidence ?? {}) as { before_date?: string; after_date?: string };
  const dateA =
    firstRun?.date_a ?? fallback?.date_a ?? stored.before_date ?? null;
  const dateB =
    lastRun?.date_b ?? fallback?.date_b ?? stored.after_date ?? null;
  return dateA && dateB ? { dateA, dateB, firstRun, lastRun } : null;
}

export async function generateEventEvidence(args: {
  store: MonitorStore;
  area: WatchArea;
  event: ChangeEventRow;
  capture: typeof captureEvidence;
}): Promise<{
  beforePath: string;
  afterPath: string;
  cached: boolean;
  dates: EvidenceDates;
}> {
  const { store, area, event, capture } = args;
  const dates = await resolveEvidenceDates(store, event);
  if (!dates) {
    throw Object.assign(new Error("This event has no scene dates to render."), {
      code: "EVIDENCE_NO_DATES",
      status: 400,
    });
  }
  if (dates.dateA === dates.dateB) {
    throw Object.assign(new Error("Same date: nothing to compare."), {
      code: "SAME_DATE",
      status: 400,
    });
  }
  if (event.before_path && event.after_path) {
    return {
      beforePath: event.before_path,
      afterPath: event.after_path,
      cached: true,
      dates,
    };
  }
  const bbox = bboxFromGeometry(event.geometry);
  if (!bbox) {
    throw Object.assign(new Error("The event has no geometry."), {
      code: "INVALID_GEOMETRY",
      status: 400,
    });
  }
  const paths = await capture(store, area, event.id, bbox, dates.dateA, dates.dateB);
  await store.updateEvent(event.id, {
    before_path: paths.beforePath,
    after_path: paths.afterPath,
    evidence: {
      ...(event.evidence ?? {}),
      before_date: dates.dateA,
      after_date: dates.dateB,
    },
  });
  return { ...paths, cached: false, dates };
}
