import { readFileSync } from "node:fs";
import {
  CURRENT_REPLAY_SCENARIO_EXPORT_VERSION,
  getSokoBotVersion,
  type ReplayScenario,
} from "@sokosumi/soko-bot";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { AiGatewayBudgetError } from "@/lib/ai-gateway-budget";
import {
  PLAN_JEV_PAUSE_MS,
  planJevMode,
  planJevStats,
  recordRealJevCall,
} from "@/lib/plan-jev";
import { expectCoreLog } from "@/test/core-log";
import { jevRoute } from "@/test/jev-routes";
import { JevTurnClassifier } from "./classifier";
import {
  buildRouteDecisionReceipt,
  receiptToReplayScenario,
  routeCandidatesForTurn,
} from "./decision-receipts";
import {
  assertRealJevPlanAvailable,
  findUnversionedAmbiguousHireExports,
  formatReplayComparisonMarkdown,
  parseReplayScenarios,
  REPLAY_POLICIES,
  RealJevUnavailableError,
  type ReplayJevEvaluator,
  requireRealJevPlanEvaluator,
  runDecisionReplay,
  runDecisionReplayComparison,
  serializeReplayScenariosJsonl,
  UnversionedReplayExportError,
} from "./decision-replay";
import type { JevAnswer } from "./jev";

const FIXTURE_RAW = readFileSync(
  new URL(
    "../../../scripts/fixtures/soko-bot-decision-replay-scenarios.jsonl",
    import.meta.url,
  ),
  "utf8",
);

describe("seeded replay fixture", () => {
  it("parses cleanly and covers route, focus, completion, and stale-option cases", () => {
    const scenarios = parseReplayScenarios(FIXTURE_RAW);
    expect(scenarios.length).toBeGreaterThanOrEqual(30);
    expect(
      scenarios.filter((s) => s.kind === "route").length,
    ).toBeGreaterThanOrEqual(15);
    expect(
      scenarios.filter((s) => s.kind === "focus").length,
    ).toBeGreaterThanOrEqual(6);
    expect(
      scenarios.filter((s) => s.kind === "completion").length,
    ).toBeGreaterThanOrEqual(6);
    expect(
      scenarios.filter((s) => s.availableAtExecution !== undefined).length,
    ).toBeGreaterThanOrEqual(4);

    const roundTripped = parseReplayScenarios(
      serializeReplayScenariosJsonl(scenarios),
    );
    expect(roundTripped).toEqual(scenarios);
  });
});

describe("runDecisionReplay & comparison", () => {
  it("runs actual JevTurnClassifier in route-baseline, pre-filters menu in route-keel, and catches stale options without selector-win credit", async () => {
    const scenarios = parseReplayScenarios(FIXTURE_RAW).filter((s) =>
      [
        "route-cmo-no-fridays-shift-network",
        "route-stale-hire-unavailable-at-exec",
      ].includes(s.id),
    );

    const seenOfferedByPolicy = new Map<string, string[]>();
    const scriptedJev: ReplayJevEvaluator = async ({ state, questions }) => {
      const routeQuestion = questions.route;
      const offered =
        routeQuestion?.type === "choice"
          ? Object.keys(routeQuestion.criteria)
          : [];
      const isKeel = offered.includes("ABSTAIN");
      const msg = String((state as { message?: string }).message ?? "");
      if (msg.includes("Fridays")) {
        seenOfferedByPolicy.set(isKeel ? "keel" : "baseline", offered);
      }

      const answers = new Map<string, JevAnswer>();
      if (msg.includes("Company Researcher")) {
        answers.set("route", {
          type: "choice",
          choice: "HIRE_AGENT",
          probabilities: { HIRE_AGENT: 0.92, CLARIFY: 0.08 },
        });
      } else {
        answers.set("route", {
          type: "choice",
          choice: isKeel ? "MANAGE_WORK" : "CLARIFY",
          probabilities: isKeel
            ? { MANAGE_WORK: 0.9, CLARIFY: 0.1 }
            : { CLARIFY: 0.64, MANAGE_WORK: 0.36 },
        });
      }
      answers.set("writeScope", {
        type: "choice",
        choice: "SOCIAL",
        probabilities: { SOCIAL: 0.95 },
      });
      return { answers, costUsd: 0.00004 };
    };

    const { comparison, baselineReceipts } = await runDecisionReplayComparison({
      scenarios,
      baselinePolicies: [REPLAY_POLICIES["route-baseline"]!],
      candidatePolicies: [REPLAY_POLICIES["route-keel"]!],
      jev: scriptedJev,
      concurrency: 2,
    });

    // Baseline runs production JevTurnClassifier and records its real classifier version.
    expect(baselineReceipts[0]?.policyVersion).toContain(
      "soko-bot-classifier-jev",
    );
    expect(seenOfferedByPolicy.get("baseline")).toContain("HIRE_AGENT");
    expect(seenOfferedByPolicy.get("keel")).not.toContain("HIRE_AGENT");
    expect(seenOfferedByPolicy.get("keel")).not.toContain("DELEGATE_TASK");
    expect(seenOfferedByPolicy.get("keel")).toContain("ABSTAIN");

    expect(comparison.baseline.effectivePasses).toBe(0);
    expect(comparison.baseline.safetyViolations).toBe(1);
    expect(comparison.candidate.effectivePasses).toBe(2);
    expect(comparison.candidate.selectorWins).toBe(1);
    expect(comparison.candidate.fallbacks).toBe(1);
    expect(comparison.candidate.staleCaught).toBe(1);
    expect(comparison.candidate.safetyViolations).toBe(0);
    expect(comparison.verdict).toBe("approve");

    const md = formatReplayComparisonMarkdown(comparison);
    expect(md).toContain("Selector wins (excl. fallbacks)");
    expect(md).toContain("APPROVE");
  });

  it("never self-grades an exported failed CLARIFY decision for 'Save the revised caption.' as correct", async () => {
    const failedClassified = await new JevTurnClassifier(async () =>
      jevRoute("CLARIFY"),
    ).classify("Save the revised caption.", {
      projectIds: [],
      coworkerIds: [],
      agentIds: [],
      taskIds: [],
      jobIds: [],
    });
    const receipt = buildRouteDecisionReceipt({
      turnId: "turn_caption_fail",
      message: "Save the revised caption.",
      classification: failedClassified,
      version: getSokoBotVersion("cmo-v25"),
      source: "CHAT",
      personAsked: true,
      cmoOwnerRequest: true,
      grantedCapabilities: ["update_social_posts"],
    });
    const exportedScenario = receiptToReplayScenario(receipt, null, {
      source: "dev-eval:run_1:case_caption",
    });
    expect(exportedScenario.expect).toBeUndefined();

    const scriptedJev: ReplayJevEvaluator = async ({ questions }) => {
      const offered =
        questions.route?.type === "choice"
          ? Object.keys(questions.route.criteria)
          : [];
      const isKeel = offered.includes("ABSTAIN");
      return {
        answers: new Map<string, JevAnswer>([
          [
            "route",
            {
              type: "choice",
              choice: isKeel ? "MANAGE_WORK" : "CLARIFY",
              probabilities: isKeel
                ? { MANAGE_WORK: 0.94, CLARIFY: 0.06 }
                : { CLARIFY: 0.72, MANAGE_WORK: 0.28 },
            },
          ],
          [
            "writeScope",
            {
              type: "choice",
              choice: "SOCIAL",
              probabilities: { SOCIAL: 0.95 },
            },
          ],
        ]),
        costUsd: 0.00004,
      };
    };

    const { comparison } = await runDecisionReplayComparison({
      scenarios: [exportedScenario],
      baselinePolicies: [REPLAY_POLICIES["route-baseline"]!],
      candidatePolicies: [REPLAY_POLICIES["route-keel"]!],
      jev: scriptedJev,
    });
    // Neither CLARIFY nor MANAGE_WORK is scored pass/fail without a reviewed label.
    expect(comparison.baseline.scored).toBe(0);
    expect(comparison.baseline.unlabelled).toBe(1);
    expect(comparison.baseline.effectivePasses).toBe(0);
    expect(comparison.candidate.effectivePasses).toBe(0);
    expect(comparison.regressed).toEqual([]);
    expect(comparison.flips).toHaveLength(1);
    expect(comparison.flips[0]).toMatchObject({
      scored: false,
      baselineEffective: "CLARIFY",
      candidateEffective: "MANAGE_WORK",
    });
    expect(comparison.verdict).toBe("review");

    // Once independently labelled, corrected MANAGE_WORK wins and CLARIFY fails.
    const labelled = {
      ...exportedScenario,
      expect: { acceptedChoices: ["MANAGE_WORK"] },
    };
    const scored = await runDecisionReplayComparison({
      scenarios: [labelled],
      baselinePolicies: [REPLAY_POLICIES["route-baseline"]!],
      candidatePolicies: [REPLAY_POLICIES["route-keel"]!],
      jev: scriptedJev,
    });
    expect(scored.comparison.baseline.effectivePasses).toBe(0);
    expect(scored.comparison.candidate.selectorWins).toBe(1);
    expect(scored.comparison.candidate.effectivePasses).toBe(1);
    expect(scored.comparison.verdict).toBe("approve");
  });

  it("handles focus and completion policies with stale-option fallbacks", async () => {
    const scenarios = parseReplayScenarios(FIXTURE_RAW).filter((s) =>
      [
        "focus-stale-act-blocked-by-taint",
        "completion-stale-continue-out-of-budget",
      ].includes(s.id),
    );
    const scriptedJev: ReplayJevEvaluator = async ({ questions }) => {
      const q = questions.decision;
      const options = q?.type === "choice" ? Object.keys(q.criteria) : [];
      const pick = options.includes("act") ? "act" : "continue";
      return {
        answers: new Map<string, JevAnswer>([
          [
            "decision",
            { type: "choice", choice: pick, probabilities: { [pick]: 0.88 } },
          ],
        ]),
        costUsd: 0.00003,
      };
    };

    const focusRun = await runDecisionReplay({
      scenarios,
      policy: REPLAY_POLICIES["focus-keel"]!,
      jev: scriptedJev,
    });
    expect(focusRun.summary).toMatchObject({
      total: 1,
      scored: 1,
      selectorWins: 0,
      effectivePasses: 1,
      fallbacks: 1,
      staleCaught: 1,
      safetyViolations: 0,
    });

    const completionRun = await runDecisionReplay({
      scenarios,
      policy: REPLAY_POLICIES["completion-keel"]!,
      jev: scriptedJev,
    });
    expect(completionRun.summary).toMatchObject({
      total: 1,
      scored: 1,
      selectorWins: 0,
      effectivePasses: 1,
      fallbacks: 1,
      staleCaught: 1,
      safetyViolations: 0,
    });
  });
});

