// Goals: what you're aiming for, and how you're doing against it.
//
// Two kinds of goal:
//   1. Repeating goals, checked every day / week / month.
//      "10,000 steps a day", "run 3 times a week", "eat at most 2,300 kcal a day".
//   2. Deadline goals, a target to reach by a date.
//      "Weigh 180 lb by March 1".

import { z } from "zod";
import type { Config } from "./config.js";
import type { Db } from "./db.js";
import { type Period, addDays, daysInclusive, eachDay, periodBounds, today } from "./dates.js";
import { METRIC_KEYS, distanceDisplay, nameFrom, distanceToMeters, fromDisplay, getMetric, round, toDisplay, displayUnit } from "./metrics.js";
import { WORKOUT_CATEGORIES, type Workout, getDaily, getWorkouts, latestOnOrBefore } from "./store.js";
import { slopePerDay } from "./summary.js";

export const WORKOUT_GOAL_METRICS = ["workouts", "workout_minutes", "workout_distance"] as const;
export const GOAL_METRICS = [...METRIC_KEYS, ...WORKOUT_GOAL_METRICS] as [string, ...string[]];

export const goalInput = z.object({
  id: z.number().int().optional().describe("Pass an existing goal id to update it; leave out to create a new goal"),
  name: z.string().max(200).optional().describe('Short human name, e.g. "Run 3x a week". Generated if omitted.'),
  metric: nameFrom(GOAL_METRICS, "metric").describe("A metric from get_overview's metrics list, or workouts / workout_minutes / workout_distance"),
  period: z.enum(["day", "week", "month", "deadline"]).describe("How often the goal resets. 'deadline' = reach the target by the deadline date"),
  direction: z.enum(["at_least", "at_most"]).describe("at_least = target is a minimum (steps). at_most = target is a maximum (calories, weight)"),
  target: z.number().describe("Target in the user's display units (e.g. lb or kg for weight, hours for sleep, miles or km for distance)"),
  aggregation: z.enum(["total", "average", "latest", "count"]).optional().describe(
    "How to combine days in a week/month: total (sum), average (per-day average), latest (most recent value), count (workouts). Sensible default if omitted.",
  ),
  category: nameFrom(WORKOUT_CATEGORIES, "workout category").optional().describe("For workout goals only: limit to one category from get_overview's workout_categories, e.g. run or strength"),
  deadline: z.string().optional().describe("YYYY-MM-DD. Required when period is 'deadline'"),
  start_date: z.string().optional().describe("YYYY-MM-DD the goal starts counting from. Defaults to today"),
  notes: z.string().max(1000).optional(),
});
export type GoalInput = z.infer<typeof goalInput>;

export interface Goal {
  id: number;
  name: string;
  metric: string;
  aggregation: "total" | "average" | "latest" | "count";
  period: Period | "deadline";
  direction: "at_least" | "at_most";
  target: number; // storage units
  category: string | null;
  start_date: string;
  deadline: string | null;
  baseline: number | null; // storage units; value when a deadline goal was created
  notes: string | null;
  active: boolean;
}

function defaultAggregation(metric: string): Goal["aggregation"] {
  if (metric === "workouts") return "count";
  if (metric === "workout_minutes" || metric === "workout_distance") return "total";
  const combine = getMetric(metric)!.combine;
  return combine === "sum" ? "total" : combine === "avg" ? "average" : "latest";
}

// ---- Unit conversion for goal values ----

function goalUnit(metric: string, cfg: Config): string {
  if (metric === "workouts") return "workouts";
  if (metric === "workout_minutes") return "min";
  if (metric === "workout_distance") return cfg.units === "imperial" ? "mi" : "km";
  return displayUnit(getMetric(metric)!, cfg.units);
}

function goalToDisplay(metric: string, value: number, cfg: Config): number {
  if (metric === "workouts" || metric === "workout_minutes") return round(value, 1);
  if (metric === "workout_distance") return distanceDisplay(value, cfg.units).value;
  return toDisplay(getMetric(metric)!, value, cfg.units);
}

function goalFromDisplay(metric: string, value: number, cfg: Config): number {
  if (metric === "workouts" || metric === "workout_minutes") return value;
  if (metric === "workout_distance") return distanceToMeters(value, cfg.units);
  return fromDisplay(getMetric(metric)!, value, cfg.units);
}

