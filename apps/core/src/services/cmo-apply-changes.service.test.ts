import {
  type CmoCalendarEntry,
  marketingStrategyPlanSchema,
} from "@sokosumi/soko-bot";
import { socialPostTextLength } from "@sokosumi/utils";
import { describe, expect, it, vi } from "vitest";
import {
  clipText,
  mediaInputsChanged,
  placeholderText,
  planningMetaOf,
  postWritten,
  videoInputsChanged,
} from "@/helpers/cmo-post-plan";
import { persistedToolResult } from "@/lib/soko-bot/persisted-value";

import type { CmoApplyPost } from "./cmo-apply-changes.service";

vi.mock("@/lib/db/prisma", () => ({ default: {} }));

const {
  cmoApplyReceipt,
  cmoChangeOps,
  hasSourceResultTruncation,
  ownerChatAuthorizesCandidate,
  ownerChatRequestsChange,
  summarizeCandidateChanges,
} = await import("@/services/cmo-apply-changes.service");

// Thursday 2026-12-03, mid-month.
const NOW = new Date("2026-12-03T12:00:00Z");

function entry(
  id: string,
  date: string,
  channel = "linkedin",
  extra: Partial<CmoCalendarEntry> = {},
): CmoCalendarEntry {
  return {
    id,
    date,
    time: "09:00",
    channel,
    format: "post",
    status: "idea",
    title: `Piece ${id}`,
    brief: "Plans from $29 a month.",
    ...extra,
  } as CmoCalendarEntry;
}

function post(
  id: string,
  entryId: string,
  at: string,
  extra: { provider?: string; status?: string; videoOf?: string } = {},
) {
  return {
    id,
    status: extra.status ?? "SCHEDULED",
    provider: extra.provider ?? "linkedin",
    scheduledAt: new Date(at),
    text: `Words of ${entryId}`,
    planning: {
      id: extra.videoOf ? `${entryId}@x` : entryId,
      title: `Piece ${entryId}`,
      format: "post",
      ...(extra.videoOf ? { videoOf: extra.videoOf } : {}),
    },
    socialConnectionId: null,
    revision: 3,
  };
}

const ops = (
  base: CmoCalendarEntry[],
  candidate: CmoCalendarEntry[],
  posts: ReturnType<typeof post>[],
) => cmoChangeOps({ base, candidate, posts, timeZone: "UTC", now: NOW });

describe("cmoChangeOps", () => {
  it("moves the Friday posts to Monday, the scheduled and the draft alike", () => {
    const base = [
      entry("fri-1", "2026-12-04"),
      entry("fri-2", "2026-12-11"),
      entry("tue", "2026-12-08"),
    ];
    const candidate = [
      entry("fri-1", "2026-12-07"),
      entry("fri-2", "2026-12-14"),
      entry("tue", "2026-12-08"),
    ];
    const result = ops(base, candidate, [
      post("p1", "fri-1", "2026-12-04T09:00:00Z"),
      post("p2", "fri-2", "2026-12-11T09:00:00Z", { status: "DRAFT" }),
      post("p3", "tue", "2026-12-08T09:00:00Z"),
    ]);
    expect(
      result.map((op) => [
        op.kind,
        "post" in op ? op.post.id : null,
        op.kind === "move" ? op.scheduledAt.toISOString() : null,
      ]),
    ).toEqual([
      ["move", "p1", "2026-12-07T09:00:00.000Z"],
      ["move", "p2", "2026-12-14T09:00:00.000Z"],
    ]);
  });

  it("rewrites every upcoming post whose entry now names the new price, and no other", () => {
    const base = [
      entry("a", "2026-12-05"),
      entry("b", "2026-12-06", "linkedin", { brief: "Why teams switch." }),
    ];
    const candidate = [
      entry("a", "2026-12-05", "linkedin", {
        brief: "Plans from $39 a month.",
      }),
      entry("b", "2026-12-06", "linkedin", { brief: "Why teams switch." }),
    ];
    const result = ops(base, candidate, [
      post("pa", "a", "2026-12-05T09:00:00Z"),
      post("pb", "b", "2026-12-06T09:00:00Z"),
    ]);
    expect(result).toHaveLength(1);
    expect(result[0]).toMatchObject({ kind: "update", entryId: "a" });
    expect(result[0]?.kind === "update" && result[0].entry.brief).toBe(
      "Plans from $39 a month.",
    );
  });

  it("shifts the per-network mix: LinkedIn pieces dropped, X pieces added", () => {
    const base = [
      entry("li-1", "2026-12-05"),
      entry("li-2", "2026-12-08"),
      entry("x-1", "2026-12-05", "x"),
    ];
    const candidate = [
      entry("li-1", "2026-12-05"),
      { ...entry("li-2", "2026-12-08"), status: "skipped" as const },
      entry("x-1", "2026-12-05", "x"),
      entry("x-2", "2026-12-08", "x"),
      entry("x-3", "2026-12-10", "x"),
    ];
    const result = ops(base, candidate, [
      post("p-li-1", "li-1", "2026-12-05T09:00:00Z"),
      post("p-li-2", "li-2", "2026-12-08T09:00:00Z"),
      post("p-x-1", "x-1", "2026-12-05T09:00:00Z", { provider: "x" }),
    ]);
    expect(result.map((op) => [op.kind, op.entryId])).toEqual([
      ["cancel", "li-2"],
      ["create", "x-2"],
      ["create", "x-3"],
    ]);
  });

  it("leaves posts already gone, past entries and entries the month never had alone", () => {
    const base = [entry("past", "2026-12-01"), entry("kept", "2026-12-05")];
    const candidate = [entry("kept", "2026-12-05"), entry("old", "2026-11-30")];
    expect(
      ops(base, candidate, [
        post("p-past", "past", "2026-12-01T09:00:00Z"),
        post("p-orphan", "nowhere", "2026-12-06T09:00:00Z"),
      ]),
    ).toEqual([]);
  });

  it("cancels a dropped video's copies and swaps a piece put on another network", () => {
    const base = [
      entry("vid", "2026-12-05", "instagram", { format: "reel" }),
      entry("swap", "2026-12-06", "linkedin"),
    ];
    const candidate = [entry("swap", "2026-12-06", "x")];
    const result = ops(base, candidate, [
      post("p-vid", "vid", "2026-12-05T09:00:00Z", { provider: "instagram" }),
      post("p-copy", "vid", "2026-12-05T09:00:00Z", {
        provider: "x",
        videoOf: "vid",
      }),
      post("p-swap", "swap", "2026-12-06T09:00:00Z"),
    ]);
    expect(
      result.map((op) => [op.kind, "post" in op ? op.post.id : null]),
    ).toEqual([
      ["cancel", "p-vid"],
      ["cancel", "p-copy"],
      ["swap", "p-swap"],
    ]);
  });

  it("cancels both a video post and its copies when moved to a non-social channel (O3)", () => {
    const base = [entry("vid", "2026-12-05", "instagram", { format: "reel" })];
    const candidate = [
      entry("vid", "2026-12-05", "newsletter", { format: "issue" }),
    ];
    const result = ops(base, candidate, [
      post("p-vid", "vid", "2026-12-05T09:00:00Z", { provider: "instagram" }),
      post("p-copy-x", "vid", "2026-12-05T09:00:00Z", {
        provider: "x",
        videoOf: "vid",
      }),
      post("p-copy-tt", "vid", "2026-12-05T09:00:00Z", {
        provider: "tiktok",
        videoOf: "vid",
      }),
    ]);
    expect(
      result.map((op) => [op.kind, "post" in op ? op.post.id : null]),
    ).toEqual([
      ["cancel", "p-vid"],
      ["cancel", "p-copy-x"],
      ["cancel", "p-copy-tt"],
    ]);
  });

  it("names the moved post, id, and both days in its receipt even with a 140-character Chinese title", () => {
    const [move] = ops(
      [entry("fri", "2026-12-04")],
      [entry("fri", "2026-12-07")],
      [post("p", "fri", "2026-12-04T09:00:00Z")],
    );
    expect(move && cmoApplyReceipt(move, "UTC")).toBe(
      'Moved the linkedin post "Piece fri" (post p) from Fri, Dec 4, 09:00 AM to Mon, Dec 7, 09:00 AM',
    );

    const zhTitle = "测".repeat(140);
    const [zhMove] = ops(
      [entry("zh-fri", "2026-12-04", "x", { title: zhTitle })],
      [entry("zh-fri", "2026-12-07", "x", { title: zhTitle })],
      [post("post-zh-1", "zh-fri", "2026-12-04T09:00:00Z", { provider: "x" })],
    );
    const receipt = zhMove ? cmoApplyReceipt(zhMove, "UTC") : "";
    expect(Buffer.byteLength(receipt, "utf8")).toBeLessThanOrEqual(300);
    expect(receipt).toContain("Moved the x post");
    expect(receipt).toContain("(post post-zh-1)");
    expect(receipt).toContain("from Fri, Dec 4, 09:00 AM");
    expect(receipt).toContain("to Mon, Dec 7, 09:00 AM");
  });

  it("creates drafts for un-skipped, edited unmaterialized, and canceled-post entries without duplicating existing posts", () => {
    const base = [
      entry("unskip", "2026-12-06", "linkedin", { status: "skipped" }),
      entry("unmat-edit", "2026-12-07", "linkedin", {
        brief: "Original booking brief.",
      }),
      entry("unmat-move", "2026-12-08", "x"),
      entry("was-canceled", "2026-12-09", "x", {
        brief: "Old canceled pitch.",
      }),
      entry("unmat-keep", "2026-12-10", "linkedin"),
      entry("already-pub-status", "2026-12-11", "x", {
        status: "published",
      }),
      entry("already-pub-row", "2026-12-12", "x", {
        brief: "Published early via Post now.",
      }),
      entry("already-failed", "2026-12-13", "linkedin", {
        brief: "Failed publish earlier.",
      }),
    ];
    const candidate = [
      entry("unskip", "2026-12-06", "linkedin", { status: "idea" }),
      entry("unmat-edit", "2026-12-07", "linkedin", {
        brief: "Updated booking brief with customer metrics.",
      }),
      entry("unmat-move", "2026-12-14", "x"),
      entry("was-canceled", "2026-12-09", "x", {
        brief: "Refreshed pitch after feedback.",
      }),
      entry("unmat-keep", "2026-12-10", "linkedin"),
      entry("already-pub-status", "2026-12-11", "x", {
        status: "idea",
        brief: "Changed brief on published entry.",
      }),
      entry("already-pub-row", "2026-12-12", "x", {
        brief: "Changed brief on entry with published SocialPost.",
      }),
      entry("already-failed", "2026-12-13", "linkedin", {
        brief: "Changed brief on entry with FAILED SocialPost.",
      }),
    ];
    const result = cmoChangeOps({
      base,
      candidate,
      posts: [
        post("p-canceled", "was-canceled", "2026-12-09T09:00:00Z", {
          provider: "x",
          status: "CANCELED",
        }),
      ],
      existingEntryIds: new Set(["already-pub-row", "already-failed"]),
      timeZone: "UTC",
      now: NOW,
    });
    expect(result.map((op) => [op.kind, op.entryId])).toEqual([
      ["create", "unskip"],
      ["create", "unmat-edit"],
      ["create", "unmat-move"],
      ["create", "was-canceled"],
    ]);
  });
});

