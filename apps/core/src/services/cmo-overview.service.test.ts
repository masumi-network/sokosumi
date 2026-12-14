import { beforeEach, describe, expect, it, vi } from "vitest";
import { resetCmoServiceMocks, strategy } from "@/test-fixtures/cmo-service";

vi.mock(
  "@/lib/db/prisma",
  async () =>
    (await import("@/test-fixtures/cmo-service")).cmoServiceMocks.prisma,
);
vi.mock(
  "@/services/social-posts.service",
  async () =>
    (await import("@/test-fixtures/cmo-service")).cmoServiceMocks.socialPosts,
);
vi.mock(
  "@/services/soko-bot-shared-create.service",
  async () =>
    (await import("@/test-fixtures/cmo-service")).cmoServiceMocks.sharedCreate,
);
vi.mock(
  "@/services/soko-bot-control-plane.service",
  async () =>
    (await import("@/test-fixtures/cmo-service")).cmoServiceMocks.controlPlane,
);
vi.mock(
  "@/helpers/organization-workspace",
  async () =>
    (await import("@/test-fixtures/cmo-service")).cmoServiceMocks
      .organizationWorkspace,
);
vi.mock(
  "@/helpers/user-workspaces",
  async () =>
    (await import("@/test-fixtures/cmo-service")).cmoServiceMocks
      .userWorkspaces,
);
vi.mock(
  "@/lib/credits/funding",
  async () =>
    (await import("@/test-fixtures/cmo-service")).cmoServiceMocks.subscription,
);
vi.mock(
  "@/services/soko-bot-billing.service",
  async () =>
    (await import("@/test-fixtures/cmo-service")).cmoServiceMocks.billing,
);
vi.mock(
  "@vercel/functions",
  async () =>
    (await import("@/test-fixtures/cmo-service")).cmoServiceMocks
      .vercelFunctions,
);
vi.mock(
  "@/services/soko-bot-integration-connection.service",
  async () =>
    (await import("@/test-fixtures/cmo-service")).cmoServiceMocks
      .integrationConnection,
);
vi.mock("@/config/env", async (importOriginal) =>
  (await import("@/test-fixtures/cmo-service")).cmoServiceMocks.env(
    await importOriginal<typeof import("@/config/env")>(),
  ),
);

import prisma from "@/lib/db/prisma";
import {
  cmoOnboardingStep,
  cmoUpNext,
  countHandledSocialComments,
  formatCmoCommentCursor,
  listHandledSocialComments,
  parseCmoCommentCursor,
  readCmoCalendarRevision,
  recentHandledSocialComments,
  withoutSkippedPieces,
} from "./cmo-overview.service";

beforeEach(resetCmoServiceMocks);

describe("cmoUpNext", () => {
  const plan = {
    ...strategy,
    calendar: [
      ...strategy.calendar,
      {
        id: "w",
        date: "2026-10-21",
        channel: "website",
        title: "Pricing page",
        format: "article",
        status: "idea" as const,
      },
    ],
  };
  const today = new Date("2026-10-05T10:00:00Z");

  it("lists only open entries on connected accounts, soonest first", () => {
    expect(cmoUpNext(plan, today, ["LinkedIn"]).map((item) => item.id)).toEqual(
      ["a"],
    );
  });

  it("is empty until a channel Cuso can publish to is connected", () => {
    expect(cmoUpNext(plan, today, [])).toEqual([]);
  });
});

describe("cmoOnboardingStep", () => {
  const start = {
    brandBrainConfirmed: false,
    strategyApproved: false,
    connected: false,
    subscribed: false,
    hasTesterCredits: false,
  };

  it("resumes on the Brand Brain until a member confirms it", () => {
    expect(cmoOnboardingStep(start)).toBe("brandBrain");
  });

  it("resumes on the strategy until a version is approved", () => {
    expect(cmoOnboardingStep({ ...start, brandBrainConfirmed: true })).toBe(
      "strategy",
    );
  });

  const approved = {
    ...start,
    brandBrainConfirmed: true,
    strategyApproved: true,
  };

  it("resumes on the checkout until he has a CMO subscription, then on the accounts", () => {
    expect(cmoOnboardingStep(approved)).toBe("checkout");
    // A connection made before paying (the old order) still owes the checkout.
    expect(cmoOnboardingStep({ ...approved, connected: true })).toBe(
      "checkout",
    );
    expect(cmoOnboardingStep({ ...approved, subscribed: true })).toBe(
      "accounts",
    );
  });

  it("is done once he is paid for and an account is connected", () => {
    expect(
      cmoOnboardingStep({ ...approved, connected: true, subscribed: true }),
    ).toBe("done");
  });

  it("skips the checkout for a Cuso with Tester credits", () => {
    expect(cmoOnboardingStep({ ...approved, hasTesterCredits: true })).toBe(
      "accounts",
    );
    expect(
      cmoOnboardingStep({
        ...approved,
        connected: true,
        hasTesterCredits: true,
      }),
    ).toBe("done");
  });
});