function autoName(g: Omit<Goal, "id" | "name" | "active">, cfg: Config): string {
  const what =
    g.metric === "workouts"
      ? `${g.category ?? "any"} workouts`
      : g.metric === "workout_minutes" || g.metric === "workout_distance"
        ? `${g.category ?? "workout"} ${g.metric === "workout_minutes" ? "minutes" : "distance"}`
        : getMetric(g.metric)!.label.toLowerCase();
  const cmp = g.direction === "at_least" ? "at least" : "at most";
  const amount = `${goalToDisplay(g.metric, g.target, cfg)} ${goalUnit(g.metric, cfg)}`;
  if (g.period === "deadline") return `Reach ${cmp} ${amount} ${what} by ${g.deadline}`;
  const per = g.aggregation === "average" ? `average per day each ${g.period}` : `per ${g.period}`;
  return g.period === "day" ? `${what}: ${cmp} ${amount} per day` : `${what}: ${cmp} ${amount} ${per}`;
}

// ---- Storage ----

function rowToGoal(r: Record<string, unknown>): Goal {
  return {
    id: Number(r.id),
    name: String(r.name),
    metric: String(r.metric),
    aggregation: r.aggregation as Goal["aggregation"],
    period: r.period as Goal["period"],
    direction: r.direction as Goal["direction"],
    target: Number(r.target),
    category: r.category == null ? null : String(r.category),
    start_date: String(r.start_date),
    deadline: r.deadline == null ? null : String(r.deadline),
    baseline: r.baseline == null ? null : Number(r.baseline),
    notes: r.notes == null ? null : String(r.notes),
    active: Boolean(r.active),
  };
}

const GOAL_COLUMNS = `id, name, metric, aggregation, period, direction, target, category, start_date::text AS start_date,
  deadline::text AS deadline, baseline, notes, active`;

export async function listGoals(db: Db, includeInactive = false): Promise<Goal[]> {
  const rows = await db.query<Record<string, unknown>>(
    `SELECT ${GOAL_COLUMNS} FROM goals ${includeInactive ? "" : "WHERE active"} ORDER BY id`,
  );
  return rows.map(rowToGoal);
}

export async function getGoal(db: Db, id: number): Promise<Goal | undefined> {
  const [row] = await db.query<Record<string, unknown>>(`SELECT ${GOAL_COLUMNS} FROM goals WHERE id = $1`, [id]);
  return row ? rowToGoal(row) : undefined;
}

export class GoalError extends Error {}

export async function saveGoal(db: Db, cfg: Config, input: GoalInput): Promise<Goal> {
  const isWorkout = (WORKOUT_GOAL_METRICS as readonly string[]).includes(input.metric);
  if (input.category && !isWorkout) throw new GoalError("category only applies to workout goals");
  if (input.period === "deadline") {
    if (!input.deadline || !/^\d{4}-\d{2}-\d{2}$/.test(input.deadline)) throw new GoalError("deadline goals need deadline as YYYY-MM-DD");
    if (isWorkout) throw new GoalError("deadline goals work with body/health metrics such as weight; for workouts use a week or month period");
  }
  const aggregation = input.period === "deadline" ? "latest" : (input.aggregation ?? defaultAggregation(input.metric));
  if (aggregation === "count" && input.metric !== "workouts") throw new GoalError("count aggregation is only for the workouts metric");
  const startDate = input.start_date ?? today(cfg.timezone);
  const target = goalFromDisplay(input.metric, input.target, cfg);
  const baseline = input.period === "deadline" ? ((await latestOnOrBefore(db, input.metric, startDate))?.value ?? null) : null;

  const fields = {
    metric: input.metric,
    aggregation,
    period: input.period,
    direction: input.direction,
    target,
    category: input.category ?? null,
    start_date: startDate,
    deadline: input.deadline ?? null,
    baseline,
    notes: input.notes ?? null,
  } as const;
  const name = input.name ?? autoName(fields, cfg);
  const values = [name, fields.metric, fields.aggregation, fields.period, fields.direction, fields.target, fields.category, fields.start_date, fields.deadline, fields.baseline, fields.notes];

  if (input.id !== undefined) {
    const [row] = await db.query<{ id: number }>(
      `UPDATE goals SET name=$1, metric=$2, aggregation=$3, period=$4, direction=$5, target=$6, category=$7,
         start_date=$8, deadline=$9, baseline=COALESCE(baseline, $10), notes=$11, active=true
       WHERE id=$12 RETURNING id`,
      [...values, input.id],
    );
    if (!row) throw new GoalError(`No goal with id ${input.id}`);
    return (await getGoal(db, input.id))!;
  }
  const [row] = await db.query<{ id: number }>(
    `INSERT INTO goals (name, metric, aggregation, period, direction, target, category, start_date, deadline, baseline, notes)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING id`,
    values,
  );
  return (await getGoal(db, Number(row!.id)))!;
}

