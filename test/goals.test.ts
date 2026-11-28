import { describe, expect, it } from "vitest";
import { goalProgress, saveGoal } from "../src/goals.js";
import { config, setup } from "./helpers.js";

const run = (date: string) => ({
  id: `run-${date}`,
  activity_type: "running",
  start: `${date}T12:00:00Z`,
  end: `${date}T12:30:00Z`,
  duration_s: 1800,
  distance_m: 5000,
});

// "Today" in these tests is Wednesday 2026-11-25 (day 3 of the week).
describe("goal progress", () => {
  it("judges an unfinished week on pace: 1 run by Wednesday is behind for 3/week, 2 is on track", async () => {
    const { db, upload } = await setup();
    const goal = await saveGoal(db, config, { metric: "workouts", category: "run", period: "week", direction: "at_least", target: 3, start_date: "2026-11-01" });

    await upload({ workouts: [run("2026-11-23")] });
    let p = await goalProgress(db, config, goal, "2026-11-25");
    expect("current" in p && p.current).toMatchObject({ value: 1, status: "behind", expected_by_now: 1.3, remaining: 2, days_left_including_today: 5 });

    await upload({ workouts: [run("2026-11-24")] });
    p = await goalProgress(db, config, goal, "2026-11-25");
    expect("current" in p && p.current).toMatchObject({ value: 2, status: "on_track" });
  });

  it("tracks finished weeks, hit rate and streak", async () => {
    const { db, upload } = await setup();
    const goal = await saveGoal(db, config, { metric: "workouts", period: "week", direction: "at_least", target: 2, start_date: "2026-10-26" });
    // Week of Nov 2: 0 runs (missed). Weeks of Nov 9 and Nov 16: 2 runs each (met).
    await upload({ workouts: ["2026-11-10", "2026-11-12", "2026-11-17", "2026-11-19"].map(run) });
    const p = await goalProgress(db, config, goal, "2026-11-25", 3);
    if (!("history" in p)) throw new Error("expected a repeating goal");
    expect(p.history.map((h) => [h.period_start, h.status])).toEqual([
      ["2026-11-02", "missed"],
      ["2026-11-09", "met"],
      ["2026-11-16", "met"],
    ]);
    expect(p.hit_rate).toBe("2/3");
    expect(p.current_streak).toBe(2);
  });

  it("averages sleep across a week and converts hours", async () => {
    const { db, upload } = await setup();
    const goal = await saveGoal(db, config, { metric: "sleep", period: "week", aggregation: "average", direction: "at_least", target: 7.5, start_date: "2026-11-16" });
    await upload({ daily: ["2026-11-16", "2026-11-17"].map((date, i) => ({ date, metric: "sleep", value: i ? 480 : 420 })) }); // 7h and 8h
    const p = await goalProgress(db, config, goal, "2026-11-25", 1);
    if (!("history" in p)) throw new Error("expected a repeating goal");
    expect(p.history[0]).toMatchObject({ value: 7.5, status: "met" });
  });

  it("weight deadline goal: converts lb, measures progress and projects", async () => {
    const { db, upload } = await setup();
    // 200 lb on Oct 29, losing 1 lb/week.
    const daily = Array.from({ length: 28 }, (_, i) => {
      const d = new Date(Date.UTC(2026, 9, 29 + i)).toISOString().slice(0, 10);
      return { date: d, metric: "weight", value: (200 - i / 7) / 2.20462 };
    });
    await upload({ daily });
    const goal = await saveGoal(db, config, { metric: "weight", period: "deadline", direction: "at_most", target: 190, deadline: "2027-01-20", start_date: "2026-10-29" });
    const p = await goalProgress(db, config, goal, "2026-11-25");
    expect(p).toMatchObject({ target: 190, unit: "lb", starting_value: 200, current: { date: "2026-11-25", value: 196.1 }, status: "on_track" });
    expect("recent_change_per_week" in p && p.recent_change_per_week).toBeCloseTo(-1, 1);
  });
});
