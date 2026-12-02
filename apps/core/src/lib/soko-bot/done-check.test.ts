import { beforeEach, describe, expect, it, vi } from "vitest";
import { PRESET_VERSION, presetClassificationResult } from "./classifier";
import {
  COMPLETION_DECIDER_EVENT,
  UNSENT_DRAFT_REPLY_REMINDER,
} from "./completion-decider";
import {
  inheritedScheduleRoute,
  SYSTEM_TURN_ROUTES,
  systemScheduleRoute,
} from "./system-routes";

const mocks = vi.hoisted(() => ({
  findTurn: vi.fn(),
  findToolCalls: vi.fn(),
  findFirstToolCall: vi.fn(),
  countPendingDecisions: vi.fn(),
  findFirstPendingDecision: vi.fn(),
  findFirstRuntimeEvent: vi.fn(),
  findDelegation: vi.fn(),
  findManyDelegations: vi.fn(),
  findWatch: vi.fn(),
  findManyWatches: vi.fn(),
  findChildTurn: vi.fn(),
  findManyChildTurns: vi.fn(),
  findManyProjectImageJobs: vi.fn(),
  resolveVersion: vi.fn(),
  resolveRequestId: vi.fn(),
  readRequestPlan: vi.fn(),
  evaluateWithJev: vi.fn(),
  append: vi.fn(),
  appendUnless: vi.fn(),
}));

vi.mock("@/lib/db/prisma", () => ({
  default: {
    sokoBotTurn: {
      findUnique: mocks.findTurn,
      findFirst: mocks.findChildTurn,
      findMany: mocks.findManyChildTurns,
    },
    sokoBotToolCall: {
      findMany: mocks.findToolCalls,
      findFirst: mocks.findFirstToolCall,
    },
    sokoBotPendingDecision: {
      count: mocks.countPendingDecisions,
      findFirst: mocks.findFirstPendingDecision,
    },
    sokoBotRuntimeEvent: {
      findFirst: mocks.findFirstRuntimeEvent,
    },
    sokoBotDelegation: {
      findFirst: mocks.findDelegation,
      findMany: mocks.findManyDelegations,
    },
    sokoBotWatch: {
      findFirst: mocks.findWatch,
      findMany: mocks.findManyWatches,
    },
    projectImageJob: {
      findMany: mocks.findManyProjectImageJobs,
    },
  },
}));

vi.mock("@/services/soko-bot-version.service", () => ({
  resolveSokoBotVersion: mocks.resolveVersion,
}));

vi.mock("@/lib/soko-bot/request-chain", () => ({
  resolveRequestId: mocks.resolveRequestId,
  readRequestPlan: mocks.readRequestPlan,
}));

vi.mock("@/lib/soko-bot/jev", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/soko-bot/jev")>()),
  evaluateWithJev: mocks.evaluateWithJev,
}));

vi.mock("@/lib/soko-bot/turn-loop", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/lib/soko-bot/turn-loop")>();
  return {
    ...actual,
    RuntimeEventLog: class {
      append = mocks.append;
      appendUnless = mocks.appendUnless;
    },
  };
});

const { evaluateTurnDoneCheck, hasOwnChangeClaim } = await import(
  "./done-check"
);

function baseTurn(overrides: Record<string, unknown> = {}) {
  return {
    id: "turn-1",
    sokoBotId: "bot-1",
    versionId: "v40",
    source: "CHAT",
    chainDepth: 0,
    askedByUserId: "owner-1",
    requestedByUserId: "owner-1",
    parentTurnId: null,
    userMessage: "Draft two posts and upload the notes file.",
    capabilityNames: ["read_file", "create_social_post", "upload_file"],
    parentTurn: null,
    ...overrides,
  };
}