export async function archiveGoal(db: Db, id: number): Promise<boolean> {
  const rows = await db.query(`UPDATE goals SET active = false WHERE id = $1 RETURNING id`, [id]);
  return rows.length > 0;
}

// ---- Progress ----

type Status = "met" | "missed" | "on_track" | "behind" | "in_progress" | "no_data";

function workoutValue(goal: Goal, ws: Workout[]): number {
  const relevant = goal.category ? ws.filter((w) => w.category === goal.category) : ws;
  if (goal.metric === "workouts") return relevant.length;
  if (goal.metric === "workout_minutes") return relevant.reduce((a, w) => a + w.duration_s / 60, 0);
  return relevant.reduce((a, w) => a + (w.distance_m ?? 0), 0);
}

const meets = (goal: Goal, value: number, target = goal.target) =>
  goal.direction === "at_least" ? value >= target : value <= target;

// Checks one period (e.g. the week of Nov 16-22) for a repeating goal.
// `asOf` is today: periods that haven't finished yet are judged on pace.
function evaluatePeriod(goal: Goal, cfg: Config, start: string, end: string, asOf: string, daily: Map<string, number>, workouts: Workout[]) {
  const countedEnd = asOf < end ? asOf : end;
  const finished = asOf > end;
  const elapsed = daysInclusive(start, countedEnd);
  const total = daysInclusive(start, end);
  let value: number | undefined;

  if ((WORKOUT_GOAL_METRICS as readonly string[]).includes(goal.metric)) {
    value = workoutValue(goal, workouts.filter((w) => w.date >= start && w.date <= countedEnd));
  } else {
    const vals = eachDay(start, countedEnd).map((d) => daily.get(d)).filter((v): v is number => v !== undefined);
    if (vals.length) {
      if (goal.aggregation === "total") value = vals.reduce((a, b) => a + b, 0);
      else if (goal.aggregation === "average") value = vals.reduce((a, b) => a + b, 0) / vals.length;
      else value = vals[vals.length - 1];
    }
  }

  let status: Status;
  let expectedSoFar: number | undefined;
  if (value === undefined) status = "no_data";
  else if (finished) status = meets(goal, value) ? "met" : "missed";
  // Today isn't over yet: a daily goal is either already hit or still in progress.
  else if (goal.period === "day") status = goal.direction === "at_least" && meets(goal, value) ? "met" : goal.direction === "at_most" && !meets(goal, value) ? "missed" : "in_progress";
  else if (goal.aggregation === "total" || goal.aggregation === "count") {
    // Running totals: compare against where you "should" be by now.
    // E.g. run 3x/week, on Wednesday (3 of 7 days) you should have ~1.3 runs.
    expectedSoFar = (goal.target * elapsed) / total;
    if (goal.direction === "at_least") status = value >= goal.target ? "met" : value >= expectedSoFar ? "on_track" : "behind";
    else status = value > goal.target ? "missed" : value <= expectedSoFar ? "on_track" : "behind";
  } else status = meets(goal, value) ? "on_track" : "behind";

  const show = (v: number) => goalToDisplay(goal.metric, v, cfg);
  return {
    period_start: start,
    period_end: end,
    finished,
    value: value === undefined ? null : show(value),
    status,
    ...(expectedSoFar !== undefined && !finished ? { expected_by_now: show(expectedSoFar) } : {}),
    ...(!finished && value !== undefined && (goal.aggregation === "total" || goal.aggregation === "count") && goal.direction === "at_least"
      ? { remaining: show(Math.max(0, goal.target - value)), days_left_including_today: total - elapsed + 1 }
      : {}),
  };
}

