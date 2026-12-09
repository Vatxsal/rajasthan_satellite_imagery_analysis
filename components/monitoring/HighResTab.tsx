"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AlertTriangle, Download, ImagePlus, RefreshCw, Trash2 } from "lucide-react";
import Button from "@/components/ui/Button";
import type { WatchArea } from "@/lib/monitor/types";
import type { VhrComparisonRow, VhrEventRow, VhrImageRow } from "@/lib/vhr/types";

interface Props {
  areas: WatchArea[];
  canUpload: boolean;
}

interface ComparisonDetail {
  comparison: VhrComparisonRow;
  imageA: VhrImageRow;
  imageB: VhrImageRow;
  events: VhrEventRow[];
}

const CLASS_LABELS: Record<string, string> = {
  builtup_increase: "Built-up increase",
  veg_loss: "Vegetation loss",
  veg_gain: "Vegetation gain",
};

function dateOnly(value: string | null | undefined): string {
  return value ? value.slice(0, 10) : "—";
}

async function json<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, { ...init, credentials: "same-origin" });
  const body = await response.json().catch(() => null);
  if (!response.ok) throw new Error((body as { message?: string } | null)?.message ?? `Request failed (${response.status}).`);
  return body as T;
}

export default function HighResTab({ areas, canUpload }: Props) {
  const [areaId, setAreaId] = useState("");
  const [images, setImages] = useState<VhrImageRow[]>([]);
  const [comparisons, setComparisons] = useState<VhrComparisonRow[]>([]);
  const [detail, setDetail] = useState<ComparisonDetail | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [stage, setStage] = useState<string | null>(null);
  const [acquisitionDate, setAcquisitionDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [sensor, setSensor] = useState("");
  const [licenseNote, setLicenseNote] = useState("");
  const [bandOrder, setBandOrder] = useState<"" | "RGB" | "RGBN" | "GRAY">("");
  const [imageA, setImageA] = useState("");
  const [imageB, setImageB] = useState("");
  const [sensitivity, setSensitivity] = useState<"low" | "medium" | "high">("medium");
  const [minPatch, setMinPatch] = useState("16");
  const [swipe, setSwipe] = useState(50);
  const [timeline, setTimeline] = useState(0);
  const fileRef = useRef<HTMLInputElement>(null);

  const area = areas.find((row) => row.id === areaId) ?? null;
  const sorted = useMemo(
    () => [...images].sort((a, b) => a.acquired_at.localeCompare(b.acquired_at)),
    [images],
  );

  const load = useCallback(async (id: string) => {
    if (!id) return;
    try {
      const body = await json<{ images: VhrImageRow[]; comparisons: VhrComparisonRow[] }>(
        `/api/vhr/uploads?areaId=${encodeURIComponent(id)}`,
      );
      setImages(body.images);
      setComparisons(body.comparisons);
      const running = body.comparisons.find((row) => row.status === "running");
      setStage(running ? running.stage ?? "Running" : null);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Could not load high-resolution imagery.");
    }
  }, []);

  useEffect(() => {
    if (!areaId && areas[0]) setAreaId(areas[0].id);
  }, [areas, areaId]);
  useEffect(() => {
    if (areaId) void load(areaId);
  }, [areaId, load]);
  useEffect(() => {
    if (!areaId || !stage) return;
    const timer = setInterval(() => void load(areaId), 4000);
    return () => clearInterval(timer);
  }, [areaId, stage, load]);

  async function uploadFiles(files: FileList | null) {
    if (!files?.length || !areaId) return;
    setBusy("upload");
    setError(null);
    const failures: string[] = [];
    try {
      for (const file of Array.from(files)) {
        try {
          if (file.size > 50 * 1024 * 1024) throw new Error(`${file.name}: over 50 MB.`);
          const created = await json<{ image: VhrImageRow; uploadUrl: string }>("/api/vhr/uploads", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              areaId,
              name: file.name.replace(/\.tiff?$/i, ""),
              acquisitionDate,
              sensor,
              licenseNote,
              bandOrder: bandOrder || undefined,
              sizeBytes: file.size,
              filename: file.name,
            }),
          });
          const put = await fetch(created.uploadUrl, {
            method: "PUT",
            headers: { "Content-Type": file.type || "image/tiff" },
            body: file,
          });
          if (!put.ok) throw new Error(`${file.name}: direct upload failed (${put.status}).`);
          await fetch(`/api/vhr/uploads/${created.image.id}/validate`, {
            method: "POST",
            credentials: "same-origin",
          }).then(async (response) => {
            if (!response.ok) {
              const body = await response.json().catch(() => null);
              failures.push(`${file.name}: ${(body as { message?: string } | null)?.message ?? "validation failed"}`);
            }
          });
        } catch (caught) {
          failures.push(caught instanceof Error ? caught.message : `${file.name}: upload failed.`);
        }
      }
      await load(areaId);
      if (failures.length) setError(failures.join(" · "));
      if (fileRef.current) fileRef.current.value = "";
    } finally {
      setBusy(null);
    }
  }

  async function removeImage(id: string) {
    setBusy(id);
    try {
      await json(`/api/vhr/uploads/${id}`, { method: "DELETE" });
      if (imageA === id) setImageA("");
      if (imageB === id) setImageB("");
      await load(areaId);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Delete failed.");
    } finally {
      setBusy(null);
    }
  }

  async function compare(a: string, b: string) {
    if (!areaId || !a || !b) return;
    setBusy("compare");
    setError(null);
    setDetail(null);
    setStage("Starting comparison");
    try {
      const body = await json<{ comparison: VhrComparisonRow }>("/api/vhr/compare", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          areaId,
          imageA: a,
          imageB: b,
          settings: {
            sensitivity,
            minPatchPixels: Number(minPatch) || 16,
            classes: ["builtup_increase", "veg_loss", "veg_gain"],
          },
        }),
      });
      const full = await json<ComparisonDetail>(`/api/vhr/comparisons/${body.comparison.id}`);
      setDetail(full);
      setStage(null);
      await load(areaId);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Comparison failed.");
      setStage(null);
      await load(areaId);
    } finally {
      setBusy(null);
    }
  }

  async function compareSeries() {
    for (let index = 0; index < sorted.length - 1; index++) {
      await compare(sorted[index]!.id, sorted[index + 1]!.id);
    }
  }

  const validated = images.filter((image) => image.status === "validated");
  const selectedTimeline = sorted[timeline] ?? null;

  return (
    <div className="grid gap-3 lg:grid-cols-[minmax(0,360px)_minmax(0,1fr)]">
      <section className="flex flex-col gap-3">
        <div className="rounded border border-border bg-surface p-3">
          <p className="section-label">High-resolution upload</p>
          <div className="mt-2 grid gap-2">
            <label className="text-[10px] text-muted">
              Watch area
              <select
                value={areaId}
                onChange={(event) => {
                  setAreaId(event.target.value);
                  setImageA("");
                  setImageB("");
                  setDetail(null);
                }}
                className="mt-0.5 h-7 w-full rounded border border-border bg-surface px-1 text-[11px] text-text"
              >
                {areas.map((row) => (
                  <option key={row.id} value={row.id}>{row.name}</option>
                ))}
              </select>
            </label>
            <div className="grid grid-cols-2 gap-2">
              <label className="text-[10px] text-muted">
                Acquisition date
                <input
                  type="date"
                  required
                  value={acquisitionDate}
                  onChange={(event) => setAcquisitionDate(event.target.value)}
                  className="mt-0.5 h-7 w-full rounded border border-border bg-surface px-1 text-[11px] text-text"
                />
              </label>
              <label className="text-[10px] text-muted">
                Sensor / source
                <input
                  value={sensor}
                  onChange={(event) => setSensor(event.target.value)}
                  placeholder="Cartosat-3, drone"
                  className="mt-0.5 h-7 w-full rounded border border-border bg-surface px-1 text-[11px] text-text"
                />
              </label>
            </div>
            <div className="grid grid-cols-2 gap-2">
              <label className="text-[10px] text-muted">
                Band order
                <select
                  value={bandOrder}
                  onChange={(event) => setBandOrder(event.target.value as typeof bandOrder)}
                  className="mt-0.5 h-7 w-full rounded border border-border bg-surface px-1 text-[11px] text-text"
                >
                  <option value="">Auto from bands</option>
                  <option value="RGB">RGB (3)</option>
                  <option value="RGBN">RGBN (4)</option>
                  <option value="GRAY">GRAY (1)</option>
                </select>
              </label>
              <label className="text-[10px] text-muted">
                Licence note
                <input
                  value={licenseNote}
                  onChange={(event) => setLicenseNote(event.target.value)}
                  placeholder="NRSC / internal"
                  className="mt-0.5 h-7 w-full rounded border border-border bg-surface px-1 text-[11px] text-text"
                />
              </label>
            </div>
            <input
              ref={fileRef}
              type="file"
              accept=".tif,.tiff,image/tiff"
              multiple
              disabled={!canUpload || busy === "upload" || !area}
              onChange={(event) => void uploadFiles(event.target.files)}
              className="text-[11px] text-muted"
            />
            <p className="text-[10px] text-muted">
              Up to 12 images per area, 50 MB each; max 20 uploads/day. Files upload directly to private storage.
            </p>
          </div>
        </div>

        <div className="rounded border border-border bg-surface p-3">
          <div className="flex items-center justify-between">
            <p className="section-label">Images ({images.length}/12)</p>
            <Button size="sm" variant="ghost" onClick={() => void load(areaId)}><RefreshCw size={12} /></Button>
          </div>
          <div className="mt-2 max-h-[330px] overflow-auto">
            {sorted.length === 0 && <p className="text-[11px] text-muted">No images yet.</p>}
            {sorted.map((image) => (
              <div key={image.id} className="mb-2 rounded border border-border bg-surface-2 p-1.5">
                <div className="flex gap-2">
                  {image.preview_path && (
                    <img
                      src={`/api/vhr/uploads/${image.id}/preview`}
                      alt={image.name}
                      className="h-12 w-16 rounded object-cover"
                    />
                  )}
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-[11px] text-text">{image.name}</p>
                    <p className="text-[10px] text-muted">
                      {dateOnly(image.acquired_at)} · {image.sensor || "sensor not stated"} · {image.band_order ?? "?"} · {image.resolution_m ? `${Number(image.resolution_m).toFixed(1)} m` : "—"}
                    </p>
                    <p className="truncate text-[10px] text-muted">
                      {image.uploaded_by ?? "unknown"} · {image.license_note || "no licence note"}
                    </p>
                    {image.status === "failed" && <p className="text-[10px] text-danger">{image.error}</p>}
                    {image.status === "uploaded" && <p className="text-[10px] text-warning">Awaiting validation</p>}
                  </div>
                  <button
                    type="button"
                    aria-label={`Delete ${image.name}`}
                    disabled={!canUpload || busy === image.id}
                    onClick={() => void removeImage(image.id)}
                    className="text-muted hover:text-danger"
                  >
                    <Trash2 size={13} />
                  </button>
                </div>
              </div>
            ))}
          </div>
        </div>

        <div className="rounded border border-border bg-surface p-3">
          <p className="section-label">Compare</p>
          <div className="mt-2 grid gap-2">
            <div className="grid grid-cols-2 gap-2">
              <label className="text-[10px] text-muted">
                Before
                <select value={imageA} onChange={(event) => setImageA(event.target.value)} className="mt-0.5 h-7 w-full rounded border border-border bg-surface px-1 text-[11px]">
                  <option value="">Select</option>
                  {validated.map((image) => <option key={image.id} value={image.id}>{dateOnly(image.acquired_at)} · {image.sensor || image.name}</option>)}
                </select>
              </label>
              <label className="text-[10px] text-muted">
                After
                <select value={imageB} onChange={(event) => setImageB(event.target.value)} className="mt-0.5 h-7 w-full rounded border border-border bg-surface px-1 text-[11px]">
                  <option value="">Select</option>
                  {validated.map((image) => <option key={image.id} value={image.id}>{dateOnly(image.acquired_at)} · {image.sensor || image.name}</option>)}
                </select>
              </label>
            </div>
            <div className="grid grid-cols-2 gap-2">
              <label className="text-[10px] text-muted">
                Sensitivity
                <select value={sensitivity} onChange={(event) => setSensitivity(event.target.value as typeof sensitivity)} className="mt-0.5 h-7 w-full rounded border border-border bg-surface px-1 text-[11px]">
                  <option value="low">Low ×1.5</option>
                  <option value="medium">Medium ×1</option>
                  <option value="high">High ×0.7</option>
                </select>
              </label>
              <label className="text-[10px] text-muted">
                Minimum patch (px)
                <input type="number" min={16} value={minPatch} onChange={(event) => setMinPatch(event.target.value)} className="mt-0.5 h-7 w-full rounded border border-border bg-surface px-1 text-[11px]" />
              </label>
            </div>
            <div className="flex gap-2">
              <Button size="sm" disabled={!canUpload || busy === "compare" || !imageA || !imageB} onClick={() => void compare(imageA, imageB)}>
                Compare pair
              </Button>
              <Button size="sm" variant="ghost" disabled={!canUpload || busy === "compare" || sorted.length < 2} onClick={() => void compareSeries()}>
                All consecutive pairs
              </Button>
            </div>
            {stage && <p className="text-[11px] text-accent">Working: {stage}…</p>}
          </div>
        </div>
      </section>

      <section className="min-w-0 rounded border border-border bg-surface p-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <p className="section-label">VHR results</p>
            <p className="text-[10px] text-muted">Candidates for field verification. Shadows, off-nadir lean, season and paint colour can mislead.</p>
          </div>
          {detail && (
            <div className="flex gap-1">
              {(["geojson", "shapefile", "csv"] as const).map((format) => (
                <a
                  key={format}
                  href={`/api/vhr/comparisons/${detail.comparison.id}/export?format=${format}`}
                  className="inline-flex items-center gap-1 rounded border border-border px-1.5 py-0.5 text-[10px] text-muted hover:text-text"
                >
                  <Download size={11} /> {format === "shapefile" ? "SHP zip" : format.toUpperCase()}
                </a>
              ))}
            </div>
          )}
        </div>
        {error && <p className="mt-2 flex items-center gap-1 text-[11px] text-danger"><AlertTriangle size={12} /> {error}</p>}
        {!detail && (
          <div className="mt-4 flex min-h-[420px] flex-col items-center justify-center gap-2 rounded border border-dashed border-border text-muted">
            <ImagePlus size={24} />
            <p className="text-[11px]">Validate two images, then run a comparison to see the swipe and events.</p>
            {comparisons.length > 0 && (
              <div className="flex flex-wrap justify-center gap-1">
                {comparisons.slice(0, 6).map((row) => (
                  <button
                    key={row.id}
                    type="button"
                    onClick={() => void json<ComparisonDetail>(`/api/vhr/comparisons/${row.id}`).then(setDetail).catch(() => undefined)}
                    className="rounded border border-border px-1.5 py-1 text-[10px] hover:text-text"
                  >
                    {dateOnly(row.created_at)} · {row.status} · {row.events_found} events
                  </button>
                ))}
              </div>
            )}
          </div>
        )}
        {detail && (
          <div className="mt-2">
            <div className="relative overflow-hidden rounded border border-border bg-black">
              <img src={`/api/vhr/uploads/${detail.imageA.id}/preview`} alt={`Before ${dateOnly(detail.imageA.acquired_at)}`} className="block max-h-[520px] w-full object-contain" />
              <img
                src={`/api/vhr/uploads/${detail.imageB.id}/preview`}
                alt={`After ${dateOnly(detail.imageB.acquired_at)}`}
                className="absolute inset-0 h-full w-full object-contain"
                style={{ clipPath: `inset(0 0 0 ${swipe}%)` }}
              />
              <span className="absolute left-2 top-2 rounded bg-black/70 px-1.5 py-0.5 text-[10px] text-white">
                Before {dateOnly(detail.imageA.acquired_at)} · {detail.imageA.sensor || "sensor n/a"}
              </span>
              <span className="absolute right-2 top-2 rounded bg-black/70 px-1.5 py-0.5 text-[10px] text-white">
                After {dateOnly(detail.imageB.acquired_at)} · {detail.imageB.sensor || "sensor n/a"}
              </span>
            </div>
            <input type="range" min={0} max={100} value={swipe} onChange={(event) => setSwipe(Number(event.target.value))} className="mt-2 w-full" aria-label="Swipe before/after" />
            {sorted.length > 1 && (
              <div className="mt-2 rounded border border-border bg-surface-2 p-2">
                <input
                  type="range"
                  min={0}
                  max={sorted.length - 1}
                  value={Math.min(timeline, sorted.length - 1)}
                  onChange={(event) => setTimeline(Number(event.target.value))}
                  className="w-full"
                  aria-label="Image timeline"
                />
                <p className="text-[10px] text-muted">Timeline: {selectedTimeline ? `${dateOnly(selectedTimeline.acquired_at)} · ${selectedTimeline.sensor || selectedTimeline.name}` : "—"}</p>
              </div>
            )}
            <div className="mt-2 grid grid-cols-2 gap-2 text-[11px] md:grid-cols-4">
              <div className="rounded border border-border p-1.5"><span className="text-muted">Events</span><p className="font-semibold">{detail.events.length}</p></div>
              <div className="rounded border border-border p-1.5"><span className="text-muted">Working res</span><p className="font-semibold">{String(detail.comparison.stats?.working_resolution_m ?? "—")} m</p></div>
              <div className="rounded border border-border p-1.5"><span className="text-muted">MP</span><p className="font-semibold">{Number(detail.comparison.stats?.working_megapixels ?? 0).toFixed(1)}</p></div>
              <div className="rounded border border-border p-1.5"><span className="text-muted">Shift</span><p className="font-semibold">{String((detail.comparison.stats?.registration as { dx?: number } | undefined)?.dx ?? 0)}, {String((detail.comparison.stats?.registration as { dy?: number } | undefined)?.dy ?? 0)} px</p></div>
            </div>
            <div className="mt-2 max-h-[260px] overflow-auto">
              {detail.events.map((event) => (
                <div key={event.id} className="mb-1 rounded border border-border bg-surface-2 p-1.5 text-[11px]">
                  <div className="flex items-center justify-between gap-2">
                    <span><span className="mr-1 rounded bg-accent-soft px-1 text-[9px] text-accent">VHR</span>{CLASS_LABELS[event.class] ?? event.class}</span>
                    <span className="text-muted">{event.area_ha?.toFixed(2)} ha · {event.confidence}%</span>
                  </div>
                  <p className="text-[10px] text-muted">{String(event.evidence?.date_a ?? "")} → {String(event.evidence?.date_b ?? "")} · {String(event.evidence?.class_label ?? "")}</p>
                  {Boolean(event.evidence?.vhr_cross_check) && (
                    <p className="text-[10px] text-muted">{String((event.evidence?.vhr_cross_check as { status?: string }).status ?? "")}</p>
                  )}
                </div>
              ))}
              {detail.events.length === 0 && <p className="text-[11px] text-muted">No change candidates above the minimum patch.</p>}
            </div>
            <p className="mt-2 text-[10px] text-muted">
              {detail.comparison.stats?.limits ? String(detail.comparison.stats.limits) : "Candidates only; verify in the field."}
            </p>
          </div>
        )}
      </section>
    </div>
  );
}
