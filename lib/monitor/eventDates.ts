/** Calendar-date helpers for monitoring events (never pass through Date/time zones). */

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

export function dateOnly(value: string | null | undefined): string | null {
  if (!value) return null;
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(value);
  return match ? `${match[1]}-${match[2]}-${match[3]}` : null;
}

export function formatMonitorDate(value: string | null | undefined): string {
  const iso = dateOnly(value);
  if (!iso) return "—";
  const [year, month, day] = iso.split("-");
  return `${Number(day)} ${MONTHS[Number(month) - 1] ?? month} ${year}`;
}

export function eventDateRange(event: {
  first_date: string | null;
  last_date: string | null;
  evidence?: Record<string, unknown> | null;
}): { before: string | null; after: string | null; beforeLabel: string; afterLabel: string } {
  const before = dateOnly(event.first_date) ?? dateOnly(event.evidence?.before_date as string | undefined);
  const after = dateOnly(event.last_date) ?? dateOnly(event.evidence?.after_date as string | undefined);
  return { before, after, beforeLabel: formatMonitorDate(before), afterLabel: formatMonitorDate(after) };
}

export function confidenceTier(confidence: number | null | undefined): "high" | "medium" | "low" {
  const value = Number(confidence ?? 0);
  if (value >= 75) return "high";
  if (value >= 55) return "medium";
  return "low";
}
