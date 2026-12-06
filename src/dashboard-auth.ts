// The dashboard's passcode lock.
//
// - No DASHBOARD_PASSCODE set: the dashboard is off.
// - The right passcode sets a signed cookie for 30 days. The signing key is made
//   from the passcode (and DASHBOARD_SECRET, if set), so changing the passcode
//   signs everyone out.
// - Wrong passcodes are recorded in the database, so the limit holds even
//   though Vercel may run each request on a different machine.

import type { Context } from "hono";
import { deleteCookie, getSignedCookie, setSignedCookie } from "hono/cookie";
import { timingSafeEqual } from "hono/utils/buffer";
import type { Db } from "./db.js";
import { DEFAULT_TARGET, type TargetBand } from "./dashboard-stats.js";

export interface DashboardOptions {
  passcode?: string;
  secret?: string;
  target: TargetBand;
}

export function loadDashboardOptions(env: Record<string, string | undefined> = process.env): DashboardOptions {
  const rate = (name: string, fallback: number) => {
    const raw = env[name];
    if (raw === undefined || raw === "") return fallback;
    const n = Number(raw);
    if (!Number.isFinite(n) || n < 0) throw new Error(`${name} "${raw}" must be a number of % per week, like 0.5`);
    return n;
  };
  const target = { min: rate("DASHBOARD_TARGET_RATE_MIN", DEFAULT_TARGET.min), max: rate("DASHBOARD_TARGET_RATE_MAX", DEFAULT_TARGET.max) };
  if (target.min > target.max) throw new Error("DASHBOARD_TARGET_RATE_MIN must not be larger than DASHBOARD_TARGET_RATE_MAX");
  return { passcode: env.DASHBOARD_PASSCODE || undefined, secret: env.DASHBOARD_SECRET || undefined, target };
}

const COOKIE = "hb_dashboard";
const SESSION_DAYS = 30;

// Wrong passcodes allowed in the window, from one address and from everyone together.
export const LIMITS = { windowMinutes: 15, perIp: 5, total: 20 };

async function signingKey(opts: DashboardOptions): Promise<string> {
  const material = new TextEncoder().encode(`healthbridge-dashboard\n${opts.secret ?? ""}\n${opts.passcode}`);
  return Buffer.from(await crypto.subtle.digest("SHA-256", material)).toString("hex");
}

export async function hasSession(c: Context, opts: DashboardOptions, now: Date): Promise<boolean> {
  const value = await getSignedCookie(c, await signingKey(opts), COOKIE);
  return typeof value === "string" && Number(value) > now.getTime();
}

export async function startSession(c: Context, opts: DashboardOptions, now: Date): Promise<void> {
  const maxAge = SESSION_DAYS * 86_400;
  await setSignedCookie(c, COOKIE, String(now.getTime() + maxAge * 1000), await signingKey(opts), {
    path: "/dashboard",
    httpOnly: true,
    secure: true,
    sameSite: "Lax",
    maxAge,
  });
}

export function endSession(c: Context): void {
  deleteCookie(c, COOKIE, { path: "/dashboard", secure: true });
}

// The caller's address as Vercel reports it. Only used to group wrong guesses.
export function clientIp(c: Context): string {
  return c.req.header("x-real-ip") || c.req.header("x-forwarded-for")?.split(",")[0]?.trim() || "unknown";
}

export type LoginResult = "ok" | "wrong" | "locked";

export async function tryPasscode(db: Db, opts: DashboardOptions, given: string, ip: string, now: Date): Promise<LoginResult> {
  const since = new Date(now.getTime() - LIMITS.windowMinutes * 60_000).toISOString();
  const [counts] = await db.query<{ mine: number; total: number }>(
    `SELECT count(*) FILTER (WHERE ip = $1)::int AS mine, count(*)::int AS total
     FROM dashboard_login_failures WHERE failed_at > $2::timestamptz`,
    [ip, since],
  );
  if ((counts?.mine ?? 0) >= LIMITS.perIp || (counts?.total ?? 0) >= LIMITS.total) return "locked";

  if (opts.passcode && given && (await timingSafeEqual(opts.passcode, given))) {
    await db.query(`DELETE FROM dashboard_login_failures WHERE ip = $1`, [ip]);
    return "ok";
  }
  await db.query(`INSERT INTO dashboard_login_failures (ip, failed_at) VALUES ($1, $2::timestamptz)`, [ip, now.toISOString()]);
  await db.query(`DELETE FROM dashboard_login_failures WHERE failed_at < $1::timestamptz`, [new Date(now.getTime() - 86_400_000).toISOString()]);
  return "wrong";
}
