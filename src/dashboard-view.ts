// The dashboard's HTML. Server-rendered, no JavaScript: charts are inline SVG
// and the range toggle is plain links.

import { html, raw } from "hono/html";
import type { HtmlEscapedString } from "hono/utils/html";
import { addDays, daysInclusive } from "./dates.js";
import type { Pace, SleepMeasure, TargetBand, WeekOfWorkouts } from "./dashboard-stats.js";

type Html = HtmlEscapedString | Promise<HtmlEscapedString>;

export const RANGES = ["30d", "90d", "all"] as const;
export type Range = (typeof RANGES)[number];

export interface ChartSeries {
  start: string;
  end: string;
  points: { date: string; value: number }[]; // daily values, display units
  average: { date: string; value: number | null }[]; // 7-day rolling average, one per day
}

export interface SleepChart {
  start: string;
  end: string;
  nights: { date: string; hours: number; measure: "asleep" | "in_bed" }[];
  average: { date: string; value: number | null }[]; // 7-night average, one per day
  measure: SleepMeasure | null;
}

export interface DashboardModel {
  range: Range;
  units: { weight: string };
  lastSync: string | null; // already formatted
  weight: { chart: ChartSeries; thisWeek: number | null; lastWeek: number | null; ratePct: number | null; pace: Pace };
  bodyFat: { chart: ChartSeries; thisWeek: number | null; lastWeek: number | null };
  steps: { thisWeek: number | null; lastWeek: number | null };
  sleep: { thisWeek: number | null; lastWeek: number | null; measure: SleepMeasure | null; chart: SleepChart };
  weeks: WeekOfWorkouts[];
  target: TargetBand;
  hasAnyData: boolean;
  hasAnySleep: boolean;
}

// ---- Formatting ----

const fmt = (v: number, decimals: number) =>
  v.toLocaleString("en-US", { minimumFractionDigits: decimals, maximumFractionDigits: decimals });
// The sign follows the rounded number, so -0.02 shows as ±0.0, not −0.0.
const signed = (v: number, decimals: number) => {
  const r = Math.round(v * 10 ** decimals) / 10 ** decimals;
  return `${r > 0 ? "+" : r < 0 ? "−" : "±"}${fmt(Math.abs(r), decimals)}`;
};
const shortDate = (date: string) =>
  new Date(`${date}T00:00:00Z`).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });

// ---- Page shell ----

