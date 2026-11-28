// The MCP server: the set of "tools" Grok Bot can call.
//
// MCP (Model Context Protocol) is a standard plug shape for AI tools. Each tool
// below has a name, a description (Grok reads this to decide when to use it),
// an input schema (what arguments it takes), and a function that runs.

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { Config } from "./config.js";
import type { Db } from "./db.js";
import { addDays, isDate, periodBounds, previousPeriod, today, weekdayName } from "./dates.js";
import { GoalError, archiveGoal, getGoal, goalInput, goalProgress, listGoals, saveGoal } from "./goals.js";
import { METRICS, METRIC_KEYS, displayUnit, nameFrom, toDisplay } from "./metrics.js";
import { WORKOUT_CATEGORIES, getDaily, getWorkouts, syncStatus } from "./store.js";
import { compareSummaries, formatWorkout, metricTrend, periodSummary, summarizeWorkouts } from "./summary.js";
import { SleepError, correctNight, formatNight, getNight, getNights, nightsNeedingFollowUp } from "./sleep.js";

// What Grok Bot reads when it connects. This server is a data source, not an
// advisor: it describes what the data means and leaves interpretation to the agent.
const INSTRUCTIONS = `This server is a data source for the user's Apple Health data (synced from their iPhone) and the fitness goals they have saved. It returns numbers; it does not interpret them or give advice.
Call get_overview first in a conversation: it gives today's date in the user's time zone, their units, how fresh the data is, and their saved goals.
Dates are YYYY-MM-DD in the user's time zone. Numbers are already in the user's preferred units.
Today's daily totals are partial until the day ends. sync.last_sync_at is when the iPhone last sent data; anything after it is missing.
Values come from consumer devices and apps, not clinical measurements.
Sleep: time_in_bed comes from the phone's dock and alarm (from putting the phone on its charger at night to taking it off or stopping the alarm). It is time in bed, not time asleep. The sleep, sleep_deep, sleep_rem, sleep_core and sleep_awake metrics are time asleep from a wearable, and are empty without one. Each night is filed under the date of the evening it started: Friday night to Saturday morning is Friday. get_sleep_nights has bedtimes, wake times, awake gaps, night-time phone pickups, time zone and city for each night.
If get_overview lists sleep.follow_up nights, the user has asked to be asked about them: confirm with them when they went to bed and got up (start from motion_guess when there is one), then save it with correct_sleep_night.
If get_overview shows no goals, the user hasn't saved any yet: ask whether they're tracking anything (for example a target weight, daily steps or weekly runs), and save each one with set_goal once they've confirmed the details.`;

// Which version of the server is running: the Git commit Vercel built it from
// (Vercel sets this automatically), or "dev" on the Mac.
export const SERVER_VERSION = process.env.VERCEL_GIT_COMMIT_SHA?.slice(0, 7) ?? "dev";

const dateArg = z.string().refine(isDate, "must be a date like 2026-11-23");

const json = (data: unknown) => ({ content: [{ type: "text" as const, text: JSON.stringify(data, null, 2) }] });
const fail = (message: string) => ({ content: [{ type: "text" as const, text: message }], isError: true });

const RANGES = ["this_week", "last_week", "this_month", "last_month", "last_7_days", "last_30_days", "last_90_days"] as const;

function resolveRange(range: (typeof RANGES)[number], now: string): { start: string; end: string } {
  switch (range) {
    case "this_week": return { start: periodBounds("week", now).start, end: now };
    case "last_week": return previousPeriod("week", now);
    case "this_month": return { start: periodBounds("month", now).start, end: now };
    case "last_month": return previousPeriod("month", now);
    case "last_7_days": return { start: addDays(now, -6), end: now };
    case "last_30_days": return { start: addDays(now, -29), end: now };
    case "last_90_days": return { start: addDays(now, -89), end: now };
  }
}

