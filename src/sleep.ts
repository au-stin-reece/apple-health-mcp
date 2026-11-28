// Sleep nights from the phone's dock/alarm tracking.
//
// The phone works out each night (bedtime, wake, the in-bed segments, the raw
// dock/undock/alarm events, rough location) and uploads it here. Grok Bot can
// read nights and correct them. Corrections win over the phone: the phone asks
// for pending corrections on every sync and rewrites Apple Health to match.
//
// A night is filed under the evening it started: Friday night -> Friday.

import { z } from "zod";
import type { Config } from "./config.js";
import type { Db } from "./db.js";
import { addDays, clockTime, isDate, isTimeZone, localDateTime, nightDate, weekdayName, zonedToInstant } from "./dates.js";
import { round } from "./metrics.js";

export const NIGHT_STATUSES = ["logged", "guessed", "missing", "skipped"] as const;
export type NightStatus = (typeof NIGHT_STATUSES)[number];

export interface Segment {
  start: string; // ISO
  end: string;
}

export interface SleepEvent {
  at: string; // ISO
  kind: string; // dock, undock, alarm, ...
  note?: string;
}

export interface NightRow {
  night_date: string;
  status: NightStatus;
  source: "dock" | "agent" | "motion";
  time_zone: string;
  bedtime: string | null;
  wake: string | null;
  ended_by: string | null;
  segments: Segment[];
  events: SleepEvent[];
  pickups_count: number;
  pickups_minutes: number;
  city: string | null;
  latitude: number | null;
  longitude: number | null;
  guess: { bedtime: string; wake: string } | null;
  revision: number;
  phone_revision: number | null;
  updated_at: string;
}

// ---- Upload format (POST /api/sleep) ----

const instant = z.iso.datetime({ offset: true });
const finite = z.number().refine(Number.isFinite, "must be a finite number");

export const sleepUploadSchema = z.object({
  nights: z
    .array(
      z.object({
        night_date: z.string().refine(isDate, "must be YYYY-MM-DD"),
        status: z.enum(["logged", "guessed", "missing"]),
        time_zone: z.string().max(64).refine(isTimeZone, "must be a time zone like America/Los_Angeles"),
        bedtime: instant.nullable().optional(),
        wake: instant.nullable().optional(),
        ended_by: z.enum(["alarm", "charger"]).nullable().optional(),
        segments: z.array(z.object({ start: instant, end: instant })).max(24).default([]),
        events: z.array(z.object({ at: instant, kind: z.string().min(1).max(40), note: z.string().max(300).optional() })).max(500).default([]),
        pickups_count: z.number().int().nonnegative().default(0),
        pickups_minutes: finite.nonnegative().default(0),
        city: z.string().max(120).nullable().optional(),
        latitude: finite.min(-90).max(90).nullable().optional(),
        longitude: finite.min(-180).max(180).nullable().optional(),
        guess: z.object({ bedtime: instant, wake: instant }).nullable().optional(),
      }),
    )
    .max(400),
});

export type SleepUpload = z.infer<typeof sleepUploadSchema>;
type NightUpload = SleepUpload["nights"][number];

// ---- Reading ----

const iso = (v: unknown): string | null => (v == null ? null : (v instanceof Date ? v : new Date(String(v))).toISOString());
const parseJson = <T>(v: unknown, fallback: T): T => (v == null ? fallback : typeof v === "string" ? (JSON.parse(v) as T) : (v as T));

function toRow(r: Record<string, unknown>): NightRow {
  return {
    night_date: String(r.night_date),
    status: String(r.status) as NightStatus,
    source: String(r.source) as NightRow["source"],
    time_zone: String(r.time_zone),
    bedtime: iso(r.bedtime),
    wake: iso(r.wake),
    ended_by: r.ended_by == null ? null : String(r.ended_by),
    segments: parseJson(r.segments, []),
    events: parseJson(r.events, []),
    pickups_count: Number(r.pickups_count),
    pickups_minutes: Number(r.pickups_minutes),
    city: r.city == null ? null : String(r.city),
    latitude: r.latitude == null ? null : Number(r.latitude),
    longitude: r.longitude == null ? null : Number(r.longitude),
    guess: parseJson(r.guess, null),
    revision: Number(r.revision),
    phone_revision: r.phone_revision == null ? null : Number(r.phone_revision),
    updated_at: iso(r.updated_at)!,
  };
}

const COLUMNS = `night_date::text AS night_date, status, source, time_zone, bedtime, wake, ended_by, segments, events,
  pickups_count, pickups_minutes, city, latitude, longitude, guess, revision, phone_revision, updated_at`;

export async function getNights(db: Db, start: string, end: string): Promise<NightRow[]> {
  const rows = await db.query<Record<string, unknown>>(
    `SELECT ${COLUMNS} FROM sleep_nights WHERE night_date BETWEEN $1::date AND $2::date ORDER BY night_date`,
    [start, end],
  );
  return rows.map(toRow);
}

export async function getNight(db: Db, date: string): Promise<NightRow | undefined> {
  return (await getNights(db, date, date))[0];
}

// ---- Writing ----

