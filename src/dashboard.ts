// The progress dashboard, at /dashboard. Off unless DASHBOARD_PASSCODE is set.
//
//   GET  /dashboard?range=30d|90d|all  -> the dashboard, or the passcode screen
//   POST /dashboard/login              -> check the passcode, set the cookie
//   POST /dashboard/logout             -> clear the cookie
//   GET  /dashboard/manifest.webmanifest, /dashboard/icon-*.png -> "Add to Home Screen"
//
// The page has no JavaScript and never sees the ingest or MCP keys.

import type { Context, Hono } from "hono";
import type { Config } from "./config.js";
import type { Db } from "./db.js";
import { addDays, eachDay, periodBounds, today } from "./dates.js";
import { type DashboardOptions, clientIp, endSession, hasSession, startSession, tryPasscode } from "./dashboard-auth.js";
import { type Series, classifyPace, compareWeeks, measureOf, nightlyHours, rollingAverage, sleepWeeks, weeklyRatePct, windowAverage, weeklyWorkouts } from "./dashboard-stats.js";
import { type ChartSeries, type DashboardModel, RANGES, type Range, dashboardPage, lockPage, notEnabledPage } from "./dashboard-view.js";
import { ICON_180, ICON_512 } from "./dashboard-icons.js";
import { displayUnit, getMetric, toDisplay } from "./metrics.js";
import { firstNightDate, getNights, nightMinutes } from "./sleep.js";
import { getDaily, getWorkouts, syncStatus } from "./store.js";

const WEEKS = 8;

export async function loadDashboard(db: Db, cfg: Config, opts: DashboardOptions, range: Range, now: Date): Promise<DashboardModel> {
  const end = today(cfg.timezone, now);
  const status = await syncStatus(db);
  const firsts = range === "all" ? [status.first_day_with_data, await firstNightDate(db, cfg.timezone)].filter((d) => d !== null) : [];
  const start = range === "all" ? (firsts.sort()[0] ?? end) : addDays(end, range === "30d" ? -29 : -89);
  // Two weeks back for the weekly comparison, plus 6 days before the chart for its first average.
  const from = addDays(start < addDays(end, -14) ? start : addDays(end, -14), -6);
  const [daily, workouts, { nights }] = await Promise.all([
    getDaily(db, from, end, ["weight", "body_fat_percentage", "steps"]),
    getWorkouts(db, addDays(periodBounds("week", end).start, -7 * (WEEKS - 1)), end, cfg.timezone),
    getNights(db, from, end, cfg.timezone),
  ]);

  const weightDef = getMetric("weight")!;
  const fatDef = getMetric("body_fat_percentage")!;
  const show = (v: number | null, key: "weight" | "body_fat_percentage") =>
    v === null ? null : toDisplay(key === "weight" ? weightDef : fatDef, v, cfg.units);
  const chart = (values: Series, key: "weight" | "body_fat_percentage"): ChartSeries => {
    const days = eachDay(start, end);
    return {
      start,
      end,
      points: days.flatMap((date) => (values.has(date) ? [{ date, value: show(values.get(date)!, key)! }] : [])),
      average: days.map((date) => ({ date, value: show(rollingAverage(values, date), key) })),
    };
  };

  const weight = daily.get("weight") ?? new Map();
  const fat = daily.get("body_fat_percentage") ?? new Map();
  const weightWeeks = compareWeeks(weight, end);
  // Scales often log body fat less often than weight, so 2 readings make a week.
  const fatWeeks = compareWeeks(fat, end, 2);
  const ratePct = weeklyRatePct(weight, end);
  // Today's steps are still counting, so steps use the 7 full days before today.
  const stepWeeks = compareWeeks(daily.get("steps") ?? new Map(), addDays(end, -1));

  return {
    range,
    units: { weight: displayUnit(weightDef, cfg.units) },
    lastSync: status.last_sync_at ? formatInstant(new Date(status.last_sync_at), cfg.timezone, now) : null,
    weight: {
      chart: chart(weight, "weight"),
      thisWeek: show(weightWeeks.thisWeek, "weight"),
      lastWeek: show(weightWeeks.lastWeek, "weight"),
      ratePct,
      pace: classifyPace(ratePct, opts.target),
    },
    bodyFat: { chart: chart(fat, "body_fat_percentage"), thisWeek: show(fatWeeks.thisWeek, "body_fat_percentage"), lastWeek: show(fatWeeks.lastWeek, "body_fat_percentage") },
    steps: {
      thisWeek: stepWeeks.thisWeek === null ? null : Math.round(stepWeeks.thisWeek),
      lastWeek: stepWeeks.lastWeek === null ? null : Math.round(stepWeeks.lastWeek),
    },
    sleep: (() => {
      const shown = nights.filter((n) => n.date >= start);
      const hours = nightlyHours(nights);
      const week = sleepWeeks(nights, end);
      return {
        ...week,
        chart: {
          start,
          end,
          nights: shown.map((n) => ({ date: n.date, hours: nightMinutes(n).minutes / 60, measure: nightMinutes(n).measure })),
          // Needs 3 nights in the 7 to draw, so one stray night doesn't make a trend.
          average: eachDay(start, end).map((date) => ({ date, value: windowAverage(hours, addDays(date, -6), date, 3) })),
          measure: measureOf(shown),
        },
      };
    })(),
    weeks: weeklyWorkouts(workouts, end, WEEKS),
    target: opts.target,
    hasAnyData: status.days_with_data > 0 || status.workouts_stored > 0 || status.sleep_samples_stored > 0,
    hasAnySleep: status.sleep_samples_stored > 0,
  };
}

