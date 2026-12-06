import { describe, expect, it } from "vitest";
import { createApp } from "../src/routes.js";
import { loadDashboardOptions } from "../src/dashboard-auth.js";
import { seed } from "../src/seed.js";
import { upsertSleepSamples } from "../src/sleep.js";
import { upsertDaily } from "../src/store.js";
import { INGEST_TOKEN, MCP_TOKEN, NOW, config, memoryDb } from "./helpers.js";

const PASSCODE = "correct horse 42";

async function setup(env: Record<string, string> = { DASHBOARD_PASSCODE: PASSCODE }) {
  const db = await memoryDb();
  let now = NOW;
  const make = (e: Record<string, string>) =>
    createApp({ getDb: async () => db, config, ingestToken: INGEST_TOKEN, mcpToken: MCP_TOKEN, dashboard: loadDashboardOptions(e), clock: () => now });
  let app = make(env);
  const login = (passcode: string, ip = "203.0.113.1") =>
    app.request("/dashboard/login", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded", "x-real-ip": ip },
      body: new URLSearchParams({ passcode }).toString(),
    });
  const logout = () => app.request("/dashboard/logout", { method: "POST" });
  const view = (cookie?: string, path = "/dashboard") => app.request(path, { headers: cookie ? { cookie } : {} });
  return {
    db,
    login,
    logout,
    view,
    later: (ms: number) => (now = new Date(now.getTime() + ms)),
    restartWith: (e: Record<string, string>) => (app = make(e)),
  };
}

// "name=value" from a Set-Cookie header.
const cookieOf = (res: Response) => res.headers.get("set-cookie")?.split(";")[0] ?? "";

describe("dashboard passcode gate", () => {
  it("is off without DASHBOARD_PASSCODE", async () => {
    const s = await setup({});
    const res = await s.view();
    expect(res.status).toBe(404);
    expect(await res.text()).toContain("Set DASHBOARD_PASSCODE");
    expect((await s.login("anything")).status).toBe(404);
  });

  it("shows the passcode screen until you sign in", async () => {
    const s = await setup();
    const res = await s.view();
    expect(res.status).toBe(401);
    expect(await res.text()).toContain('name="passcode"');
  });

  it("rejects a wrong passcode without setting a cookie", async () => {
    const s = await setup();
    const res = await s.login("wrong");
    expect(res.status).toBe(401);
    expect(res.headers.get("set-cookie")).toBeNull();
    expect(await res.text()).toContain("That passcode");
  });

  it("accepts the right passcode with a secure, httpOnly, 30-day cookie", async () => {
    const s = await setup();
    const res = await s.login(PASSCODE);
    expect(res.status).toBe(303);
    expect(res.headers.get("location")).toBe("/dashboard");
    const header = res.headers.get("set-cookie")!;
    expect(header).toMatch(/HttpOnly/);
    expect(header).toMatch(/Secure/);
    expect(header).toMatch(/SameSite=Lax/);
    expect(header).toMatch(/Max-Age=2592000/);

    const page = await s.view(cookieOf(res));
    expect(page.status).toBe(200);
    const text = await page.text();
    expect(text).toContain("Workouts per week");
    expect(text).not.toContain(INGEST_TOKEN);
    expect(text).not.toContain(MCP_TOKEN);
    expect(text).not.toContain(PASSCODE);
  });

  it("rejects a tampered cookie", async () => {
    const s = await setup();
    const cookie = cookieOf(await s.login(PASSCODE));
    // The value is "<expiry ms>.<signature>": push the expiry out by a digit.
    const tampered = cookie.replace("=", "=9");
    expect((await s.view(tampered)).status).toBe(401);
    expect((await s.view("hb_dashboard=forged")).status).toBe(401);
  });

  it("signs everyone out when the passcode changes", async () => {
    const s = await setup();
    const cookie = cookieOf(await s.login(PASSCODE));
    s.restartWith({ DASHBOARD_PASSCODE: "a new passcode" });
    expect((await s.view(cookie)).status).toBe(401);
  });

  it("expires sessions after 30 days", async () => {
    const s = await setup();
    const cookie = cookieOf(await s.login(PASSCODE));
    s.later(29 * 86_400_000);
    expect((await s.view(cookie)).status).toBe(200);
    s.later(2 * 86_400_000);
    expect((await s.view(cookie)).status).toBe(401);
  });

  it("signs out by clearing the cookie", async () => {
    const s = await setup();
    await s.login(PASSCODE);
    const res = await s.logout();
    expect(res.status).toBe(303);
    expect(res.headers.get("set-cookie")).toMatch(/^hb_dashboard=;.*Max-Age=0/);
  });

  it("locks one address out after 5 wrong passcodes, for 15 minutes", async () => {
    const s = await setup();
    for (let i = 0; i < 5; i++) expect((await s.login("guess" + i)).status).toBe(401);
    const locked = await s.login(PASSCODE);
    expect(locked.status).toBe(429);
    expect(locked.headers.get("set-cookie")).toBeNull();
    // Someone else is unaffected.
    expect((await s.login(PASSCODE, "198.51.100.7")).status).toBe(303);
    // And it lifts after the window.
    s.later(16 * 60_000);
    expect((await s.login(PASSCODE)).status).toBe(303);
  });

  it("locks everyone out after 20 wrong passcodes from many addresses", async () => {
    const s = await setup();
    for (let i = 0; i < 20; i++) await s.login("guess", `192.0.2.${i}`);
    expect((await s.login(PASSCODE, "198.51.100.9")).status).toBe(429);
  });
});

