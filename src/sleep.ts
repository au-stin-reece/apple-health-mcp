// Sleep, from Apple Health's Sleep Analysis samples.
//
// The phone uploads each sample as Apple Health has it (In Bed, Asleep core / deep /
// REM / unspecified, Awake), keyed by its HealthKit id, so sending one twice is
// harmless. Samples come from a watch, a sleep app, or Shortcuts that log In Bed
// when the phone goes on and off its charger (see the README).
//
// Nights are worked out when they're read, from these rules:
//   - Samples less than an hour apart are one session. A longer gap starts a new
//     session (up for a while in the night), which still counts toward the same night.
//   - A session that starts between 10 AM and 6 PM is a nap. Naps are listed on
//     their own and never added to a night.
//   - Every other session belongs to the morning it ended: anything ending from
//     6 PM one day to 6 PM the next is filed under that next day, in the user's
//     time zone. Monday night to Tuesday morning is Tuesday.
//   - Time in bed is the In Bed samples merged, so overlapping copies count once.
//   - Time asleep is the asleep stages. If several apps or devices recorded the
//     same night, the one with the most sleep wins instead of adding them up.

import type { Db } from "./db.js";
import { addDays, localDate, localDateTime, weekdayName } from "./dates.js";
import { round } from "./metrics.js";

export const SLEEP_STAGES = ["in_bed", "asleep_unspecified", "asleep_core", "asleep_deep", "asleep_rem", "awake"] as const;
export type SleepStage = (typeof SLEEP_STAGES)[number];

export interface SleepSample {
  id: string;
  stage: SleepStage;
  start: string; // ISO timestamp
  end: string;
  source?: string | null;
}

export interface Interval {
  start: string; // ISO timestamp
  end: string;
}

export interface Night {
  date: string; // the morning it ended, YYYY-MM-DD in the user's time zone
  bedtime: string; // ISO timestamp
  wake: string;
  in_bed_minutes: number | null; // null when nothing logged In Bed (a watch on its own)
  asleep_minutes: number | null; // null without asleep stages (In Bed only)
  stages: { core: number; deep: number; rem: number; unspecified: number; awake: number } | null;
  sessions: Interval[]; // more than one when the user got up for an hour or more
}

export interface Nap extends Interval {
  date: string; // the day it started
  minutes: number;
}

const HOUR = 3_600_000;
const SESSION_GAP = HOUR;
const NAP_HOURS = [10, 18]; // a session starting in [10 AM, 6 PM) is a nap
const NIGHT_SHIFT = 6 * HOUR; // ends from 6 PM to 6 PM count toward the next morning

const ms = (iso: string) => Date.parse(iso);

// Total minutes covered by the samples, counting overlaps once.
function coveredMinutes(samples: SleepSample[]): number {
  const spans = samples.map((s) => [ms(s.start), ms(s.end)] as const).sort((a, b) => a[0] - b[0]);
  let total = 0;
  let [from, to] = [-Infinity, -Infinity];
  for (const [s, e] of spans) {
    if (s > to) {
      if (to > from) total += to - from;
      [from, to] = [s, e];
    } else to = Math.max(to, e);
  }
  if (to > from) total += to - from;
  return Math.round(total / 60_000);
}

const sumMinutes = (samples: SleepSample[], stage: SleepStage) =>
  Math.round(samples.filter((s) => s.stage === stage).reduce((a, s) => a + (ms(s.end) - ms(s.start)), 0) / 60_000);

interface Session {
  start: number;
  end: number;
  samples: SleepSample[];
}

function buildNight(date: string, sessions: Session[]): Night | undefined {
  const samples = sessions.flatMap((s) => s.samples);
  const inBed = samples.filter((s) => s.stage === "in_bed");

  // Asleep stages, from whichever source recorded the most sleep.
  const bySource = new Map<string, SleepSample[]>();
  for (const s of samples) {
    if (s.stage === "in_bed") continue;
    const key = s.source ?? "";
    bySource.set(key, [...(bySource.get(key) ?? []), s]);
  }
  let best: { asleep: number; samples: SleepSample[] } | undefined;
  for (const list of bySource.values()) {
    const asleep = coveredMinutes(list.filter((s) => s.stage.startsWith("asleep")));
    if (asleep > 0 && asleep > (best?.asleep ?? 0)) best = { asleep, samples: list };
  }

  if (inBed.length === 0 && !best) return undefined; // only Awake samples: nothing to report
  return {
    date,
    bedtime: new Date(sessions[0]!.start).toISOString(),
    wake: new Date(Math.max(...sessions.map((s) => s.end))).toISOString(),
    in_bed_minutes: inBed.length ? coveredMinutes(inBed) : null,
    asleep_minutes: best?.asleep ?? null,
    stages: best
      ? {
          core: sumMinutes(best.samples, "asleep_core"),
          deep: sumMinutes(best.samples, "asleep_deep"),
          rem: sumMinutes(best.samples, "asleep_rem"),
          unspecified: sumMinutes(best.samples, "asleep_unspecified"),
          awake: sumMinutes(best.samples, "awake"),
        }
      : null,
    sessions: sessions.map((s) => ({ start: new Date(s.start).toISOString(), end: new Date(s.end).toISOString() })),
  };
}

