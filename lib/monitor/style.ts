/** Shared monitoring map colours / status outline styles. */

export type ColorMode = "class" | "status" | "confidence";

export const CLASS_COLORS: Record<string, string> = {
  builtup_increase: "#c026d3",
  veg_loss: "#f97316",
  veg_gain: "#16a34a",
  water_gain: "#2563eb",
  water_loss: "#eab308",
  road_candidate: "#22d3ee",
};

export const STATUS_COLORS: Record<string, string> = {
  new: "#f59e0b",
  confirmed: "#16a34a",
  field_check: "#3b82f6",
  false_positive: "#9ca3af",
  resolved: "#64748b",
};

export const CONFIDENCE_COLORS: Record<string, string> = {
  high: "#16a34a",
  medium: "#f59e0b",
  low: "#94a3b8",
};

export const STATUS_SEVERITY: Record<string, number> = {
  confirmed: 5,
  field_check: 4,
  new: 3,
  resolved: 2,
  false_positive: 1,
};

export interface StatusOutline {
  color: string;
  width: number;
  dash: [number, number];
  opacity: number;
}

export function statusOutline(status: string): StatusOutline {
  switch (status) {
    case "confirmed":
      return { color: "#15803d", width: 2.6, dash: [1, 0], opacity: 1 };
    case "false_positive":
      return { color: "#6b7280", width: 1.4, dash: [2, 2], opacity: 0.75 };
    case "field_check":
      return { color: "#2563eb", width: 2, dash: [1, 1], opacity: 0.95 };
    case "resolved":
      return { color: "#64748b", width: 1.2, dash: [1, 0], opacity: 0.4 };
    default:
      return { color: "#b45309", width: 1.5, dash: [1, 0], opacity: 0.9 };
  }
}

export function colorFor(
  mode: ColorMode,
  event: { class: string; status: string; tier: string | null },
): string {
  if (mode === "status") return STATUS_COLORS[event.status] ?? "#f59e0b";
  if (mode === "confidence") return CONFIDENCE_COLORS[event.tier ?? "low"] ?? "#94a3b8";
  return CLASS_COLORS[event.class] ?? "#c026d3";
}

export function severityFor(event: { status: string; tier: string | null }): number {
  const status = STATUS_SEVERITY[event.status] ?? 0;
  const tier = event.tier === "high" ? 3 : event.tier === "medium" ? 2 : 1;
  return status * 10 + tier;
}

export function legendFor(mode: ColorMode): Array<{ label: string; color: string }> {
  if (mode === "status") {
    return [
      { label: "New", color: STATUS_COLORS.new },
      { label: "Confirmed", color: STATUS_COLORS.confirmed },
      { label: "Needs field check", color: STATUS_COLORS.field_check },
      { label: "False positive", color: STATUS_COLORS.false_positive },
      { label: "Resolved", color: STATUS_COLORS.resolved },
    ];
  }
  if (mode === "confidence") {
    return [
      { label: "High", color: CONFIDENCE_COLORS.high },
      { label: "Medium", color: CONFIDENCE_COLORS.medium },
      { label: "Low", color: CONFIDENCE_COLORS.low },
    ];
  }
  return [
    { label: "Built-up", color: CLASS_COLORS.builtup_increase },
    { label: "Vegetation loss", color: CLASS_COLORS.veg_loss },
    { label: "Vegetation gain", color: CLASS_COLORS.veg_gain },
    { label: "Water gain", color: CLASS_COLORS.water_gain },
    { label: "Water loss", color: CLASS_COLORS.water_loss },
  ];
}