describe("withoutSkippedPieces", () => {
  it("leaves out pieces a patch skipped, for every screen that shows the plan", () => {
    const [kept, dropped] = strategy.calendar;
    if (!kept || !dropped) throw new Error("The fixture needs two entries");
    const plan = {
      ...strategy,
      calendar: [kept, { ...dropped, status: "skipped" as const }],
    };
    expect(withoutSkippedPieces(plan)?.calendar).toEqual([kept]);
    expect(withoutSkippedPieces(strategy)).toBe(strategy);
    expect(withoutSkippedPieces(null)).toBeNull();
  });
});

describe("recentHandledSocialComments", () => {
  it("shows the owner what Cuso answered and what he left for them, newest first", async () => {
    const now = new Date("2026-11-22T09:00:00.000Z");
    const queryRaw = vi.spyOn(prisma, "$queryRaw").mockResolvedValueOnce([
      {
        id: "c-1",
        provider: "x",
        status: "REPLIED",
        authorName: "@wutzebaer1",
        text: "+1, metadata is where it usually goes wrong",
        reply: "Agreed. Studio checks metadata before the mint.",
        note: null,
        handledAt: new Date("2026-11-22T08:05:00.000Z"),
        externalCommentId: "1900111222333444555",
        replyExternalId: "1900111222333444999",
        publishedUrl: "https://x.com/nmkr_io/status/1",
        postText: "Ship clean metadata before mint day.",
      },
      {
        id: "c-2",
        provider: "linkedin",
        status: "OWNER",
        authorName: "Ana Ruiz",
        text: "Can I get a refund?",
        reply: null,
        note: "Asks for a refund",
        handledAt: new Date("2026-11-22T08:06:00.000Z"),
        externalCommentId: "li-c-2",
        replyExternalId: null,
        publishedUrl: null,
        postText: null,
      },
    ]);
    const comments = await recentHandledSocialComments("p-1", now);
    expect(queryRaw).toHaveBeenCalledTimes(1);
    const call = queryRaw.mock.calls[0];
    expect(call).toContain("p-1");
    expect(call).toContainEqual(new Date("2026-11-19T09:00:00.000Z"));
    expect(
      comments.map((comment) => [comment.network, comment.status]),
    ).toEqual([
      ["x", "replied"],
      ["linkedin", "owner"],
    ]);
    expect(comments[0]).toMatchObject({
      reply: "Agreed. Studio checks metadata before the mint.",
      postUrl: "https://x.com/nmkr_io/status/1",
      commentUrl: "https://x.com/i/web/status/1900111222333444555",
      replyUrl: "https://x.com/i/web/status/1900111222333444999",
      postText: "Ship clean metadata before mint day.",
      handledAt: "2026-11-22T08:05:00.000Z",
    });
    expect(comments[1]).toMatchObject({
      commentUrl: null,
      replyUrl: null,
      postText: null,
    });
  });
});

