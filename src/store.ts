// Reading and writing health data in the database.

import type { Db } from "./db.js";
import { addDays, localDate } from "./dates.js";

export interface DailyRow {
  date: string;
  metric: string;
  value: number;
}

export interface WorkoutRow {
  id: string;
  activity_type: string;
  start: string; // ISO timestamp
  end: string;
  duration_s: number;
  distance_m?: number | null;
  energy_kcal?: number | null;
  avg_heart_rate?: number | null;
  max_heart_rate?: number | null;
  source?: string | null;
}

export interface Workout extends WorkoutRow {
  date: string; // local date the workout started
  category: WorkoutCategory;
}

// ---- Workout categories ----
// HealthKit has ~80 workout types. We group them into a few buckets so the agent
// can ask for "all my runs" or "all my lifting".
export const WORKOUT_CATEGORIES = ["run", "strength", "walk", "cycle", "swim", "hiit", "cardio", "mobility", "sport", "other"] as const;
export type WorkoutCategory = (typeof WORKOUT_CATEGORIES)[number];

const CATEGORY_BY_TYPE: Record<string, WorkoutCategory> = {
  running: "run",
  traditional_strength_training: "strength",
  functional_strength_training: "strength",
  core_training: "strength",
  walking: "walk",
  hiking: "walk",
  cycling: "cycle",
  hand_cycling: "cycle",
  swimming: "swim",
  high_intensity_interval_training: "hiit",
  cross_training: "hiit",
  mixed_cardio: "cardio",
  elliptical: "cardio",
  rowing: "cardio",
  stair_climbing: "cardio",
  stairs: "cardio",
  jump_rope: "cardio",
  dance: "cardio",
  yoga: "mobility",
  pilates: "mobility",
  flexibility: "mobility",
  cooldown: "mobility",
  mind_and_body: "mobility",
  basketball: "sport",
  soccer: "sport",
  tennis: "sport",
  pickleball: "sport",
  golf: "sport",
  boxing: "sport",
  martial_arts: "sport",
  climbing: "sport",
};

export function workoutCategory(activityType: string): WorkoutCategory {
  return CATEGORY_BY_TYPE[activityType] ?? "other";
}

// ---- Writing ----

// Inserts new rows, or overwrites rows that already exist (an "upsert").
// The phone re-sends recent days every sync, and the newest number wins.
export async function upsertDaily(db: Db, rows: DailyRow[]): Promise<void> {
  if (rows.length === 0) return;
  // Postgres refuses to update the same row twice in one statement, so if the
  // same (date, metric) appears more than once, keep only the last one.
  const unique = [...new Map(rows.map((r) => [`${r.date}|${r.metric}`, r])).values()];
  await db.query(
    `INSERT INTO daily_metrics (date, metric, value)
     SELECT date, metric, value FROM jsonb_to_recordset($1::jsonb) AS x(date date, metric text, value float8)
     ON CONFLICT (date, metric) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`,
    [JSON.stringify(unique)],
  );
}

export async function upsertWorkouts(db: Db, rows: WorkoutRow[]): Promise<void> {
  if (rows.length === 0) return;
  const unique = [...new Map(rows.map((r) => [r.id, r])).values()];
  await db.query(
    `INSERT INTO workouts (id, activity_type, start_at, end_at, duration_s, distance_m, energy_kcal, avg_heart_rate, max_heart_rate, source)
     SELECT id, activity_type, start, "end", duration_s, distance_m, energy_kcal, avg_heart_rate, max_heart_rate, source
     FROM jsonb_to_recordset($1::jsonb) AS x(
       id text, activity_type text, start timestamptz, "end" timestamptz, duration_s float8,
       distance_m float8, energy_kcal float8, avg_heart_rate float8, max_heart_rate float8, source text)
     ON CONFLICT (id) DO UPDATE SET
       activity_type = EXCLUDED.activity_type, start_at = EXCLUDED.start_at, end_at = EXCLUDED.end_at,
       duration_s = EXCLUDED.duration_s, distance_m = EXCLUDED.distance_m, energy_kcal = EXCLUDED.energy_kcal,
       avg_heart_rate = EXCLUDED.avg_heart_rate, max_heart_rate = EXCLUDED.max_heart_rate,
       source = EXCLUDED.source, updated_at = now()`,
    [JSON.stringify(unique)],
  );
}

