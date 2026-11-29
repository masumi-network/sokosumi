/**
 * B7 (research2 R8-B): the fleet bar split in two.
 *
 * - Regression set: journeys the baseline passed on every scored repeat
 *   (control and control again, all their repeats), plus journeys graduated
 *   earlier. A candidate must pass each of them on every repeat; any drop is
 *   named for the coordinator. With fewer than MIN_REGRESSION_SET journeys
 *   the set is reported but does not gate.
 * - Capability set: every other journey. It is judged on the paired gain in
 *   passed repeats and in steps right against the control, beside the A/A
 *   gap (control against control again) on the same journeys: a change no
 *   bigger than that gap is "no change", not a win or a loss.
 *
 * The rest of the bar (every journey scored, cost by price) stays as in
 * version-delta. Same rule for every version and arm; no journey wording.
 */
import { HOLDOUT_PREFIX, HOLDOUT_REPEATS } from "./holdout";
import type { ParityReport } from "./parity";
import {
  environmentMismatch,
  scoredSide,
  versionDeltaBySet,
} from "./version-delta";

/** Below this many journeys the regression half is shown but never gates. */
export const MIN_REGRESSION_SET = 3;
/** Repeats a kept version needs on a journey before it graduates. */
export const GRADUATION_REPEATS = 3;

type Side = NonNullable<ReturnType<typeof scoredSide>>;
export type Verdict = "gain" | "loss" | "no change";

export interface SplitSet {
  regression: {
    ids: string[];
    /** Fewer journeys than MIN_REGRESSION_SET: shown, not gating. */
    gates: boolean;
    /** Passed on the baseline, failed a repeat on the candidate. */
    dropped: string[];
    /** Not scored on every candidate repeat: no evidence it still passes. */
    incomplete: string[];
  };
  capability: {
    ids: string[];
    /** Missing or short on the control or the candidate. */
    incomplete: string[];
    passes: Paired;
    stepsPassed: Paired;
  };
  /**
   * Journeys not fully scored on every baseline run (control and control
   * again), or with different repeat counts between them. A missing journey
   * would count as zero, so the A/A gap or the regression set would be wrong:
   * the split can't be met while any is listed.
   */
  baselineIncomplete: string[];
  meetsSplit: boolean;
}

export interface Paired {
  control: number;
  candidate: number;
  gain: number;
  /** |control − control again| on the same journeys; null without an A/A run. */
  noise: number | null;
  verdict: Verdict;
}

function sideOf(
  report: ParityReport,
  caseId: string,
  minimumRepeats: number,
  requireRealJev: boolean,
): Side | null {
  const evalCase = report.cases.find((each) => each.caseId === caseId);
  return evalCase
    ? scoredSide(evalCase.results, minimumRepeats, requireRealJev)
    : null;
}

/** A change bigger than the A/A gap is a gain or a loss; anything else isn't. */
export function pairedVerdict(gain: number, noise: number | null): Verdict {
  const floor = noise ?? 0;
  if (gain > floor) return "gain";
  if (gain < -floor) return "loss";
  return "no change";
}

function paired(
  ids: readonly string[],
  value: (side: Side) => number,
  control: (id: string) => Side | null,
  again: ((id: string) => Side | null) | null,
  candidate: (id: string) => Side | null,
): Paired {
  const sum = (sideFor: (id: string) => Side | null) =>
    ids.reduce((total, id) => {
      const side = sideFor(id);
      return total + (side ? value(side) : 0);
    }, 0);
  const base = sum(control);
  const cand = sum(candidate);
  const noise = again ? Math.abs(base - sum(again)) : null;
  // Steps are averages over repeats: compare the rounded figures the report
  // shows, so a float remainder (8.67 vs 8.6666…) is never a gain or a loss.
  // `+ 0` turns -0 into 0, so a tiny negative remainder never prints "-0".
  const round = (value: number) => Math.round(value * 100) / 100 + 0;
  const gain = round(cand - base);
  const floor = noise === null ? null : round(noise);
  return {
    control: round(base),
    candidate: round(cand),
    gain,
    noise: floor,
    verdict: pairedVerdict(gain, floor),
  };
}