const STYLE = raw(`<style>
:root{color-scheme:light dark;
--bg:#f2f4f3;--panel:#fff;--ink:#17211e;--muted:#5b6a65;--faint:#8a9893;--line:#dce2df;--grid:#e9eeeb;
--weight:#2e6f95;--fat:#9a6a2f;--run:#2e6f95;--lift:#9a6a2f;
--sleep:#8186c4;--asleep:#4b5099;
--on:#2e7d55;--fast:#b5641a;--slow:#5a6f8c;--gain:#b0413e;--none:#5b6a65;--band:#d6eadf;--focus:#2e6f95}
@media (prefers-color-scheme:dark){:root{
--bg:#0f1513;--panel:#161e1b;--ink:#e6edea;--muted:#9aa9a3;--faint:#6d7c76;--line:#26312d;--grid:#1f2925;
--weight:#7fb6d9;--fat:#d9a65f;--run:#7fb6d9;--lift:#d9a65f;
--sleep:#7c81bd;--asleep:#b4b8f0;
--on:#6cc496;--fast:#e39a55;--slow:#9fb1cc;--gain:#e57f7b;--none:#9aa9a3;--band:#1d3a2b;--focus:#7fb6d9}}
*{box-sizing:border-box}
html{-webkit-text-size-adjust:100%}
body{margin:0;background:var(--bg);color:var(--ink);font:400 16px/1.45 ui-rounded,"SF Pro Rounded",system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;font-variant-numeric:tabular-nums;
padding:env(safe-area-inset-top) env(safe-area-inset-right) env(safe-area-inset-bottom) env(safe-area-inset-left)}
a{color:inherit}
:focus-visible{outline:2px solid var(--focus);outline-offset:2px;border-radius:6px}
.wrap{max-width:1180px;margin:0 auto;padding:20px 16px 48px}
header.top{display:flex;align-items:flex-start;justify-content:space-between;gap:12px;margin-bottom:28px}
.brand{font-weight:700;font-size:17px;letter-spacing:-.01em}
.synced{color:var(--muted);font-size:14px;margin-top:2px}
.linkbtn{font:inherit;font-size:14px;color:var(--muted);background:none;border:0;padding:0;text-decoration:underline;text-underline-offset:3px;cursor:pointer}
h2{font-size:17px;font-weight:650;margin:0}
.muted{color:var(--muted)}
.hero{display:grid;gap:28px;margin-bottom:28px}
.verdict h1{font-size:44px;line-height:1.05;letter-spacing:-.025em;margin:0 0 10px;font-weight:700}
.verdict p{margin:0;font-size:17px;color:var(--muted);max-width:34em}
.verdict .rate{color:var(--ink);font-weight:600}
.pace-on h1{color:var(--on)}.pace-too_fast h1{color:var(--fast)}.pace-slower h1{color:var(--slow)}.pace-gaining h1{color:var(--gain)}.pace-not_enough_data h1{color:var(--none)}
.gauge{margin-top:22px;max-width:520px}
.gauge .track{position:relative;height:10px;border-radius:5px;background:var(--grid)}
.gauge .band{position:absolute;top:0;bottom:0;background:var(--band);border-radius:5px}
.gauge .mark{position:absolute;top:50%;width:18px;height:18px;margin:-9px 0 0 -9px;border-radius:50%;background:var(--panel);border:4px solid currentColor}
.gauge .ends{position:relative;display:flex;justify-content:space-between;font-size:13px;color:var(--faint);margin-top:8px}
.gauge .bandlabel{position:absolute;top:0;transform:translateX(-50%);color:var(--on);white-space:nowrap}
.statgroup{align-self:start}
.statgroup .caption{font-size:13px;color:var(--muted);margin:0 0 8px}
.stats{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:1px;background:var(--line);border:1px solid var(--line);border-radius:14px;overflow:hidden}
.stat{background:var(--panel);padding:14px 14px 16px}
.stat .label{font-size:13px;color:var(--muted)}
.stat .value{font-size:26px;font-weight:650;letter-spacing:-.02em;margin-top:2px;white-space:nowrap}
.stat .value small{font-size:14px;font-weight:500;color:var(--muted);margin-left:2px}
.stat .delta{font-size:13px;color:var(--muted);margin-top:2px}
.grid{display:grid;gap:16px}
.panel{background:var(--panel);border:1px solid var(--line);border-radius:14px;padding:16px 16px 14px}
.panel header{display:flex;align-items:baseline;justify-content:space-between;gap:12px;margin-bottom:14px;flex-wrap:wrap}
.legend{display:flex;gap:14px;font-size:13px;color:var(--muted)}
.key{display:inline-block;width:10px;height:10px;border-radius:3px;margin-right:6px;vertical-align:-1px}
.range{display:inline-flex;background:var(--grid);border-radius:9px;padding:3px;margin-bottom:12px}
.range a{padding:5px 14px;border-radius:7px;font-size:14px;text-decoration:none;color:var(--muted)}
.range a[aria-current]{background:var(--panel);color:var(--ink);font-weight:600;box-shadow:0 0 0 1px var(--line)}
.chart{margin:0;display:grid;grid-template-columns:38px 1fr;grid-template-rows:auto auto}
.yaxis{position:relative}
.yaxis span{position:absolute;right:8px;transform:translateY(-50%);font-size:12px;color:var(--faint)}
.plot{position:relative;height:190px}
.plot svg{position:absolute;inset:0;width:100%;height:100%;overflow:visible}
.xaxis{grid-column:2;position:relative;height:22px;margin-top:6px}
.xaxis span{position:absolute;font-size:12px;color:var(--faint);transform:translateX(-50%);white-space:nowrap}
.xaxis span:first-child{transform:none}.xaxis span:last-child{transform:translateX(-100%)}
.empty{display:grid;place-items:center;text-align:center;height:190px;color:var(--muted);font-size:15px;padding:0 16px;border:1px dashed var(--line);border-radius:10px}
.bars{display:grid;grid-template-columns:repeat(8,minmax(0,1fr));gap:6px;align-items:end;height:170px;padding-top:20px}
.week{display:flex;gap:3px;align-items:flex-end;justify-content:center;height:100%}
.bar{width:min(22px,40%);border-radius:4px 4px 1px 1px;position:relative;min-height:2px}
.bar span{position:absolute;bottom:100%;left:50%;transform:translateX(-50%);font-size:11px;color:var(--muted);padding-bottom:2px}
.bar.run{background:var(--run)}.bar.lift{background:var(--lift)}
.weeklabels{display:grid;grid-template-columns:repeat(8,minmax(0,1fr));gap:6px;margin-top:6px;font-size:12px;color:var(--faint);text-align:center}
.weeksum{margin:14px 0 0;font-size:14px;color:var(--muted)}
.foot{margin-top:28px;font-size:13px;color:var(--faint)}
@media (min-width:900px){
.wrap{padding:28px 32px 56px}
.hero{grid-template-columns:minmax(0,1.15fr) minmax(0,1fr);align-items:start;gap:40px}
.verdict h1{font-size:56px}
.grid{grid-template-columns:1fr 1fr}
.grid .wide{grid-column:1/-1}
.plot,.empty{height:240px}}
@media (min-width:560px){.stats{grid-template-columns:repeat(4,minmax(0,1fr))}}
@media (min-width:900px) and (max-width:1099px){.stats{grid-template-columns:repeat(2,minmax(0,1fr))}}
@media (max-width:420px){.stat{padding:12px 10px 14px}.stat .value{font-size:22px}}
/* Lock page */
.lock{min-height:100svh;display:grid;place-items:center;padding:24px 16px}
.lock form{width:100%;max-width:340px}
.lock h1{font-size:28px;letter-spacing:-.02em;margin:0 0 6px}
.lock p{margin:0 0 20px;color:var(--muted)}
.lock input{width:100%;font:inherit;font-size:18px;padding:12px 14px;border-radius:10px;border:1px solid var(--line);background:var(--panel);color:var(--ink)}
.lock input:focus{outline:2px solid var(--focus);outline-offset:1px}
.lock button{margin-top:12px;width:100%;font:inherit;font-size:17px;font-weight:600;padding:12px;border-radius:10px;border:0;background:var(--ink);color:var(--bg);cursor:pointer}
.lock .error{color:var(--gain);margin:12px 0 0;font-size:15px}
</style>`);

