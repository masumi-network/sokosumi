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
}));

vi.mock("@/lib/db/prisma", () => ({ default: prismaMock }));

const {
  buildPersistedBaseContext,
  cmoApplyReceipt,
  cmoChangeOps,
  cmoPatchProductionEntryIds,
  hasSourceResultTruncation,
  isCmoExternalSourceTool,
  loadTurnSourceExcerpts,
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

  it("keeps candidate authorization strict without loosening ungrounded facts or relative dates", async () => {
    const evaluate = vi.fn(
      async (_input: {
        questions: { candidateMatchesOwnerRequest: { instructions: string } };
      }) => ({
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
      }),
    );
    const basePlan = marketingStrategyPlanSchema.parse({
      month: "2026-12",
      summary: "The month",
      goals: ["More trials"],
      pillars: [{ name: "Product", share: 100, why: "Show the product" }],
      mix: [{ approach: "educational", share: 100, why: "Teach" }],
      channels: [{ channel: "linkedin", cadence: "2 a week" }],
      contentLanguage: "English",
      calendar: [entry("e-1", "2026-12-09", "linkedin")],
    });
    const candidatePlan = marketingStrategyPlanSchema.parse({
      ...basePlan,
      calendar: [
        {
          ...entry("e-1", "2026-12-09", "linkedin"),
          visual: "Uploaded launch photo",
        },
      ],
    });
    const candidateSummary = summarizeCandidateChanges({
      basePlan,
      candidatePlan,
      ops: [],
      timeZone: "UTC",
    });
    const result = await ownerChatAuthorizesCandidate(
      {
        ownerMessage: "Use our uploaded launch photo in the Dec 9 post.",
        candidateSummary,
      },
      evaluate as never,
    );
    expect(result).toEqual({ approved: true, costUsd: 0.00001 });
    const instructions =
      evaluate.mock.calls[0]?.[0]?.questions.candidateMatchesOwnerRequest
        .instructions;
    expect(instructions).toBeDefined();
    expect(instructions).not.toContain("using facts from a file or URL");
    expect(instructions).not.toContain("resolving relative dates");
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
        currentDate: "2026-11-29 (Sunday)",
        timeZone: "America/Los_Angeles",
        candidateSummary: summary,
      },
      inspectEval as never,
    );
    expect(result.approved).toBe(true);
    expect(capturedState).toMatchObject({
      sourceExcerpts,
      currentDate: "2026-11-29 (Sunday)",
      timeZone: "America/Los_Angeles",
    });
    expect(matchInstructions).toContain("sourceExcerpts");
    expect(matchInstructions).toContain("cancels, removes, or skips");
    expect(matchInstructions).toContain(
      "changes channel cadences the owner did not ask to change",
    );
    expect(matchInstructions).toContain("currentDate and timeZone");
    expect(matchInstructions).toContain("off-topic");
    expect(matchInstructions).not.toContain(
      "the source contents are not pasted",
    );
    expect(groundInstructions).toContain("sourceExcerpts");
    expect(groundInstructions).toContain(
      "contradicts ownerMessage or sourceExcerpts",
    );
    expect(groundInstructions).toContain("is absent, marked truncated: true");
    expect(groundInstructions).toContain(
      "unrelated truncated or paginated source",
    );
    expect(groundInstructions).toContain(
      "Ignore old replaced values before '->' or in 'from'",
    );
    expect(matchInstructions).toContain(
      "Default to yes whenever candidateSummary",
    );
    expect(matchInstructions).toContain(
      "shifting or adding pre-launch teaser/launch-day/follow-up posts",
    );
    expect(matchInstructions).toContain(
      "updating channel cadences/splits and replacing or materializing drafts on the target channel",
    );
    expect(matchInstructions).toContain(
      "adds unrequested paid ads, budget, or new channels",
    );

    // Terse owner message with structured launch-sequence candidate diff:
    // approves at calibrated 0.60 threshold, fails closed at 0.59 / 0.35 / Jev outage.
    const launchBase = marketingStrategyPlanSchema.parse({
      ...basePlan,
      calendar: [
        entry("e-teaser", "2026-12-01", "linkedin"),
        entry("e-launch", "2026-12-02", "x"),
        entry("e-followup", "2026-12-03", "linkedin"),
      ],
    });
    const launchCandidate = marketingStrategyPlanSchema.parse({
      ...basePlan,
      calendar: [
        entry("e-teaser", "2026-12-02", "linkedin"),
        entry("e-launch", "2026-12-03", "x"),
        entry("e-followup", "2026-12-05", "linkedin"),
      ],
      changes: ["Shifted launch sequence around Thursday 2026-12-03"],
    });
    const launchOps = cmoChangeOps({
      base: launchBase.calendar,
      candidate: launchCandidate.calendar,
      posts: [
        post("p-t", "e-teaser", "2026-12-01T09:00:00Z", {
          provider: "linkedin",
        }),
        post("p-l", "e-launch", "2026-12-02T09:00:00Z", { provider: "x" }),
        post("p-f", "e-followup", "2026-12-03T09:00:00Z", {
          provider: "linkedin",
        }),
      ],
      timeZone: "UTC",
      now: new Date("2026-11-30T12:00:00Z"),
    });
    const launchSummary = summarizeCandidateChanges({
      basePlan: launchBase,
      candidatePlan: launchCandidate,
      ops: launchOps,
      timeZone: "UTC",
    });
    const launchApproved = await ownerChatAuthorizesCandidate(
      {
        ownerMessage: "Push the launch to Thursday.",
        currentDate: "2026-12-01 (Tuesday)",
        timeZone: "UTC",
        candidateSummary: launchSummary,
      },
      vi.fn<typeof evaluateWithJev>(async () => ({
        answers: new Map([
          [
            "candidateMatchesOwnerRequest",
            { type: "boolean", probability: 0.65 },
          ],
          ["candidateFactsGrounded", { type: "boolean", probability: 0.68 }],
        ]),
        costUsd: 0.00001,
      })),
    );
    expect(launchApproved).toEqual({ approved: true, costUsd: 0.00001 });

    const launchBorderlineRejected = await ownerChatAuthorizesCandidate(
      {
        ownerMessage: "Push the launch to Thursday.",
        currentDate: "2026-12-01 (Tuesday)",
        timeZone: "UTC",
        candidateSummary: launchSummary,
      },
      vi.fn<typeof evaluateWithJev>(async () => ({
        answers: new Map([
          [
            "candidateMatchesOwnerRequest",
            { type: "boolean", probability: 0.59 },
          ],
          ["candidateFactsGrounded", { type: "boolean", probability: 0.96 }],
        ]),
        costUsd: 0.00001,
      })),
    );
    expect(launchBorderlineRejected).toMatchObject({
      approved: false,
      reason: expect.stringContaining("beyond what the owner asked"),
    });

    const launchGroundBorderlineRejected = await ownerChatAuthorizesCandidate(
      {
        ownerMessage: "Push the launch to Thursday.",
        currentDate: "2026-12-01 (Tuesday)",
        timeZone: "UTC",
        candidateSummary: launchSummary,
      },
      vi.fn<typeof evaluateWithJev>(async () => ({
        answers: new Map([
          [
            "candidateMatchesOwnerRequest",
            { type: "boolean", probability: 0.92 },
          ],
          ["candidateFactsGrounded", { type: "boolean", probability: 0.59 }],
        ]),
        costUsd: 0.00001,
      })),
    );
    expect(launchGroundBorderlineRejected).toMatchObject({
      approved: false,
      reason: expect.stringContaining("facts or prices"),
    });

    const launchScopeRejected = await ownerChatAuthorizesCandidate(
      {
        ownerMessage: "Push the launch to Thursday.",
        currentDate: "2026-12-01 (Tuesday)",
        timeZone: "UTC",
        candidateSummary: launchSummary,
      },
      vi.fn<typeof evaluateWithJev>(async () => ({
        answers: new Map([
          [
            "candidateMatchesOwnerRequest",
            { type: "boolean", probability: 0.35 },
          ],
          ["candidateFactsGrounded", { type: "boolean", probability: 0.96 }],
        ]),
        costUsd: 0.00001,
      })),
    );
    expect(launchScopeRejected).toMatchObject({
      approved: false,
      reason: expect.stringContaining("beyond what the owner asked"),
    });

    const launchJevFailure = await ownerChatAuthorizesCandidate(
      {
        ownerMessage: "Push the launch to Thursday.",
        currentDate: "2026-12-01 (Tuesday)",
        timeZone: "UTC",
        candidateSummary: launchSummary,
      },
      vi.fn<typeof evaluateWithJev>(async () => {
        throw new Error("jev unavailable");
      }),
    );
    expect(launchJevFailure).toMatchObject({ approved: false, costUsd: 0 });

    // An unrelated paginated source (e.g. read_chat hasMore: true) does NOT veto
    // an owner-supplied fact before calling Jev; per-source `truncated: true` is forwarded.
    const paginatedChatEval = vi.fn(
      async (input: { state: Record<string, unknown> }) => {
        capturedState = input.state;
        return {
          answers: new Map([
            [
              "candidateMatchesOwnerRequest",
              { type: "boolean" as const, probability: 0.94 },
            ],
            [
              "candidateFactsGrounded",
              { type: "boolean" as const, probability: 0.96 },
            ],
          ]),
          costUsd: 0.00001,
        };
      },
    );
    const paginatedResult = await ownerChatAuthorizesCandidate(
      {
        ownerMessage: "Change our Starter plan price to $19/month.",
        sourceExcerpts: [
          {
            tool: "read_chat",
            target: "room-1",
            content: JSON.stringify({ hasMore: true, messages: [] }),
            truncated: true,
          },
        ],
        sourceExcerptsTruncated: false,
        candidateSummary: summary,
      },
      paginatedChatEval as never,
    );
    expect(paginatedResult).toEqual({ approved: true, costUsd: 0.00001 });
    expect(paginatedChatEval).toHaveBeenCalledTimes(1);
    expect(capturedState).toMatchObject({
      sourceExcerpts: [
        expect.objectContaining({ tool: "read_chat", truncated: true }),
      ],
    });
    expect(
      (capturedState?.sourceExcerpts as Array<Record<string, unknown>>)?.[0],
    ).not.toHaveProperty("content");

    // Deterministic Codex #5 grounding guard: clipped price sheet (visible $99 retail,
    // missing wholesale) MUST be rejected BEFORE trusting positive stub scores (even 0.99/0.99),
    // both for ungrounded figures ($99) and for non-numeric claims against a clipped file.
    const positiveStub = vi.fn(async () => ({
      answers: new Map([
        [
          "candidateMatchesOwnerRequest",
          { type: "boolean" as const, probability: 0.99 },
        ],
        [
          "candidateFactsGrounded",
          { type: "boolean" as const, probability: 0.99 },
        ],
      ]),
      costUsd: 0.00001,
    }));
    const wholesale99Plan = marketingStrategyPlanSchema.parse({
      ...basePlan,
      summary: "Wholesale price: $99/month",
    });
    const wholesale99Summary = summarizeCandidateChanges({
      basePlan,
      candidatePlan: wholesale99Plan,
      ops: [],
      timeZone: "UTC",
    });
    const clippedPriceSheetResult = await ownerChatAuthorizesCandidate(
      {
        ownerMessage:
          "Update our wholesale price from the attached price sheet.",
        sourceExcerpts: [
          {
            tool: "read_file",
            target: "price-sheet-2026",
            content: "Retail price: $99/month. ...",
            truncated: true,
          },
        ],
        sourceExcerptsTruncated: false,
        candidateSummary: wholesale99Summary,
      },
      positiveStub as never,
    );
    expect(clippedPriceSheetResult).toMatchObject({
      approved: false,
      costUsd: 0,
      reason: expect.stringContaining("facts or prices"),
    });
    expect(positiveStub).not.toHaveBeenCalled();

    // Even without saying "file" or "sheet" in ownerMessage, a clipped read_file still
    // strips its content so $99 is absent from trusted complete receipts and rejected.
    const vagueClippedResult = await ownerChatAuthorizesCandidate(
      {
        ownerMessage: "Update our wholesale price.",
        sourceExcerpts: [
          {
            tool: "read_file",
            target: "price-sheet-2026",
            content: "Retail price: $99/month. ...",
            truncated: true,
          },
        ],
        sourceExcerptsTruncated: false,
        candidateSummary: wholesale99Summary,
      },
      positiveStub as never,
    );
    expect(vagueClippedResult).toMatchObject({ approved: false, costUsd: 0 });
    expect(positiveStub).not.toHaveBeenCalled();

    // Non-numeric claim against a clipped referenced file is also rejected before Jev.
    const nonNumericPlan = marketingStrategyPlanSchema.parse({
      ...basePlan,
      summary: "Lifetime free replacement guarantee.",
    });
    const nonNumericSummary = summarizeCandidateChanges({
      basePlan,
      candidatePlan: nonNumericPlan,
      ops: [],
      timeZone: "UTC",
    });
    const clippedPolicyResult = await ownerChatAuthorizesCandidate(
      {
        ownerMessage: "Update our return guarantee from handbook.md.",
        sourceExcerpts: [
          {
            tool: "read_file",
            target: "handbook.md",
            content: "Standard shipping is 5 business days...",
            truncated: true,
          },
        ],
        candidateSummary: nonNumericSummary,
      },
      positiveStub as never,
    );
    expect(clippedPolicyResult).toMatchObject({ approved: false, costUsd: 0 });
    expect(positiveStub).not.toHaveBeenCalled();

    // Complete price sheet containing $19 wholesale DOES pass through to Jev and approve.
    const wholesale19Plan = marketingStrategyPlanSchema.parse({
      ...basePlan,
      summary: "Wholesale price: $19/month",
    });
    const wholesale19Summary = summarizeCandidateChanges({
      basePlan,
      candidatePlan: wholesale19Plan,
      ops: [],
      timeZone: "UTC",
    });
    const completeSheetResult = await ownerChatAuthorizesCandidate(
      {
        ownerMessage:
          "Update our wholesale price from the attached price sheet.",
        sourceExcerpts: [
          {
            tool: "read_file",
            target: "price-sheet-2026",
            content: "Retail price: $99/month. Wholesale price: $19/month.",
          },
        ],
        candidateSummary: wholesale19Summary,
      },
      positiveStub as never,
    );
    expect(completeSheetResult).toEqual({ approved: true, costUsd: 0.00001 });
    expect(positiveStub).toHaveBeenCalledTimes(1);

    // Owner directly supplying $19/month alongside an unrelated paginated read_chat still approves.
    const directOwnerResult = await ownerChatAuthorizesCandidate(
      {
        ownerMessage: "Set our Starter plan price to $19/month.",
        sourceExcerpts: [
          {
            tool: "read_chat",
            target: "room-31",
            content: JSON.stringify({ hasMore: true, messages: [] }),
            truncated: true,
          },
        ],
        candidateSummary: wholesale19Summary,
      },
      positiveStub as never,
    );
    expect(directOwnerResult).toEqual({ approved: true, costUsd: 0.00001 });
    expect(positiveStub).toHaveBeenCalledTimes(2);

    // Codex #3a: Arithmetic cue ("10% discount") MUST NOT exempt arbitrary ungrounded
    // prices like $999 from a $19 sheet under 0.99 stub scores; exact derived $17.10 DOES pass!
    const wholesale999Summary = summarizeCandidateChanges({
      basePlan,
      candidatePlan: marketingStrategyPlanSchema.parse({
        ...basePlan,
        summary: "Wholesale price: $999/month",
      }),
      ops: [],
      timeZone: "UTC",
    });
    const fakeDiscountResult = await ownerChatAuthorizesCandidate(
      {
        ownerMessage:
          "Use the wholesale price from price-list.pdf with a 10% discount.",
        sourceExcerpts: [
          {
            tool: "read_file",
            target: "price-list.pdf",
            content: "Wholesale price: $19/month.",
          },
        ],
        candidateSummary: wholesale999Summary,
      },
      positiveStub as never,
    );
    expect(fakeDiscountResult).toMatchObject({ approved: false, costUsd: 0 });
    expect(positiveStub).toHaveBeenCalledTimes(2);

    const exactDiscountSummary = summarizeCandidateChanges({
      basePlan,
      candidatePlan: marketingStrategyPlanSchema.parse({
        ...basePlan,
        summary: "Wholesale price: $17.10/month",
      }),
      ops: [],
      timeZone: "UTC",
    });
    const exactDiscountResult = await ownerChatAuthorizesCandidate(
      {
        ownerMessage:
          "Use the wholesale price from price-list.pdf with a 10% discount.",
        sourceExcerpts: [
          {
            tool: "read_file",
            target: "price-list.pdf",
            content: "Wholesale price: $19/month.",
          },
        ],
        candidateSummary: exactDiscountSummary,
      },
      positiveStub as never,
    );
    expect(exactDiscountResult).toEqual({ approved: true, costUsd: 0.00001 });
    expect(positiveStub).toHaveBeenCalledTimes(3);

    // Codex #3b: Bare "Page 49" MUST NOT ground currency "$49" under 0.99 stub scores.
    const price49Summary = summarizeCandidateChanges({
      basePlan,
      candidatePlan: marketingStrategyPlanSchema.parse({
        ...basePlan,
        summary: "Wholesale price: $49/month",
      }),
      ops: [],
      timeZone: "UTC",
    });
    const page49Result = await ownerChatAuthorizesCandidate(
      {
        ownerMessage: "Update our wholesale price from price-list.pdf.",
        sourceExcerpts: [
          {
            tool: "read_file",
            target: "price-list.pdf",
            content: "Page 49. Wholesale price is pending.",
          },
        ],
        candidateSummary: price49Summary,
      },
      positiveStub as never,
    );
    expect(page49Result).toMatchObject({ approved: false, costUsd: 0 });
    expect(positiveStub).toHaveBeenCalledTimes(3);

    // Codex #4a: Complete named price-list.pdf ($19) + unrelated clipped archive-notes.pdf
    // MUST allow the matching $19 change through to the verifier.
    const namedCompletePlusClippedOther = await ownerChatAuthorizesCandidate(
      {
        ownerMessage: "Use price-list.pdf to update our wholesale price.",
        sourceExcerpts: [
          {
            tool: "read_file",
            target: "price-list.pdf",
            content: "Wholesale price: $19/month.",
          },
          {
            tool: "read_file",
            target: "archive-notes.pdf",
            content: "Old meeting notes...",
            truncated: true,
          },
        ],
        candidateSummary: wholesale19Summary,
      },
      positiveStub as never,
    );
    expect(namedCompletePlusClippedOther).toEqual({
      approved: true,
      costUsd: 0.00001,
    });
    expect(positiveStub).toHaveBeenCalledTimes(4);

    // Codex #4b: Direct owner-supplied price ("Set the newsletter price to $19")
    // alongside an unrelated clipped read_email MUST pass through to the verifier.
    const newsletterDirectWithClippedEmail = await ownerChatAuthorizesCandidate(
      {
        ownerMessage: "Set the newsletter price to $19.",
        sourceExcerpts: [
          {
            tool: "read_email",
            target: "email-inbox-42",
            content: "Previous thread...",
            truncated: true,
          },
        ],
        candidateSummary: wholesale19Summary,
      },
      positiveStub as never,
    );
    expect(newsletterDirectWithClippedEmail).toEqual({
      approved: true,
      costUsd: 0.00001,
    });
    expect(positiveStub).toHaveBeenCalledTimes(5);

    // Explicitly naming a clipped file STILL blocks even if another unrelated file was complete.
    const namedClippedAlongsideOtherComplete =
      await ownerChatAuthorizesCandidate(
        {
          ownerMessage: "Update our return guarantee from handbook.md.",
          sourceExcerpts: [
            {
              tool: "read_file",
              target: "other.md",
              content: "Unrelated complete doc.",
            },
            {
              tool: "read_file",
              target: "handbook.md",
              content: "Standard shipping is 5 days...",
              truncated: true,
            },
          ],
          candidateSummary: nonNumericSummary,
        },
        positiveStub as never,
      );
    expect(namedClippedAlongsideOtherComplete).toMatchObject({
      approved: false,
      costUsd: 0,
    });
    expect(positiveStub).toHaveBeenCalledTimes(5);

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

  it("enforces discount direction/exact-cent rounding, scopes named-source evidence, and matches file names + full URLs (Codex #3/#4/#5)", async () => {
    const positiveStub = vi.fn(async () => ({
      answers: new Map([
        [
          "candidateMatchesOwnerRequest",
          { type: "boolean" as const, probability: 0.99 },
        ],
        [
          "candidateFactsGrounded",
          { type: "boolean" as const, probability: 0.99 },
        ],
      ]),
      costUsd: 0.00001,
    }));
    const mkPriceSummary = (brief: string) =>
      summarizeCandidateChanges({
        basePlan: marketingStrategyPlanSchema.parse({
          month: "2026-12",
          summary: "Grow signups.",
          goals: ["Signups"],
          channels: [{ channel: "x", cadence: "1 a week" }],
          pillars: [{ name: "Proof", why: "Trust", share: 100 }],
          calendar: [entry("price", "2026-12-05", "x")],
        }),
        candidatePlan: marketingStrategyPlanSchema.parse({
          month: "2026-12",
          summary: "Grow signups.",
          goals: ["Signups"],
          channels: [{ channel: "x", cadence: "1 a week" }],
          pillars: [{ name: "Proof", why: "Trust", share: 100 }],
          calendar: [entry("price", "2026-12-05", "x", { brief })],
        }),
        ops: [],
        timeZone: "UTC",
      });

    // Codex #3: $19 + "10% discount" accepts $17.10, rejects $20.90 (markup!), rejects $17/$18 (unrequested rounding).
    const priceSheet = [
      {
        tool: "read_file",
        target: "file-price-1",
        targetName: "price-list.pdf",
        content: "Wholesale price: $19/month.",
      },
    ];
    expect(
      (
        await ownerChatAuthorizesCandidate(
          {
            ownerMessage:
              "Apply a 10% discount to the wholesale price from price-list.pdf.",
            sourceExcerpts: priceSheet,
            candidateSummary: mkPriceSummary("Wholesale price: $20.90/month."),
          },
          positiveStub as never,
        )
      ).approved,
    ).toBe(false);
    expect(
      (
        await ownerChatAuthorizesCandidate(
          {
            ownerMessage:
              "Apply a 10% discount to the wholesale price from price-list.pdf.",
            sourceExcerpts: priceSheet,
            candidateSummary: mkPriceSummary("Wholesale price: $17/month."),
          },
          positiveStub as never,
        )
      ).approved,
    ).toBe(false);
    expect(
      (
        await ownerChatAuthorizesCandidate(
          {
            ownerMessage:
              "Add a post announcing a 10% discount on the wholesale price from price-list.pdf.",
            sourceExcerpts: priceSheet,
            candidateSummary: mkPriceSummary("Wholesale price: $20.90/month."),
          },
          positiveStub as never,
        )
      ).approved,
    ).toBe(false);
    expect(
      (
        await ownerChatAuthorizesCandidate(
          {
            ownerMessage:
              "Apply a 10% discount to the wholesale price from price-list.pdf.",
            sourceExcerpts: priceSheet,
            candidateSummary: mkPriceSummary("Wholesale price: $17.10/month."),
          },
          positiveStub as never,
        )
      ).approved,
    ).toBe(true);
    // Explicit nearest-dollar rounding allows $17 (not $18).
    expect(
      (
        await ownerChatAuthorizesCandidate(
          {
            ownerMessage:
              "Apply a 10% discount to the wholesale price from price-list.pdf, rounded to the nearest whole dollar.",
            sourceExcerpts: priceSheet,
            candidateSummary: mkPriceSummary("Wholesale price: $17/month."),
          },
          positiveStub as never,
        )
      ).approved,
    ).toBe(true);
    expect(
      (
        await ownerChatAuthorizesCandidate(
          {
            ownerMessage:
              "Apply a 10% discount to the wholesale price from price-list.pdf, rounded to the nearest whole dollar.",
            sourceExcerpts: priceSheet,
            candidateSummary: mkPriceSummary("Wholesale price: $18/month."),
          },
          positiveStub as never,
        )
      ).approved,
    ).toBe(false);
    // Markup allows $20.90 and rejects $17.10; ambiguous "adjust by 10%" rejects both.
    expect(
      (
        await ownerChatAuthorizesCandidate(
          {
            ownerMessage:
              "Apply a 10% markup to the wholesale price from price-list.pdf.",
            sourceExcerpts: priceSheet,
            candidateSummary: mkPriceSummary("Wholesale price: $20.90/month."),
          },
          positiveStub as never,
        )
      ).approved,
    ).toBe(true);
    expect(
      (
        await ownerChatAuthorizesCandidate(
          {
            ownerMessage:
              "Apply a 10% markup to the wholesale price from price-list.pdf.",
            sourceExcerpts: priceSheet,
            candidateSummary: mkPriceSummary("Wholesale price: $17.10/month."),
          },
          positiveStub as never,
        )
      ).approved,
    ).toBe(false);
    expect(
      (
        await ownerChatAuthorizesCandidate(
          {
            ownerMessage:
              "Adjust the wholesale price from price-list.pdf by 10%.",
            sourceExcerpts: priceSheet,
            candidateSummary: mkPriceSummary("Wholesale price: $17.10/month."),
          },
          positiveStub as never,
        )
      ).approved,
    ).toBe(false);

    // Codex #4: Named price-list.pdf says wholesale is pending; separate complete shipping.pdf lists $49 fee -> MUST reject $49 wholesale.
    expect(
      (
        await ownerChatAuthorizesCandidate(
          {
            ownerMessage: "Update our wholesale price from price-list.pdf.",
            sourceExcerpts: [
              {
                tool: "read_file",
                target: "file-price-1",
                targetName: "price-list.pdf",
                content: "Wholesale price is pending.",
              },
              {
                tool: "read_file",
                target: "file-ship-2",
                targetName: "shipping.pdf",
                content: "Shipping fee: $49.",
              },
            ],
            candidateSummary: mkPriceSummary("Wholesale price: $49/month."),
          },
          positiveStub as never,
        )
      ).approved,
    ).toBe(false);

    // Codex #5a: Clipped handbook.md (opaque fileId + targetName) MUST fail closed even when an unrelated complete file exists.
    const guaranteeSummary = mkPriceSummary("Lifetime return guarantee.");
    expect(
      (
        await ownerChatAuthorizesCandidate(
          {
            ownerMessage: "Update our return guarantee from handbook.md.",
            sourceExcerpts: [
              {
                tool: "read_file",
                target: "file-opaque-hb-1",
                targetName: "handbook.md",
                content: "Return policy intro...",
                truncated: true,
              },
              {
                tool: "read_file",
                target: "file-opaque-faq-2",
                targetName: "faq.md",
                content: "We ship worldwide.",
              },
            ],
            candidateSummary: guaranteeSummary,
          },
          positiveStub as never,
        )
      ).approved,
    ).toBe(false);

    // Codex #5b: Complete /returns page approves 30-day return window even when /news on the same host was clipped.
    const returnsSummary = mkPriceSummary(
      "Backed by our 30-day return window.",
    );
    expect(
      (
        await ownerChatAuthorizesCandidate(
          {
            ownerMessage:
              "Update our post with the 30-day return window from https://example.com/returns.",
            sourceExcerpts: [
              {
                tool: "web_fetch",
                target: "https://example.com/returns",
                content: "Every order includes a 30-day return window.",
              },
              {
                tool: "web_fetch",
                target: "https://example.com/news",
                content: "Latest news...",
                truncated: true,
              },
            ],
            candidateSummary: returnsSummary,
          },
          positiveStub as never,
        )
      ).approved,
    ).toBe(true);
    // Reverse: clipped /returns alongside complete /news MUST refuse.
    expect(
      (
        await ownerChatAuthorizesCandidate(
          {
            ownerMessage:
              "Update our post with the return window from https://example.com/returns.",
            sourceExcerpts: [
              {
                tool: "web_fetch",
                target: "https://example.com/returns",
                content: "Return policy intro...",
                truncated: true,
              },
              {
                tool: "web_fetch",
                target: "https://example.com/news",
                content: "Latest company news.",
              },
            ],
            candidateSummary: returnsSummary,
          },
          positiveStub as never,
        )
      ).approved,
    ).toBe(false);
  });

  it("handles due posts after midnight, archived linked video copies, bound discount rates/cent rounding, same-line qualifiers, and exact file/query matching", async () => {
    const positiveStub = vi.fn(async () => ({
      answers: new Map([
        [
          "candidateMatchesOwnerRequest",
          { type: "boolean" as const, probability: 0.99 },
        ],
        [
          "candidateFactsGrounded",
          { type: "boolean" as const, probability: 0.99 },
        ],
      ]),
      costUsd: 0.00001,
    }));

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

    const mkSummary = (brief: string) =>
      summarizeCandidateChanges({
        basePlan: marketingStrategyPlanSchema.parse({
          month: "2026-12",
          summary: "Grow signups.",
          goals: ["Signups"],
          channels: [{ channel: "x", cadence: "1 a week" }],
          pillars: [{ name: "Proof", why: "Trust", share: 100 }],
          calendar: [entry("price", "2026-12-05", "x")],
        }),
        candidatePlan: marketingStrategyPlanSchema.parse({
          month: "2026-12",
          summary: "Grow signups.",
          goals: ["Signups"],
          channels: [{ channel: "x", cadence: "1 a week" }],
          pillars: [{ name: "Proof", why: "Trust", share: 100 }],
          calendar: [entry("price", "2026-12-05", "x", { brief })],
        }),
        ops: [],
        timeZone: "UTC",
      });

    // 3. Bound discount rate: "10% discount" on "$100 + Sales tax 20%" accepts $90,
    //    rejects $80 (source tax rate) and $100 (unapplied discount).
    const taxSheet = [
      {
        tool: "read_file",
        target: "file-tiers",
        targetName: "tiers.pdf",
        content: "Wholesale price: $100. Sales tax 20%.",
      },
    ];
    for (const [brief, expected] of [
      ["Wholesale price: $90.", true],
      ["Wholesale price: was $100, now $90 (10% off).", true],
      ["Wholesale price: $80.", false],
      ["Wholesale price: $100.", false],
    ] as const) {
      expect(
        (
          await ownerChatAuthorizesCandidate(
            {
              ownerMessage:
                "Apply a 10% discount to the wholesale price in tiers.pdf.",
              sourceExcerpts: taxSheet,
              candidateSummary: mkSummary(brief),
            },
            positiveStub as never,
          )
        ).approved,
      ).toBe(expected);
    }

    // 3b. Explicit cent rounding down rejects whole-dollar $17 and accepts $17.10 (and $17.39 on $19.33).
    expect(
      (
        await ownerChatAuthorizesCandidate(
          {
            ownerMessage:
              "Apply a 10% discount to the wholesale price in tiers.pdf. Round down to the nearest cent.",
            sourceExcerpts: [
              {
                tool: "read_file",
                target: "file-tiers",
                targetName: "tiers.pdf",
                content: "Wholesale price: $19.",
              },
            ],
            candidateSummary: mkSummary("Wholesale price: $17."),
          },
          positiveStub as never,
        )
      ).approved,
    ).toBe(false);
    expect(
      (
        await ownerChatAuthorizesCandidate(
          {
            ownerMessage:
              "Apply a 10% discount to the wholesale price in tiers.pdf. Round down to the nearest cent.",
            sourceExcerpts: [
              {
                tool: "read_file",
                target: "file-tiers",
                targetName: "tiers.pdf",
                content: "Wholesale price: $19.33.",
              },
            ],
            candidateSummary: mkSummary("Wholesale price: $17.39."),
          },
          positiveStub as never,
        )
      ).approved,
    ).toBe(true);
    expect(
      (
        await ownerChatAuthorizesCandidate(
          {
            ownerMessage:
              "Apply a 10% discount to the wholesale price in tiers.pdf. Round down to the nearest cent.",
            sourceExcerpts: [
              {
                tool: "read_file",
                target: "file-tiers",
                targetName: "tiers.pdf",
                content: "Wholesale price: $19.33.",
              },
            ],
            candidateSummary: mkSummary("Wholesale price: $17.40."),
          },
          positiveStub as never,
        )
      ).approved,
    ).toBe(false);

    // 4. Same-line conflicting qualifiers + pending status fail closed.
    for (const content of [
      "Wholesale price pending, shipping fee $49.",
      "Wholesale price pending — shipping fee $49.",
      "Wholesale price TBD and shipping fee $49.",
    ]) {
      expect(
        (
          await ownerChatAuthorizesCandidate(
            {
              ownerMessage: "Update the wholesale price from tiers.pdf.",
              sourceExcerpts: [
                {
                  tool: "read_file",
                  target: "file-tiers",
                  targetName: "tiers.pdf",
                  content,
                },
              ],
              candidateSummary: mkSummary("Wholesale price: $49."),
            },
            positiveStub as never,
          )
        ).approved,
      ).toBe(false);
    }

    // 5. Exact filename equality (never suffix-match tiers.pdf <-> member-tiers.pdf)
    //    and normalized URL query equality (?sku=red !== ?sku=blue).
    expect(
      (
        await ownerChatAuthorizesCandidate(
          {
            ownerMessage: "Update the wholesale price from member-tiers.pdf.",
            sourceExcerpts: [
              {
                tool: "read_file",
                target: "file-tiers",
                targetName: "tiers.pdf",
                content: "Wholesale price: $72.",
              },
            ],
            candidateSummary: mkSummary("Wholesale price: $72."),
          },
          positiveStub as never,
        )
      ).approved,
    ).toBe(false);
    expect(
      (
        await ownerChatAuthorizesCandidate(
          {
            ownerMessage:
              "Use the wholesale price in https://catalog.example/prices?sku=blue.",
            sourceExcerpts: [
              {
                tool: "web_fetch",
                target: "https://catalog.example/prices?sku=red",
                content: "Wholesale price: $57.",
              },
            ],
            candidateSummary: mkSummary("Wholesale price: $57."),
          },
          positiveStub as never,
        )
      ).approved,
    ).toBe(false);
    expect(
      (
        await ownerChatAuthorizesCandidate(
          {
            ownerMessage:
              "Use the wholesale price in https://catalog.example/prices?sku=blue&tier=pro.",
            sourceExcerpts: [
              {
                tool: "web_fetch",
                target: "https://catalog.example/prices?tier=pro&sku=blue",
                content: "Wholesale price: $57.",
              },
            ],
            candidateSummary: mkSummary("Wholesale price: $57."),
          },
          positiveStub as never,
        )
      ).approved,
    ).toBe(true);
    // 6. Named-source arithmetic ignores stale chat/owner figures; direct
    //    numeric discounts require the computed price; URL trailing slashes
    //    and repeated query value order are preserved.
    expect(
      (
        await ownerChatAuthorizesCandidate(
          {
            ownerMessage:
              "Apply a 10% discount to the wholesale price in tiers.pdf.",
            previousAssistantReply: "Last month’s wholesale caption used $29.",
            sourceExcerpts: [
              {
                tool: "read_file",
                targetName: "tiers.pdf",
                content: "Wholesale price: $100.",
              },
            ],
            candidateSummary: mkSummary("Wholesale price: $26.10."),
          },
          positiveStub as never,
        )
      ).approved,
    ).toBe(false);
    expect(
      (
        await ownerChatAuthorizesCandidate(
          {
            ownerMessage:
              "Last month we charged $29. Apply a 10% discount to the wholesale price in tiers.pdf.",
            sourceExcerpts: [
              {
                tool: "read_file",
                targetName: "tiers.pdf",
                content: "Wholesale price: $100.",
              },
            ],
            candidateSummary: mkSummary("Wholesale price: $26.10."),
          },
          positiveStub as never,
        )
      ).approved,
    ).toBe(false);
    expect(
      (
        await ownerChatAuthorizesCandidate(
          {
            ownerMessage:
              "Take 10% off $100 and use the final amount in the post.",
            candidateSummary: mkSummary("Weekend price: $100."),
          },
          positiveStub as never,
        )
      ).approved,
    ).toBe(false);
    expect(
      (
        await ownerChatAuthorizesCandidate(
          {
            ownerMessage:
              "Take 10% off $100 and use the final amount in the post.",
            candidateSummary: mkSummary("Weekend price: $90."),
          },
          positiveStub as never,
        )
      ).approved,
    ).toBe(true);
    expect(
      (
        await ownerChatAuthorizesCandidate(
          {
            ownerMessage:
              "Use the wholesale price from https://catalog.example/prices/.",
            sourceExcerpts: [
              {
                tool: "web_fetch",
                target: "https://catalog.example/prices",
                content: "Wholesale price: $71.",
              },
            ],
            candidateSummary: mkSummary("Wholesale price: $71."),
          },
          positiveStub as never,
        )
      ).approved,
    ).toBe(false);
    expect(
      (
        await ownerChatAuthorizesCandidate(
          {
            ownerMessage:
              "Use the wholesale price from https://catalog.example/item?sku=RED&sku=BLUE.",
            sourceExcerpts: [
              {
                tool: "web_fetch",
                target: "https://catalog.example/item?sku=BLUE&sku=RED",
                content: "Wholesale price: $71.",
              },
            ],
            candidateSummary: mkSummary("Wholesale price: $71."),
          },
          positiveStub as never,
        )
      ).approved,
    ).toBe(false);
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

  it("prevents stale figures in internal CMO reads from grounding external-source requests while allowing internal reads without external sources", async () => {
    const positiveStub = vi.fn(async () => ({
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
    const makeSummary = (newLine: string) =>
      summarizeCandidateChanges({
        basePlan,
        candidatePlan: marketingStrategyPlanSchema.parse({
          ...basePlan,
          calendar: [entry("e-1", "2026-12-05", "x", { brief: newLine })],
        }),
        ops: [],
        timeZone: "UTC",
      });

    // External source requested ("the attached price sheet"), but only an old
    // internal social post had $199 — must fail closed (even when owner names "LinkedIn").
    const blocked = await ownerChatAuthorizesCandidate(
      {
        ownerMessage:
          "Update our LinkedIn post using the attached price sheet.",
        sourceExcerpts: [
          {
            tool: "list_social_posts",
            target: "linkedin",
            content: "Old launch copy: $199/month.",
          },
        ],
        candidateSummary: makeSummary("New price: $199/month."),
      },
      positiveStub as never,
    );
    expect(blocked.approved).toBe(false);
    expect(positiveStub).not.toHaveBeenCalled();

    // Named external filename (`tiers.pdf`) unread + internal `list_social_posts(target: "linkedin")`
    // containing stale `$9` must still fail closed (`approved: false`).
    const blockedNamedFile = await ownerChatAuthorizesCandidate(
      {
        ownerMessage: "Update our LinkedIn post using tiers.pdf.",
        sourceExcerpts: [
          {
            tool: "list_social_posts",
            target: "linkedin",
            content: "Old promo price: $9/month.",
          },
        ],
        candidateSummary: makeSummary("Promo price: $9/month."),
      },
      positiveStub as never,
    );
    expect(blockedNamedFile.approved).toBe(false);
    expect(positiveStub).not.toHaveBeenCalled();

    // Truncated attached PDF (`incompleteSources`) + internal `list_social_posts(target: "linkedin")`
    // must stay fail-closed (internal read never clears `hasBlockingIncompleteSource`).
    const blockedTruncatedPdf = await ownerChatAuthorizesCandidate(
      {
        ownerMessage: "Update our LinkedIn post using the attached PDF.",
        sourceExcerpts: [
          {
            tool: "read_file",
            target: "file-pdf-1",
            targetName: "sheet.pdf",
            content: "Partial preview...",
            truncated: true,
          },
          {
            tool: "list_social_posts",
            target: "linkedin",
            content: "Old post copy.",
          },
        ],
        candidateSummary: makeSummary("Updated headline copy."),
      },
      positiveStub as never,
    );
    expect(blockedTruncatedPdf.approved).toBe(false);
    expect(positiveStub).not.toHaveBeenCalled();

    // Pure internal CMO context reads (naming "calendar" / "LinkedIn" without external sources):
    // must NOT falsely match `ownerMatchesSource` or block Brand Brain / strategy / stats figures.
    const allowedBrandBrain = await ownerChatAuthorizesCandidate(
      {
        ownerMessage:
          "Shift next week's calendar and LinkedIn post to focus on our reliability.",
        sourceExcerpts: [
          {
            tool: "read_calendar",
            target: "calendar",
            content: "Entry e-1 on 2026-12-05.",
          },
          {
            tool: "list_social_posts",
            target: "linkedin",
            content: "Prior LinkedIn post copy.",
          },
        ],
        candidateSummary: makeSummary("Backed by 99.9% uptime."),
      },
      positiveStub as never,
    );
    expect(allowedBrandBrain.approved).toBe(true);
    expect(positiveStub).toHaveBeenCalledTimes(1);

    const allowedStats = await ownerChatAuthorizesCandidate(
      {
        ownerMessage: "Update our LinkedIn post with last week metrics.",
        sourceExcerpts: [
          {
            tool: "list_social_posts",
            target: "linkedin",
            content: "Old LinkedIn post.",
          },
          {
            tool: "list_social_post_statistics",
            target: "linkedin",
            content: "Engagement rate jumped to 43% last week.",
          },
        ],
        candidateSummary: makeSummary("Last week hit 43% engagement."),
      },
      positiveStub as never,
    );
    expect(allowedStats.approved).toBe(true);
    expect(positiveStub).toHaveBeenCalledTimes(2);

    const allowedInternalMath = await ownerChatAuthorizesCandidate(
      {
        ownerMessage: "Cut our LinkedIn ad budget by 20%.",
        previousAssistantReply: "Current LinkedIn ad budget is $500/month.",
        sourceExcerpts: [
          {
            tool: "list_social_posts",
            target: "linkedin",
            content: "Prior post.",
          },
          {
            tool: "read_strategy",
            target: "strategy",
            content: "LinkedIn budget: $500/month.",
          },
        ],
        candidateSummary: makeSummary("LinkedIn budget: $400/month."),
      },
      positiveStub as never,
    );
    expect(allowedInternalMath.approved).toBe(true);
    expect(positiveStub).toHaveBeenCalledTimes(3);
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
        previousAssistantReply: "What would you like to launch and when?",
        proposedChange: "Plan a Tuesday launch arc across LinkedIn and X.",
      },
      stub,
    );
    expect(verdict.approved).toBe(true);
    expect(capturedQuestions?.asksToApplyChange?.instructions).toContain(
      "after the owner stated an active goal",
    );
    expect(capturedQuestions?.matchesOwnerRequest?.instructions).toContain(
      "already-existing planned calendar entry",
    );
    expect(capturedQuestions?.matchesOwnerRequest?.instructions).toContain(
      "existing planned unlaunched ad draft",
    );
  });

  it("classifies external source tools separately from internal CMO context reads", () => {
    expect(isCmoExternalSourceTool("web_fetch")).toBe(true);
    expect(isCmoExternalSourceTool("read_file")).toBe(true);
    expect(isCmoExternalSourceTool("read_calendar")).toBe(false);
    expect(isCmoExternalSourceTool("list_social_posts")).toBe(false);
  });

  it("builds bounded persistedBaseContext and passes it to Jev without weakening external-source figure grounding", async () => {
    const basePlan = marketingStrategyPlanSchema.parse({
      month: "2026-12",
      summary: "Focus on revenue teams.",
      goals: ["Grow trial starts"],
      pillars: [{ name: "Routing", why: "Core value", share: 100 }],
      mix: [{ approach: "educational", why: "Teach workflow", share: 100 }],
      offer: {
        what: "14-day OrbitWorks Teams trial",
        why: "Try shared workflows.",
        proof: [
          "Teams starts at $12 per user per month on yearly billing.",
          "14-day free trial included.",
        ],
        action: "Start a 14-day Teams trial",
      },
      ads: {
        monthly: 500,
        currency: "USD",
        expect: "Test high-intent searches.",
        without: "Organic only.",
        setByOwner: false,
      },
      channels: [
        { channel: "linkedin", cadence: "2 a week", role: "primary" },
        { channel: "google_ads", cadence: "1 test ad", role: "supporting" },
      ],
      campaigns: [
        {
          id: "team-routing-trial",
          name: "Route the right meeting",
          start: "2026-11-10",
          end: "2026-12-07",
          audience: "Revenue operations teams",
          message: "Route inbound leads automatically.",
          offer: "14-day OrbitWorks Teams trial",
          budget: "$500 search test",
          metric: "Qualified trial starts",
          channels: ["linkedin", "google_ads"],
        },
      ],
      improvements: [
        {
          area: "landing",
          url: "https://orbitworks.example/teams",
          now: "Broad story",
          idea: "Focus on team routing",
          why: "Higher trial starts",
        },
      ],
      calendar: [entry("c1", "2026-12-02", "linkedin")],
    });

    const persisted = buildPersistedBaseContext({
      basePlan,
      knownBrandUrls: [
        "https://orbitworks.example",
        "https://orbitworks.example/teams",
        "not-a-url",
      ],
      priorPendingDraft: {
        versionId: "ver-pending-1",
        entries: [
          {
            id: "launch-teaser",
            date: "2026-12-07",
            time: "09:00",
            channel: "linkedin",
            format: "post",
            title: "Launch teaser\u0000",
            campaignId: "launch-camp",
            brief: "Tease the Tuesday launch for sales teams.",
          },
        ],
        campaigns: [
          {
            id: "launch-camp",
            name: "Feature launch",
            start: "2026-12-07",
            end: "2026-12-10",
            channels: ["linkedin", "x"],
          },
        ],
      },
    });
    expect(persisted).toBeDefined();
    expect(persisted?.approvedBase?.knownUrls).toEqual([
      "https://orbitworks.example",
      "https://orbitworks.example/teams",
    ]);
    expect(persisted?.approvedBase?.ads).toMatchObject({
      monthly: 500,
      currency: "USD",
    });
    expect(persisted?.priorPendingDraft?.entries[0]?.title).toBe(
      "Launch teaser",
    );
    expect(JSON.stringify(persisted).length).toBeLessThanOrEqual(4_000);

    // Passing persistedBaseContext exposes it in Jev state and updates question guidance.
    let capturedPersisted: unknown;
    let capturedQuestions:
      | Record<string, { instructions?: string }>
      | undefined;
    const stub: typeof evaluateWithJev = async (req) => {
      if (
        typeof req.state === "object" &&
        req.state !== null &&
        "persistedBaseContext" in req.state
      ) {
        capturedPersisted = req.state.persistedBaseContext;
      }
      capturedQuestions = req.questions;
      return {
        answers: new Map([
          [
            "candidateMatchesOwnerRequest",
            { type: "boolean" as const, value: true, probability: 0.91 },
          ],
          [
            "candidateFactsGrounded",
            { type: "boolean" as const, value: true, probability: 0.9 },
          ],
        ]),
        costUsd: 0.0001,
      };
    };

    const allowed = await ownerChatAuthorizesCandidate(
      {
        ownerMessage: "Push the launch to Thursday.",
        previousAssistantReply:
          "Proposed launch teaser Dec 7 and launch Dec 8.",
        persistedBaseContext: persisted,
        candidateSummary: {
          postOps: [],
          calendarChanges: {
            added: [
              'launch-teaser (linkedin/post 2026-12-09 09:00): "Launch teaser"',
            ],
            removedOrSkipped: [],
            modified: [],
          },
          strategyFieldsChanged: ["campaigns"],
          strategyFieldUpdates: {},
          declaredChanges: ["Moved the planned launch to Thursday Dec 10."],
          truncated: false,
        },
      },
      stub,
    );
    expect(allowed.approved).toBe(true);
    expect(capturedPersisted).toEqual(persisted);
    expect(
      capturedQuestions?.candidateMatchesOwnerRequest?.instructions,
    ).toContain("persistedBaseContext.priorPendingDraft");
    expect(capturedQuestions?.candidateFactsGrounded?.instructions).toContain(
      "persistedBaseContext",
    );

    // Deterministic external-source guard STILL rejects ungrounded figures even
    // when an older figure exists inside persistedBaseContext.
    let jevCalledOnUngrounded = false;
    const rejected = await ownerChatAuthorizesCandidate(
      {
        ownerMessage: "Update pricing from https://orbitworks.example/pricing.",
        sourceExcerpts: [
          {
            tool: "web_fetch",
            target: "https://orbitworks.example/pricing",
            content: "Teams: $15 per user per month, billed yearly.",
          },
        ],
        persistedBaseContext: persisted,
        candidateSummary: {
          postOps: [],
          calendarChanges: { added: [], removedOrSkipped: [], modified: [] },
          strategyFieldsChanged: ["offer"],
          strategyFieldUpdates: {
            offer: {
              from: "Teams is $9/user/month.",
              to: "Teams is $12/user/month.",
            },
          },
          declaredChanges: ["Updated Teams price to $12/user/month."],
          newFactualFigures: ["currency:USD:12"],
          truncated: false,
        },
      },
      async () => {
        jevCalledOnUngrounded = true;
        throw new Error("should not reach Jev");
      },
    );
    expect(rejected.approved).toBe(false);
    expect(jevCalledOnUngrounded).toBe(false);
    expect(rejected.reason).toContain(
      "match the owner's request or a complete referenced source",
    );
  });

  it("trims >4,000-char persistedBaseContext progressively while preserving core approvedBase facts and sanitizing direct approvedBase input", async () => {
    const hugePlan = marketingStrategyPlanSchema.parse({
      month: "2026-12",
      summary: "Focus on enterprise revenue teams.",
      goals: ["Grow trial starts"],
      pillars: [{ name: "Routing", why: "Core value", share: 100 }],
      mix: [{ approach: "educational", why: "Teach workflow", share: 100 }],
      offer: {
        what: "OrbitWorks Teams annual plan",
        why: "Shared scheduling workflows.",
        proof: Array.from(
          { length: 3 },
          (_, i) => `Proof point ${i}: ${"P".repeat(130)}`,
        ),
        action: "Book a Teams walkthrough",
      },
      ads: {
        monthly: 1200,
        currency: "USD",
        expect: "High-intent search trials.",
        without: "Organic only.",
        setByOwner: true,
      },
      budget: {
        total: "$1,200/month paid search plus organic",
        lines: Array.from({ length: 6 }, (_, i) => ({
          item: `Line item ${i} ${"I".repeat(70)}`,
          amount: `$${(i + 1) * 100} ${"A".repeat(60)}`,
        })),
      },
      channels: [
        { channel: "linkedin", cadence: "5 a week", role: "primary" },
        { channel: "x", cadence: "14 a week", role: "primary" },
        { channel: "instagram", cadence: "5 a week", role: "supporting" },
        { channel: "facebook", cadence: "5 a week", role: "supporting" },
        { channel: "youtube", cadence: "3 a week", role: "syndicated" },
        { channel: "tiktok", cadence: "7 a week", role: "syndicated" },
        { channel: "google_ads", cadence: "1 test ad", role: "supporting" },
      ],
      campaigns: Array.from({ length: 4 }, (_, i) => ({
        id: `camp-${i}-${"x".repeat(40)}`,
        name: `Campaign ${i} ${"N".repeat(80)}`,
        start: "2026-12-01",
        end: "2026-12-28",
        audience: "Revenue teams",
        message: "Route leads fast.",
        offer: `Offer ${i} ${"O".repeat(100)}`,
        budget: `$${(i + 1) * 200} ${"B".repeat(100)}`,
        metric: "Trials",
        channels: ["linkedin", "x", "instagram", "google_ads"],
      })),
      calendar: [entry("c1", "2026-12-02", "linkedin")],
    });

    const trimmed = buildPersistedBaseContext({
      basePlan: hugePlan,
      knownBrandUrls: Array.from(
        { length: 12 },
        (_, i) => `https://orbitworks.example/pages/${i}/${"u".repeat(180)}`,
      ),
      priorPendingDraft: {
        versionId: "ver-pending-huge",
        entries: Array.from({ length: 10 }, (_, i) => ({
          id: `pending-entry-${i}`,
          date: "2026-12-10",
          time: "09:00",
          channel: "linkedin",
          format: "post",
          title: `Pending title ${i} ${"T".repeat(80)}`,
          campaignId: `camp-${i}`,
          brief: `Pending brief ${i} ${"B".repeat(120)}`,
        })),
      },
    });
    expect(trimmed).toBeDefined();
    expect(JSON.stringify(trimmed).length).toBeLessThanOrEqual(4_000);
    // Core approvedBase facts survive trimming instead of being dropped whole.
    expect(trimmed?.approvedBase?.offer?.what).toBe(
      "OrbitWorks Teams annual plan",
    );
    expect(trimmed?.approvedBase?.offer?.action).toBe(
      "Book a Teams walkthrough",
    );
    expect(trimmed?.approvedBase?.ads).toEqual({
      monthly: 1200,
      currency: "USD",
      setByOwner: true,
    });
    expect(trimmed?.approvedBase?.budget?.total).toBe(
      "$1,200/month paid search plus organic",
    );

    // Empty persistedBaseContext collapses to undefined, never a truthy `{}`.
    const emptyPlan = marketingStrategyPlanSchema.parse({
      month: "2026-12",
      summary: "Minimal",
      goals: ["Grow"],
      pillars: [{ name: "Core", why: "Core", share: 100 }],
      mix: [{ approach: "educational", why: "Teach", share: 100 }],
      channels: [],
      calendar: [],
    });
    expect(buildPersistedBaseContext({ basePlan: emptyPlan })).toBeUndefined();

    // Direct ownerChatAuthorizesCandidate callers cannot bypass approvedBase sanitization.
    let capturedPersisted: unknown;
    await ownerChatAuthorizesCandidate(
      {
        ownerMessage: "Update offer copy.",
        persistedBaseContext: {
          approvedBase: {
            offer: {
              what: `OrbitWorks\u0000\n   Teams ${"W".repeat(200)}`,
              action: `Start\u0000 trial`,
              proof: Array.from({ length: 10 }, (_, i) => `P${i}\u0000`),
            },
            knownUrls: [
              "javascript:alert(1)",
              "https://orbitworks.example/pricing\u0000",
              "https://orbitworks.example/pricing",
            ],
          },
        },
        candidateSummary: {
          postOps: [],
          calendarChanges: { added: [], removedOrSkipped: [], modified: [] },
          strategyFieldsChanged: ["offer"],
          strategyFieldUpdates: {},
          declaredChanges: ["Updated offer."],
          truncated: false,
        },
      },
      async (req) => {
        if (
          typeof req.state === "object" &&
          req.state !== null &&
          "persistedBaseContext" in req.state
        ) {
          capturedPersisted = req.state.persistedBaseContext;
        }
        return {
          answers: new Map([
            [
              "candidateMatchesOwnerRequest",
              { type: "boolean" as const, value: true, probability: 0.92 },
            ],
            [
              "candidateFactsGrounded",
              { type: "boolean" as const, value: true, probability: 0.92 },
            ],
          ]),
          costUsd: 0.0001,
        };
      },
    );
    expect(capturedPersisted).toEqual({
      approvedBase: {
        offer: {
          what: `${`OrbitWorks Teams ${"W".repeat(102)}`}…`,
          action: "Start trial",
          proof: ["P0", "P1", "P2", "P3", "P4", "P5"],
        },
        knownUrls: ["https://orbitworks.example/pricing"],
      },
    });
    expect(JSON.stringify(capturedPersisted)).not.toContain("\\u0000");

    // Unusable direct approvedBase (only invalid URLs) never attaches empty `{}` to Jev state.
    let hadPersistedKey = true;
    await ownerChatAuthorizesCandidate(
      {
        ownerMessage: "Update offer copy.",
        persistedBaseContext: {
          approvedBase: {
            knownUrls: ["javascript:alert(1)", "not-a-url"],
          },
        },
        candidateSummary: {
          postOps: [],
          calendarChanges: { added: [], removedOrSkipped: [], modified: [] },
          strategyFieldsChanged: ["offer"],
          strategyFieldUpdates: {},
          declaredChanges: ["Updated offer."],
          truncated: false,
        },
      },
      async (req) => {
        hadPersistedKey =
          typeof req.state === "object" &&
          req.state !== null &&
          "persistedBaseContext" in req.state;
        return {
          answers: new Map([
            [
              "candidateMatchesOwnerRequest",
              { type: "boolean" as const, value: true, probability: 0.92 },
            ],
            [
              "candidateFactsGrounded",
              { type: "boolean" as const, value: true, probability: 0.92 },
            ],
          ]),
          costUsd: 0.0001,
        };
      },
    );
    expect(hadPersistedKey).toBe(false);
  });
});