const minutesBetween = (a: string, b: string) => (Date.parse(b) - Date.parse(a)) / 60_000;

export function timeInBedMinutes(segments: Segment[]): number {
  return segments.reduce((sum, s) => sum + Math.max(0, minutesBetween(s.start, s.end)), 0);
}

// Keeps the daily `time_in_bed` metric in step with the night.
async function syncTimeInBed(db: Db, date: string, status: NightStatus, segments: Segment[]): Promise<void> {
  const minutes = timeInBedMinutes(segments);
  if (status === "logged" && minutes > 0) {
    await db.query(
      `INSERT INTO daily_metrics (date, metric, value) VALUES ($1::date, 'time_in_bed', $2)
       ON CONFLICT (date, metric) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`,
      [date, minutes],
    );
  } else {
    await db.query(`DELETE FROM daily_metrics WHERE date = $1::date AND metric = 'time_in_bed'`, [date]);
  }
}

async function writeNight(db: Db, n: Omit<NightRow, "updated_at">): Promise<void> {
  await db.query(
    `INSERT INTO sleep_nights (night_date, status, source, time_zone, bedtime, wake, ended_by, segments, events,
       pickups_count, pickups_minutes, city, latitude, longitude, guess, revision, phone_revision, updated_at)
     VALUES ($1::date, $2, $3, $4, $5, $6, $7, $8::jsonb, $9::jsonb, $10, $11, $12, $13, $14, $15::jsonb, $16, $17, now())
     ON CONFLICT (night_date) DO UPDATE SET
       status = EXCLUDED.status, source = EXCLUDED.source, time_zone = EXCLUDED.time_zone, bedtime = EXCLUDED.bedtime,
       wake = EXCLUDED.wake, ended_by = EXCLUDED.ended_by, segments = EXCLUDED.segments, events = EXCLUDED.events,
       pickups_count = EXCLUDED.pickups_count, pickups_minutes = EXCLUDED.pickups_minutes, city = EXCLUDED.city,
       latitude = EXCLUDED.latitude, longitude = EXCLUDED.longitude, guess = EXCLUDED.guess,
       revision = EXCLUDED.revision, phone_revision = EXCLUDED.phone_revision, updated_at = now()`,
    [
      n.night_date, n.status, n.source, n.time_zone, n.bedtime, n.wake, n.ended_by,
      JSON.stringify(n.segments), JSON.stringify(n.events), n.pickups_count, n.pickups_minutes,
      n.city, n.latitude, n.longitude, n.guess ? JSON.stringify(n.guess) : null, n.revision, n.phone_revision,
    ],
  );
  await syncTimeInBed(db, n.night_date, n.status, n.segments);
}

// Saves nights from the phone. Rules:
//   - A night an agent corrected (or marked as not slept) is never overwritten: the server wins.
//   - A logged night replaces a guessed/missing one, or an earlier upload of itself.
//   - A guessed/missing night is only stored if nothing better is there yet.
export async function saveUploadedNights(db: Db, upload: SleepUpload) {
  let saved = 0;
  const keptServerVersion: string[] = [];
  for (const n of upload.nights) {
    const existing = await getNight(db, n.night_date);
    if (existing && (existing.source === "agent" || existing.status === "skipped")) {
      keptServerVersion.push(n.night_date);
      continue;
    }
    if (n.status !== "logged" && existing?.status === "logged") continue;
    const revision = (existing?.revision ?? 0) + 1;
    await writeNight(db, {
      night_date: n.night_date,
      status: n.status,
      source: n.status === "logged" ? "dock" : "motion",
      time_zone: n.time_zone,
      bedtime: n.status === "logged" ? (n.bedtime ?? n.segments[0]?.start ?? null) : null,
      wake: n.status === "logged" ? (n.wake ?? n.segments.at(-1)?.end ?? null) : null,
      ended_by: n.ended_by ?? null,
      segments: n.status === "logged" ? n.segments : [],
      events: n.events,
      pickups_count: n.pickups_count,
      pickups_minutes: n.pickups_minutes,
      city: n.city ?? null,
      latitude: roundCoord(n.latitude),
      longitude: roundCoord(n.longitude),
      guess: n.guess ?? null,
      revision,
      phone_revision: revision, // the phone already wrote this version to Apple Health
    });
    saved++;
  }
  return { ok: true, nights_saved: saved, ...(keptServerVersion.length ? { kept_server_version: keptServerVersion } : {}) };
}

// About 1 km: city-level, never a street address.
function roundCoord(v: number | null | undefined): number | null {
  return v == null ? null : round(v, 2);
}

export class SleepError extends Error {}