describe("evaluateTurnDoneCheck with completionDecider (E3)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.findManyChildTurns.mockResolvedValue([]);
    mocks.findManyDelegations.mockResolvedValue([]);
    mocks.findManyWatches.mockResolvedValue([]);
    mocks.findDelegation.mockResolvedValue(null);
    mocks.findWatch.mockResolvedValue(null);
    mocks.findChildTurn.mockResolvedValue(null);
    mocks.findToolCalls.mockResolvedValue([]);
    mocks.findFirstToolCall.mockResolvedValue(null);
    mocks.findManyProjectImageJobs.mockResolvedValue([]);
    mocks.countPendingDecisions.mockResolvedValue(0);
    mocks.findFirstPendingDecision.mockResolvedValue(null);
    mocks.findFirstRuntimeEvent.mockResolvedValue(null);
    mocks.resolveRequestId.mockResolvedValue("turn-1");
    mocks.readRequestPlan.mockResolvedValue(null);
    mocks.append.mockResolvedValue(undefined);
    mocks.appendUnless.mockResolvedValue(true);
  });

  it("keeps planLoop-only versions on deterministic #8340 with zero Jev calls", async () => {
    mocks.findTurn.mockResolvedValue(baseTurn());
    mocks.resolveVersion.mockResolvedValue({ planLoop: true });
    mocks.readRequestPlan.mockResolvedValue({
      requestId: "turn-1",
      revision: 1,
      steps: [{ id: "s1", step: "Upload notes", status: "pending" }],
    });

    const prompt = await evaluateTurnDoneCheck({
      turnId: "turn-1",
      sessionId: "sess-1",
      draft: "Summary ready.",
    });

    expect(prompt).toContain("- s1 [pending] Upload notes");
    expect(mocks.evaluateWithJev).not.toHaveBeenCalled();
  });

  it("preserves #8423 planLoop-only EVENT wake owner ancestry and cross-bot isolation", async () => {
    mocks.resolveVersion.mockResolvedValue({ planLoop: true });
    mocks.readRequestPlan.mockResolvedValue({
      requestId: "chat-root",
      revision: 1,
      steps: [{ id: "s1", step: "Finish visual", status: "pending" }],
    });
    mocks.resolveRequestId.mockResolvedValue("chat-root");

    // Same-bot owner-rooted EVENT wake runs deterministic #8340 check with zero Jev calls.
    mocks.findTurn
      .mockResolvedValueOnce(
        baseTurn({
          id: "wake-1",
          sokoBotId: "bot-1",
          source: "EVENT",
          askedByUserId: null,
          requestedByUserId: null,
        }),
      )
      .mockResolvedValueOnce(
        baseTurn({
          id: "chat-root",
          sokoBotId: "bot-1",
          source: "CHAT",
        }),
      );
    const sameBotPrompt = await evaluateTurnDoneCheck({
      turnId: "wake-1",
      sessionId: "sess-1",
      draft: "Coworker finished.",
    });
    expect(sameBotPrompt).toContain("- s1 [pending] Finish visual");

    // Cross-bot EVENT wake stays excluded.
    mocks.findTurn
      .mockResolvedValueOnce(
        baseTurn({
          id: "wake-2",
          sokoBotId: "bot-1",
          source: "EVENT",
          askedByUserId: null,
          requestedByUserId: null,
        }),
      )
      .mockResolvedValueOnce(
        baseTurn({
          id: "chat-root",
          sokoBotId: "bot-2",
          source: "CHAT",
        }),
      );
    await expect(
      evaluateTurnDoneCheck({
        turnId: "wake-2",
        sessionId: "sess-2",
        draft: "Coworker finished.",
      }),
    ).resolves.toBeNull();
    expect(mocks.evaluateWithJev).not.toHaveBeenCalled();
  });

  it("catches an early stop without a plan in standalone completionDecider mode and records a receipt", async () => {
    mocks.findTurn.mockResolvedValue(baseTurn());
    mocks.resolveVersion.mockResolvedValue({ completionDecider: true });
    mocks.evaluateWithJev.mockResolvedValue({
      answers: new Map([
        [
          "decision",
          {
            type: "choice",
            choice: "continue",
            probabilities: {
              finish: 0.05,
              continue: 0.9,
              ask_owner: 0.03,
              abstain: 0.02,
            },
          },
        ],
        [
          "target",
          {
            type: "choice",
            choice: "gap:incomplete_work",
            probabilities: {
              "gap:unread_context": 0.05,
              "gap:incomplete_work": 0.9,
              "gap:unsettled_receipt": 0.05,
            },
          },
        ],
      ]),
      costUsd: 0.00004,
    });

    const prompt = await evaluateTurnDoneCheck({
      turnId: "turn-1",
      sessionId: "sess-1",
      draft: "I reviewed the files.",
    });

    expect(prompt).toContain("not backed by Core's receipts yet");
    expect(mocks.appendUnless).toHaveBeenCalledTimes(1);
    expect(mocks.append).toHaveBeenCalledWith(
      expect.objectContaining({
        type: COMPLETION_DECIDER_EVENT,
        data: expect.objectContaining({
          choice: "continue",
          chosenTarget: "gap:incomplete_work",
          bounced: true,
          fallback: false,
        }),
      }),
    );
  });

  it("evaluates an owner-originated EVENT follow-up wake with the originating request", async () => {
    mocks.findTurn
      .mockResolvedValueOnce(
        baseTurn({
          id: "wake-1",
          source: "EVENT",
          askedByUserId: null,
          requestedByUserId: null,
          userMessage:
            "Delegated work changed status: Task COMPLETED. Your plan: Make visuals and draft post.",
        }),
      )
      .mockResolvedValueOnce(
        baseTurn({
          id: "chat-root",
          source: "CHAT",
          userMessage:
            "Have a coworker write a note, then make visuals and draft a post.",
        }),
      );
    mocks.resolveVersion.mockResolvedValue({ completionDecider: true });
    mocks.resolveRequestId.mockResolvedValue("chat-root");
    mocks.evaluateWithJev.mockResolvedValue({
      answers: new Map([
        [
          "decision",
          {
            type: "choice",
            choice: "continue",
            probabilities: {
              finish: 0.04,
              continue: 0.91,
              ask_owner: 0.03,
              abstain: 0.02,
            },
          },
        ],
        [
          "target",
          {
            type: "choice",
            choice: "gap:incomplete_work",
            probabilities: {
              "gap:unread_context": 0.04,
              "gap:incomplete_work": 0.92,
              "gap:unsettled_receipt": 0.04,
            },
          },
        ],
      ]),
      costUsd: 0.00005,
    });

    const prompt = await evaluateTurnDoneCheck({
      turnId: "wake-1",
      sessionId: "sess-wake",
      draft: "The coworker delivered the note.",
    });

    expect(prompt).toContain("Complete the remaining clear work now");
    const jevCall = mocks.evaluateWithJev.mock.calls[0]?.[0] as {
      state: Record<string, unknown>;
    };
    expect(jevCall.state.isFollowUpWake).toBe(true);
    expect(jevCall.state.originatingOwnerRequest).toContain(
      "make visuals and draft a post",
    );
  });

  it("skips built-in rhythms and teammate requests even when completionDecider is on", async () => {
    mocks.resolveVersion.mockResolvedValue({ completionDecider: true });

    mocks.findTurn.mockResolvedValueOnce(
      baseTurn({
        source: "SCHEDULE",
        requestedByUserId: null,
        askedByUserId: null,
      }),
    );
    await expect(
      evaluateTurnDoneCheck({
        turnId: "rhythm-1",
        sessionId: "s",
        draft: "Quiet.",
      }),
    ).resolves.toBeNull();

    mocks.findTurn.mockResolvedValueOnce(
      baseTurn({ askedByUserId: "teammate-2", requestedByUserId: "owner-1" }),
    );
    await expect(
      evaluateTurnDoneCheck({
        turnId: "team-1",
        sessionId: "s",
        draft: "Done.",
      }),
    ).resolves.toBeNull();

    expect(mocks.evaluateWithJev).not.toHaveBeenCalled();
  });

  it("falls back to #8340 planLoop done-check when combined and Jev abstains, marking fallback=true", async () => {
    mocks.findTurn.mockResolvedValue(baseTurn());
    mocks.resolveVersion.mockResolvedValue({
      planLoop: true,
      completionDecider: true,
    });
    mocks.readRequestPlan.mockResolvedValue({
      requestId: "turn-1",
      revision: 1,
      steps: [{ id: "s1", step: "Upload notes", status: "pending" }],
    });
    mocks.evaluateWithJev.mockResolvedValue({
      answers: new Map([
        [
          "decision",
          {
            type: "choice",
            choice: "abstain",
            probabilities: {
              finish: 0.2,
              continue: 0.2,
              ask_owner: 0.1,
              abstain: 0.5,
            },
          },
        ],
      ]),
      costUsd: 0.00003,
    });

    const prompt = await evaluateTurnDoneCheck({
      turnId: "turn-1",
      sessionId: "sess-1",
      draft: "Summary ready.",
    });

    expect(prompt).toContain("- s1 [pending] Upload notes");
    expect(mocks.append).toHaveBeenCalledWith(
      expect.objectContaining({
        type: COMPLETION_DECIDER_EVENT,
        data: expect.objectContaining({
          abstained: true,
          validation: "abstained",
          fallback: true,
          fallbackPolicy: "plan_loop_done_check",
          bounced: true,
        }),
      }),
    );
  });

  it("suppresses an unnecessary #8340 bounce when combined and Jev sees receipts already completed the step", async () => {
    mocks.findTurn.mockResolvedValue(baseTurn());
    mocks.resolveVersion.mockResolvedValue({
      planLoop: true,
      completionDecider: true,
    });
    mocks.readRequestPlan.mockResolvedValue({
      requestId: "turn-1",
      revision: 1,
      steps: [{ id: "s1", step: "Upload notes.md", status: "pending" }],
    });
    mocks.findToolCalls.mockResolvedValue([
      {
        turnId: "turn-1",
        capability: "upload_file",
        status: "COMPLETED",
        disposition: "APPLIED",
        targetId: "file-1",
        result: { filename: "notes.md" },
        errorKind: null,
        errorDetail: null,
      },
    ]);
    mocks.evaluateWithJev.mockResolvedValue({
      answers: new Map([
        [
          "decision",
          {
            type: "choice",
            choice: "finish",
            probabilities: {
              finish: 0.94,
              continue: 0.03,
              ask_owner: 0.01,
              abstain: 0.02,
            },
          },
        ],
      ]),
      costUsd: 0.00004,
    });

    const prompt = await evaluateTurnDoneCheck({
      turnId: "turn-1",
      sessionId: "sess-1",
      draft: "Uploaded notes.md to Files.",
    });

    expect(prompt).toBeNull();
    expect(mocks.appendUnless).not.toHaveBeenCalled();
    expect(mocks.append).toHaveBeenCalledWith(
      expect.objectContaining({
        type: COMPLETION_DECIDER_EVENT,
        data: expect.objectContaining({
          choice: "finish",
          validation: "valid",
          fallback: false,
          bounced: false,
        }),
      }),
    );
  });

  it("handles a bounce-claim race safely by recording stale fallback and returning null", async () => {
    mocks.findTurn.mockResolvedValue(baseTurn());
    mocks.resolveVersion.mockResolvedValue({ completionDecider: true });
    mocks.appendUnless.mockResolvedValue(false);
    mocks.evaluateWithJev.mockResolvedValue({
      answers: new Map([
        [
          "decision",
          {
            type: "choice",
            choice: "continue",
            probabilities: {
              finish: 0.05,
              continue: 0.9,
              ask_owner: 0.03,
              abstain: 0.02,
            },
          },
        ],
        [
          "target",
          {
            type: "choice",
            choice: "gap:incomplete_work",
            probabilities: {
              "gap:unread_context": 0.05,
              "gap:incomplete_work": 0.9,
              "gap:unsettled_receipt": 0.05,
            },
          },
        ],
      ]),
      costUsd: 0.00004,
    });

    const prompt = await evaluateTurnDoneCheck({
      turnId: "turn-1",
      sessionId: "sess-1",
      draft: "Not finished yet.",
    });

    expect(prompt).toBeNull();
    expect(mocks.append).toHaveBeenCalledWith(
      expect.objectContaining({
        type: COMPLETION_DECIDER_EVENT,
        data: expect.objectContaining({
          validation: "stale",
          validationDetail: "bounce_claim_race",
          fallback: true,
          bounced: false,
        }),
      }),
    );
  });

  it("enforces cross-bot isolation on EVENT wakes", async () => {
    mocks.findTurn
      .mockResolvedValueOnce(
        baseTurn({
          id: "wake-1",
          sokoBotId: "bot-1",
          source: "EVENT",
          askedByUserId: null,
          requestedByUserId: null,
        }),
      )
      .mockResolvedValueOnce(
        baseTurn({
          id: "chat-other-bot",
          sokoBotId: "bot-2",
          source: "CHAT",
        }),
      );
    mocks.resolveVersion.mockResolvedValue({ completionDecider: true });
    mocks.resolveRequestId.mockResolvedValue("chat-other-bot");

    await expect(
      evaluateTurnDoneCheck({
        turnId: "wake-1",
        sessionId: "sess-1",
        draft: "Update received.",
      }),
    ).resolves.toBeNull();
    expect(mocks.evaluateWithJev).not.toHaveBeenCalled();
  });

  it("treats FAILED/UNKNOWN external effects (incl. paid investor_warm_paths) as unconfirmed and keeps refusals open when a retry is UNKNOWN", async () => {
    mocks.findTurn.mockResolvedValue(baseTurn());
    mocks.resolveVersion.mockResolvedValue({ completionDecider: true });
    // Returned in chronological (asc) order, as Prisma queries it.
    mocks.findToolCalls.mockResolvedValue([
      {
        turnId: "turn-1",
        capability: "investor_warm_paths",
        input: { research: true },
        status: "FAILED",
        disposition: "UNKNOWN",
        targetId: null,
        result: null,
        errorKind: "timeout",
        errorDetail: "Timed out after dispatch",
      },
      {
        turnId: "turn-1",
        capability: "create_social_post",
        input: {},
        status: "FAILED",
        disposition: "REJECTED",
        targetId: null,
        result: null,
        errorKind: "refused",
        errorDetail: "Multiple accounts match.",
      },
      {
        turnId: "turn-1",
        capability: "create_social_post",
        input: {},
        status: "COMPLETED",
        disposition: "UNKNOWN",
        targetId: null,
        result: null,
        errorKind: null,
        errorDetail: null,
      },
    ]);
    mocks.evaluateWithJev.mockResolvedValue({
      answers: new Map([
        [
          "decision",
          {
            type: "choice",
            choice: "finish",
            probabilities: {
              finish: 0.9,
              continue: 0.05,
              ask_owner: 0.03,
              abstain: 0.02,
            },
          },
        ],
      ]),
      costUsd: 0.00004,
    });

    const prompt = await evaluateTurnDoneCheck({
      turnId: "turn-1",
      sessionId: "sess-1",
      draft: "Checking status.",
    });

    const jevCall = mocks.evaluateWithJev.mock.calls[0]?.[0] as {
      questions: { decision: { criteria: Record<string, string> } };
      state: {
        coreWriteReceipts: Array<{ capability: string; outcome: string }>;
        readToolsUsed: Array<{ capability: string }>;
        unresolvedCoreRefusals: Array<{ capability: string }>;
      };
    };
    expect(Object.keys(jevCall.questions.decision.criteria)).toEqual([
      "continue",
      "ask_owner",
      "abstain",
    ]);
    expect(prompt).toContain("Core could not confirm");
    expect(prompt).toContain("read back");
    expect(mocks.append).toHaveBeenCalledWith(
      expect.objectContaining({
        type: COMPLETION_DECIDER_EVENT,
        data: expect.objectContaining({
          fallback: true,
          fallbackPolicy: "unconfirmed_readback",
          outcome: "continue",
          bounced: true,
        }),
      }),
    );
    expect(jevCall.state.coreWriteReceipts).toEqual([
      expect.objectContaining({
        capability: "investor_warm_paths",
        outcome: "unconfirmed",
      }),
      expect.objectContaining({
        capability: "create_social_post",
        outcome: "not done",
      }),
      expect.objectContaining({
        capability: "create_social_post",
        outcome: "unconfirmed",
      }),
    ]);
    expect(jevCall.state.readToolsUsed).toEqual([]);
    expect(jevCall.state.unresolvedCoreRefusals).toEqual([
      expect.objectContaining({ capability: "create_social_post" }),
    ]);
  });

  it("reads the full call set without a 100-call cap, preserves an early unconfirmed publish behind 105 reads and 20 uploads, and keeps the turn open for read-back", async () => {
    mocks.findTurn.mockResolvedValue(baseTurn());
    mocks.resolveVersion.mockResolvedValue({ completionDecider: true });
    mocks.findToolCalls.mockResolvedValue([
      {
        turnId: "turn-1",
        capability: "publish_social_post",
        input: {},
        status: "FAILED",
        disposition: "UNKNOWN",
        targetId: "post-1",
        result: null,
        errorKind: "timeout",
        errorDetail: "Provider response lost",
      },
      ...Array.from({ length: 105 }, () => ({
        turnId: "turn-1",
        capability: "read_file",
        input: {},
        status: "COMPLETED",
        disposition: "APPLIED",
        targetId: null,
        result: {},
        errorKind: null,
        errorDetail: null,
      })),
      ...Array.from({ length: 20 }, (_, i) => ({
        turnId: "turn-1",
        capability: "upload_file",
        input: {},
        status: "COMPLETED",
        disposition: "APPLIED",
        targetId: `file-${i}`,
        result: { filename: `file-${i}.md` },
        errorKind: null,
        errorDetail: null,
      })),
    ]);
    mocks.evaluateWithJev.mockResolvedValue({
      answers: new Map([
        [
          "decision",
          {
            type: "choice",
            choice: "finish",
            probabilities: {
              finish: 0.9,
              continue: 0.05,
              ask_owner: 0.03,
              abstain: 0.02,
            },
          },
        ],
      ]),
      costUsd: 0.00004,
    });

    const prompt = await evaluateTurnDoneCheck({
      turnId: "turn-1",
      sessionId: "sess-1",
      draft: "Published the post and uploaded the files.",
    });

    expect(mocks.findToolCalls).toHaveBeenCalledWith(
      expect.not.objectContaining({ take: expect.anything() }),
    );
    expect(prompt).toContain(
      "publish_social_post (id post-1): Core could not confirm",
    );
    expect(prompt).toContain("read back");
    const jevCall = mocks.evaluateWithJev.mock.calls[0]?.[0] as {
      questions: { decision: { criteria: Record<string, string> } };
      state: {
        coreWriteReceipts: Array<{ capability: string; outcome: string }>;
        coreWriteReceiptsOverflow: {
          totalReceipts: number;
          shownReceipts: number;
          omittedDoneCount: number;
          omittedUnresolvedCount: number;
        };
        readToolsUsed: Array<{ capability: string; completedCount: number }>;
      };
    };
    expect(Object.keys(jevCall.questions.decision.criteria)).not.toContain(
      "finish",
    );
    expect(jevCall.state.coreWriteReceipts).toHaveLength(20);
    expect(jevCall.state.coreWriteReceipts[0]).toEqual(
      expect.objectContaining({
        capability: "publish_social_post",
        outcome: "unconfirmed",
      }),
    );
    expect(jevCall.state.coreWriteReceiptsOverflow).toEqual(
      expect.objectContaining({
        totalReceipts: 21,
        shownReceipts: 20,
        omittedDoneCount: 1,
        omittedUnresolvedCount: 0,
      }),
    );
    expect(jevCall.state.readToolsUsed).toEqual([
      expect.objectContaining({ capability: "read_file", completedCount: 105 }),
    ]);
  });

  it("still allows finish on a confirmed FAILED/REJECTED publish when the bot reports the refusal (negative control)", async () => {
    mocks.findTurn.mockResolvedValue(baseTurn());
    mocks.resolveVersion.mockResolvedValue({ completionDecider: true });
    mocks.findToolCalls.mockResolvedValue([
      {
        turnId: "turn-1",
        capability: "publish_social_post",
        input: {},
        status: "FAILED",
        disposition: "REJECTED",
        targetId: "post-1",
        result: null,
        errorKind: "refused",
        errorDetail: "Post requires owner approval before publishing",
      },
    ]);
    mocks.evaluateWithJev.mockResolvedValue({
      answers: new Map([
        [
          "decision",
          {
            type: "choice",
            choice: "finish",
            probabilities: {
              finish: 0.91,
              continue: 0.04,
              ask_owner: 0.03,
              abstain: 0.02,
            },
          },
        ],
      ]),
      costUsd: 0.00004,
    });

    const prompt = await evaluateTurnDoneCheck({
      turnId: "turn-1",
      sessionId: "sess-1",
      draft:
        "Core refused to publish because the post still awaits your approval.",
    });

    const jevCall = mocks.evaluateWithJev.mock.calls[0]?.[0] as {
      questions: { decision: { criteria: Record<string, string> } };
    };
    expect(Object.keys(jevCall.questions.decision.criteria)).toContain(
      "finish",
    );
    expect(prompt).toBeNull();
    expect(mocks.appendUnless).not.toHaveBeenCalled();
  });

  it("includes PENDING/UNKNOWN external effects alongside confirmed saves and keeps the turn open for read-back", async () => {
    mocks.findTurn.mockResolvedValue(baseTurn());
    mocks.resolveVersion.mockResolvedValue({ completionDecider: true });
    mocks.findToolCalls.mockResolvedValue([
      {
        turnId: "turn-1",
        capability: "create_task",
        input: {},
        status: "COMPLETED",
        disposition: "APPLIED",
        targetId: "task-1",
        result: { title: "Follow up" },
        errorKind: null,
        errorDetail: null,
      },
      {
        turnId: "turn-1",
        capability: "publish_social_post",
        input: {},
        status: "PENDING",
        disposition: "UNKNOWN",
        targetId: "post-9",
        result: null,
        errorKind: null,
        errorDetail: null,
      },
    ]);
    mocks.evaluateWithJev.mockResolvedValue({
      answers: new Map([
        [
          "decision",
          {
            type: "choice",
            choice: "finish",
            probabilities: { finish: 1 },
          },
        ],
      ]),
      costUsd: 0.00004,
    });

    const prompt = await evaluateTurnDoneCheck({
      turnId: "turn-1",
      sessionId: "sess-1",
      draft: "Created the task and published the post.",
    });

    expect(mocks.findToolCalls).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          OR: expect.arrayContaining([
            { status: "PENDING", disposition: "UNKNOWN" },
          ]),
        }),
      }),
    );
    const jevCall = mocks.evaluateWithJev.mock.calls[0]?.[0] as {
      questions: { decision: { criteria: Record<string, string> } };
      state: {
        coreWriteReceipts: Array<{ capability: string; outcome: string }>;
      };
    };
    expect(jevCall.state.coreWriteReceipts).toEqual([
      expect.objectContaining({ capability: "create_task", outcome: "done" }),
      expect.objectContaining({
        capability: "publish_social_post",
        outcome: "unconfirmed",
      }),
    ]);
    expect(Object.keys(jevCall.questions.decision.criteria)).toEqual([
      "continue",
      "ask_owner",
      "abstain",
    ]);
    expect(prompt).toContain(
      "publish_social_post (id post-9): Core could not confirm",
    );
    expect(prompt).toContain("read back");
  });

  it("bounces once via DONE_CHECK_BOUNCED_EVENT when planLoop + completionDecider catches a fabricated write claim on an all-done plan", async () => {
    mocks.findTurn.mockResolvedValue(baseTurn());
    mocks.resolveVersion.mockResolvedValue({
      planLoop: true,
      completionDecider: true,
    });
    mocks.readRequestPlan.mockResolvedValue({
      requestId: "turn-1",
      revision: 2,
      steps: [
        { id: "s1", step: "Draft posts", status: "done" },
        { id: "s2", step: "Schedule posts", status: "done" },
      ],
    });
    mocks.findFirstToolCall.mockResolvedValue({
      createdAt: new Date("2026-11-30T10:00:00.000Z"),
    });
    mocks.findToolCalls.mockResolvedValue([]);

    const firstPrompt = await evaluateTurnDoneCheck({
      turnId: "turn-1",
      sessionId: "sess-1",
      draft: "I scheduled both posts for Monday.",
    });

    expect(firstPrompt).toContain(
      "Core has no record of any change in this request",
    );
    expect(mocks.appendUnless).toHaveBeenCalledTimes(1);
    expect(mocks.evaluateWithJev).not.toHaveBeenCalled();

    // Second check on the same turn sees DONE_CHECK_BOUNCED_EVENT and never double-bounces.
    mocks.findFirstRuntimeEvent.mockResolvedValue({ id: "ev-bounce-1" });
    const secondPrompt = await evaluateTurnDoneCheck({
      turnId: "turn-1",
      sessionId: "sess-1",
      draft: "I scheduled both posts for Monday.",
    });

    expect(secondPrompt).toBeNull();
    expect(mocks.appendUnless).toHaveBeenCalledTimes(1);
    expect(mocks.evaluateWithJev).not.toHaveBeenCalled();
  });

  it("bounces once on an unsettled failed write receipt when planLoop + completionDecider has all steps done, and honors bounce-claim races", async () => {
    mocks.findTurn.mockResolvedValue(baseTurn());
    mocks.resolveVersion.mockResolvedValue({
      planLoop: true,
      completionDecider: true,
    });
    mocks.readRequestPlan.mockResolvedValue({
      requestId: "turn-1",
      revision: 2,
      steps: [{ id: "s1", step: "Schedule post", status: "done" }],
    });
    mocks.findFirstToolCall.mockResolvedValue({
      createdAt: new Date("2026-11-30T10:00:00.000Z"),
    });
    mocks.findToolCalls.mockResolvedValue([
      {
        capability: "schedule_social_post",
        status: "FAILED",
        disposition: null,
        targetId: "post-1",
        result: null,
        input: { postId: "post-1" },
        createdAt: new Date("2026-11-30T10:01:00.000Z"),
      },
    ]);

    const prompt = await evaluateTurnDoneCheck({
      turnId: "turn-1",
      sessionId: "sess-1",
      draft: "All set for Monday.",
    });

    expect(prompt).toContain(
      "schedule_social_post (id post-1): did not happen",
    );
    expect(mocks.appendUnless).toHaveBeenCalledTimes(1);
    expect(mocks.evaluateWithJev).not.toHaveBeenCalled();

    // If another runner already claimed the single-bounce lock, return null without invoking Jev.
    mocks.appendUnless.mockResolvedValueOnce(false);
    const racePrompt = await evaluateTurnDoneCheck({
      turnId: "turn-1",
      sessionId: "sess-2",
      draft: "All set for Monday.",
    });

    expect(racePrompt).toBeNull();
    expect(mocks.evaluateWithJev).not.toHaveBeenCalled();
  });

  it("keeps completionDecider-only versions (planLoop omitted) untouched even on an unbacked change claim", async () => {
    mocks.findTurn.mockResolvedValue(baseTurn());
    mocks.resolveVersion.mockResolvedValue({ completionDecider: true });
    mocks.evaluateWithJev.mockResolvedValue({
      answers: new Map([
        [
          "decision",
          {
            type: "choice",
            choice: "finish",
            probabilities: {
              finish: 0.92,
              continue: 0.04,
              ask_owner: 0.02,
              abstain: 0.02,
            },
          },
        ],
      ]),
      costUsd: 0.00004,
    });

    const prompt = await evaluateTurnDoneCheck({
      turnId: "turn-1",
      sessionId: "sess-1",
      draft: "I scheduled both posts for Monday.",
    });

    expect(prompt).toBeNull();
    expect(mocks.readRequestPlan).not.toHaveBeenCalled();
    expect(mocks.evaluateWithJev).toHaveBeenCalledTimes(1);
    expect(mocks.appendUnless).not.toHaveBeenCalled();
  });
});