describe("listHandledSocialComments", () => {
  const id1 = "11111111-1111-4111-8111-111111111111";
  const id2 = "22222222-2222-4222-8222-222222222222";
  const id3 = "33333333-3333-4333-8333-333333333333";

  it("paginates handled comments across all time with cursor, total, and distinct networks", async () => {
    const handled1 = new Date("2026-11-22T08:06:00.000Z");
    const handled2 = new Date("2026-11-20T08:05:00.000Z");
    const handled3 = new Date("2026-10-01T08:00:00.000Z");

    const findMany = vi
      .spyOn(prisma.socialComment, "findMany")
      .mockResolvedValueOnce([
        {
          id: id1,
          provider: "x",
          status: "REPLIED",
          authorName: "@alice",
          text: "Love this feature!",
          reply: "Thanks Alice!",
          note: null,
          handledAt: handled1,
          externalCommentId: "1900222333444555666",
          replyExternalId: "1900222333444555777",
          socialPost: {
            publishedUrl: "https://x.com/acme/status/1",
            text: "New release is live today.",
          },
        },
        {
          id: id2,
          provider: "linkedin",
          status: "OWNER",
          authorName: "Bob",
          text: "Do you offer enterprise plans?",
          reply: null,
          note: "Sales inquiry",
          handledAt: handled2,
          externalCommentId: "li-comment-2",
          replyExternalId: null,
          socialPost: {
            publishedUrl: "https://linkedin.com/posts/2",
            text: "How teams automate launches.",
          },
        },
        {
          id: id3,
          provider: "tiktok",
          status: "REPLIED",
          authorName: "carol",
          text: "Old comment from last month",
          reply: "Glad it helped!",
          note: null,
          handledAt: handled3,
          externalCommentId: "tt-3",
          replyExternalId: "tt-r-3",
          socialPost: { publishedUrl: null, text: null },
        },
      ] as never);
    const count = vi
      .spyOn(prisma.socialComment, "count")
      .mockResolvedValueOnce(12);
    const groupBy = vi
      .spyOn(prisma.socialComment, "groupBy")
      .mockResolvedValueOnce([
        { provider: "x" },
        { provider: "tiktok" },
        { provider: "linkedin" },
      ] as never);

    const result = await listHandledSocialComments("p-1", { limit: 2 });

    expect(findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        take: 3,
        orderBy: [{ handledAt: "desc" }, { id: "desc" }],
        where: {
          projectId: "p-1",
          status: { in: ["REPLIED", "OWNER"] },
          handledAt: { not: null },
        },
      }),
    );
    expect(count).toHaveBeenCalledTimes(1);
    expect(groupBy).toHaveBeenCalledTimes(1);
    expect(result).toEqual({
      comments: [
        {
          id: id1,
          network: "x",
          status: "replied",
          author: "@alice",
          text: "Love this feature!",
          reply: "Thanks Alice!",
          note: null,
          handledAt: "2026-11-22T08:06:00.000Z",
          postUrl: "https://x.com/acme/status/1",
          commentUrl: "https://x.com/i/web/status/1900222333444555666",
          replyUrl: "https://x.com/i/web/status/1900222333444555777",
          postText: "New release is live today.",
        },
        {
          id: id2,
          network: "linkedin",
          status: "owner",
          author: "Bob",
          text: "Do you offer enterprise plans?",
          reply: null,
          note: "Sales inquiry",
          handledAt: "2026-11-20T08:05:00.000Z",
          postUrl: "https://linkedin.com/posts/2",
          commentUrl: null,
          replyUrl: null,
          postText: "How teams automate launches.",
        },
      ],
      total: 12,
      hasMore: true,
      nextCursor: formatCmoCommentCursor(handled2, id2),
      networks: ["linkedin", "tiktok", "x"],
    });
  });

  it("applies cursor tie-breaking, network normalization, and status filters", async () => {
    const cursorDate = new Date("2026-11-20T08:05:00.000Z");
    const cursor = formatCmoCommentCursor(cursorDate, id2);
    const findMany = vi
      .spyOn(prisma.socialComment, "findMany")
      .mockResolvedValueOnce([]);
    vi.spyOn(prisma.socialComment, "count").mockResolvedValueOnce(0);
    vi.spyOn(prisma.socialComment, "groupBy").mockResolvedValueOnce([
      { provider: "instagram" },
    ] as never);

    const result = await listHandledSocialComments("p-1", {
      limit: 500,
      cursor,
      network: " Instagram ",
      status: "owner",
    });

    expect(findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        take: 101,
        where: {
          projectId: "p-1",
          status: "OWNER",
          handledAt: { not: null },
          provider: "instagram",
          OR: [
            { handledAt: { lt: cursorDate } },
            { handledAt: cursorDate, id: { lt: id2 } },
          ],
        },
      }),
    );
    expect(result.hasMore).toBe(false);
    expect(result.nextCursor).toBeNull();
    expect(result.networks).toEqual(["instagram"]);
  });

  it("parses valid cursors and rejects malformed ones", () => {
    const date = new Date("2026-11-22T08:05:00.000Z");
    const cursor = formatCmoCommentCursor(date, id1);
    expect(parseCmoCommentCursor(cursor)).toEqual({ handledAt: date, id: id1 });
    expect(parseCmoCommentCursor("not-a-cursor")).toBeNull();
    expect(parseCmoCommentCursor("2026-99-99T00:00:00Z_" + id1)).toBeNull();
  });

  it("counts all handled comments for a project", async () => {
    const count = vi
      .spyOn(prisma.socialComment, "count")
      .mockResolvedValueOnce(27);
    await expect(countHandledSocialComments("p-1")).resolves.toBe(27);
    expect(count).toHaveBeenCalledWith({
      where: {
        projectId: "p-1",
        status: { in: ["REPLIED", "OWNER"] },
        handledAt: { not: null },
      },
    });
  });
});

