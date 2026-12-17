import { describe, expect, it } from "vitest";
import {
  type Assignment,
  assignExperiment,
  type ExperimentAdapter,
} from "./allocation";
import { compareExperiment, type IndexOutcome } from "./comparison";

// A second surface demonstrates that assignment and outcomes have no SEO dependencies.
const adapter: ExperimentAdapter<Assignment | null> = {
  surface: "studio.router.v1",
  control: "router1",
  releases: ["router1", "router2"],
  previous: async (saved) => saved,
  policy: { windowDays: 7, timeLimit: 1.1, costLimit: 1.05 },
};
const settings = {
  test: "quality",
  candidate: "router2",
  epoch: 1,
  enrollmentBps: 10_000,
  candidateBps: 10_000,
};
const admission = {
  unit: "project",
  environment: "test",
  indexId: "first",
  key: "k".repeat(32),
};
const configure = (overrides = {}) =>
  JSON.stringify({ [adapter.surface]: { ...settings, ...overrides } });
const selected: Assignment = {
  ...settings,
  surface: adapter.surface,
  indexId: "first",
  environment: "test",
  arm: "B",
  release: "router2",
};
const sample: IndexOutcome = {
  assignment: selected,
  verified: true,
  observed: true,
  mature: true,
  exposureConfirmed: true,
  costMicroUsd: 10,
  elapsedMs: 101,
  failed: false,
};
describe("experiment admission", () => {
  it("uses control without valid server settings and only routes approved releases", async () => {
    for (const config of [
      undefined,
      "{",
      configure({ candidate: "unregistered" }),
      configure({ candidateBps: 10001 }),
    ]) {
      expect(
        await assignExperiment(adapter, null, { ...admission, config }),
      ).toBeUndefined();
    }
    expect(
      await assignExperiment(adapter, null, {
        ...admission,
        config: configure(),
      }),
    ).toEqual(selected);
    expect(
      await assignExperiment(adapter, null, {
        ...admission,
        config: configure({ candidate: "router1" }),
      }),
    ).toMatchObject({ arm: "B", release: "router1" });
  });
  it("keeps the original assigned or outside decision across ramps and retries", async () => {
    for (const saved of [
      selected,
      { ...selected, arm: "outside" as const, release: "router1" },
    ]) {
      expect(
        await assignExperiment(adapter, saved, {
          ...admission,
          indexId: "second",
          config: configure({ epoch: 2, candidateBps: 0 }),
        }),
      ).toEqual(saved);
    }
    expect(
      await assignExperiment(adapter, null, {
        ...admission,
        config: configure({ enrollmentBps: 0 }),
      }),
    ).toMatchObject({ arm: "outside", release: "router1" });
  });
  it("gives a stable decision per unit using separate enrollment and arm draws", async () => {
    const config = configure({ enrollmentBps: 5000, candidateBps: 5000 });
    const arms = new Set();
    for (let i = 0; i < 100; i++) {
      const request = { ...admission, unit: String(i), config };
      const current = await assignExperiment(adapter, null, request);
      expect(
        (
          await assignExperiment(adapter, null, {
            ...request,
            indexId: "another",
          })
        )?.arm,
      ).toBe(current?.arm);
      arms.add(current?.arm);
    }
    expect(arms).toEqual(new Set(["A", "B", "outside"]));
  });
});
describe("experiment comparison", () => {
  it("counts failed assignments, deduplicates events and separates unobserved, pending and excluded units", () => {
    const rows = [
      sample,
      sample,
      {
        ...sample,
        assignment: { ...selected, indexId: "failed" },
        verified: false,
        observed: false,
        failed: true,
        exposureConfirmed: false,
        costMicroUsd: null,
        elapsedMs: null,
      },
      {
        ...sample,
        assignment: { ...selected, indexId: "pending" },
        mature: false,
      },
      {
        ...sample,
        assignment: {
          ...selected,
          indexId: "outside",
          arm: "outside" as const,
        },
      },
    ];
    const [summary] = compareExperiment(adapter, rows);
    expect(summary?.arms[1]).toMatchObject({
      assigned: 3,
      exposureConfirmed: 2,
      delivered: 2,
      failed: 1,
      mature: 2,
      observed: 1,
      verified: 1,
      p95Ms: null,
      meanCostMicroUsd: null,
    });
    expect(summary?.timeRatio).toBeNull();
    expect(summary?.costRatio).toBeNull();
  });
  it("compares only concurrent cohorts, with time and cost relative to control", () => {
    const cohorts = compareExperiment(adapter, [
      sample,
      {
        ...sample,
        elapsedMs: 100,
        costMicroUsd: 20,
        assignment: {
          ...selected,
          indexId: "control",
          arm: "A",
          release: "router1",
        },
      },
      { ...sample, assignment: { ...selected, epoch: 2, indexId: "late" } },
    ]);
    expect(cohorts).toHaveLength(2);
    expect(cohorts[0]).toMatchObject({ timeRatio: 1.01, costRatio: 0.5 });
    expect(cohorts[1]?.timeRatio).toBeNull();
  });
});
