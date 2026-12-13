/**
 * Batched, resumable event persistence for the monitoring cron.
 *
 * One area read + one observation read, in-memory matching with an rbush
 * spatial index (IoU >= 0.4 or centroid <= 30 m + overlap), then chunked bulk
 * writes (100 rows) with an events_written checkpoint. A many-to-one match
 * keeps the largest patch per event; observations are keyed by distinct
 * scene_date so repeats never inflate the counter.
 */

import RBush from "rbush";
import { bboxFromGeometry } from "@/lib/cdse/geometry";
import { findDuplicate } from "./plan";
import { MONITOR_WRITE_CHUNK, type MonitorStore } from "./store";
import { MonitorTimeoutError } from "./timeout";
import type { CandidatePatch } from "./engine";
import type { ChangeEventRow, EventObservation, MonitorRun } from "./types";

interface EventItem {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
  event: ChangeEventRow;
}

interface CandidateItem {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
  candidate: CandidatePatch;
}

function itemOf(geometry: GeoJSON.Geometry): [number, number, number, number] | null {
  return bboxFromGeometry(geometry);
}

function bboxItem(
  bbox: [number, number, number, number],
): { minX: number; minY: number; maxX: number; maxY: number } {
  return { minX: bbox[0], minY: bbox[1], maxX: bbox[2], maxY: bbox[3] };
}

export interface EventsBatchResult {
  newCount: number;
  seenCount: number;
  written: number;
  total: number;
  belowCap: number;
  partial: boolean;
  uniqueErrors: number;
  timing: Record<string, number>;
}

