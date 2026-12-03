/** Evidence generation service (dates, cache, store update) — testable. */

import { bboxFromGeometry } from "@/lib/cdse/geometry";
import type { captureEvidence } from "./evidence";
import type { MonitorStore } from "./store";
import type { ChangeEventRow, MonitorRun, WatchArea } from "./types";

export interface EvidenceDates {
  dateA: string;
  dateB: string;
}

export function evidenceDates(
  event: Pick<ChangeEventRow, "first_date" | "last_date">,
  run: Pick<MonitorRun, "date_a" | "date_b"> | null,
): EvidenceDates | null {
  const dateA = run?.date_a ?? event.first_date;
  const dateB = run?.date_b ?? event.last_date;
  return dateA && dateB ? { dateA, dateB } : null;
}

export async function generateEventEvidence(args: {
  store: MonitorStore;
  area: WatchArea;
  event: ChangeEventRow;
  run: MonitorRun | null;
  capture: typeof captureEvidence;
}): Promise<{ beforePath: string; afterPath: string; cached: boolean; dates: EvidenceDates }> {
  const { store, area, event, run, capture } = args;
  const dates = evidenceDates(event, run);
  if (!dates) {
    throw Object.assign(new Error("This event has no scene dates to render."), {
      code: "EVIDENCE_NO_DATES",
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
  });
  return { ...paths, cached: false, dates };
}
