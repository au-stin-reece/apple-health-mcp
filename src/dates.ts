// Date helpers. Dates are plain "YYYY-MM-DD" strings in the user's own time
// zone, which keeps "what day was this?" simple and avoids time zone surprises.

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export function isDate(s: string): boolean {
  if (!DATE_RE.test(s)) return false;
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
}

// The calendar date of an instant, as seen in `timezone`.
export function localDate(instant: Date, timezone: string): string {
  // The "en-CA" locale formats dates as YYYY-MM-DD.
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: timezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(instant);
}

export function today(timezone: string, now: Date = new Date()): string {
  return localDate(now, timezone);
}

function utc(date: string): Date {
  return new Date(`${date}T00:00:00Z`);
}

export function addDays(date: string, days: number): string {
  const d = utc(date);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

// Number of days from a to b, counting both ends (2026-01-01..2026-01-07 = 7).
export function daysInclusive(a: string, b: string): number {
  return Math.round((utc(b).getTime() - utc(a).getTime()) / 86_400_000) + 1;
}

export function eachDay(start: string, end: string): string[] {
  const out: string[] = [];
  for (let d = start; d <= end; d = addDays(d, 1)) out.push(d);
  return out;
}

export type Period = "day" | "week" | "month";

// The period (day / Monday-to-Sunday week / calendar month) containing `date`.
export function periodBounds(period: Period, date: string): { start: string; end: string } {
  if (period === "day") return { start: date, end: date };
  if (period === "week") {
    const weekday = (utc(date).getUTCDay() + 6) % 7; // Monday = 0
    const start = addDays(date, -weekday);
    return { start, end: addDays(start, 6) };
  }
  const start = `${date.slice(0, 7)}-01`;
  const d = utc(start);
  d.setUTCMonth(d.getUTCMonth() + 1);
  d.setUTCDate(0);
  return { start, end: d.toISOString().slice(0, 10) };
}

// The period just before the one containing `date`.
export function previousPeriod(period: Period, date: string): { start: string; end: string } {
  const current = periodBounds(period, date);
  return periodBounds(period, addDays(current.start, -1));
}

export function weekdayName(date: string): string {
  return utc(date).toLocaleDateString("en-US", { weekday: "long", timeZone: "UTC" });
}

// ---- Time zone helpers (used by sleep, where each night keeps its own zone) ----

export function isTimeZone(tz: string): boolean {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

// The wall-clock reading of an instant in `timezone`, as "YYYY-MM-DDTHH:MM".
export function localDateTime(instant: Date, timezone: string): string {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-CA", {
      timeZone: timezone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    })
      .formatToParts(instant)
      .map((p) => [p.type, p.value]),
  );
  return `${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}`;
}

// "11:42 PM" in `timezone`.
export function clockTime(instant: Date, timezone: string): string {
  return new Intl.DateTimeFormat("en-US", { timeZone: timezone, hour: "numeric", minute: "2-digit" }).format(instant);
}

// How far `timezone` is ahead of UTC at `instant`, in milliseconds.
function offsetMs(instant: Date, timezone: string): number {
  const local = localDateTime(instant, timezone);
  return Date.parse(`${local}:00Z`) - Math.floor(instant.getTime() / 60_000) * 60_000;
}

// Turns a wall-clock time like "2026-11-24T23:30" in `timezone` into an instant.
export function zonedToInstant(local: string, timezone: string): Date {
  const asUtc = Date.parse(`${local.slice(0, 16)}:00Z`);
  let guess = asUtc - offsetMs(new Date(asUtc), timezone);
  guess = asUtc - offsetMs(new Date(guess), timezone); // second pass settles daylight-saving edges
  return new Date(guess);
}

// The date a night is filed under: the evening it started. Going to bed at 1 AM on
// Saturday counts as Friday night. (Local date of bedtime minus 12 hours.)
export function nightDate(bedtime: Date, timezone: string): string {
  return localDate(new Date(bedtime.getTime() - 12 * 3_600_000), timezone);
}
