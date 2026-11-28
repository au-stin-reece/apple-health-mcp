// The upload format the iPhone app sends to POST /api/ingest.
//
// Example body:
// {
//   "daily": [ { "date": "2026-11-22", "metric": "steps", "value": 8123 } ],
//   "workouts": [ { "id": "6F1C...", "activity_type": "running",
//                   "start": "2026-11-22T13:05:00Z", "end": "2026-11-22T13:41:00Z",
//                   "duration_s": 2160, "distance_m": 5000, "energy_kcal": 380 } ],
//   "deleted_workout_ids": []
// }
// Values are always in the metric's storage unit (see metrics.ts).

import { z } from "zod";
import type { Db } from "./db.js";
import { isDate } from "./dates.js";
import { getMetric } from "./metrics.js";
import { deleteWorkouts, logSync, upsertDaily, upsertWorkouts } from "./store.js";

const finite = z.number().refine(Number.isFinite, "must be a finite number");
const nullableNum = finite.nullable().optional();

export const ingestSchema = z.object({
  daily: z
    .array(
      z.object({
        date: z.string().refine(isDate, "must be YYYY-MM-DD"),
        metric: z.string(),
        value: finite,
      }),
    )
    .max(20_000)
    .default([]),
  workouts: z
    .array(
      z.object({
        id: z.string().min(1).max(100),
        activity_type: z.string().min(1).max(100),
        start: z.iso.datetime({ offset: true }),
        end: z.iso.datetime({ offset: true }),
        duration_s: finite.nonnegative(),
        distance_m: nullableNum,
        energy_kcal: nullableNum,
        avg_heart_rate: nullableNum,
        max_heart_rate: nullableNum,
        source: z.string().max(200).nullable().optional(),
      }),
    )
    .max(5_000)
    .default([]),
  deleted_workout_ids: z.array(z.string().min(1).max(100)).max(5_000).default([]),
  // Clears these metrics for a date range before saving, so a day that no longer has a
  // value doesn't keep an old one. Used once when sleep moved to "filed under the evening it started".
  replace: z
    .object({
      metrics: z.array(z.string()).min(1).max(50),
      start: z.string().refine(isDate, "must be YYYY-MM-DD"),
      end: z.string().refine(isDate, "must be YYYY-MM-DD"),
    })
    .optional(),
});

export type IngestBody = z.infer<typeof ingestSchema>;

export async function ingest(db: Db, body: IngestBody) {
  // Unknown metric names are skipped (and reported back) rather than failing the
  // whole upload, so an older server keeps working with a newer phone app.
  // Metrics the server works out itself (time_in_bed) can't be uploaded.
  const accepts = (metric: string) => !!getMetric(metric) && !getMetric(metric)!.derived;
  const known = body.daily.filter((r) => accepts(r.metric));
  const ignored = [...new Set(body.daily.filter((r) => !accepts(r.metric)).map((r) => r.metric))];

  if (body.replace) {
    // Never clear what the server works out itself (time_in_bed), only uploaded metrics.
    const metrics = body.replace.metrics.filter((m) => getMetric(m) && !getMetric(m)!.derived);
    await db.query(
      `DELETE FROM daily_metrics WHERE date BETWEEN $1::date AND $2::date AND metric IN (SELECT value FROM jsonb_array_elements_text($3::jsonb))`,
      [body.replace.start, body.replace.end, JSON.stringify(metrics)],
    );
  }
  await upsertDaily(db, known);
  await upsertWorkouts(db, body.workouts);
  await deleteWorkouts(db, body.deleted_workout_ids);
  await logSync(db, known.length, body.workouts.length, body.deleted_workout_ids.length);

  return {
    ok: true,
    daily_saved: known.length,
    workouts_saved: body.workouts.length,
    workouts_deleted: body.deleted_workout_ids.length,
    ...(ignored.length ? { ignored_metrics: ignored } : {}),
  };
}