/** The split on one set (dev or held-out). */
export function splitSet(input: {
  /** The control first; a second report is the control again (A/A). */
  baselines: readonly ParityReport[];
  candidate: ParityReport;
  ids: readonly string[];
  minimumRepeats: number;
  requireRealJev: boolean;
  /** Journeys graduated earlier: in the regression set whatever the baseline did. */
  graduated?: readonly string[];
}): SplitSet {
  const { baselines, candidate, ids, minimumRepeats, requireRealJev } = input;
  const at = (report: ParityReport) => (id: string) =>
    sideOf(report, id, minimumRepeats, requireRealJev);
  const [first, second] = baselines;
  if (!first) throw new Error("The split bar needs the control run");
  const graduated = new Set(input.graduated ?? []);
  const regressionIds = ids.filter(
    (id) =>
      graduated.has(id) ||
      baselines.every((report) => at(report)(id)?.status === "PASSED"),
  );
  const capabilityIds = ids.filter((id) => !regressionIds.includes(id));
  const candidateAt = at(candidate);
  const dropped = regressionIds.filter(
    (id) => candidateAt(id)?.status === "FAILED",
  );
  const regressionIncomplete = regressionIds.filter((id) => {
    const status = candidateAt(id)?.status;
    return status !== "PASSED" && status !== "FAILED";
  });
  const capabilityIncomplete = capabilityIds.filter((id) =>
    [at(first)(id), candidateAt(id)].some(
      (side) => side === null || side.status === "INCOMPLETE",
    ),
  );
  const baselineIncomplete = ids.filter((id) => {
    const sides = baselines.map((report) => at(report)(id));
    return (
      sides.some((side) => side === null || side.status === "INCOMPLETE") ||
      new Set(sides.map((side) => side?.runs)).size > 1
    );
  });
  const gates = regressionIds.length >= MIN_REGRESSION_SET;
  const againAt = second ? at(second) : null;
  const passes = paired(
    capabilityIds,
    (side) => side.passes,
    at(first),
    againAt,
    candidateAt,
  );
  const stepsPassed = paired(
    capabilityIds,
    (side) => side.stepsPassed,
    at(first),
    againAt,
    candidateAt,
  );
  return {
    regression: {
      ids: regressionIds,
      gates,
      dropped,
      incomplete: regressionIncomplete,
    },
    capability: {
      ids: capabilityIds,
      incomplete: capabilityIncomplete,
      passes,
      stepsPassed,
    },
    baselineIncomplete,
    meetsSplit:
      baselineIncomplete.length === 0 &&
      (!gates || (dropped.length === 0 && regressionIncomplete.length === 0)) &&
      capabilityIncomplete.length === 0 &&
      passes.verdict !== "loss" &&
      stepsPassed.verdict !== "loss",
  };
}

function nonEmptyString(value: unknown): string | null {
  return typeof value === "string" && value.trim().length > 0
    ? value.trim()
    : null;
}

function runModelVersion(
  report: ParityReport,
  key: "sokoBotVersionId" | "cusoVersionId",
): string | null {
  const models = report.run?.models;
  if (!models || typeof models !== "object" || Array.isArray(models)) {
    return null;
  }
  return nonEmptyString((models as Record<string, unknown>)[key]);
}

/**
 * Why an A/A run can't serve as the control again, or null. Beyond matching
 * environment, judge mode, and real Jev, an A/A run must record the same
 * commit and both bot versions as control so a different pin or arm can never
 * inflate the noise floor and mask a real loss.
 */
export function aaMismatch(
  control: ParityReport,
  again: ParityReport,
): string | null {
  const envProblem = environmentMismatch(control, again);
  if (envProblem) return envProblem;

  const [beforeCommit, afterCommit] = [control, again].map((report) =>
    nonEmptyString(report.run?.commitSha),
  );
  if (!beforeCommit || !afterCommit)
    return "a baseline report has no recorded commitSha, so the A/A run can't be tied to the same commit";
  if (beforeCommit !== afterCommit)
    return `the baseline runs come from different commits (${beforeCommit} vs ${afterCommit})`;

  const [beforeSokoBot, afterSokoBot] = [control, again].map((report) =>
    runModelVersion(report, "sokoBotVersionId"),
  );
  if (!beforeSokoBot || !afterSokoBot)
    return "a baseline report has no recorded sokoBotVersionId, so the A/A run can't be checked against control";
  if (beforeSokoBot !== afterSokoBot)
    return `the baseline runs used different Soko Bot versions (${beforeSokoBot} vs ${afterSokoBot})`;

  const [beforeCuso, afterCuso] = [control, again].map((report) =>
    runModelVersion(report, "cusoVersionId"),
  );
  if (!beforeCuso || !afterCuso)
    return "a baseline report has no recorded cusoVersionId, so the A/A run can't be checked against control";
  if (beforeCuso !== afterCuso)
    return `the baseline runs used different Cuso versions (${beforeCuso} vs ${afterCuso})`;

  return null;
}

