/** Rule-based insight text + review helpers (no AI). */

import { CLASS_LABELS } from "./constants";
import { colorFor, CONFIDENCE_COLORS, STATUS_COLORS } from "./style";
import type { ChangeEventRow, MonitorRun, WatchArea } from "./types";

export interface Insight {
  headline: string;
  sentences: string[];
  largestHa: number;
  highConfidence: number;
  sinceDate: string | null;
}

export interface ClassTotal {
  classKey: string;
  label: string;
  color: string;
  count: number;
  ha: number;
}

export function classTotals(events: readonly ChangeEventRow[]): ClassTotal[] {
  const map = new Map<string, { count: number; ha: number }>();
  for (const event of events) {
    const current = map.get(event.class) ?? { count: 0, ha: 0 };
    current.count += 1;
    current.ha += event.area_ha ?? 0;
    map.set(event.class, current);
  }
  return [...map.entries()]
    .map(([classKey, values]) => ({
      classKey,
      label: CLASS_LABELS[classKey as keyof typeof CLASS_LABELS] ?? classKey,
      color: colorFor("class", { class: classKey, status: "new", tier: null }),
      count: values.count,
      ha: Math.round(values.ha * 100) / 100,
    }))
    .sort((a, b) => b.ha - a.ha);
}

export function confidenceDistribution(events: readonly ChangeEventRow[]) {
  return (["high", "medium", "low"] as const).map((tier) => ({
    tier,
    color: CONFIDENCE_COLORS[tier],
    count: events.filter((event) => event.tier === tier).length,
  }));
}

export function buildInsight(
  areas: readonly WatchArea[],
  events: readonly ChangeEventRow[],
  areaFilter: string,
): Insight {
  const area = areas.find((row) => row.id === areaFilter) ?? null;
  const scoped = area ? events.filter((event) => event.area_id === area.id) : events;
  const totals = classTotals(scoped);
  const high = scoped.filter((event) => event.tier === "high").length;
  const largest = scoped.reduce((max, event) => Math.max(max, event.area_ha ?? 0), 0);
  const since = scoped
    .map((event) => event.first_date)
    .filter((date): date is string => Boolean(date))
    .sort()[0] ?? null;
  const place = area?.name ?? "All watch areas";
  const sentences: string[] = [];
  if (scoped.length === 0) {
    sentences.push(`${place}: no changes detected yet.`);
    sentences.push("The next check will look for new construction and vegetation loss.");
  } else {
    sentences.push(
      `${place}: ${scoped.length} change candidate${scoped.length === 1 ? "" : "s"}${
        since ? ` since ${formatDate(since)}` : ""
      }.`,
    );
    const classText = totals
      .slice(0, 3)
      .map((total) => `${total.count} ${total.label.toLowerCase()}`)
      .join(", ");
    if (classText) sentences.push(`They include ${classText}.`);
    if (high > 0) {
      sentences.push(`${high} high-confidence hotspot${high === 1 ? "" : "s"} need review.`);
    }
    if (largest > 0) sentences.push(`Largest change: ${largest.toFixed(1)} ha.`);
  }
  return {
    headline: scoped.length === 0 ? "Waiting for the first change" : "What changed here",
    sentences,
    largestHa: Math.round(largest * 10) / 10,
    highConfidence: high,
    sinceDate: since,
  };
}

export interface StatusCounts {
  detected: number;
  reviewed: number;
  alerted: number;
  resolved: number;
}

export function statusStepper(events: readonly ChangeEventRow[]): StatusCounts {
  return {
    detected: events.filter((event) => event.status === "new" || event.status === "field_check").length,
    reviewed: events.filter((event) => event.status === "confirmed").length,
    alerted: events.filter(
      (event) => event.status === "confirmed" && event.authority_notified_at !== null,
    ).length,
    resolved: events.filter((event) => event.status === "resolved").length,
  };
}

/** Priority order for focused review: severity, confidence, then area size. */
export function reviewQueue(events: readonly ChangeEventRow[]): ChangeEventRow[] {
  const severity: Record<string, number> = {
    confirmed: 5,
    field_check: 4,
    new: 3,
    resolved: 2,
    false_positive: 1,
  };
  return [...events]
    .filter((event) => event.status !== "false_positive" && event.status !== "resolved")
    .sort(
      (a, b) =>
        (severity[b.status] ?? 0) - (severity[a.status] ?? 0) ||
        (b.confidence ?? 0) - (a.confidence ?? 0) ||
        (b.area_ha ?? 0) - (a.area_ha ?? 0),
    );
}

/** Low-confidence vegetation losses eligible for the one-click cleanup. */
export function lowConfidenceVegEvents(events: readonly ChangeEventRow[]): ChangeEventRow[] {
  return events.filter(
    (event) => event.class === "veg_loss" && event.tier === "low" && event.status === "new",
  );
}

export function statusLabel(status: string): string {
  switch (status) {
    case "new":
      return "New";
    case "confirmed":
      return "Confirmed";
    case "field_check":
      return "Needs field check";
    case "false_positive":
      return "False positive";
    case "resolved":
      return "Resolved";
    default:
      return status;
  }
}

export function healthForRun(run: MonitorRun | null): {
  tone: "green" | "amber" | "red" | "grey";
  label: string;
  detail: string;
  action: string;
  color: string;
} {
  if (!run) {
    return {
      tone: "grey",
      label: "No checks yet",
      detail: "This area has not been checked.",
      action: "Run it now or wait for the next scheduled check.",
      color: "#94a3b8",
    };
  }
  if (run.status === "succeeded") {
    return {
      tone: "green",
      label: "Healthy",
      detail: run.stats?.partial
        ? "Last check succeeded but finished partially."
        : "Last check succeeded.",
      action: "No action needed.",
      color: "#16a34a",
    };
  }
  if (run.status === "skipped") {
    const reason = String(run.stats?.skip_reason ?? run.error ?? "no usable imagery");
    return {
      tone: "amber",
      label: "Skipped",
      detail: `Last check was skipped: ${reason}.`,
      action: "Usually cloud cover or budget — it retries automatically.",
      color: "#f59e0b",
    };
  }
  return {
    tone: "red",
    label: "Failed",
    detail: run.error ?? "Last check failed.",
    action: "Open History for the stage and message, then Run now.",
    color: STATUS_COLORS.false_positive,
  };
}

export function formatDate(iso: string): string {
  const date = new Date(`${iso.slice(0, 10)}T00:00:00Z`);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleDateString("en", { day: "numeric", month: "short", year: "numeric" });
}

/** "1 change" / "2 changes" (and custom plurals like "hotspot"/"hotspots"). */
export function pluralCount(count: number, singular: string, plural = `${singular}s`): string {
  return `${count} ${count === 1 ? singular : plural}`;
}
