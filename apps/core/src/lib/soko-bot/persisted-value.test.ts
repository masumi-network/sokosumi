import { describe, expect, it } from "vitest";

import { citationsIn } from "./citations";
import { persistedToolResult } from "./persisted-value";
import { RECORDED_SAVES } from "./turn-loop";

describe("persistedToolResult", () => {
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
});
