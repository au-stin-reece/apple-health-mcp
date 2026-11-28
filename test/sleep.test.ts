import { describe, expect, it } from "vitest";
import { nightDate, zonedToInstant } from "../src/dates.js";
import { INGEST_TOKEN, setup } from "./helpers.js";

// NOW in helpers is Wednesday 2026-11-25 10:00 in New York.
const night = (over: Record<string, unknown> = {}) => ({
  night_date: "2026-11-24",
  status: "logged",
  time_zone: "America/New_York",
  bedtime: "2026-11-25T04:10:00Z", // 11:10 PM New York
  wake: "2026-11-25T12:05:00Z", // 7:05 AM
  ended_by: "alarm",
  segments: [
    { start: "2026-11-25T04:10:00Z", end: "2026-11-25T07:30:00Z" },
    { start: "2026-11-25T07:55:00Z", end: "2026-11-25T12:05:00Z" },
  ],
  events: [
    { at: "2026-11-25T04:10:00Z", kind: "dock" },
    { at: "2026-11-25T07:30:00Z", kind: "undock" },
    { at: "2026-11-25T07:55:00Z", kind: "dock" },
    { at: "2026-11-25T12:05:00Z", kind: "alarm" },
  ],
  pickups_count: 1,
  pickups_minutes: 25,
  city: "Testville",
  latitude: 12.345678,
  longitude: -98.765432,
  ...over,
});

async function sleepSetup() {
  const s = await setup();
  const req = (path: string, init: { method?: string; body?: unknown } = {}) =>
    s.app.request(path, {
      method: init.method ?? "GET",
      headers: { "content-type": "application/json", authorization: `Bearer ${INGEST_TOKEN}` },
      ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
    });
  const uploadNights = async (nights: unknown[]) => (await req("/api/sleep", { method: "POST", body: { nights } })).json();
  return { ...s, req, uploadNights };
}

describe("dates for sleep", () => {
  it("files a night under the evening it started", () => {
    expect(nightDate(new Date("2026-11-25T04:10:00Z"), "America/New_York")).toBe("2026-11-24"); // 11:10 PM Tue
    expect(nightDate(new Date("2026-11-25T06:30:00Z"), "America/New_York")).toBe("2026-11-24"); // 1:30 AM Wed
    expect(nightDate(new Date("2026-11-25T14:00:00Z"), "Asia/Tokyo")).toBe("2026-11-25"); // 11 PM Wed in Tokyo
  });

  it("turns local wall-clock times into instants, across daylight saving", () => {
    expect(zonedToInstant("2026-11-24T23:30", "America/New_York").toISOString()).toBe("2026-11-25T04:30:00.000Z");
    expect(zonedToInstant("2026-07-04T23:30", "America/New_York").toISOString()).toBe("2026-07-05T03:30:00.000Z");
    expect(zonedToInstant("2026-11-24T23:30", "Asia/Tokyo").toISOString()).toBe("2026-11-24T14:30:00.000Z");
  });
});