describe("receiptsDisagree and done-check hardening (P1/P2)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.findManyChildTurns.mockResolvedValue([]);
    mocks.findManyDelegations.mockResolvedValue([]);
    mocks.findManyWatches.mockResolvedValue([]);
    mocks.findDelegation.mockResolvedValue(null);
    mocks.findWatch.mockResolvedValue(null);
    mocks.findChildTurn.mockResolvedValue(null);
    mocks.findToolCalls.mockResolvedValue([]);
    mocks.findFirstToolCall.mockResolvedValue(null);
    mocks.findManyProjectImageJobs.mockResolvedValue([]);
    mocks.countPendingDecisions.mockResolvedValue(0);
    mocks.findFirstPendingDecision.mockResolvedValue(null);
    mocks.findFirstRuntimeEvent.mockResolvedValue(null);
    mocks.resolveRequestId.mockResolvedValue("turn-1");
    mocks.readRequestPlan.mockResolvedValue({
      requestId: "turn-1",
      revision: 1,
      steps: [{ id: "s1", step: "Schedule post", status: "done" }],
    });
    mocks.append.mockResolvedValue(undefined);
    mocks.appendUnless.mockResolvedValue(true);
    mocks.findTurn.mockResolvedValue(baseTurn());
    mocks.resolveVersion.mockResolvedValue({ planLoop: true });
  });

  it("queries all request change calls without a rev-1 createdAt cutoff (pre-rev1 succeeded, FAILED, and UNKNOWN writes)", async () => {
    const preRev1 = new Date("2026-11-30T09:59:00.000Z");

    // 1) Pre-rev1 succeeded write: never false-bounces or prompts a duplicate write.
    mocks.findToolCalls.mockResolvedValueOnce([
      {
        capability: "schedule_social_post",
        status: "COMPLETED",
        disposition: "APPLIED",
        targetId: "post-pre-ok",
        result: { id: "post-pre-ok" },
        input: { postId: "post-pre-ok", scheduledAt: "2026-12-01T09:00:00Z" },
        createdAt: preRev1,
      },
    ]);
    await expect(
      evaluateTurnDoneCheck({
        turnId: "turn-1",
        sessionId: "sess-1",
        draft: "I scheduled the post for Monday.",
      }),
    ).resolves.toBeNull();
    expect(mocks.findFirstToolCall).not.toHaveBeenCalled();
    expect(mocks.findToolCalls).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.not.objectContaining({ createdAt: expect.anything() }),
      }),
    );

    // 2) Pre-rev1 FAILED write: caught even when it happened before update_plan(rev 1).
    mocks.findToolCalls.mockResolvedValueOnce([
      {
        capability: "schedule_social_post",
        status: "FAILED",
        disposition: "REJECTED",
        targetId: "post-pre-fail",
        result: null,
        input: { postId: "post-pre-fail", scheduledAt: "2026-12-01T09:00:00Z" },
        createdAt: preRev1,
      },
    ]);
    const failedPrompt = await evaluateTurnDoneCheck({
      turnId: "turn-1",
      sessionId: "sess-1",
      draft: "All done.",
    });
    expect(failedPrompt).toContain(
      "schedule_social_post (id post-pre-fail): did not happen",
    );
    expect(mocks.findFirstToolCall).not.toHaveBeenCalled();

    // 3) Pre-rev1 UNKNOWN write: triggers read-back ("never repeat it blind"), never "make it now".
    mocks.findToolCalls.mockResolvedValueOnce([
      {
        capability: "publish_social_post",
        status: "PENDING",
        disposition: "UNKNOWN",
        targetId: "post-pre-unk",
        result: null,
        input: { postId: "post-pre-unk" },
        createdAt: preRev1,
      },
    ]);
    const unknownPrompt = await evaluateTurnDoneCheck({
      turnId: "turn-1",
      sessionId: "sess-1",
      draft: "I published the post.",
    });
    expect(unknownPrompt).toContain(
      "publish_social_post (id post-pre-unk): Core could not confirm whether it happened",
    );
    expect(unknownPrompt).toContain("never repeat it blind");
    expect(unknownPrompt).not.toContain("Core has no record of any change");
    expect(mocks.findFirstToolCall).not.toHaveBeenCalled();
  });

  it("includes non-changeTools external effects (investor_warm_paths research:true) in receiptsDisagree while ignoring read-only calls", async () => {
    const at = new Date("2026-11-30T10:00:00.000Z");
    const contact1 = "019a1111-2222-7333-8444-555566667701";
    const contact2 = "019a1111-2222-7333-8444-555566667702";
    const contact3 = "019a1111-2222-7333-8444-555566667703";
    mocks.findToolCalls.mockResolvedValueOnce([
      {
        capability: "investor_warm_paths",
        status: "COMPLETED",
        disposition: "APPLIED",
        targetId: contact1,
        result: { researched: true },
        input: { contactId: contact1, research: true },
        createdAt: at,
      },
    ]);
    await expect(
      evaluateTurnDoneCheck({
        turnId: "turn-1",
        sessionId: "sess-1",
        draft: "I updated the investor portfolio research.",
      }),
    ).resolves.toBeNull();

    // Unconfirmed external effect outside changeTools is caught.
    mocks.findToolCalls.mockResolvedValueOnce([
      {
        capability: "investor_warm_paths",
        status: "FAILED",
        disposition: "UNKNOWN",
        targetId: null,
        result: null,
        input: { contactId: contact2, research: true },
        createdAt: at,
      },
    ]);
    const prompt = await evaluateTurnDoneCheck({
      turnId: "turn-1",
      sessionId: "sess-1",
      draft: "Done.",
    });
    expect(prompt).toContain(
      "investor_warm_paths: Core could not confirm whether it happened",
    );
    expect(prompt).toContain("never repeat it blind");

    // Read-only investor_warm_paths (research: false) does not count as a write receipt.
    mocks.findToolCalls.mockResolvedValueOnce([
      {
        capability: "investor_warm_paths",
        status: "COMPLETED",
        disposition: null,
        targetId: null,
        result: { paths: [] },
        input: { contactId: contact3, research: false },
        createdAt: at,
      },
    ]);
    const unbacked = await evaluateTurnDoneCheck({
      turnId: "turn-1",
      sessionId: "sess-1",
      draft: "I created the task.",
    });
    expect(unbacked).toContain(
      "Core has no record of any change in this request",
    );
  });

  it("keeps createdAt > revision cutoff on open-step savedNote queries", async () => {
    const revAt = new Date("2026-11-30T10:00:00.000Z");
    mocks.readRequestPlan.mockResolvedValue({
      requestId: "turn-1",
      revision: 2,
      steps: [{ id: "s1", step: "Upload notes.md", status: "pending" }],
    });
    mocks.findFirstToolCall.mockResolvedValueOnce({ createdAt: revAt });
    mocks.findToolCalls.mockResolvedValueOnce([]);

    const prompt = await evaluateTurnDoneCheck({
      turnId: "turn-1",
      sessionId: "sess-1",
      draft: "Working on it.",
    });

    expect(prompt).toContain("- s1 [pending] Upload notes.md");
    expect(mocks.findFirstToolCall).toHaveBeenCalledTimes(1);
    expect(mocks.findToolCalls).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ createdAt: { gt: revAt } }),
      }),
    );
  });

  it("handles ReDoS unmatched quote/backtick stress linearly and strips blockquotes, code spans, conditional prefixes, and generic delivery verbs", () => {
    const huge =
      "“".repeat(50_000) +
      "`".repeat(50_000) +
      "«".repeat(50_000) +
      "„".repeat(50_000) +
      " summary ready.";
    const start = performance.now();
    expect(hasOwnChangeClaim(huge)).toBe(false);
    expect(performance.now() - start).toBeLessThan(500);

    // Blockquotes, fenced code blocks, inline code spans, and quotes are ignored.
    expect(hasOwnChangeClaim("> I scheduled both posts for Monday.")).toBe(
      false,
    );
    expect(
      hasOwnChangeClaim("```\nI scheduled both posts for Monday.\n```"),
    ).toBe(false);
    expect(
      hasOwnChangeClaim("Example snippet: `I scheduled both posts`."),
    ).toBe(false);
    expect(
      hasOwnChangeClaim("Example snippet: ``I scheduled both posts``."),
    ).toBe(false);
    expect(hasOwnChangeClaim('The email says "I scheduled the meeting."')).toBe(
      false,
    );
    expect(
      hasOwnChangeClaim("> Quoted line\nI scheduled both posts for Monday."),
    ).toBe(true);

    // Conditional prefixes do not trigger false bounces.
    expect(
      hasOwnChangeClaim("If I scheduled it for Monday, it would overlap."),
    ).toBe(false);
    expect(
      hasOwnChangeClaim(
        "Unless we've uploaded the deck already, we should check first.",
      ),
    ).toBe(false);
    expect(
      hasOwnChangeClaim("Suppose I created a task for this — would that help?"),
    ).toBe(false);
    expect(
      hasOwnChangeClaim("If you prefer Monday, I scheduled both posts."),
    ).toBe(true);

    // Generic chat-delivery verbs without a tool artifact do not false-bounce,
    // while real tool-artifact claims still trigger.
    expect(hasOwnChangeClaim("I prepared a summary below.")).toBe(false);
    expect(hasOwnChangeClaim("We made a quick comparison for you.")).toBe(
      false,
    );
    expect(hasOwnChangeClaim("I started by checking the metrics.")).toBe(false);
    expect(hasOwnChangeClaim("I prepared the newsletter issue.")).toBe(true);
    expect(hasOwnChangeClaim("I made a new image.")).toBe(true);
    expect(hasOwnChangeClaim("I started the ad campaign.")).toBe(true);
  });

  it("clears valid fixed-argument retries while preserving distinct field failures and UNKNOWN calls", async () => {
    const t1 = new Date("2026-11-30T10:00:00.000Z");
    const t2 = new Date("2026-11-30T10:01:00.000Z");

    // 1) schedule_social_post fixed scheduledAt on same postId clears.
    mocks.findToolCalls.mockResolvedValueOnce([
      {
        capability: "schedule_social_post",
        status: "FAILED",
        disposition: "REJECTED",
        targetId: null,
        result: null,
        input: {
          postId: "post-1",
          revision: 1,
          scheduledAt: "2025-01-01T00:00:00Z",
        },
        createdAt: t1,
      },
      {
        capability: "schedule_social_post",
        status: "COMPLETED",
        disposition: "APPLIED",
        targetId: "post-1",
        result: { id: "post-1" },
        input: {
          postId: "post-1",
          revision: 2,
          scheduledAt: "2026-12-01T09:00:00Z",
        },
        createdAt: t2,
      },
    ]);
    await expect(
      evaluateTurnDoneCheck({
        turnId: "turn-1",
        sessionId: "sess-1",
        draft: "I scheduled the post for December 1.",
      }),
    ).resolves.toBeNull();

    // 2) update_social_post shortened text on same postId clears.
    mocks.findToolCalls.mockResolvedValueOnce([
      {
        capability: "update_social_post",
        status: "FAILED",
        disposition: "REJECTED",
        targetId: "post-1",
        result: null,
        input: { postId: "post-1", revision: 1, text: "A".repeat(320) },
        createdAt: t1,
      },
      {
        capability: "update_social_post",
        status: "COMPLETED",
        disposition: "APPLIED",
        targetId: "post-1",
        result: { id: "post-1" },
        input: { postId: "post-1", revision: 2, text: "Short caption" },
        createdAt: t2,
      },
    ]);
    await expect(
      evaluateTurnDoneCheck({
        turnId: "turn-1",
        sessionId: "sess-1",
        draft: "I updated the post caption.",
      }),
    ).resolves.toBeNull();

    // 3) update_social_post distinct field edit (threadParts vs failed text) does NOT mask.
    mocks.findToolCalls.mockResolvedValueOnce([
      {
        capability: "update_social_post",
        status: "FAILED",
        disposition: "REJECTED",
        targetId: "post-1",
        result: null,
        input: { postId: "post-1", revision: 1, text: "Replacement caption" },
        createdAt: t1,
      },
      {
        capability: "update_social_post",
        status: "COMPLETED",
        disposition: "APPLIED",
        targetId: "post-1",
        result: { id: "post-1" },
        input: { postId: "post-1", revision: 1, threadParts: [] },
        createdAt: t2,
      },
    ]);
    const unmasked = await evaluateTurnDoneCheck({
      turnId: "turn-1",
      sessionId: "sess-1",
      draft: "Updated.",
    });
    expect(unmasked).toContain(
      "update_social_post (id post-1): did not happen",
    );

    // 4) write_strategy refined change after { written: false } and write_month_pieces after { written: 0 } clear.
    mocks.findToolCalls.mockResolvedValueOnce([
      {
        capability: "write_strategy",
        status: "COMPLETED",
        disposition: null,
        targetId: null,
        result: { written: false },
        input: { change: "Update week 1" },
        createdAt: t1,
      },
      {
        capability: "write_strategy",
        status: "COMPLETED",
        disposition: null,
        targetId: null,
        result: { written: true, versionId: "ver-2" },
        input: { change: "Update week 1 LinkedIn and X posts for new pricing" },
        createdAt: t2,
      },
      {
        capability: "write_month_pieces",
        status: "COMPLETED",
        disposition: null,
        targetId: null,
        result: { written: 0 },
        input: {},
        createdAt: t1,
      },
      {
        capability: "write_month_pieces",
        status: "COMPLETED",
        disposition: null,
        targetId: null,
        result: { written: 4 },
        input: {},
        createdAt: t2,
      },
    ]);
    await expect(
      evaluateTurnDoneCheck({
        turnId: "turn-1",
        sessionId: "sess-1",
        draft: "I updated the strategy and wrote the pieces.",
      }),
    ).resolves.toBeNull();

    // 5) UNKNOWN (unconfirmed) call is NEVER silently cleared by a later done call on the same target.
    mocks.findToolCalls.mockResolvedValueOnce([
      {
        capability: "publish_social_post",
        status: "COMPLETED",
        disposition: "UNKNOWN",
        targetId: "post-unk",
        result: null,
        input: { postId: "post-unk", revision: 1 },
        createdAt: t1,
      },
      {
        capability: "publish_social_post",
        status: "COMPLETED",
        disposition: "APPLIED",
        targetId: "post-unk",
        result: { id: "post-unk" },
        input: { postId: "post-unk", revision: 1 },
        createdAt: t2,
      },
    ]);
    const unknownPrompt = await evaluateTurnDoneCheck({
      turnId: "turn-1",
      sessionId: "sess-1",
      draft: "I published the post.",
    });
    expect(unknownPrompt).toContain(
      "publish_social_post (id post-unk): Core could not confirm whether it happened",
    );
    expect(unknownPrompt).toContain("never repeat it blind");
  });

  it("checks receiptsDisagree on done+skipped plans and never bounces when capabilityNames is empty", async () => {
    mocks.readRequestPlan.mockResolvedValue({
      requestId: "turn-1",
      revision: 2,
      steps: [
        { id: "s1", step: "Schedule post", status: "done" },
        {
          id: "s2",
          step: "Generate graphic",
          status: "skipped",
          reason: "Owner asked for text only",
        },
      ],
    });
    mocks.findToolCalls.mockResolvedValueOnce([]);

    // Done + skipped plan with unbacked write claim still bounces.
    const bounced = await evaluateTurnDoneCheck({
      turnId: "turn-1",
      sessionId: "sess-1",
      draft: "I scheduled the post for Monday.",
    });
    expect(bounced).toContain(
      "Core has no record of any change in this request",
    );

    // All-skipped plan (zero done steps) does not bounce.
    mocks.readRequestPlan.mockResolvedValueOnce({
      requestId: "turn-1",
      revision: 2,
      steps: [
        {
          id: "s1",
          step: "Schedule post",
          status: "skipped",
          reason: "Not needed",
        },
      ],
    });
    await expect(
      evaluateTurnDoneCheck({
        turnId: "turn-1",
        sessionId: "sess-1",
        draft: "I scheduled the post for Monday.",
      }),
    ).resolves.toBeNull();

    // Done + blocked plan does not bounce.
    mocks.readRequestPlan.mockResolvedValueOnce({
      requestId: "turn-1",
      revision: 2,
      steps: [
        { id: "s1", step: "Draft post", status: "done" },
        {
          id: "s2",
          step: "Schedule post",
          status: "blocked",
          blockedOn: "external",
          reason: "Provider down",
        },
      ],
    });
    await expect(
      evaluateTurnDoneCheck({
        turnId: "turn-1",
        sessionId: "sess-1",
        draft: "I scheduled the post for Monday.",
      }),
    ).resolves.toBeNull();

    // Empty capabilityNames never bounces in planLoop-only OR planLoop + completionDecider.
    mocks.appendUnless.mockClear();
    mocks.findTurn.mockResolvedValue(baseTurn({ capabilityNames: [] }));
    await expect(
      evaluateTurnDoneCheck({
        turnId: "turn-1",
        sessionId: "sess-1",
        draft: "I scheduled the post for Monday.",
      }),
    ).resolves.toBeNull();
    expect(mocks.appendUnless).not.toHaveBeenCalled();

    mocks.resolveVersion.mockResolvedValue({
      planLoop: true,
      completionDecider: true,
    });
    mocks.evaluateWithJev.mockResolvedValue({
      answers: new Map([
        [
          "decision",
          {
            type: "choice",
            choice: "finish",
            probabilities: { finish: 0.95 },
          },
        ],
      ]),
      costUsd: 0.00004,
    });
    await expect(
      evaluateTurnDoneCheck({
        turnId: "turn-1",
        sessionId: "sess-1",
        draft: "I scheduled the post for Monday.",
      }),
    ).resolves.toBeNull();
    expect(mocks.appendUnless).not.toHaveBeenCalled();
  });

  it("batches projectImageJob lookups with a single findMany call across multiple Studio receipts", async () => {
    const at = new Date("2026-11-30T10:00:00.000Z");
    mocks.findToolCalls.mockResolvedValueOnce([
      {
        capability: "generate_image",
        status: "COMPLETED",
        disposition: "APPLIED",
        targetId: "job-1",
        result: { id: "job-1" },
        input: { prompt: "Hero banner" },
        createdAt: at,
      },
      {
        capability: "generate_image",
        status: "COMPLETED",
        disposition: "APPLIED",
        targetId: "job-2",
        result: { id: "job-2" },
        input: { prompt: "Square card" },
        createdAt: at,
      },
      {
        capability: "generate_video",
        status: "COMPLETED",
        disposition: "APPLIED",
        targetId: "job-3",
        result: { id: "job-3" },
        input: { prompt: "Product teaser" },
        createdAt: at,
      },
    ]);
    mocks.findManyProjectImageJobs.mockResolvedValueOnce([
      { id: "job-1", status: "SUCCEEDED" },
      { id: "job-2", status: "SUCCEEDED" },
      { id: "job-3", status: "RUNNING" },
    ]);

    const prompt = await evaluateTurnDoneCheck({
      turnId: "turn-1",
      sessionId: "sess-1",
      draft: "All visuals are ready.",
    });

    expect(mocks.findManyProjectImageJobs).toHaveBeenCalledTimes(1);
    expect(mocks.findManyProjectImageJobs).toHaveBeenCalledWith({
      where: { id: { in: ["job-1", "job-2", "job-3"] } },
      select: { id: true, status: true },
    });
    expect(prompt).toContain(
      "generate_video (id job-3): started, not finished yet",
    );
    expect(prompt).toContain(UNSENT_DRAFT_REPLY_REMINDER);
    expect(prompt).not.toContain("job-1");
    expect(prompt).not.toContain("job-2");
  });

  it("includes the unsent-draft reminder on planLoop open-step, owner-waiting, and unbacked-claim bounce prompts", async () => {
    mocks.resolveVersion.mockResolvedValue({ planLoop: true });
    mocks.findToolCalls.mockResolvedValue([]);

    // 1. Open steps bounce
    mocks.readRequestPlan.mockResolvedValueOnce({
      revision: 1,
      steps: [
        { id: "s1", status: "pending", step: "Inspect brand assets" },
        { id: "s2", status: "pending", step: "Write production outline" },
      ],
    });
    const openStepsPrompt = await evaluateTurnDoneCheck({
      turnId: "turn-1",
      sessionId: "sess-1",
      draft: "Draft outline.",
    });
    expect(openStepsPrompt).toContain(UNSENT_DRAFT_REPLY_REMINDER);

    // 2. Owner-waiting with >1 open steps bounce
    mocks.readRequestPlan.mockResolvedValueOnce({
      revision: 1,
      steps: [
        { id: "s1", status: "pending", step: "Confirm tone" },
        { id: "s2", status: "pending", step: "Write production outline" },
      ],
    });
    const onOwnerPrompt = await evaluateTurnDoneCheck({
      turnId: "turn-1",
      sessionId: "sess-1",
      draft: "Which tone do you prefer?",
    });
    expect(onOwnerPrompt).toContain("You are waiting on the owner");
    expect(onOwnerPrompt).toContain(UNSENT_DRAFT_REPLY_REMINDER);

    // 3. All steps done + unbacked own change claim bounce
    mocks.readRequestPlan.mockResolvedValueOnce({
      revision: 1,
      steps: [{ id: "s1", status: "done", step: "Schedule launch post" }],
    });
    const unbackedClaimPrompt = await evaluateTurnDoneCheck({
      turnId: "turn-1",
      sessionId: "sess-1",
      draft: "I scheduled the launch post for tomorrow.",
    });
    expect(unbackedClaimPrompt).toContain("Core has no record of any change");
    expect(unbackedClaimPrompt).toContain(UNSENT_DRAFT_REPLY_REMINDER);
  });

  it("annotates pending-approval write_strategy receipts with 'pending owner approval' without tagging applied saves", async () => {
    mocks.findTurn.mockResolvedValue(baseTurn());
    mocks.resolveVersion.mockResolvedValue({ completionDecider: true });
    mocks.findToolCalls.mockResolvedValue([
      {
        turnId: "turn-1",
        capability: "write_strategy",
        input: { change: "Add paid search proposal" },
        status: "COMPLETED",
        disposition: "APPLIED",
        targetId: null,
        result: {
          written: true,
          versionId: "ver-pending-1",
          notApplied: "needs explicit budget approval",
          upcomingPosts:
            "unchanged: they follow this version once the owner approves it",
        },
        errorKind: null,
        errorDetail: null,
      },
      {
        turnId: "turn-1",
        capability: "write_strategy",
        input: { change: "Teammate suggestion" },
        status: "COMPLETED",
        disposition: "APPLIED",
        targetId: null,
        result: {
          written: true,
          versionId: "ver-pending-2",
          upcomingPosts:
            "unchanged: they follow this version once the owner approves it",
        },
        errorKind: null,
        errorDetail: null,
      },
      {
        turnId: "turn-1",
        capability: "write_strategy",
        input: { change: "Move Friday post to Thursday" },
        status: "COMPLETED",
        disposition: "APPLIED",
        targetId: null,
        result: {
          written: true,
          versionId: "ver-applied-3",
          approved: true,
          postsChanged: ['Moved post "Friday tip"'],
        },
        errorKind: null,
        errorDetail: null,
      },
    ]);
    mocks.evaluateWithJev.mockResolvedValue({
      answers: new Map([
        [
          "decision",
          {
            type: "choice",
            choice: "finish",
            probabilities: {
              finish: 0.94,
              continue: 0.03,
              ask_owner: 0.02,
              abstain: 0.01,
            },
          },
        ],
      ]),
      costUsd: 0.00004,
    });

    const prompt = await evaluateTurnDoneCheck({
      turnId: "turn-1",
      sessionId: "sess-1",
      draft:
        "I saved the strategy update as a proposal waiting for your approval.",
    });

    expect(prompt).toBeNull();
    const jevCall = mocks.evaluateWithJev.mock.calls[0]?.[0] as {
      state: {
        coreWriteReceipts: Array<{
          capability: string;
          label: string;
          outcome: string;
        }>;
      };
    };
    expect(jevCall.state.coreWriteReceipts).toEqual([
      expect.objectContaining({
        capability: "write_strategy",
        label: "id ver-pending-1, pending owner approval",
        outcome: "done",
      }),
      expect.objectContaining({
        capability: "write_strategy",
        label: "id ver-pending-2, pending owner approval",
        outcome: "done",
      }),
      expect.objectContaining({
        capability: "write_strategy",
        label: "id ver-applied-3",
        outcome: "done",
      }),
    ]);
  });

  it("surfaces wait_for results with waiting: false in completionEvidence and bounce prompts", async () => {
    mocks.findTurn.mockResolvedValue(baseTurn());
    mocks.resolveVersion.mockResolvedValue({ completionDecider: true });
    mocks.findToolCalls.mockResolvedValue([
      {
        turnId: "turn-1",
        capability: "wait_for",
        input: { kind: "studio_job", id: "job-1", projectId: "project-1" },
        status: "COMPLETED",
        disposition: null,
        targetId: null,
        result: {
          waiting: false,
          outcome:
            "The image is ready (job job-1). Call get_image for its link and fileId.",
          note: "It is already done: do the next step now, in this turn.",
        },
        errorKind: null,
        errorDetail: null,
      },
    ]);
    mocks.evaluateWithJev.mockResolvedValue({
      answers: new Map([
        [
          "decision",
          {
            type: "choice",
            choice: "continue",
            probabilities: {
              finish: 0.05,
              continue: 0.9,
              ask_owner: 0.03,
              abstain: 0.02,
            },
          },
        ],
        [
          "target",
          {
            type: "choice",
            choice: "gap:unsettled_receipt",
            probabilities: {
              "gap:unread_context": 0.05,
              "gap:incomplete_work": 0.1,
              "gap:unsettled_receipt": 0.85,
            },
          },
        ],
      ]),
      costUsd: 0.00004,
    });

    const prompt = await evaluateTurnDoneCheck({
      turnId: "turn-1",
      sessionId: "sess-1",
      draft: "Once the image is ready, the next step is the social draft.",
    });

    const jevCall = mocks.evaluateWithJev.mock.calls[0]?.[0] as {
      state: {
        readyWaitForResults?: Array<{
          waiting: boolean;
          outcome?: string;
          note?: string;
        }>;
      };
    };
    expect(jevCall.state.readyWaitForResults).toEqual([
      {
        waiting: false,
        outcome:
          "The image is ready (job job-1). Call get_image for its link and fileId.",
        note: "It is already done: do the next step now, in this turn.",
      },
    ]);
    expect(prompt).toContain(
      "Ready wait_for results (waiting: false, already done in this turn):",
    );
    expect(prompt).toContain("The image is ready (job job-1).");
  });

  it("ignores wait_for { waiting: true } and non-wait_for { waiting: false } when building readyWaitForResults", async () => {
    mocks.findTurn.mockResolvedValue(baseTurn());
    mocks.resolveVersion.mockResolvedValue({ completionDecider: true });
    mocks.findToolCalls.mockResolvedValue([
      {
        turnId: "turn-1",
        capability: "wait_for",
        input: {
          kind: "studio_job",
          id: "job-pending",
          projectId: "project-1",
        },
        status: "COMPLETED",
        disposition: null,
        targetId: null,
        result: {
          waiting: true,
          note: "Checking every minute.",
        },
        errorKind: null,
        errorDetail: null,
      },
      {
        turnId: "turn-1",
        capability: "send_message",
        input: { roomId: "room-1", text: "Checking in." },
        status: "COMPLETED",
        disposition: "APPLIED",
        targetId: null,
        result: {
          waiting: false,
          outcome: "Sent.",
        },
        errorKind: null,
        errorDetail: null,
      },
    ]);
    mocks.evaluateWithJev.mockResolvedValue({
      answers: new Map([
        [
          "decision",
          {
            type: "choice",
            choice: "finish",
            probabilities: {
              finish: 0.94,
              continue: 0.03,
              ask_owner: 0.02,
              abstain: 0.01,
            },
          },
        ],
      ]),
      costUsd: 0.00004,
    });

    const prompt = await evaluateTurnDoneCheck({
      turnId: "turn-1",
      sessionId: "sess-1",
      draft: "Message sent and waiting on the pending image.",
    });

    expect(prompt).toBeNull();
    const jevCall = mocks.evaluateWithJev.mock.calls[0]?.[0] as {
      state: {
        readyWaitForResults?: unknown;
      };
    };
    expect(jevCall.state.readyWaitForResults).toBeUndefined();
  });

  it("does not bounce a second time when alreadyBounced is set even if readyWaits is present", async () => {
    mocks.findTurn.mockResolvedValue(baseTurn());
    mocks.resolveVersion.mockResolvedValue({ completionDecider: true });
    mocks.findFirstRuntimeEvent.mockResolvedValue({ id: "bounced-1" });
    mocks.findToolCalls.mockResolvedValue([
      {
        turnId: "turn-1",
        capability: "wait_for",
        input: { kind: "studio_job", id: "job-1", projectId: "project-1" },
        status: "COMPLETED",
        disposition: null,
        targetId: null,
        result: {
          waiting: false,
          outcome:
            "The image is ready (job job-1). Call get_image for its link and fileId.",
          note: "It is already done: do the next step now, in this turn.",
        },
        errorKind: null,
        errorDetail: null,
      },
    ]);

    const prompt = await evaluateTurnDoneCheck({
      turnId: "turn-1",
      sessionId: "sess-1",
      draft: "Once the image is ready, the next step is the social draft.",
    });

    expect(prompt).toBeNull();
    expect(mocks.evaluateWithJev).not.toHaveBeenCalled();
    expect(mocks.appendUnless).not.toHaveBeenCalled();
  });

  it("keeps personal bot built-in system rhythms out of completionDecider even when requestedByUserId is the owner", async () => {
    mocks.resolveVersion.mockResolvedValue({ completionDecider: true });
    for (const [label, preset] of [
      [
        "monthly-review via systemScheduleRoute",
        systemScheduleRoute("monthly-review")!,
      ],
      ["standup via systemScheduleRoute", systemScheduleRoute("standup")!],
      [
        "legacy monthly-review without systemKey",
        SYSTEM_TURN_ROUTES["monthly-review"],
      ],
    ] as const) {
      mocks.evaluateWithJev.mockClear();
      mocks.findTurn.mockResolvedValue({
        ...baseTurn(),
        source: "SCHEDULE",
        requestedByUserId: "owner-1",
        askedByUserId: null,
        classifierVersion: PRESET_VERSION,
        classification: presetClassificationResult(label, preset)
          .classification,
      });

      const prompt = await evaluateTurnDoneCheck({
        turnId: "turn-1",
        sessionId: "sess-1",
        draft: "Monthly review draft from packet.",
      });

      expect(prompt).toBeNull();
      expect(mocks.evaluateWithJev).not.toHaveBeenCalled();
    }
  });

  it("keeps EVENT follow-up wakes whose root turn was a built-in system rhythm out of completionDecider", async () => {
    mocks.resolveVersion.mockResolvedValue({ completionDecider: true });
    mocks.resolveRequestId.mockResolvedValue("turn-root-standup");
    mocks.findTurn
      .mockResolvedValueOnce({
        ...baseTurn(),
        id: "turn-wake",
        source: "EVENT",
        requestedByUserId: "owner-1",
        askedByUserId: null,
      })
      .mockResolvedValueOnce({
        ...baseTurn(),
        id: "turn-root-standup",
        source: "SCHEDULE",
        requestedByUserId: "owner-1",
        askedByUserId: null,
        classifierVersion: PRESET_VERSION,
        classification: presetClassificationResult(
          "Daily stand-up",
          systemScheduleRoute("standup")!,
        ).classification,
      });

    const prompt = await evaluateTurnDoneCheck({
      turnId: "turn-wake",
      sessionId: "sess-1",
      draft: "Stand-up follow-up summary.",
    });

    expect(prompt).toBeNull();
    expect(mocks.evaluateWithJev).not.toHaveBeenCalled();
  });

  it("keeps custom user schedules (systemKey null) eligible for completionDecider", async () => {
    mocks.resolveVersion.mockResolvedValue({ completionDecider: true });
    mocks.findTurn.mockResolvedValue({
      ...baseTurn(),
      source: "SCHEDULE",
      requestedByUserId: "owner-1",
      askedByUserId: null,
      classifierVersion: PRESET_VERSION,
      classification: presetClassificationResult(
        "Check merged PRs and draft a summary",
        inheritedScheduleRoute(["read_integration_tool"]),
      ).classification,
    });
    mocks.evaluateWithJev.mockResolvedValue({
      answers: new Map([
        [
          "decision",
          {
            type: "choice",
            choice: "finish",
            probabilities: {
              finish: 0.92,
              continue: 0.04,
              ask_owner: 0.02,
              abstain: 0.02,
            },
          },
        ],
      ]),
      costUsd: 0.00004,
    });

    const prompt = await evaluateTurnDoneCheck({
      turnId: "turn-1",
      sessionId: "sess-1",
      draft: "Here is your daily PR roundup.",
    });

    expect(prompt).toBeNull();
    expect(mocks.evaluateWithJev).toHaveBeenCalledTimes(1);
  });
});
