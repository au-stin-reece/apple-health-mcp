// The upload format the iPhone app sends to POST /api/ingest.
//
// Example body:
// {
//   "daily": [ { "date": "2026-11-22", "metric": "steps", "value": 8123 } ],
//   "workouts": [ { "id": "6F1C...", "activity_type": "running",
//                   "start": "2026-11-22T13:05:00Z", "end": "2026-11-22T13:41:00Z",
//                   "duration_s": 2160, "distance_m": 5000, "energy_kcal": 380 } ],
//   "deleted_workout_ids": [],
//   "sleep_samples": [ { "id": "9A2B...", "stage": "in_bed",
//                        "start": "2026-11-22T04:10:00Z", "end": "2026-11-22T11:25:00Z", "source": "Shortcuts" } ],
//   "deleted_sleep_ids": []
// }
// Values are always in the metric's storage unit (see metrics.ts).

import { z } from "zod";
import type { Db } from "./db.js";
import { isDate } from "./dates.js";
import { getMetric } from "./metrics.js";
import { SLEEP_STAGES, deleteSleepSamples, upsertSleepSamples } from "./sleep.js";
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
  sleep_samples: z
    .array(
      z.object({
        id: z.string().min(1).max(100),
        stage: z.enum(SLEEP_STAGES),
        start: z.iso.datetime({ offset: true }),
        end: z.iso.datetime({ offset: true }),
        source: z.string().max(200).nullable().optional(),
      }),
    )
    .max(20_000)
    .default([]),
  deleted_sleep_ids: z.array(z.string().min(1).max(100)).max(20_000).default([]),
});

export type IngestBody = z.infer<typeof ingestSchema>;

export async function ingest(db: Db, body: IngestBody) {
  // Unknown metric names are skipped (and reported back) rather than failing the
  // whole upload, so an older server keeps working with a newer phone app.
  const accepts = (metric: string) => !!getMetric(metric);
  const known = body.daily.filter((r) => accepts(r.metric));
  const ignored = [...new Set(body.daily.filter((r) => !accepts(r.metric)).map((r) => r.metric))];

  await upsertDaily(db, known);
  await upsertWorkouts(db, body.workouts);
  await deleteWorkouts(db, body.deleted_workout_ids);
  await upsertSleepSamples(db, body.sleep_samples);
  await deleteSleepSamples(db, body.deleted_sleep_ids);
  await logSync(db, known.length, body.workouts.length, body.deleted_workout_ids.length);

  return {
    ok: true,
    daily_saved: known.length,
    workouts_saved: body.workouts.length,
    workouts_deleted: body.deleted_workout_ids.length,
    sleep_saved: body.sleep_samples.length,
    sleep_deleted: body.deleted_sleep_ids.length,
    ...(ignored.length ? { ignored_metrics: ignored } : {}),
  };
}