describe("sleep nights", () => {
  it("needs the upload key", async () => {
    const { app } = await sleepSetup();
    expect((await app.request("/api/sleep", { method: "POST", body: "{}" })).status).toBe(401);
  });

  it("stores a night, keeps local times, and fills time_in_bed for that evening", async () => {
    const { uploadNights, call } = await sleepSetup();
    expect(await uploadNights([night()])).toEqual({ ok: true, nights_saved: 1 });

    const { nights } = await call("get_sleep_nights", { start: "2026-11-20", end: "2026-11-25", include_events: true });
    expect(nights).toHaveLength(1);
    const n = nights[0];
    expect(n.bedtime).toEqual({ local: "2026-11-24 23:10", clock: "11:10 PM" });
    expect(n.wake.clock).toBe("7:05 AM");
    expect(n.time_in_bed_hours).toBe(7.5);
    expect(n.awake_gaps).toEqual([{ start: "2026-11-25 02:30", end: "2026-11-25 02:55", minutes: 25 }]);
    expect(n.night_pickups).toEqual({ count: 1, minutes: 25 });
    expect(n.city).toBe("Testville");
    expect(n.events).toHaveLength(4);

    const day = await call("get_day", { date: "2026-11-24" });
    expect(day.metrics.time_in_bed).toEqual({ value: 7.5, unit: "hours" });
    expect(day.sleep_night.status).toBe("logged");
    expect((await call("get_overview")).sleep.last_night.night_date).toBe("2026-11-24");
  });

  it("rounds location to about a kilometre", async () => {
    const { uploadNights, db } = await sleepSetup();
    await uploadNights([night()]);
    const [row] = await db.query<{ latitude: number; longitude: number }>(`SELECT latitude, longitude FROM sleep_nights`);
    expect([Number(row!.latitude), Number(row!.longitude)]).toEqual([12.35, -98.77]);
  });

  it("a guess never replaces a logged night, but a logged night replaces a guess", async () => {
    const { uploadNights, call } = await sleepSetup();
    const guess = { night_date: "2026-11-23", status: "guessed", time_zone: "America/New_York", guess: { bedtime: "2026-11-24T04:40:00Z", wake: "2026-11-24T12:10:00Z" } };
    await uploadNights([guess]);
    let overview = await call("get_overview");
    expect(overview.sleep.follow_up.map((n: { night_date: string }) => n.night_date)).toEqual(["2026-11-23"]);
    expect(overview.sleep.follow_up[0].motion_guess.bedtime.clock).toBe("11:40 PM");
    expect(overview.sleep_hint).toMatch(/correct_sleep_night/);

    await uploadNights([night({ night_date: "2026-11-23", bedtime: "2026-11-24T04:00:00Z", wake: "2026-11-24T12:00:00Z", segments: [{ start: "2026-11-24T04:00:00Z", end: "2026-11-24T12:00:00Z" }] })]);
    await uploadNights([guess]);
    overview = await call("get_overview");
    expect(overview.sleep.follow_up).toEqual([]);
    expect(overview.sleep_hint).toBeUndefined();
    expect((await call("get_sleep_nights", { start: "2026-11-23", end: "2026-11-23" })).nights[0].status).toBe("logged");
  });

  it("agent corrections win: the phone gets them to rewrite Health, and can't overwrite them", async () => {
    const { uploadNights, call, req } = await sleepSetup();
    await uploadNights([night()]);
    expect((await (await req("/api/sleep/pending")).json()).nights).toEqual([]);

    const res = await call("correct_sleep_night", { night_date: "2026-11-24", bedtime: "2026-11-24T23:40", wake: "2026-11-25T07:00" });
    expect(res.saved).toBe(true);
    expect(res.night.time_in_bed_hours).toBe(7.33);
    expect(res.night.source).toBe("agent");

    const pending = (await (await req("/api/sleep/pending")).json()).nights;
    expect(pending).toHaveLength(1);
    expect(pending[0]).toMatchObject({ night_date: "2026-11-24", status: "logged", segments: [{ start: "2026-11-25T04:40:00.000Z", end: "2026-11-25T12:00:00.000Z" }] });

    // The phone re-sends its own version: the server keeps the correction.
    expect(await uploadNights([night()])).toEqual({ ok: true, nights_saved: 0, kept_server_version: ["2026-11-24"] });
    expect((await call("get_day", { date: "2026-11-24" })).metrics.time_in_bed.value).toBe(7.33);

    await req("/api/sleep/applied", { method: "POST", body: { night_date: "2026-11-24", revision: pending[0].revision } });
    expect((await (await req("/api/sleep/pending")).json()).nights).toEqual([]);
  });

  it("marking a night as not slept removes its time in bed", async () => {
    const { uploadNights, call, req } = await sleepSetup();
    await uploadNights([night()]);
    const res = await call("correct_sleep_night", { night_date: "2026-11-24", not_slept: true });
    expect(res.night.status).toBe("skipped");
    expect((await call("get_day", { date: "2026-11-24" })).metrics.time_in_bed).toBeUndefined();
    expect((await (await req("/api/sleep/pending")).json()).nights[0]).toMatchObject({ status: "skipped", segments: [] });
  });

  it("rejects corrections that don't add up", async () => {
    const { call } = await sleepSetup();
    expect((await call("correct_sleep_night", { night_date: "2026-11-24", bedtime: "2026-11-25T23:00", wake: "2026-11-26T07:00" })).error).toMatch(/belongs to the night of 2026-11-25/);
    expect((await call("correct_sleep_night", { night_date: "2026-11-24", bedtime: "2026-11-24T23:00", wake: "2026-11-24T22:00" })).error).toMatch(/after bedtime/);
    expect((await call("correct_sleep_night", { night_date: "2026-11-24", bedtime: "2026-11-24T23:00" })).error).toMatch(/both/);
  });

  it("shows a night in the time zone it happened in", async () => {
    const { uploadNights, call } = await sleepSetup();
    await uploadNights([
      night({
        night_date: "2026-11-20",
        time_zone: "Asia/Tokyo",
        bedtime: "2026-11-20T14:30:00Z",
        wake: "2026-11-20T22:00:00Z",
        segments: [{ start: "2026-11-20T14:30:00Z", end: "2026-11-20T22:00:00Z" }],
      }),
    ]);
    const n = (await call("get_sleep_nights", { start: "2026-11-20", end: "2026-11-20" })).nights[0];
    expect(n.bedtime.clock).toBe("11:30 PM");
    expect(n.time_zone).toBe("Asia/Tokyo");
  });

  it("the phone can't upload time_in_bed itself, and can re-file a metric's history", async () => {
    const { upload, call, uploadNights } = await sleepSetup();
    await uploadNights([night()]);
    const res = await (await upload({ daily: [{ date: "2026-11-24", metric: "time_in_bed", value: 1 }, { date: "2026-11-22", metric: "sleep", value: 400 }] })).json();
    expect(res.ignored_metrics).toEqual(["time_in_bed"]);
    expect((await call("get_day", { date: "2026-11-24" })).metrics.time_in_bed.value).toBe(7.5);

    // Re-filing: sleep moves from the 22nd to the 21st; time_in_bed is left alone.
    await upload({ daily: [{ date: "2026-11-21", metric: "sleep", value: 400 }], replace: { metrics: ["sleep", "time_in_bed"], start: "2026-11-01", end: "2026-11-24" } });
    expect((await call("get_day", { date: "2026-11-22" })).metrics.sleep).toBeUndefined();
    expect((await call("get_day", { date: "2026-11-21" })).metrics.sleep.value).toBeCloseTo(6.67);
    expect((await call("get_day", { date: "2026-11-24" })).metrics.time_in_bed.value).toBe(7.5);
  });

  it("rejects malformed uploads", async () => {
    const { req } = await sleepSetup();
    const res = await req("/api/sleep", { method: "POST", body: { nights: [night({ time_zone: "Not/AZone" })] } });
    expect(res.status).toBe(400);
  });
});
