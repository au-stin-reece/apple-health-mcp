// The list of health measurements the service understands.
//
// Every metric is stored in ONE fixed "storage unit" (kg, km, minutes...), and
// the iPhone app always sends that unit. When we show numbers to Grok we convert
// them to the user's preferred units (lb/miles or kg/km). Think of storage
// units as the warehouse's internal labels, and display units as the price tag
// the customer sees.

import { z } from "zod";
import type { UnitSystem } from "./config.js";

// How to combine several days of a metric into one number for a week or month.
//   sum  -> add the days up (steps, calories)
//   avg  -> average of the days (sleep, resting heart rate)
//   last -> most recent value (weight)
export type Combine = "sum" | "avg" | "last";

export interface MetricDef {
  key: string;
  label: string;
  storageUnit: string;
  combine: Combine;
  display: Record<UnitSystem, { unit: string; factor: number }>;
  decimals: number;
  // Worked out by the server itself (from sleep nights), not uploaded by the phone.
  derived?: boolean;
}

const same = (unit: string, factor = 1) => ({ imperial: { unit, factor }, metric: { unit, factor } });

export const METRICS: MetricDef[] = [
  { key: "steps", label: "Steps", storageUnit: "count", combine: "sum", display: same("steps"), decimals: 0 },
  { key: "walking_running_distance", label: "Walking + running distance", storageUnit: "km", combine: "sum", display: { imperial: { unit: "mi", factor: 0.621371 }, metric: { unit: "km", factor: 1 } }, decimals: 2 },
  { key: "active_energy", label: "Active calories burned", storageUnit: "kcal", combine: "sum", display: same("kcal"), decimals: 0 },
  { key: "exercise_minutes", label: "Exercise minutes", storageUnit: "min", combine: "sum", display: same("min"), decimals: 0 },
  { key: "dietary_energy", label: "Calories eaten", storageUnit: "kcal", combine: "sum", display: same("kcal"), decimals: 0 },
  { key: "dietary_protein", label: "Protein eaten", storageUnit: "g", combine: "sum", display: same("g"), decimals: 0 },
  { key: "dietary_carbs", label: "Carbs eaten", storageUnit: "g", combine: "sum", display: same("g"), decimals: 0 },
  { key: "dietary_fat", label: "Fat eaten", storageUnit: "g", combine: "sum", display: same("g"), decimals: 0 },
  { key: "time_in_bed", label: "Time in bed (phone on its dock overnight; not time asleep)", storageUnit: "min", combine: "avg", display: same("hours", 1 / 60), decimals: 2, derived: true },
  { key: "sleep", label: "Time asleep", storageUnit: "min", combine: "avg", display: same("hours", 1 / 60), decimals: 2 },
  { key: "sleep_deep", label: "Deep sleep", storageUnit: "min", combine: "avg", display: same("hours", 1 / 60), decimals: 2 },
  { key: "sleep_rem", label: "REM sleep", storageUnit: "min", combine: "avg", display: same("hours", 1 / 60), decimals: 2 },
  { key: "sleep_core", label: "Core sleep", storageUnit: "min", combine: "avg", display: same("hours", 1 / 60), decimals: 2 },
  { key: "sleep_awake", label: "Awake time during sleep", storageUnit: "min", combine: "avg", display: same("min"), decimals: 0 },
  { key: "resting_heart_rate", label: "Resting heart rate", storageUnit: "bpm", combine: "avg", display: same("bpm"), decimals: 0 },
  { key: "heart_rate_variability", label: "Heart rate variability (HRV)", storageUnit: "ms", combine: "avg", display: same("ms"), decimals: 0 },
  { key: "vo2_max", label: "VO2 max (cardio fitness)", storageUnit: "mL/kg/min", combine: "last", display: same("mL/kg/min"), decimals: 1 },
  { key: "weight", label: "Body weight", storageUnit: "kg", combine: "last", display: { imperial: { unit: "lb", factor: 2.20462 }, metric: { unit: "kg", factor: 1 } }, decimals: 1 },
  { key: "body_fat_percentage", label: "Body fat", storageUnit: "%", combine: "last", display: same("%"), decimals: 1 },
];

const BY_KEY = new Map(METRICS.map((m) => [m.key, m]));

export function getMetric(key: string): MetricDef | undefined {
  return BY_KEY.get(key);
}

export const METRIC_KEYS = METRICS.map((m) => m.key) as [string, ...string[]];

// A tool argument that must be one of `allowed` (a metric, a workout category...),
// checked by the server when the call arrives instead of listed in the tool's definition.
// Why: an agent keeps its own copy of the tool definitions from when it connected. A
// list written into them goes stale as soon as a metric is added, and the agent refuses
// the new name before even asking us. A plain text field lets new names work at once.
export const nameFrom = (allowed: readonly string[], what: string) =>
  z.string().superRefine((value, ctx) => {
    if (!allowed.includes(value)) ctx.addIssue({ code: "custom", message: `Unknown ${what} "${value}". Valid: ${allowed.join(", ")}` });
  });

export function round(value: number, decimals: number): number {
  const f = 10 ** decimals;
  return Math.round(value * f) / f;
}

// storage unit -> display unit
export function toDisplay(metric: MetricDef, value: number, units: UnitSystem): number {
  return round(value * metric.display[units].factor, metric.decimals);
}

// display unit -> storage unit (used when Grok sets a goal like "180 lb")
export function fromDisplay(metric: MetricDef, value: number, units: UnitSystem): number {
  return value / metric.display[units].factor;
}

export function displayUnit(metric: MetricDef, units: UnitSystem): string {
  return metric.display[units].unit;
}

// ---- Distances for workouts (stored in meters) ----
export function distanceDisplay(meters: number, units: UnitSystem): { value: number; unit: string } {
  return units === "imperial"
    ? { value: round(meters / 1609.344, 2), unit: "mi" }
    : { value: round(meters / 1000, 2), unit: "km" };
}

export function distanceToMeters(value: number, units: UnitSystem): number {
  return units === "imperial" ? value * 1609.344 : value * 1000;
}

// Running pace like "8:45 /mi".
export function pace(durationS: number, meters: number, units: UnitSystem): string | undefined {
  if (!meters) return undefined;
  const perUnit = durationS / (units === "imperial" ? meters / 1609.344 : meters / 1000);
  const min = Math.floor(perUnit / 60);
  const sec = Math.round(perUnit % 60);
  const [m, s] = sec === 60 ? [min + 1, 0] : [min, sec];
  return `${m}:${String(s).padStart(2, "0")} /${units === "imperial" ? "mi" : "km"}`;
}
