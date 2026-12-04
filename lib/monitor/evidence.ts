/** Evidence JPEGs for new monitoring events (before/after true colour). */

import jpeg from "jpeg-js";
import { PNG } from "pngjs";
import { renderSceneImage } from "@/lib/cdse/process";
import { bboxPolygon } from "./evidenceGeometry";
import { evidenceWindow } from "./evidenceWindow";
import type { WatchArea } from "./types";
import type { MonitorStore } from "./store";

export { paddedEventBbox, bboxPolygon } from "./evidenceGeometry";

export const MONITOR_EVIDENCE_BUCKET = "monitor-evidence";
/** Long-side cap of an evidence image (well under the Process API limit). */
export const MONITOR_EVIDENCE_PX = 640;

/** PNG -> JPEG (quality 82) with pngjs/jpeg-js (no native deps). */
export function pngToJpeg(pngBytes: Buffer, quality = 82): Buffer {
  const decoded = PNG.sync.read(pngBytes);
  const encoded = jpeg.encode(
    { data: decoded.data, width: decoded.width, height: decoded.height },
    quality,
  );
  return encoded.data;
}

/** Renders one true-colour JPEG for an event bbox (network Process render). */
export async function renderEventJpeg(
  bbox: [number, number, number, number],
  date: string,
): Promise<Buffer> {
  const png = await renderSceneImage({
    geometry: bboxPolygon(evidenceWindow(bbox).bbox),
    date,
    composite: "true-color",
    maxSize: evidenceWindow(bbox).outputMaxSize,
    format: "png",
  });
  return pngToJpeg(png);
}

export interface EvidencePaths {
  beforePath: string;
  afterPath: string;
}

/** Captures and stores before/after JPEGs for one event. */
export async function captureEvidence(
  store: MonitorStore,
  area: WatchArea,
  eventId: string,
  bbox: [number, number, number, number],
  dateA: string,
  dateB: string,
): Promise<EvidencePaths> {
  await store.ensureBucket(MONITOR_EVIDENCE_BUCKET);
  const before = await renderEventJpeg(bbox, dateA);
  const after = await renderEventJpeg(bbox, dateB);
  const beforePath = `${area.id}/${eventId}/before.jpg`;
  const afterPath = `${area.id}/${eventId}/after.jpg`;
  await store.uploadObject(MONITOR_EVIDENCE_BUCKET, beforePath, before, "image/jpeg");
  await store.uploadObject(MONITOR_EVIDENCE_BUCKET, afterPath, after, "image/jpeg");
  return { beforePath, afterPath };
}