function page(title: string, body: Html): Html {
  return html`<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="robots" content="noindex, nofollow">
<meta name="theme-color" content="#f2f4f3" media="(prefers-color-scheme: light)">
<meta name="theme-color" content="#0f1513" media="(prefers-color-scheme: dark)">
<meta name="apple-mobile-web-app-capable" content="yes">
<meta name="mobile-web-app-capable" content="yes">
<meta name="apple-mobile-web-app-status-bar-style" content="default">
<meta name="apple-mobile-web-app-title" content="Health">
<link rel="manifest" href="/dashboard/manifest.webmanifest">
<link rel="apple-touch-icon" href="/dashboard/icon-180.png">
<link rel="icon" type="image/png" href="/dashboard/icon-180.png">
<title>${title}</title>
${STYLE}
</head>
<body>${body}</body>
</html>`;
}

// ---- Not enabled / lock ----

export function notEnabledPage(): Html {
  return page(
    "Dashboard is off",
    html`<main class="lock"><div style="max-width:340px">
<h1>Dashboard is off</h1>
<p>Set DASHBOARD_PASSCODE on the server to turn it on.</p>
</div></main>`,
  );
}

export function lockPage(error?: string): Html {
  return page(
    "HealthBridge",
    html`<main class="lock"><form method="post" action="/dashboard/login">
<h1>HealthBridge</h1>
<p>Enter your passcode to see your progress.</p>
<label for="passcode" class="muted" style="display:block;font-size:14px;margin-bottom:6px">Passcode</label>
<input id="passcode" name="passcode" type="password" autocomplete="current-password" autofocus required>
${error ? html`<p class="error" role="alert">${error}</p>` : ""}
<button type="submit">Unlock</button>
</form></main>`,
  );
}

