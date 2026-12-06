import { describe, expect, it } from "vitest";
import { addDays } from "../src/dates.js";
import { DEFAULT_TARGET, classifyPace, compareWeeks, rollingAverage, sleepWeeks, weeklyRatePct, weeklyWorkouts } from "../src/dashboard-stats.js";
import type { Night } from "../src/sleep.js";
import { workoutCategory, type Workout } from "../src/store.js";

const series = (entries: [string, number][]) => new Map(entries);

describe("7-day rolling average", () => {
  it("averages the day and the 6 days before it, skipping missing days", () => {
    const values = series([
      ["2026-11-01", 100], // outside the window ending 11-08
      ["2026-11-02", 80],
      ["2026-11-05", 81],
      ["2026-11-08", 82],
    ]);
    expect(rollingAverage(values, "2026-11-08")).toBe(81);
  });

  it("is null when the window has no values", () => {
    expect(rollingAverage(series([["2026-11-01", 80]]), "2026-11-20")).toBeNull();
  });

  it("works from a single point", () => {
    expect(rollingAverage(series([["2026-11-20", 80]]), "2026-11-20")).toBe(80);
  });
});

describe("weekly averages and rate of change", () => {
  // Every day for three weeks: 100, then 99.6, then 99.2 this week.
  const end = "2026-11-28";
  const steady = series(Array.from({ length: 21 }, (_, i): [string, number] => [addDays(end, -i), [99.2, 99.6, 100][Math.floor(i / 7)]!]));

  it("compares this week's average with last week's", () => {
    const { thisWeek, lastWeek } = compareWeeks(steady, end);
    expect(thisWeek).toBeCloseTo(99.2, 10);
    expect(lastWeek).toBeCloseTo(99.6, 10);
  });

  it("gives the change as % of body weight per week, from 7-day averages two weeks apart", () => {
    expect(weeklyRatePct(steady, end)).toBeCloseTo(-0.4, 10);
    expect(weeklyRatePct(steady, end, 1)).toBeCloseTo(-0.4016, 4);
  });

  it("averages over missing days", () => {
    const gappy = new Map([...steady].filter(([date]) => !["2026-11-27", "2026-11-20", "2026-11-12"].includes(date)));
    expect(weeklyRatePct(gappy, end)).toBeCloseTo(-0.4, 10);
  });

  it("refuses to guess when a week has fewer than 3 weigh-ins", () => {
    const sparse = series([
      [end, 99],
      [addDays(end, -1), 99],
      [addDays(end, -14), 100],
      [addDays(end, -15), 100],
      [addDays(end, -16), 100],
    ]);
    expect(compareWeeks(sparse, end)).toEqual({ thisWeek: null, lastWeek: null });
    expect(weeklyRatePct(sparse, end)).toBeNull();
    expect(classifyPace(weeklyRatePct(sparse, end), DEFAULT_TARGET)).toBe("not_enough_data");
    // One more weigh-in this week is enough.
    sparse.set(addDays(end, -2), 99);
    expect(weeklyRatePct(sparse, end)).toBeCloseTo(-0.5, 10);
  });

  it("handles no data and a single point", () => {
    expect(weeklyRatePct(new Map(), end)).toBeNull();
    expect(weeklyRatePct(series([[end, 80]]), end)).toBeNull();
  });
});

describe("on-pace classification (target: lose 0.25 to 0.5 %/wk)", () => {
  it.each([
    [-0.8, "too_fast"],
    [-0.5, "on_pace"],
    [-0.35, "on_pace"],
    [-0.25, "on_pace"],
    [-0.1, "slower"],
    [0, "slower"],
    [0.2, "gaining"],
    [null, "not_enough_data"],
  ] as const)("%s %%/wk is %s", (rate, pace) => {
    expect(classifyPace(rate, DEFAULT_TARGET)).toBe(pace);
  });

  it("uses a custom band", () => {
    expect(classifyPace(-0.8, { min: 0.5, max: 1 })).toBe("on_pace");
  });
});

describe("workouts per week", () => {
  const workout = (date: string, type: string, minutes: number): Workout => ({
    id: `${date}-${type}`,
    activity_type: type,
    start: `${date}T12:00:00Z`,
    end: `${date}T13:00:00Z`,
    duration_s: minutes * 60,
    date,
    category: workoutCategory(type),
  });

  it("counts runs and strength sessions in Monday-to-Sunday weeks, oldest first", () => {
    const weeks = weeklyWorkouts(
      [
        workout("2026-11-23", "running", 30), // Monday of this week
        workout("2026-11-25", "running", 45.4),
        workout("2026-11-24", "traditional_strength_training", 60),
        workout("2026-11-22", "running", 90), // Sunday of last week
        workout("2026-11-24", "yoga", 20), // neither
        workout("2026-09-01", "running", 30), // too old
      ],
      "2026-11-25",
      2,
    );
    expect(weeks).toEqual([
      { start: "2026-11-16", end: "2026-11-22", runs: { count: 1, minutes: 90 }, strength: { count: 0, minutes: 0 } },
      { start: "2026-11-23", end: "2026-11-29", runs: { count: 2, minutes: 75 }, strength: { count: 1, minutes: 60 } },
    ]);
  });
});

describe("sleep tile: 7-night average against the week before", () => {
  const night = (date: string, inBedHours: number | null, asleepHours: number | null = null): Night => ({
    date,
    bedtime: `${addDays(date, -1)}T04:00:00Z`,
    wake: `${date}T11:00:00Z`,
    in_bed_minutes: inBedHours === null ? null : inBedHours * 60,
    asleep_minutes: asleepHours === null ? null : asleepHours * 60,
    stages: null,
    sessions: [],
  });
  const end = "2026-11-28";

  it("averages time in bed when there's no stage data", () => {
    const nights = [night("2026-11-28", 7), night("2026-11-26", 8), night("2026-11-23", 6), night("2026-11-20", 6.5), night("2026-11-18", 7), night("2026-11-16", 7.5)];
    expect(sleepWeeks(nights, end)).toEqual({ thisWeek: 7, lastWeek: 7, measure: "in_bed" });
  });

  it("prefers time asleep when a night has stages, and says the average is mixed", () => {
    const nights = [night("2026-11-28", 8, 7), night("2026-11-27", 8, 7), night("2026-11-26", 7.5)];
    const s = sleepWeeks(nights, end);
    expect(s.thisWeek).toBeCloseTo(7.1667, 3);
    expect(s.measure).toBe("mixed");
  });

  it("leaves a week out when it has fewer than 3 nights (sparse data)", () => {
    expect(sleepWeeks([night("2026-11-28", 7), night("2026-11-27", 7), night("2026-11-20", 7)], end)).toEqual({ thisWeek: null, lastWeek: null, measure: "in_bed" });
  });

  it("has nothing to say with no nights", () => {
    expect(sleepWeeks([], end)).toEqual({ thisWeek: null, lastWeek: null, measure: null });
  });
});
