import { beforeAll, describe, expect, it } from "vitest";
import { seed } from "../src/seed.js";
import { MCP_TOKEN, NOW, config, setup } from "./helpers.js";

describe("MCP tools with 90 days of fake data", () => {
  let call: Awaited<ReturnType<typeof setup>>["call"];
  let client: Awaited<ReturnType<typeof setup>>["client"];

  beforeAll(async () => {
    const s = await setup();
    await seed(s.db, config, NOW);
    call = s.call;
    client = s.client;
  });

  it("requires the MCP key", async () => {
    const { app } = await setup();
    const res = await app.request("/api/mcp", { method: "POST", body: "{}", headers: { "content-type": "application/json" } });
    expect(res.status).toBe(401);
  });

  it("answers the listening GET stream with 405 straight away instead of holding it open", async () => {
    const { app } = await setup();
    const res = await app.request("/api/mcp", { headers: { authorization: `Bearer ${MCP_TOKEN}`, accept: "text/event-stream" } });
    expect(res.status).toBe(405);
    expect(res.headers.get("allow")).toBe("POST");
    expect((await app.request("/api/mcp")).status).toBe(401); // still needs the key
  });

  it("prompts for goals only while none are saved, and says it's a data source", async () => {
    const empty = await setup();
    expect(empty.client.getInstructions()).toMatch(/data source/);
    expect(empty.client.getInstructions()).toMatch(/no goals/);
    expect((await empty.call("get_overview")).goals_hint).toMatch(/No goals saved yet/);

    await empty.call("set_goal", { name: "Daily steps", metric: "steps", aggregation: "total", period: "day", direction: "at_least", target: 8000 });
    expect((await empty.call("get_overview")).goals_hint).toBeUndefined();
    expect((await call("get_overview")).goals_hint).toBeUndefined(); // the seeded data has goals
  });

  it("lists the tools Grok Bot can use", async () => {
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual(
      ["archive_goal", "correct_sleep_night", "get_day", "get_goal_progress", "get_metric_trend", "get_overview", "get_period_summary", "get_sleep_nights", "list_workouts", "set_goal"].sort(),
    );
  });

  it("get_overview lists the server's version and every tool, so an agent can spot a stale tool list", async () => {
    const { tools } = await client.listTools();
    const o = await call("get_overview");
    expect(o.server.version).toBe("dev"); // the Git commit on Vercel
    expect([...o.server.tools].sort()).toEqual(tools.map((t) => t.name).sort());
    expect(o.server.note).toMatch(/out of date/);
  });

  it("checks metric and category names on the server, not in the tool definitions", async () => {
    // No fixed list in the definitions: an agent's saved copy can't block a newly added metric.
    const { tools } = await client.listTools();
    const props = (name: string) => tools.find((t) => t.name === name)!.inputSchema.properties as Record<string, { enum?: unknown }>;
    expect(props("get_metric_trend").metric!.enum).toBeUndefined();
    expect(props("set_goal").metric!.enum).toBeUndefined();
    expect(props("set_goal").category!.enum).toBeUndefined();
    expect(props("list_workouts").category!.enum).toBeUndefined();

    // A wrong name still gets refused, with the valid names to pick from.
    const bad = await call("get_metric_trend", { metric: "nap_time" });
    expect(bad.error).toMatch(/Unknown metric "nap_time"/);
    expect(bad.error).toMatch(/time_in_bed/);
    expect((await call("list_workouts", { category: "yoga" })).error).toMatch(/Unknown workout category "yoga"/);
    expect((await call("set_goal", { metric: "nap_time", period: "day", direction: "at_least", target: 1 })).error).toMatch(/Unknown metric/);

    // And the right ones work.
    expect((await call("get_metric_trend", { metric: "time_in_bed", days: 7 })).metric).toBe("time_in_bed");
    expect((await call("list_workouts", { category: "run" })).workouts.length).toBeGreaterThan(0);
  });

  it("get_overview knows today's date in the user's time zone", async () => {
    const o = await call("get_overview");
    expect(o.today).toBe("2026-11-25");
    expect(o.weekday).toBe("Wednesday");
    expect(o.sync.days_with_data).toBe(90);
    expect(o.goals).toHaveLength(7);
  });

  it("get_day shows metrics in imperial units and workouts", async () => {
    const d = await call("get_day", { date: "2026-11-23" }); // a Monday = run day
    expect(d.metrics.steps.value).toBeGreaterThan(1000);
    expect(d.workouts.some((w: { category: string }) => w.category === "run")).toBe(true);
    expect(d.metrics.sleep.unit).toBe("hours");
    expect(d.metrics.sleep.value).toBeGreaterThan(5);
    expect(d.metrics.sleep.value).toBeLessThan(10);
    expect(d.daily_goals.map((g: { name: string }) => g.name)).toContain("steps: at least 10000 steps per day");
  });

  it("get_period_summary compares last week with the week before", async () => {
    const s = await call("get_period_summary", { range: "last_week" });
    expect(s).toMatchObject({ start: "2026-11-16", end: "2026-11-22", days: 7 });
    expect(s.previous_period).toEqual({ start: "2026-11-09", end: "2026-11-15" });
    expect(s.metrics.steps.total).toBeGreaterThan(s.metrics.steps.daily_average);
    expect(s.workouts.by_category.run.count).toBeGreaterThan(0);
    expect(s.workouts.by_category.run.avg_pace).toMatch(/^\d+:\d\d \/mi$/);
    expect(s.changes_vs_previous.metrics.weight.compared).toBe("latest");
    expect(s.metrics.weight.unit).toBe("lb");
    expect(s.metrics.weight.latest.value).toBeGreaterThan(160);
    expect(s.metrics.weight.latest.value).toBeLessThan(200);
  });

  it("get_metric_trend shows weight going down", async () => {
    const t = await call("get_metric_trend", { metric: "weight", days: 60 });
    expect(t.series).toHaveLength(60);
    expect(t.change_per_week).toBeLessThan(0);
  });

  it("list_workouts filters by category", async () => {
    const w = await call("list_workouts", { category: "strength" });
    expect(w.workouts.length).toBeGreaterThan(5);
    expect(w.workouts.every((x: { category: string }) => x.category === "strength")).toBe(true);
    expect(w.workouts[0].date >= w.workouts[1].date).toBe(true); // newest first
  });

  it("get_goal_progress reports every goal", async () => {
    const p = await call("get_goal_progress");
    expect(p.goals).toHaveLength(7);
    const runs = p.goals.find((g: { name: string }) => g.name.startsWith("run workouts"));
    expect(runs.current.period_start).toBe("2026-11-23");
    expect(runs.history).toHaveLength(4);
    expect(runs.hit_rate).toMatch(/^\d\/4$/);
    const weight = p.goals.find((g: { metric: string }) => g.metric === "weight");
    expect(weight).toMatchObject({ period: "deadline", target: 180, unit: "lb" });
    expect(weight.recent_change_per_week).toBeLessThan(0);
  });

  it("set_goal creates, updates and archive_goal removes", async () => {
    const created = await call("set_goal", { metric: "workout_distance", category: "run", period: "week", direction: "at_least", target: 15 });
    expect(created.goal).toMatchObject({ target: 15, unit: "mi", name: "run distance: at least 15 mi per week" });
    const id = created.goal.id;

    const updated = await call("set_goal", { id, name: "Run 20 miles a week", metric: "workout_distance", category: "run", period: "week", direction: "at_least", target: 20 });
    expect(updated.goal).toMatchObject({ id, target: 20, name: "Run 20 miles a week" });

    expect(await call("archive_goal", { goal_id: id })).toEqual({ archived: true, goal_id: id });
    const ids = (await call("get_overview")).goals.map((g: { id: number }) => g.id);
    expect(ids).not.toContain(id);
  });

  it("set_goal explains bad requests instead of crashing", async () => {
    const r = await call("set_goal", { metric: "weight", period: "deadline", direction: "at_most", target: 170 });
    expect(r.error).toContain("deadline");
  });
});