// ---- Charts ----

// About `count` round numbers covering [lo, hi], starting and ending on a tick.
function niceTicks(lo: number, hi: number, count = 4): number[] {
  const raw = (hi - lo) / count;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = ([1, 2, 2.5, 5, 10].find((m) => m * mag >= raw) ?? 10) * mag;
  const ticks: number[] = [];
  for (let t = Math.floor(lo / step) * step; t < hi + step - 1e-9; t += step) ticks.push(Number(t.toFixed(6)));
  return ticks;
}

const W = 1000; // SVG user units across; the SVG stretches to the panel width
const H = 100; // and height; strokes don't stretch (vector-effect)

function lineChart(s: ChartSeries, color: string, decimals: number, label: string, emptyText: string): Html {
  if (s.points.length === 0) return html`<div class="empty"><p>${emptyText}</p></div>`;
  const days = daysInclusive(s.start, s.end);
  const xPct = (date: string) => (days <= 1 ? 50 : ((daysInclusive(s.start, date) - 1) / (days - 1)) * 100);
  const all = [...s.points.map((p) => p.value), ...s.average.flatMap((a) => (a.value === null ? [] : [a.value]))];
  let lo = Math.min(...all);
  let hi = Math.max(...all);
  const pad = Math.max((hi - lo) * 0.05, decimals === 0 ? 1 : 0.3);
  const ticks = niceTicks(lo - pad, hi + pad);
  lo = ticks[0]!;
  hi = ticks.at(-1)!;
  const yPct = (v: number) => ((hi - v) / (hi - lo)) * 100;
  const X = (date: string) => ((xPct(date) / 100) * W).toFixed(1);
  const Y = (v: number) => ((yPct(v) / 100) * H).toFixed(2);

  // Split the average line wherever a whole week has no values.
  const segments: string[] = [];
  let current = "";
  for (const a of s.average) {
    if (a.value === null) {
      if (current) segments.push(current);
      current = "";
    } else current += `${current ? "L" : "M"}${X(a.date)} ${Y(a.value)}`;
  }
  if (current) segments.push(current);

  const dots = s.points.map((p) => `M${X(p.date)} ${Y(p.value)}h0`).join("");
  const grid = ticks.map((t) => `M0 ${Y(t)}H${W}`).join("");
  const tickDecimals = ticks.some((t) => !Number.isInteger(t)) ? 1 : 0;
  const xLabels = days <= 1 ? [s.start] : [0, 1 / 3, 2 / 3, 1].map((f) => addDays(s.start, Math.round(f * (days - 1))));
  const lastAvg = [...s.average].reverse().find((a) => a.value !== null);

  return html`<figure class="chart" role="img" aria-label="${label}: ${s.points.length} readings from ${shortDate(s.start)} to ${shortDate(s.end)}${lastAvg?.value != null ? `, latest 7-day average ${fmt(lastAvg.value, decimals)}` : ""}">
<div class="yaxis" aria-hidden="true">${ticks.map((t) => html`<span style="top:${yPct(t).toFixed(2)}%">${fmt(t, tickDecimals)}</span>`)}</div>
<div class="plot" aria-hidden="true"><svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none">
<path d="${grid}" stroke="var(--grid)" stroke-width="1" vector-effect="non-scaling-stroke" fill="none"/>
<path d="${dots}" stroke="${color}" stroke-opacity=".35" stroke-width="6" stroke-linecap="round" vector-effect="non-scaling-stroke" fill="none"/>
${segments.map((d) => html`<path d="${d}" stroke="${color}" stroke-width="2.5" stroke-linejoin="round" stroke-linecap="round" vector-effect="non-scaling-stroke" fill="none"/>`)}
</svg></div>
<div class="xaxis" aria-hidden="true">${[...new Set(xLabels)].map((d) => html`<span style="left:${xPct(d).toFixed(2)}%">${shortDate(d)}</span>`)}</div>
</figure>`;
}

// ---- Pace ----

const PACE_TITLE: Record<Pace, string> = {
  on_pace: "On pace",
  too_fast: "Too fast",
  slower: "Slower than target",
  gaining: "Gaining",
  not_enough_data: "Not enough weigh-ins yet",
};

