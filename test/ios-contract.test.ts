// Checks the iPhone app and the server agree on names. If they drift apart,
// uploads would be silently ignored, so we catch it here instead.

import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { METRICS } from "../src/metrics.js";

// Metrics the server works out itself (time_in_bed) aren't sent by the app.
const METRIC_KEYS = METRICS.filter((m) => !m.derived).map((m) => m.key);
import { sleepUploadSchema } from "../src/sleep.js";
import { workoutCategory } from "../src/store.js";

const swift = (file: string) => readFileSync(new URL(`../ios/HealthBridge/${file}`, import.meta.url), "utf8");
const matches = (text: string, re: RegExp) => [...text.matchAll(re)].map((m) => m[1]!);

describe("iPhone app <-> server contract", () => {
  it("every metric the app sends is one the server knows", () => {
    const sent = [
      ...matches(swift("HealthMetrics.swift"), /key: "([a-z_0-9]+)"/g),
      ...matches(swift("HealthReader.swift"), /metric: "([a-z_0-9]+)"/g),
    ];
    expect(sent.length).toBeGreaterThan(15);
    expect(sent.filter((k) => !METRIC_KEYS.includes(k))).toEqual([]);
    // ...and the app sends every metric the server offers.
    expect(METRIC_KEYS.filter((k) => !sent.includes(k))).toEqual([]);
  });

  it("every named workout type the app sends maps to a category", () => {
    const names = matches(swift("WorkoutNames.swift"), /return "([a-z_]+)"/g);
    expect(names.length).toBeGreaterThan(25);
    expect(names.filter((n) => workoutCategory(n) === "other")).toEqual([]);
  });

  it("the app's JSON field names match the upload format", () => {
    // Swift camelCase -> snake_case (JSONEncoder.convertToSnakeCase)
    const fields = matches(swift("ServerClient.swift").split("struct IngestPayload")[0]!.split("struct WorkoutUpload")[1]!, /let (\w+):/g)
      .map((f) => f.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`));
    expect(fields.sort()).toEqual(
      ["id", "activity_type", "start", "end", "duration_s", "distance_m", "energy_kcal", "avg_heart_rate", "max_heart_rate", "source"].sort(),
    );
  });

  it("the app's sleep upload matches the server's sleep format", () => {
    const source = swift("ServerClient.swift");
    const struct = (name: string) =>
      matches(source.split(`struct ${name}: Codable`)[1]!.split("}")[0]!, /let (\w+):/g).map((f) => f.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`));
    const night = sleepUploadSchema.shape.nights.element.shape;
    expect(struct("NightUpload").sort()).toEqual(Object.keys(night).sort());
    expect(struct("SegmentUpload").sort()).toEqual(["end", "start"]);
    expect(struct("EventUpload").sort()).toEqual(["at", "kind", "note"]);
  });
});
