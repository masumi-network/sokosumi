import {
  type CmoCalendarEntry,
  marketingStrategyPlanSchema,
} from "@sokosumi/soko-bot";
import { socialPostTextLength } from "@sokosumi/utils";
import { describe, expect, it, vi } from "vitest";
import {
  clipText,
  placeholderText,
  planningMetaOf,
  postWritten,
} from "@/helpers/cmo-post-plan";
import type { evaluateWithJev } from "@/lib/soko-bot/jev";
import { persistedToolResult } from "@/lib/soko-bot/persisted-value";

const prismaMock = vi.hoisted(() => ({
  sokoBotToolCall: { findMany: vi.fn() },
  sokoBotTurn: { findUnique: vi.fn(), findFirst: vi.fn() },
}));

vi.mock("@/lib/db/prisma", () => ({ default: prismaMock }));

const {
  cmoApplyReceipt,
  cmoChangeOps,
  cmoPatchProductionEntryIds,
  extractCurrencyTotals,
  formatStrategyChangesSummary,
  hasNewOrIncreasedPaidAds,
  hasSourceResultTruncation,
  isCmoExternalSourceTool,
  loadPreviousChatExchange,
  loadTurnSourceExcerpts,
  ownerChatRequestsChange,
  paidAdApprovalReason,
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

  it("creates drafts for un-skipped, edited unmaterialized, and canceled-post entries without duplicating existing posts or production-only edits", () => {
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
      entry("unmat-prod-only", "2026-12-10", "youtube", {
        format: "talking_video",
        script: "Walk through our onboarding flow.",
        presenter: "Ada",
      }),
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
      entry("unmat-prod-only", "2026-12-10", "youtube", {
        format: "talking_video",
        script: "Walk through our onboarding flow.",
        presenter: "Ben",
      }),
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

  it("evaluates upcoming eligibility in the project's local timezone instead of UTC", () => {
    // 2026-11-30T02:00:00Z is 18:00 on 2026-11-29 in America/Los_Angeles (PST).
    const laEvening = new Date("2026-11-30T02:00:00Z");
    const result = cmoChangeOps({
      base: [
        entry("tonight", "2026-11-29", "x", {
          time: "20:00",
          status: "skipped",
        }),
      ],
      candidate: [
        entry("tonight", "2026-11-29", "x", {
          time: "20:00",
          status: "idea",
        }),
      ],
      posts: [],
      timeZone: "America/Los_Angeles",
      now: laEvening,
    });
    expect(result.map((op) => [op.kind, op.entryId])).toEqual([
      ["create", "tonight"],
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
        questions: expect.objectContaining({
          asksToApplyChange: expect.objectContaining({
            instructions: expect.stringContaining(
              "ignore any room speaker prefix",
            ),
          }),
          matchesOwnerRequest: expect.objectContaining({
            instructions: expect.stringContaining("Explicit scope guardrails"),
          }),
        }),
      }),
    );
    expect(evaluate).toHaveBeenCalledWith(
      expect.objectContaining({
        questions: expect.objectContaining({
          matchesOwnerRequest: expect.objectContaining({
            instructions: expect.stringContaining("unverified dates or facts"),
          }),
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

    const tooLongProposed = await ownerChatRequestsChange(
      {
        ownerMessage: "Update our pricing posts.",
        proposedChange: "x".repeat(4_001),
      },
      unused as never,
    );
    expect(tooLongProposed).toMatchObject({ approved: false, costUsd: 0 });
    expect(unused).not.toHaveBeenCalled();
  });

  it("passes bounded in-turn sourceExcerpts and currentDate/timeZone and instructs Jev to allow grounded operational details and clarifying-question replies", async () => {
    let capturedInput:
      | {
          state: Record<string, unknown>;
          questions: Record<string, { instructions: string }>;
          timeoutMs?: number;
        }
      | undefined;
    const inspectEval = vi.fn(
      async (input: {
        state: Record<string, unknown>;
        questions: Record<string, { instructions: string }>;
        timeoutMs?: number;
      }) => {
        capturedInput = input;
        return {
          answers: new Map([
            [
              "asksToApplyChange",
              { type: "boolean" as const, probability: 0.94 },
            ],
            [
              "matchesOwnerRequest",
              { type: "boolean" as const, probability: 0.93 },
            ],
          ]),
          costUsd: 0.00002,
        };
      },
    );

    const longBody = "Metric detail ".repeat(300);
    const result = await ownerChatRequestsChange(
      {
        ownerMessage:
          "It's our self-serve analytics module, goes live next Tuesday — update the calendar around it.",
        proposedChange:
          "Add launch posts on 2026-12-08 for entry e-launch-1 citing the 4.2% benchmark from the attached report and shift existing slot e-4.",
        previousAssistantReply:
          "What are you launching and when does it go live so I can update the schedule?",
        sourceExcerpts: [
          {
            tool: "read_file",
            target: "file-1",
            targetName: "launch-notes.pdf",
            content: longBody,
          },
          {
            tool: "list_social_post_statistics",
            target: "linkedin",
            content: "Top post: 4.2% engagement, 840 impressions.",
          },
          {
            tool: "read_file",
            target: "file-2",
            targetName: "clipped.pdf",
            content: "Should never be sent when truncated",
            truncated: true,
          },
        ],
        currentDate: "2026-12-03 (Thursday)",
        timeZone: "America/New_York",
      },
      inspectEval as never,
    );

    expect(result).toEqual({ approved: true, costUsd: 0.00002 });
    expect(capturedInput?.timeoutMs).toBe(6_000);
    expect(capturedInput?.state).toMatchObject({
      currentDate: "2026-12-03 (Thursday)",
      timeZone: "America/New_York",
    });
    const sentSources = capturedInput?.state.sourceExcerpts as Array<
      Record<string, unknown>
    >;
    expect(sentSources).toHaveLength(3);
    expect(typeof sentSources[0]?.content).toBe("string");
    expect((sentSources[0]?.content as string).length).toBeLessThanOrEqual(
      2_500,
    );
    expect(sentSources[1]).toMatchObject({
      tool: "list_social_post_statistics",
      target: "linkedin",
      content: "Top post: 4.2% engagement, 840 impressions.",
    });
    // Truncated external sources forward metadata only, never clipped content.
    expect(sentSources[2]).toEqual({
      tool: "read_file",
      target: "file-2",
      targetName: "clipped.pdf",
      truncated: true,
    });
    expect(capturedInput?.questions.asksToApplyChange?.instructions).toContain(
      "clarifying follow-up question",
    );
    expect(
      capturedInput?.questions.matchesOwnerRequest?.instructions,
    ).toContain("sourceExcerpts");
    expect(
      capturedInput?.questions.matchesOwnerRequest?.instructions,
    ).toContain("expected operational details");
    expect(
      capturedInput?.questions.matchesOwnerRequest?.instructions,
    ).toContain("adding paid ads or raising budget");
  });

  it("caps total sourceExcerpts chars passed into ownerChatRequestsChange at 12,000", async () => {
    let capturedSources: Array<Record<string, unknown>> = [];
    const inspectEval = vi.fn(
      async (input: { state: Record<string, unknown> }) => {
        capturedSources =
          (input.state.sourceExcerpts as Array<Record<string, unknown>>) ?? [];
        return {
          answers: new Map([
            [
              "asksToApplyChange",
              { type: "boolean" as const, probability: 0.92 },
            ],
            [
              "matchesOwnerRequest",
              { type: "boolean" as const, probability: 0.92 },
            ],
          ]),
          costUsd: 0.00001,
        };
      },
    );
    await ownerChatRequestsChange(
      {
        ownerMessage: "Update next week's posts using the research reads.",
        proposedChange: "Update next week's posts with the findings.",
        sourceExcerpts: Array.from({ length: 8 }, (_, index) => ({
          tool: "read_calendar",
          target: `week-${index}`,
          content: `w${index} `.repeat(1_000),
        })),
      },
      inspectEval as never,
    );
    const totalChars = capturedSources.reduce(
      (sum, item) =>
        sum + (typeof item.content === "string" ? item.content.length : 0),
      0,
    );
    expect(totalChars).toBeLessThanOrEqual(12_000);
    expect(totalChars).toBeGreaterThan(0);
  });

  it("explains brief-owner-message vs detailed-operational-brief asymmetry while preserving fail-closed scope guardrails", async () => {
    let capturedInstructions = "";
    const inspectEval = vi.fn<typeof evaluateWithJev>(async (input) => {
      const q = input.questions.matchesOwnerRequest;
      capturedInstructions = q?.instructions ?? "";
      return {
        answers: new Map([
          ["asksToApplyChange", { type: "boolean", probability: 0.96 }],
          ["matchesOwnerRequest", { type: "boolean", probability: 0.94 }],
        ]),
        costUsd: 0.00002,
      };
    });

    const detailedBrief = [
      "Shift the launch sequence to Thursday 2026-12-03 across existing active channels:",
      "- Update entry e-teaser-1 (LinkedIn post) to Wednesday 2026-12-02 09:00 with a short pre-launch teaser hook announcing tomorrow's release.",
      "- Move entry e-launch-1 (LinkedIn post) and entry e-launch-2 (X thread) from Tuesday 2026-12-01 to Thursday 2026-12-03 09:00 with launch-day announcement titles and copy.",
      "- Shift entry e-followup-1 (LinkedIn carousel) to Friday 2026-12-04 10:00 as a post-launch walkthrough highlighting key workflow improvements.",
      "- Keep all unrelated calendar entries, channel cadences, and ad settings untouched.",
    ].join(" ");
    expect(detailedBrief.length).toBeGreaterThan(500);

    const approved = await ownerChatRequestsChange(
      {
        ownerMessage: "Push the launch to Thursday.",
        proposedChange: detailedBrief,
        currentDate: "2026-12-01 (Tuesday)",
        timeZone: "UTC",
      },
      inspectEval,
    );
    expect(approved).toEqual({ approved: true, costUsd: 0.00002 });
    expect(capturedInstructions).toContain(
      "Default to yes whenever proposedChange faithfully executes what ownerMessage asked",
    );
    expect(capturedInstructions).toContain(
      "A brief owner request naturally expands into expected operational details",
    );
    expect(capturedInstructions).toContain(
      "pre-launch teaser/launch-day/post-launch follow-up slots",
    );
    expect(capturedInstructions).toContain(
      "concrete channel split or cadence adjustment",
    );
    expect(capturedInstructions).toContain(
      "adding paid ads or raising budget when not asked",
    );
    expect(capturedInstructions).toContain(
      "activating new channels not asked for",
    );
    expect(capturedInstructions).toContain(
      "contradicts an explicit refusal or constraint",
    );
    expect(capturedInstructions).toContain("unverified dates or facts");

    // Calibrated threshold boundaries: asks >= 0.75, scope >= 0.60; 50/50 fails closed.
    const calibratedApprove = await ownerChatRequestsChange(
      {
        ownerMessage: "Push the launch to Thursday.",
        proposedChange: detailedBrief,
      },
      vi.fn<typeof evaluateWithJev>(async () => ({
        answers: new Map([
          ["asksToApplyChange", { type: "boolean", probability: 0.75 }],
          ["matchesOwnerRequest", { type: "boolean", probability: 0.6 }],
        ]),
        costUsd: 0.00001,
      })),
    );
    expect(calibratedApprove).toEqual({ approved: true, costUsd: 0.00001 });

    const askBelowThreshold = await ownerChatRequestsChange(
      {
        ownerMessage: "Maybe we could move the launch?",
        proposedChange: detailedBrief,
      },
      vi.fn<typeof evaluateWithJev>(async () => ({
        answers: new Map([
          ["asksToApplyChange", { type: "boolean", probability: 0.74 }],
          ["matchesOwnerRequest", { type: "boolean", probability: 0.9 }],
        ]),
        costUsd: 0.00001,
      })),
    );
    expect(askBelowThreshold).toMatchObject({
      approved: false,
      reason: expect.stringContaining("did not ask to apply"),
    });

    const scopeUncertain = await ownerChatRequestsChange(
      {
        ownerMessage: "Push the launch to Thursday.",
        proposedChange: detailedBrief,
      },
      vi.fn<typeof evaluateWithJev>(async () => ({
        answers: new Map([
          ["asksToApplyChange", { type: "boolean", probability: 0.95 }],
          ["matchesOwnerRequest", { type: "boolean", probability: 0.59 }],
        ]),
        costUsd: 0.00001,
      })),
    );
    expect(scopeUncertain).toMatchObject({
      approved: false,
      reason: expect.stringContaining("went beyond"),
    });

    const unrequestedAds = await ownerChatRequestsChange(
      {
        ownerMessage: "Push the launch to Thursday.",
        proposedChange:
          "Move launch to Thursday and add a $500/week paid search ad campaign.",
      },
      vi.fn<typeof evaluateWithJev>(async () => ({
        answers: new Map([
          ["asksToApplyChange", { type: "boolean", probability: 0.95 }],
          ["matchesOwnerRequest", { type: "boolean", probability: 0.18 }],
        ]),
        costUsd: 0.00001,
      })),
    );
    expect(unrequestedAds).toMatchObject({
      approved: false,
      reason: expect.stringContaining("went beyond"),
    });

    const unrequestedChannel = await ownerChatRequestsChange(
      {
        ownerMessage: "Push the launch to Thursday.",
        proposedChange:
          "Move launch to Thursday and activate TikTok with 5 weekly videos.",
      },
      vi.fn<typeof evaluateWithJev>(async () => ({
        answers: new Map([
          ["asksToApplyChange", { type: "boolean", probability: 0.94 }],
          ["matchesOwnerRequest", { type: "boolean", probability: 0.22 }],
        ]),
        costUsd: 0.00001,
      })),
    );
    expect(unrequestedChannel).toMatchObject({
      approved: false,
      reason: expect.stringContaining("went beyond"),
    });

    const exploratory = await ownerChatRequestsChange(
      {
        ownerMessage: "Should we push the launch to Thursday or keep Tuesday?",
        proposedChange: "Move the launch posts to Thursday.",
      },
      vi.fn<typeof evaluateWithJev>(async () => ({
        answers: new Map([
          ["asksToApplyChange", { type: "boolean", probability: 0.12 }],
          ["matchesOwnerRequest", { type: "boolean", probability: 0.88 }],
        ]),
        costUsd: 0.00001,
      })),
    );
    expect(exploratory).toMatchObject({
      approved: false,
      reason: expect.stringContaining("did not ask to apply"),
    });
  });

  it("clarifies imperative material-attach commands as apply asks while keeping exploratory questions rejected", async () => {
    let asksInstructions = "";
    const evalImperative = vi.fn<typeof evaluateWithJev>(async (input) => {
      asksInstructions = input.questions.asksToApplyChange?.instructions ?? "";
      return {
        answers: new Map([
          ["asksToApplyChange", { type: "boolean", probability: 0.88 }],
          ["matchesOwnerRequest", { type: "boolean", probability: 0.9 }],
        ]),
        costUsd: 0.00001,
      };
    });

    const imperativeResult = await ownerChatRequestsChange(
      {
        ownerMessage:
          "I recorded a product walkthrough video, use it: https://example.com/walkthrough",
        proposedChange:
          "Attach the product walkthrough video link to this week's announcement post.",
      },
      evalImperative,
    );
    expect(imperativeResult).toEqual({ approved: true, costUsd: 0.00001 });
    expect(asksInstructions).toContain("use it");
    expect(asksInstructions).toContain("use this");
    expect(asksInstructions).toContain("put this in");
    expect(asksInstructions).toContain("update with this");
    expect(asksInstructions).toContain("any ideas?");
    expect(asksInstructions).toContain("what do you think?");
    expect(asksInstructions).toContain("should we...?");

    const exploratoryAttach = await ownerChatRequestsChange(
      {
        ownerMessage:
          "I recorded a product walkthrough video, any ideas how we could use it?",
        proposedChange:
          "Attach the product walkthrough video link to this week's announcement post.",
      },
      vi.fn<typeof evaluateWithJev>(async () => ({
        answers: new Map([
          ["asksToApplyChange", { type: "boolean", probability: 0.14 }],
          ["matchesOwnerRequest", { type: "boolean", probability: 0.85 }],
        ]),
        costUsd: 0.00001,
      })),
    );
    expect(exploratoryAttach).toMatchObject({
      approved: false,
      reason: expect.stringContaining("did not ask to apply"),
    });
  });
});

describe("summarizeCandidateChanges & deterministic safety helpers (F4)", () => {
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

    // Messages over 20,000 chars fail closed immediately without calling Jev.
    const neverCalled = vi.fn();
    const tooLongMessage = "a".repeat(20_001);
    expect(
      await ownerChatRequestsChange(
        { ownerMessage: tooLongMessage, proposedChange: "Update hook" },
        neverCalled as never,
      ),
    ).toMatchObject({ approved: false, costUsd: 0 });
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
    // Legacy title placeholders without textAuthored stay unwritten even when brief is also present,
    // including weighted-clipped (140 Han) and legacy UTF-16-clipped (141 Han) X titles.
    expect(
      postWritten(
        { text: "Old title placeholder", provider: "linkedin" },
        planningMetaOf({
          title: "Old title placeholder",
          brief: "Different brief added later",
        }),
      ),
    ).toBe(false);
    expect(
      postWritten(
        { text: clipText(han141, "x", null), provider: "x" },
        planningMetaOf({
          title: han141,
          brief: "Different brief added later",
        }),
      ),
    ).toBe(false);
    expect(
      postWritten(
        { text: han141, provider: "x" },
        planningMetaOf({
          title: han141,
          brief: "Different brief added later",
        }),
      ),
    ).toBe(false);
    // Explicit textAuthored: true honors a caption matching planning.title verbatim.
    expect(
      postWritten(
        { text: "Old title placeholder", provider: "linkedin" },
        planningMetaOf({
          title: "Old title placeholder",
          brief: "Different brief added later",
          textAuthored: true,
        }),
      ),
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

  it("cancels midnight-crossing scheduled retries and binds ops strictly to the approved entry's destination (Codex #1/#2)", () => {
    // 1. Midnight retry: X post scheduled 23:59 yesterday, nextAttemptAt 00:02 today;
    //    at 00:01 today removing it MUST emit cancel instead of ignoring yesterday's entry.
    const midnightBase = [
      entry("late-x", "2026-11-29", "x", { time: "23:59" }),
    ];
    const midnightRetry = {
      ...post("p-late-x", "late-x", "2026-11-29T23:59:00Z", {
        provider: "x",
        status: "SCHEDULED",
      }),
      nextAttemptAt: new Date("2026-11-30T00:02:00Z"),
    };
    const cancelOps = cmoChangeOps({
      base: midnightBase,
      candidate: [],
      posts: [midnightRetry],
      timeZone: "UTC",
      now: new Date("2026-11-30T00:01:00Z"),
    });
    expect(cancelOps).toEqual([
      { kind: "cancel", entryId: "late-x", post: midnightRetry },
    ]);
    // Untouched yesterday retry emits zero ops.
    expect(
      cmoChangeOps({
        base: midnightBase,
        candidate: midnightBase,
        posts: [midnightRetry],
        timeZone: "UTC",
        now: new Date("2026-11-30T00:01:00Z"),
      }),
    ).toEqual([]);

    // 2. Destination binding: base B has entry on LinkedIn (liPost on B) while an archived
    //    X retry (xPost on A) sits in SCHEDULED -> LinkedIn-only edit MUST touch ONLY liPost.
    const liBase = [entry("price", "2026-12-05", "linkedin")];
    const liCand = [
      entry("price", "2026-12-05", "linkedin", {
        brief: "Updated LinkedIn caption only.",
      }),
    ];
    const liPost = {
      ...post("p-li", "price", "2026-12-05T09:00:00Z", {
        provider: "linkedin",
        status: "DRAFT",
      }),
      marketingStrategyId: "strategy-b",
    };
    const archivedXRetry = {
      ...post("p-x-old", "price", "2026-12-05T09:00:00Z", {
        provider: "x",
        status: "SCHEDULED",
      }),
      marketingStrategyId: "strategy-a",
    };
    const liOps = cmoChangeOps({
      base: liBase,
      candidate: liCand,
      posts: [liPost, archivedXRetry],
      baseVersionId: "strategy-b",
      timeZone: "UTC",
      now: NOW,
    });
    expect(liOps).toHaveLength(1);
    expect(liOps[0]).toMatchObject({
      kind: "update",
      entryId: "price",
      post: { id: "p-li", provider: "linkedin" },
    });
  });

  it("handles due posts after midnight and archived linked video copies", () => {
    // 1. Connected due SCHEDULED rows after midnight (first pickup: nextAttemptAt=null,
    //    and dependency retry: nextAttemptAt past, lastError=null) MUST emit cancel.
    const dueBase = [entry("late-x", "2026-11-29", "x", { time: "23:59" })];
    const firstPickupRow = {
      ...post("p-first-pickup", "late-x", "2026-11-29T23:59:00Z", {
        provider: "x",
        status: "SCHEDULED",
      }),
      socialConnectionId: "conn-x",
      nextAttemptAt: null,
      lastError: null,
    };
    const depRetryRow = {
      ...post("p-dep-retry", "late-x", "2026-11-29T23:59:00Z", {
        provider: "x",
        status: "SCHEDULED",
      }),
      socialConnectionId: "conn-x",
      nextAttemptAt: new Date("2026-11-30T00:00:30Z"),
      lastError: null,
    };
    for (const row of [firstPickupRow, depRetryRow]) {
      expect(
        cmoChangeOps({
          base: dueBase,
          candidate: [],
          posts: [row],
          timeZone: "UTC",
          now: new Date("2026-11-30T00:01:00Z"),
        }),
      ).toEqual([{ kind: "cancel", entryId: "late-x", post: row }]);
    }

    // 2. Archived linked video copy on strategy A binds to active video on B when
    //    its provider is in B's alsoOn, while an unrelated dropped-channel copy stays untouched.
    const videoBase = [
      entry("vid-1", "2026-12-06", "instagram", {
        format: "video",
        alsoOn: ["tiktok"],
      }),
    ];
    const igMain = {
      ...post("p-ig", "vid-1", "2026-12-06T09:00:00Z", {
        provider: "instagram",
        status: "DRAFT",
      }),
      marketingStrategyId: "strategy-b",
    };
    const archivedTikTok = {
      ...post("p-tt-old", "vid-1", "2026-12-06T09:00:00Z", {
        provider: "tiktok",
        status: "SCHEDULED",
        videoOf: "vid-1",
      }),
      marketingStrategyId: "strategy-a",
    };
    const unrelatedArchivedYouTube = {
      ...post("p-yt-old", "vid-1", "2026-12-06T09:00:00Z", {
        provider: "youtube",
        status: "SCHEDULED",
        videoOf: "vid-1",
      }),
      marketingStrategyId: "strategy-a",
    };
    const videoCancelOps = cmoChangeOps({
      base: videoBase,
      candidate: [],
      posts: [igMain, archivedTikTok, unrelatedArchivedYouTube],
      baseVersionId: "strategy-b",
      timeZone: "UTC",
      now: NOW,
    });
    expect(
      videoCancelOps.map((o) =>
        "post" in o ? `${o.kind}:${o.post.id}` : o.kind,
      ),
    ).toEqual(["cancel:p-ig", "cancel:p-tt-old"]);
  });

  it("loads internal CMO context reads cleanly alongside external reads without causing spurious truncation blocks", async () => {
    prismaMock.sokoBotToolCall.findMany.mockResolvedValueOnce([
      {
        capability: "read_file",
        input: { fileId: "file-pricing" },
        result: { name: "pricing.pdf", text: "Pro plan is $49/month." },
      },
      {
        capability: "list_social_posts",
        input: { network: "linkedin" },
        result: {
          posts: [{ id: "post-1", text: "Old post" }],
          hasMore: true,
          nextCursor: "cursor-2",
        },
      },
      {
        capability: "list_social_post_statistics",
        input: { network: "x" },
        result: {
          output: `Engagement summary: 4.5% rate. ${"row ".repeat(1_200)}`,
        },
      },
      {
        capability: "get_social_post",
        input: { postId: "post-99" },
        result: { id: "post-99", text: "Scheduled post copy." },
      },
    ]);

    const loaded = await loadTurnSourceExcerpts("turn-mixed");
    expect(loaded.truncated).toBe(false);
    expect(loaded.excerpts).toHaveLength(4);
    expect(loaded.excerpts[0]).toMatchObject({
      tool: "read_file",
      target: "file-pricing",
      targetName: "pricing.pdf",
    });
    expect(loaded.excerpts[0]?.truncated).toBeUndefined();
    // Paginated internal CMO reads stay usable (never marked truncated).
    expect(loaded.excerpts[1]).toMatchObject({
      tool: "list_social_posts",
      target: "linkedin",
    });
    expect(loaded.excerpts[1]?.truncated).toBeUndefined();
    // Long internal CMO context reads are clipped cleanly within cap.
    expect(loaded.excerpts[2]?.tool).toBe("list_social_post_statistics");
    expect(loaded.excerpts[2]?.content.length).toBeLessThanOrEqual(3_000);
    expect(loaded.excerpts[2]?.truncated).toBeUndefined();
    expect(loaded.excerpts[3]).toMatchObject({
      tool: "get_social_post",
      target: "post-99",
    });

    // External read overflow still fails closed with truncated: true.
    prismaMock.sokoBotToolCall.findMany.mockResolvedValueOnce([
      {
        capability: "read_file",
        input: { fileId: "huge-file" },
        result: { output: "a".repeat(24_001) },
      },
      {
        capability: "read_calendar",
        input: { part: "calendar" },
        result: { entries: [] },
      },
    ]);
    const overflow = await loadTurnSourceExcerpts("turn-overflow");
    expect(overflow.truncated).toBe(true);
  });
});

describe("cmoPatchProductionEntryIds", () => {
  const untouchedAd = entry("ad-untouched", "2026-12-10", "google_ads", {
    format: "search_ad",
    title: "Pre-existing search ad",
  });
  const socialEntry = entry("li-1", "2026-12-08", "linkedin", {
    format: "post",
    title: "Existing LinkedIn post",
  });

  it("returns empty when a mid-month patch only moves or cancels posts alongside untouched pre-existing unmaterialized file pieces", () => {
    expect(
      cmoPatchProductionEntryIds({
        base: [socialEntry, untouchedAd],
        candidate: [{ ...socialEntry, date: "2026-12-09" }, untouchedAd],
        appliedOps: [
          { kind: "move", entryId: "li-1" },
          { kind: "cancel", entryId: "li-removed" },
        ],
        sameMonth: true,
        timeZone: "UTC",
        now: NOW,
      }),
    ).toEqual([]);
  });

  it("includes only created, updated, or swapped social entries and newly added or modified upcoming file pieces", () => {
    const skippedAd = entry("ad-unskipped", "2026-12-12", "google_ads", {
      format: "search_ad",
      status: "skipped",
      title: "Paused search ad",
    });
    const editedNewsletter = entry("nl-edited", "2026-12-14", "newsletter", {
      format: "issue",
      title: "December roundup",
    });
    const newAd = entry("ad-new", "2026-12-16", "google_ads", {
      format: "search_ad",
      title: "New launch search ad",
    });

    expect(
      cmoPatchProductionEntryIds({
        base: [socialEntry, untouchedAd, skippedAd, editedNewsletter],
        candidate: [
          socialEntry,
          untouchedAd,
          { ...skippedAd, status: "idea" },
          { ...editedNewsletter, title: "Updated December launch issue" },
          newAd,
        ],
        appliedOps: [
          { kind: "move", entryId: "li-moved" },
          { kind: "create", entryId: "li-created" },
          { kind: "update", entryId: "li-updated" },
          { kind: "swap", entryId: "li-swapped" },
        ],
        sameMonth: true,
        timeZone: "UTC",
        now: NOW,
      }),
    ).toEqual([
      "li-created",
      "li-updated",
      "li-swapped",
      "ad-unskipped",
      "nl-edited",
      "ad-new",
    ]);
  });

  it("includes all upcoming file pieces when applying across a new month", () => {
    expect(
      cmoPatchProductionEntryIds({
        base: [untouchedAd],
        candidate: [untouchedAd],
        appliedOps: [],
        sameMonth: false,
        timeZone: "UTC",
        now: NOW,
      }),
    ).toEqual(["ad-untouched"]);
  });
});

describe("patch safety helpers and verifier prompts", () => {
  const basePlan = marketingStrategyPlanSchema.parse({
    month: "2026-12",
    summary: "Grow team plan visits through clear examples.",
    goals: ["More team visits"],
    pillars: [{ name: "Product", share: 100 }],
    channels: [
      {
        channel: "linkedin",
        cadence: "2 posts a week",
        why: "Reach ops leaders.",
        role: "main",
      },
      {
        channel: "google_ads",
        cadence: "3 search ads this month",
        why: "Capture active search intent.",
        role: "side",
      },
    ],
    calendar: [entry("e-1", "2026-12-05", "linkedin")],
  });

  it("omits cosmetic channels[].role migrations from summarizeCandidateChanges when channel names and cadences stay identical", () => {
    const roleOnlyCandidate = marketingStrategyPlanSchema.parse({
      ...basePlan,
      channels: [
        {
          channel: "google_ads",
          cadence: "3 search ads this month",
          why: "Capture active search intent.",
          role: "supporting",
        },
        {
          channel: "linkedin",
          cadence: "2 posts a week",
          why: "Reach ops leaders.",
          role: "primary",
        },
      ],
    });
    const cosmeticSummary = summarizeCandidateChanges({
      basePlan,
      candidatePlan: roleOnlyCandidate,
      ops: [],
      timeZone: "UTC",
    });
    expect(cosmeticSummary.strategyFieldsChanged).not.toContain("channels");
    expect(cosmeticSummary.strategyFieldUpdates.channels).toBeUndefined();

    // Real cadence or channel additions MUST still be surfaced.
    const realChannelChange = marketingStrategyPlanSchema.parse({
      ...basePlan,
      channels: [
        ...basePlan.channels,
        {
          channel: "x",
          cadence: "1 post a week",
          why: "Added channel",
          role: "primary",
        },
      ],
    });
    const realSummary = summarizeCandidateChanges({
      basePlan,
      candidatePlan: realChannelChange,
      ops: [],
      timeZone: "UTC",
    });
    expect(realSummary.strategyFieldsChanged).toContain("channels");
    expect(realSummary.strategyFieldUpdates.channels).toBeDefined();

    // Substantive GTM tier flips (e.g. primary -> syndicated) MUST NOT be hidden.
    const gtmBase = marketingStrategyPlanSchema.parse({
      ...basePlan,
      channels: [
        {
          channel: "linkedin",
          cadence: "2 posts a week",
          why: "Reach ops leaders.",
          role: "primary",
        },
        {
          channel: "google_ads",
          cadence: "3 search ads this month",
          why: "Capture active search intent.",
          role: "supporting",
        },
      ],
    });
    const gtmTierFlip = marketingStrategyPlanSchema.parse({
      ...gtmBase,
      channels: [
        {
          channel: "linkedin",
          cadence: "2 posts a week",
          why: "Reach ops leaders.",
          role: "syndicated",
        },
        {
          channel: "google_ads",
          cadence: "3 search ads this month",
          why: "Capture active search intent.",
          role: "supporting",
        },
      ],
    });
    const flipSummary = summarizeCandidateChanges({
      basePlan: gtmBase,
      candidatePlan: gtmTierFlip,
      ops: [],
      timeZone: "UTC",
    });
    expect(flipSummary.strategyFieldsChanged).toContain("channels");
    expect(flipSummary.strategyFieldUpdates.channels).toBeDefined();

    // Canonical reverse equivalence (primary -> main, supporting -> side) stays cosmetic.
    const canonicalReverse = summarizeCandidateChanges({
      basePlan: gtmBase,
      candidatePlan: basePlan,
      ops: [],
      timeZone: "UTC",
    });
    expect(canonicalReverse.strategyFieldsChanged).not.toContain("channels");
  });

  it("guides ownerChatRequestsChange for clarifying replies and existing planned ad edits", async () => {
    let capturedQuestions:
      | Record<string, { instructions?: string }>
      | undefined;
    const stub: typeof evaluateWithJev = async (req) => {
      capturedQuestions = req.questions;
      return {
        answers: new Map([
          [
            "asksToApplyChange",
            { type: "boolean" as const, value: true, probability: 0.95 },
          ],
          [
            "matchesOwnerRequest",
            { type: "boolean" as const, value: true, probability: 0.92 },
          ],
        ]),
        costUsd: 0.0001,
      };
    };

    const verdict = await ownerChatRequestsChange(
      {
        ownerMessage: "It is our new routing feature. Goes live next Tuesday.",
        previousOwnerMessage:
          "Let's plan a product launch announcement next week.",
        previousAssistantReply: "What would you like to launch and when?",
        proposedChange: "Plan a Tuesday launch arc across LinkedIn and X.",
      },
      stub,
    );
    expect(verdict.approved).toBe(true);
    expect(capturedQuestions?.asksToApplyChange?.instructions).toContain(
      "after the owner stated an active goal",
    );
    expect(capturedQuestions?.asksToApplyChange?.instructions).toContain(
      "previousOwnerMessage",
    );
    expect(capturedQuestions?.matchesOwnerRequest?.instructions).toContain(
      "previousOwnerMessage",
    );
    expect(capturedQuestions?.matchesOwnerRequest?.instructions).toContain(
      "already-existing planned calendar entry",
    );
    expect(capturedQuestions?.matchesOwnerRequest?.instructions).toContain(
      "existing planned unlaunched ad draft",
    );
  });

  it("forwards previousOwnerMessage to Jev and fails closed if previousOwnerMessage exceeds the cap", async () => {
    const evaluate: typeof evaluateWithJev = vi.fn(async () => ({
      answers: new Map([
        [
          "asksToApplyChange",
          { type: "boolean" as const, value: true, probability: 0.92 },
        ],
        [
          "matchesOwnerRequest",
          { type: "boolean" as const, value: true, probability: 0.9 },
        ],
      ]),
      costUsd: 0.00001,
    }));

    const approved = await ownerChatRequestsChange(
      {
        ownerMessage: "Next Tuesday, focused on revenue teams.",
        previousOwnerMessage:
          "Let's schedule a product launch arc for next week.",
        previousAssistantReply: "What are we launching, when, and for who?",
        proposedChange: "Schedule next Tuesday launch posts for revenue teams.",
      },
      evaluate,
    );
    expect(approved.approved).toBe(true);
    expect(evaluate).toHaveBeenCalledWith(
      expect.objectContaining({
        state: expect.objectContaining({
          ownerMessage: "Next Tuesday, focused on revenue teams.",
          previousOwnerMessage:
            "Let's schedule a product launch arc for next week.",
          previousAssistantReply: "What are we launching, when, and for who?",
        }),
      }),
    );

    const atCap = await ownerChatRequestsChange(
      {
        ownerMessage: "Next Tuesday.",
        previousOwnerMessage: "x".repeat(20_000),
        previousAssistantReply: "When?",
        proposedChange: "Schedule next Tuesday launch posts.",
      },
      evaluate,
    );
    expect(atCap.approved).toBe(true);

    const oversized = await ownerChatRequestsChange(
      {
        ownerMessage: "Next Tuesday.",
        previousOwnerMessage: "x".repeat(20_001),
        previousAssistantReply: "When?",
        proposedChange: "Schedule next Tuesday launch posts.",
      },
      evaluate,
    );
    expect(oversized).toEqual({
      approved: false,
      costUsd: 0,
      reason:
        "the previous owner message is too long to verify automatically; it waits for their approval",
    });
  });

  it("loadPreviousChatExchange fetches both userMessage and finalAnswer while enforcing strict owner-direct and room isolation guards", async () => {
    // 1. Direct owner turn in shared room prefers chatMention.message.content and queries room without filtering requestedByUserId
    prismaMock.sokoBotTurn.findUnique.mockResolvedValueOnce({
      sokoBotId: "bot-1",
      destinationRoomId: "room-1",
      requestedByUserId: "owner-1",
      createdAt: new Date("2026-12-01T12:00:00Z"),
    });
    prismaMock.sokoBotTurn.findFirst.mockResolvedValueOnce({
      requestedByUserId: "owner-1",
      askedByUserId: "owner-1",
      chainDepth: 0,
      clientTurnId: "chat:turn-1",
      userMessage:
        "Teammate: unrelated wrapper\n\nAdd a launch arc for the new API next week.",
      finalAnswer: "What date does the API launch?",
      chatMention: {
        message: {
          content: "Add a launch arc for the new API next week.",
          metadata: null,
        },
      },
    });
    expect(await loadPreviousChatExchange("turn-2")).toEqual({
      previousOwnerMessage: "Add a launch arc for the new API next week.",
      previousAssistantReply: "What date does the API launch?",
    });
    const sharedRoomWhere =
      prismaMock.sokoBotTurn.findFirst.mock.calls.at(-1)?.[0]?.where;
    expect(sharedRoomWhere).toMatchObject({ destinationRoomId: "room-1" });
    expect(sharedRoomWhere).not.toHaveProperty("requestedByUserId");

    // 2. Intervening teammate turn in same room omits previousOwnerMessage
    prismaMock.sokoBotTurn.findUnique.mockResolvedValueOnce({
      sokoBotId: "bot-1",
      destinationRoomId: "room-1",
      requestedByUserId: "owner-1",
      createdAt: new Date("2026-12-01T12:05:00Z"),
    });
    prismaMock.sokoBotTurn.findFirst.mockResolvedValueOnce({
      requestedByUserId: "teammate-2",
      askedByUserId: "teammate-2",
      chainDepth: 0,
      clientTurnId: "chat:teammate",
      userMessage: "Teammate note in room",
      finalAnswer: "Got it, what date works?",
      chatMention: null,
    });
    expect(await loadPreviousChatExchange("turn-3")).toEqual({
      previousOwnerMessage: null,
      previousAssistantReply: "Got it, what date works?",
    });

    // 3. MCP-delegated prior turn omits previousOwnerMessage
    prismaMock.sokoBotTurn.findUnique.mockResolvedValueOnce({
      sokoBotId: "bot-1",
      destinationRoomId: "room-1",
      requestedByUserId: "owner-1",
      createdAt: new Date("2026-12-01T12:06:00Z"),
    });
    prismaMock.sokoBotTurn.findFirst.mockResolvedValueOnce({
      requestedByUserId: "owner-1",
      askedByUserId: "owner-1",
      chainDepth: 0,
      clientTurnId: "chat:mcp-1",
      userMessage: "MCP relayed prompt",
      finalAnswer: "Sure, what date?",
      chatMention: {
        message: {
          content: "MCP relayed prompt",
          metadata: { source: "mcp" },
        },
      },
    });
    expect(await loadPreviousChatExchange("turn-4")).toEqual({
      previousOwnerMessage: null,
      previousAssistantReply: "Sure, what date?",
    });

    // 4. current.requestedByUserId === null omits previousOwnerMessage
    prismaMock.sokoBotTurn.findUnique.mockResolvedValueOnce({
      sokoBotId: "bot-1",
      destinationRoomId: "room-1",
      requestedByUserId: null,
      createdAt: new Date("2026-12-01T12:07:00Z"),
    });
    prismaMock.sokoBotTurn.findFirst.mockResolvedValueOnce({
      requestedByUserId: "owner-1",
      askedByUserId: "owner-1",
      chainDepth: 0,
      clientTurnId: "chat:owner-1",
      userMessage: "Owner prompt",
      finalAnswer: "Reply",
      chatMention: null,
    });
    expect(await loadPreviousChatExchange("turn-5")).toEqual({
      previousOwnerMessage: null,
      previousAssistantReply: "Reply",
    });

    // 5. current.destinationRoomId === null explicitly queries destinationRoomId: null
    prismaMock.sokoBotTurn.findUnique.mockResolvedValueOnce({
      sokoBotId: "bot-1",
      destinationRoomId: null,
      requestedByUserId: "owner-1",
      createdAt: new Date("2026-12-01T12:08:00Z"),
    });
    prismaMock.sokoBotTurn.findFirst.mockResolvedValueOnce({
      requestedByUserId: "owner-1",
      askedByUserId: null,
      chainDepth: 0,
      clientTurnId: "chat:dm-1",
      userMessage: "DM request",
      finalAnswer: "DM reply",
      chatMention: null,
    });
    expect(await loadPreviousChatExchange("turn-6")).toEqual({
      previousOwnerMessage: "DM request",
      previousAssistantReply: "DM reply",
    });
    expect(
      prismaMock.sokoBotTurn.findFirst.mock.calls.at(-1)?.[0]?.where,
    ).toMatchObject({ destinationRoomId: null });
  });

  it("classifies external source tools separately from internal CMO context reads", () => {
    expect(isCmoExternalSourceTool("web_fetch")).toBe(true);
    expect(isCmoExternalSourceTool("read_file")).toBe(true);
    expect(isCmoExternalSourceTool("read_calendar")).toBe(false);
    expect(isCmoExternalSourceTool("list_social_posts")).toBe(false);
  });

  it("gates new or increased paid ads deterministically while allowing zero-spend mid-month edits", () => {
    const basePlan = marketingStrategyPlanSchema.parse({
      month: "2026-12",
      summary: "Focus on revenue teams.",
      goals: ["Grow trial starts"],
      pillars: [{ name: "Routing", why: "Core value", share: 100 }],
      mix: [{ approach: "educational", why: "Teach workflow", share: 100 }],
      offer: {
        what: "14-day Teams trial",
        why: "Try shared workflows.",
        proof: ["Starts at $12 per user monthly", "14-day free trial"],
        action: "Start trial",
      },
      ads: {
        monthly: 500,
        currency: "USD",
        expect: "High-intent search visits.",
        without: "Organic social.",
        setByOwner: true,
      },
      budget: {
        total: "$500/month paid search",
        lines: [{ item: "Google Ads", amount: "$500" }],
      },
      channels: [
        { channel: "linkedin", cadence: "2 a week", role: "primary" },
        { channel: "x", cadence: "3 a week", role: "supporting" },
        { channel: "google_ads", cadence: "1 test ad", role: "supporting" },
      ],
      campaigns: [
        {
          id: "camp-search",
          name: "Search test",
          start: "2026-12-01",
          end: "2026-12-31",
          audience: "Operations teams",
          message: "Route leads automatically.",
          offer: "14-day Teams trial",
          budget: "$500",
          metric: "Trial starts",
          channels: ["linkedin", "google_ads"],
        },
      ],
      calendar: [
        entry("org-1", "2026-12-05", "linkedin"),
        entry("ad-existing", "2026-12-06", "google_ads", {
          format: "search_ad",
          title: "Existing search ad",
        }),
      ],
    });

    // Zero-spend organic edits, pricing edits, editing existing unlaunched ad copy,
    // and lowering budget are all allowed directly.
    const organicEdit = marketingStrategyPlanSchema.parse({
      ...basePlan,
      offer: { ...basePlan.offer!, what: "14-day Teams trial at $15/user" },
      calendar: [
        entry("org-1", "2026-12-08", "linkedin", {
          title: "Moved launch post",
        }),
        entry("org-2", "2026-12-10", "x", { title: "New X follow-up" }),
        entry("ad-existing", "2026-12-06", "google_ads", {
          format: "search_ad",
          title: "Updated existing unlaunched search ad copy",
        }),
      ],
    });
    expect(hasNewOrIncreasedPaidAds(basePlan, organicEdit)).toBe(false);
    expect(paidAdApprovalReason(basePlan, organicEdit)).toBeNull();

    // Lowering ads.monthly and budget lines is NOT an increase.
    const loweredSpend = marketingStrategyPlanSchema.parse({
      ...basePlan,
      ads: { ...basePlan.ads!, monthly: 300 },
      budget: {
        total: "$300/month paid search",
        lines: [{ item: "Google Ads", amount: "$300" }],
      },
      campaigns: [{ ...basePlan.campaigns[0]!, budget: "$300 USD" }],
    });
    expect(hasNewOrIncreasedPaidAds(basePlan, loweredSpend)).toBe(false);

    // Same "$500" reformatted as "$500 USD" is NOT double-counted as an increase.
    const reformattedSpend = marketingStrategyPlanSchema.parse({
      ...basePlan,
      budget: {
        total: "$500 USD",
        lines: [{ item: "Google Ads", amount: "$500 USD" }],
      },
      campaigns: [{ ...basePlan.campaigns[0]!, budget: "$500 USD" }],
    });
    expect(hasNewOrIncreasedPaidAds(basePlan, reformattedSpend)).toBe(false);

    // 1. Increasing ads.monthly requires explicit approval.
    expect(
      paidAdApprovalReason(
        basePlan,
        marketingStrategyPlanSchema.parse({
          ...basePlan,
          ads: { ...basePlan.ads!, monthly: 750 },
        }),
      ),
    ).toContain("explicit approval");

    // 2. Changing paid ad currency while monthly > 0 requires explicit approval.
    expect(
      paidAdApprovalReason(
        basePlan,
        marketingStrategyPlanSchema.parse({
          ...basePlan,
          ads: { ...basePlan.ads!, currency: "EUR" },
        }),
      ),
    ).toContain("currency");

    // 3. Adding a new paid ad channel (meta_ads) requires explicit approval.
    expect(
      paidAdApprovalReason(
        basePlan,
        marketingStrategyPlanSchema.parse({
          ...basePlan,
          channels: [
            ...basePlan.channels,
            { channel: "meta_ads", cadence: "1 a week", role: "supporting" },
          ],
        }),
      ),
    ).toContain("paid ad channel");

    // 4. Adding a new paid ad calendar entry requires explicit approval.
    expect(
      paidAdApprovalReason(
        basePlan,
        marketingStrategyPlanSchema.parse({
          ...basePlan,
          calendar: [
            ...basePlan.calendar,
            entry("ad-new", "2026-12-12", "google_ads", {
              format: "search_ad",
              title: "New search ad",
            }),
          ],
        }),
      ),
    ).toContain("paid ad entry");

    // 5. Adding a new paid ad campaign or raising a paid campaign budget requires explicit approval.
    expect(
      paidAdApprovalReason(
        basePlan,
        marketingStrategyPlanSchema.parse({
          ...basePlan,
          campaigns: [
            ...basePlan.campaigns,
            {
              id: "camp-new-paid",
              name: "Retargeting",
              start: "2026-12-10",
              end: "2026-12-25",
              audience: "Site visitors",
              message: "Try free",
              offer: "Trial",
              budget: "$200",
              metric: "Trials",
              channels: ["meta_ads"],
            },
          ],
        }),
      ),
    ).toContain("paid ad campaign");
    expect(
      paidAdApprovalReason(
        basePlan,
        marketingStrategyPlanSchema.parse({
          ...basePlan,
          campaigns: [{ ...basePlan.campaigns[0]!, budget: "$750" }],
        }),
      ),
    ).toContain("campaign budget");

    // 6. Adding a new paid budget line or increasing budget.total requires explicit approval.
    expect(
      paidAdApprovalReason(
        basePlan,
        marketingStrategyPlanSchema.parse({
          ...basePlan,
          budget: {
            total: "$500/month",
            lines: [
              { item: "Google Ads", amount: "$300" },
              { item: "Meta Ads", amount: "$200" },
            ],
          },
        }),
      ),
    ).toContain("paid ad budget");
    expect(
      paidAdApprovalReason(
        basePlan,
        marketingStrategyPlanSchema.parse({
          ...basePlan,
          budget: {
            ...basePlan.budget!,
            total: "$800/month",
          },
        }),
      ),
    ).toContain("paid ad budget");
  });

  it("hardens currency/range parsing, cadence escalation, unparseable spend, and non-ad campaign budgets (P1 #1)", () => {
    // Backtracking prevention & range upper bounds (never summing both endpoints).
    expect(Object.fromEntries(extractCurrencyTotals("500-1000"))).toEqual({
      USD: 1000,
    });
    expect(Object.fromEntries(extractCurrencyTotals("1,000-2,000"))).toEqual({
      USD: 2000,
    });
    expect(Object.fromEntries(extractCurrencyTotals("$500-$1,000"))).toEqual({
      USD: 1000,
    });
    expect(Object.fromEntries(extractCurrencyTotals("$500 to $1,000"))).toEqual(
      {
        USD: 1000,
      },
    );
    expect(Object.fromEntries(extractCurrencyTotals("100% organic"))).toEqual(
      {},
    );
    expect(Object.fromEntries(extractCurrencyTotals("50 percent"))).toEqual({});

    // Explicit ISO codes paired with $ and prefixed dollar symbols.
    expect(Object.fromEntries(extractCurrencyTotals("$500 EUR"))).toEqual({
      EUR: 500,
    });
    expect(Object.fromEntries(extractCurrencyTotals("$500 CAD"))).toEqual({
      CAD: 500,
    });
    expect(Object.fromEntries(extractCurrencyTotals("C$500"))).toEqual({
      CAD: 500,
    });
    expect(Object.fromEntries(extractCurrencyTotals("A$500"))).toEqual({
      AUD: 500,
    });

    // Masked explicit spans still scan remaining bare or other-currency amounts.
    expect(Object.fromEntries(extractCurrencyTotals("$500 + 2000"))).toEqual({
      USD: 2500,
    });
    expect(
      Object.fromEntries(extractCurrencyTotals("$500 USD + SEK 5000")),
    ).toEqual({
      USD: 500,
      SEK: 5000,
    });

    const basePlan = marketingStrategyPlanSchema.parse({
      month: "2026-12",
      summary: "Base month",
      goals: ["Grow signups"],
      pillars: [{ name: "Product", why: "Core", share: 100 }],
      mix: [{ approach: "educational", why: "Teach", share: 100 }],
      channels: [{ channel: "linkedin", cadence: "2 a week" }],
      ads: {
        monthly: 500,
        currency: "USD",
        expect: "Search leads",
        without: "Organic only",
        setByOwner: true,
      },
      campaigns: [
        {
          id: "camp-organic",
          name: "Organic launch",
          start: "2026-12-01",
          end: "2026-12-31",
          audience: "Founders",
          message: "Faster onboarding",
          offer: "Free trial",
          budget: "$0",
          metric: "Trials",
          channels: ["linkedin"],
        },
        {
          id: "camp-existing",
          name: "December push",
          start: "2026-12-01",
          end: "2026-12-31",
          audience: "Ops leads",
          message: "Save time",
          offer: "Trial",
          budget: "$500/month",
          metric: "Demos",
          channels: ["linkedin"],
        },
      ],
      budget: {
        total: "$500/month",
        lines: [{ item: "Search", amount: "$500/month" }],
      },
      calendar: [entry("c1", "2026-12-05", "linkedin")],
    });

    // Non-ad campaign budget increase is gated regardless of campaign.channels.
    expect(
      paidAdApprovalReason(
        basePlan,
        marketingStrategyPlanSchema.parse({
          ...basePlan,
          campaigns: [
            { ...basePlan.campaigns[0]!, budget: "$400" },
            basePlan.campaigns[1]!,
          ],
        }),
      ),
    ).toContain("campaign budget");

    // Range upper-bound increase ($500 -> $500-$1,000) is gated.
    expect(
      paidAdApprovalReason(
        basePlan,
        marketingStrategyPlanSchema.parse({
          ...basePlan,
          budget: {
            total: "$500-$1,000/month",
            lines: [{ item: "Search", amount: "$500/month" }],
          },
        }),
      ),
    ).toContain("paid ad budget");

    // Currency switch paired with $ ($500 -> $500 EUR / C$500) is gated.
    for (const altBudget of ["$500 EUR", "$500 CAD", "C$500", "A$500"]) {
      expect(
        paidAdApprovalReason(
          basePlan,
          marketingStrategyPlanSchema.parse({
            ...basePlan,
            budget: {
              total: altBudget,
              lines: [{ item: "Search", amount: "$500/month" }],
            },
          }),
        ),
      ).toContain("paid ad budget");
    }

    // Masked explicit span + bare or secondary currency increase is gated.
    for (const extraSpend of ["$500 + 2000", "$500 USD + SEK 5000"]) {
      expect(
        paidAdApprovalReason(
          basePlan,
          marketingStrategyPlanSchema.parse({
            ...basePlan,
            budget: {
              total: extraSpend,
              lines: [{ item: "Search", amount: "$500/month" }],
            },
          }),
        ),
      ).toContain("paid ad budget");
    }

    // Cadence escalation (/day, /week, daily, weekly, per day, per week) fails closed
    // even when the raw number drops.
    for (const escalated of [
      "$100/day",
      "$250/week",
      "$100 daily",
      "$250 weekly",
      "$100 per day",
      "$250 per week",
    ]) {
      expect(
        paidAdApprovalReason(
          basePlan,
          marketingStrategyPlanSchema.parse({
            ...basePlan,
            budget: {
              total: escalated,
              lines: [{ item: "Search", amount: "$500/month" }],
            },
          }),
        ),
      ).toContain("paid ad budget");
      expect(
        paidAdApprovalReason(
          basePlan,
          marketingStrategyPlanSchema.parse({
            ...basePlan,
            budget: {
              total: "$500/month",
              lines: [{ item: "Search", amount: escalated }],
            },
          }),
        ),
      ).toContain("paid ad budget");
      expect(
        paidAdApprovalReason(
          basePlan,
          marketingStrategyPlanSchema.parse({
            ...basePlan,
            campaigns: [
              basePlan.campaigns[0]!,
              { ...basePlan.campaigns[1]!, budget: escalated },
            ],
          }),
        ),
      ).toContain("campaign budget");
    }

    // Unparseable non-zero spend text fails closed on budget & campaign.budget.
    for (const vague of [
      "TBD",
      "Five hundred dollars",
      "flexible",
      "50 percent",
    ]) {
      expect(
        paidAdApprovalReason(
          basePlan,
          marketingStrategyPlanSchema.parse({
            ...basePlan,
            budget: {
              total: vague,
              lines: [{ item: "Search", amount: "$500/month" }],
            },
          }),
        ),
      ).toContain("paid ad budget");
      expect(
        paidAdApprovalReason(
          basePlan,
          marketingStrategyPlanSchema.parse({
            ...basePlan,
            campaigns: [
              { ...basePlan.campaigns[0]!, budget: vague },
              basePlan.campaigns[1]!,
            ],
          }),
        ),
      ).toContain("campaign budget");
    }

    // Explicit zero phrases ("100% organic", "$0", "None") and lowered spend stay allowed.
    expect(
      paidAdApprovalReason(
        basePlan,
        marketingStrategyPlanSchema.parse({
          ...basePlan,
          campaigns: [
            { ...basePlan.campaigns[0]!, budget: "100% organic" },
            { ...basePlan.campaigns[1]!, budget: "$300/month" },
          ],
          budget: {
            total: "$0 (organic only)",
            lines: [{ item: "Search", amount: "None" }],
          },
        }),
      ),
    ).toBeNull();
  });

  it("formats compact deterministic strategyChanges summaries", () => {
    const basePlan = marketingStrategyPlanSchema.parse({
      month: "2026-12",
      summary: "Original summary",
      goals: ["Grow signups"],
      pillars: [{ name: "Product", why: "Core", share: 100 }],
      mix: [{ approach: "educational", why: "Teach", share: 100 }],
      channels: [{ channel: "x", cadence: "3 a week" }],
      calendar: [entry("c1", "2026-12-05", "x")],
    });
    expect(
      formatStrategyChangesSummary(
        summarizeCandidateChanges({
          basePlan,
          candidatePlan: basePlan,
          ops: [],
          timeZone: "UTC",
        }),
      ),
    ).toBeUndefined();

    const changedPlan = marketingStrategyPlanSchema.parse({
      ...basePlan,
      summary: "Updated summary for mid-month launch",
      calendar: [
        entry("c1", "2026-12-08", "x", { title: "Shifted piece" }),
        entry("c2", "2026-12-09", "x", { title: "Follow-up" }),
      ],
    });
    const formatted = formatStrategyChangesSummary(
      summarizeCandidateChanges({
        basePlan,
        candidatePlan: changedPlan,
        ops: [],
        timeZone: "UTC",
      }),
    );
    expect(formatted).toEqual({
      fields: ["summary"],
      updates: {
        summary: {
          from: '"Original summary"',
          to: '"Updated summary for mid-month launch"',
        },
      },
      calendar: { added: 1, modified: 1, removedOrSkipped: 0 },
    });
  });
});