function verdict(m: DashboardModel): Html {
  const { ratePct, pace } = m.weight;
  const band = `${fmt(m.target.min, 2)}–${fmt(m.target.max, 2)}%`;
  const rate = ratePct === null ? "" : fmt(Math.abs(ratePct), 2);
  const text: Record<Pace, Html> = {
    on_pace: html`Losing <span class="rate">${rate}%</span> of body weight a week, inside your ${band} target.`,
    too_fast: html`Losing <span class="rate">${rate}%</span> of body weight a week, faster than your ${band} target.`,
    slower: html`Losing <span class="rate">${rate}%</span> of body weight a week, under your ${band} target.`,
    gaining: html`Up <span class="rate">${rate}%</span> of body weight a week. Your target is to lose ${band}.`,
    not_enough_data: m.hasAnyData
      ? html`Pace needs at least 3 weigh-ins in each of the last two weeks.`
      : html`Sync from the HealthBridge app on your iPhone. Weight, body fat, steps, workouts and sleep show up here.`,
  };
  const title = !m.hasAnyData ? "No data yet" : PACE_TITLE[pace];
  return html`<section class="verdict pace-${pace === "on_pace" ? "on" : pace}">
<h1>${title}</h1>
<p>${text[pace]}</p>
${pace === "not_enough_data" ? "" : gauge(m)}
</section>`;
}

// A strip from "gaining" to "losing fast", with the target band shaded and a dot for this week.
function gauge(m: DashboardModel): Html {
  const loss = -(m.weight.ratePct ?? 0);
  const lo = -0.5;
  const hi = Math.max(1, m.target.max * 2);
  const pct = (v: number) => ((Math.min(hi, Math.max(lo, v)) - lo) / (hi - lo)) * 100;
  const color = { on_pace: "var(--on)", too_fast: "var(--fast)", slower: "var(--slow)", gaining: "var(--gain)", not_enough_data: "var(--none)" }[m.weight.pace];
  return html`<div class="gauge" aria-hidden="true">
<div class="track">
<div class="band" style="left:${pct(m.target.min).toFixed(1)}%;width:${(pct(m.target.max) - pct(m.target.min)).toFixed(1)}%"></div>
<div class="band" style="left:${pct(0).toFixed(1)}%;width:2px;background:var(--line)"></div>
<div class="mark" style="left:${pct(loss).toFixed(1)}%;color:${color}"></div>
</div>
<div class="ends"><span>Gaining</span><span class="bandlabel" style="left:${pct((m.target.min + m.target.max) / 2).toFixed(1)}%">Target</span><span>Losing faster</span></div>
</div>`;
}

// ---- Stats ----

function stat(label: string, value: number | null, unit: string, decimals: number, previous: number | null, deltaUnit: string): Html {
  if (value === null) return html`<div class="stat"><div class="label">${label}</div><div class="value muted">–</div><div class="delta">Too few readings</div></div>`;
  const delta = previous === null ? "–" : `${signed(value - previous, decimals)}${deltaUnit}`;
  return html`<div class="stat"><div class="label">${label}</div><div class="value">${fmt(value, decimals)}<small>${unit}</small></div><div class="delta">${delta}</div></div>`;
}

// ---- Activity ----

function activity(weeks: WeekOfWorkouts[]): Html {
  const max = Math.max(1, ...weeks.flatMap((w) => [w.runs.minutes, w.strength.minutes]));
  const h = (min: number) => (min / max) * 100;
  const now = weeks.at(-1);
  const none = weeks.every((w) => w.runs.count + w.strength.count === 0);
  const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;
  return html`<section class="panel wide">
<header><h2>Workouts per week</h2>
<div class="legend"><span><i class="key" style="background:var(--run)"></i>Runs</span><span><i class="key" style="background:var(--lift)"></i>Strength</span></div></header>
${none
  ? html`<div class="empty" style="height:150px"><p>No runs or strength workouts in the last ${weeks.length} weeks. Workouts recorded on Apple Watch or iPhone show up here after a sync.</p></div>`
  : html`<div class="bars" role="img" aria-label="Minutes of runs and strength training in each of the last ${weeks.length} weeks">
${weeks.map(
  (w) => html`<div class="week" title="Week of ${shortDate(w.start)}">
<div class="bar run" style="height:${h(w.runs.minutes).toFixed(1)}%"><span>${w.runs.count || ""}</span></div>
<div class="bar lift" style="height:${h(w.strength.minutes).toFixed(1)}%"><span>${w.strength.count || ""}</span></div>
</div>`,
)}
</div>
<div class="weeklabels" aria-hidden="true">${weeks.map((w, i) => html`<span>${i === weeks.length - 1 ? "This wk" : shortDate(w.start)}</span>`)}</div>`}
${now && !none ? html`<p class="weeksum">This week so far: ${plural(now.runs.count, "run")} (${now.runs.minutes} min) and ${plural(now.strength.count, "strength session")} (${now.strength.minutes} min). Bar height is minutes; the number on top is sessions.</p>` : ""}
</section>`;
}