// "today at 9:41 AM", "yesterday at 7:02 PM", or "Nov 3 at 8:15 AM", in the user's time zone.
function formatInstant(instant: Date, timezone: string, now: Date): string {
  const time = instant.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit", timeZone: timezone });
  const day = today(timezone, instant);
  const nowDay = today(timezone, now);
  const label =
    day === nowDay
      ? "today"
      : day === addDays(nowDay, -1)
        ? "yesterday"
        : instant.toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: timezone });
  return `${label} at ${time}`;
}

const HEADERS = {
  "Cache-Control": "no-store",
  "Content-Security-Policy":
    "default-src 'none'; style-src 'unsafe-inline'; img-src 'self'; manifest-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'",
  "Referrer-Policy": "no-referrer",
  "X-Content-Type-Options": "nosniff",
};

export function mountDashboard(
  app: Hono,
  { getDb, config, dashboard: opts, clock }: { getDb: () => Promise<Db>; config: Config; dashboard?: DashboardOptions; clock?: () => Date },
): void {
  const now = () => clock?.() ?? new Date();
  const enabled = !!opts?.passcode;
  const send = (c: Context, body: Promise<string> | string, status: 200 | 401 | 404 | 429 = 200) => {
    for (const [k, v] of Object.entries(HEADERS)) c.header(k, v);
    return c.html(body, status);
  };

  app.use("/dashboard", async (c, next) => (enabled ? next() : send(c, notEnabledPage(), 404)));
  app.use("/dashboard/*", async (c, next) => (enabled ? next() : send(c, notEnabledPage(), 404)));

  app.get("/dashboard", async (c) => {
    if (!(await hasSession(c, opts!, now()))) return send(c, lockPage(), 401);
    const asked = c.req.query("range");
    const range: Range = RANGES.includes(asked as Range) ? (asked as Range) : "90d";
    return send(c, dashboardPage(await loadDashboard(await getDb(), config, opts!, range, now())));
  });

  app.post("/dashboard/login", async (c) => {
    const form = await c.req.parseBody().catch(() => ({}) as Record<string, unknown>);
    const given = typeof form.passcode === "string" ? form.passcode.trim() : "";
    const result = await tryPasscode(await getDb(), opts!, given, clientIp(c), now());
    if (result === "locked") return send(c, lockPage("Too many wrong passcodes. Wait 15 minutes, then try again."), 429);
    if (result === "wrong") return send(c, lockPage("That passcode isn't right. Try again."), 401);
    await startSession(c, opts!, now());
    return c.redirect("/dashboard", 303);
  });

  app.post("/dashboard/logout", (c) => {
    endSession(c);
    return c.redirect("/dashboard", 303);
  });

  app.get("/dashboard/manifest.webmanifest", (c) =>
    c.json(
      {
        name: "HealthBridge",
        short_name: "Health",
        start_url: "/dashboard",
        scope: "/dashboard",
        display: "standalone",
        background_color: "#f2f4f3",
        theme_color: "#f2f4f3",
        icons: [
          { src: "/dashboard/icon-180.png", sizes: "180x180", type: "image/png" },
          { src: "/dashboard/icon-512.png", sizes: "512x512", type: "image/png", purpose: "any maskable" },
        ],
      },
      200,
      { "Content-Type": "application/manifest+json" },
    ),
  );

  const icon = (base64: string) => (c: Context) =>
    c.body(Buffer.from(base64, "base64"), 200, { "Content-Type": "image/png", "Cache-Control": "public, max-age=86400" });
  app.get("/dashboard/icon-180.png", icon(ICON_180));
  app.get("/dashboard/icon-512.png", icon(ICON_512));
}