// A correction from the agent. Times are wall-clock times in the night's time zone.
export async function correctNight(
  db: Db,
  cfg: Config,
  input: { night_date: string; bedtime?: string; wake?: string; not_slept?: boolean },
  now: Date,
): Promise<NightRow> {
  const existing = await getNight(db, input.night_date);
  const tz = existing?.time_zone ?? cfg.timezone;
  const revision = (existing?.revision ?? 0) + 1;
  const event: SleepEvent = { at: now.toISOString(), kind: "agent_correction" };
  const base = {
    night_date: input.night_date,
    source: "agent" as const,
    time_zone: tz,
    ended_by: null,
    events: [...(existing?.events ?? []), event],
    pickups_count: 0,
    pickups_minutes: 0,
    city: existing?.city ?? null,
    latitude: existing?.latitude ?? null,
    longitude: existing?.longitude ?? null,
    guess: null,
    revision,
    phone_revision: existing?.phone_revision ?? null,
  };

  if (input.not_slept) {
    await writeNight(db, { ...base, status: "skipped", bedtime: null, wake: null, segments: [] });
    return (await getNight(db, input.night_date))!;
  }
  if (!input.bedtime || !input.wake) throw new SleepError("Give both bedtime and wake, or not_slept: true");
  const bed = zonedToInstant(input.bedtime, tz);
  const wake = zonedToInstant(input.wake, tz);
  if (Number.isNaN(bed.getTime()) || Number.isNaN(wake.getTime())) throw new SleepError("bedtime and wake must look like 2026-11-24T23:30");
  if (wake <= bed) throw new SleepError("wake must be after bedtime");
  if (wake.getTime() - bed.getTime() > 18 * 3_600_000) throw new SleepError("That's more than 18 hours in bed; check the dates");
  const filedUnder = nightDate(bed, tz);
  if (filedUnder !== input.night_date) {
    throw new SleepError(`A bedtime of ${input.bedtime} belongs to the night of ${filedUnder}, not ${input.night_date} (nights are filed under the evening they start)`);
  }
  if (wake > now) throw new SleepError("wake is in the future");
  // Pickups and awake gaps aren't known for a corrected night, so it becomes one block.
  await writeNight(db, { ...base, status: "logged", bedtime: bed.toISOString(), wake: wake.toISOString(), segments: [{ start: bed.toISOString(), end: wake.toISOString() }] });
  return (await getNight(db, input.night_date))!;
}

// Nights the phone still has to rewrite in Apple Health (agent corrections).
export async function pendingForPhone(db: Db): Promise<NightRow[]> {
  const rows = await db.query<Record<string, unknown>>(
    `SELECT ${COLUMNS} FROM sleep_nights WHERE source = 'agent' AND revision > coalesce(phone_revision, 0) ORDER BY night_date`,
  );
  return rows.map(toRow);
}

export async function markApplied(db: Db, date: string, revision: number): Promise<void> {
  await db.query(
    `UPDATE sleep_nights SET phone_revision = greatest(coalesce(phone_revision, 0), $2) WHERE night_date = $1::date`,
    [date, revision],
  );
}

// ---- Shaping for Grok Bot ----

const hours = (minutes: number) => round(minutes / 60, 2);

function localTime(isoString: string, tz: string) {
  const d = new Date(isoString);
  return { local: localDateTime(d, tz).replace("T", " "), clock: clockTime(d, tz) };
}

export function formatNight(n: NightRow, opts: { includeEvents?: boolean } = {}) {
  const tz = n.time_zone;
  const segments = n.segments.map((s) => ({ start: localTime(s.start, tz).local, end: localTime(s.end, tz).local, minutes: Math.round(minutesBetween(s.start, s.end)) }));
  const gaps = n.segments.slice(1).map((s, i) => {
    const prevEnd = n.segments[i]!.end;
    return { start: localTime(prevEnd, tz).local, end: localTime(s.start, tz).local, minutes: Math.round(minutesBetween(prevEnd, s.start)) };
  });
  return {
    night_date: n.night_date,
    weekday: weekdayName(n.night_date),
    status: n.status,
    source: n.source,
    time_zone: tz,
    ...(n.city ? { city: n.city } : {}),
    ...(n.bedtime ? { bedtime: localTime(n.bedtime, tz) } : {}),
    ...(n.wake ? { wake: localTime(n.wake, tz) } : {}),
    ...(n.status === "logged"
      ? {
          time_in_bed_hours: hours(timeInBedMinutes(n.segments)),
          awake_gap_minutes: gaps.reduce((a, g) => a + g.minutes, 0),
          segments,
          awake_gaps: gaps,
          night_pickups: { count: n.pickups_count, minutes: Math.round(n.pickups_minutes) },
          ...(n.ended_by ? { ended_by: n.ended_by } : {}),
        }
      : {}),
    ...(n.guess
      ? {
          motion_guess: {
            bedtime: localTime(n.guess.bedtime, tz),
            wake: localTime(n.guess.wake, tz),
            hours: hours(minutesBetween(n.guess.bedtime, n.guess.wake)),
            basis: "the phone sat still overnight; not confirmed",
          },
        }
      : {}),
    ...(opts.includeEvents ? { events: n.events.map((e) => ({ ...localTime(e.at, tz), kind: e.kind, ...(e.note ? { note: e.note } : {}) })) } : {}),
  };
}

// Nights in the last week with no confirmed record, for the agent to ask about.
export async function nightsNeedingFollowUp(db: Db, today: string) {
  const nights = await getNights(db, addDays(today, -7), today);
  return nights.filter((n) => n.status === "missing" || n.status === "guessed").map((n) => formatNight(n));
}