// ---- Sleep ----

const SLEEP_LABEL: Record<SleepMeasure, string> = { asleep: "Time asleep", in_bed: "Time in bed", mixed: "Sleep a night" };

// One bar a night (time asleep if the night has stages, else time in bed) and a 7-night average line.
function sleep(m: DashboardModel, rangeLabel: string): Html {
  const s = m.sleep.chart;
  const days = daysInclusive(s.start, s.end);
  const kinds = new Set(s.nights.map((n) => n.measure));
  const legend = html`<div class="legend">
${kinds.has("in_bed") ? html`<span><i class="key" style="background:var(--sleep)"></i>Time in bed</span>` : ""}
${kinds.has("asleep") ? html`<span><i class="key" style="background:var(--asleep)"></i>Time asleep</span>` : ""}
${s.nights.length ? html`<span><i class="key" style="background:var(--ink);height:3px;vertical-align:3px;opacity:.6"></i>7-night avg</span>` : ""}
</div>`;
  const head = html`<header><h2>Sleep <span class="muted" style="font-weight:400">(hours a night)</span></h2>${legend}</header>`;
  if (s.nights.length === 0) {
    const text = m.hasAnySleep
      ? `No nights logged in the ${rangeLabel}.`
      : "No sleep yet. Wear a watch to bed, or log In Bed with the Bed Start and Bed End Shortcuts in the README, then sync.";
    return html`<section class="panel wide">${head}<div class="empty" style="height:150px"><p>${text}</p></div></section>`;
  }

  const top = Math.max(10, Math.ceil(Math.max(...s.nights.map((n) => n.hours)) / 2) * 2);
  const ticks = Array.from({ length: top / 2 + 1 }, (_, i) => i * 2);
  const yPct = (v: number) => ((top - v) / top) * 100;
  const slot = W / days;
  const xCenter = (date: string) => (daysInclusive(s.start, date) - 0.5) * slot;
  const barW = Math.max(slot * 0.64, 0.8);
  const bars = (measure: "asleep" | "in_bed") =>
    s.nights
      .filter((n) => n.measure === measure)
      .map((n) => `M${(xCenter(n.date) - barW / 2).toFixed(2)} ${H}V${((yPct(n.hours) / 100) * H).toFixed(2)}h${barW.toFixed(2)}V${H}Z`)
      .join("");
  const line: string[] = [];
  let current = "";
  for (const a of s.average) {
    if (a.value === null) {
      if (current) line.push(current);
      current = "";
    } else current += `${current ? "L" : "M"}${xCenter(a.date).toFixed(1)} ${((yPct(a.value) / 100) * H).toFixed(2)}`;
  }
  if (current) line.push(current);
  const xLabels = [...new Set([0, 1 / 3, 2 / 3, 1].map((f) => addDays(s.start, Math.round(f * (days - 1)))))];
  const avg = m.sleep.thisWeek;

  return html`<section class="panel wide">${head}
<figure class="chart" role="img" aria-label="Sleep, ${rangeLabel}: ${s.nights.length} of ${days} nights logged${avg !== null ? `, latest 7-night average ${fmt(avg, 1)} hours` : ""}">
<div class="yaxis" aria-hidden="true">${ticks.map((t) => html`<span style="top:${yPct(t).toFixed(2)}%">${t}</span>`)}</div>
<div class="plot" aria-hidden="true"><svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none">
<path d="${ticks.map((t) => `M0 ${((yPct(t) / 100) * H).toFixed(2)}H${W}`).join("")}" stroke="var(--grid)" stroke-width="1" vector-effect="non-scaling-stroke" fill="none"/>
<path d="${bars("in_bed")}" fill="var(--sleep)"/>
<path d="${bars("asleep")}" fill="var(--asleep)"/>
${line.map((d) => html`<path d="${d}" stroke="var(--ink)" stroke-opacity=".6" stroke-width="2" stroke-linejoin="round" stroke-linecap="round" vector-effect="non-scaling-stroke" fill="none"/>`)}
</svg></div>
<div class="xaxis" aria-hidden="true">${xLabels.map((d) => html`<span style="left:${((xCenter(d) / W) * 100).toFixed(2)}%">${shortDate(d)}</span>`)}</div>
</figure>
<p class="weeksum">${s.nights.length} of ${days} nights logged. Each night is filed under the morning you woke up.${kinds.has("in_bed") ? " Time in bed is what Apple Health has as In Bed, not time asleep." : ""}</p>
</section>`;
}

