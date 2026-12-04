/** Evidence window sizing: at least 600 m square (or bbox + 300 m/side). */

export interface EvidenceWindow {
  bbox: [number, number, number, number];
  pixelWidth: number;
  pixelHeight: number;
  /** Process output long side: native pixels upsampled to at least 480. */
  outputMaxSize: number;
}

export const EVIDENCE_MIN_SIDE_M = 600;
export const EVIDENCE_MIN_OUTPUT_PX = 480;

export function evidenceWindow(bbox: [number, number, number, number]): EvidenceWindow {
  const [west, south, east, north] = bbox;
  const midLat = ((south + north) / 2) * (Math.PI / 180);
  const mPerLon = 111_320 * Math.cos(midLat);
  const mPerLat = 110_574;
  const widthM = Math.max(1, (east - west) * mPerLon);
  const heightM = Math.max(1, (north - south) * mPerLat);
  const targetW = Math.max(EVIDENCE_MIN_SIDE_M, widthM + 600);
  const targetH = Math.max(EVIDENCE_MIN_SIDE_M, heightM + 600);
  const cx = (west + east) / 2;
  const cy = (south + north) / 2;
  const halfLon = targetW / 2 / mPerLon;
  const halfLat = targetH / 2 / mPerLat;
  const padded: [number, number, number, number] = [
    cx - halfLon,
    cy - halfLat,
    cx + halfLon,
    cy + halfLat,
  ];
  const pixelWidth = Math.max(1, Math.min(2500, Math.round(targetW / 10)));
  const pixelHeight = Math.max(1, Math.min(2500, Math.round(targetH / 10)));
  return {
    bbox: padded,
    pixelWidth,
    pixelHeight,
    outputMaxSize: Math.min(2500, Math.max(EVIDENCE_MIN_OUTPUT_PX, Math.max(pixelWidth, pixelHeight))),
  };
}

/** Readable evidence date ("18 Oct 2026"). */
export function readableDate(iso: string | null | undefined): string {
  if (!iso) return "—";
  const date = new Date(`${iso.slice(0, 10)}T00:00:00Z`);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" });
}
