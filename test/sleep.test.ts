import { describe, expect, it } from "vitest";
import { type SleepSample, type SleepStage, groupNights } from "../src/sleep.js";
import { setup } from "./helpers.js";

const NY = "America/New_York"; // UTC-5 in November

// A sample from local wall-clock times in New York, like "11-23 22:30".
let n = 0;
const sample = (stage: SleepStage, from: string, to: string, source = "Shortcuts", offset = "-05:00"): SleepSample => ({
  id: `s${++n}`,
  stage,
  start: `2026-${from.replace(" ", "T")}:00${offset}`,
  end: `2026-${to.replace(" ", "T")}:00${offset}`,
  source,
});

describe("grouping sleep samples into nights", () => {
  it("In Bed only (charger Shortcuts, no watch): time in bed, no time asleep, filed under the morning", () => {
    const { nights, naps } = groupNights([sample("in_bed", "11-23 22:30", "11-24 06:45")], NY);
    expect(naps).toEqual([]);
    expect(nights).toHaveLength(1);
    expect(nights[0]).toMatchObject({ date: "2026-11-24", in_bed_minutes: 495, asleep_minutes: null, stages: null });
    expect(nights[0]!.bedtime).toBe("2026-11-24T03:30:00.000Z");
    expect(nights[0]!.wake).toBe("2026-11-24T11:45:00.000Z");
  });

  it("sleep stages only (a watch): time asleep and stages, no time in bed", () => {
    const watch = [
      sample("asleep_core", "11-23 23:00", "11-24 01:00", "Watch"),
      sample("asleep_deep", "11-24 01:00", "11-24 02:00", "Watch"),
      sample("awake", "11-24 02:00", "11-24 02:15", "Watch"),
      sample("asleep_rem", "11-24 02:15", "11-24 03:45", "Watch"),
      sample("asleep_core", "11-24 03:45", "11-24 06:30", "Watch"),
    ];
    const [night] = groupNights(watch, NY).nights;
    expect(night).toMatchObject({
      date: "2026-11-24",
      in_bed_minutes: null,
      asleep_minutes: 435, // awake time isn't sleep
      stages: { core: 285, deep: 60, rem: 90, unspecified: 0, awake: 15 },
    });
  });

  it("mixed: In Bed from Shortcuts and stages from a watch make one night with both", () => {
    const { nights } = groupNights(
      [
        sample("in_bed", "11-23 22:30", "11-24 07:00"),
        sample("asleep_core", "11-23 23:00", "11-24 03:00", "Watch"),
        sample("asleep_rem", "11-24 03:00", "11-24 06:30", "Watch"),
      ],
      NY,
    );
    expect(nights).toHaveLength(1);
    expect(nights[0]).toMatchObject({ date: "2026-11-24", in_bed_minutes: 510, asleep_minutes: 450 });
  });

  it("two devices recording the same night: the one with more sleep wins, not the sum", () => {
    const [night] = groupNights(
      [sample("asleep_unspecified", "11-23 23:00", "11-24 06:00", "Phone"), sample("asleep_core", "11-23 23:00", "11-24 06:30", "Watch")],
      NY,
    ).nights;
    expect(night!.asleep_minutes).toBe(450);
  });

  it("a nap is listed on its own and doesn't change the night", () => {
    const { nights, naps } = groupNights([sample("in_bed", "11-23 22:30", "11-24 06:30"), sample("in_bed", "11-24 14:00", "11-24 14:40")], NY);
    expect(nights.map((x) => [x.date, x.in_bed_minutes])).toEqual([["2026-11-24", 480]]);
    expect(naps).toEqual([{ date: "2026-11-24", start: "2026-11-24T19:00:00.000Z", end: "2026-11-24T19:40:00.000Z", minutes: 40 }]);
  });

  it("a split night (up for 90 minutes) is one night with two sessions, and the gap isn't time in bed", () => {
    const [night, ...rest] = groupNights([sample("in_bed", "11-23 22:00", "11-24 00:30"), sample("in_bed", "11-24 02:00", "11-24 07:00")], NY).nights;
    expect(rest).toEqual([]);
    expect(night).toMatchObject({ date: "2026-11-24", in_bed_minutes: 450 });
    expect(night!.sessions).toHaveLength(2);
  });

  it("a Shortcut that ran twice counts the overlap once", () => {
    const [night] = groupNights([sample("in_bed", "11-23 22:30", "11-24 06:30"), sample("in_bed", "11-23 22:31", "11-24 06:30")], NY).nights;
    expect(night!.in_bed_minutes).toBe(480);
  });

  it("files nights by the morning in the user's time zone, not UTC", () => {
    // Tokyo: waking at 7 AM on the 24th is still the 23rd in UTC.
    const tokyo = [sample("in_bed", "11-23 23:00", "11-24 07:00", "Shortcuts", "+09:00")];
    const [night] = groupNights(tokyo, "Asia/Tokyo").nights;
    expect(night!.wake).toBe("2026-11-23T22:00:00.000Z");
    expect(night!.date).toBe("2026-11-24");

    // New York: going to bed at 8 PM is already the next day in UTC; it's still one night.
    const early = [sample("in_bed", "11-23 20:00", "11-24 04:30")];
    expect(groupNights(early, NY).nights.map((x) => x.date)).toEqual(["2026-11-24"]);
  });

  it("6 PM is the cutoff between one morning and the next", () => {
    const { nights } = groupNights(
      [
        sample("asleep_core", "11-24 09:00", "11-24 17:59", "Night shift"), // starts before 10 AM: not a nap
        sample("in_bed", "11-24 21:00", "11-24 23:30"), // ends late in the evening: next morning's night
      ],
      NY,
    );
    expect(nights.map((x) => x.date)).toEqual(["2026-11-24", "2026-11-25"]);
  });

  it("6 PM is the earliest bedtime: a session starting at 5:59 PM is a nap, at 6 PM a night", () => {
    const nap = groupNights([sample("in_bed", "11-24 17:59", "11-24 19:00")], NY);
    expect(nap.nights).toEqual([]);
    expect(nap.naps.map((x) => x.date)).toEqual(["2026-11-24"]);

    const night = groupNights([sample("in_bed", "11-24 18:00", "11-25 06:00")], NY);
    expect(night.naps).toEqual([]);
    expect(night.nights.map((x) => x.date)).toEqual(["2026-11-25"]);
  });
});

