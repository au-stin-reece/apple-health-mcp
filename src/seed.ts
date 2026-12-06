// Fake but realistic health data, for local testing before the iPhone app exists.
// It pretends to be someone who runs 3x a week, lifts 3x a week, and is slowly
// losing weight.

import type { Config } from "./config.js";
import type { Db } from "./db.js";
import { addDays, eachDay, today } from "./dates.js";
import { saveGoal } from "./goals.js";
import type { IngestBody } from "./ingest.js";
import { ingest } from "./ingest.js";

// A tiny random number generator with a fixed seed, so the fake data is the same every run.
function rng(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 2 ** 32;
  };
}

export function fakeData(endDate: string, days = 90, timezoneOffsetHours = -5): IngestBody {
  const rand = rng(42);
  const noise = (spread: number) => (rand() + rand() + rand() - 1.5) * spread; // roughly bell-shaped
  const start = addDays(endDate, -(days - 1));
  const daily: IngestBody["daily"] = [];
  const workouts: IngestBody["workouts"] = [];

  eachDay(start, endDate).forEach((date, i) => {
    const weekday = (new Date(`${date}T00:00:00Z`).getUTCDay() + 6) % 7; // Monday = 0
    const isRunDay = weekday === 0 || weekday === 2 || weekday === 5;
    const isLiftDay = weekday === 1 || weekday === 3 || weekday === 4;
    const steps = Math.min(12_000, Math.max(6000, Math.round(8200 + (isRunDay ? 2200 : 0) + noise(3000))));
    const push = (metric: string, value: number) => daily.push({ date, metric, value });

    push("steps", steps);
    push("walking_running_distance", steps * 0.00075);
    push("active_energy", 420 + (isRunDay ? 250 : isLiftDay ? 150 : 0) + noise(150));
    push("exercise_minutes", Math.max(0, (isRunDay ? 45 : isLiftDay ? 55 : 15) + noise(20)));
    push("dietary_energy", 2150 + (weekday >= 5 ? 350 : 0) + noise(500));
    push("dietary_protein", 150 + noise(40));
    push("dietary_carbs", 210 + noise(60));
    push("dietary_fat", 75 + noise(25));
    const deep = 60 + noise(25);
    const rem = 95 + noise(30);
    const core = 250 + noise(60);
    push("sleep", deep + rem + core);
    push("sleep_deep", deep);
    push("sleep_rem", rem);
    push("sleep_core", core);
    push("sleep_awake", 20 + Math.abs(noise(20)));
    push("resting_heart_rate", 60 - i * 0.03 + noise(4));
    push("heart_rate_variability", 52 + i * 0.05 + noise(15));
    if (i % 7 === 0) push("vo2_max", 44 + i * 0.02 + noise(0.6));
    if (rand() < 0.8) push("weight", 88 * (1 - i * 0.0005) + noise(1.0)); // ~0.35% of body weight a week down
    if (i % 3 === 0) push("body_fat_percentage", 22 - i * 0.015 + noise(0.6));

    // Workouts start at 7am (runs) or 6pm (lifting) local time.
    const at = (hourLocal: number, minutes: number) => {
      const startUtc = new Date(`${date}T00:00:00Z`);
      startUtc.setUTCHours(hourLocal - timezoneOffsetHours);
      return { start: startUtc.toISOString(), end: new Date(startUtc.getTime() + minutes * 60_000).toISOString() };
    };
    if (isRunDay && rand() < 0.9) {
      const km = weekday === 5 ? 10 + noise(3) : 5 + noise(2);
      const minutes = km * (5.6 + noise(0.6) - i * 0.003); // getting a bit faster
      workouts.push({
        id: `fake-run-${date}`,
        activity_type: "running",
        ...at(7, minutes),
        duration_s: minutes * 60,
        distance_m: km * 1000,
        energy_kcal: km * 68,
        avg_heart_rate: 152 + noise(10),
        max_heart_rate: 172 + noise(8),
        source: "Apple Watch",
      });
    }
    if (isLiftDay && rand() < 0.85) {
      const minutes = 55 + noise(20);
      workouts.push({
        id: `fake-lift-${date}`,
        activity_type: "traditional_strength_training",
        ...at(18, minutes),
        duration_s: minutes * 60,
        distance_m: null,
        energy_kcal: minutes * 5.5,
        avg_heart_rate: 118 + noise(10),
        max_heart_rate: 150 + noise(10),
        source: "Apple Watch",
      });
    }
  });

  return { daily, workouts, deleted_workout_ids: [], sleep_samples: fakeSleep(start, endDate, timezoneOffsetHours), deleted_sleep_ids: [] };
}

// One In Bed sample a night, the way charger Shortcuts log it: bed around 10:40 PM,
// about 7 hours, and a few nights with nothing logged. Its own random numbers, so
// adding it didn't change the other fake data.
function fakeSleep(start: string, end: string, timezoneOffsetHours: number): IngestBody["sleep_samples"] {
  const rand = rng(7);
  const noise = (spread: number) => (rand() + rand() + rand() - 1.5) * spread;
  return eachDay(start, end).flatMap((morning) => {
    const bedMinutes = 22 * 60 + 40 + noise(80); // minutes after midnight the evening before
    const inBed = Math.min(9.5 * 60, Math.max(5 * 60, 7 * 60 + noise(110)));
    if (rand() < 0.07) return []; // forgot, or the phone wasn't charged
    const bed = new Date(Date.parse(`${addDays(morning, -1)}T00:00:00Z`) + (bedMinutes - timezoneOffsetHours * 60) * 60_000);
    return [{ id: `fake-bed-${morning}`, stage: "in_bed" as const, start: bed.toISOString(), end: new Date(bed.getTime() + inBed * 60_000).toISOString(), source: "Shortcuts" }];
  });
}

export async function seed(db: Db, cfg: Config, now: Date = new Date(), days = 90): Promise<void> {
  const end = today(cfg.timezone, now);
  await ingest(db, fakeData(end, days));
  const start = addDays(end, -60);
  const imperial = cfg.units === "imperial";
  const goals = [
    { metric: "steps", period: "day", direction: "at_least", target: 10_000 },
    { metric: "workouts", category: "run", period: "week", direction: "at_least", target: 3 },
    { metric: "workouts", category: "strength", period: "week", direction: "at_least", target: 3 },
    { metric: "sleep", period: "week", aggregation: "average", direction: "at_least", target: 7.5 },
    { metric: "dietary_energy", period: "day", direction: "at_most", target: 2300 },
    { metric: "dietary_protein", period: "day", direction: "at_least", target: 150 },
    { metric: "weight", period: "deadline", direction: "at_most", target: imperial ? 180 : 81.5, deadline: addDays(end, 120), start_date: start },
  ] as const;
  for (const g of goals) await saveGoal(db, cfg, { start_date: start, ...g });
}