describe("ownerChatRequestsChange (G2)", () => {
  const mockEval = (asks: number, matches: number, costUsd = 0.00001) =>
    vi.fn(async () => ({
      answers: new Map([
        ["asksToApplyChange", { type: "boolean" as const, probability: asks }],
        [
          "matchesOwnerRequest",
          { type: "boolean" as const, probability: matches },
        ],
      ]),
      costUsd,
    }));

  it("leaves a model-proposed change pending when the owner only asked for options or advice", async () => {
    const evaluate = mockEval(0.08, 0.4);
    const result = await ownerChatRequestsChange(
      {
        ownerMessage: "What options do we have for shaking up next week?",
        proposedChange: "Move Friday posts to Monday",
      },
      evaluate as never,
    );
    expect(result).toMatchObject({
      approved: false,
      costUsd: 0.00001,
      reason: expect.stringContaining("did not ask to apply"),
    });
    expect(evaluate).toHaveBeenCalledOnce();
  });

  it("leaves a change pending when the owner asked for a proposal to review first", async () => {
    const evaluate = mockEval(0.15, 0.92);
    const result = await ownerChatRequestsChange(
      {
        ownerMessage:
          "Draft a proposal to reduce LinkedIn frequency so I can review it before changing anything.",
        proposedChange: "Cut LinkedIn to once a week",
      },
      evaluate as never,
    );
    expect(result.approved).toBe(false);
    expect(result.reason).toContain("did not ask to apply");
  });

  it("leaves a change pending when the proposed change adds unrequested edits beyond the owner's message", async () => {
    const evaluate = mockEval(0.95, 0.25);
    const result = await ownerChatRequestsChange(
      {
        ownerMessage: "Move Friday posts to Monday.",
        proposedChange:
          "Move Friday posts to Monday and cancel all LinkedIn posts",
      },
      evaluate as never,
    );
    expect(result.approved).toBe(false);
    expect(result.reason).toContain("went beyond");
  });

  it("approves when the owner explicitly asks to make the matching change", async () => {
    const evaluate = mockEval(0.96, 0.94, 0.00002);
    const result = await ownerChatRequestsChange(
      {
        ownerMessage: "Move our Friday posts to Monday and update the price.",
        proposedChange: "Move Friday posts to Monday and update pricing",
      },
      evaluate as never,
    );
    expect(result).toEqual({ approved: true, costUsd: 0.00002 });
  });

  it("passes previousAssistantReply for multi-turn option confirmation", async () => {
    const evaluate = mockEval(0.94, 0.91);
    const result = await ownerChatRequestsChange(
      {
        ownerMessage: "Yes, go ahead with option 2.",
        proposedChange: "Swap LinkedIn posts for X threads",
        previousAssistantReply:
          "Option 1: keep LinkedIn weekly. Option 2: swap LinkedIn posts for X threads.",
      },
      evaluate as never,
    );
    expect(result.approved).toBe(true);
    expect(evaluate).toHaveBeenCalledWith(
      expect.objectContaining({
        state: expect.objectContaining({
          ownerMessage: "Yes, go ahead with option 2.",
          proposedChange: "Swap LinkedIn posts for X threads",
          previousAssistantReply:
            "Option 1: keep LinkedIn weekly. Option 2: swap LinkedIn posts for X threads.",
        }),
      }),
    );
  });

  it("fails closed when Jev throws or inputs are empty", async () => {
    const throwing = vi.fn(async () => {
      throw new Error("gateway unavailable");
    });
    const failed = await ownerChatRequestsChange(
      {
        ownerMessage: "Move Friday posts to Monday.",
        proposedChange: "Move Friday posts to Monday",
      },
      throwing as never,
    );
    expect(failed.approved).toBe(false);
    expect(failed.costUsd).toBe(0);

    const unused = vi.fn();
    const empty = await ownerChatRequestsChange(
      { ownerMessage: "   ", proposedChange: "Move posts" },
      unused as never,
    );
    expect(empty.approved).toBe(false);
    expect(unused).not.toHaveBeenCalled();
  });
});