describe("sleep through upload and MCP", () => {
  const nights = [
    { id: "a", stage: "in_bed", start: "2026-11-22T03:40:00Z", end: "2026-11-22T10:55:00Z", source: "Shortcuts" }, // Nov 21 10:40 PM -> Nov 22 5:55 AM
    { id: "b", stage: "in_bed", start: "2026-11-23T04:00:00Z", end: "2026-11-23T11:00:00Z", source: "Shortcuts" }, // 11 PM -> 6 AM
    { id: "c", stage: "in_bed", start: "2026-11-23T19:00:00Z", end: "2026-11-23T20:00:00Z", source: "Shortcuts" }, // 2 PM nap
  ];

  it("uploads are idempotent: resending, editing and deleting samples by id", async () => {
    const { upload, call } = await setup();
    const first = await (await upload({ sleep_samples: nights })).json();
    expect(first).toMatchObject({ ok: true, sleep_saved: 3, sleep_deleted: 0 });
    await upload({ sleep_samples: nights }); // the phone sending the same samples again
    let out = await call("get_sleep_nights", { start: "2026-11-20", end: "2026-11-25" });
    expect(out.nights.map((x: { date: string }) => x.date)).toEqual(["2026-11-22", "2026-11-23"]);

    await upload({ sleep_samples: [{ ...nights[1], end: "2026-11-23T12:00:00Z" }], deleted_sleep_ids: ["a"] });
    out = await call("get_sleep_nights", { start: "2026-11-20", end: "2026-11-25" });
    expect(out.nights).toHaveLength(1);
    expect(out.nights[0].time_in_bed_hours).toBe(8);
  });

  it("refuses an unknown sleep stage", async () => {
    const { upload } = await setup();
    const res = await upload({ sleep_samples: [{ ...nights[0], stage: "dreaming" }] });
    expect(res.status).toBe(400);
  });

  it("get_sleep_nights gives local times, which figure each night has, averages and naps", async () => {
    const { upload, call } = await setup();
    await upload({ sleep_samples: nights });
    const out = await call("get_sleep_nights", { start: "2026-11-20", end: "2026-11-25" });
    expect(out).toMatchObject({ start: "2026-11-20", end: "2026-11-25", timezone: "America/New_York", nights_recorded: 2 });
    expect(out.nights[0]).toEqual({
      date: "2026-11-22",
      weekday: "Sunday",
      bedtime: "2026-11-21 22:40",
      wake: "2026-11-22 05:55",
      measured: "in_bed",
      time_in_bed_hours: 7.25,
      time_asleep_hours: null,
    });
    expect(out.average).toEqual({ time_in_bed_hours: 7.13, time_asleep_hours: null, best_available_hours: 7.13 });
    expect(out.naps).toEqual([{ date: "2026-11-23", start: "2026-11-23 14:00", end: "2026-11-23 15:00", minutes: 60 }]);
  });

  it("get_sleep_nights defaults to the last two weeks and says so when there's nothing", async () => {
    const { call } = await setup();
    const out = await call("get_sleep_nights");
    expect(out).toMatchObject({ start: "2026-11-12", end: "2026-11-25", nights_recorded: 0, nights: [], naps: [] });
    expect(out.average.best_available_hours).toBeNull();
  });
});
