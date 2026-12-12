"use client";

import { Eye, EyeOff } from "lucide-react";
import type { ReactNode } from "react";
import { useActiveScene, useAppStore } from "@/store/useAppStore";
import Slider from "@/components/ui/Slider";
import { cn } from "@/components/ui/cn";
import Legend from "./Legend";
import VhrLayerCard from "./VhrLayerCard";

interface RowProps {
  label: string;
  description: string;
  checked: boolean;
  onToggle: () => void;
  swatch: ReactNode;
  children?: ReactNode;
}

function LayerRow({ label, description, checked, onToggle, swatch, children }: RowProps) {
  return (
    <div
      className={cn(
        "rounded border px-2.5 py-2 transition-colors duration-150",
        checked ? "border-border bg-surface" : "border-border bg-surface-2",
      )}
    >
      <div className="flex items-center gap-2.5">
        {swatch}
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm text-text">{label}</p>
          <p className="truncate text-xs text-muted">{description}</p>
        </div>
        <button
          type="button"
          onClick={onToggle}
          aria-pressed={checked}
          aria-label={`${checked ? "Hide" : "Show"} ${label}`}
          className={cn(
            "grid h-7 w-7 shrink-0 place-items-center rounded transition-colors duration-150",
            checked ? "text-accent hover:bg-accent-soft" : "text-muted hover:bg-surface hover:text-text",
          )}
        >
          {checked ? <Eye size={15} /> : <EyeOff size={15} />}
        </button>
      </div>
      {children}
    </div>
  );
}

export default function LayersPanel() {
  const adminLayers = useAppStore((s) => s.adminLayers);
  const toggleAdminLayer = useAppStore((s) => s.toggleAdminLayer);
  const imageryVisible = useAppStore((s) => s.imageryVisible);
  const toggleImagery = useAppStore((s) => s.toggleImagery);
  const imageryOpacity = useAppStore((s) => s.imageryOpacity);
  const setImageryOpacity = useAppStore((s) => s.setImageryOpacity);
  const sceneFootprintVisible = useAppStore((s) => s.sceneFootprintVisible);
  const toggleSceneFootprint = useAppStore((s) => s.toggleSceneFootprint);
  const activeScene = useActiveScene();
  const monitoringUnlocked = useAppStore((s) => s.monitoringUnlocked);
  const monitoringMapVisible = useAppStore((s) => s.monitoringMapVisible);
  const setMonitoringMapLayer = useAppStore((s) => s.setMonitoringMapLayer);
  const monitoringColorMode = useAppStore((s) => s.monitoringColorMode);
  const setMonitoringColorMode = useAppStore((s) => s.setMonitoringColorMode);

  return (
    <div className="space-y-6 p-3">
      <section className="space-y-2">
        <h3 className="section-label">Layers</h3>

        <LayerRow
          label="District boundaries"
          description="Solid rule"
          checked={adminLayers.districts}
          onToggle={() => toggleAdminLayer("districts")}
          swatch={
            <span
              aria-hidden
              className="block h-3 w-8"
              style={{ borderTop: "1.5px solid var(--text)" }}
            />
          }
        />
        <LayerRow
          label="Tehsil boundaries"
          description="Dashed rule"
          checked={adminLayers.tehsils}
          onToggle={() => toggleAdminLayer("tehsils")}
          swatch={
            <span
              aria-hidden
              className="block h-3 w-8"
              style={{ borderTop: "1px dashed var(--text)" }}
            />
          }
        />
        <LayerRow
          label="ILR boundaries"
          description="Dotted rule"
          checked={adminLayers.ilrs}
          onToggle={() => toggleAdminLayer("ilrs")}
          swatch={
            <span
              aria-hidden
              className="block h-3 w-8"
              style={{ borderTop: "1px dotted var(--text-muted)" }}
            />
          }
        />
        <LayerRow
          label="Scene footprint"
          description={
            activeScene
              ? `Tile footprint of ${activeScene.date}`
              : "Select a scene to show its footprint"
          }
          checked={sceneFootprintVisible}
          onToggle={toggleSceneFootprint}
          swatch={
            <span
              aria-hidden
              className="block h-3 w-8"
              style={{ borderTop: "1.5px dashed var(--accent)" }}
            />
          }
        />
        <LayerRow
          label="Imagery overlay"
          description="Preview raster"
          checked={imageryVisible}
          onToggle={toggleImagery}
          swatch={
            <span
              aria-hidden
              className="block h-3 w-8 rounded-sm border border-border"
              style={{ background: "#B7B1A3" }}
            />
          }
        >
          <div className="mt-2 flex items-center gap-2 pl-[2.75rem]">
            <Slider
              min={0}
              max={100}
              step={5}
              value={Math.round(imageryOpacity * 100)}
              disabled={!imageryVisible}
              aria-label="Imagery overlay opacity"
              onChange={(event) => setImageryOpacity(Number(event.target.value) / 100)}
            />
            <span className="mono-nums w-9 shrink-0 text-right text-xs text-muted">
              {Math.round(imageryOpacity * 100)}%
            </span>
          </div>
        </LayerRow>

        <VhrLayerCard />
        {monitoringUnlocked && (
          <section className="space-y-2 rounded border border-border bg-surface-2 p-2">
            <h3 className="section-label">Urban monitoring</h3>
            <LayerRow
              label="Monitoring events"
              description="Clusters and change polygons"
              checked={monitoringMapVisible.events}
              onToggle={() => setMonitoringMapLayer("events", !monitoringMapVisible.events)}
              swatch={<span aria-hidden className="h-3 w-3 rounded-sm bg-[#c026d3]" />}
            />
            <LayerRow
              label="Watch areas"
              description="Outlines and names"
              checked={monitoringMapVisible.areas}
              onToggle={() => setMonitoringMapLayer("areas", !monitoringMapVisible.areas)}
              swatch={<span aria-hidden className="h-3 w-8 border-t-2 border-dashed border-[#0284c7]" />}
            />
            <label className="flex items-center justify-between gap-2 text-[11px] text-muted">
              Colour by
              <select
                value={monitoringColorMode}
                onChange={(event) =>
                  setMonitoringColorMode(event.target.value as "class" | "status" | "confidence")
                }
                className="h-7 rounded border border-border bg-surface px-1 text-[11px] text-text"
              >
                <option value="class">Class</option>
                <option value="status">Status</option>
                <option value="confidence">Confidence</option>
              </select>
            </label>
            <details className="rounded border border-border bg-surface px-2 py-1 text-[10px]">
              <summary className="cursor-pointer text-muted">Legend</summary>
              <ul className="mt-1 grid grid-cols-2 gap-x-2 gap-y-1">
                {[
                  ["Built-up", "#c026d3"],
                  ["Vegetation loss", "#f97316"],
                  ["Vegetation gain", "#16a34a"],
                  ["Water gain", "#2563eb"],
                  ["Water loss", "#eab308"],
                  ["Possible new road", "#22d3ee"],
                ].map(([label, color]) => (
                  <li key={label} className="flex items-center gap-1">
                    <span className="h-2 w-2 rounded-sm" style={{ background: color }} />
                    {label}
                  </li>
                ))}
              </ul>
            </details>
          </section>
        )}
      </section>

      <section className="space-y-2.5">
        <h3 className="section-label">Legend</h3>
        <div className="rounded border border-border bg-surface p-3">
          <Legend />
        </div>
      </section>
    </div>
  );
}