// ---- Dashboard ----

export function dashboardPage(m: DashboardModel): Html {
  const rangeLink = (r: Range) =>
    html`<a href="/dashboard?range=${r}" ${m.range === r ? raw('aria-current="page"') : ""}>${r === "all" ? "All" : r}</a>`;
  const rangeLabel = m.range === "all" ? "all time" : `last ${m.range.replace("d", " days")}`;
  return page(
    "HealthBridge",
    html`<div class="wrap">
<header class="top">
<div><div class="brand">HealthBridge</div><div class="synced">${m.lastSync ? `Synced ${m.lastSync}` : "Never synced"}</div></div>
<form method="post" action="/dashboard/logout"><button class="linkbtn" type="submit">Sign out</button></form>
</header>
<div class="hero">
${verdict(m)}
${m.hasAnyData ? html`<section class="statgroup">
<p class="caption">7-day averages, and change from the week before</p>
<div class="stats">
${stat("Weight", m.weight.thisWeek, ` ${m.units.weight}`, 1, m.weight.lastWeek, ` ${m.units.weight}`)}
${stat("Body fat", m.bodyFat.thisWeek, "%", 1, m.bodyFat.lastWeek, " pts")}
${stat("Steps a day", m.steps.thisWeek, "", 0, m.steps.lastWeek, "")}
${stat(SLEEP_LABEL[m.sleep.measure ?? "in_bed"], m.sleep.thisWeek, " h", 1, m.sleep.lastWeek, " h")}
</div>
</section>` : ""}
</div>
<nav class="range" aria-label="Chart range">${RANGES.map(rangeLink)}</nav>
<div class="grid">
<section class="panel">
<header><h2>Weight <span class="muted" style="font-weight:400">(${m.units.weight})</span></h2>
<div class="legend"><span><i class="key" style="background:var(--weight);opacity:.4"></i>Daily</span><span><i class="key" style="background:var(--weight)"></i>7-day avg</span></div></header>
${lineChart(m.weight.chart, "var(--weight)", 1, `Weight, ${rangeLabel}`, m.hasAnyData ? `No weigh-ins in the ${rangeLabel}.` : "No weigh-ins yet. Weigh in with a scale that saves to Apple Health, then sync.")}
</section>
<section class="panel">
<header><h2>Body fat <span class="muted" style="font-weight:400">(%)</span></h2>
<div class="legend"><span><i class="key" style="background:var(--fat);opacity:.4"></i>Daily</span><span><i class="key" style="background:var(--fat)"></i>7-day avg</span></div></header>
${lineChart(m.bodyFat.chart, "var(--fat)", 1, `Body fat, ${rangeLabel}`, m.hasAnyData ? `No body fat readings in the ${rangeLabel}.` : "No body fat readings yet. A smart scale that saves to Apple Health adds them.")}
</section>
${activity(m.weeks)}
${sleep(m, rangeLabel)}
</div>
<p class="foot">7-day averages smooth out daily water swings. Pace compares your latest 7-day average with the one two weeks earlier.</p>
</div>`,
  );
}
