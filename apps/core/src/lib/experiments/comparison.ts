import type { Assignment, ExperimentAdapter } from "./allocation";

export interface IndexOutcome {
  assignment: Assignment;
  mature: boolean;
  // Positive evidence that the assigned release actually ran. Absence is unknown.
  exposureConfirmed: boolean;
  // Relative to acceptance. Missing delivery and cost must not appear as zero.
  elapsedMs: number | null;
  failed: boolean;
  observed: boolean;
  verified: boolean;
  costMicroUsd: number | null;
}

function summarize(arm: "A" | "B", release: string, runs: IndexOutcome[]) {
  const members = runs.filter((row) => row.assignment.arm === arm);
  const mature = members.filter((row) => row.mature);
  const times = mature
    .flatMap((row) => row.elapsedMs ?? [])
    .sort((a, b) => a - b);
  const costs = mature.flatMap((row) => row.costMicroUsd ?? []);
  return {
    arm,
    release,
    assigned: members.length,
    exposureConfirmed: members.filter((row) => row.exposureConfirmed).length,
    mature: mature.length,
    delivered: members.filter((row) => row.elapsedMs !== null).length,
    failed: members.filter((row) => row.failed).length,
    verified: mature.filter((row) => row.verified).length,
    observed: mature.filter((row) => row.observed).length,
    // Failed or missing deliveries rank last, including when fewer than 95% succeeded.
    p95Ms: times[Math.ceil(mature.length * 0.95) - 1] ?? null,
    meanCostMicroUsd:
      mature.length && costs.length === mature.length
        ? costs.reduce((total, cost) => total + cost, 0) / mature.length
        : null,
  };
}

function ratio(a: number | null, b: number | null) {
  return a !== null && a > 0 && b !== null ? b / a : null;
}

/** One row per index request. Keep protocol revisions separate even if an epoch number was reused. */
export function compareExperiment<T>(
  adapter: ExperimentAdapter<T>,
  rows: IndexOutcome[],
) {
  const cohorts = new Map<string, Map<string, IndexOutcome>>();
  for (const row of rows) {
    const {
      surface,
      environment,
      test,
      epoch,
      enrollmentBps,
      candidateBps,
      candidate,
      indexId,
      arm,
    } = row.assignment;
    if (surface !== adapter.surface || arm === "outside") continue;
    const key = JSON.stringify([
      environment,
      test,
      epoch,
      enrollmentBps,
      candidateBps,
      candidate,
    ]);
    const members = cohorts.get(key) ?? new Map<string, IndexOutcome>();
    members.set(indexId, row);
    cohorts.set(key, members);
  }
  return Array.from(cohorts.values(), (members) => {
    const group = Array.from(members.values());
    const { test, epoch, enrollmentBps, candidateBps, candidate, environment } =
      group[0]!.assignment;
    const control = summarize("A", adapter.control, group);
    const treatment = summarize("B", candidate, group);
    return {
      test,
      epoch,
      enrollmentBps,
      candidateBps,
      environment,
      ...adapter.policy,
      arms: [control, treatment],
      timeRatio: ratio(control.p95Ms, treatment.p95Ms),
      costRatio: ratio(control.meanCostMicroUsd, treatment.meanCostMicroUsd),
    };
  });
}
