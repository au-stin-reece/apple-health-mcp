import { describe, expect, it } from "vitest";
import { addDays } from "../src/dates.js";
import { DEFAULT_TARGET, classifyPace, compareWeeks, rollingAverage, weeklyRatePct, weeklyWorkouts } from "../src/dashboard-stats.js";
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
  // Every day for two weeks: 100 last week, 99.6 this week.
  const end = "2026-11-28";
  const steady = series(
    Array.from({ length: 14 }, (_, i): [string, number] => [addDays(end, -i), i < 7 ? 99.6 : 100]),
  );

  it("compares this week's average with last week's", () => {
    const { thisWeek, lastWeek } = compareWeeks(steady, end);
    expect(thisWeek).toBeCloseTo(99.6, 10);
    expect(lastWeek).toBe(100);
  });

  it("gives the change as % of body weight per week", () => {
    expect(weeklyRatePct(compareWeeks(steady, end))).toBeCloseTo(-0.4, 10);
  });

  it("refuses to guess when a week has fewer than 3 weigh-ins", () => {
    const sparse = series([
      [end, 99],
      [addDays(end, -1), 99],
      [addDays(end, -8), 100],
      [addDays(end, -9), 100],
      [addDays(end, -10), 100],
    ]);
    const weeks = compareWeeks(sparse, end);
    expect(weeks).toEqual({ thisWeek: null, lastWeek: 100 });
    expect(weeklyRatePct(weeks)).toBeNull();
    expect(classifyPace(weeklyRatePct(weeks), DEFAULT_TARGET)).toBe("not_enough_data");
  });

  it("handles no data at all", () => {
    expect(weeklyRatePct(compareWeeks(new Map(), end))).toBeNull();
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