// Groups samples into nights (oldest first) and naps, using the rules at the top of this file.
export function groupNights(samples: SleepSample[], timezone: string): { nights: Night[]; naps: Nap[] } {
  const sessions: Session[] = [];
  for (const s of [...samples].filter((s) => ms(s.end) > ms(s.start)).sort((a, b) => ms(a.start) - ms(b.start))) {
    const last = sessions.at(-1);
    if (last && ms(s.start) <= last.end + SESSION_GAP) {
      last.end = Math.max(last.end, ms(s.end));
      last.samples.push(s);
    } else sessions.push({ start: ms(s.start), end: ms(s.end), samples: [s] });
  }

  const naps: Nap[] = [];
  const byNight = new Map<string, Session[]>();
  for (const session of sessions) {
    const startLocal = localDateTime(new Date(session.start), timezone);
    const hour = Number(startLocal.slice(11, 13));
    if (hour >= NAP_HOURS[0]! && hour < NAP_HOURS[1]!) {
      naps.push({
        date: startLocal.slice(0, 10),
        start: new Date(session.start).toISOString(),
        end: new Date(session.end).toISOString(),
        minutes: Math.round((session.end - session.start) / 60_000),
      });
      continue;
    }
    const date = localDate(new Date(session.end + NIGHT_SHIFT), timezone);
    byNight.set(date, [...(byNight.get(date) ?? []), session]);
  }

  const nights = [...byNight.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .flatMap(([date, list]) => buildNight(date, list) ?? []);
  return { nights, naps };
}

// The figure to show for a night: time asleep when there are sleep stages, else time in bed.
export function nightMinutes(n: Night): { minutes: number; measure: "asleep" | "in_bed" } {
  return n.asleep_minutes !== null ? { minutes: n.asleep_minutes, measure: "asleep" } : { minutes: n.in_bed_minutes!, measure: "in_bed" };
}

// ---- Database ----

// Inserts new samples or overwrites existing ones (same HealthKit id).
export async function upsertSleepSamples(db: Db, rows: SleepSample[]): Promise<void> {
  if (rows.length === 0) return;
  const unique = [...new Map(rows.map((r) => [r.id, r])).values()];
  await db.query(
    `INSERT INTO sleep_samples (id, stage, start_at, end_at, source)
     SELECT id, stage, start, "end", source
     FROM jsonb_to_recordset($1::jsonb) AS x(id text, stage text, start timestamptz, "end" timestamptz, source text)
     ON CONFLICT (id) DO UPDATE SET
       stage = EXCLUDED.stage, start_at = EXCLUDED.start_at, end_at = EXCLUDED.end_at,
       source = EXCLUDED.source, updated_at = now()`,
    [JSON.stringify(unique)],
  );
}

export async function deleteSleepSamples(db: Db, ids: string[]): Promise<void> {
  if (ids.length === 0) return;
  await db.query(`DELETE FROM sleep_samples WHERE id IN (SELECT value FROM jsonb_array_elements_text($1::jsonb))`, [JSON.stringify(ids)]);
}

const iso = (v: unknown) => (v instanceof Date ? v : new Date(String(v))).toISOString();

// Nights filed under dates in [start, end], and naps that started on those dates.
export async function getNights(db: Db, start: string, end: string, timezone: string): Promise<{ nights: Night[]; naps: Nap[] }> {
  // A wider window in UTC, then keep the nights whose local date is in range.
  const rows = await db.query<Record<string, unknown>>(
    `SELECT id, stage, start_at, end_at, source FROM sleep_samples
     WHERE end_at >= $1::date AND start_at < $2::date ORDER BY start_at`,
    [addDays(start, -2), addDays(end, 2)],
  );
  const samples = rows.map((r): SleepSample => ({
    id: String(r.id),
    stage: r.stage as SleepStage,
    start: iso(r.start_at),
    end: iso(r.end_at),
    source: r.source == null ? null : String(r.source),
  }));
  const { nights, naps } = groupNights(samples, timezone);
  const inRange = (d: string) => d >= start && d <= end;
  return { nights: nights.filter((n) => inRange(n.date)), naps: naps.filter((n) => inRange(n.date)) };
}

// The morning of the earliest night, or null with no sleep. (A nap first can make it a day early.)
export async function firstNightDate(db: Db, timezone: string): Promise<string | null> {
  const [row] = await db.query<{ first: unknown }>(`SELECT min(end_at) AS first FROM sleep_samples`);
  return row?.first ? localDate(new Date(ms(iso(row.first)) + NIGHT_SHIFT), timezone) : null;
}

// ---- Shaping for the agent ----

const hours = (minutes: number | null) => (minutes === null ? null : round(minutes / 60, 2));

export function formatNight(n: Night, timezone: string) {
  const local = (at: string) => localDateTime(new Date(at), timezone).replace("T", " ");
  const { measure } = nightMinutes(n);
  return {
    date: n.date,
    weekday: weekdayName(n.date),
    bedtime: local(n.bedtime),
    wake: local(n.wake),
    measured: measure,
    time_in_bed_hours: hours(n.in_bed_minutes),
    time_asleep_hours: hours(n.asleep_minutes),
    ...(n.stages ? { stage_minutes: n.stages } : {}),
    ...(n.sessions.length > 1 ? { sessions: n.sessions.map((s) => ({ start: local(s.start), end: local(s.end) })) } : {}),
  };
}

export function formatNap(n: Nap, timezone: string) {
  const local = (at: string) => localDateTime(new Date(at), timezone).replace("T", " ");
  return { date: n.date, start: local(n.start), end: local(n.end), minutes: n.minutes };
}
