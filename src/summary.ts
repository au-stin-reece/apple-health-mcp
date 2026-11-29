// Turning raw stored numbers into summaries the agent can reason about.

import type { Config } from "./config.js";
import type { Db } from "./db.js";
import { addDays, daysInclusive, eachDay } from "./dates.js";
import { METRICS, type MetricDef, displayUnit, distanceDisplay, getMetric, pace, round, toDisplay } from "./metrics.js";
import { type Workout, getDaily, getWorkouts } from "./store.js";

export interface MetricSummary {
  metric: string;
  label: string;
  unit: string;
  days_with_data: number;
  total?: number;
  daily_average: number;
  min: number;
  max: number;
  latest: { date: string; value: number };
}

export function summarizeMetric(def: MetricDef, byDate: Map<string, number> | undefined, cfg: Config): MetricSummary | undefined {
  if (!byDate || byDate.size === 0) return undefined;
  const entries = [...byDate.entries()].sort(([a], [b]) => a.localeCompare(b));
  const values = entries.map(([, v]) => v);
  const sum = values.reduce((a, b) => a + b, 0);
  const [lastDate, lastValue] = entries[entries.length - 1]!;
  const show = (v: number) => toDisplay(def, v, cfg.units);
  return {
    metric: def.key,
    label: def.label,
    unit: displayUnit(def, cfg.units),
    days_with_data: values.length,
    ...(def.combine === "sum" ? { total: show(sum) } : {}),
    daily_average: show(sum / values.length),
    min: show(Math.min(...values)),
    max: show(Math.max(...values)),
    latest: { date: lastDate, value: show(lastValue) },
  };
}

// ---- Workouts ----

export function formatWorkout(w: Workout, cfg: Config) {
  const dist = w.distance_m ? distanceDisplay(w.distance_m, cfg.units) : undefined;
  return {
    id: w.id,
    date: w.date,
    start: w.start,
    type: w.activity_type,
    category: w.category,
    duration_min: round(w.duration_s / 60, 1),
    ...(dist ? { distance: dist.value, distance_unit: dist.unit } : {}),
    ...(w.distance_m && (w.category === "run" || w.category === "walk") ? { pace: pace(w.duration_s, w.distance_m, cfg.units) } : {}),
    ...(w.energy_kcal != null ? { calories_kcal: Math.round(w.energy_kcal) } : {}),
    ...(w.avg_heart_rate != null ? { avg_heart_rate_bpm: Math.round(w.avg_heart_rate) } : {}),
    ...(w.max_heart_rate != null ? { max_heart_rate_bpm: Math.round(w.max_heart_rate) } : {}),
    ...(w.source ? { source: w.source } : {}),
  };
}

export function summarizeWorkouts(workouts: Workout[], cfg: Config) {
  const byCategory: Record<string, { count: number; total_minutes: number; total_distance?: number; distance_unit?: string; avg_pace?: string; total_calories_kcal: number }> = {};
  const groups = new Map<string, Workout[]>();
  for (const w of workouts) groups.set(w.category, [...(groups.get(w.category) ?? []), w]);
  for (const [cat, ws] of groups) {
    const seconds = ws.reduce((a, w) => a + w.duration_s, 0);
    const meters = ws.reduce((a, w) => a + (w.distance_m ?? 0), 0);
    const withDistanceSeconds = ws.filter((w) => w.distance_m).reduce((a, w) => a + w.duration_s, 0);
    const dist = meters ? distanceDisplay(meters, cfg.units) : undefined;
    byCategory[cat] = {
      count: ws.length,
      total_minutes: round(seconds / 60, 0),
      ...(dist ? { total_distance: dist.value, distance_unit: dist.unit } : {}),
      ...(meters && (cat === "run" || cat === "walk") ? { avg_pace: pace(withDistanceSeconds, meters, cfg.units) } : {}),
      total_calories_kcal: Math.round(ws.reduce((a, w) => a + (w.energy_kcal ?? 0), 0)),
    };
  }
  return {
    count: workouts.length,
    total_minutes: round(workouts.reduce((a, w) => a + w.duration_s, 0) / 60, 0),
    active_days: new Set(workouts.map((w) => w.date)).size,
    by_category: byCategory,
  };
}

