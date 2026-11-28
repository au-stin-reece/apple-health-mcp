export type UnitSystem = "imperial" | "metric";

export interface Config {
  timezone: string;
  units: UnitSystem;
}

export function loadConfig(env: Record<string, string | undefined> = process.env): Config {
  const timezone = env.USER_TIMEZONE || "UTC";
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: timezone });
  } catch {
    throw new Error(`USER_TIMEZONE "${timezone}" is not a valid time zone (example: America/New_York)`);
  }
  const units = env.UNITS === "metric" ? "metric" : "imperial";
  return { timezone, units };
}
