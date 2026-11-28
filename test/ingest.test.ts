import { describe, expect, it } from "vitest";
import { createApp } from "../src/routes.js";
import { config, memoryDb, setup } from "./helpers.js";

const run = {
  id: "w1",
  activity_type: "running",
  start: "2026-11-24T12:00:00Z",
  end: "2026-11-24T12:30:00Z",
  duration_s: 1800,
  distance_m: 5000,
  energy_kcal: 350,
};

describe("POST /api/ingest", () => {
  it("rejects requests without the right key", async () => {
    const { upload } = await setup();
    expect((await upload({ daily: [] }, "wrong-token-xxxxxxxxxxxx")).status).toBe(401);
  });

  it("GET checks the key without uploading", async () => {
    const { app } = await setup();
    const ok = await app.request("/api/ingest", { headers: { authorization: "Bearer test-ingest-token-0123456789" } });
    expect(await ok.json()).toEqual({ ok: true, timezone: "America/New_York", units: "imperial" });
    expect((await app.request("/api/ingest", { headers: { authorization: "Bearer nope-nope-nope-nope" } })).status).toBe(401);
  });

  it("accepts the right key even when pasting mangled it (long dashes, spaces, invisible characters)", async () => {
    const { app } = await setup();
    // A phone sends "–" as UTF-8 bytes, which arrive here as Latin-1 characters.
    const asSent = (s: string) => Buffer.from(s).toString("latin1");
    for (const key of [
      asSent("test–ingest—token‑0123456789"),
      "test-ingest-token-0123456789 ",
      " test-ingest-token-0123 456789",
      asSent("test-ingest-token-0123456789​"),
      "Bearer test-ingest-token-0123456789", // "Bearer" pasted in again
      asSent("“test-ingest-token-0123456789”"), // pasted with smart quotes
    ]) {
      const res = await app.request("/api/ingest", { headers: { authorization: `Bearer ${key}` } });
      expect(res.status, JSON.stringify(key)).toBe(200);
    }
    // The key with no "Bearer" in front at all.
    expect((await app.request("/api/ingest", { headers: { authorization: "test-ingest-token-0123456789" } })).status).toBe(200);
    // Still refuses a wrong key, mangled or not.
    for (const key of [asSent("test–ingest–token–9999999999"), "test ingest", "Bearer"]) {
      const res = await app.request("/api/ingest", { headers: { authorization: `Bearer ${key}` } });
      expect(res.status).toBe(401);
    }
    expect((await app.request("/api/ingest")).status).toBe(401);
  });

  it("matches a configured key that itself picked up a long dash", async () => {
    const db = await memoryDb();
    const app = createApp({ getDb: async () => db, config, ingestToken: "test–ingest-token-0123456789" });
    const res = await app.request("/api/ingest", { headers: { authorization: "Bearer test-ingest-token-0123456789" } });
    expect(res.status).toBe(200);
  });

  it("refuses everything if no key was configured", async () => {
    const db = await memoryDb();
    const app = createApp({ getDb: async () => db, config });
    const res = await app.request("/api/ingest", { method: "POST", body: "{}" });
    expect(res.status).toBe(503);
  });

  it("rejects malformed data with a helpful message", async () => {
    const { upload } = await setup();
    const res = await upload({ daily: [{ date: "yesterday", metric: "steps", value: 5 }] });
    expect(res.status).toBe(400);
    expect(JSON.stringify(await res.json())).toContain("YYYY-MM-DD");
  });

  it("saves data, overwrites re-sent days, ignores unknown metrics, and deletes workouts", async () => {
    const { upload, call } = await setup();
    const first = await upload({
      daily: [
        { date: "2026-11-24", metric: "steps", value: 4000 },
        { date: "2026-11-24", metric: "made_up_metric", value: 1 },
      ],
      workouts: [run],
    });
    expect(await first.json()).toMatchObject({ daily_saved: 1, workouts_saved: 1, ignored_metrics: ["made_up_metric"] });

    // The phone re-sends the same day later with a bigger number: the new one wins.
    await upload({ daily: [{ date: "2026-11-24", metric: "steps", value: 9000 }], workouts: [{ ...run, distance_m: 5100 }] });
    let day = await call("get_day", { date: "2026-11-24" });
    expect(day.metrics.steps).toEqual({ value: 9000, unit: "steps" });
    expect(day.workouts).toHaveLength(1);
    expect(day.workouts[0]).toMatchObject({ category: "run", distance: 3.17, distance_unit: "mi", duration_min: 30 });

    await upload({ deleted_workout_ids: ["w1"] });
    day = await call("get_day", { date: "2026-11-24" });
    expect(day.workouts).toHaveLength(0);
  });

  it("accepts HealthKit-style timestamps with fractional seconds and offsets", async () => {
    const { upload } = await setup();
    const res = await upload({ workouts: [{ ...run, start: "2026-11-24T07:00:00.123-05:00", end: "2026-11-24T07:30:00.456-05:00" }] });
    expect(res.status).toBe(200);
  });
});
