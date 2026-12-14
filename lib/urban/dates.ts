export interface ClearScene { date: string; cloudCover: number; coverage: number }
export interface SelectedDates {
  dateA: string;
  dateB: string;
  rule: "same season last year" | "six months earlier";
  cloudA: number;
  cloudB: number;
  coverageA: number;
  coverageB: number;
}

const DAY = 86_400_000;
function shift(date: string, days: number): string {
  return new Date(Date.parse(`${date}T00:00:00Z`) + days * DAY).toISOString().slice(0, 10);
}
function within(date: string, target: string, days: number): boolean {
  return Math.abs(Date.parse(`${date}T00:00:00Z`) - Date.parse(`${target}T00:00:00Z`)) <= days * DAY;
}
function best(scenes: ClearScene[], target: string, days: number): ClearScene | null {
  return scenes
    .filter((scene) => within(scene.date, target, days) && scene.cloudCover <= 20 && scene.coverage >= 90)
    .sort((a, b) => a.cloudCover - b.cloudCover || b.date.localeCompare(a.date))[0] ?? null;
}

/** AFTER latest clear in 60 days; BEFORE same-season ±20/±45, then six months ±20. */
export function chooseUrbanDates(scenes: ClearScene[], today: string): SelectedDates | null {
  const after = scenes
    .filter(
      (scene) =>
        scene.date <= today &&
        scene.date >= shift(today, -60) &&
        scene.cloudCover <= 20 &&
        scene.coverage >= 90,
    )
    .sort((a, b) => b.date.localeCompare(a.date))[0];
  if (!after) return null;
  const lastYear = shift(after.date, -365);
  const sixMonths = shift(after.date, -180);
  let before = best(scenes, lastYear, 20);
  let rule: SelectedDates["rule"] = "same season last year";
  if (!before) before = best(scenes, lastYear, 45);
  if (!before) {
    before = best(scenes, sixMonths, 20);
    rule = "six months earlier";
  }
  if (!before) return null;
  return {
    dateA: before.date,
    dateB: after.date,
    rule,
    cloudA: before.cloudCover,
    cloudB: after.cloudCover,
    coverageA: before.coverage,
    coverageB: after.coverage,
  };
}
