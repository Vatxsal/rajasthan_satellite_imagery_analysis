import test from "node:test";
import assert from "node:assert/strict";
import { confidenceTier, dateOnly, eventDateRange, formatMonitorDate } from "../lib/monitor/eventDates";

test("monitoring dates are calendar dates with no time-zone shift", () => {
  assert.equal(dateOnly("2026-11-10T05:30:00Z"), "2026-11-10");
  assert.equal(formatMonitorDate("2026-11-10T05:30:00Z"), "10 Nov 2026");
  assert.equal(formatMonitorDate("2026-12-09"), "9 Dec 2026");
});

test("event date range uses the event first/last dates consistently", () => {
  const dates = eventDateRange({
    first_date: "2025-12-09T00:00:00Z",
    last_date: "2026-12-09",
    evidence: { before_date: "2026-12-09", after_date: "2026-12-09" },
  });
  assert.equal(dates.before, "2025-12-09");
  assert.equal(dates.after, "2026-12-09");
  assert.equal(dates.beforeLabel, "9 Dec 2025");
  assert.equal(dates.afterLabel, "9 Dec 2026");
});

test("one confidence tier function: 75 high, 55 medium, below low", () => {
  assert.equal(confidenceTier(75), "high");
  assert.equal(confidenceTier(74), "medium");
  assert.equal(confidenceTier(59), "medium");
  assert.equal(confidenceTier(55), "medium");
  assert.equal(confidenceTier(54), "low");
});