/**
 * The split bar on the dev and held-out sets. It must hold on both, with the
 * old bar's completeness and B6 cost checks against the control.
 */
export function splitBarBySet(input: {
  baselines: readonly ParityReport[];
  candidate: ParityReport;
  devJourneyIds: readonly string[];
  holdoutJourneyIds?: readonly string[];
  graduated?: readonly string[];
}): {
  dev: SplitSet;
  holdout: SplitSet | null;
  environmentProblem: string | null;
  /** Why the A/A run can't serve as the noise floor (environment, judge, commit or bot versions), or null. */
  aaProblem: string | null;
  completeAndCost: boolean;
  meetsBar: boolean;
} {
  const [control, ...extras] = input.baselines;
  if (!control) throw new Error("The split bar needs the control run");
  // The A/A run must be the control again: same environment and judge, real
  // Jev, same commit and both bot versions. Its journeys and repeats are
  // checked per set (baselineIncomplete). Never feed a mismatched A/A into the
  // split, so it cannot turn a loss into "no change".
  const aaProblem =
    extras
      .map((extra) => aaMismatch(control, extra))
      .find((problem) => problem !== null) ?? null;
  const trustedBaselines = aaProblem === null ? input.baselines : [control];
  const holdoutIds = input.holdoutJourneyIds ?? [];
  const old = versionDeltaBySet(
    control,
    input.candidate,
    input.devJourneyIds,
    holdoutIds,
  );
  const requireRealJev = [control, input.candidate].some(
    (report) => report.run?.environment === "local-chatgpt-plan-real-jev",
  );
  const only = (report: ParityReport, holdout: boolean): ParityReport => ({
    ...report,
    cases: report.cases.filter(
      (evalCase) => evalCase.caseId.startsWith(HOLDOUT_PREFIX) === holdout,
    ),
  });
  const on = (holdout: boolean, ids: readonly string[], repeats: number) =>
    splitSet({
      baselines: trustedBaselines.map((report) => only(report, holdout)),
      candidate: only(input.candidate, holdout),
      ids,
      minimumRepeats: repeats,
      requireRealJev,
      graduated: input.graduated,
    });
  const dev = on(false, input.devJourneyIds, 1);
  const holdout =
    old.holdout && holdoutIds.length
      ? on(true, holdoutIds, HOLDOUT_REPEATS)
      : null;
  const completeAndCost =
    old.dev.checks.complete &&
    old.dev.checks.cost &&
    Boolean(old.holdout?.checks.complete && old.holdout.checks.cost);
  return {
    dev,
    holdout,
    environmentProblem: old.environmentProblem,
    aaProblem,
    completeAndCost,
    meetsBar:
      old.environmentProblem === null &&
      aaProblem === null &&
      completeAndCost &&
      dev.meetsSplit &&
      Boolean(holdout?.meetsSplit),
  };
}

/**
 * Capability journeys a kept version now passes reliably: at least
 * GRADUATION_REPEATS scored repeats across its kept runs, every one passed.
 * They join the regression set; nothing moves back without the coordinator.
 */
export function graduates(
  keptRuns: readonly ParityReport[],
  capabilityIds: readonly string[],
  requireRealJev = true,
): string[] {
  return capabilityIds.filter((id) => {
    const sides = keptRuns
      .map((report) => sideOf(report, id, 1, requireRealJev))
      .filter((side): side is Side => side !== null);
    const runs = sides.reduce((sum, side) => sum + side.runs, 0);
    return (
      runs >= GRADUATION_REPEATS &&
      sides.every((side) => side.unscored === 0 && side.passes === side.runs)
    );
  });
}