export function createMcpServer(db: Db, cfg: Config, clock: () => Date = () => new Date()): McpServer {
  const server = new McpServer({ name: "health-bridge", version: SERVER_VERSION }, { instructions: INSTRUCTIONS });
  const now = () => today(cfg.timezone, clock());

  // Every tool is registered through this, so get_overview can list them all. Agents keep
  // a copy of the tool list from when they connected and the server can't tell them it
  // changed, but get_overview is always live: comparing the two shows a stale copy.
  const toolNames: string[] = [];
  const registerTool: typeof server.registerTool = (name, config, cb) => {
    toolNames.push(name);
    return server.registerTool(name, config, cb);
  };

  // Last night (filed under yesterday, or tonight once it exists) plus nights to ask about.
  const sleepOverview = async () => {
    const recent = (await getNights(db, addDays(now(), -1), now())).filter((n) => n.status === "logged");
    return {
      last_night: recent.length ? formatNight(recent[recent.length - 1]!) : null,
      follow_up: await nightsNeedingFollowUp(db, now()),
    };
  };

  registerTool(
    "get_overview",
    {
      title: "Overview",
      description: "Start here. Today's date, time zone, units, data freshness, the list of available metrics, active goals, and the server's version and current tools.",
      inputSchema: {},
    },
    async () => {
      const goals = await listGoals(db);
      return json({
        today: now(),
        weekday: weekdayName(now()),
        timezone: cfg.timezone,
        units: cfg.units,
        sync: await syncStatus(db),
        metrics: METRICS.map((m) => ({ metric: m.key, label: m.label, unit: displayUnit(m, cfg.units) })),
        workout_categories: WORKOUT_CATEGORIES,
        goals: goals.map((g) => ({ id: g.id, name: g.name, period: g.period })),
        sleep: await sleepOverview(),
        server: {
          version: SERVER_VERSION,
          tools: toolNames,
          note: "The tools this server has right now. If one is missing from your own tool list, your copy of the list is out of date; refreshing the connector updates it.",
        },
        // Only while there are none, so the agent can offer to record the user's goals.
        ...(goals.length === 0
          ? { goals_hint: "No goals saved yet. Ask the user whether they are tracking any, and save them with set_goal after they confirm." }
          : {}),
        // The user asked to be followed up with about nights that have no confirmed record.
        ...(await nightsNeedingFollowUp(db, now())).length
          ? { sleep_hint: "Some recent nights have no confirmed sleep record (see sleep.follow_up). Ask the user when they went to bed and got up, then save it with correct_sleep_night." }
          : {},
      });
    },
  );

  registerTool(
    "get_day",
    {
      title: "One day",
      description: "Everything for a single day: every metric (steps, calories in/out, sleep, heart, weight...), workouts, daily goals, and the night of sleep that started that evening.",
      inputSchema: { date: dateArg.optional().describe("YYYY-MM-DD. Defaults to today") },
    },
    async ({ date }) => {
      const day = date ?? now();
      const [daily, workouts, goals, night] = await Promise.all([getDaily(db, day, day), getWorkouts(db, day, day, cfg.timezone), listGoals(db), getNight(db, day)]);
      const metrics: Record<string, { value: number; unit: string }> = {};
      for (const def of METRICS) {
        const v = daily.get(def.key)?.get(day);
        if (v !== undefined) metrics[def.key] = { value: toDisplay(def, v, cfg.units), unit: displayUnit(def, cfg.units) };
      }
      const dailyGoals = await Promise.all(
        goals.filter((g) => g.period === "day").map(async (g) => {
          const p = await goalProgress(db, cfg, g, day, 0);
          return { id: g.id, name: g.name, target: p.target, unit: p.unit, ...("history" in p ? { value: p.current.value, status: p.current.status } : {}) };
        }),
      );
      return json({
        date: day,
        weekday: weekdayName(day),
        is_today: day === now(),
        metrics,
        workouts: workouts.map((w) => formatWorkout(w, cfg)),
        daily_goals: dailyGoals,
        // The night that started on this date's evening (so it ends the next morning).
        sleep_night: night ? formatNight(night) : null,
      });
    },
  );

  registerTool(
    "get_period_summary",
    {
      title: "Summary for a period",
      description:
        "Totals, daily averages, min/max for every metric plus workout counts by category over a date range, compared with the previous period of the same length. Use for weekly/monthly reviews and 'how am I doing lately' questions.",
      inputSchema: {
        range: z.enum(RANGES).optional().describe("Shortcut for common ranges. Ignored if start and end are given"),
        start: dateArg.optional(),
        end: dateArg.optional(),
        compare_previous: z.boolean().default(true).describe("Also summarize the previous period of equal length and show changes"),
      },
    },
    async ({ range, start, end, compare_previous }) => {
      const r = start && end ? { start, end } : resolveRange(range ?? "last_7_days", now());
      if (r.start > r.end) return fail("start must be on or before end");
      const current = await periodSummary(db, cfg, r.start, r.end);
      if (!compare_previous) return json(current);
      const prevEnd = addDays(r.start, -1);
      const previous = await periodSummary(db, cfg, addDays(prevEnd, -(current.days - 1)), prevEnd);
      return json({
        ...current,
        ...(r.end >= now() ? { note: "Includes today, which is not finished yet" } : {}),
        previous_period: { start: previous.start, end: previous.end },
        changes_vs_previous: compareSummaries(current, previous),
      });
    },
  );

  registerTool(
    "get_metric_trend",
    {
      title: "Trend for one metric",
      description: "Day-by-day values of one metric with a 7-day rolling average and the average change per week. Use for trend and correlation questions.",
      inputSchema: {
        metric: nameFrom(METRIC_KEYS, "metric").describe("A metric from get_overview's metrics list, e.g. steps or weight"),
        days: z.number().int().min(2).max(730).default(30).describe("How many days back from end (ignored if start is given)"),
        start: dateArg.optional(),
        end: dateArg.optional().describe("Defaults to today"),
      },
    },
    async ({ metric, days, start, end }) => {
      const e = end ?? now();
      const s = start ?? addDays(e, -(days - 1));
      if (s > e) return fail("start must be on or before end");
      return json(await metricTrend(db, cfg, metric, s, e));
    },
  );

  registerTool(
    "list_workouts",
    {
      title: "Workouts",
      description: "Individual workouts (runs, lifting, walks...) with duration, distance, pace, calories and heart rate, plus totals.",
      inputSchema: {
        start: dateArg.optional().describe("Defaults to 30 days ago"),
        end: dateArg.optional().describe("Defaults to today"),
        category: nameFrom(WORKOUT_CATEGORIES, "workout category").optional().describe("One of get_overview's workout_categories, e.g. run"),
        limit: z.number().int().min(1).max(500).default(100),
      },
    },
    async ({ start, end, category, limit }) => {
      const e = end ?? now();
      const s = start ?? addDays(e, -29);
      const all = await getWorkouts(db, s, e, cfg.timezone);
      const ws = category ? all.filter((w) => w.category === category) : all;
      return json({
        start: s,
        end: e,
        totals: summarizeWorkouts(ws, cfg),
        workouts: ws.slice(-limit).reverse().map((w) => formatWorkout(w, cfg)),
        ...(ws.length > limit ? { truncated: `showing the ${limit} most recent of ${ws.length}` } : {}),
      });
    },
  );

  registerTool(
    "get_goal_progress",
    {
      title: "Goal progress",
      description:
        "How the user is doing against their goals: this period's progress (on_track / behind / met), past periods, hit rate and streak. For deadline goals: current value, rate of change and projection. Omit goal_id for all active goals.",
      inputSchema: {
        goal_id: z.number().int().optional(),
        history_periods: z.number().int().min(0).max(52).optional().describe("How many past periods to include (default 7 for daily goals, 4 otherwise)"),
      },
    },
    async ({ goal_id, history_periods }) => {
      const goals = goal_id !== undefined ? [await getGoal(db, goal_id)].filter((g) => g !== undefined) : await listGoals(db);
      if (goal_id !== undefined && goals.length === 0) return fail(`No goal with id ${goal_id}`);
      const asOf = now();
      return json({ today: asOf, goals: await Promise.all(goals.map((g) => goalProgress(db, cfg, g, asOf, history_periods))) });
    },
  );

  registerTool(
    "set_goal",
    {
      title: "Create or update a goal",
      description:
        "Create a goal, or update one by passing its id. Examples: steps at_least 10000 per day; workouts category=run at_least 3 per week; " +
        "dietary_energy at_most 2300 per day; time_in_bed average at_least 7.5 hours per week; weight at_most 180 by a deadline. Confirm the details with the user before saving.",
      inputSchema: goalInput.shape,
    },
    async (input) => {
      if (input.deadline && !isDate(input.deadline)) return fail("deadline must be YYYY-MM-DD");
      if (input.start_date && !isDate(input.start_date)) return fail("start_date must be YYYY-MM-DD");
      try {
        const goal = await saveGoal(db, cfg, input);
        return json({ saved: true, goal: await goalProgress(db, cfg, goal, now()) });
      } catch (e) {
        if (e instanceof GoalError) return fail(e.message);
        throw e;
      }
    },
  );

  registerTool(
    "get_sleep_nights",
    {
      title: "Sleep nights",
      description:
        "Night-by-night sleep from the phone's dock and alarm: bedtime and wake (local to where the user slept), time in bed, awake gaps, night-time phone pickups, what ended the night, time zone and city. " +
        "Status is logged, guessed (no record, only a motion-based guess), missing (no record at all) or skipped (the user said there's no night to record). Nights are filed under the evening they started.",
      inputSchema: {
        start: dateArg.optional().describe("Defaults to 13 days before end"),
        end: dateArg.optional().describe("Defaults to today"),
        include_events: z.boolean().default(false).describe("Also list every raw dock, undock and alarm event"),
      },
    },
    async ({ start, end, include_events }) => {
      const e = end ?? now();
      const s = start ?? addDays(e, -13);
      if (s > e) return fail("start must be on or before end");
      const nights = await getNights(db, s, e);
      return json({ start: s, end: e, nights: nights.map((n) => formatNight(n, { includeEvents: include_events })) });
    },
  );

  registerTool(
    "correct_sleep_night",
    {
      title: "Correct a night of sleep",
      description:
        "Set the bedtime and wake time for a night, or mark that there's no night to record (not_slept). Times are wall-clock times where the user slept, like 2026-11-24T23:30. " +
        "The night is filed under the evening it started. Corrections replace the phone's version and are written back to Apple Health on the phone's next sync. Confirm the details with the user before saving.",
      inputSchema: {
        night_date: dateArg.describe("The evening the night started"),
        bedtime: z.string().optional().describe("Local time, like 2026-11-24T23:30"),
        wake: z.string().optional().describe("Local time, like 2026-11-25T07:10"),
        not_slept: z.boolean().optional().describe("True to record that there's no night here"),
      },
    },
    async (input) => {
      try {
        const night = await correctNight(db, cfg, input, clock());
        return json({ saved: true, night: formatNight(night) });
      } catch (e) {
        if (e instanceof SleepError) return fail(e.message);
        throw e;
      }
    },
  );

  registerTool(
    "archive_goal",
    {
      title: "Archive a goal",
      description: "Stop tracking a goal (it is kept in history, not deleted). Confirm with the user first.",
      inputSchema: { goal_id: z.number().int() },
    },
    async ({ goal_id }) => ((await archiveGoal(db, goal_id)) ? json({ archived: true, goal_id }) : fail(`No goal with id ${goal_id}`)),
  );

  return server;
}

