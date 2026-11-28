import { describe, expect, it } from "vitest";
import { addDays, daysInclusive, localDate, periodBounds, previousPeriod } from "../src/dates.js";

describe("dates", () => {
  it("uses the user's time zone for the calendar date", () => {
    // 2am UTC on the 25th is still the evening of the 24th in New York.
    expect(localDate(new Date("2026-11-25T02:00:00Z"), "America/New_York")).toBe("2026-11-24");
    expect(localDate(new Date("2026-11-25T02:00:00Z"), "UTC")).toBe("2026-11-25");
  });

  it("finds Monday-to-Sunday weeks and calendar months", () => {
    expect(periodBounds("week", "2026-11-25")).toEqual({ start: "2026-11-23", end: "2026-11-29" });
    expect(periodBounds("week", "2026-11-23")).toEqual({ start: "2026-11-23", end: "2026-11-29" });
    expect(periodBounds("week", "2026-11-29")).toEqual({ start: "2026-11-23", end: "2026-11-29" });
    expect(periodBounds("month", "2026-02-10")).toEqual({ start: "2026-02-01", end: "2026-02-28" });
    expect(previousPeriod("month", "2026-01-15")).toEqual({ start: "2025-12-01", end: "2025-12-31" });
  });

  it("does day arithmetic", () => {
    expect(addDays("2026-12-31", 1)).toBe("2027-01-01");
    expect(daysInclusive("2026-11-23", "2026-11-29")).toBe(7);
  });
});