describe("readCmoCalendarRevision", () => {
  const baseInput = () => ({
    projectId: "p-1",
    sokoBotId: "bot-1",
    botStatus: "IDLE",
    strategies: {
      newest: {
        id: "s-1",
        updatedAt: new Date("2026-11-01T09:00:00.000Z"),
        approvedAt: new Date("2026-11-01T09:00:00.000Z"),
      },
      approved: {
        id: "s-1",
        updatedAt: new Date("2026-11-01T09:00:00.000Z"),
        approvedAt: new Date("2026-11-01T09:00:00.000Z"),
      },
    },
    channels: [{ provider: "LINKEDIN", status: "ACTIVE" }],
    subscribed: true,
    level: "growth",
    timeZone: "UTC",
    now: new Date("2026-11-01T09:10:00.000Z"),
  });

  it("invalidates when channels, billing, turn state, or time change", async () => {
    const baseline = await readCmoCalendarRevision(baseInput());

    // Channel connected/disconnected
    const channelChanged = await readCmoCalendarRevision({
      ...baseInput(),
      channels: [
        { provider: "LINKEDIN", status: "ACTIVE" },
        { provider: "X", status: "ACTIVE" },
      ],
    });
    expect(channelChanged).not.toBe(baseline);

    // Billing / subscription change
    const billingChanged = await readCmoCalendarRevision({
      ...baseInput(),
      level: "all_in",
    });
    expect(billingChanged).not.toBe(baseline);
    const pausedChanged = await readCmoCalendarRevision({
      ...baseInput(),
      subscribed: false,
    });
    expect(pausedChanged).not.toBe(baseline);

    const zoneChanged = await readCmoCalendarRevision({
      ...baseInput(),
      timeZone: "America/New_York",
    });
    expect(zoneChanged).not.toBe(baseline);

    // Turn state change
    const turnChanged = await readCmoCalendarRevision({
      ...baseInput(),
      botStatus: "RUNNING",
    });
    expect(turnChanged).not.toBe(baseline);

    // Time crosses grace period / day rollover
    const graceChanged = await readCmoCalendarRevision({
      ...baseInput(),
      now: new Date("2026-11-01T09:35:00.000Z"),
    });
    expect(graceChanged).not.toBe(baseline);
    const nextDay = await readCmoCalendarRevision({
      ...baseInput(),
      now: new Date("2026-11-02T09:10:00.000Z"),
    });
    expect(nextDay).not.toBe(baseline);
  });
});

describe("buildCmoPostMetrics", () => {
  it("extracts per-post metrics for published posts only and omits errored counters while keeping live links", async () => {
    const { buildCmoPostMetrics } = await import("./cmo-overview.service");
    const metrics = buildCmoPostMetrics([
      {
        entry: { id: "p1", socialPostId: "p1", status: "published" },
        status: "PUBLISHED",
        publishedUrl: "https://x.com/acme/status/1",
        statistics: {
          fetchedAt: "2026-11-20T10:00:00.000Z",
          refreshAttemptedAt: "2026-11-20T10:00:00.000Z",
          error: null,
          metrics: {
            impressions: 1400,
            views: null,
            likes: 64,
            comments: 8,
            shares: 12,
            saves: 4,
            clicks: 28,
          },
        },
      },
      {
        entry: { id: "p2", socialPostId: "p2", status: "scheduled" },
        status: "SCHEDULED",
        publishedUrl: undefined,
        statistics: {
          fetchedAt: "2026-11-20T10:00:00.000Z",
          refreshAttemptedAt: "2026-11-20T10:00:00.000Z",
          error: null,
          metrics: {
            impressions: 999,
            views: null,
            likes: 10,
            comments: null,
            shares: null,
            saves: null,
          },
        },
      },
      {
        entry: { id: "p3", socialPostId: "p3", status: "published" },
        status: "PUBLISHED",
        publishedUrl: "https://linkedin.com/posts/acme-3",
        statistics: {
          fetchedAt: "2026-11-20T10:00:00.000Z",
          refreshAttemptedAt: "2026-11-20T10:00:00.000Z",
          error: "Provider timeout",
          metrics: {
            impressions: 500,
            views: null,
            likes: 5,
            comments: null,
            shares: null,
            saves: null,
          },
        },
      },
    ]);

    expect(metrics).toEqual({
      p1: {
        views: 1400,
        likes: 64,
        comments: 8,
        shares: 12,
        saves: 4,
        clicks: 28,
        reactions: 88,
        fetchedAt: "2026-11-20T10:00:00.000Z",
        publishedUrl: "https://x.com/acme/status/1",
      },
      p3: {
        views: null,
        likes: null,
        comments: null,
        shares: null,
        saves: null,
        clicks: null,
        reactions: null,
        fetchedAt: null,
        publishedUrl: "https://linkedin.com/posts/acme-3",
      },
    });
  });
});
