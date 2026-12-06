// The numbers behind the dashboard, as plain functions with no database, so
// they're easy to test. Values are a lookup of date ("YYYY-MM-DD") -> number,
// the same shape `getDaily` returns for one metric.

import { addDays, eachDay, periodBounds } from "./dates.js";
import { type Night, nightMinutes } from "./sleep.js";
import type { Workout } from "./store.js";

export type Series = Map<string, number>;

// Fewer than this many values in a 7-day window is too few to trust its average.
export const MIN_DAYS_PER_WEEK = 3;

// Average of the values on dates in [start, end]. Missing days are skipped.
export function windowAverage(values: Series, start: string, end: string, minCount = 1): number | null {
  const window = eachDay(start, end).flatMap((d) => (values.has(d) ? [values.get(d)!] : []));
  return window.length >= minCount ? window.reduce((a, b) => a + b, 0) / window.length : null;
}

// The 7-day rolling average ending on `date` (the date and the 6 days before it).
export function rollingAverage(values: Series, date: string, days = 7): number | null {
  return windowAverage(values, addDays(date, -(days - 1)), date);
}

export interface WeekCompare {
  thisWeek: number | null; // average of the 7 days ending on `end`
  lastWeek: number | null; // average of the 7 days before that
}

export function compareWeeks(values: Series, end: string, minCount = MIN_DAYS_PER_WEEK): WeekCompare {
  return {
    thisWeek: windowAverage(values, addDays(end, -6), end, minCount),
    lastWeek: windowAverage(values, addDays(end, -13), addDays(end, -7), minCount),
  };
}

// Change in % of body weight per week: the latest 7-day average against the
// 7-day average `spanWeeks` earlier. Negative = losing. Null when either week
// has too few weigh-ins. Two weeks apart (the default) halves the effect of
// one noisy week, which matters when the target is a fraction of a percent.
export function weeklyRatePct(values: Series, end: string, spanWeeks = 2, minCount = MIN_DAYS_PER_WEEK): number | null {
  const now = windowAverage(values, addDays(end, -6), end, minCount);
  const before = windowAverage(values, addDays(end, -6 - 7 * spanWeeks), addDays(end, -7 * spanWeeks), minCount);
  if (now === null || before === null || before === 0) return null;
  return ((now - before) / before) * 100 / spanWeeks;
}

// A target band for weight LOSS, in % of body weight per week (e.g. 0.25 to 0.5).
export interface TargetBand {
  min: number;
  max: number;
}

export const DEFAULT_TARGET: TargetBand = { min: 0.25, max: 0.5 };

export type Pace = "too_fast" | "on_pace" | "slower" | "gaining" | "not_enough_data";

export function classifyPace(ratePct: number | null, target: TargetBand): Pace {
  if (ratePct === null) return "not_enough_data";
  if (ratePct > 0) return "gaining";
  const loss = -ratePct;
  if (loss > target.max) return "too_fast";
  if (loss >= target.min) return "on_pace";
  return "slower";
}

export interface WeekOfWorkouts {
  start: string; // Monday
  end: string; // Sunday
  runs: { count: number; minutes: number };
  strength: { count: number; minutes: number };
}

// Runs and strength sessions in each Monday-to-Sunday week, oldest first,
// ending with the week that contains `today`.
export function weeklyWorkouts(workouts: Workout[], today: string, weeks = 8): WeekOfWorkouts[] {
  const current = periodBounds("week", today);
  return Array.from({ length: weeks }, (_, i) => {
    const start = addDays(current.start, -7 * (weeks - 1 - i));
    const end = addDays(start, 6);
    const tally = (category: string) => {
      const ws = workouts.filter((w) => w.category === category && w.date >= start && w.date <= end);
      return { count: ws.length, minutes: Math.round(ws.reduce((a, w) => a + w.duration_s, 0) / 60) };
    };
    return { start, end, runs: tally("run"), strength: tally("strength") };
  });
}

// ---- Sleep ----

export type SleepMeasure = "asleep" | "in_bed" | "mixed";

export interface SleepWeeks extends WeekCompare {
  measure: SleepMeasure | null; // what the averages are: time asleep, time in bed, or some of each
}

// Hours a night: time asleep when the night has sleep stages, else time in bed.
export function nightlyHours(nights: Night[]): Series {
  return new Map(nights.map((n) => [n.date, nightMinutes(n).minutes / 60]));
}

export function measureOf(nights: Night[]): SleepMeasure | null {
  const kinds = new Set(nights.map((n) => nightMinutes(n).measure));
  return kinds.size === 0 ? null : kinds.size > 1 ? "mixed" : [...kinds][0]!;
}

// This week's average hours a night (nights filed under the 7 days ending on `end`)
// against the week before. A week needs 3 nights to count.
export function sleepWeeks(nights: Night[], end: string): SleepWeeks {
  const recent = nights.filter((n) => n.date > addDays(end, -14) && n.date <= end);
  return { ...compareWeeks(nightlyHours(recent), end), measure: measureOf(recent) };
}