// ---- Period summary (a week, a month, any date range) ----

export async function periodSummary(db: Db, cfg: Config, start: string, end: string) {
  const [daily, workouts] = await Promise.all([getDaily(db, start, end), getWorkouts(db, start, end, cfg.timezone)]);
  const metrics: Record<string, MetricSummary> = {};
  for (const def of METRICS) {
    const s = summarizeMetric(def, daily.get(def.key), cfg);
    if (s) metrics[def.key] = s;
  }
  return { start, end, days: daysInclusive(start, end), metrics, workouts: summarizeWorkouts(workouts, cfg) };
}

type Summary = Awaited<ReturnType<typeof periodSummary>>;

// Percentage / absolute change of the headline number for each metric.
export function compareSummaries(current: Summary, previous: Summary) {
  const changes: Record<string, { current: number; previous: number; change: number; change_pct: number | null; unit: string; compared: string }> = {};
  for (const [key, cur] of Object.entries(current.metrics)) {
    const prev = previous.metrics[key];
    if (!prev) continue;
    const def = getMetric(key)!;
    // Weight-type metrics compare the latest value; everything else compares the daily average
    // (daily average is fair even if one period has missing days).
    const compared = def.combine === "last" ? "latest" : "daily_average";
    const a = compared === "latest" ? cur.latest.value : cur.daily_average;
    const b = compared === "latest" ? prev.latest.value : prev.daily_average;
    changes[key] = {
      current: a,
      previous: b,
      change: round(a - b, def.decimals),
      change_pct: b === 0 ? null : round(((a - b) / b) * 100, 1),
      unit: cur.unit,
      compared,
    };
  }
  return {
    metrics: changes,
    workouts: { current: current.workouts.count, previous: previous.workouts.count, change: current.workouts.count - previous.workouts.count },
  };
}

// ---- Trends ----

// Slope of a best-fit straight line through (day number, value) points.
export function slopePerDay(points: { x: number; y: number }[]): number | undefined {
  if (points.length < 2) return undefined;
  const n = points.length;
  const mx = points.reduce((a, p) => a + p.x, 0) / n;
  const my = points.reduce((a, p) => a + p.y, 0) / n;
  let num = 0;
  let den = 0;
  for (const p of points) {
    num += (p.x - mx) * (p.y - my);
    den += (p.x - mx) ** 2;
  }
  return den === 0 ? undefined : num / den;
}

export async function metricTrend(db: Db, cfg: Config, metricKey: string, start: string, end: string) {
  const def = getMetric(metricKey)!;
  const values = (await getDaily(db, addDays(start, -6), end, [metricKey])).get(metricKey) ?? new Map<string, number>();
  const days = eachDay(start, end);
  const series = days.map((date) => {
    const window = eachDay(addDays(date, -6), date).map((d) => values.get(d)).filter((v): v is number => v !== undefined);
    const v = values.get(date);
    return {
      date,
      value: v === undefined ? null : toDisplay(def, v, cfg.units),
      rolling_7d_avg: window.length ? toDisplay(def, window.reduce((a, b) => a + b, 0) / window.length, cfg.units) : null,
    };
  });
  const points = days.flatMap((d, i) => (values.has(d) ? [{ x: i, y: values.get(d)! * def.display[cfg.units].factor }] : []));
  const slope = slopePerDay(points);
  return {
    metric: def.key,
    label: def.label,
    unit: displayUnit(def, cfg.units),
    start,
    end,
    change_per_week: slope === undefined ? null : round(slope * 7, def.decimals + 1),
    summary: summarizeMetric(def, new Map([...values].filter(([d]) => d >= start)), cfg) ?? null,
    series,
  };
}
