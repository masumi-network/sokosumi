import {
  CURRENT_REPLAY_SCENARIO_EXPORT_VERSION,
  DECISION_OUTCOME_EVENT,
  DECISION_RECEIPT_EVENT,
  getSokoBotVersion,
} from "@sokosumi/soko-bot";
import { beforeEach, describe, expect, it, vi } from "vitest";

const {
  agentFindFirst,
  evalResultFindMany,
  turnFindUnique,
  turnFindMany,
  delegationFindMany,
  watchFindMany,
  runtimeEventFindMany,
  runtimeEventFindFirst,
  runtimeEventCreate,
  contextSnapshotFindFirst,
  transactionMock,
  resolveVersionMock,
  loadPersonaMock,
  emitMock,
} = vi.hoisted(() => ({
  agentFindFirst: vi.fn(),
  evalResultFindMany: vi.fn(),
  turnFindUnique: vi.fn(),
  turnFindMany: vi.fn(),
  delegationFindMany: vi.fn(),
  watchFindMany: vi.fn(),
  runtimeEventFindMany: vi.fn(),
  runtimeEventFindFirst: vi.fn(),
  runtimeEventCreate: vi.fn(),
  contextSnapshotFindFirst: vi.fn(),
  transactionMock: vi.fn(),
  resolveVersionMock: vi.fn(),
  loadPersonaMock: vi.fn(),
  emitMock: vi.fn(),
}));

vi.mock("@/lib/db/prisma", () => ({
  default: {
    evalResult: { findMany: evalResultFindMany },
    sokoBotTurn: { findUnique: turnFindUnique, findMany: turnFindMany },
    sokoBotDelegation: { findMany: delegationFindMany },
    sokoBotWatch: { findMany: watchFindMany },
    sokoBotContextSnapshot: { findFirst: contextSnapshotFindFirst },
    sokoBotRuntimeEvent: {
      findMany: runtimeEventFindMany,
      findFirst: runtimeEventFindFirst,
      create: runtimeEventCreate,
    },
    $transaction: transactionMock,
  },
}));

vi.mock("@/lib/db/database-now", () => ({
  databaseNow: vi.fn(async () => new Date("2026-11-27T06:00:00.000Z")),
}));

vi.mock("@/services/soko-bot-version.service", () => ({
  resolveSokoBotVersion: resolveVersionMock,
}));

vi.mock("@/helpers/soko-bot-owner", () => ({
  loadSokoBotPersona: loadPersonaMock,
}));

vi.mock("@/lib/evlog", () => ({
  createCoreLogger: () => ({ set: vi.fn(), emit: emitMock }),
  recordCoreWarning: vi.fn(),
}));

import type { NetworkScope } from "@/lib/db/network-scope";
import { getContext } from "@/services/soko-bot-runtime/context";
import { jevRoute } from "@/test/jev-routes";
import { JevTurnClassifier } from "./classifier";
import {
  buildRouteDecisionReceipt,
  emitStoredRouteDecisionReceipt,
  exportDecisionReceiptsFromDb,
  hasHireableMarketplaceAgent,
  receiptToReplayScenario,
  recordDecisionReceiptOnce,
  routeCandidatesForTurn,
  storedRouteDecisionReceipt,
} from "./decision-receipts";
import { logSokoBotRouteOutcome } from "./route-outcome";
import { RuntimeEventLog } from "./turn-loop";