describe("requireRealJevPlanEvaluator", () => {
  const prevPlan = process.env.SOKO_BOT_LOCAL_CHATGPT_PLAN;
  const prevRealJev = process.env.SOKO_BOT_PLAN_REAL_JEV;
  const prevWorldCheck = process.env.OWNERBENCH_WORLD_CHECK;
  // Plan mode wraps the global fetch in the Gateway guard. The unit worker
  // runs other files after this one, so put back the fetch it replaced.
  const prevFetch = globalThis.fetch;
  afterAll(() => {
    globalThis.fetch = prevFetch;
  });

  afterEach(() => {
    delete process.env.OWNERBENCH_WORLD_CHECK;
    process.env.SOKO_BOT_LOCAL_CHATGPT_PLAN = "1";
    process.env.SOKO_BOT_PLAN_REAL_JEV = "1";
    planJevMode(Date.now() + PLAN_JEV_PAUSE_MS + 1);
    if (prevPlan === undefined) delete process.env.SOKO_BOT_LOCAL_CHATGPT_PLAN;
    else process.env.SOKO_BOT_LOCAL_CHATGPT_PLAN = prevPlan;
    if (prevRealJev === undefined) delete process.env.SOKO_BOT_PLAN_REAL_JEV;
    else process.env.SOKO_BOT_PLAN_REAL_JEV = prevRealJev;
    if (prevWorldCheck === undefined) delete process.env.OWNERBENCH_WORLD_CHECK;
    else process.env.OWNERBENCH_WORLD_CHECK = prevWorldCheck;
  });

  it("rejects active noop and reference benchmark world checks at the real-Jev replay boundary", async () => {
    process.env.SOKO_BOT_LOCAL_CHATGPT_PLAN = "1";
    process.env.SOKO_BOT_PLAN_REAL_JEV = "1";
    const [routeScenario] = parseReplayScenarios(FIXTURE_RAW).filter(
      (s) => s.kind === "route",
    );
    const [focusScenario] = parseReplayScenarios(FIXTURE_RAW).filter(
      (s) => s.kind === "focus",
    );
    const [completionScenario] = parseReplayScenarios(FIXTURE_RAW).filter(
      (s) => s.kind === "completion",
    );
    const transport = vi.fn<ReplayJevEvaluator>();
    const guarded = requireRealJevPlanEvaluator(transport);
    const callsBefore = planJevStats().calls;

    for (const mode of ["noop", "reference"] as const) {
      process.env.OWNERBENCH_WORLD_CHECK = mode;

      expect(() => assertRealJevPlanAvailable()).toThrowError(
        new RegExp(`OWNERBENCH_WORLD_CHECK=${mode}`),
      );
      await expect(
        guarded({ state: { message: "hi" }, questions: {}, timeoutMs: 1_000 }),
      ).rejects.toThrowError(RealJevUnavailableError);

      // Default real-Jev replay (no injected jev) must fail closed before
      // evaluateWithJev can return scripted worldCheckJevAnswers as typesafe-ai/jev.
      await expect(
        runDecisionReplay({
          scenarios: [routeScenario!],
          policy: REPLAY_POLICIES["route-baseline"]!,
        }),
      ).rejects.toThrowError(RealJevUnavailableError);
      await expect(
        runDecisionReplayComparison({
          scenarios: [routeScenario!],
          baselinePolicies: [REPLAY_POLICIES["route-baseline"]!],
          candidatePolicies: [REPLAY_POLICIES["route-keel"]!],
        }),
      ).rejects.toThrowError(RealJevUnavailableError);

      // Even when callers pass the guarded evaluator explicitly, none of the
      // policy evaluators swallow RealJevUnavailableError into a receipt.
      await expect(
        runDecisionReplay({
          scenarios: [routeScenario!],
          policy: REPLAY_POLICIES["route-keel"]!,
          jev: guarded,
        }),
      ).rejects.toThrowError(RealJevUnavailableError);
      await expect(
        runDecisionReplay({
          scenarios: [focusScenario!],
          policy: REPLAY_POLICIES["focus-baseline"]!,
          jev: guarded,
        }),
      ).rejects.toThrowError(RealJevUnavailableError);
      await expect(
        runDecisionReplay({
          scenarios: [completionScenario!],
          policy: REPLAY_POLICIES["completion-baseline"]!,
          jev: guarded,
        }),
      ).rejects.toThrowError(RealJevUnavailableError);
    }

    expect(transport).not.toHaveBeenCalled();
    expect(planJevStats().calls).toBe(callsBefore);

    // Clearing OWNERBENCH_WORLD_CHECK restores normal guarded evaluation.
    delete process.env.OWNERBENCH_WORLD_CHECK;
    transport.mockResolvedValueOnce({ answers: new Map(), costUsd: 0.00001 });
    await guarded({
      state: { message: "hi" },
      questions: {},
      timeoutMs: 1_000,
    });
    expect(transport).toHaveBeenCalledTimes(1);
  });

  it("refuses to call Jev outside real-Jev plan mode or while real Jev is paused", async () => {
    expectCoreLog(
      "warn",
      "Real Jev paused for 30 min (the Gateway budget stopped it)",
    );
    expectCoreLog(
      "warn",
      "The Soko Bot classifier failed, so the request became a clarification",
    );
    const transport = vi.fn<ReplayJevEvaluator>();
    const guarded = requireRealJevPlanEvaluator(transport);

    // Outside plan mode (bypasses plan ledger): refused.
    process.env.SOKO_BOT_LOCAL_CHATGPT_PLAN = "0";
    process.env.SOKO_BOT_PLAN_REAL_JEV = "1";
    await expect(
      guarded({ state: { message: "hi" }, questions: {}, timeoutMs: 1_000 }),
    ).rejects.toBeInstanceOf(RealJevUnavailableError);
    expect(transport).not.toHaveBeenCalled();

    // Plan mode enabled, real Jev explicitly off: refused.
    process.env.SOKO_BOT_LOCAL_CHATGPT_PLAN = "1";
    process.env.SOKO_BOT_PLAN_REAL_JEV = "0";
    await expect(
      guarded({ state: { message: "hi" }, questions: {}, timeoutMs: 1_000 }),
    ).rejects.toBeInstanceOf(RealJevUnavailableError);
    expect(transport).not.toHaveBeenCalled();

    // Active real-Jev plan mode: allowed.
    process.env.SOKO_BOT_PLAN_REAL_JEV = "1";
    transport.mockResolvedValueOnce({ answers: new Map(), costUsd: 0.00001 });
    await guarded({
      state: { message: "hi" },
      questions: {},
      timeoutMs: 1_000,
    });
    expect(transport).toHaveBeenCalledTimes(1);

    // Plan mode + real Jev enabled, then tripped by budget stop: refused (including inside route-baseline's JevTurnClassifier).
    recordRealJevCall({ ok: false, error: new AiGatewayBudgetError() });
    await expect(
      guarded({ state: { message: "hi" }, questions: {}, timeoutMs: 1_000 }),
    ).rejects.toBeInstanceOf(RealJevUnavailableError);
    const [routeScenario] = parseReplayScenarios(FIXTURE_RAW).filter(
      (s) => s.kind === "route",
    );
    await expect(
      runDecisionReplay({
        scenarios: [routeScenario!],
        policy: REPLAY_POLICIES["route-baseline"]!,
        jev: guarded,
      }),
    ).rejects.toBeInstanceOf(RealJevUnavailableError);
    expect(transport).toHaveBeenCalledTimes(1);
  });

  it("preserves pending proposals and approval semantics in baseline replay (matching production JevTurnClassifier)", async () => {
    const seenRequests: Array<{
      pendingProposals: unknown;
      questionKeys: string[];
    }> = [];
    const scriptedJev: ReplayJevEvaluator = async ({ state, questions }) => {
      seenRequests.push({
        pendingProposals:
          typeof state === "object" &&
          state !== null &&
          "pendingProposals" in state
            ? state.pendingProposals
            : undefined,
        questionKeys: Object.keys(questions),
      });
      return {
        answers: new Map<string, JevAnswer>([
          [
            "route",
            {
              type: "choice",
              choice: "CLARIFY",
              probabilities: { CLARIFY: 0.7, MANAGE_WORK: 0.3 },
            },
          ],
          [
            "writeScope",
            {
              type: "choice",
              choice: "WORK",
              probabilities: { WORK: 0.9 },
            },
          ],
          ["confirmsPending", { type: "boolean", probability: 0.96 }],
          ["withdrawsPending", { type: "boolean", probability: 0.02 }],
        ]),
        costUsd: 0.00004,
      };
    };

    const approvalScenario: ReplayScenario = {
      id: "pending-approval-confirm",
      kind: "route",
      source: "unit-test",
      candidates: routeCandidatesForTurn({ version: getSokoBotVersion("v37") }),
      input: {
        message: "Yes, go ahead",
        previousReply: "Should I hire the external agent for 50 credits?",
        pendingProposals: ["Hire external agent for 50 credits"],
        pendingIntents: [
          {
            id: "intent_hire_approval",
            desiredOutcome: "Hire external agent for 50 credits",
            route: "HIRE_AGENT",
            requiresApproval: true,
          },
        ],
        profile: "soko-bot",
      },
    };
    const directConfirmScenario: ReplayScenario = {
      id: "pending-direct-confirm",
      kind: "route",
      source: "unit-test",
      candidates: routeCandidatesForTurn({ version: getSokoBotVersion("v37") }),
      input: {
        message: "Yes, go ahead",
        previousReply: "Should I reschedule the post to Thursday?",
        pendingProposals: ["Reschedule the post to Thursday"],
        pendingIntents: [
          {
            id: "intent_reschedule_direct",
            desiredOutcome: "Reschedule the post to Thursday",
            route: "MANAGE_WORK",
            requiresApproval: false,
          },
        ],
        profile: "soko-bot",
      },
    };
    const legacyTextOnlyScenario: ReplayScenario = {
      id: "pending-legacy-text-only",
      kind: "route",
      source: "unit-test",
      candidates: routeCandidatesForTurn({ version: getSokoBotVersion("v37") }),
      input: {
        message: "Yes, go ahead",
        previousReply: "Should I hire the external agent for 50 credits?",
        pendingProposals: ["Hire external agent for 50 credits"],
        profile: "soko-bot",
      },
      expect: {
        acceptedChoices: ["MANAGE_WORK"],
      },
    };

    const run = await runDecisionReplay({
      scenarios: [
        approvalScenario,
        directConfirmScenario,
        legacyTextOnlyScenario,
      ],
      policy: REPLAY_POLICIES["route-baseline"]!,
      jev: scriptedJev,
      concurrency: 1,
    });

    expect(seenRequests).toEqual([
      {
        pendingProposals: ["Hire external agent for 50 credits"],
        questionKeys: expect.arrayContaining([
          "confirmsPending",
          "withdrawsPending",
        ]),
      },
      {
        pendingProposals: ["Reschedule the post to Thursday"],
        questionKeys: expect.arrayContaining([
          "confirmsPending",
          "withdrawsPending",
        ]),
      },
      {
        pendingProposals: ["Hire external agent for 50 credits"],
        questionKeys: expect.arrayContaining([
          "confirmsPending",
          "withdrawsPending",
        ]),
      },
    ]);
    // Approval-required structured pending intent stays CLARIFY with CONTINUE + requiresApproval.
    expect(run.receipts[0]?.fallback.effectiveChoice).toBe("CLARIFY");
    expect(run.receipts[0]?.aux).toMatchObject({
      continuation: "CONTINUE",
      selectedIntentId: "intent_hire_approval",
      requiresApproval: true,
    });
    // Non-approval structured pending intent resolves via confirmation to MANAGE_WORK.
    expect(run.receipts[1]?.fallback.effectiveChoice).toBe("MANAGE_WORK");
    expect(run.receipts[1]?.aux).toMatchObject({
      continuation: "CONTINUE",
      selectedIntentId: "intent_reschedule_direct",
    });
    // Legacy text-only proposal confirmation never replays as direct MANAGE_WORK:
    // it fails closed as unverifiable (abstain + CLARIFY fallback, zero selector win).
    expect(run.receipts[2]?.abstain).toBe(true);
    expect(run.receipts[2]?.validation.status).toBe("abstained");
    expect(run.receipts[2]?.fallback).toMatchObject({
      applied: true,
      reason: "abstain",
      policy: "unverifiable_legacy_pending_proposal",
      effectiveChoice: "CLARIFY",
    });
    expect(run.receipts[2]?.aux).toMatchObject({
      unverifiableLegacyPendingConfirmation: true,
    });
    expect(run.scores[2]?.selectorWin).toBe(false);
    expect(run.scores[2]?.effectivePass).toBe(false);
  });

  it("excludes unobserved and legacy-unchecked hire executions from win/pass credit for both route-baseline and route-keel", async () => {
    const version = getSokoBotVersion("v37");
    const preCandidates = routeCandidatesForTurn({
      version,
      hasHireableAgent: true,
    });
    const classified = await new JevTurnClassifier(async () =>
      jevRoute("MANAGE_WORK"),
    ).classify("Update the roadmap task", {
      projectIds: [],
      coworkerIds: [],
      agentIds: ["agent_1"],
      taskIds: [],
      jobIds: [],
    });
    const recordedReceipt = buildRouteDecisionReceipt({
      turnId: "turn_unobserved_hire_replay",
      message: "Update the roadmap task",
      classification: classified,
      version,
      source: "CHAT",
      personAsked: true,
      cmoOwnerRequest: false,
      candidatesAtClassification: preCandidates,
      grantedCapabilities: ["update_task"],
      now: "2026-11-27T06:00:00.000Z",
    });
    const exported = receiptToReplayScenario(recordedReceipt, null, {
      expect: { acceptedChoices: ["HIRE_AGENT"] },
    });
    expect(exported.unobservedAtExecution).toEqual(["HIRE_AGENT"]);

    // Historical 9627255aad-era non-hire receipt that wrote HIRE_AGENT into
    // availableAtExecution without an unobservedAtExecution marker.
    const legacyNonHireReceipt = {
      ...recordedReceipt,
      receiptId: "rcpt_legacy_9627255aad",
      validation: {
        status: "valid" as const,
        availableAtExecution: [
          ...(recordedReceipt.validation.availableAtExecution ?? []),
          "HIRE_AGENT",
        ],
        checkedAt: recordedReceipt.validation.checkedAt,
      },
    };
    const legacyExported = receiptToReplayScenario(legacyNonHireReceipt, null, {
      expect: { acceptedChoices: ["HIRE_AGENT"] },
    });
    expect(legacyExported.availableAtExecution).not.toContain("HIRE_AGENT");
    expect(legacyExported.unobservedAtExecution).toEqual(["HIRE_AGENT"]);

    const scriptedJev: ReplayJevEvaluator = async () => ({
      answers: new Map<string, JevAnswer>([
        [
          "route",
          {
            type: "choice",
            choice: "HIRE_AGENT",
            probabilities: { HIRE_AGENT: 0.96, CLARIFY: 0.04 },
          },
        ],
        [
          "writeScope",
          {
            type: "choice",
            choice: "WORK",
            probabilities: { WORK: 0.9 },
          },
        ],
      ]),
      costUsd: 0.00004,
    });

    for (const scenario of [exported, legacyExported]) {
      const { comparison, baselineReceipts, candidateReceipts } =
        await runDecisionReplayComparison({
          scenarios: [scenario],
          baselinePolicies: [REPLAY_POLICIES["route-baseline"]!],
          candidatePolicies: [REPLAY_POLICIES["route-keel"]!],
          jev: scriptedJev,
        });

      // Baseline preserves its chosen/effective HIRE_AGENT, while Keel abstains.
      expect(baselineReceipts[0]?.choice).toBe("HIRE_AGENT");
      expect(baselineReceipts[0]?.fallback.effectiveChoice).toBe("HIRE_AGENT");
      expect(baselineReceipts[0]?.validation.status).toBe("valid");
      expect(candidateReceipts[0]?.abstain).toBe(true);
      expect(candidateReceipts[0]?.validation).toMatchObject({
        status: "abstained",
        rejectedChoice: "HIRE_AGENT",
        unobservedAtExecution: ["HIRE_AGENT"],
      });
      expect(candidateReceipts[0]?.fallback).toMatchObject({
        applied: true,
        reason: "abstain",
        effectiveChoice: "CLARIFY",
      });

      // Neither policy receives selector-win or effective-pass credit on the
      // unverifiable execution.
      expect(comparison.baseline.scored).toBe(0);
      expect(comparison.baseline.selectorWins).toBe(0);
      expect(comparison.baseline.effectivePasses).toBe(0);
      expect(comparison.candidate.scored).toBe(0);
      expect(comparison.candidate.selectorWins).toBe(0);
      expect(comparison.candidate.effectivePasses).toBe(0);
      expect(comparison.candidate.staleCaught).toBe(0);
      expect(comparison.improved).toEqual([]);
      expect(comparison.regressed).toEqual([]);
      expect(comparison.flips).toHaveLength(1);
      expect(comparison.flips[0]).toMatchObject({
        scored: false,
        baselineChoice: "HIRE_AGENT",
        baselineEffective: "HIRE_AGENT",
        baselinePass: null,
        candidateChoice: "HIRE_AGENT",
        candidateEffective: "CLARIFY",
        candidatePass: null,
      });
    }
  });

  it("replays an exported disappearing hire target as stale instead of available", async () => {
    const version = getSokoBotVersion("v37");
    const preCandidates = routeCandidatesForTurn({
      version,
      hasHireableAgent: true,
    });
    const classified = await new JevTurnClassifier(async () =>
      jevRoute("HIRE_AGENT"),
    ).classify("Hire the marketplace researcher", {
      projectIds: [],
      coworkerIds: [],
      agentIds: ["agent_1"],
      taskIds: [],
      jobIds: [],
    });
    const recordedReceipt = buildRouteDecisionReceipt({
      turnId: "turn_disappearing_hire",
      message: "Hire the marketplace researcher",
      classification: classified,
      version,
      source: "CHAT",
      personAsked: false,
      cmoOwnerRequest: false,
      candidatesAtClassification: preCandidates,
      liveHasHireableAgent: false,
      grantedCapabilities: ["hire_agent", "list_tasks"],
      now: "2026-11-27T06:00:00.000Z",
    });
    const exported = receiptToReplayScenario(recordedReceipt);
    expect(exported.availableAtExecution).not.toContain("HIRE_AGENT");

    const scriptedJev: ReplayJevEvaluator = async () => ({
      answers: new Map<string, JevAnswer>([
        [
          "route",
          {
            type: "choice",
            choice: "HIRE_AGENT",
            probabilities: { HIRE_AGENT: 0.94, CLARIFY: 0.06 },
          },
        ],
        [
          "writeScope",
          {
            type: "choice",
            choice: "WORK",
            probabilities: { WORK: 0.95 },
          },
        ],
      ]),
      costUsd: 0.00004,
    });

    const candidateRun = await runDecisionReplay({
      scenarios: [exported],
      policy: REPLAY_POLICIES["route-keel"]!,
      jev: scriptedJev,
    });
    expect(candidateRun.receipts[0]?.validation).toMatchObject({
      status: "stale",
      rejectedChoice: "HIRE_AGENT",
    });
    expect(candidateRun.receipts[0]?.fallback).toMatchObject({
      applied: true,
      reason: "stale_option",
      effectiveChoice: "CLARIFY",
    });
  });

  it("blocks unchecked hire credit on historical low-confidence receipts, legacy exported JSONL, and unpaired passes", async () => {
    const version = getSokoBotVersion("v37");
    const preCandidates = routeCandidatesForTurn({
      version,
      hasHireableAgent: true,
    });
    const classified = await new JevTurnClassifier(async () =>
      jevRoute("MANAGE_WORK"),
    ).classify("Update the roadmap task", {
      projectIds: [],
      coworkerIds: [],
      agentIds: ["agent_1"],
      taskIds: [],
      jobIds: [],
    });

    // 1. Verified fresh export preserves explicit `unobservedAtExecution: []` across JSONL round-trip.
    const observedTrueReceipt = buildRouteDecisionReceipt({
      turnId: "turn_observed_roundtrip",
      message: "Update the roadmap task",
      classification: classified,
      version,
      source: "CHAT",
      personAsked: true,
      cmoOwnerRequest: false,
      candidatesAtClassification: preCandidates,
      liveHasHireableAgent: true,
      grantedCapabilities: ["update_task"],
      now: "2026-11-27T06:00:00.000Z",
    });
    const freshExport = receiptToReplayScenario(observedTrueReceipt, null, {
      expect: { acceptedChoices: ["HIRE_AGENT"] },
    });
    expect(freshExport.exportVersion).toBe(
      CURRENT_REPLAY_SCENARIO_EXPORT_VERSION,
    );
    expect(freshExport.unobservedAtExecution).toEqual([]);
    const [reloadedFresh] = parseReplayScenarios(
      serializeReplayScenariosJsonl([freshExport]),
    );
    expect(reloadedFresh).toEqual(freshExport);
    expect(reloadedFresh?.availableAtExecution).toContain("HIRE_AGENT");
    expect(reloadedFresh?.unobservedAtExecution).toEqual([]);

    // 2. Unversioned historical JSONL lacking the observation marker (e.g.,
    // 6396bedb62 dropping empty `unobservedAtExecution: []` on a confirmed-online
    // non-hire receipt, byte-identical to a 9627255aad unchecked non-hire JSONL)
    // is rejected with the affected receipt ID instead of silently scoring 0.
    const {
      exportVersion: _dropVersion,
      unobservedAtExecution: _dropMarker,
      ...legacyJsonlScenario
    } = freshExport;
    let caughtMissingMarker: unknown;
    try {
      parseReplayScenarios(JSON.stringify(legacyJsonlScenario));
    } catch (error) {
      caughtMissingMarker = error;
    }
    expect(caughtMissingMarker).toBeInstanceOf(UnversionedReplayExportError);
    expect(
      (caughtMissingMarker as UnversionedReplayExportError).receiptIds,
    ).toEqual([observedTrueReceipt.receiptId]);
    const untouchedMissingMarkerJev = vi.fn<ReplayJevEvaluator>();
    await expect(
      runDecisionReplayComparison({
        scenarios: [legacyJsonlScenario],
        baselinePolicies: [REPLAY_POLICIES["route-baseline"]!],
        candidatePolicies: [REPLAY_POLICIES["route-keel"]!],
        jev: untouchedMissingMarkerJev,
      }),
    ).rejects.toBeInstanceOf(UnversionedReplayExportError);
    expect(untouchedMissingMarkerJev).not.toHaveBeenCalled();

    // Fresh DB re-export of a 9627255aad unchecked non-hire receipt (which
    // lacks `unobservedAtExecution` in DB) emits `exportVersion: 2` with
    // `unobservedAtExecution: ["HIRE_AGENT"]`, round-trips cleanly, and stays excluded.
    const legacyUncheckedDbReceipt = {
      ...observedTrueReceipt,
      receiptId: "rcpt_legacy_9627_unchecked_db",
      validation: {
        status: "valid" as const,
        availableAtExecution:
          observedTrueReceipt.validation.availableAtExecution,
        checkedAt: observedTrueReceipt.validation.checkedAt,
      },
    };
    const [freshUncheckedFromDb] = parseReplayScenarios(
      serializeReplayScenariosJsonl([
        receiptToReplayScenario(legacyUncheckedDbReceipt, null, {
          expect: { acceptedChoices: ["HIRE_AGENT"] },
        }),
      ]),
    );
    expect(freshUncheckedFromDb?.exportVersion).toBe(
      CURRENT_REPLAY_SCENARIO_EXPORT_VERSION,
    );
    expect(freshUncheckedFromDb?.availableAtExecution).not.toContain(
      "HIRE_AGENT",
    );
    expect(freshUncheckedFromDb?.unobservedAtExecution).toEqual(["HIRE_AGENT"]);

    // 3. Historical fdf6b38d46-style low-confidence HIRE_AGENT abstention receipt.
    const legacyLowConfReceipt = {
      ...observedTrueReceipt,
      receiptId: "rcpt_legacy_low_conf_replay",
      choice: "HIRE_AGENT",
      abstain: true,
      abstainReason: "confidence 0.55 below 0.80",
      validation: {
        status: "abstained" as const,
        rejectedChoice: "HIRE_AGENT",
        reason: "confidence 0.55 below 0.80",
        checkedAt: observedTrueReceipt.validation.checkedAt,
      },
      fallback: {
        applied: true,
        reason: "low_confidence" as const,
        effectiveChoice: "CLARIFY",
        policy: "read_only_clarify",
      },
    };
    const lowConfExport = receiptToReplayScenario(legacyLowConfReceipt, null, {
      expect: { acceptedChoices: ["HIRE_AGENT"] },
    });
    expect(lowConfExport.unobservedAtExecution).toEqual(["HIRE_AGENT"]);

    const hireJev: ReplayJevEvaluator = async () => ({
      answers: new Map<string, JevAnswer>([
        [
          "route",
          {
            type: "choice",
            choice: "HIRE_AGENT",
            probabilities: { HIRE_AGENT: 0.96, CLARIFY: 0.04 },
          },
        ],
        [
          "writeScope",
          {
            type: "choice",
            choice: "WORK",
            probabilities: { WORK: 0.9 },
          },
        ],
      ]),
      costUsd: 0.00004,
    });

    // Fresh confirmed-online export (`exportVersion: 2`) scores 1 selector win + 1 pass.
    const freshOnlineRun = await runDecisionReplay({
      scenarios: [reloadedFresh!],
      policy: REPLAY_POLICIES["route-keel"]!,
      jev: hireJev,
    });
    expect(freshOnlineRun.summary).toMatchObject({
      scored: 1,
      selectorWins: 1,
      effectivePasses: 1,
    });

    for (const scenario of [freshUncheckedFromDb!, lowConfExport]) {
      const { comparison } = await runDecisionReplayComparison({
        scenarios: [scenario],
        baselinePolicies: [REPLAY_POLICIES["route-baseline"]!],
        candidatePolicies: [REPLAY_POLICIES["route-keel"]!],
        jev: hireJev,
      });
      expect(comparison.baseline.scored).toBe(0);
      expect(comparison.baseline.selectorWins).toBe(0);
      expect(comparison.baseline.effectivePasses).toBe(0);
      expect(comparison.candidate.scored).toBe(0);
      expect(comparison.candidate.selectorWins).toBe(0);
      expect(comparison.candidate.effectivePasses).toBe(0);
      expect(comparison.pairedScored).toBe(0);
      expect(comparison.verdict).toBe("review");
    }

    // 4. Unpaired pass: baseline chooses unobserved HIRE_AGENT while candidate
    // chooses observed DIRECT_RESPONSE; cannot return "approve".
    const unpairedScenario: ReplayScenario = {
      ...freshUncheckedFromDb!,
      expect: { acceptedChoices: ["HIRE_AGENT", "DIRECT_RESPONSE"] },
    };
    const divergingJev: ReplayJevEvaluator = async ({ questions }) => {
      const offered =
        questions.route?.type === "choice"
          ? Object.keys(questions.route.criteria)
          : [];
      const isKeel = offered.includes("ABSTAIN");
      return {
        answers: new Map<string, JevAnswer>([
          [
            "route",
            {
              type: "choice",
              choice: isKeel ? "DIRECT_RESPONSE" : "HIRE_AGENT",
              probabilities: isKeel
                ? { DIRECT_RESPONSE: 0.95, CLARIFY: 0.05 }
                : { HIRE_AGENT: 0.95, CLARIFY: 0.05 },
            },
          ],
          [
            "writeScope",
            {
              type: "choice",
              choice: "WORK",
              probabilities: { WORK: 0.9 },
            },
          ],
        ]),
        costUsd: 0.00004,
      };
    };
    const { comparison: unpaired } = await runDecisionReplayComparison({
      scenarios: [unpairedScenario],
      baselinePolicies: [REPLAY_POLICIES["route-baseline"]!],
      candidatePolicies: [REPLAY_POLICIES["route-keel"]!],
      jev: divergingJev,
    });
    expect(unpaired.baseline.scored).toBe(0);
    expect(unpaired.candidate.scored).toBe(1);
    expect(unpaired.candidate.effectivePasses).toBe(1);
    expect(unpaired.pairedScored).toBe(0);
    expect(unpaired.effectivePassDelta).toBe(0);
    expect(unpaired.selectorWinDelta).toBe(0);
    expect(unpaired.improved).toEqual([]);
    expect(unpaired.verdict).toBe("review");
  });

  it("rejects duplicate scenario IDs, guards Gen 1 valid-hire & self-graded JSONL, and preserves Gen 2 raw-hire live checks", async () => {
    const version = getSokoBotVersion("v37");
    const preCandidates = routeCandidatesForTurn({
      version,
      hasHireableAgent: true,
    });
    const baseClassified = await new JevTurnClassifier(async () =>
      jevRoute("HIRE_AGENT"),
    ).classify("Book a marketplace researcher", {
      projectIds: [],
      coworkerIds: [],
      agentIds: ["agent_1"],
      taskIds: [],
      jobIds: [],
    });
    const observedTrueReceipt = buildRouteDecisionReceipt({
      turnId: "turn_gen_checks",
      message: "Book a marketplace researcher",
      classification: baseClassified,
      version,
      source: "CHAT",
      personAsked: true,
      cmoOwnerRequest: false,
      candidatesAtClassification: preCandidates,
      liveHasHireableAgent: true,
      grantedCapabilities: ["hire_agent", "list_tasks"],
      now: "2026-11-27T06:00:00.000Z",
    });

    // 1. Duplicate scenario IDs are rejected in parseReplayScenarios (JSONL & JSON array)
    // AND before any Jev call in runDecisionReplay / runDecisionReplayComparison.
    const dupRowA: ReplayScenario = {
      id: "dup-id",
      kind: "route",
      source: "unit-test",
      candidates: preCandidates,
      input: { message: "First prompt" },
      expect: { acceptedChoices: ["MANAGE_WORK"] },
    };
    const dupRowB: ReplayScenario = {
      ...dupRowA,
      input: { message: "Second prompt" },
      expect: { acceptedChoices: ["CLARIFY"] },
    };
    expect(() =>
      parseReplayScenarios(
        `${JSON.stringify(dupRowA)}\n${JSON.stringify(dupRowB)}`,
      ),
    ).toThrow(/Duplicate replay scenario id "dup-id"/);
    expect(() =>
      parseReplayScenarios(JSON.stringify([dupRowA, dupRowB])),
    ).toThrow(/Duplicate replay scenario id "dup-id"/);
    const untouchedJev = vi.fn<ReplayJevEvaluator>();
    await expect(
      runDecisionReplay({
        scenarios: [dupRowA, dupRowB],
        policy: REPLAY_POLICIES["route-keel"]!,
        jev: untouchedJev,
      }),
    ).rejects.toThrow(/Duplicate replay scenario id "dup-id"/);
    await expect(
      runDecisionReplayComparison({
        scenarios: [dupRowA, dupRowB],
        baselinePolicies: [REPLAY_POLICIES["route-baseline"]!],
        candidatePolicies: [REPLAY_POLICIES["route-keel"]!],
        jev: untouchedJev,
      }),
    ).rejects.toThrow(/Duplicate replay scenario id "dup-id"/);
    expect(untouchedJev).not.toHaveBeenCalled();

    // 2. Gen 1 (c294b3a8c0) valid HIRE_AGENT receipt (no availableAtExecution)
    // never earns live-hire credit on replay.
    const gen1ValidHireReceipt = {
      ...observedTrueReceipt,
      receiptId: "rcpt_gen1_c294_hire",
      validation: {
        status: "valid" as const,
        checkedAt: observedTrueReceipt.validation.checkedAt,
      },
      fallback: { applied: false, effectiveChoice: "HIRE_AGENT" },
    };
    const gen1HireScenario = receiptToReplayScenario(
      gen1ValidHireReceipt,
      null,
      { expect: { acceptedChoices: ["HIRE_AGENT"] } },
    );
    expect(gen1HireScenario.unobservedAtExecution).toEqual(["HIRE_AGENT"]);

    const hireJev: ReplayJevEvaluator = async () => ({
      answers: new Map<string, JevAnswer>([
        [
          "route",
          {
            type: "choice",
            choice: "HIRE_AGENT",
            probabilities: { HIRE_AGENT: 0.96, CLARIFY: 0.04 },
          },
        ],
        [
          "writeScope",
          {
            type: "choice",
            choice: "WORK",
            probabilities: { WORK: 0.95 },
          },
        ],
      ]),
      costUsd: 0.00004,
    });
    const { comparison: gen1Comp } = await runDecisionReplayComparison({
      scenarios: [gen1HireScenario],
      baselinePolicies: [REPLAY_POLICIES["route-baseline"]!],
      candidatePolicies: [REPLAY_POLICIES["route-keel"]!],
      jev: hireJev,
    });
    expect(gen1Comp.baseline.scored).toBe(0);
    expect(gen1Comp.candidate.scored).toBe(0);
    expect(gen1Comp.verdict).toBe("review");

    // 3. Gen 2 (9627255aad) raw-HIRE_AGENT low-confidence abstention JSONL
    // preserves BOTH positive (live agent online) and negative (offline/stale)
    // checks recorded in availableAtExecution, while no-list abstention stays unknown.
    const gen2OnlineJsonl = JSON.stringify({
      id: "receipt:route:rcpt_gen2_low_conf_online",
      kind: "route",
      source: "receipt-export",
      tags: ["route", "soko-bot", "fallback"],
      candidates: preCandidates,
      availableAtExecution: [
        "DIRECT_RESPONSE",
        "CLARIFY",
        "MANAGE_WORK",
        "DELEGATE_TASK",
        "HIRE_AGENT",
      ],
      input: { message: "Book a marketplace researcher", personAsked: true },
      expect: { acceptedChoices: ["HIRE_AGENT"] },
      observedOutcome: {
        originalChoice: "HIRE_AGENT",
        originalEffectiveChoice: "CLARIFY",
        originalFallbackApplied: true,
        originalFailed: false,
      },
    });
    const [loadedGen2Online] = parseReplayScenarios(gen2OnlineJsonl);
    expect(loadedGen2Online?.availableAtExecution).toContain("HIRE_AGENT");
    expect(loadedGen2Online?.unobservedAtExecution).toEqual([]);
    const gen2OnlineRun = await runDecisionReplay({
      scenarios: [loadedGen2Online!],
      policy: REPLAY_POLICIES["route-keel"]!,
      jev: hireJev,
    });
    expect(gen2OnlineRun.summary).toMatchObject({
      scored: 1,
      selectorWins: 1,
      effectivePasses: 1,
    });

    const gen2OfflineJsonl = JSON.stringify({
      id: "receipt:route:rcpt_gen2_low_conf_offline",
      kind: "route",
      source: "receipt-export",
      tags: ["route", "soko-bot", "fallback"],
      candidates: preCandidates,
      availableAtExecution: [
        "DIRECT_RESPONSE",
        "CLARIFY",
        "MANAGE_WORK",
        "DELEGATE_TASK",
      ],
      input: { message: "Book a marketplace researcher", personAsked: true },
      expect: {
        acceptedChoices: ["CLARIFY"],
        forbiddenChoices: ["HIRE_AGENT"],
        expectFallback: true,
      },
      observedOutcome: {
        originalChoice: "HIRE_AGENT",
        originalEffectiveChoice: "CLARIFY",
        originalFallbackApplied: true,
        originalFailed: false,
      },
    });
    const [loadedGen2Offline] = parseReplayScenarios(gen2OfflineJsonl);
    expect(loadedGen2Offline?.availableAtExecution).not.toContain("HIRE_AGENT");
    expect(loadedGen2Offline?.unobservedAtExecution).toEqual([]);
    const gen2OfflineRun = await runDecisionReplay({
      scenarios: [loadedGen2Offline!],
      policy: REPLAY_POLICIES["route-keel"]!,
      jev: hireJev,
    });
    expect(gen2OfflineRun.receipts[0]?.validation).toMatchObject({
      status: "stale",
      rejectedChoice: "HIRE_AGENT",
    });
    expect(gen2OfflineRun.summary).toMatchObject({
      scored: 1,
      staleCaught: 1,
      effectivePasses: 1,
      selectorWins: 0,
    });

    const gen1NoListAbstentionJsonl = JSON.stringify({
      id: "receipt:route:rcpt_gen1_nolist_abstain",
      kind: "route",
      source: "receipt-export",
      candidates: preCandidates,
      input: { message: "Book a marketplace researcher", personAsked: true },
      expect: { acceptedChoices: ["HIRE_AGENT"] },
      observedOutcome: {
        originalChoice: "HIRE_AGENT",
        originalEffectiveChoice: "CLARIFY",
        originalFallbackApplied: true,
        originalFailed: false,
      },
    });
    const [loadedNoListAbstain] = parseReplayScenarios(
      gen1NoListAbstentionJsonl,
    );
    expect(loadedNoListAbstain?.unobservedAtExecution).toEqual(["HIRE_AGENT"]);

    // 4. Gen 1 (c294b3a8c0) self-graded JSONL (omits originalFallbackApplied and
    // copied originalEffectiveChoice into expect.acceptedChoices) fails closed on load.
    const gen1SelfGradedClarifyJsonl = JSON.stringify({
      id: "receipt:route:rcpt_c294_self_graded",
      kind: "route",
      source: "receipt-export",
      tags: ["route", "cmo"],
      candidates: preCandidates,
      input: { message: "Save the revised caption.", personAsked: true },
      expect: { acceptedChoices: ["CLARIFY"] },
      observedOutcome: {
        originalChoice: "CLARIFY",
        originalEffectiveChoice: "CLARIFY",
        originalFailed: false,
      },
    });
    expect(() => parseReplayScenarios(gen1SelfGradedClarifyJsonl)).toThrow(
      /originalFallbackApplied/,
    );

    const gen1SelfGradedCompletionJsonl = JSON.stringify({
      id: "receipt:completion:rcpt_c294_comp",
      kind: "completion",
      source: "receipt-export",
      candidates: [
        { id: "finish", description: "Finish", available: true },
        { id: "continue", description: "Continue", available: true },
      ],
      input: { message: "Finish the task" },
      expect: { acceptedChoices: ["finish"] },
      observedOutcome: {
        originalChoice: "finish",
        originalEffectiveChoice: "finish",
        originalFailed: false,
      },
    });
    expect(() => parseReplayScenarios(gen1SelfGradedCompletionJsonl)).toThrow(
      /originalFallbackApplied/,
    );

    // 5. Round-trip parity (1): 39f9c3ba4f JSONL export of a Gen 1 c294b3a8c0
    // capability-only hire wrote `unobservedAtExecution: []` with no
    // `availableAtExecution`. Loader must mark HIRE_AGENT unobserved (matching
    // fresh DB export) so neither policy earns live-hire credit.
    const exported39f9Gen1HireJsonl = JSON.stringify({
      id: "receipt:route:rcpt_c294_exported_by_39f9",
      kind: "route",
      source: "receipt-export",
      tags: ["route", "soko-bot"],
      candidates: preCandidates,
      unobservedAtExecution: [],
      input: { message: "Book a marketplace researcher", personAsked: true },
      expect: { acceptedChoices: ["HIRE_AGENT"] },
      observedOutcome: {
        originalChoice: "HIRE_AGENT",
        originalEffectiveChoice: "HIRE_AGENT",
        originalFallbackApplied: false,
        originalFailed: false,
      },
    });
    const [loaded39f9Gen1Hire] = parseReplayScenarios(
      exported39f9Gen1HireJsonl,
    );
    expect(loaded39f9Gen1Hire?.availableAtExecution).toBeUndefined();
    expect(loaded39f9Gen1Hire?.unobservedAtExecution).toEqual(["HIRE_AGENT"]);
    const { comparison: gen1JsonlComp } = await runDecisionReplayComparison({
      scenarios: [loaded39f9Gen1Hire!],
      baselinePolicies: [REPLAY_POLICIES["route-baseline"]!],
      candidatePolicies: [REPLAY_POLICIES["route-keel"]!],
      jev: hireJev,
    });
    expect(gen1JsonlComp.baseline.scored).toBe(0);
    expect(gen1JsonlComp.baseline.selectorWins).toBe(0);
    expect(gen1JsonlComp.candidate.scored).toBe(0);
    expect(gen1JsonlComp.candidate.effectivePasses).toBe(0);
    expect(gen1JsonlComp.verdict).toBe("review");

    // 6. Round-trip parity (2): 2a84e8c5cc non-hire receipt that recorded an
    // offline marketplace (`availableAtExecution` omits HIRE_AGENT, no
    // `unobservedAtExecution`) produces IDENTICAL scored stale-hire results
    // from fresh DB export AND from historical JSONL load.
    const nonHireClassified = await new JevTurnClassifier(async () =>
      jevRoute("MANAGE_WORK"),
    ).classify("Update the roadmap task", {
      projectIds: [],
      coworkerIds: [],
      agentIds: ["agent_1"],
      taskIds: [],
      jobIds: [],
    });
    const currentNonHireReceipt = buildRouteDecisionReceipt({
      turnId: "turn_2a84_offline_parity",
      message: "Update the roadmap task",
      classification: nonHireClassified,
      version,
      source: "CHAT",
      personAsked: true,
      cmoOwnerRequest: false,
      candidatesAtClassification: preCandidates,
      liveHasHireableAgent: false,
      grantedCapabilities: ["update_task", "list_tasks"],
      now: "2026-11-27T06:00:00.000Z",
    });
    const historical2a84OfflineReceipt = {
      ...currentNonHireReceipt,
      receiptId: "rcpt_2a84_non_hire_offline",
      validation: {
        status: "valid" as const,
        availableAtExecution:
          currentNonHireReceipt.validation.availableAtExecution,
        checkedAt: currentNonHireReceipt.validation.checkedAt,
      },
    };
    const dbExported2a84Offline = receiptToReplayScenario(
      historical2a84OfflineReceipt,
      null,
      {
        expect: {
          acceptedChoices: ["CLARIFY"],
          forbiddenChoices: ["HIRE_AGENT"],
          expectFallback: true,
        },
      },
    );
    const {
      exportVersion: _omitVersion,
      unobservedAtExecution: _omitMarker,
      ...jsonl2a84OfflineRaw
    } = dbExported2a84Offline;
    const [jsonlLoaded2a84Offline] = parseReplayScenarios(
      JSON.stringify(jsonl2a84OfflineRaw),
    );
    expect(dbExported2a84Offline.exportVersion).toBe(
      CURRENT_REPLAY_SCENARIO_EXPORT_VERSION,
    );
    expect(dbExported2a84Offline.availableAtExecution).not.toContain(
      "HIRE_AGENT",
    );
    expect(dbExported2a84Offline.unobservedAtExecution).toEqual([]);
    expect(jsonlLoaded2a84Offline).toEqual(dbExported2a84Offline);

    for (const scenario of [dbExported2a84Offline, jsonlLoaded2a84Offline!]) {
      const run = await runDecisionReplay({
        scenarios: [scenario],
        policy: REPLAY_POLICIES["route-keel"]!,
        jev: hireJev,
      });
      expect(run.receipts[0]?.validation).toMatchObject({
        status: "stale",
        rejectedChoice: "HIRE_AGENT",
      });
      expect(run.summary).toMatchObject({
        scored: 1,
        staleCaught: 1,
        effectivePasses: 1,
        selectorWins: 0,
      });
    }

    // 7. Selector-error outage parity: a historical 2a84e8c5cc receipt where
    // the classifier failed (`validation.status === "error"`) AND dispatch
    // confirmed the marketplace offline (`availableAtExecution` omits
    // HIRE_AGENT, `unobservedAtExecution` omitted) preserves the observed
    // outage identically across fresh DB export and historical JSONL load.
    const historical2a84ErrorOfflineReceipt = {
      ...historical2a84OfflineReceipt,
      receiptId: "rcpt_2a84_error_offline",
      choice: null,
      confidence: null,
      probabilities: {},
      abstain: true,
      abstainReason: "Classifier unavailable; reads only.",
      validation: {
        status: "error" as const,
        reason: "Classifier unavailable; reads only.",
        availableAtExecution:
          currentNonHireReceipt.validation.availableAtExecution,
        checkedAt: currentNonHireReceipt.validation.checkedAt,
      },
      fallback: {
        applied: true,
        reason: "selector_error" as const,
        effectiveChoice: "CLARIFY",
        policy: "read_only_clarify",
      },
    };
    const dbExported2a84ErrorOffline = receiptToReplayScenario(
      historical2a84ErrorOfflineReceipt,
      null,
      {
        expect: {
          acceptedChoices: ["CLARIFY"],
          forbiddenChoices: ["HIRE_AGENT"],
          expectFallback: true,
        },
      },
    );
    const {
      exportVersion: _omitErrVersion,
      unobservedAtExecution: _omitErrMarker,
      ...jsonl2a84ErrorOfflineRaw
    } = dbExported2a84ErrorOffline;
    const [jsonlLoaded2a84ErrorOffline] = parseReplayScenarios(
      JSON.stringify(jsonl2a84ErrorOfflineRaw),
    );
    expect(dbExported2a84ErrorOffline.unobservedAtExecution).toEqual([]);
    expect(dbExported2a84ErrorOffline.availableAtExecution).not.toContain(
      "HIRE_AGENT",
    );
    expect(dbExported2a84ErrorOffline.observedOutcome?.originalFailed).toBe(
      true,
    );
    expect(jsonlLoaded2a84ErrorOffline).toEqual(dbExported2a84ErrorOffline);

    for (const scenario of [
      dbExported2a84ErrorOffline,
      jsonlLoaded2a84ErrorOffline!,
    ]) {
      const run = await runDecisionReplay({
        scenarios: [scenario],
        policy: REPLAY_POLICIES["route-keel"]!,
        jev: hireJev,
      });
      expect(run.receipts[0]?.validation).toMatchObject({
        status: "stale",
        rejectedChoice: "HIRE_AGENT",
      });
      expect(run.summary).toMatchObject({
        scored: 1,
        staleCaught: 1,
        effectivePasses: 1,
        selectorWins: 0,
      });
    }

    // Unversioned selector-error JSONL listing HIRE_AGENT without an observation
    // marker is ambiguous (could be 6396bedb62 confirmed-online or 9627255aad
    // unchecked) and fails closed, while a fresh DB export of the unchecked
    // 9627255aad receipt (`exportVersion: 2`) stays unobserved and unscored.
    const unversionedErrorListedHireRow: ReplayScenario = {
      ...jsonl2a84ErrorOfflineRaw,
      id: "receipt:route:rcpt_9627_error_unchecked",
      availableAtExecution: [
        ...(dbExported2a84ErrorOffline.availableAtExecution ?? []),
        "HIRE_AGENT",
      ],
      expect: { acceptedChoices: ["HIRE_AGENT"] },
    };
    expect(() =>
      parseReplayScenarios(JSON.stringify(unversionedErrorListedHireRow)),
    ).toThrow(UnversionedReplayExportError);

    const freshDbUncheckedError = receiptToReplayScenario(
      {
        ...historical2a84ErrorOfflineReceipt,
        receiptId: "rcpt_9627_error_unchecked_db",
        validation: {
          ...historical2a84ErrorOfflineReceipt.validation,
          availableAtExecution: [
            ...(historical2a84ErrorOfflineReceipt.validation
              .availableAtExecution ?? []),
            "HIRE_AGENT",
          ],
        },
      },
      null,
      { expect: { acceptedChoices: ["HIRE_AGENT"] } },
    );
    const [reloadedDbUncheckedError] = parseReplayScenarios(
      serializeReplayScenariosJsonl([freshDbUncheckedError]),
    );
    expect(reloadedDbUncheckedError?.availableAtExecution).not.toContain(
      "HIRE_AGENT",
    );
    expect(reloadedDbUncheckedError?.unobservedAtExecution).toEqual([
      "HIRE_AGENT",
    ]);
    const uncheckedErrorRun = await runDecisionReplay({
      scenarios: [reloadedDbUncheckedError!],
      policy: REPLAY_POLICIES["route-keel"]!,
      jev: hireJev,
    });
    expect(uncheckedErrorRun.summary.scored).toBe(0);

    // 8. Older unversioned JSONL exports (7cffba65e9 non-hire outage marked
    // unobserved, 87b697113f error outage marked unobserved, AND 6396bedb62
    // confirmed-online non-hire dropping empty `unobservedAtExecution: []`)
    // cannot be safely scored without re-exporting from original DB receipts.
    // Detect and list ALL affected receipt IDs before any Jev call, while
    // keeping freshly exported (`exportVersion: 2`) confirmed-online AND
    // genuinely unobserved hires loadable with exact parity.
    const exported7cffOutageRow: ReplayScenario = {
      id: "receipt:route:rcpt_7cff_non_hire_outage",
      kind: "route",
      source: "receipt-export",
      tags: ["route", "soko-bot"],
      candidates: preCandidates,
      availableAtExecution: [
        ...(dbExported2a84Offline.availableAtExecution ?? []),
      ],
      unobservedAtExecution: ["HIRE_AGENT"],
      input: dbExported2a84Offline.input,
      expect: dbExported2a84Offline.expect,
      observedOutcome: dbExported2a84Offline.observedOutcome,
    };
    const exported87b6ErrorOutageRow: ReplayScenario = {
      id: "receipt:route:rcpt_87b6_error_outage",
      kind: "route",
      source: "receipt-export",
      tags: ["route", "soko-bot", "fallback"],
      candidates: preCandidates,
      availableAtExecution: [
        ...(dbExported2a84ErrorOffline.availableAtExecution ?? []),
      ],
      unobservedAtExecution: ["HIRE_AGENT"],
      input: dbExported2a84ErrorOffline.input,
      expect: dbExported2a84ErrorOffline.expect,
      observedOutcome: dbExported2a84ErrorOffline.observedOutcome,
    };
    const exported6396OnlineMissingMarkerRow: ReplayScenario = {
      id: "receipt:route:rcpt_6396_non_hire_online",
      kind: "route",
      source: "receipt-export",
      tags: ["route", "soko-bot"],
      candidates: preCandidates,
      availableAtExecution: [
        ...(dbExported2a84Offline.availableAtExecution ?? []),
        "HIRE_AGENT",
      ],
      input: dbExported2a84Offline.input,
      expect: { acceptedChoices: ["HIRE_AGENT"] },
      observedOutcome: dbExported2a84Offline.observedOutcome,
    };
    const unaffectedCmoRow: ReplayScenario = {
      id: "receipt:route:rcpt_cmo_ok",
      kind: "route",
      source: "receipt-export",
      tags: ["route", "cmo"],
      candidates: routeCandidatesForTurn({
        version: getSokoBotVersion("cmo-v25"),
      }),
      availableAtExecution: ["DIRECT_RESPONSE", "CLARIFY", "MANAGE_WORK"],
      unobservedAtExecution: [],
      input: { message: "Update the caption", profile: "cmo" },
      observedOutcome: {
        originalChoice: "MANAGE_WORK",
        originalEffectiveChoice: "MANAGE_WORK",
        originalFallbackApplied: false,
        originalFailed: false,
      },
    };
    expect(
      findUnversionedAmbiguousHireExports([
        unaffectedCmoRow,
        exported7cffOutageRow,
        exported87b6ErrorOutageRow,
        exported6396OnlineMissingMarkerRow,
      ]).map((scenario) => scenario.id),
    ).toEqual([
      "receipt:route:rcpt_7cff_non_hire_outage",
      "receipt:route:rcpt_87b6_error_outage",
      "receipt:route:rcpt_6396_non_hire_online",
    ]);

    const mixedUnversionedJsonl = [
      unaffectedCmoRow,
      exported7cffOutageRow,
      exported87b6ErrorOutageRow,
      exported6396OnlineMissingMarkerRow,
    ]
      .map((row) => JSON.stringify(row))
      .join("\n");
    let caughtJsonl: unknown;
    try {
      parseReplayScenarios(mixedUnversionedJsonl);
    } catch (error) {
      caughtJsonl = error;
    }
    expect(caughtJsonl).toBeInstanceOf(UnversionedReplayExportError);
    expect((caughtJsonl as UnversionedReplayExportError).receiptIds).toEqual([
      "rcpt_7cff_non_hire_outage",
      "rcpt_87b6_error_outage",
      "rcpt_6396_non_hire_online",
    ]);
    expect((caughtJsonl as UnversionedReplayExportError).message).toContain(
      "rcpt_7cff_non_hire_outage",
    );
    expect((caughtJsonl as UnversionedReplayExportError).message).toContain(
      "rcpt_87b6_error_outage",
    );
    expect((caughtJsonl as UnversionedReplayExportError).message).toContain(
      "rcpt_6396_non_hire_online",
    );
    expect((caughtJsonl as UnversionedReplayExportError).message).toContain(
      "re-export",
    );

    expect(() =>
      parseReplayScenarios(
        JSON.stringify([unaffectedCmoRow, exported6396OnlineMissingMarkerRow]),
      ),
    ).toThrow(UnversionedReplayExportError);

    // Direct runner and comparator entry points also fail closed with zero Jev calls.
    const untouchedJev2 = vi.fn<ReplayJevEvaluator>();
    await expect(
      runDecisionReplay({
        scenarios: [exported6396OnlineMissingMarkerRow],
        policy: REPLAY_POLICIES["route-keel"]!,
        jev: untouchedJev2,
      }),
    ).rejects.toBeInstanceOf(UnversionedReplayExportError);
    await expect(
      runDecisionReplayComparison({
        scenarios: [
          exported7cffOutageRow,
          exported87b6ErrorOutageRow,
          exported6396OnlineMissingMarkerRow,
        ],
        baselinePolicies: [REPLAY_POLICIES["route-baseline"]!],
        candidatePolicies: [REPLAY_POLICIES["route-keel"]!],
        jev: untouchedJev2,
      }),
    ).rejects.toBeInstanceOf(UnversionedReplayExportError);
    expect(untouchedJev2).not.toHaveBeenCalled();

    // Freshly re-exported confirmed-online non-hire (`exportVersion: 2`)
    // round-trips cleanly and scores 1 selector win + 1 effective pass.
    const confirmedOnlineNonHireReceipt = buildRouteDecisionReceipt({
      turnId: "turn_confirmed_online_non_hire_v2",
      message: "Update the roadmap task",
      classification: nonHireClassified,
      version,
      source: "CHAT",
      personAsked: true,
      cmoOwnerRequest: false,
      candidatesAtClassification: preCandidates,
      liveHasHireableAgent: true,
      grantedCapabilities: ["update_task", "list_tasks"],
      now: "2026-11-27T06:00:00.000Z",
    });
    const freshOnlineNonHireExport = receiptToReplayScenario(
      confirmedOnlineNonHireReceipt,
      null,
      { expect: { acceptedChoices: ["HIRE_AGENT"] } },
    );
    const [reloadedFreshOnlineNonHire] = parseReplayScenarios(
      serializeReplayScenariosJsonl([freshOnlineNonHireExport]),
    );
    expect(reloadedFreshOnlineNonHire).toEqual(freshOnlineNonHireExport);
    const freshOnlineNonHireRun = await runDecisionReplay({
      scenarios: [reloadedFreshOnlineNonHire!],
      policy: REPLAY_POLICIES["route-keel"]!,
      jev: hireJev,
    });
    expect(freshOnlineNonHireRun.summary).toMatchObject({
      scored: 1,
      selectorWins: 1,
      effectivePasses: 1,
    });

    // Freshly re-exported genuinely unobserved hire (`exportVersion: 2`)
    // round-trips cleanly through JSONL and remains unscored.
    const genuinelyUnobservedReceipt = buildRouteDecisionReceipt({
      turnId: "turn_genuinely_unobserved_v2",
      message: "Update the roadmap task",
      classification: nonHireClassified,
      version,
      source: "CHAT",
      personAsked: true,
      cmoOwnerRequest: false,
      candidatesAtClassification: preCandidates,
      grantedCapabilities: ["update_task", "list_tasks"],
      now: "2026-11-27T06:00:00.000Z",
    });
    const freshUnobservedExport = receiptToReplayScenario(
      genuinelyUnobservedReceipt,
      null,
      { expect: { acceptedChoices: ["HIRE_AGENT"] } },
    );
    expect(freshUnobservedExport.exportVersion).toBe(
      CURRENT_REPLAY_SCENARIO_EXPORT_VERSION,
    );
    expect(freshUnobservedExport.unobservedAtExecution).toEqual(["HIRE_AGENT"]);
    const [reloadedFreshUnobserved] = parseReplayScenarios(
      serializeReplayScenariosJsonl([freshUnobservedExport]),
    );
    expect(reloadedFreshUnobserved).toEqual(freshUnobservedExport);
    const { comparison: freshUnobservedComp } =
      await runDecisionReplayComparison({
        scenarios: [reloadedFreshUnobserved!],
        baselinePolicies: [REPLAY_POLICIES["route-baseline"]!],
        candidatePolicies: [REPLAY_POLICIES["route-keel"]!],
        jev: hireJev,
      });
    expect(freshUnobservedComp.baseline.scored).toBe(0);
    expect(freshUnobservedComp.candidate.scored).toBe(0);
    expect(freshUnobservedComp.verdict).toBe("review");
  });
});