export async function deleteWorkouts(db: Db, ids: string[]): Promise<void> {
  if (ids.length === 0) return;
  await db.query(
    `DELETE FROM workouts WHERE id IN (SELECT value FROM jsonb_array_elements_text($1::jsonb))`,
    [JSON.stringify(ids)],
  );
}

export async function logSync(db: Db, daily: number, workouts: number, deleted: number): Promise<void> {
  await db.query(`INSERT INTO sync_log (daily_count, workout_count, deleted_count) VALUES ($1, $2, $3)`, [daily, workouts, deleted]);
}

// ---- Reading ----

// Returns a lookup: metric -> date -> value, for dates in [start, end].
export async function getDaily(
  db: Db,
  start: string,
  end: string,
  metrics?: string[],
): Promise<Map<string, Map<string, number>>> {
  const rows = await db.query<{ date: string; metric: string; value: number }>(
    `SELECT date::text AS date, metric, value FROM daily_metrics
     WHERE date BETWEEN $1::date AND $2::date
       AND ($3::jsonb IS NULL OR metric IN (SELECT value FROM jsonb_array_elements_text($3::jsonb)))
     ORDER BY date`,
    [start, end, metrics ? JSON.stringify(metrics) : null],
  );
  const out = new Map<string, Map<string, number>>();
  for (const r of rows) {
    if (!out.has(r.metric)) out.set(r.metric, new Map());
    out.get(r.metric)!.set(r.date, Number(r.value));
  }
  return out;
}

// The most recent value of a metric on or before `date` (used for weight goals).
export async function latestOnOrBefore(db: Db, metric: string, date: string): Promise<{ date: string; value: number } | undefined> {
  const rows = await db.query<{ date: string; value: number }>(
    `SELECT date::text AS date, value FROM daily_metrics WHERE metric = $1 AND date <= $2::date ORDER BY date DESC LIMIT 1`,
    [metric, date],
  );
  const r = rows[0];
  return r ? { date: r.date, value: Number(r.value) } : undefined;
}

function iso(v: unknown): string {
  return (v instanceof Date ? v : new Date(String(v))).toISOString();
}

// Workouts whose local start date is within [start, end].
export async function getWorkouts(db: Db, start: string, end: string, timezone: string): Promise<Workout[]> {
  // Fetch a slightly wider window in UTC, then filter by the user's local date.
  const rows = await db.query<Record<string, unknown>>(
    `SELECT * FROM workouts WHERE start_at >= $1::date AND start_at < $2::date ORDER BY start_at`,
    [addDays(start, -1), addDays(end, 2)],
  );
  return rows
    .map((r): Workout => {
      const startIso = iso(r.start_at);
      const activity = String(r.activity_type);
      return {
        id: String(r.id),
        activity_type: activity,
        start: startIso,
        end: iso(r.end_at),
        duration_s: Number(r.duration_s),
        distance_m: r.distance_m == null ? null : Number(r.distance_m),
        energy_kcal: r.energy_kcal == null ? null : Number(r.energy_kcal),
        avg_heart_rate: r.avg_heart_rate == null ? null : Number(r.avg_heart_rate),
        max_heart_rate: r.max_heart_rate == null ? null : Number(r.max_heart_rate),
        source: r.source == null ? null : String(r.source),
        date: localDate(new Date(startIso), timezone),
        category: workoutCategory(activity),
      };
    })
    .filter((w) => w.date >= start && w.date <= end);
}

export async function syncStatus(db: Db) {
  const [last] = await db.query<{ received_at: unknown }>(`SELECT received_at FROM sync_log ORDER BY id DESC LIMIT 1`);
  const [range] = await db.query<{ first: string | null; last: string | null; days: number }>(
    `SELECT min(date)::text AS first, max(date)::text AS last, count(DISTINCT date)::int AS days FROM daily_metrics`,
  );
  const [w] = await db.query<{ n: number; last: unknown }>(`SELECT count(*)::int AS n, max(start_at) AS last FROM workouts`);
  const [sl] = await db.query<{ n: number; last: unknown }>(`SELECT count(*)::int AS n, max(end_at) AS last FROM sleep_samples`);
  return {
    last_sync_at: last ? iso(last.received_at) : null,
    first_day_with_data: range?.first ?? null,
    last_day_with_data: range?.last ?? null,
    days_with_data: range?.days ?? 0,
    workouts_stored: w?.n ?? 0,
    last_workout_at: w?.last ? iso(w.last) : null,
    sleep_samples_stored: sl?.n ?? 0,
    last_sleep_sample_end: sl?.last ? iso(sl.last) : null,
  };
}