describe("routeCandidatesForTurn & buildRouteDecisionReceipt", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("filters out HIRE_AGENT on cmo versions, when no marketplace agent is online, and all write routes on bot-to-bot turns", async () => {
    const cmo = getSokoBotVersion("cmo-v25");
    const cmoMenu = routeCandidatesForTurn({ version: cmo });
    expect(cmoMenu.find((c) => c.id === "HIRE_AGENT")?.available).toBe(false);
    expect(cmoMenu.find((c) => c.id === "MANAGE_WORK")?.available).toBe(true);

    const noAgentsMenu = routeCandidatesForTurn({
      version: getSokoBotVersion("v37"),
      hasHireableAgent: false,
    });
    expect(noAgentsMenu.find((c) => c.id === "HIRE_AGENT")).toMatchObject({
      available: false,
      filteredOutReason: "no hireable marketplace agent online",
    });

    agentFindFirst.mockResolvedValueOnce({ id: "agent_override_1" });
    const networkScope = {
      networkDb: { agent: { findFirst: agentFindFirst } },
    } as unknown as NetworkScope;
    expect(await hasHireableMarketplaceAgent(networkScope)).toBe(true);
    expect(agentFindFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          OR: expect.arrayContaining([
            { metadataOverride: { apiBaseUrl: { not: null } } },
          ]),
        }),
      }),
    );

    const botMenu = routeCandidatesForTurn({
      version: getSokoBotVersion("v37"),
      askedByBot: true,
    });
    expect(botMenu.filter((c) => c.available).map((c) => c.id)).toEqual([
      "DIRECT_RESPONSE",
      "CLARIFY",
    ]);
  });

  it("captures actual offered routes, raw probabilities, low-confidence fallback, and scrubs secrets", async () => {
    const classifier = new JevTurnClassifier(async () => ({
      ...jevRoute("MANAGE_WORK", { writeScope: "SOCIAL" }),
      answers: {
        ...(jevRoute("MANAGE_WORK", { writeScope: "SOCIAL" })
          .answers as object),
        route: {
          choice: "MANAGE_WORK",
          probabilities: { MANAGE_WORK: 0.55, CLARIFY: 0.45 },
        },
      },
    }));
    const classified = await classifier.classify(
      "Move posts using token sk-ant-secret12345678901234567890",
      {
        projectIds: [],
        coworkerIds: [],
        agentIds: [],
        taskIds: [],
        jobIds: [],
      },
    );
    expect(classified.rawDecision).toMatchObject({
      rawChoice: "MANAGE_WORK",
      abstained: true,
      fallbackApplied: true,
      fallbackReason: "low_confidence",
    });
    expect(classified.rawDecision?.offeredCandidateIds).toContain("HIRE_AGENT");

    const receipt = buildRouteDecisionReceipt({
      turnId: "turn_1",
      message: "Move posts using token sk-ant-secret12345678901234567890",
      previousReply: null,
      classification: classified,
      version: getSokoBotVersion("v37"),
      source: "CHAT",
      personAsked: true,
      cmoOwnerRequest: false,
      grantedCapabilities: ["list_tasks"],
      now: "2026-11-27T06:00:00.000Z",
    });
    expect(receipt.offeredCandidateIds).toEqual(
      classified.rawDecision?.offeredCandidateIds,
    );
    expect(receipt.choice).toBe("MANAGE_WORK");
    expect(receipt.abstain).toBe(true);
    expect(receipt.fallback).toMatchObject({
      applied: true,
      reason: "low_confidence",
      effectiveChoice: "CLARIFY",
    });
    expect(receipt.input.message).not.toContain(
      "sk-ant-secret12345678901234567890",
    );
    expect(storedRouteDecisionReceipt({ decisionReceipt: receipt })).toEqual(
      receipt,
    );
  });

  it("flags stale HIRE_AGENT when the last marketplace agent goes offline during classification", async () => {
    const version = getSokoBotVersion("v37");
    const preCandidates = routeCandidatesForTurn({
      version,
      hasHireableAgent: true,
    });
    const classified = await new JevTurnClassifier(async () =>
      jevRoute("HIRE_AGENT"),
    ).classify("Book a marketplace agent", {
      projectIds: [],
      coworkerIds: [],
      agentIds: ["agent_1"],
      taskIds: [],
      jobIds: [],
    });
    const receipt = buildRouteDecisionReceipt({
      turnId: "turn_stale_agent",
      message: "Book a marketplace agent",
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
    expect(
      receipt.candidates.find((c) => c.id === "HIRE_AGENT")?.available,
    ).toBe(true);
    expect(receipt.validation).toMatchObject({
      status: "stale",
      rejectedChoice: "HIRE_AGENT",
    });
    expect(receipt.validation.availableAtExecution).toBeDefined();
    expect(receipt.validation.availableAtExecution).not.toContain("HIRE_AGENT");
    expect(receipt.validation.availableAtExecution).toContain("CLARIFY");
    expect(receipt.fallback).toMatchObject({
      applied: true,
      reason: "stale_option",
    });

    // Exporting that receipt preserves the execution-time availability snapshot
    // so replay keeps HIRE_AGENT unavailable at dispatch instead of restoring it.
    const exported = receiptToReplayScenario(receipt);
    expect(
      exported.candidates.find((c) => c.id === "HIRE_AGENT")?.available,
    ).toBe(true);
    expect(exported.availableAtExecution).toBeDefined();
    expect(exported.availableAtExecution).not.toContain("HIRE_AGENT");
    expect(exported.availableAtExecution).toContain("CLARIFY");

    // Legacy receipts that stored status="stale" + rejectedChoice without
    // validation.availableAtExecution also keep the stale choice excluded on export.
    const legacyReceipt = {
      ...receipt,
      validation: {
        status: receipt.validation.status,
        rejectedChoice: receipt.validation.rejectedChoice,
        reason: receipt.validation.reason,
        checkedAt: receipt.validation.checkedAt,
      },
    };
    const legacyExported = receiptToReplayScenario(legacyReceipt);
    expect(legacyExported.availableAtExecution).not.toContain("HIRE_AGENT");
    expect(legacyExported.availableAtExecution).toContain("CLARIFY");
  });

  it("captures only expiry-filtered pending intents Jev actually saw and never revives expired proposals", async () => {
    const version = getSokoBotVersion("v37");
    const initialDbPendingIntents = [
      {
        id: "intent_expired_before_jev",
        desiredOutcome: "Expired proposal from initial DB query",
        route: "MANAGE_WORK" as const,
        expiresAt: "2026-11-27T05:59:59.000Z",
        requiresApproval: false,
      },
      {
        id: "intent_approve_1",
        desiredOutcome: "Launch the paid campaign",
        route: "HIRE_AGENT" as const,
        expiresAt: "2026-11-27T07:00:00.000Z",
        requiresApproval: true,
      },
    ];
    const classified = await new JevTurnClassifier(
      async () => jevRoute("CLARIFY"),
      () => new Date("2026-11-27T06:00:00.000Z"),
    ).classify("Yes, go ahead", {
      pendingIntents: initialDbPendingIntents,
      projectIds: [],
      coworkerIds: [],
      agentIds: [],
      taskIds: [],
      jobIds: [],
    });
    const receipt = buildRouteDecisionReceipt({
      turnId: "turn_pending",
      message: "Yes, go ahead",
      // Simulate stale initial DB list still passed by caller.
      pendingProposals: initialDbPendingIntents.map((i) => i.desiredOutcome),
      pendingIntents: initialDbPendingIntents,
      classification: classified,
      version,
      source: "CHAT",
      personAsked: true,
      cmoOwnerRequest: false,
      grantedCapabilities: ["list_tasks"],
      now: "2026-11-27T06:00:00.000Z",
    });
    expect(receipt.input.pendingProposals).toEqual([
      "Launch the paid campaign",
    ]);
    expect(receipt.input.pendingIntents).toEqual([
      {
        id: "intent_approve_1",
        desiredOutcome: "Launch the paid campaign",
        route: "HIRE_AGENT",
        requiresApproval: true,
      },
    ]);
    const exported = receiptToReplayScenario(receipt);
    expect(exported.input.pendingProposals).toEqual([
      "Launch the paid campaign",
    ]);
    expect(exported.input.pendingIntents).toEqual(receipt.input.pendingIntents);

    // When every proposal expired before classification, none survive on the receipt.
    const allExpiredClassified = await new JevTurnClassifier(
      async () => jevRoute("DIRECT_RESPONSE"),
      () => new Date("2026-11-27T08:00:00.000Z"),
    ).classify("Yes, go ahead", {
      pendingIntents: initialDbPendingIntents,
      projectIds: [],
      coworkerIds: [],
      agentIds: [],
      taskIds: [],
      jobIds: [],
    });
    const allExpiredReceipt = buildRouteDecisionReceipt({
      turnId: "turn_pending_expired",
      message: "Yes, go ahead",
      pendingProposals: initialDbPendingIntents.map((i) => i.desiredOutcome),
      pendingIntents: initialDbPendingIntents,
      classification: allExpiredClassified,
      version,
      source: "CHAT",
      personAsked: true,
      cmoOwnerRequest: false,
      grantedCapabilities: ["list_tasks"],
      now: "2026-11-27T08:00:00.000Z",
    });
    expect(allExpiredReceipt.input.pendingProposals).toBeUndefined();
    expect(allExpiredReceipt.input.pendingIntents).toBeUndefined();
  });

  it("marks unchecked HIRE_AGENT as unobserved instead of executable when production chose another route", async () => {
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
    const receipt = buildRouteDecisionReceipt({
      turnId: "turn_unobserved_hire",
      message: "Update the roadmap task",
      classification: classified,
      version,
      source: "CHAT",
      personAsked: true,
      cmoOwnerRequest: false,
      candidatesAtClassification: preCandidates,
      // liveHasHireableAgent intentionally omitted (not checked at dispatch)
      grantedCapabilities: ["update_task", "list_tasks"],
      now: "2026-11-27T06:00:00.000Z",
    });
    expect(receipt.validation.availableAtExecution).not.toContain("HIRE_AGENT");
    expect(receipt.validation.unobservedAtExecution).toEqual(["HIRE_AGENT"]);

    const exported = receiptToReplayScenario(receipt);
    expect(exported.availableAtExecution).not.toContain("HIRE_AGENT");
    expect(exported.unobservedAtExecution).toEqual(["HIRE_AGENT"]);

    // New receipts with complete dispatch observations persist `unobservedAtExecution: []`
    // so an observed live hire target stays executable on export.
    const observedTrueReceipt = buildRouteDecisionReceipt({
      turnId: "turn_observed_hire_true",
      message: "Update the roadmap task",
      classification: classified,
      version,
      source: "CHAT",
      personAsked: true,
      cmoOwnerRequest: false,
      candidatesAtClassification: preCandidates,
      liveHasHireableAgent: true,
      grantedCapabilities: ["update_task", "list_tasks"],
      now: "2026-11-27T06:00:00.000Z",
    });
    expect(observedTrueReceipt.validation.unobservedAtExecution).toEqual([]);
    expect(observedTrueReceipt.validation.availableAtExecution).toContain(
      "HIRE_AGENT",
    );
    const observedTrueExport = receiptToReplayScenario(observedTrueReceipt);
    expect(observedTrueExport.availableAtExecution).toContain("HIRE_AGENT");
    expect(observedTrueExport.unobservedAtExecution).toEqual([]);

    // Historical receipt (missing `unobservedAtExecution`) from a non-hire turn
    // included HIRE_AGENT in `availableAtExecution` without checking the
    // marketplace; exporter treats unselected HIRE_AGENT as unknown.
    const legacyNonHireReceipt = {
      ...observedTrueReceipt,
      receiptId: "rcpt_legacy_non_hire",
      validation: {
        status: observedTrueReceipt.validation.status,
        availableAtExecution:
          observedTrueReceipt.validation.availableAtExecution,
        checkedAt: observedTrueReceipt.validation.checkedAt,
      },
    };
    const legacyNonHireExport = receiptToReplayScenario(legacyNonHireReceipt);
    expect(legacyNonHireExport.availableAtExecution).not.toContain(
      "HIRE_AGENT",
    );
    expect(legacyNonHireExport.unobservedAtExecution).toEqual(["HIRE_AGENT"]);

    // Historical fdf6b38d46-style low-confidence hire abstention recorded
    // status="abstained" and rejectedChoice="HIRE_AGENT" without checking the
    // marketplace; it must stay unknown instead of being treated as executable.
    const legacyLowConfidenceHireReceipt = {
      ...legacyNonHireReceipt,
      receiptId: "rcpt_legacy_low_conf_hire",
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
    const legacyLowConfExport = receiptToReplayScenario(
      legacyLowConfidenceHireReceipt,
    );
    expect(legacyLowConfExport.availableAtExecution).toBeUndefined();
    expect(legacyLowConfExport.unobservedAtExecution).toEqual(["HIRE_AGENT"]);

    // Historical c294b3a8c0-style valid HIRE_AGENT receipt (no availableAtExecution)
    // proved only that the bot had the hire_agent capability, never that a live
    // marketplace agent was online; exporter must mark HIRE_AGENT unobserved.
    const gen1ValidHireReceipt = {
      ...legacyNonHireReceipt,
      receiptId: "rcpt_gen1_c294_valid_hire",
      choice: "HIRE_AGENT",
      validation: {
        status: "valid" as const,
        checkedAt: observedTrueReceipt.validation.checkedAt,
      },
      fallback: { applied: false, effectiveChoice: "HIRE_AGENT" },
    };
    const gen1ValidHireExport = receiptToReplayScenario(gen1ValidHireReceipt);
    expect(gen1ValidHireExport.availableAtExecution).toBeUndefined();
    expect(gen1ValidHireExport.unobservedAtExecution).toEqual(["HIRE_AGENT"]);

    // Historical 9627255aad-style receipt where HIRE_AGENT WAS selected and
    // live-checked (availableAtExecution populated) preserves live availability
    // with explicit empty unobservedAtExecution marker.
    const gen2ValidHireReceipt = {
      ...legacyNonHireReceipt,
      receiptId: "rcpt_gen2_valid_hire",
      choice: "HIRE_AGENT",
      fallback: { applied: false, effectiveChoice: "HIRE_AGENT" },
    };
    const gen2ValidHireExport = receiptToReplayScenario(gen2ValidHireReceipt);
    expect(gen2ValidHireExport.availableAtExecution).toContain("HIRE_AGENT");
    expect(gen2ValidHireExport.unobservedAtExecution).toEqual([]);

    // Historical 9627255aad-style low-confidence raw HIRE_AGENT abstention DID
    // run the live marketplace check and saved the result in availableAtExecution.
    // Preserve BOTH positive (HIRE_AGENT present) and negative (excluded) results.
    const gen2LowConfHireOnline = {
      ...legacyNonHireReceipt,
      receiptId: "rcpt_gen2_low_conf_hire_online",
      choice: "HIRE_AGENT",
      abstain: true,
      abstainReason: "confidence 0.55 below 0.80",
      validation: {
        status: "abstained" as const,
        rejectedChoice: "HIRE_AGENT",
        reason: "confidence 0.55 below 0.80",
        availableAtExecution:
          observedTrueReceipt.validation.availableAtExecution,
        checkedAt: observedTrueReceipt.validation.checkedAt,
      },
      fallback: {
        applied: true,
        reason: "low_confidence" as const,
        effectiveChoice: "CLARIFY",
        policy: "read_only_clarify",
      },
    };
    const gen2LowConfOnlineExport = receiptToReplayScenario(
      gen2LowConfHireOnline,
    );
    expect(gen2LowConfOnlineExport.availableAtExecution).toContain(
      "HIRE_AGENT",
    );
    expect(gen2LowConfOnlineExport.unobservedAtExecution).toEqual([]);

    const gen2LowConfHireOffline = {
      ...gen2LowConfHireOnline,
      receiptId: "rcpt_gen2_low_conf_hire_offline",
      validation: {
        ...gen2LowConfHireOnline.validation,
        availableAtExecution: (
          observedTrueReceipt.validation.availableAtExecution ?? []
        ).filter((id) => id !== "HIRE_AGENT"),
      },
    };
    const gen2LowConfOfflineExport = receiptToReplayScenario(
      gen2LowConfHireOffline,
    );
    expect(gen2LowConfOfflineExport.availableAtExecution).not.toContain(
      "HIRE_AGENT",
    );
    expect(gen2LowConfOfflineExport.unobservedAtExecution).toEqual([]);

    // Historical 2a84e8c5cc non-hire receipt that observed an offline
    // marketplace (availableAtExecution omits HIRE_AGENT, unobservedAtExecution
    // omitted) preserves that observed absence on fresh DB export (parity with
    // JSONL load).
    const gen2NonHireOffline = {
      ...legacyNonHireReceipt,
      receiptId: "rcpt_gen2_2a84_non_hire_offline",
      validation: {
        status: "valid" as const,
        availableAtExecution: (
          observedTrueReceipt.validation.availableAtExecution ?? []
        ).filter((id) => id !== "HIRE_AGENT"),
        checkedAt: observedTrueReceipt.validation.checkedAt,
      },
    };
    const gen2NonHireOfflineExport =
      receiptToReplayScenario(gen2NonHireOffline);
    expect(gen2NonHireOfflineExport.exportVersion).toBe(
      CURRENT_REPLAY_SCENARIO_EXPORT_VERSION,
    );
    expect(gen2NonHireOfflineExport.availableAtExecution).not.toContain(
      "HIRE_AGENT",
    );
    expect(gen2NonHireOfflineExport.unobservedAtExecution).toEqual([]);

    // Historical 2a84e8c5cc selector-error receipt that STILL confirmed an
    // offline marketplace at dispatch (validation.status === "error",
    // availableAtExecution omits HIRE_AGENT, unobservedAtExecution omitted)
    // preserves the observed outage independently of the selector failure.
    const gen2ErrorOffline = {
      ...legacyNonHireReceipt,
      receiptId: "rcpt_gen2_2a84_error_offline",
      choice: null,
      confidence: null,
      probabilities: {},
      abstain: true,
      abstainReason: "Classifier unavailable; reads only.",
      validation: {
        status: "error" as const,
        reason: "Classifier unavailable; reads only.",
        availableAtExecution: (
          observedTrueReceipt.validation.availableAtExecution ?? []
        ).filter((id) => id !== "HIRE_AGENT"),
        checkedAt: observedTrueReceipt.validation.checkedAt,
      },
      fallback: {
        applied: true,
        reason: "selector_error" as const,
        effectiveChoice: "CLARIFY",
        policy: "read_only_clarify",
      },
    };
    const gen2ErrorOfflineExport = receiptToReplayScenario(gen2ErrorOffline);
    expect(gen2ErrorOfflineExport.exportVersion).toBe(
      CURRENT_REPLAY_SCENARIO_EXPORT_VERSION,
    );
    expect(gen2ErrorOfflineExport.availableAtExecution).not.toContain(
      "HIRE_AGENT",
    );
    expect(gen2ErrorOfflineExport.unobservedAtExecution).toEqual([]);
    expect(gen2ErrorOfflineExport.observedOutcome?.originalFailed).toBe(true);

    // Unchecked 9627255aad selector-error receipt that blindly included
    // HIRE_AGENT in availableAtExecution still marks HIRE_AGENT unobserved.
    const gen2ErrorUnchecked = {
      ...gen2ErrorOffline,
      receiptId: "rcpt_gen2_9627_error_unchecked",
      validation: {
        ...gen2ErrorOffline.validation,
        availableAtExecution:
          observedTrueReceipt.validation.availableAtExecution,
      },
    };
    const gen2ErrorUncheckedExport =
      receiptToReplayScenario(gen2ErrorUnchecked);
    expect(gen2ErrorUncheckedExport.exportVersion).toBe(
      CURRENT_REPLAY_SCENARIO_EXPORT_VERSION,
    );
    expect(gen2ErrorUncheckedExport.availableAtExecution).not.toContain(
      "HIRE_AGENT",
    );
    expect(gen2ErrorUncheckedExport.unobservedAtExecution).toEqual([
      "HIRE_AGENT",
    ]);
  });

  it("keeps raw decision receipts out of model-visible getContext / refresh_context results", async () => {
    const version = {
      ...getSokoBotVersion("v37"),
      decisionReceipts: true as const,
    };
    const receipt = buildRouteDecisionReceipt({
      turnId: "turn_ctx",
      message: "Save the revised caption.",
      classification: await new JevTurnClassifier(async () =>
        jevRoute("CLARIFY"),
      ).classify("Save the revised caption.", {
        projectIds: [],
        coworkerIds: [],
        agentIds: [],
        taskIds: [],
        jobIds: [],
      }),
      version,
      source: "CHAT",
      personAsked: true,
      cmoOwnerRequest: false,
      grantedCapabilities: ["list_tasks"],
    });
    contextSnapshotFindFirst.mockResolvedValueOnce({
      packet: { trigger: { source: "CHAT" } },
      hash: "h1",
      schemaVersion: 1,
      generatedAt: new Date("2026-11-27T06:00:00.000Z"),
    });
    resolveVersionMock.mockResolvedValueOnce(version);
    loadPersonaMock.mockResolvedValueOnce({ name: "Nova" });
    turnFindUnique.mockResolvedValueOnce({
      clientTurnId: "chat:1",
      source: "CHAT",
      route: "CLARIFY",
      classification: { decisionReceipt: receipt },
    });

    const ctx = await getContext(
      {
        authorize: vi.fn(async () => ({
          turn: { id: "turn_ctx", sokoBotId: "bot_1", versionId: "v37" },
          grant: { contextSnapshotId: "snap_1" },
        })),
      } as never,
      { sessionId: "sess_1", turnId: "turn_ctx" },
    );
    expect(ctx).not.toHaveProperty("routeDecisionReceipt");
    expect(ctx).not.toHaveProperty("decisionReceipt");
    expect(JSON.stringify(ctx)).not.toContain(receipt.receiptId);
  });
});

describe("runtime persistence, outcome gating, and approved dev-only export", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    transactionMock.mockImplementation(
      async (callback: (tx: unknown) => unknown) =>
        callback({
          $executeRaw: vi.fn(),
          sokoBotRuntimeEvent: {
            findFirst: runtimeEventFindFirst,
            create: runtimeEventCreate,
          },
        }),
    );
    turnFindMany.mockResolvedValue([]);
    delegationFindMany.mockResolvedValue([]);
    watchFindMany.mockResolvedValue([]);
  });

  it("deduplicates route decision receipts by receiptId and emits via Core-internal helper", async () => {
    const receipt = buildRouteDecisionReceipt({
      turnId: "turn_1",
      message: "List my tasks",
      classification: await new JevTurnClassifier(async () =>
        jevRoute("DIRECT_RESPONSE"),
      ).classify("List my tasks", {
        projectIds: [],
        coworkerIds: [],
        agentIds: [],
        taskIds: [],
        jobIds: [],
      }),
      version: getSokoBotVersion("v37"),
      source: "CHAT",
      personAsked: true,
      cmoOwnerRequest: false,
      grantedCapabilities: ["list_tasks"],
    });
    runtimeEventFindFirst
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ id: "evt_existing" });

    const log = new RuntimeEventLog("turn_1", "sess_1");
    expect(await recordDecisionReceiptOnce(log, receipt)).toBe(true);
    expect(await recordDecisionReceiptOnce(log, receipt)).toBe(false);
    expect(runtimeEventCreate).toHaveBeenCalledTimes(1);
    expect(runtimeEventCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ type: DECISION_RECEIPT_EVENT }),
      }),
    );

    turnFindUnique.mockResolvedValueOnce({
      classification: { decisionReceipt: receipt },
    });
    runtimeEventFindFirst.mockResolvedValueOnce({ id: "evt_existing" });
    expect(await emitStoredRouteDecisionReceipt("turn_1", "sess_1")).toBe(
      false,
    );
  });

  it("writes decision.outcome only when version.decisionReceipts is enabled", async () => {
    turnFindUnique.mockResolvedValue({
      sokoBotId: "bot_1",
      versionId: "v37",
      eveSessionId: "sess_1",
      source: "CHAT",
      status: "COMPLETED",
      route: "MANAGE_WORK",
      chainDepth: 0,
      classification: { confidence: 0.9 },
      usage: { inputTokens: 42_000, outputTokens: 800, costUsd: 0.03 },
      durationMs: 5_200,
      toolCalls: [
        {
          capability: "create_social_post",
          status: "COMPLETED",
          errorKind: null,
        },
      ],
    });

    resolveVersionMock.mockResolvedValueOnce(getSokoBotVersion("v37"));
    await logSokoBotRouteOutcome("turn_live");
    expect(runtimeEventCreate).not.toHaveBeenCalled();

    resolveVersionMock.mockResolvedValueOnce({
      ...getSokoBotVersion("v37"),
      decisionReceipts: true,
    });
    runtimeEventFindFirst.mockResolvedValue(null);
    await logSokoBotRouteOutcome("turn_flagged");
    expect(runtimeEventCreate).toHaveBeenCalledTimes(1);
    expect(runtimeEventCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          type: DECISION_OUTCOME_EVENT,
          data: expect.objectContaining({
            writes: ["create_social_post"],
            routeDisagreed: false,
            inputTokens: 42_000,
          }),
        }),
      }),
    );
  });

  it("exports ONLY approved dev eval turn chains, never ordinary user chat or holdout chains, and leaves expect unlabelled", async () => {
    const failedCaptionReceipt = buildRouteDecisionReceipt({
      turnId: "turn_dev_1",
      message: "Save the revised caption.",
      classification: await new JevTurnClassifier(async () =>
        jevRoute("CLARIFY"),
      ).classify("Save the revised caption.", {
        projectIds: [],
        coworkerIds: [],
        agentIds: [],
        taskIds: [],
        jobIds: [],
      }),
      version: getSokoBotVersion("cmo-v25"),
      source: "CHAT",
      personAsked: true,
      cmoOwnerRequest: true,
      grantedCapabilities: ["update_social_posts"],
    });

    // Approved dev result owns turn_dev_1; holdout owns turn_holdout_root -> turn_holdout_child.
    // An ordinary customer turn ("turn_customer_chat") is NOT in any dev eval result.
    evalResultFindMany
      .mockResolvedValueOnce([
        {
          id: "res_dev_1",
          runId: "run_dev_01",
          caseId: "owner-cuso-change-plan",
          turnId: "turn_dev_1",
          state: { steps: [{ turnIds: ["turn_dev_1"] }] },
        },
      ])
      .mockResolvedValueOnce([
        {
          id: "res_holdout_1",
          turnId: "turn_holdout_root",
          state: { steps: [{ turnIds: ["turn_holdout_root"] }] },
        },
      ]);
    turnFindMany
      .mockResolvedValueOnce([]) // dev children
      .mockResolvedValueOnce([{ id: "turn_holdout_child" }]) // holdout children
      .mockResolvedValueOnce([]); // holdout grandchildren

    runtimeEventFindMany
      .mockResolvedValueOnce([
        {
          turnId: "turn_dev_1",
          data: failedCaptionReceipt,
          turn: { clientTurnId: "lab:eval:res_dev_1:0" },
        },
      ])
      .mockResolvedValueOnce([
        {
          turnId: "turn_dev_1",
          data: {
            schemaVersion: 1,
            turnId: "turn_dev_1",
            recordedAt: "2026-11-27T06:01:00.000Z",
            turnStatus: "COMPLETED",
            writes: ["update_social_posts"],
            toolCallCount: 2,
            toolErrors: 0,
            toolRefusals: 0,
            routeDisagreed: true,
            inputTokens: 80_000,
            outputTokens: 600,
            turnCostUsd: 0.05,
            turnDurationMs: 9_000,
          },
        },
      ]);

    const exported = await exportDecisionReceiptsFromDb({
      evalRunId: "run_dev_01",
      limit: 10,
    });
    // Query strictly restricts to positively approved dev turn IDs (never customer turns or holdout).
    expect(runtimeEventFindMany).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        where: expect.objectContaining({
          turnId: { in: ["turn_dev_1"] },
        }),
      }),
    );
    expect(exported).toHaveLength(1);
    expect(exported[0]?.source).toBe(
      "dev-eval:run_dev_01:owner-cuso-change-plan",
    );
    // Critical: failed CLARIFY decision must NOT grade itself correct.
    expect(exported[0]?.expect).toBeUndefined();
    expect(exported[0]?.observedOutcome).toMatchObject({
      originalChoice: "CLARIFY",
      originalEffectiveChoice: "CLARIFY",
      writes: ["update_social_posts"],
    });

    // When no approved dev eval results exist, returns [] without scanning ordinary turns.
    vi.clearAllMocks();
    evalResultFindMany.mockResolvedValueOnce([]).mockResolvedValueOnce([]);
    expect(await exportDecisionReceiptsFromDb({ limit: 10 })).toEqual([]);
    expect(runtimeEventFindMany).not.toHaveBeenCalled();

    // Direct helper leaves expect omitted unless caller supplies an explicit reviewed label.
    const rawDirect = receiptToReplayScenario(failedCaptionReceipt, null);
    expect(rawDirect.expect).toBeUndefined();
    const reviewedDirect = receiptToReplayScenario(failedCaptionReceipt, null, {
      expect: { acceptedChoices: ["MANAGE_WORK"] },
    });
    expect(reviewedDirect.expect).toEqual({ acceptedChoices: ["MANAGE_WORK"] });
  });
});
