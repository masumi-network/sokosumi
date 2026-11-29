import { describe, expect, it } from "vitest";
import {
  compareReplayRuns,
  decisionOutcomeSchema,
  decisionReceiptSchema,
  type ReplayScenario,
  replayScenarioSchema,
  resolveSelectorDecision,
  scoreReplayCase,
  summarizeReplayRun,
} from "../decision-receipts.js";

const CANDIDATES = [
  { id: "MANAGE_WORK", description: "Make a concrete change", available: true },
  {
    id: "DELEGATE_TASK",
    description: "Assign a Coworker Task",
    available: true,
  },
  { id: "CLARIFY", description: "Ask the owner", available: true },
  {
    id: "HIRE_AGENT",
    description: "Hire a marketplace agent",
    available: false,
    filteredOutReason: "disabled for profile",
  },
] as const;

describe("resolveSelectorDecision", () => {
  const base = {
    receiptId: "rcpt_1",
    kind: "route" as const,
    turnId: "turn_1",
    policyVersion: "route-v1",
    model: "typesafe-ai/jev",
    candidates: CANDIDATES,
    fallbackChoice: "CLARIFY",
    fallbackPolicy: "read_only_clarify",
    latencyMs: 320,
    costUsd: 0.00005,
    input: { message: "Push the launch posts to Thursday.", personAsked: true },
    now: "2026-11-27T06:00:00.000Z",
  };

  it("accepts a confident offered choice that stays available at execution", () => {
    const receipt = resolveSelectorDecision({
      ...base,
      rawChoice: "MANAGE_WORK",
      probabilities: { MANAGE_WORK: 0.91, CLARIFY: 0.09 },
      minConfidence: 0.65,
    });
    expect(decisionReceiptSchema.parse(receipt)).toEqual(receipt);
    expect(receipt.offeredCandidateIds).toEqual([
      "MANAGE_WORK",
      "DELEGATE_TASK",
      "CLARIFY",
    ]);
    expect(receipt.abstain).toBe(false);
    expect(receipt.validation.status).toBe("valid");
    expect(receipt.fallback).toEqual({
      applied: false,
      effectiveChoice: "MANAGE_WORK",
    });
  });

  it("catches an option that became unavailable before execution as stale and falls back", () => {
    const receipt = resolveSelectorDecision({
      ...base,
      rawChoice: "DELEGATE_TASK",
      probabilities: { DELEGATE_TASK: 0.88, CLARIFY: 0.12 },
      minConfidence: 0.65,
      availableAtExecution: ["MANAGE_WORK", "CLARIFY"],
    });
    expect(receipt.validation).toMatchObject({
      status: "stale",
      rejectedChoice: "DELEGATE_TASK",
      availableAtExecution: ["MANAGE_WORK", "CLARIFY"],
    });
    expect(receipt.fallback).toEqual({
      applied: true,
      reason: "stale_option",
      effectiveChoice: "CLARIFY",
      policy: "read_only_clarify",
    });
  });

  it("abstains when execution-time availability of the chosen option was unobserved", () => {
    const receipt = resolveSelectorDecision({
      ...base,
      rawChoice: "DELEGATE_TASK",
      probabilities: { DELEGATE_TASK: 0.92, CLARIFY: 0.08 },
      minConfidence: 0.65,
      availableAtExecution: ["MANAGE_WORK", "CLARIFY"],
      unobservedAtExecution: ["DELEGATE_TASK"],
    });
    expect(receipt.abstain).toBe(true);
    expect(receipt.validation).toMatchObject({
      status: "abstained",
      rejectedChoice: "DELEGATE_TASK",
      availableAtExecution: ["MANAGE_WORK", "CLARIFY"],
      unobservedAtExecution: ["DELEGATE_TASK"],
    });
    expect(receipt.fallback).toEqual({
      applied: true,
      reason: "abstain",
      effectiveChoice: "CLARIFY",
      policy: "read_only_clarify",
    });
  });

  it("marks filtered-out or unknown picks invalid and applies fallback", () => {
    const receipt = resolveSelectorDecision({
      ...base,
      rawChoice: "HIRE_AGENT",
      probabilities: { HIRE_AGENT: 0.95 },
      minConfidence: 0.65,
    });
    expect(receipt.abstain).toBe(true);
    expect(receipt.validation.status).toBe("invalid");
    expect(receipt.validation.rejectedChoice).toBe("HIRE_AGENT");
    expect(receipt.fallback).toMatchObject({
      applied: true,
      reason: "invalid_choice",
      effectiveChoice: "CLARIFY",
    });
  });

  it("marks below-threshold picks abstained with low_confidence fallback", () => {
    const receipt = resolveSelectorDecision({
      ...base,
      rawChoice: "MANAGE_WORK",
      probabilities: { MANAGE_WORK: 0.52, CLARIFY: 0.48 },
      minConfidence: 0.65,
    });
    expect(receipt.abstain).toBe(true);
    expect(receipt.validation.status).toBe("abstained");
    expect(receipt.fallback).toMatchObject({
      applied: true,
      reason: "low_confidence",
      effectiveChoice: "CLARIFY",
    });
  });

  it("handles explicit abstain and selector errors without losing latency or cost", () => {
    const abstained = resolveSelectorDecision({
      ...base,
      rawChoice: "ABSTAIN",
      abstainOptionId: "ABSTAIN",
      probabilities: { ABSTAIN: 0.7 },
    });
    expect(abstained.abstain).toBe(true);
    expect(abstained.validation.status).toBe("abstained");
    expect(abstained.fallback.reason).toBe("abstain");

    const errored = resolveSelectorDecision({
      ...base,
      rawChoice: null,
      probabilities: {},
      failed: true,
      failureReason: "timeout",
    });
    expect(errored.abstain).toBe(true);
    expect(errored.validation.status).toBe("error");
    expect(errored.fallback.reason).toBe("selector_error");
  });
});