export async function writeAreaEvents(args: {
  store: MonitorStore;
  run: MonitorRun;
  areaId: string;
  dateA: string;
  dateB: string;
  candidates: readonly CandidatePatch[];
  maxEvents: number;
  deadlineAt: number;
  clock: () => number;
  baseStats: Record<string, unknown>;
}): Promise<EventsBatchResult> {
  const { store, run, areaId, dateA, dateB, candidates, maxEvents, deadlineAt, clock, baseStats } = args;
  const timing: Record<string, number> = {};
  const runStart = clock();
  let startedAt = clock();

  const existing = await store.listMatchableEvents(areaId);
  timing.load_events_ms = clock() - startedAt;

  startedAt = clock();
  const index = new RBush<EventItem>();
  for (const event of existing) {
    const bbox = itemOf(event.geometry);
    if (bbox) index.insert({ ...bboxItem(bbox), event });
  }
  timing.index_ms = clock() - startedAt;

  startedAt = clock();
  const observations = await store.listObservationsForEvents(existing.map((event) => event.id));
  const observedDates = new Map<string, Set<string>>();
  for (const observation of observations) {
    if (!observation.scene_date) continue;
    const set = observedDates.get(observation.event_id) ?? new Set<string>();
    set.add(observation.scene_date);
    observedDates.set(observation.event_id, set);
  }
  timing.load_observations_ms = clock() - startedAt;

  startedAt = clock();
  const scored = candidates
    .map((candidate) => ({
      candidate,
      score: (candidate.confidence ?? 0) * Math.max(candidate.areaHa, 0.0001),
    }))
    .sort((a, b) => b.score - a.score);
  const kept = scored.slice(0, Math.max(1, maxEvents));
  const belowCap = Math.max(0, scored.length - kept.length);

  const matched = new Map<string, { event: ChangeEventRow; candidate: CandidatePatch }>();
  const selectedNew: CandidatePatch[] = [];
  const newIndex = new RBush<CandidateItem>();
  for (const entry of kept) {
    const candidate = entry.candidate;
    const hits = index.search(bboxItem(candidate.bbox));
    let match: ChangeEventRow | null = null;
    for (const hit of hits) {
      if (
        findDuplicate(candidate, [
          {
            geometry: hit.event.geometry,
            centroid: [hit.event.centroid_lng, hit.event.centroid_lat],
          },
        ]) !== null
      ) {
        match = hit.event;
        break;
      }
    }
    if (match) {
      const current = matched.get(match.id);
      // Many-to-one: keep the largest patch for the matched event.
      if (!current || candidate.areaHa > current.candidate.areaHa) {
        matched.set(match.id, { event: match, candidate });
      }
      continue;
    }
    const near = newIndex.search(bboxItem(candidate.bbox));
    const duplicate = near.some((item) => findDuplicate(candidate, [item.candidate]) !== null);
    if (!duplicate) {
      selectedNew.push(candidate);
      newIndex.insert({ ...bboxItem(candidate.bbox), candidate });
    }
  }
  timing.match_ms = clock() - startedAt;

  type Work =
    | { kind: "match"; event: ChangeEventRow; candidate: CandidatePatch }
    | { kind: "new"; candidate: CandidatePatch };
  const work: Work[] = [
    ...[...matched.values()].map((entry) => ({ kind: "match" as const, ...entry })),
    ...selectedNew.map((candidate) => ({ kind: "new" as const, candidate })),
  ];

  let written = 0;
  let uniqueErrors = 0;
  let partial = false;
  let seenCount = 0;
  let newCount = 0;
  let writeMs = 0;
  let observationMs = 0;

  for (let offset = 0; offset < work.length; offset += MONITOR_WRITE_CHUNK) {
    if (clock() >= deadlineAt) {
      if (written > 0) {
        partial = true;
        break;
      }
      throw new MonitorTimeoutError("events");
    }
    const chunk = work.slice(offset, offset + MONITOR_WRITE_CHUNK);
    const matchedChunk = chunk.filter(
      (item): item is Extract<Work, { kind: "match" }> => item.kind === "match",
    );
    const newChunk = chunk.filter(
      (item): item is Extract<Work, { kind: "new" }> => item.kind === "new",
    );

    const observationRows: Array<Omit<EventObservation, "id" | "created_at">> = [];

    if (matchedChunk.length > 0) {
      const updates = matchedChunk.map(({ event, candidate }) => {
        const dates = observedDates.get(event.id) ?? new Set<string>();
        const isNewScene = !dates.has(dateB);
        const observationsCount = dates.size + (isNewScene ? 1 : 0);
        if (isNewScene) {
          observationRows.push({
            event_id: event.id,
            run_id: run.id,
            scene_date: dateB,
            area_ha: candidate.areaHa,
            confidence: candidate.confidence,
          });
        }
        return {
          id: event.id,
          patch: {
            last_run_id: run.id,
            last_date: dateB,
            last_seen_at: new Date().toISOString(),
            observations: observationsCount,
            persisted: observationsCount >= 2,
            area_ha: candidate.areaHa,
            peak_area_ha: Math.max(event.peak_area_ha ?? 0, candidate.areaHa),
            confidence: candidate.confidence,
            tier: candidate.tier,
          } satisfies Partial<ChangeEventRow>,
        };
      });
      const writeStart = clock();
      try {
        await store.bulkUpdateEvents(updates);
      } catch (error) {
        uniqueErrors += 1;
        console.warn(
          `[monitor:events] matched update failed code=${(error as { code?: string }).code ?? "?"} ${
            (error as { message?: string }).message ?? ""
          }`.slice(0, 300),
        );
      }
      writeMs += clock() - writeStart;
      seenCount += matchedChunk.length;
    }

    if (newChunk.length > 0) {
      const newRows = newChunk.map(({ candidate }) => ({
        area_id: areaId,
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
        evidence: candidate.signature ?? {},
        observations: 1,
        persisted: false,
        status: "new" as const,
        notes: null,
        reviewed_by: null,
        reviewed_at: null,
        first_date: dateA,
        last_date: dateB,
        first_detected_at: new Date().toISOString(),
        last_seen_at: new Date().toISOString(),
        admin_notified_at: null,
        authority_notified_at: null,
        before_path: null,
        after_path: null,
      }));
      const writeStart = clock();
      try {
        const inserted = await store.bulkInsertEvents(newRows);
        writeMs += clock() - writeStart;
        inserted.forEach((row, indexInChunk) => {
          const candidate = newChunk[indexInChunk]?.candidate;
          if (!candidate) return;
          observationRows.push({
            event_id: row.id,
            run_id: run.id,
            scene_date: dateB,
            area_ha: candidate.areaHa,
            confidence: candidate.confidence,
          });
        });
        newCount += inserted.length;
      } catch (error) {
        uniqueErrors += 1;
        console.warn(
          `[monitor:events] insert failed code=${(error as { code?: string }).code ?? "?"} ${
            (error as { message?: string }).message ?? ""
          }`.slice(0, 300),
        );
        writeMs += clock() - writeStart;
      }
    }

    if (observationRows.length > 0) {
      const observationStart = clock();
      try {
        await store.bulkUpsertObservations(observationRows);
      } catch (error) {
        uniqueErrors += 1;
        console.warn(
          `[monitor:events] observation upsert failed code=${
            (error as { code?: string }).code ?? "?"
          } ${(error as { message?: string }).message ?? ""}`.slice(0, 300),
        );
      }
      observationMs += clock() - observationStart;
    }

    written += chunk.length;
    await store
      .updateRun(run.id, {
        stats: {
          ...baseStats,
          events_written: written,
          patch_count: work.length,
          events_below_cap: belowCap,
          partial: partial || undefined,
          timing: {
            ...timing,
            write_ms: writeMs,
            observations_ms: observationMs,
            total_ms: clock() - startedAt + (timing.load_events_ms ?? 0),
          },
        },
      })
      .catch(() => undefined);
  }

  timing.write_ms = writeMs;
  timing.observations_ms = observationMs;
  timing.total_events_ms = clock() - runStart;
  timing.patch_count = candidates.length;
  timing.matched_patches = matched.size;
  timing.new_patches = newCount;
  timing.below_cap = belowCap;

  console.log(
    `[monitor:events] patches=${candidates.length} loaded=${existing.length} matched=${matched.size} new=${newCount} written=${written} below_cap=${belowCap} unique_errors=${uniqueErrors} timings=${JSON.stringify(
      timing,
    )}`,
  );

  return {
    newCount,
    seenCount,
    written,
    total: work.length,
    belowCap,
    partial,
    uniqueErrors,
    timing,
  };
}
