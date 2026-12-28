import { describe, expect, it } from "vitest";

import { citationsIn } from "./citations";
import {
  PROVIDER_INBOX_PAGE_TOKEN,
  persistedToolResult,
  storableJsonValue,
  TOOL_RESULT_MAX_BYTES,
  truncateUtf8,
} from "./persisted-value";
import { RECORDED_SAVES } from "./turn-loop";

describe("persistedToolResult", () => {
  it("keeps the inbox cursor on a truncated page and redacts same-named mail fields", () => {
    const cursor = "pm_abcdefghijkl";
    const page = {
      messages: [{ nextPageToken: cursor }],
      nextPageToken: cursor,
      [PROVIDER_INBOX_PAGE_TOKEN]: cursor,
    };
    expect(persistedToolResult(page, "search_inbox")).toMatchObject({
      messages: [{ nextPageToken: "[Sensitive value removed]" }],
      nextPageToken: cursor,
    });
    const stored = persistedToolResult(
      { ...page, note: "x".repeat(TOOL_RESULT_MAX_BYTES) },
      "search_inbox",
    );
    expect(stored).toMatchObject({ truncated: true, nextPageToken: cursor });
    expect(Buffer.byteLength(JSON.stringify(stored))).toBeLessThanOrEqual(
      TOOL_RESULT_MAX_BYTES,
    );
  });

  it("drops NUL and lone surrogates Postgres jsonb refuses", () => {
    const stored = JSON.stringify(
      persistedToolResult({
        messages: [{ snippet: "a\u0000b \ud83d tail" }],
      }),
    );
    expect(stored).not.toMatch(/\\u0000|\\ud83d/);
    expect(stored).toContain("ab");
  });

  it("never cuts an emoji in half when truncating", () => {
    const long = "😀".repeat(20_000);
    const stored = JSON.stringify(persistedToolResult({ text: long }));
    expect(stored).not.toMatch(/\\ud83d"/);
    expect(JSON.parse(stored).truncated).toBe(true);
  });

  it("keeps the addresses of a result too large to store whole", () => {
    const tasks = Array.from({ length: 25 }, (_, index) => ({
      id: `task-${index}`,
      latest: {
        comment: `${"Research notes. ".repeat(60)} Source: https://example.com/report-${index}`,
      },
    }));
    const stored = persistedToolResult({ tasks, total: 25 });
    expect(stored).toMatchObject({ truncated: true });
    expect(citationsIn(stored)).toContain("example.com/report-24");
  });

  it("keeps a long Task's name and status, so the reply can still show the read", () => {
    const stored = persistedToolResult({
      id: "task",
      name: "App UX: home",
      status: "COMPLETED",
      events: [{ comment: "x".repeat(25_000) }],
    });
    expect(stored).toMatchObject({
      truncated: true,
      id: "task",
      name: "App UX: home",
      status: "COMPLETED",
    });
  });

  it("keeps a long Social post's projectId for result cards and post links", () => {
    const stored = persistedToolResult({
      id: "post",
      projectId: "project",
      text: "x".repeat(25_000),
    });
    expect(stored).toMatchObject({ truncated: true, projectId: "project" });
    expect(Buffer.byteLength(JSON.stringify(stored))).toBeLessThanOrEqual(
      16_384,
    );
  });

  it("keeps handed-back ids whole only on a month writer receipt", () => {
    const receipt = {
      handedBack: ["p1", "p2"],
      refused: Array.from({ length: 30 }, () => ({ reason: "x".repeat(800) })),
    };
    expect(persistedToolResult(receipt, "write_month_pieces")).toMatchObject({
      handedBack: ["p1", "p2"],
    });
    expect(persistedToolResult(receipt, "read_calendar")).not.toHaveProperty(
      "handedBack",
    );
  });

  it("stays within 16 KB when the handed-back ids alone would not fit", () => {
    const ids = Array.from(
      { length: 100 },
      (_, n) => `${n}-${"é".repeat(200)}`,
    );
    const stored = persistedToolResult(
      { handedBack: ids, refused: [] },
      "write_month_pieces",
    );

    expect(Buffer.byteLength(JSON.stringify(stored))).toBeLessThanOrEqual(
      16_384,
    );
    expect(stored).toMatchObject({ handedBack: expect.any(Array) });
    if (
      !stored ||
      typeof stored !== "object" ||
      !("handedBack" in stored) ||
      !Array.isArray(stored.handedBack)
    ) {
      throw new Error("Expected stored receipt with handedBack array");
    }
    expect(stored.handedBack.length).toBeGreaterThan(0);
    expect(stored.handedBack.length).toBeLessThan(100);
    expect(stored.handedBack).toEqual(ids.slice(0, stored.handedBack.length));
  });

  it("redacts untrusted nextCursor fields even on a calendar read", () => {
    const secret = "pm_abcdefghijkl";
    const stored = persistedToolResult(
      { nextCursor: secret, pieces: [{ nextCursor: secret }] },
      "read_calendar",
    );
    expect(stored).toEqual({
      nextCursor: "[Sensitive value removed]",
      pieces: [{ nextCursor: "[Sensitive value removed]" }],
    });
  });

  it("stores a small result as it is", () => {
    expect(persistedToolResult({ url: "https://example.com/a" })).toEqual({
      url: "https://example.com/a",
    });
  });

  it("keeps canonicalInputHash within the 16 KB audit limit when clipping a long create_task input", () => {
    const hash = "a".repeat(64);
    const stored = persistedToolResult(
      {
        name: "Long brief",
        coworkerId: null,
        description: "x".repeat(18_000),
      },
      "create_task",
      { canonicalInputHash: hash },
    );
    expect(stored).toMatchObject({
      truncated: true,
      name: "Long brief",
      canonicalInputHash: hash,
    });
    expect(
      Buffer.byteLength(JSON.stringify(stored), "utf8"),
    ).toBeLessThanOrEqual(16_384);
    // Unclipped inputs stay unmodified.
    expect(
      persistedToolResult({ name: "Short" }, "create_task", {
        canonicalInputHash: hash,
      }),
    ).toEqual({ name: "Short" });
  });

  it("keeps compact write_strategy receipts, bounded post IDs, remaining counts, dates, and continuation when multi-byte outsidePlanPosts exceed 16 KB", () => {
    const versionId = "11111111-2222-4333-8444-555555555555";
    const outsidePlanPosts = Array.from({ length: 20 }, (_, index) => ({
      id: `post-zh-${index}`,
      provider: "linkedin",
      status: "SCHEDULED",
      scheduledAt: "2026-12-10T09:00:00.000Z",
      copy: "测".repeat(240),
      firstComment: "评".repeat(140),
    }));
    const rawLongChineseMove = `Moved the x post "${"测".repeat(140)}" (post post-move-zh) from Mon, Dec 1, 09:00 AM to Thu, Dec 4, 09:00 AM`;
    expect(Buffer.byteLength(rawLongChineseMove, "utf8")).toBeGreaterThan(400);

    const largeAnswer = {
      written: true,
      versionId,
      toOwner: "Updated the month's pricing.",
      approved: true,
      postsChanged: [
        rawLongChineseMove,
        "Rewrote the linkedin post (post post-li-1) for the new plan",
      ],
      postsNotChanged: ["Replaced instagram post: no active account"],
      outsidePlanPosts,
      outsidePlanPostsMore: 1,
      outsidePlanPostsIncomplete: true,
      calendarDetailsTruncated: true,
      clippedPostIds: ["post-zh-0", "post-zh-19"],
      clippedEntryIds: ["plan-only-1"],
      next: "Check outsidePlanPosts (1 more upcoming post omitted; call list_social_posts to inspect the rest).",
    };
    expect(
      Buffer.byteLength(JSON.stringify(largeAnswer), "utf8"),
    ).toBeGreaterThan(16_384);

    const stored = persistedToolResult(largeAnswer, "write_strategy") as Record<
      string,
      unknown
    >;
    expect(
      Buffer.byteLength(JSON.stringify(stored), "utf8"),
    ).toBeLessThanOrEqual(16_384);
    expect(stored).toMatchObject({
      truncated: true,
      written: true,
      versionId,
      approved: true,
      toOwner: "Updated the month's pricing.",
      postsNotChanged: largeAnswer.postsNotChanged,
      outsidePlanPostIds: outsidePlanPosts.map((item) => item.id),
      outsidePlanPostsMore: 1,
      outsidePlanPostsIncomplete: true,
      calendarDetailsTruncated: true,
      clippedPostIds: ["post-zh-0", "post-zh-19"],
      clippedEntryIds: ["plan-only-1"],
    });
    // Preserves the last displayed post ID (20th) and continuation guidance for retries.
    expect(stored.outsidePlanPostIds).toContain("post-zh-19");
    expect(String(stored.next)).toContain("list_social_posts");
    expect(String(stored.next)).toContain("outsidePlanPostIds");
    // Shortening a 140-char Chinese title move receipt keeps action, post ID, and both dates.
    const storedMoved = (stored.postsChanged as string[])[0] ?? "";
    expect(Buffer.byteLength(storedMoved, "utf8")).toBeLessThanOrEqual(400);
    expect(storedMoved).toContain("Moved the x post");
    expect(storedMoved).toContain("(post post-move-zh)");
    expect(storedMoved).toContain("from Mon, Dec 1, 09:00 AM");
    expect(storedMoved).toContain("to Thu, Dec 4, 09:00 AM");
    expect(RECORDED_SAVES.write_strategy.confirmed?.(stored)).toBe(true);
    expect(
      RECORDED_SAVES.manage_trend_watchlist.confirmed?.({ action: "add" }),
    ).toBe(true);
    expect(
      RECORDED_SAVES.manage_trend_watchlist.confirmed?.({ action: "remove" }),
    ).toBe(true);
    expect(
      RECORDED_SAVES.manage_trend_watchlist.confirmed?.({ action: "list" }),
    ).toBe(false);
    const pictures = RECORDED_SAVES.manage_brand_pictures.confirmed;
    expect(pictures?.({ action: "set_logo" })).toBe(true);
    expect(pictures?.({ action: "clear_logo", cleared: false })).toBe(false);
    expect(pictures?.({ action: "list" })).toBe(false);
    const pause = RECORDED_SAVES.pause_production;
    expect(pause.confirmed?.({ action: "pause" })).toBe(true);
    expect(pause.confirmed?.({ action: "status" })).toBe(false);
    expect(pause.describe?.({ action: "pause", stoppedRuns: 0 })).toBe(
      "Paused the month; scheduled posts still go out",
    );
    const describePicture = RECORDED_SAVES.manage_brand_pictures.describe;
    expect(describePicture?.({ action: "set_logo" })).toContain("logo");
    expect(
      describePicture?.({ action: "save", description: "The team desk" }),
    ).toContain('Added the brand picture "The team desk"');

    // Many receipts exceeding 16 KB and the receipt budget report postsChangedMore + retrieval note.
    const manyReceipts = Array.from(
      { length: 90 },
      (_, index) =>
        `Moved the linkedin post "Campaign update ${index} ${"x".repeat(120)}" (post p-${index}) from Mon, Dec 1, 09:00 AM to Thu, Dec 4, 09:00 AM`,
    );
    const storedMany = persistedToolResult(
      {
        written: true,
        versionId,
        approved: true,
        postsChanged: manyReceipts,
        next: "Report what changed.",
      },
      "write_strategy",
    ) as Record<string, unknown>;
    expect(
      Buffer.byteLength(JSON.stringify(storedMany), "utf8"),
    ).toBeLessThanOrEqual(16_384);
    const keptCount = (storedMany.postsChanged as string[]).length;
    expect(keptCount).toBeGreaterThan(0);
    expect(keptCount).toBeLessThan(90);
    expect(storedMany.postsChangedMore).toBe(90 - keptCount);
    expect(String(storedMany.next)).toContain("read_calendar");

    const storedSave = persistedToolResult(
      {
        written: true,
        versionId,
        postsChanged: ["Updated post 1"],
        blob: "字".repeat(8_000),
      },
      "save_strategy",
    );
    expect(
      Buffer.byteLength(JSON.stringify(storedSave), "utf8"),
    ).toBeLessThanOrEqual(16_384);
    expect(storedSave).toMatchObject({
      truncated: true,
      written: true,
      versionId,
      postsChanged: ["Updated post 1"],
    });
  });

  it("preserves compact strategyChanges, notApplied, and upcomingPosts across 16 KB truncation", () => {
    const versionId = "11111111-2222-4333-8444-555555555566";
    const stored = persistedToolResult(
      {
        written: true,
        versionId,
        approved: false,
        notApplied: "Awaiting owner approval in workspace.",
        upcomingPosts: "No upcoming posts were modified.",
        strategyChanges: {
          fields: ["channels", "budget"],
          updates: {
            channels: {
              from: "Search Ads paused",
              to: "Google Search Ads brief",
            },
          },
          calendar: { added: 1, modified: 2, removedOrSkipped: 0 },
        },
        postsChanged: [],
        blob: "字".repeat(8_000),
      },
      "write_strategy",
    );
    expect(
      Buffer.byteLength(JSON.stringify(stored), "utf8"),
    ).toBeLessThanOrEqual(16_384);
    expect(stored).toMatchObject({
      truncated: true,
      written: true,
      versionId,
      approved: false,
      notApplied: "Awaiting owner approval in workspace.",
      upcomingPosts: "No upcoming posts were modified.",
      strategyChanges: {
        fields: ["channels", "budget"],
        updates: {
          channels: {
            from: "Search Ads paused",
            to: "Google Search Ads brief",
          },
        },
        calendar: { added: 1, modified: 2, removedOrSkipped: 0 },
      },
    });
  });

  it("keeps 55-char Han entry IDs intact when compacting and counts omitted overflow without slicing IDs", () => {
    const versionId = "01960001-0001-7001-8001-000000000099";
    const hanId = `${"计划条目".repeat(13)}一二三`; // 55 Han chars = 165 UTF-8 bytes
    expect(hanId.length).toBe(55);
    expect(Buffer.byteLength(hanId, "utf8")).toBe(165);

    const singleOverflow = persistedToolResult(
      {
        written: true,
        versionId,
        approved: true,
        postsChanged: [],
        clippedEntryIds: [hanId],
        outsidePlanPosts: Array.from({ length: 20 }, (_, i) => ({
          id: `post-${i}`,
          copy: "测".repeat(240),
          firstComment: "评".repeat(140),
        })),
        next: `Read with read_calendar({ versionId: "${versionId}", ids: clippedEntryIds }).`,
      },
      "write_strategy",
    ) as Record<string, unknown>;
    expect(singleOverflow.clippedEntryIds).toEqual([hanId]);
    expect(singleOverflow).not.toHaveProperty("clippedEntryIdsMore");

    // 10 distinct 55-char Han IDs exceed the 1,200-byte ID list budget:
    // every retained ID stays exact, overflow is counted, and recovery names versionId.
    const manyHanIds = Array.from(
      { length: 10 },
      (_, index) =>
        `${"计划条目".repeat(13)}第${String(index).padStart(2, "0")}`,
    );
    const manyOverflow = persistedToolResult(
      {
        written: true,
        versionId,
        approved: true,
        postsChanged: [],
        clippedEntryIds: manyHanIds,
        outsidePlanPosts: Array.from({ length: 20 }, (_, i) => ({
          id: `post-${i}`,
          copy: "测".repeat(240),
          firstComment: "评".repeat(140),
        })),
        next: "Inspect clippedEntryIds.",
      },
      "write_strategy",
    ) as Record<string, unknown>;
    const keptIds = manyOverflow.clippedEntryIds as string[];
    expect(keptIds.length).toBeGreaterThan(0);
    expect(keptIds.length).toBeLessThan(10);
    for (const kept of keptIds) {
      expect(manyHanIds).toContain(kept);
    }
    expect(manyOverflow.clippedEntryIdsMore).toBe(10 - keptIds.length);
    expect(String(manyOverflow.next)).toContain(
      `read_calendar({ versionId: "${versionId}" })`,
    );

    // Quoted refusal reasons keep the post ID and dates intact in compactReceiptLine.
    const quotedRefusal = `Moved the x post "${"测".repeat(90)}" (post post-q1) from Mon, Dec 1, 09:00 AM to Thu, Dec 4, 09:00 AM: not done, conflict on "scheduledAt"`;
    const storedRefusal = persistedToolResult(
      {
        written: true,
        versionId,
        approved: true,
        postsChanged: [],
        postsNotChanged: [quotedRefusal],
        blob: "字".repeat(8_000),
      },
      "write_strategy",
    ) as Record<string, unknown>;
    const keptRefusal = (storedRefusal.postsNotChanged as string[])[0] ?? "";
    expect(keptRefusal).toContain("(post post-q1)");
    expect(keptRefusal).toContain("to Thu, Dec 4, 09:00 AM");
  });

  it("strips NUL and lone surrogates in storableJsonValue without clipping arrays, and truncateUtf8 never splits surrogate pairs", () => {
    const emoji = "🚀";
    const cut = truncateUtf8(`a${emoji}b`, 3); // "a" (1B) + 2B leaves emoji (4B) unsplit
    expect(cut).toBe("a");
    expect(cut.isWellFormed()).toBe(true);

    const payload = {
      receipts: Array.from({ length: 120 }, (_, i) => `r-${i}`),
      broken: `ok\u0000${emoji.slice(0, 1)}end`,
    };
    const cleaned = storableJsonValue(payload) as {
      receipts: string[];
      broken: string;
    };
    expect(cleaned.receipts).toHaveLength(120);
    expect(cleaned.broken).not.toContain("\u0000");
    expect(cleaned.broken.isWellFormed()).toBe(true);
  });
});