describe("dashboard page", () => {
  async function signedIn() {
    const s = await setup();
    const cookie = cookieOf(await s.login(PASSCODE));
    return { ...s, page: async (path = "/dashboard") => (await s.view(cookie, path)).text() };
  }

  it("shows an empty state with no data", async () => {
    const s = await signedIn();
    const text = await s.page();
    expect(text).toContain("No data yet");
    expect(text).toContain("No weigh-ins yet");
    expect(text).toContain("Never synced");
  });

  it("shows pace, weekly numbers and charts from synced data", async () => {
    const s = await signedIn();
    await seed(s.db, config, NOW);
    const text = await s.page("/dashboard?range=30d");
    expect(text).toMatch(/On pace|Too fast|Slower than target|Gaining/);
    expect(text).toMatch(/Synced .* at \d/);
    expect(text).toContain("<svg");
    expect(text).toContain('href="/dashboard?range=30d" aria-current="page"');
  });

  it("draws a single weigh-in without breaking the chart", async () => {
    const s = await signedIn();
    await upsertDaily(s.db, [{ date: "2026-11-24", metric: "weight", value: 80 }]);
    const text = await s.page();
    expect(text).toContain("Not enough weigh-ins yet");
    expect(text).toContain("<svg");
    expect(text).not.toMatch(/NaN|Infinity|undefined/);
  });

  it("shows sleep: an empty state that says how to start, then time in bed from synced nights", async () => {
    const s = await signedIn();
    expect(await s.page()).toContain("No sleep yet");

    await seed(s.db, config, NOW); // In Bed nights only, like charger Shortcuts
    const text = await s.page("/dashboard?range=30d");
    expect(text).toMatch(/<div class="label">Time in bed<\/div><div class="value">[67]\.\d<small> h/);
    expect(text).toMatch(/\d+ of 30 nights logged/);
    expect(text).toContain("not time asleep");
    expect(text).not.toContain("Time asleep");
  });

  it("labels nights with sleep stages as time asleep, and copes with a single night", async () => {
    const s = await signedIn();
    await upsertSleepSamples(s.db, [
      { id: "w1", stage: "asleep_core", start: "2026-11-25T04:00:00Z", end: "2026-11-25T11:00:00Z", source: "Watch" },
    ]);
    const text = await s.page();
    expect(text).toContain("Time asleep");
    expect(text).toContain("1 of 90 nights logged");
    expect(text).toContain("Too few readings"); // one night isn't a weekly average
    expect(text).not.toMatch(/NaN|Infinity|undefined/);
  });

  it("all time starts at the earliest night, even with sleep only or sleep before other data", async () => {
    const s = await signedIn();
    const night = (id: string, start: string, end: string) => ({ id, stage: "in_bed" as const, start, end, source: "Shortcuts" });
    // Sleep only: Nov 1 and Nov 24 mornings (New York), no daily metrics.
    await upsertSleepSamples(s.db, [
      night("a", "2026-11-01T03:00:00Z", "2026-11-01T11:00:00Z"),
      night("b", "2026-11-24T04:00:00Z", "2026-11-24T11:00:00Z"),
    ]);
    expect(await s.page("/dashboard?range=all")).toContain("2 of 25 nights logged");

    // Daily metrics that start later don't clip the earlier night.
    await upsertDaily(s.db, [{ date: "2026-11-20", metric: "weight", value: 80 }]);
    expect(await s.page("/dashboard?range=all")).toContain("2 of 25 nights logged");
  });

  it("is installable: manifest and icon need no sign-in", async () => {
    const s = await setup();
    const manifest = await (await s.view(undefined, "/dashboard/manifest.webmanifest")).json();
    expect(manifest).toMatchObject({ start_url: "/dashboard", display: "standalone" });
    const icon = await s.view(undefined, "/dashboard/icon-180.png");
    expect(icon.headers.get("content-type")).toBe("image/png");
    expect(new Uint8Array(await icon.arrayBuffer()).slice(1, 4)).toEqual(new TextEncoder().encode("PNG"));
  });
});