describe("summarizeCandidateChanges & ownerChatAuthorizesCandidate (F4)", () => {
  const basePlan = marketingStrategyPlanSchema.parse({
    month: "2026-12",
    summary: "The month",
    goals: ["More trials"],
    pillars: [{ name: "How it works", share: 100, why: "The product" }],
    mix: [{ approach: "educational", share: 100, why: "Teach" }],
    channels: [
      { channel: "linkedin", cadence: "2 a week" },
      { channel: "x", cadence: "3 a week" },
    ],
    contentLanguage: "English",
    calendar: [
      entry("move", "2026-12-04", "x"),
      entry("extra", "2026-12-05", "linkedin"),
    ],
  });

  const widerCandidate = marketingStrategyPlanSchema.parse({
    ...basePlan,
    summary: "Updated month",
    calendar: [entry("move", "2026-12-07", "x")],
    changes: ["Moved Friday X post to Monday"],
  });

  it("surfaces concrete post ops including an unrequested cancellation alongside strategy diffs", () => {
    const plannedOps = cmoChangeOps({
      base: basePlan.calendar,
      candidate: widerCandidate.calendar,
      posts: [
        post("p-move", "move", "2026-12-04T09:00:00Z", { provider: "x" }),
        post("p-extra", "extra", "2026-12-05T09:00:00Z", {
          provider: "linkedin",
        }),
      ],
      timeZone: "UTC",
      now: NOW,
    });
    const summary = summarizeCandidateChanges({
      basePlan,
      candidatePlan: widerCandidate,
      ops: plannedOps,
      timeZone: "UTC",
    });
    expect(summary.postOps).toEqual([
      expect.stringContaining('Moved the x post "Piece move"'),
      expect.stringContaining('Canceled the linkedin post "Piece extra"'),
    ]);
    expect(summary.calendarChanges.removedOrSkipped).toEqual([
      expect.stringContaining(
        'extra (linkedin/post 2026-12-05 09:00): "Piece extra"',
      ),
    ]);
    expect(summary.calendarChanges.modified).toEqual([
      expect.stringContaining("move (x/post 2026-12-07 09:00)"),
    ]);
    expect(summary.strategyFieldsChanged).toContain("summary");
  });

  it("passes the full owner message and candidateSummary and fails closed on extra scope or Jev failure", async () => {
    const longMessage = `${"Context detail. ".repeat(180)}Move Friday's X post to Monday.`;
    expect(longMessage.length).toBeGreaterThan(2_500);
    const candidateSummary = summarizeCandidateChanges({
      basePlan,
      candidatePlan: widerCandidate,
      ops: cmoChangeOps({
        base: basePlan.calendar,
        candidate: widerCandidate.calendar,
        posts: [
          post("p-move", "move", "2026-12-04T09:00:00Z", { provider: "x" }),
          post("p-extra", "extra", "2026-12-05T09:00:00Z", {
            provider: "linkedin",
          }),
        ],
        timeZone: "UTC",
        now: NOW,
      }),
      timeZone: "UTC",
    });

    const rejectEval = vi.fn(async () => ({
      answers: new Map([
        [
          "candidateMatchesOwnerRequest",
          { type: "boolean" as const, probability: 0.12 },
        ],
      ]),
      costUsd: 0.00001,
    }));
    const rejected = await ownerChatAuthorizesCandidate(
      {
        ownerMessage: longMessage,
        candidateSummary,
      },
      rejectEval as never,
    );
    expect(rejected).toMatchObject({
      approved: false,
      costUsd: 0.00001,
      reason: expect.stringContaining("beyond what the owner asked"),
    });
    expect(rejectEval).toHaveBeenCalledWith(
      expect.objectContaining({
        state: expect.objectContaining({
          ownerMessage: longMessage,
          candidateSummary,
        }),
      }),
    );

    const approveEval = vi.fn(async () => ({
      answers: new Map([
        [
          "candidateMatchesOwnerRequest",
          { type: "boolean" as const, probability: 0.95 },
        ],
        [
          "candidateFactsGrounded",
          { type: "boolean" as const, probability: 0.95 },
        ],
      ]),
      costUsd: 0.00002,
    }));
    expect(
      await ownerChatAuthorizesCandidate(
        { ownerMessage: "Move Friday's X post to Monday.", candidateSummary },
        approveEval as never,
      ),
    ).toEqual({ approved: true, costUsd: 0.00002 });

    const throwing = vi.fn(async () => {
      throw new Error("timeout");
    });
    expect(
      await ownerChatAuthorizesCandidate(
        { ownerMessage: "Move Friday's X post to Monday.", candidateSummary },
        throwing as never,
      ),
    ).toMatchObject({ approved: false, costUsd: 0 });
  });

  it("includes exact changed field values ($19 vs $99) and full 20,000-char owner constraints, failing closed on truncation (C1)", async () => {
    const pricedBase = marketingStrategyPlanSchema.parse({
      ...basePlan,
      calendar: [
        entry("price", "2026-12-04", "x", { hook: "Start at $29 today" }),
      ],
    });
    const offer19 = marketingStrategyPlanSchema.parse({
      ...pricedBase,
      summary: "December $19 offer",
      calendar: [
        entry("price", "2026-12-04", "x", { hook: "Start at $19 today" }),
      ],
    });
    const offer99 = marketingStrategyPlanSchema.parse({
      ...pricedBase,
      summary: "December $99 offer",
      calendar: [
        entry("price", "2026-12-04", "x", { hook: "Start at $99 today" }),
      ],
    });
    const pricePost = post("p-price", "price", "2026-12-04T09:00:00Z", {
      provider: "x",
    });

    const summary19 = summarizeCandidateChanges({
      basePlan: pricedBase,
      candidatePlan: offer19,
      ops: cmoChangeOps({
        base: pricedBase.calendar,
        candidate: offer19.calendar,
        posts: [pricePost],
        timeZone: "UTC",
        now: NOW,
      }),
      timeZone: "UTC",
    });
    const summary99 = summarizeCandidateChanges({
      basePlan: pricedBase,
      candidatePlan: offer99,
      ops: cmoChangeOps({
        base: pricedBase.calendar,
        candidate: offer99.calendar,
        posts: [pricePost],
        timeZone: "UTC",
        now: NOW,
      }),
      timeZone: "UTC",
    });

    expect(summary19.truncated).toBe(false);
    expect(summary99.truncated).toBe(false);
    expect(summary19.postOps[0]).toContain("$19 today");
    expect(summary19.postOps[0]).toContain("$29 today");
    expect(summary99.postOps[0]).toContain("$99 today");
    expect(summary19.postOps[0]).not.toEqual(summary99.postOps[0]);
    expect(summary19.calendarChanges.modified[0]).toContain("$19 today");
    expect(summary99.calendarChanges.modified[0]).toContain("$99 today");
    expect(summary19.calendarChanges.modified[0]).not.toEqual(
      summary99.calendarChanges.modified[0],
    );
    expect(summary19.strategyFieldUpdates.summary).toEqual({
      from: '"The month"',
      to: '"December $19 offer"',
    });

    // Full 15,000-character owner message (valid under 20,000 startTurn limit)
    // reaches BOTH consent verifiers intact without silent 8,000-char slicing.
    const lateConstraint = "ONLY change the hook to $19; never touch LinkedIn.";
    const longValidMessage = `${"Brand context. ".repeat(1_000)}${lateConstraint}`;
    expect(longValidMessage.length).toBeGreaterThan(15_000);
    expect(longValidMessage.length).toBeLessThan(20_000);

    const requestEval = vi.fn(async () => ({
      answers: new Map([
        ["asksToApplyChange", { type: "boolean" as const, probability: 0.95 }],
        [
          "matchesOwnerRequest",
          { type: "boolean" as const, probability: 0.95 },
        ],
      ]),
      costUsd: 0.00001,
    }));
    const reqResult = await ownerChatRequestsChange(
      {
        ownerMessage: longValidMessage,
        proposedChange: "Update X hook to $19",
      },
      requestEval as never,
    );
    expect(reqResult.approved).toBe(true);
    expect(requestEval).toHaveBeenCalledWith(
      expect.objectContaining({
        state: expect.objectContaining({ ownerMessage: longValidMessage }),
      }),
    );

    const authEval = vi.fn(async () => ({
      answers: new Map([
        [
          "candidateMatchesOwnerRequest",
          { type: "boolean" as const, probability: 0.95 },
        ],
        [
          "candidateFactsGrounded",
          { type: "boolean" as const, probability: 0.95 },
        ],
      ]),
      costUsd: 0.00001,
    }));
    const authResult = await ownerChatAuthorizesCandidate(
      { ownerMessage: longValidMessage, candidateSummary: summary19 },
      authEval as never,
    );
    expect(authResult.approved).toBe(true);
    expect(authEval).toHaveBeenCalledWith(
      expect.objectContaining({
        state: expect.objectContaining({ ownerMessage: longValidMessage }),
      }),
    );

    // Messages over 20,000 chars and truncated candidate summaries fail closed
    // immediately without calling Jev.
    const neverCalled = vi.fn();
    const tooLongMessage = "a".repeat(20_001);
    expect(
      await ownerChatRequestsChange(
        { ownerMessage: tooLongMessage, proposedChange: "Update hook" },
        neverCalled as never,
      ),
    ).toMatchObject({ approved: false, costUsd: 0 });
    expect(
      await ownerChatAuthorizesCandidate(
        { ownerMessage: tooLongMessage, candidateSummary: summary19 },
        neverCalled as never,
      ),
    ).toMatchObject({ approved: false, costUsd: 0 });
    expect(
      await ownerChatAuthorizesCandidate(
        {
          ownerMessage: "Update everything",
          candidateSummary: { ...summary19, truncated: true },
        },
        neverCalled as never,
      ),
    ).toMatchObject({
      approved: false,
      costUsd: 0,
      reason: expect.stringContaining("too large to verify"),
    });
    expect(neverCalled).not.toHaveBeenCalled();
  });

  it("includes full persisted fields (visualFileIds, presenter, voice) on new entries and passes full 50k previousAssistantReply without clipping (C8c/C8d)", async () => {
    const baseEmpty = marketingStrategyPlanSchema.parse({
      ...basePlan,
      calendar: [],
    });
    const videoA = marketingStrategyPlanSchema.parse({
      ...baseEmpty,
      calendar: [
        {
          ...entry("vid-new", "2026-12-06", "linkedin", {
            format: "talking_video",
            script: "Walk through our onboarding flow in thirty seconds.",
            presenter: "Ada",
            voice: "warm",
            visualFileIds: ["file-asset-alpha"],
          }),
        },
      ],
    });
    const videoB = marketingStrategyPlanSchema.parse({
      ...baseEmpty,
      calendar: [
        {
          ...entry("vid-new", "2026-12-06", "linkedin", {
            format: "talking_video",
            script: "Walk through our onboarding flow in thirty seconds.",
            presenter: "Ben",
            voice: "crisp",
            visualFileIds: ["file-asset-beta"],
          }),
        },
      ],
    });

    const summaryA = summarizeCandidateChanges({
      basePlan: baseEmpty,
      candidatePlan: videoA,
      ops: cmoChangeOps({
        base: baseEmpty.calendar,
        candidate: videoA.calendar,
        posts: [],
        timeZone: "UTC",
        now: NOW,
      }),
      timeZone: "UTC",
    });
    const summaryB = summarizeCandidateChanges({
      basePlan: baseEmpty,
      candidatePlan: videoB,
      ops: cmoChangeOps({
        base: baseEmpty.calendar,
        candidate: videoB.calendar,
        posts: [],
        timeZone: "UTC",
        now: NOW,
      }),
      timeZone: "UTC",
    });

    expect(summaryA.truncated).toBe(false);
    expect(summaryB.truncated).toBe(false);
    expect(summaryA.postOps[0]).toContain("file-asset-alpha");
    expect(summaryA.postOps[0]).toContain("Ada");
    expect(summaryA.postOps[0]).toContain("warm");
    expect(summaryB.postOps[0]).toContain("file-asset-beta");
    expect(summaryB.postOps[0]).toContain("Ben");
    expect(summaryB.postOps[0]).toContain("crisp");
    expect(summaryA.postOps[0]).not.toEqual(summaryB.postOps[0]);
    expect(summaryA.calendarChanges.added[0]).not.toEqual(
      summaryB.calendarChanges.added[0],
    );

    // 25,000-char previousAssistantReply passes completely intact (no 12,000-char clip).
    const tailQualification =
      "Option 2: only draft the LinkedIn video with file-asset-alpha; do NOT cancel X.";
    const longOffer = `${"Prior plan details. ".repeat(1_250)}${tailQualification}`;
    expect(longOffer.length).toBeGreaterThan(25_000);
    expect(longOffer.length).toBeLessThan(50_000);

    const requestEval = vi.fn(async () => ({
      answers: new Map([
        ["asksToApplyChange", { type: "boolean" as const, probability: 0.95 }],
        [
          "matchesOwnerRequest",
          { type: "boolean" as const, probability: 0.95 },
        ],
      ]),
      costUsd: 0.00001,
    }));
    const req = await ownerChatRequestsChange(
      {
        ownerMessage: "Use option 2",
        proposedChange: "Add the LinkedIn video draft",
        previousAssistantReply: longOffer,
      },
      requestEval as never,
    );
    expect(req.approved).toBe(true);
    expect(requestEval).toHaveBeenCalledWith(
      expect.objectContaining({
        state: expect.objectContaining({ previousAssistantReply: longOffer }),
      }),
    );

    const authEval = vi.fn(async () => ({
      answers: new Map([
        [
          "candidateMatchesOwnerRequest",
          { type: "boolean" as const, probability: 0.95 },
        ],
        [
          "candidateFactsGrounded",
          { type: "boolean" as const, probability: 0.95 },
        ],
      ]),
      costUsd: 0.00001,
    }));
    const auth = await ownerChatAuthorizesCandidate(
      {
        ownerMessage: "Use option 2",
        previousAssistantReply: longOffer,
        candidateSummary: summaryA,
      },
      authEval as never,
    );
    expect(auth.approved).toBe(true);
    expect(authEval).toHaveBeenCalledWith(
      expect.objectContaining({
        state: expect.objectContaining({ previousAssistantReply: longOffer }),
      }),
    );

    // Oversized previousAssistantReply (>50,000 chars) fails closed with zero Jev calls.
    const neverCalled = vi.fn();
    const tooLongOffer = "x".repeat(50_001);
    expect(
      await ownerChatRequestsChange(
        {
          ownerMessage: "Use option 2",
          proposedChange: "Add video draft",
          previousAssistantReply: tooLongOffer,
        },
        neverCalled as never,
      ),
    ).toMatchObject({ approved: false, costUsd: 0 });
    expect(
      await ownerChatAuthorizesCandidate(
        {
          ownerMessage: "Use option 2",
          previousAssistantReply: tooLongOffer,
          candidateSummary: summaryA,
        },
        neverCalled as never,
      ),
    ).toMatchObject({ approved: false, costUsd: 0 });
    expect(neverCalled).not.toHaveBeenCalled();
  });

  it("clips X text by weighted length and account tier and honors textAuthored when caption equals brief (C10a/C10b)", () => {
    const han141 = "测".repeat(141);
    expect(socialPostTextLength("x", han141)).toBe(282);
    const clippedBasic = clipText(han141, "x", null);
    expect(clippedBasic).toBe("测".repeat(140));
    expect(socialPostTextLength("x", clippedBasic)).toBe(280);
    expect(clipText(han141, "x", "Premium")).toBe(han141);

    const emoji141 = "😀".repeat(141);
    const clippedEmoji = clipText(emoji141, "x", null);
    expect(clippedEmoji).toBe("😀".repeat(140));
    expect(socialPostTextLength("x", clippedEmoji)).toBe(280);

    const verbatim = "Launch Starter at $29/mo with zero setup fees.";
    expect(
      postWritten(
        { text: verbatim, provider: "x" },
        { id: "e1", title: "Launch", format: "post", brief: verbatim },
      ),
    ).toBe(false);
    expect(
      postWritten(
        { text: verbatim, provider: "x" },
        {
          id: "e1",
          title: "Launch",
          format: "post",
          brief: verbatim,
          textAuthored: true,
        },
      ),
    ).toBe(true);
    // Both weighted-clipped (140 Han) and legacy UTF-16-sliced (141 Han) placeholders read as unwritten.
    const han141Planning = planningMetaOf({ title: "CN", brief: han141 });
    expect(
      postWritten(
        {
          text: placeholderText({ title: "CN", brief: han141 }, "x"),
          provider: "x",
        },
        han141Planning,
      ),
    ).toBe(false);
    expect(postWritten({ text: han141, provider: "x" }, han141Planning)).toBe(
      false,
    );
    expect(postWritten({ text: "Standalone copy", provider: "x" }, null)).toBe(
      true,
    );
    // Explicit textAuthored: false stays unwritten even if planning brief/title later changes.
    expect(
      postWritten(
        { text: "Old title placeholder", provider: "linkedin" },
        planningMetaOf({
          title: "Old title placeholder",
          brief: "Newly added planning brief",
          textAuthored: false,
        }),
      ),
    ).toBe(false);
  });

  it("emits production-only updates (rewrite: false) for materialized posts when presenter, voice, or visualFileIds change without wording changes", () => {
    const base = [
      entry("vid-1", "2026-12-06", "linkedin", {
        format: "talking_video",
        script: "Walk through our onboarding flow.",
        presenter: "Ada",
        voice: "warm",
      }),
    ];
    const candidate = [
      entry("vid-1", "2026-12-06", "linkedin", {
        format: "talking_video",
        script: "Walk through our onboarding flow.",
        presenter: "Ben",
        voice: "warm",
      }),
    ];
    const result = ops(base, candidate, [
      post("p-vid-1", "vid-1", "2026-12-06T09:00:00Z"),
    ]);
    expect(result).toHaveLength(1);
    expect(result[0]).toMatchObject({
      kind: "update",
      entryId: "vid-1",
      rewrite: false,
    });
    expect(cmoApplyReceipt(result[0]!, "UTC")).toBe(
      'Updated the linkedin post "Piece vid-1" (post p-vid-1) for the new plan',
    );
  });

  it("instructs candidate verification to ground source-derived values in sourceExcerpts and fails closed on ungrounded, truncated, or oversized excerpts", async () => {
    let matchInstructions = "";
    let groundInstructions = "";
    let capturedState: Record<string, unknown> | undefined;
    const inspectEval = vi.fn(
      async (input: {
        state: Record<string, unknown>;
        questions: Record<string, { instructions: string }>;
      }) => {
        capturedState = input.state;
        matchInstructions =
          input.questions.candidateMatchesOwnerRequest?.instructions ?? "";
        groundInstructions =
          input.questions.candidateFactsGrounded?.instructions ?? "";
        return {
          answers: new Map([
            [
              "candidateMatchesOwnerRequest",
              { type: "boolean" as const, probability: 0.9 },
            ],
            [
              "candidateFactsGrounded",
              { type: "boolean" as const, probability: 0.93 },
            ],
          ]),
          costUsd: 0.00001,
        };
      },
    );
    const summary = summarizeCandidateChanges({
      basePlan,
      candidatePlan: basePlan,
      ops: [],
      timeZone: "UTC",
    });
    const sourceExcerpts = [
      {
        tool: "read_file",
        target: "price-list.pdf",
        content: "Starter plan is $19/month. Pro plan is $49/month.",
      },
    ];
    const result = await ownerChatAuthorizesCandidate(
      {
        ownerMessage: "Use the attached price list to update our posts.",
        sourceExcerpts,
        candidateSummary: summary,
      },
      inspectEval as never,
    );
    expect(result.approved).toBe(true);
    expect(capturedState).toMatchObject({ sourceExcerpts });
    expect(matchInstructions).toContain("sourceExcerpts");
    expect(matchInstructions).toContain("cancels, removes, or skips");
    expect(matchInstructions).toContain("off-topic");
    expect(matchInstructions).not.toContain(
      "the source contents are not pasted",
    );
    expect(groundInstructions).toContain("sourceExcerpts");
    expect(groundInstructions).toContain(
      "contradicts ownerMessage or sourceExcerpts",
    );
    expect(groundInstructions).toContain("sourceExcerpts is absent");

    // Ungrounded fact check (< 0.80) rejects even when scope match passes (>= 0.80).
    const ungroundedEval = vi.fn(async () => ({
      answers: new Map([
        [
          "candidateMatchesOwnerRequest",
          { type: "boolean" as const, probability: 0.9 },
        ],
        [
          "candidateFactsGrounded",
          { type: "boolean" as const, probability: 0.13 },
        ],
      ]),
      costUsd: 0.00001,
    }));
    expect(
      await ownerChatAuthorizesCandidate(
        {
          ownerMessage: "Use the attached price list to update our posts.",
          candidateSummary: summary,
        },
        ungroundedEval as never,
      ),
    ).toMatchObject({
      approved: false,
      costUsd: 0.00001,
      reason: expect.stringContaining("facts or prices"),
    });

    // Truncated or oversized sourceExcerpts fail closed with zero Jev calls.
    const neverCalled = vi.fn();
    expect(
      await ownerChatAuthorizesCandidate(
        {
          ownerMessage: "Use the attached price list to update our posts.",
          sourceExcerpts,
          sourceExcerptsTruncated: true,
          candidateSummary: summary,
        },
        neverCalled as never,
      ),
    ).toMatchObject({ approved: false, costUsd: 0 });
    expect(
      await ownerChatAuthorizesCandidate(
        {
          ownerMessage: "Use the attached price list to update our posts.",
          sourceExcerpts: [
            {
              tool: "read_file",
              target: "huge.pdf",
              content: "x".repeat(24_001),
            },
          ],
          candidateSummary: summary,
        },
        neverCalled as never,
      ),
    ).toMatchObject({ approved: false, costUsd: 0 });
    expect(neverCalled).not.toHaveBeenCalled();
  });

  it("cancels removed alsoOn video copies and creates added ones without resurrecting unchanged missing copies", () => {
    const baseVideo = entry("vid-1", "2026-12-06", "youtube", {
      format: "talking_video",
      script: "Why teams ship faster every week.",
      alsoOn: ["linkedin", "tiktok"],
    });
    const nextVideo = entry("vid-1", "2026-12-06", "youtube", {
      format: "talking_video",
      script: "Why teams ship faster every week.",
      alsoOn: ["instagram", "tiktok"],
    });
    const mainPost = {
      ...post("p-main", "vid-1", "2026-12-06T09:00:00Z", {
        provider: "youtube",
      }),
      planning: {
        id: "vid-1",
        title: "Piece vid-1",
        format: "talking_video",
        alsoOn: ["linkedin", "tiktok"],
      },
    };
    const linkedinCopy = {
      ...post("p-li", "vid-1", "2026-12-06T09:00:00Z", {
        provider: "linkedin",
        videoOf: "vid-1",
      }),
      planning: {
        id: "vid-1@linkedin",
        title: "Piece vid-1",
        format: "talking_video",
        videoOf: "vid-1",
      },
    };
    // tiktok copy was previously canceled (absent from posts), linkedin exists.
    const ops = cmoChangeOps({
      base: [baseVideo],
      candidate: [nextVideo],
      posts: [mainPost, linkedinCopy],
      timeZone: "UTC",
      now: NOW,
    });
    expect(
      ops.map((op) => ({
        kind: op.kind,
        entryId: op.entryId,
        postId: "post" in op ? op.post.id : null,
        provider: "provider" in op ? op.provider : null,
        videoOf: "entry" in op ? (op.entry.videoOf ?? null) : null,
        rewrite: op.kind === "update" ? op.rewrite : null,
      })),
    ).toEqual([
      {
        kind: "cancel",
        entryId: "vid-1",
        postId: "p-li",
        provider: null,
        videoOf: null,
        rewrite: null,
      },
      {
        kind: "update",
        entryId: "vid-1",
        postId: "p-main",
        provider: null,
        videoOf: null,
        rewrite: false,
      },
      {
        kind: "create",
        entryId: "vid-1@instagram",
        postId: null,
        provider: "instagram",
        videoOf: "vid-1",
        rewrite: null,
      },
    ]);

    // Shaped video destination (x) works when videoShapes is enabled.
    const shapedOps = cmoChangeOps({
      base: [baseVideo],
      candidate: [
        entry("vid-1", "2026-12-06", "youtube", {
          format: "talking_video",
          script: "Why teams ship faster every week.",
          alsoOn: ["linkedin", "tiktok", "x"],
        }),
      ],
      posts: [mainPost, linkedinCopy],
      videoShapes: true,
      timeZone: "UTC",
      now: NOW,
    });
    expect(
      shapedOps.find((op) => op.kind === "create" && op.entryId === "vid-1@x"),
    ).toMatchObject({
      kind: "create",
      entryId: "vid-1@x",
      provider: "x",
      entry: {
        format: "video",
        videoOf: "vid-1",
        videoOfTalking: true,
      },
    });
  });

  it("detects every video and image render-input change (including hookLine and clearing presenter)", () => {
    const baseShort = {
      id: "s1",
      title: "Short 1",
      format: "short",
      shortFormat: "voiceover" as const,
      hookLine: "Old hook",
      script: "Keep it simple.",
      languageCode: "en",
      visual: "Clean workspace",
      visualFileIds: ["file-1"],
      presenter: "Ada",
      voice: "Nova",
      styleReferenceId: "ref-1",
      pictureKind: "bold graphic" as const,
      headline: "Fast launch",
      slides: ["Slide 1"],
      slideHeadlines: ["Hook 1"],
    };
    expect(mediaInputsChanged(null, baseShort)).toBe(false);
    expect(videoInputsChanged(null, baseShort)).toBe(false);
    expect(mediaInputsChanged(baseShort, { ...baseShort })).toBe(false);
    expect(
      videoInputsChanged(baseShort, { ...baseShort, hookLine: "New hook" }),
    ).toBe(true);
    expect(
      videoInputsChanged(baseShort, { ...baseShort, presenter: undefined }),
    ).toBe(true);
    expect(
      videoInputsChanged(baseShort, { ...baseShort, languageCode: "de" }),
    ).toBe(true);
    expect(
      videoInputsChanged(baseShort, { ...baseShort, shortFormat: "top_three" }),
    ).toBe(true);
    expect(
      videoInputsChanged(baseShort, {
        ...baseShort,
        visualFileIds: ["file-2"],
      }),
    ).toBe(true);
    const changedHeadline = { ...baseShort, headline: "Other" };
    expect(videoInputsChanged(baseShort, changedHeadline)).toBe(false);
    expect(mediaInputsChanged(baseShort, changedHeadline)).toBe(true);
    expect(
      mediaInputsChanged(baseShort, {
        ...baseShort,
        styleReferenceId: "ref-2",
      }),
    ).toBe(true);
    expect(
      mediaInputsChanged(baseShort, {
        ...baseShort,
        slides: ["Slide 1", "Slide 2"],
      }),
    ).toBe(true);

    // Text-only short formats (e.g. slideshow) ignore voice, hookLine, and languageCode in Studio.
    const slideshow = {
      ...baseShort,
      shortFormat: "slideshow" as const,
      voice: "Sarah",
      hookLine: "Old hook",
      languageCode: "en",
    };
    expect(
      videoInputsChanged(slideshow, {
        ...slideshow,
        voice: "Roger",
        hookLine: "New hook",
        languageCode: "de",
      }),
    ).toBe(false);
    expect(
      mediaInputsChanged(slideshow, {
        ...slideshow,
        voice: "Roger",
        hookLine: "New hook",
        languageCode: "de",
      }),
    ).toBe(false);
    expect(
      videoInputsChanged(slideshow, {
        ...slideshow,
        script: "Different on-screen words.",
      }),
    ).toBe(true);
    expect(
      videoInputsChanged(slideshow, {
        ...slideshow,
        visual: "Different opening scene",
      }),
    ).toBe(true);
    expect(
      videoInputsChanged(slideshow, {
        ...slideshow,
        shortFormat: "voiceover",
      }),
    ).toBe(true);
  });

  it("detects truncation markers from both persistedToolResult and source readers", () => {
    const sharedPrefix = `Retail price: $99/month. ${"catalog ".repeat(2_600)}`;
    const sheetA = persistedToolResult(
      { text: `${sharedPrefix} Wholesale price: $19/month.` },
      "read_file",
    );
    const sheetB = persistedToolResult(
      { text: `${sharedPrefix} Wholesale price: $49/month.` },
      "read_file",
    );
    // Production serializer clips past 16 KB into identical previews with truncated: true.
    expect(sheetA).toEqual(sheetB);
    expect(hasSourceResultTruncation(sheetA)).toBe(true);
    expect(
      hasSourceResultTruncation({ truncated: true, text: "partial" }),
    ).toBe(true);
    expect(hasSourceResultTruncation({ nested: { _truncated: true } })).toBe(
      true,
    );
    expect(hasSourceResultTruncation({ items: ["ok", "[Truncated]"] })).toBe(
      true,
    );
    expect(hasSourceResultTruncation({ hasMore: true, items: [] })).toBe(true);
    expect(
      hasSourceResultTruncation({
        coverage: { omittedCount: 2 },
        messages: [],
      }),
    ).toBe(true);
    expect(hasSourceResultTruncation({ more: 3, rows: [] })).toBe(true);
    expect(hasSourceResultTruncation({ partial: true, text: "excerpt" })).toBe(
      true,
    );
    expect(
      hasSourceResultTruncation({
        coverage: { completeness: "TRUNCATED", omittedCount: 0 },
        rows: [{ subject: "Price list" }],
      }),
    ).toBe(true);
    expect(
      hasSourceResultTruncation({
        coverage: { completeness: "NOT_CHECKED", omittedCount: 0 },
        rows: [],
      }),
    ).toBe(true);
    expect(
      hasSourceResultTruncation({
        total: 50,
        rows: [{ id: "row-1" }],
        nextCursor: "row-20",
      }),
    ).toBe(true);
    expect(
      hasSourceResultTruncation({
        roomId: "room-1",
        truncated: true,
        messages: [{ id: "m-1", content: "x".repeat(4_000), truncated: true }],
      }),
    ).toBe(true);
    expect(
      hasSourceResultTruncation({
        truncated: false,
        hasMore: false,
        more: 0,
        omittedCount: 0,
        nextCursor: null,
        coverage: { completeness: "COMPLETE", omittedCount: 0 },
        text: "Complete price list: $19/month.",
      }),
    ).toBe(false);
    // Sandbox web_fetch / workspace_read stringified output truncation & nextPageToken.
    expect(
      hasSourceResultTruncation({
        output: '{"url":"https://acme.io/pricing","text":"cut mid-json',
        sources: ["https://acme.io/pricing"],
      }),
    ).toBe(true);
    expect(
      hasSourceResultTruncation({
        output: JSON.stringify({
          path: "prices.md",
          content: "Retail $99",
          totalChars: 5000,
        }),
        sources: [],
      }),
    ).toBe(true);
    expect(
      hasSourceResultTruncation({
        output: "Retail $99\n… [412 more characters]",
        sources: [],
      }),
    ).toBe(true);
    expect(
      hasSourceResultTruncation({
        rows: [{ id: "1" }],
        nextPageToken: "page-2",
      }),
    ).toBe(true);
    expect(
      hasSourceResultTruncation({
        output: JSON.stringify({
          path: "prices.md",
          content: "Wholesale $19",
          totalChars: 13,
        }),
        sources: [],
      }),
    ).toBe(false);
  });

  it("reconciles unsent video copies when the parent video is already published and preserves retained copies on source swaps", () => {
    const baseEntry: CmoCalendarEntry = {
      id: "tv-pub",
      date: "2026-12-02",
      time: "09:00",
      channel: "youtube",
      format: "talking_video",
      title: "Walkthrough video",
      brief: "Walkthrough video",
      script: "Walkthrough video script.",
      alsoOn: ["linkedin"],
      status: "draft",
    };
    const liCopyPost: CmoApplyPost = {
      id: "post-li-copy",
      provider: "linkedin",
      status: "SCHEDULED",
      scheduledAt: new Date("2026-12-02T09:00:00Z"),
      timezone: "UTC",
      text: "Authored LinkedIn caption.",
      media: [],
      planning: {
        id: "tv-pub@linkedin",
        videoOf: "tv-pub",
        title: "Walkthrough video",
        format: "talking_video",
        script: "Walkthrough video script.",
      },
      socialConnectionId: "conn-li-2",
      publishedExternalId: null,
      revision: 2,
    };
    // Finding 3: published parent is absent from `posts` (only in existingEntryIds),
    // yet removing linkedin from alsoOn still emits a cancel op for its unsent copy.
    const opsPublishedParent = cmoChangeOps({
      base: [baseEntry],
      candidate: [{ ...baseEntry, alsoOn: undefined }],
      posts: [liCopyPost],
      existingEntryIds: new Set(["tv-pub"]),
      timeZone: "UTC",
      now: new Date("2026-12-01T00:00:00Z"),
    });
    expect(opsPublishedParent).toEqual([
      expect.objectContaining({
        kind: "cancel",
        entryId: "tv-pub",
        post: liCopyPost,
      }),
    ]);

    // Finding 6: swapping source video YouTube -> Instagram while keeping LinkedIn
    // swaps only the parent and keeps the existing LinkedIn copy untouched.
    const ytParentPost: CmoApplyPost = {
      ...liCopyPost,
      id: "post-yt-parent",
      provider: "youtube",
      socialConnectionId: "conn-yt-1",
      planning: {
        id: "tv-pub",
        title: "Walkthrough video",
        format: "talking_video",
        script: "Walkthrough video script.",
        alsoOn: ["linkedin"],
      },
    };
    const opsSourceSwap = cmoChangeOps({
      base: [baseEntry],
      candidate: [{ ...baseEntry, channel: "instagram" }],
      posts: [ytParentPost, liCopyPost],
      timeZone: "UTC",
      now: new Date("2026-12-01T00:00:00Z"),
    });
    expect(opsSourceSwap).toHaveLength(1);
    expect(opsSourceSwap[0]).toMatchObject({
      kind: "swap",
      entryId: "tv-pub",
      post: ytParentPost,
      provider: "instagram",
    });

    // Finding 2: restoring an alsoOn destination on an already-published entry
    // creates ONLY the cross-post copy, never a second parent draft.
    const opsRestoreCopy = cmoChangeOps({
      base: [{ ...baseEntry, status: "published", alsoOn: undefined }],
      candidate: [{ ...baseEntry, alsoOn: ["linkedin"] }],
      posts: [],
      timeZone: "UTC",
      now: new Date("2026-12-01T00:00:00Z"),
    });
    expect(opsRestoreCopy).toEqual([
      expect.objectContaining({
        kind: "create",
        entryId: "tv-pub@linkedin",
        provider: "linkedin",
      }),
    ]);

    // Finding 3: editing script on a published parent emits a rewrite update for
    // its retained unsent LinkedIn copy; presenter-only emits rewrite: false.
    const opsPublishedScriptEdit = cmoChangeOps({
      base: [baseEntry],
      candidate: [{ ...baseEntry, script: "Updated walkthrough script." }],
      posts: [liCopyPost],
      existingEntryIds: new Set(["tv-pub"]),
      timeZone: "UTC",
      now: new Date("2026-12-01T00:00:00Z"),
    });
    expect(opsPublishedScriptEdit).toEqual([
      expect.objectContaining({
        kind: "update",
        entryId: "tv-pub@linkedin",
        post: liCopyPost,
        rewrite: true,
      }),
    ]);
    const opsPublishedPresenterEdit = cmoChangeOps({
      base: [baseEntry],
      candidate: [{ ...baseEntry, presenter: "jonas" }],
      posts: [liCopyPost],
      existingEntryIds: new Set(["tv-pub"]),
      timeZone: "UTC",
      now: new Date("2026-12-01T00:00:00Z"),
    });
    expect(opsPublishedPresenterEdit).toEqual([
      expect.objectContaining({
        kind: "update",
        entryId: "tv-pub@linkedin",
        post: liCopyPost,
        rewrite: false,
      }),
    ]);

    // Finding 4 / Finding 3 (0fedc55208): promoting an existing LinkedIn copy to
    // primary updates it IN PLACE so its bound socialConnectionId, media,
    // firstComment, and authored caption survive a role-only change intact.
    const opsPromoteCopy = cmoChangeOps({
      base: [baseEntry],
      candidate: [{ ...baseEntry, channel: "linkedin", alsoOn: undefined }],
      posts: [ytParentPost, liCopyPost],
      timeZone: "UTC",
      now: new Date("2026-12-01T00:00:00Z"),
    });
    expect(opsPromoteCopy).toEqual([
      expect.objectContaining({
        kind: "update",
        entryId: "tv-pub",
        post: liCopyPost,
        rewrite: false,
        promoteToPrimary: true,
      }),
      expect.objectContaining({
        kind: "cancel",
        entryId: "tv-pub",
        post: ytParentPost,
      }),
    ]);

    // Swapping two editable destinations (YouTube primary + LinkedIn copy ->
    // LinkedIn primary + YouTube copy) preserves BOTH posts in place!
    const opsRoleSwapEditable = cmoChangeOps({
      base: [baseEntry],
      candidate: [{ ...baseEntry, channel: "linkedin", alsoOn: ["youtube"] }],
      posts: [ytParentPost, liCopyPost],
      timeZone: "UTC",
      now: new Date("2026-12-01T00:00:00Z"),
    });
    expect(opsRoleSwapEditable).toEqual([
      expect.objectContaining({
        kind: "update",
        entryId: "tv-pub",
        post: liCopyPost,
        rewrite: false,
        promoteToPrimary: true,
      }),
      expect.objectContaining({
        kind: "update",
        entryId: "tv-pub@youtube",
        post: ytParentPost,
        rewrite: false,
        demoteToCopy: true,
      }),
    ]);

    // Promoting an Instagram Reel when both an Instagram feed video (first in
    // query order) and an Instagram Reel exist on different accounts must pick
    // the Reel's bound account and authored caption, never the feed video's.
    const shortBase: CmoCalendarEntry = {
      id: "vid-ig-shapes",
      date: "2026-12-05",
      time: "10:00",
      channel: "tiktok",
      format: "video",
      title: "Product walkthrough",
      brief: "Walk through setup",
      script: "Show the full setup workflow in twenty seconds.",
      shortFormat: "voiceover",
      alsoOn: ["instagram_feed", "instagram"],
      status: "draft",
    };
    const tiktokParent: CmoApplyPost = {
      id: "post-tt-parent",
      provider: "tiktok",
      socialConnectionId: "conn-tt-1",
      text: "TikTok caption",
      media: [],
      status: "DRAFT",
      scheduledAt: new Date("2026-12-05T10:00:00Z"),
      timezone: "UTC",
      revision: 0,
      planning: {
        id: "vid-ig-shapes",
        title: "Product walkthrough",
        brief: "Walk through setup",
        format: "video",
        script: "Show the full setup workflow in twenty seconds.",
        shortFormat: "voiceover",
        alsoOn: ["instagram_feed", "instagram"],
        textAuthored: true,
      },
      publishedExternalId: null,
    };
    const igFeedCopy: CmoApplyPost = {
      id: "post-ig-feed",
      provider: "instagram",
      socialConnectionId: "conn-ig-feed",
      text: "Instagram feed video caption.",
      media: [],
      status: "DRAFT",
      scheduledAt: new Date("2026-12-05T10:00:00Z"),
      timezone: "UTC",
      revision: 0,
      planning: {
        id: "vid-ig-shapes@instagram_feed",
        videoOf: "vid-ig-shapes",
        title: "Product walkthrough",
        brief: "Walk through setup",
        format: "feed_video",
        script: "Show the full setup workflow in twenty seconds.",
        shortFormat: "voiceover",
        textAuthored: true,
      },
      publishedExternalId: null,
    };
    const igReelCopy: CmoApplyPost = {
      id: "post-ig-reel",
      provider: "instagram",
      socialConnectionId: "conn-ig-reel",
      text: "Instagram Reel caption.",
      media: [],
      status: "DRAFT",
      scheduledAt: new Date("2026-12-05T10:00:00Z"),
      timezone: "UTC",
      revision: 0,
      planning: {
        id: "vid-ig-shapes@instagram",
        videoOf: "vid-ig-shapes",
        title: "Product walkthrough",
        brief: "Walk through setup",
        format: "reel",
        script: "Show the full setup workflow in twenty seconds.",
        shortFormat: "voiceover",
        textAuthored: true,
      },
      publishedExternalId: null,
    };
    const opsPromoteReel = cmoChangeOps({
      base: [shortBase],
      candidate: [
        {
          ...shortBase,
          channel: "instagram",
          format: "reel",
          alsoOn: undefined,
        },
      ],
      posts: [tiktokParent, igFeedCopy, igReelCopy],
      videoShapes: true,
      timeZone: "UTC",
      now: new Date("2026-12-01T00:00:00Z"),
    });
    expect(opsPromoteReel).toEqual([
      expect.objectContaining({
        kind: "update",
        entryId: "vid-ig-shapes",
        post: igReelCopy,
        rewrite: false,
        promoteToPrimary: true,
      }),
      expect.objectContaining({
        kind: "cancel",
        entryId: "vid-ig-shapes",
        post: tiktokParent,
      }),
      expect.objectContaining({
        kind: "cancel",
        entryId: "vid-ig-shapes",
        post: igFeedCopy,
      }),
    ]);

    // Finding 3 (c3cd920b4b): moving a failed Instagram Reel to YouTube while
    // keeping its draft TikTok copy reconciles the TikTok copy without
    // suppressing creation of the replacement YouTube primary draft.
    const failedReelBase: CmoCalendarEntry = {
      id: "failed-reel-move",
      date: "2026-12-12",
      time: "10:00",
      channel: "instagram",
      format: "reel",
      title: "Launch demo",
      status: "draft",
      shortFormat: "voiceover",
      script: "Show the instant onboarding flow in twenty seconds.",
      alsoOn: ["tiktok"],
    };
    const tiktokDraftCopy: CmoApplyPost = {
      id: "post-copy-tiktok-1",
      provider: "tiktok",
      socialConnectionId: "conn-tt",
      status: "DRAFT",
      revision: 0,
      text: "Launch demo on TikTok.",
      scheduledAt: new Date("2026-12-12T10:00:00Z"),
      planning: {
        id: "failed-reel-move@tiktok",
        videoOf: "failed-reel-move",
        title: "Launch demo",
        format: "video",
        shortFormat: "voiceover",
        script: failedReelBase.script,
        textAuthored: true,
      },
      publishedExternalId: null,
    };
    const opsMoveFailedWithCopy = cmoChangeOps({
      base: [failedReelBase],
      candidate: [
        {
          ...failedReelBase,
          channel: "youtube",
          format: "short",
          alsoOn: ["tiktok"],
        },
      ],
      posts: [tiktokDraftCopy],
      timeZone: "UTC",
      now: new Date("2026-12-01T00:00:00Z"),
    });
    expect(opsMoveFailedWithCopy).toContainEqual(
      expect.objectContaining({
        kind: "create",
        entryId: "failed-reel-move",
        provider: "youtube",
      }),
    );
    expect(
      opsMoveFailedWithCopy.filter(
        (op) => op.kind === "create" && op.provider === "tiktok",
      ),
    ).toHaveLength(0);

    // Finding 1 (f3007cccce): recurring X post in a new month (`sameMonth: false`)
    // creates a fresh draft even when outgoing month marked the same ID published.
    const outgoingPublishedX = entry("monthly-roundup", "2026-11-28", "x", {
      status: "published",
      draft: "November roundup.",
    });
    const incomingNewMonthX = entry("monthly-roundup", "2026-12-28", "x", {
      status: "idea",
      draft: "December roundup.",
    });
    const crossMonthOps = cmoChangeOps({
      base: [outgoingPublishedX],
      candidate: [incomingNewMonthX],
      posts: [],
      sameMonth: false,
      timeZone: "UTC",
      now: new Date("2026-12-01T00:00:00Z"),
    });
    expect(crossMonthOps).toEqual([
      expect.objectContaining({
        kind: "create",
        entryId: "monthly-roundup",
        provider: "x",
      }),
    ]);

    // Finding 2a (f3007cccce): promoting a YouTube copy after the primary Reel
    // fails creates zero duplicate drafts when the YouTube copy already published.
    const failedReelWithYtBase: CmoCalendarEntry = {
      ...failedReelBase,
      id: "failed-reel-promote-yt",
      alsoOn: ["youtube"],
    };
    const promotedYtCandidate: CmoCalendarEntry = {
      ...failedReelWithYtBase,
      channel: "youtube",
      format: "short",
      alsoOn: [],
    };
    const opsPublishedYtPromote = cmoChangeOps({
      base: [failedReelWithYtBase],
      candidate: [promotedYtCandidate],
      posts: [],
      existingEntryIds: new Set(["failed-reel-promote-yt"]),
      publishedEntryIds: new Set(["failed-reel-promote-yt"]),
      timeZone: "UTC",
      now: new Date("2026-12-01T00:00:00Z"),
    });
    expect(opsPublishedYtPromote).toEqual([]);

    // Finding 3 (0fedc55208): promoting an editable authored YouTube copy on
    // the owner's 2nd channel after the primary Reel fails updates that copy
    // IN PLACE — preserving its row ID, channel, media, firstComment, and
    // authored caption even when the base Instagram plan had an inherited draft!
    const failedReelWithInheritedDraft: CmoCalendarEntry = {
      ...failedReelWithYtBase,
      draft: "Inherited Instagram Reel draft caption.",
    };
    const ytDraftCopy: CmoApplyPost = {
      id: "post-copy-yt-2",
      provider: "youtube",
      socialConnectionId: "conn-yt-2",
      status: "DRAFT",
      revision: 3,
      text: "Owner authored YouTube Short caption.",
      media: [{ pathname: "users/org/org-1/drive/uploads/short.mp4" }],
      scheduledAt: new Date("2026-12-12T10:00:00Z"),
      planning: {
        id: "failed-reel-promote-yt@youtube",
        videoOf: "failed-reel-promote-yt",
        title: "Launch demo",
        format: "short",
        shortFormat: "voiceover",
        script: failedReelWithYtBase.script,
        textAuthored: true,
      },
      publishedExternalId: null,
    };
    const opsPromoteDraftYt = cmoChangeOps({
      base: [failedReelWithInheritedDraft],
      candidate: [
        {
          ...promotedYtCandidate,
          draft: "Inherited Instagram Reel draft caption.",
        },
      ],
      posts: [ytDraftCopy],
      timeZone: "UTC",
      now: new Date("2026-12-01T00:00:00Z"),
    });
    expect(opsPromoteDraftYt).toEqual([
      expect.objectContaining({
        kind: "update",
        entryId: "failed-reel-promote-yt",
        post: ytDraftCopy,
        rewrite: false,
        promoteToPrimary: true,
      }),
    ]);
    expect(
      opsPromoteDraftYt[0]?.kind === "update"
        ? opsPromoteDraftYt[0].explicitText
        : undefined,
    ).toBeUndefined();

    // Clearing the old Instagram draft on promotion also preserves YouTube's authored caption!
    const opsPromoteDraftYtClearedOldDraft = cmoChangeOps({
      base: [failedReelWithInheritedDraft],
      candidate: [
        {
          ...promotedYtCandidate,
          draft: undefined,
        },
      ],
      posts: [ytDraftCopy],
      timeZone: "UTC",
      now: new Date("2026-12-01T00:00:00Z"),
    });
    expect(opsPromoteDraftYtClearedOldDraft).toEqual([
      expect.objectContaining({
        kind: "update",
        entryId: "failed-reel-promote-yt",
        post: ytDraftCopy,
        rewrite: false,
        promoteToPrimary: true,
      }),
    ]);

    // When the owner explicitly edits `draft` during promotion, apply that new caption!
    const opsPromoteDraftYtNewText = cmoChangeOps({
      base: [failedReelWithInheritedDraft],
      candidate: [
        {
          ...promotedYtCandidate,
          draft: "Explicit brand-new YouTube Short caption.",
        },
      ],
      posts: [ytDraftCopy],
      timeZone: "UTC",
      now: new Date("2026-12-01T00:00:00Z"),
    });
    expect(opsPromoteDraftYtNewText).toEqual([
      expect.objectContaining({
        kind: "update",
        entryId: "failed-reel-promote-yt",
        post: ytDraftCopy,
        rewrite: false,
        promoteToPrimary: true,
        explicitText: "Explicit brand-new YouTube Short caption.",
      }),
    ]);

    // Finding 2 (00dd74394a): moving an editable Instagram Reel to YouTube (with
    // NO existing YouTube copy) while keeping Instagram in alsoOn emits `create`
    // for YouTube (with replacingPrimaryPostId) + in-place `demoteToCopy` for
    // Instagram (never destructive swap + blank copy create!).
    const igEditableBase: CmoCalendarEntry = {
      id: "ig-move-demote",
      date: "2026-12-12",
      time: "10:00",
      channel: "instagram",
      format: "reel",
      title: "Workflow demo",
      status: "draft",
      shortFormat: "voiceover",
      script: "Walk through the setup in twenty seconds.",
    };
    const igEditablePost: CmoApplyPost = {
      id: "post-ig-editable",
      provider: "instagram",
      socialConnectionId: "conn-ig-1",
      status: "DRAFT",
      revision: 2,
      text: "Handcrafted Instagram Reel caption.",
      media: [{ pathname: "users/org/org-1/drive/uploads/ig-reel.mp4" }],
      scheduledAt: new Date("2026-12-12T10:00:00Z"),
      planning: {
        id: "ig-move-demote",
        title: "Workflow demo",
        format: "reel",
        shortFormat: "voiceover",
        script: igEditableBase.script,
        textAuthored: true,
      },
      publishedExternalId: null,
    };
    const opsMoveAndDemote = cmoChangeOps({
      base: [igEditableBase],
      candidate: [
        {
          ...igEditableBase,
          channel: "youtube",
          format: "short",
          alsoOn: ["instagram"],
        },
      ],
      posts: [igEditablePost],
      timeZone: "UTC",
      now: new Date("2026-12-01T00:00:00Z"),
    });
    expect(opsMoveAndDemote).toEqual([
      expect.objectContaining({
        kind: "create",
        entryId: "ig-move-demote",
        provider: "youtube",
        replacingPrimaryPostId: "post-ig-editable",
      }),
      expect.objectContaining({
        kind: "update",
        entryId: "ig-move-demote@instagram",
        post: igEditablePost,
        rewrite: false,
        demoteToCopy: true,
      }),
    ]);

    // Finding 3 (00dd74394a): an active same-month PUBLISHING lease on YouTube
    // (`inFlightEntryIds`) suppresses creating a duplicate YouTube primary when
    // moving an editable Instagram Reel to YouTube.
    const opsMoveToInFlightYt = cmoChangeOps({
      base: [igEditableBase],
      candidate: [
        {
          ...igEditableBase,
          channel: "youtube",
          format: "short",
          alsoOn: ["instagram"],
        },
      ],
      posts: [igEditablePost],
      inFlightEntryIds: new Set(["ig-move-demote"]),
      timeZone: "UTC",
      now: new Date("2026-12-01T00:00:00Z"),
    });
    expect(opsMoveToInFlightYt).toEqual([
      expect.objectContaining({
        kind: "update",
        entryId: "ig-move-demote@instagram",
        post: igEditablePost,
        rewrite: false,
        demoteToCopy: true,
      }),
    ]);
  });
});