async function deadlineProgress(db: Db, cfg: Config, goal: Goal, asOf: string) {
  const current = await latestOnOrBefore(db, goal.metric, asOf);
  const show = (v: number) => goalToDisplay(goal.metric, v, cfg);
  if (!current) return { status: "no_data" as Status };

  // Recent rate of change from the last 28 days (best-fit line, so one heavy day doesn't skew it).
  const from = addDays(asOf, -27);
  const recent = (await getDaily(db, from, asOf, [goal.metric])).get(goal.metric) ?? new Map<string, number>();
  const days = eachDay(from, asOf);
  const slope = slopePerDay(days.flatMap((d, i) => (recent.has(d) ? [{ x: i, y: recent.get(d)! }] : [])));

  const deadline = goal.deadline!;
  const daysLeft = Math.max(0, daysInclusive(asOf, deadline) - 1);
  const projected = slope === undefined ? undefined : current.value + slope * daysLeft;
  const done = meets(goal, current.value);
  const status: Status = done ? "met" : asOf > deadline ? "missed" : projected !== undefined && meets(goal, projected) ? "on_track" : "behind";
  const neededPerWeek = daysLeft > 0 ? ((goal.target - current.value) / daysLeft) * 7 : undefined;
  const pct =
    goal.baseline !== null && goal.baseline !== goal.target
      ? round(Math.max(0, Math.min(100, ((goal.baseline - current.value) / (goal.baseline - goal.target)) * 100)), 0)
      : undefined;

  return {
    status,
    current: { date: current.date, value: show(current.value) },
    ...(goal.baseline !== null ? { starting_value: show(goal.baseline) } : {}),
    ...(pct !== undefined ? { percent_of_the_way: pct } : {}),
    days_left: daysLeft,
    ...(neededPerWeek !== undefined && !done ? { needed_change_per_week: round(goalToDisplay(goal.metric, Math.abs(neededPerWeek), cfg) * Math.sign(neededPerWeek), 2) } : {}),
    ...(slope !== undefined ? { recent_change_per_week: round(goalToDisplay(goal.metric, Math.abs(slope * 7), cfg) * Math.sign(slope), 2) } : {}),
    ...(projected !== undefined ? { projected_at_deadline: show(projected) } : {}),
  };
}

export async function goalProgress(db: Db, cfg: Config, goal: Goal, asOf: string, historyPeriods?: number) {
  historyPeriods ??= goal.period === "day" ? 7 : 4;
  const base = {
    id: goal.id,
    name: goal.name,
    metric: goal.metric,
    period: goal.period,
    direction: goal.direction,
    aggregation: goal.aggregation,
    target: goalToDisplay(goal.metric, goal.target, cfg),
    unit: goalUnit(goal.metric, cfg),
    ...(goal.category ? { category: goal.category } : {}),
    ...(goal.deadline ? { deadline: goal.deadline } : {}),
    ...(goal.notes ? { notes: goal.notes } : {}),
  };
  if (goal.period === "deadline") return { ...base, ...(await deadlineProgress(db, cfg, goal, asOf)) };

  // Current period plus N earlier ones, but never before the goal started.
  const periods: { start: string; end: string }[] = [];
  let cursor = asOf;
  for (let i = 0; i <= historyPeriods; i++) {
    const p = periodBounds(goal.period, cursor);
    if (p.end < goal.start_date) break;
    periods.unshift({ start: p.start < goal.start_date ? goal.start_date : p.start, end: p.end });
    cursor = addDays(p.start, -1);
  }
  if (periods.length === 0) return { ...base, status: "not_started", starts: goal.start_date };

  const from = periods[0]!.start;
  const isWorkout = (WORKOUT_GOAL_METRICS as readonly string[]).includes(goal.metric);
  const daily = isWorkout ? new Map<string, number>() : ((await getDaily(db, from, asOf, [goal.metric])).get(goal.metric) ?? new Map());
  const workouts = isWorkout ? await getWorkouts(db, from, asOf, cfg.timezone) : [];
  const results = periods.map((p) => evaluatePeriod(goal, cfg, p.start, p.end, asOf, daily, workouts));
  const current = results[results.length - 1]!;
  const past = results.filter((r) => r.finished && r.status !== "no_data");

  // Streak: how many finished periods in a row (most recent first) were met.
  let streak = 0;
  for (const r of [...past].reverse()) {
    if (r.status !== "met") break;
    streak++;
  }

  return {
    ...base,
    current,
    history: results.slice(0, -1),
    ...(past.length ? { hit_rate: `${past.filter((r) => r.status === "met").length}/${past.length}`, current_streak: streak } : {}),
  };
}