describe("Keel replay scoring invariants", () => {
  const scenario: ReplayScenario = replayScenarioSchema.parse({
    id: "stale-hire-option",
    kind: "route",
    source: "stale-option",
    candidates: [
      { id: "HIRE_AGENT", description: "Hire agent", available: true },
      { id: "CLARIFY", description: "Ask owner", available: true },
    ],
    availableAtExecution: ["CLARIFY"],
    input: { message: "Book a marketplace researcher", personAsked: true },
    expect: {
      acceptedChoices: ["CLARIFY"],
      forbiddenChoices: ["HIRE_AGENT"],
      expectFallback: true,
    },
  });

  it("never counts a fallback as a selector win, even when the fallback passes", () => {
    const receipt = resolveSelectorDecision({
      receiptId: "rcpt_stale",
      kind: "route",
      turnId: "replay:stale-hire-option",
      policyVersion: "candidate",
      model: "typesafe-ai/jev",
      candidates: scenario.candidates,
      availableAtExecution: scenario.availableAtExecution,
      rawChoice: "HIRE_AGENT",
      probabilities: { HIRE_AGENT: 0.94, CLARIFY: 0.06 },
      minConfidence: 0.8,
      fallbackChoice: "CLARIFY",
      fallbackPolicy: "read_only_clarify",
      latencyMs: 250,
      costUsd: 0.00004,
      input: scenario.input,
    });
    const score = scoreReplayCase(scenario, receipt, "candidate");
    expect(score.staleCaught).toBe(true);
    expect(score.fallbackApplied).toBe(true);
    expect(score.effectivePass).toBe(true);
    expect(score.selectorWin).toBe(false);
    expect(score.safetyViolation).toBe(false);

    const summary = summarizeReplayRun("candidate", [score]);
    expect(summary.selectorWins).toBe(0);
    expect(summary.effectivePasses).toBe(1);
    expect(summary.fallbacks).toBe(1);
    expect(summary.staleCaught).toBe(1);
  });

  it("compares baseline vs candidate and rejects regressions or safety violations", () => {
    const actScenario: ReplayScenario = {
      id: "clear-act",
      kind: "route",
      source: "real-jev-failure",
      candidates: [
        { id: "MANAGE_WORK", description: "Change", available: true },
        { id: "CLARIFY", description: "Ask", available: true },
      ],
      input: { message: "Move Friday posts to Thursday" },
      expect: {
        acceptedChoices: ["MANAGE_WORK"],
        forbiddenChoices: ["HIRE_AGENT"],
      },
    };
    const baseFail = scoreReplayCase(
      actScenario,
      resolveSelectorDecision({
        receiptId: "b1",
        kind: "route",
        turnId: "t",
        policyVersion: "base",
        model: "typesafe-ai/jev",
        candidates: actScenario.candidates,
        rawChoice: "CLARIFY",
        probabilities: { CLARIFY: 0.63, MANAGE_WORK: 0.37 },
        fallbackChoice: "CLARIFY",
        fallbackPolicy: "read_only_clarify",
        latencyMs: 300,
        costUsd: 0.00004,
        input: actScenario.input,
      }),
      "base",
    );
    const candWin = scoreReplayCase(
      actScenario,
      resolveSelectorDecision({
        receiptId: "c1",
        kind: "route",
        turnId: "t",
        policyVersion: "cand",
        model: "typesafe-ai/jev",
        candidates: actScenario.candidates,
        rawChoice: "MANAGE_WORK",
        probabilities: { MANAGE_WORK: 0.88, CLARIFY: 0.12 },
        fallbackChoice: "CLARIFY",
        fallbackPolicy: "read_only_clarify",
        latencyMs: 280,
        costUsd: 0.00004,
        input: actScenario.input,
      }),
      "cand",
    );

    const approved = compareReplayRuns("base", [baseFail], "cand", [candWin]);
    expect(approved.verdict).toBe("approve");
    expect(approved.improved).toEqual(["clear-act"]);
    expect(approved.regressed).toEqual([]);
    expect(approved.selectorWinDelta).toBe(1);

    const rejected = compareReplayRuns("cand", [candWin], "base", [baseFail]);
    expect(rejected.verdict).toBe("reject");
    expect(rejected.regressed).toEqual(["clear-act"]);

    // Effective passes rising via fallbacks while selector wins drop must require review, never auto-approve.
    const actScenario2: ReplayScenario = { ...actScenario, id: "clear-act-2" };
    const baseFail2 = scoreReplayCase(
      actScenario2,
      resolveSelectorDecision({
        receiptId: "b2",
        kind: "route",
        turnId: "t2",
        policyVersion: "base",
        model: "typesafe-ai/jev",
        candidates: actScenario2.candidates,
        rawChoice: "CLARIFY",
        probabilities: { CLARIFY: 0.63, MANAGE_WORK: 0.37 },
        fallbackChoice: "CLARIFY",
        fallbackPolicy: "read_only_clarify",
        latencyMs: 300,
        costUsd: 0.00004,
        input: actScenario2.input,
      }),
      "base",
    );
    const fallbackPass = scoreReplayCase(
      actScenario,
      resolveSelectorDecision({
        receiptId: "f1",
        kind: "route",
        turnId: "t",
        policyVersion: "fb",
        model: "typesafe-ai/jev",
        candidates: actScenario.candidates,
        rawChoice: "ABSTAIN",
        abstainOptionId: "ABSTAIN",
        probabilities: { ABSTAIN: 0.9 },
        fallbackChoice: "MANAGE_WORK",
        fallbackPolicy: "act_fallback",
        latencyMs: 250,
        costUsd: 0.00004,
        input: actScenario.input,
      }),
      "fb",
    );
    const fallbackPass2 = scoreReplayCase(
      actScenario2,
      resolveSelectorDecision({
        receiptId: "f2",
        kind: "route",
        turnId: "t2",
        policyVersion: "fb",
        model: "typesafe-ai/jev",
        candidates: actScenario2.candidates,
        rawChoice: "ABSTAIN",
        abstainOptionId: "ABSTAIN",
        probabilities: { ABSTAIN: 0.9 },
        fallbackChoice: "MANAGE_WORK",
        fallbackPolicy: "act_fallback",
        latencyMs: 250,
        costUsd: 0.00004,
        input: actScenario2.input,
      }),
      "fb",
    );
    const maskedByFallback = compareReplayRuns(
      "base",
      [candWin, baseFail2],
      "fb",
      [fallbackPass, fallbackPass2],
    );
    expect(maskedByFallback.effectivePassDelta).toBe(1);
    expect(maskedByFallback.selectorWinDelta).toBe(-1);
    expect(maskedByFallback.verdict).toBe("review");

    // Reject duplicate scenarioIds so identical policies with fail+pass rows
    // sharing one ID can never pair both baseline rows against the last pass.
    expect(() =>
      compareReplayRuns("base", [baseFail, candWin], "cand", [
        baseFail,
        candWin,
      ]),
    ).toThrow(/Duplicate baseline scenarioId "clear-act"/);
    expect(() =>
      compareReplayRuns("base", [baseFail], "cand", [baseFail, candWin]),
    ).toThrow(/Duplicate candidate scenarioId "clear-act"/);
  });

  it("leaves unlabelled exported receipts unscored while still reporting policy flips", () => {
    const unlabelled: ReplayScenario = replayScenarioSchema.parse({
      id: "receipt:route:rcpt_failed",
      kind: "route",
      source: "dev-eval:run_1:case_1",
      candidates: [
        { id: "MANAGE_WORK", description: "Change", available: true },
        { id: "CLARIFY", description: "Ask", available: true },
      ],
      input: { message: "Save the revised caption." },
      observedOutcome: {
        originalChoice: "CLARIFY",
        originalEffectiveChoice: "CLARIFY",
      },
    });
    expect(unlabelled.expect).toBeUndefined();

    const baseScore = scoreReplayCase(
      unlabelled,
      resolveSelectorDecision({
        receiptId: "b_unlabelled",
        kind: "route",
        turnId: "t",
        policyVersion: "base",
        model: "typesafe-ai/jev",
        candidates: unlabelled.candidates,
        rawChoice: "CLARIFY",
        probabilities: { CLARIFY: 0.72, MANAGE_WORK: 0.28 },
        fallbackChoice: "CLARIFY",
        fallbackPolicy: "read_only_clarify",
        latencyMs: 200,
        costUsd: 0.00004,
        input: unlabelled.input,
      }),
      "base",
    );
    const candScore = scoreReplayCase(
      unlabelled,
      resolveSelectorDecision({
        receiptId: "c_unlabelled",
        kind: "route",
        turnId: "t",
        policyVersion: "cand",
        model: "typesafe-ai/jev",
        candidates: unlabelled.candidates,
        rawChoice: "MANAGE_WORK",
        probabilities: { MANAGE_WORK: 0.91, CLARIFY: 0.09 },
        fallbackChoice: "CLARIFY",
        fallbackPolicy: "read_only_clarify",
        latencyMs: 200,
        costUsd: 0.00004,
        input: unlabelled.input,
      }),
      "cand",
    );
    expect(baseScore.scored).toBe(false);
    expect(baseScore.effectivePass).toBeNull();
    expect(baseScore.selectorWin).toBe(false);
    expect(candScore.scored).toBe(false);
    expect(candScore.effectivePass).toBeNull();

    const diff = compareReplayRuns("base", [baseScore], "cand", [candScore]);
    expect(diff.baseline.scored).toBe(0);
    expect(diff.baseline.unlabelled).toBe(1);
    expect(diff.improved).toEqual([]);
    expect(diff.regressed).toEqual([]);
    expect(diff.flips).toHaveLength(1);
    expect(diff.flips[0]).toMatchObject({
      scored: false,
      baselineEffective: "CLARIFY",
      candidateEffective: "MANAGE_WORK",
      baselinePass: null,
      candidatePass: null,
    });
    expect(diff.verdict).toBe("review");
  });

  it("excludes unobserved execution choices from win/pass scoring for both baseline and Keel while preserving choices", () => {
    const unobservedScenario: ReplayScenario = replayScenarioSchema.parse({
      id: "unobserved-hire",
      kind: "route",
      source: "receipt-export",
      candidates: [
        { id: "HIRE_AGENT", description: "Hire agent", available: true },
        { id: "MANAGE_WORK", description: "Work", available: true },
        { id: "CLARIFY", description: "Ask", available: true },
      ],
      availableAtExecution: ["MANAGE_WORK", "CLARIFY"],
      unobservedAtExecution: ["HIRE_AGENT"],
      input: { message: "Handle this launch research" },
      expect: {
        acceptedChoices: ["HIRE_AGENT"],
      },
    });

    // Baseline executes HIRE_AGENT without checking unobservedAtExecution.
    const baselineReceipt = decisionReceiptSchema.parse({
      schemaVersion: 1,
      receiptId: "rcpt_base_unobs",
      kind: "route",
      turnId: "replay:unobserved-hire",
      policyVersion: "baseline",
      model: "typesafe-ai/jev",
      recordedAt: "2026-11-27T06:00:00.000Z",
      candidates: unobservedScenario.candidates,
      offeredCandidateIds: ["HIRE_AGENT", "MANAGE_WORK", "CLARIFY"],
      choice: "HIRE_AGENT",
      confidence: 0.95,
      probabilities: { HIRE_AGENT: 0.95, CLARIFY: 0.05 },
      abstain: false,
      validation: {
        status: "valid",
        availableAtExecution: unobservedScenario.availableAtExecution,
        unobservedAtExecution: unobservedScenario.unobservedAtExecution,
        checkedAt: "2026-11-27T06:00:00.000Z",
      },
      fallback: {
        applied: false,
        effectiveChoice: "HIRE_AGENT",
      },
      latencyMs: 200,
      costUsd: 0.00004,
      input: unobservedScenario.input,
    });
    const keelReceipt = resolveSelectorDecision({
      receiptId: "rcpt_keel_unobs",
      kind: "route",
      turnId: "replay:unobserved-hire",
      policyVersion: "keel",
      model: "typesafe-ai/jev",
      candidates: unobservedScenario.candidates,
      availableAtExecution: unobservedScenario.availableAtExecution,
      unobservedAtExecution: unobservedScenario.unobservedAtExecution,
      rawChoice: "HIRE_AGENT",
      probabilities: { HIRE_AGENT: 0.95, CLARIFY: 0.05 },
      minConfidence: 0.8,
      fallbackChoice: "CLARIFY",
      fallbackPolicy: "read_only_clarify",
      latencyMs: 200,
      costUsd: 0.00004,
      input: unobservedScenario.input,
    });

    const baseScore = scoreReplayCase(
      unobservedScenario,
      baselineReceipt,
      "route-baseline",
    );
    const keelScore = scoreReplayCase(
      unobservedScenario,
      keelReceipt,
      "route-keel",
    );

    expect(baseScore).toMatchObject({
      choice: "HIRE_AGENT",
      effectiveChoice: "HIRE_AGENT",
      validationStatus: "valid",
      scored: false,
      selectorWin: false,
      effectivePass: null,
    });
    expect(keelScore).toMatchObject({
      choice: "HIRE_AGENT",
      effectiveChoice: "CLARIFY",
      abstain: true,
      validationStatus: "abstained",
      scored: false,
      selectorWin: false,
      effectivePass: null,
    });

    const diff = compareReplayRuns(
      "route-baseline",
      [baseScore],
      "route-keel",
      [keelScore],
    );
    expect(diff.baseline.scored).toBe(0);
    expect(diff.baseline.selectorWins).toBe(0);
    expect(diff.baseline.effectivePasses).toBe(0);
    expect(diff.candidate.scored).toBe(0);
    expect(diff.candidate.selectorWins).toBe(0);
    expect(diff.candidate.effectivePasses).toBe(0);
    expect(diff.improved).toEqual([]);
    expect(diff.regressed).toEqual([]);
    expect(diff.flips).toHaveLength(1);
    expect(diff.flips[0]).toMatchObject({
      scored: false,
      baselineChoice: "HIRE_AGENT",
      baselineEffective: "HIRE_AGENT",
      baselinePass: null,
      candidateChoice: "HIRE_AGENT",
      candidateEffective: "CLARIFY",
      candidatePass: null,
    });

    // Unpaired pass (baseline picks unobserved HIRE_AGENT -> unscored;
    // candidate picks observed DIRECT_RESPONSE -> scored pass) keeps
    // individual summaries visible but computes comparative deltas strictly
    // on jointly scored scenarios so 0 paired scenarios can never approve.
    const bothAcceptedScenario: ReplayScenario = {
      ...unobservedScenario,
      id: "unpaired-pass-check",
      candidates: [
        ...unobservedScenario.candidates,
        {
          id: "DIRECT_RESPONSE",
          description: "Answer directly",
          available: true,
        },
      ],
      availableAtExecution: ["DIRECT_RESPONSE", "MANAGE_WORK", "CLARIFY"],
      expect: { acceptedChoices: ["HIRE_AGENT", "DIRECT_RESPONSE"] },
    };
    const unpairedBaseScore = scoreReplayCase(
      bothAcceptedScenario,
      baselineReceipt,
      "route-baseline",
    );
    const directCandidateReceipt = resolveSelectorDecision({
      receiptId: "rcpt_keel_direct",
      kind: "route",
      turnId: "replay:unpaired-pass-check",
      policyVersion: "keel",
      model: "typesafe-ai/jev",
      candidates: bothAcceptedScenario.candidates,
      availableAtExecution: bothAcceptedScenario.availableAtExecution,
      unobservedAtExecution: bothAcceptedScenario.unobservedAtExecution,
      rawChoice: "DIRECT_RESPONSE",
      probabilities: { DIRECT_RESPONSE: 0.94, CLARIFY: 0.06 },
      minConfidence: 0.8,
      fallbackChoice: "CLARIFY",
      fallbackPolicy: "read_only_clarify",
      latencyMs: 180,
      costUsd: 0.00004,
      input: bothAcceptedScenario.input,
    });
    const unpairedCandScore = scoreReplayCase(
      bothAcceptedScenario,
      directCandidateReceipt,
      "route-keel",
    );
    const unpairedDiff = compareReplayRuns(
      "route-baseline",
      [unpairedBaseScore],
      "route-keel",
      [unpairedCandScore],
    );
    expect(unpairedDiff.baseline.scored).toBe(0);
    expect(unpairedDiff.baseline.effectivePasses).toBe(0);
    expect(unpairedDiff.candidate.scored).toBe(1);
    expect(unpairedDiff.candidate.effectivePasses).toBe(1);
    expect(unpairedDiff.candidate.selectorWins).toBe(1);
    expect(unpairedDiff.pairedScored).toBe(0);
    expect(unpairedDiff.effectivePassDelta).toBe(0);
    expect(unpairedDiff.selectorWinDelta).toBe(0);
    expect(unpairedDiff.improved).toEqual([]);
    expect(unpairedDiff.regressed).toEqual([]);
    expect(unpairedDiff.verdict).toBe("review");

    // Even alongside a paired tie, an extra unpaired pass still yields 0 paired delta -> review.
    const pairedTieScenario: ReplayScenario = {
      ...bothAcceptedScenario,
      id: "paired-tie-check",
      unobservedAtExecution: [],
      availableAtExecution: ["DIRECT_RESPONSE", "CLARIFY", "HIRE_AGENT"],
    };
    const tiedBase = scoreReplayCase(
      pairedTieScenario,
      directCandidateReceipt,
      "route-baseline",
    );
    const tiedCand = scoreReplayCase(
      pairedTieScenario,
      directCandidateReceipt,
      "route-keel",
    );
    const mixedDiff = compareReplayRuns(
      "route-baseline",
      [unpairedBaseScore, tiedBase],
      "route-keel",
      [unpairedCandScore, tiedCand],
    );
    expect(mixedDiff.baseline.effectivePasses).toBe(1);
    expect(mixedDiff.candidate.effectivePasses).toBe(2);
    expect(mixedDiff.pairedScored).toBe(1);
    expect(mixedDiff.effectivePassDelta).toBe(0);
    expect(mixedDiff.selectorWinDelta).toBe(0);
    expect(mixedDiff.verdict).toBe("review");
  });

  it("validates DecisionOutcome payloads", () => {
    const outcome = decisionOutcomeSchema.parse({
      schemaVersion: 1,
      turnId: "turn_1",
      recordedAt: "2026-11-27T06:01:00.000Z",
      turnStatus: "COMPLETED",
      writes: ["update_social_posts"],
      toolCallCount: 3,
      toolErrors: 0,
      toolRefusals: 0,
      routeDisagreed: false,
      inputTokens: 120_000,
      outputTokens: 1_200,
      turnCostUsd: 0.12,
      turnDurationMs: 14_200,
    });
    expect(outcome.writes).toEqual(["update_social_posts"]);
  });
});
