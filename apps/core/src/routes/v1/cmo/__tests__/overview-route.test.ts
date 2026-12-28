import { Prisma } from "@sokosumi/database";
import { requestId } from "hono/request-id";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { errorHandler } from "@/helpers/error-handler";
import { coreEvlogMiddleware } from "@/lib/evlog";
import { OpenAPIHonoWithAuth } from "@/lib/hono";
import { coreLogEvents } from "@/test/core-log";

vi.mock("@/middleware/auth", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/middleware/auth")>();
  const { stubAuthMiddleware } = await import(
    "@/test-fixtures/auth-middleware"
  );
  return { ...actual, authMiddleware: stubAuthMiddleware };
});

vi.mock("@vercel/functions", () => ({
  waitUntil: vi.fn(),
}));

const PROJECT_ID = "aaaaaaaa-aaaa-4aaa-8aaa-000000000010";
const WORKSPACE_ID = "bbbbbbbb-bbbb-4bbb-8bbb-000000000010";
const BOT_ID = "cccccccc-cccc-4ccc-8ccc-000000000010";
const draftWrites = vi.hoisted(() => ({
  getSocialPost: vi.fn(),
  approveSocialPost: vi.fn(),
  scheduleSocialPost: vi.fn(),
}));
vi.mock("@/services/social-posts.service", async (original) => ({
  ...(await original<typeof import("@/services/social-posts.service")>()),
  ...draftWrites,
}));

const STRATEGY_ID = "dddddddd-dddd-4ddd-8ddd-000000000010";
const POST_ID = "eeeeeeee-eeee-4eee-8eee-000000000010";
const ROOM_ID = "ffffffff-ffff-4fff-8fff-000000000010";

const APPROVED_AT = new Date("2026-01-05T09:00:00.000Z");
const SCHEDULED_AT = new Date("2026-01-08T01:00:00.000Z");

const basePlan = {
  month: "2026-01",
  summary: "Grow Acme on LinkedIn",
  goals: ["Pipeline"],
  pillars: ["Product stories"],
  channels: [{ channel: "linkedin", cadence: "3 a week" }],
  calendar: [
    {
      id: "cal-1",
      date: "2026-01-07",
      channel: "linkedin",
      title: "Launch note",
      format: "post",
      status: "draft" as const,
    },
  ],
  previews: [],
  changes: [],
};

const state = vi.hoisted(() => ({
  memberRole: "owner",
  channelReviews: {} as Record<string, string>,
  queryDelayMs: 0,
  inFlight: 0,
  maxInFlight: 0,
  testerCreditsError: null as Error | null,
  testerCreditsCalls: 0,
  mediaJobsError: null as Error | null,
  allowlistEmails: [] as string[],
  botSchedules: [
    {
      systemKey: "cmo-daily-run",
      nextRunAt: new Date("2026-01-07T16:00:00.000Z"),
      enabled: true,
      timezone: "America/Los_Angeles",
    },
  ] as Array<{
    systemKey: string;
    nextRunAt: Date | null;
    enabled: boolean;
    timezone: string;
  }>,
  projectSchedules: [
    {
      timezone: "America/Los_Angeles",
      sokoBot: { projectId: "aaaaaaaa-aaaa-4aaa-8aaa-000000000010" },
    },
  ] as Array<{ timezone: string; sokoBot: { projectId: string } }>,
  postRevision: 0,
  strategyPlan: null as unknown,
  strategyResolved: false,
  postsReadBeforeStrategyResolved: false,
  onStrategiesResolve: null as null | (() => Promise<void>),
  commentsRows: [
    {
      id: "comment-1",
      provider: "x",
      status: "REPLIED",
      authorName: "Alice",
      text: "Great thread!",
      reply: "Thanks Alice!",
      note: null,
      handledAt: new Date("2026-01-07T08:00:00.000Z"),
      publishedUrl: "https://x.com/acme/status/123",
    },
    {
      id: "comment-2",
      provider: "linkedin",
      status: "OWNER",
      authorName: "Bob",
      text: "Do you have enterprise pricing?",
      reply: null,
      note: "Sales lead",
      handledAt: new Date("2026-01-07T08:30:00.000Z"),
      publishedUrl: null,
    },
  ],
}));

async function trackDb<T>(fn: () => Promise<T>): Promise<T> {
  state.inFlight += 1;
  state.maxInFlight = Math.max(state.maxInFlight, state.inFlight);
  try {
    if (state.queryDelayMs > 0) {
      await new Promise((resolve) => setTimeout(resolve, state.queryDelayMs));
    }
    return await fn();
  } finally {
    state.inFlight -= 1;
  }
}

function sqlText(first: unknown): string {
  if (Array.isArray(first)) return first.join(" ");
  if (first && typeof first === "object" && "strings" in first) {
    const strings = (first as { strings?: readonly string[] }).strings;
    if (Array.isArray(strings)) return strings.join(" ");
  }
  return String(first ?? "");
}

const mockPrisma = vi.hoisted(() => ({
  $transaction: vi.fn(),
  $queryRaw: vi.fn(async (first: unknown) => {
    const sql = sqlText(first);
    if (sql.includes("unread_channel_messages")) {
      return trackDb(async () => [
        {
          count: 2,
          arrivals: [2000, 1000],
          updatedAt: new Date("2026-01-05T09:00:00Z"),
        },
      ]);
    }
    // `findCusoOverviewForMember` runs before the bounded fan-out phase.
    if (sql.includes("botId") && sql.includes("organizationSlug")) {
      return [
        {
          botId: "cccccccc-cccc-4ccc-8ccc-000000000010",
          botCreatedAt: new Date("2026-01-01T09:00:00.000Z"),
          botStatus: "IDLE",
          sharedRoomId: "ffffffff-ffff-4fff-8fff-000000000010",
          ingestTimezone: "America/Los_Angeles",
          versionId: "cmo-v31",
          botWorkspaceId: "bbbbbbbb-bbbb-4bbb-8bbb-000000000010",
          projectId: "aaaaaaaa-aaaa-4aaa-8aaa-000000000010",
          projectWorkspaceId: "bbbbbbbb-bbbb-4bbb-8bbb-000000000010",
          websiteUrl: "https://acme.example",
          cmoPendingAdBudget: null,
          projectName: "CMO.xyz · acme.example",
          projectLogo: null,
          designMdUrl: null,
          sitePlatform: "nextjs",
          presenterFileId: null,
          presenterConsentAt: null,
          cmoVideoSettings: null,
          testCopyOfProjectId: null,
          organizationId: "org-1",
          organizationSlug: "acme",
          memberRole: state.memberRole,
          cmoChannelReviews: state.channelReviews,
          brandBrainBody: null,
          brandBrainUpdatedAt: null,
          brandBrainConfirmedAt: new Date("2026-01-02T09:00:00.000Z"),
        },
      ];
    }
    return trackDb(async () => {
      if (sql.includes("testerCreditsLeft")) {
        state.testerCreditsCalls += 1;
        if (state.testerCreditsError) {
          throw state.testerCreditsError;
        }
        return [{ hasTesterCredits: true, testerCreditsLeft: true }];
      }
      if (sql.includes("ROW_NUMBER()") && sql.includes("isNewest")) {
        await state.onStrategiesResolve?.();
        state.strategyResolved = true;
        return [
          {
            id: "dddddddd-dddd-4ddd-8ddd-000000000010",
            projectId: "aaaaaaaa-aaaa-4aaa-8aaa-000000000010",
            createdAt: new Date("2026-01-05T09:00:00.000Z"),
            updatedAt: new Date("2026-01-05T09:00:00.000Z"),
            authorSokoBotId: "cccccccc-cccc-4ccc-8ccc-000000000010",
            authorUserId: null,
            authorTurnId: null,
            approvedAt: new Date("2026-01-05T09:00:00.000Z"),
            approvedByUserId: "user-1",
            plan: state.strategyPlan,
            monthReview: null,
            isNewest: true,
            inPage: true,
          },
        ];
      }
      if (sql.includes("publishedUrl")) {
        return state.commentsRows;
      }
      if (sql.includes('AS "size"')) {
        return [{ size: 42 }];
      }
      if (sql.includes("assetId")) {
        if (state.mediaJobsError) throw state.mediaJobsError;
        return [];
      }
      if (sql.includes("clock_timestamp()")) {
        return [{ now: new Date("2026-01-07T12:00:00.000Z") }];
      }
      return [];
    });
  }),
  polarSubscription: {
    findFirst: vi.fn(async () =>
      trackDb(async () => ({
        tier: "growth",
        interval: "month",
        status: "active",
        currentPeriodEnd: new Date("2026-02-05T09:00:00.000Z"),
        cancelAtPeriodEnd: false,
        pendingPolarProductId: null,
      })),
    ),
  },
  projectSocialConnection: {
    findMany: vi.fn(async () =>
      trackDb(async () => [
        {
          id: "conn-1",
          provider: "linkedin",
          externalAccountId: "urn:li:organization:1",
          externalHandle: "acme",
          displayName: "Acme",
          status: "active",
        },
      ]),
    ),
  },
  project: {
    findUnique: vi.fn(async () => ({
      id: PROJECT_ID,
      workspaceId: WORKSPACE_ID,
      workspace: { userId: null, organizationId: "org-1" },
    })),
  },
  member: {
    findFirst: vi.fn(async () => null),
  },
  cmoManagedAds: { findFirst: vi.fn(async () => trackDb(async () => null)) },
  projectAdAccount: {
    findMany: vi.fn(async () => trackDb(async () => [])),
  },
  socialPostThreadPart: {
    findMany: vi.fn(async () => trackDb(async () => [])),
  },
  socialPost: {
    groupBy: vi.fn(async () =>
      trackDb(async () => [{ status: "DRAFT", _count: { _all: 1 } }]),
    ),
    aggregate: vi.fn(async () =>
      trackDb(async () => ({
        _count: { _all: 1 },
        _max: {
          updatedAt: APPROVED_AT,
          revision: state.postRevision,
        },
      })),
    ),
    findMany: vi.fn(async () =>
      trackDb(async () => {
        if (!state.strategyResolved) {
          state.postsReadBeforeStrategyResolved = true;
        }
        return [
          {
            id: POST_ID,
            projectId: PROJECT_ID,
            provider: "linkedin",
            text: "Launch note body",
            firstComment: "  Get started: https://example.com/start  " as
              | string
              | null,
            media: [],
            status: "DRAFT",
            lastError: null,
            revision: state.postRevision,
            scheduledAt: SCHEDULED_AT,
            createdAt: APPROVED_AT,
            planning: {
              id: "cal-1",
              title: "Launch note",
              format: "post",
              textAuthored: true,
            },
          },
        ];
      }),
    ),
  },
  cusoEmailAskOptIn: {
    findUnique: vi.fn(async () => trackDb(async () => null)),
  },
  projectSeoSuggestion: {
    findFirst: vi.fn(async () =>
      trackDb(async () => ({
        id: "seo-1",
        title: "Clarify the pricing title",
      })),
    ),
  },
  sokoBotSchedule: {
    findMany: vi.fn(async (args?: { where?: { sokoBotId?: string } }) =>
      trackDb(async () => {
        if (args?.where?.sokoBotId) {
          return state.botSchedules;
        }
        return state.projectSchedules;
      }),
    ),
  },
  marketingStrategy: {
    findFirst: vi.fn(async () =>
      trackDb(async () => ({
        id: STRATEGY_ID,
        projectId: PROJECT_ID,
        createdAt: APPROVED_AT,
        updatedAt: APPROVED_AT,
        authorSokoBotId: "cccccccc-cccc-4ccc-8ccc-000000000010",
        authorUserId: null,
        authorTurnId: null,
        approvedAt: APPROVED_AT,
        approvedByUserId: "user-1",
      })),
    ),
  },
  marketingStrategyFile: {
    findMany: vi.fn(async () => trackDb(async () => [])),
    aggregate: vi.fn(async () =>
      trackDb(async () => ({
        _count: { _all: 0 },
        _max: { updatedAt: null },
      })),
    ),
  },
  projectImageJob: {
    aggregate: vi.fn(async () =>
      trackDb(async () => ({
        _count: { _all: 0 },
        _max: { updatedAt: null },
      })),
    ),
  },
  fileResource: {
    findMany: vi.fn(async () => trackDb(async () => [])),
  },
  sokoBotTurn: {
    findFirst: vi.fn(async () => trackDb(async () => null)),
    findMany: vi.fn(async () => trackDb(async () => [])),
    count: vi.fn(async () => trackDb(async () => 0)),
  },
  user: {
    findUnique: vi.fn(async () =>
      trackDb(async () => ({
        email: "member@acme.example",
        emailVerified: true,
      })),
    ),
  },
}));

vi.mock("@/lib/db/prisma", () => ({
  default: mockPrisma,
}));

vi.mock("@/lib/db/network-scope", () => ({
  createNetworkScope: () => ({
    network: "mainnet",
    sharedDb: mockPrisma,
    networkDb: mockPrisma,
    networkTable: (name: string) => ({ strings: [`"${name}"`], values: [] }),
  }),
  sharedTxAsNetworkDb: () => mockPrisma,
  networkUsesSharedSchema: () => true,
}));

vi.mock("@/config/env", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/config/env")>();
  return {
    ...actual,
    getEnv: () => ({
      ...actual.getEnv(),
      CMO_SUBSCRIPTION_SKIP_ALLOWLIST: state.allowlistEmails,
    }),
  };
});

vi.mock("@/lib/credits/funding", () => ({
  buildCreditsPayload: vi.fn(async () =>
    trackDb(async () => ({
      spendable: 100,
      effective: 100,
      free: 0,
      paid: 100,
    })),
  ),
}));

vi.mock("@/helpers/cmo-waitlist", () => ({
  hasCmoVipFreeMonthEligibility: vi.fn(async () => trackDb(async () => false)),
}));

vi.mock("@/lib/evals/eval-guard", () => ({
  isEvalCusoProject: vi.fn(async () => false),
}));

vi.mock("@/services/cmo-brand-media.service", () => ({
  cmoBrandMedia: vi.fn(async () => null),
}));

vi.mock("@/services/cmo-brand-visual.service", () => ({
  cmoBrandVisual: vi.fn(async () => null),
}));

vi.mock("@/services/cmo-media.service", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/services/cmo-media.service")>();
  return {
    ...actual,
    cmoCalendarMedia: vi.fn(async () => []),
  };
});

vi.mock("@/services/cmo-drafts.service", async (original) => ({
  ...(await original<typeof import("@/services/cmo-drafts.service")>()),
  listCmoDrafts: vi.fn(async () => trackDb(async () => [])),
  cmoReportAttachments: vi.fn(async () => trackDb(async () => new Map())),
}));

vi.mock("@/services/cmo-reports.service", () => ({
  listCmoReports: vi.fn(async () => trackDb(async () => [])),
  readCmoUpdatesRevision: vi.fn(async () => trackDb(async () => "0::::")),
}));

vi.mock("@/services/cmo-hiring.service", () => ({
  cmoLearningState: vi.fn(async () => trackDb(async () => "done")),
  cmoWork: vi.fn(async () => trackDb(async () => null)),
  cmoActivity: vi.fn(async () => trackDb(async () => null)),
}));

vi.mock("@/services/cmo-measurement.service", () => ({
  listCmoMeasurement: vi.fn(async () => trackDb(async () => [])),
  learnCmoSitePlatform: vi.fn(async () => undefined),
}));

vi.mock("@/services/cmo-upgrade.service", () => ({
  cmoUpgradeFor: vi.fn(async () => trackDb(async () => null)),
}));

vi.mock("@/services/cmo-seo-audit.service", () => ({
  cmoSeoAuditRoutine: vi.fn(async () => trackDb(async () => null)),
}));

import { cmoBrandMedia } from "@/services/cmo-brand-media.service";
import { CMO_OVERVIEW_READ_CONCURRENCY } from "@/services/cmo-overview.service";
import {
  listCmoReports,
  readCmoUpdatesRevision,
} from "@/services/cmo-reports.service";

import cmoRouter from "../index";

function createApp(role = "user", { wideEvent = false } = {}) {
  const app = new OpenAPIHonoWithAuth();
  if (wideEvent) {
    app.use(requestId());
    app.use(coreEvlogMiddleware());
  }
  app.use("*", async (c, next) => {
    c.set("isAuthenticated", true);
    c.set("authContext", {
      actor: "user",
      userId: "user-1",
      organizationId: null,
      role,
      authenticationMethod: "oauth",
      oauthClientId: "cmo-oauth-client",
    });
    return await next();
  });
  app.route("/", cmoRouter);
  app.onError(errorHandler);
  return app;
}

describe("GET /v1/cmo/projects/:projectId overview route", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    state.memberRole = "owner";
    state.channelReviews = {};
    state.queryDelayMs = 0;
    state.inFlight = 0;
    state.maxInFlight = 0;
    state.testerCreditsError = null;
    state.testerCreditsCalls = 0;
    state.mediaJobsError = null;
    state.allowlistEmails = [];
    state.botSchedules = [
      {
        systemKey: "cmo-daily-run",
        nextRunAt: new Date("2026-01-07T16:00:00.000Z"),
        enabled: true,
        timezone: "America/Los_Angeles",
      },
    ];
    state.projectSchedules = [
      {
        timezone: "America/Los_Angeles",
        sokoBot: { projectId: PROJECT_ID },
      },
    ];
    state.postRevision = 0;
    state.strategyPlan = basePlan;
    state.strategyResolved = false;
    state.postsReadBeforeStrategyResolved = false;
    state.onStrategiesResolve = null;
  });

  afterEach(() => {
    state.onStrategiesResolve = null;
  });

  it("ignores malformed channel review settings without losing the overview", async () => {
    state.channelReviews = { linkedin: "invalid-date" };
    const response = await createApp().request(`/projects/${PROJECT_ID}`);
    expect(response.status).toBe(200);
    expect((await response.json()).data.channelReviews).toEqual({});
  });

  it.each([
    ["member", 403],
    ["owner", 200],
    ["admin", 200],
  ] as const)(
    "checks the %s role before approving a held strategy post (HTTP %i)",
    async (role, status) => {
      state.memberRole = role;
      state.channelReviews = { linkedin: "always" };
      draftWrites.getSocialPost.mockResolvedValue({
        status: "NEEDS_APPROVAL",
        provider: "linkedin",
        revision: 7,
        marketingStrategyId: STRATEGY_ID,
        scheduledAt: new Date(Date.now() + 86_400_000),
      });
      const response = await createApp().request(
        `/projects/${PROJECT_ID}/drafts/${POST_ID}/approve`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ revision: 7 }),
        },
      );
      expect(response.status).toBe(status);
      expect(draftWrites.approveSocialPost).toHaveBeenCalledTimes(
        status === 200 ? 1 : 0,
      );
      expect(draftWrites.scheduleSocialPost).not.toHaveBeenCalled();
    },
  );

  const posting = (mode: string, network = "LinkedIn") =>
    createApp().request(`/projects/${PROJECT_ID}/channels/${network}/mode`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ mode }),
    });

  it("checks membership and mandatory confirmation before changing publishing permissions", async () => {
    state.memberRole = "member";
    expect((await posting("auto")).status).toBe(403);
    state.memberRole = "owner";
    expect((await posting("auto", "tiktok")).status).toBe(400);
    expect((await posting("review", "unknown")).status).toBe(400);
    expect(mockPrisma.$transaction).not.toHaveBeenCalled();
  });

  it.each(["manual", "dismissed", "parked"])(
    "refuses %s for a channel production never parks",
    async (mode) => {
      state.memberRole = "owner";
      for (const channel of ["newsletter", "meta_ads", "seo"]) {
        expect((await posting(mode, channel)).status).toBe(400);
      }
      expect(mockPrisma.$transaction).not.toHaveBeenCalled();
    },
  );

  it.each(["admin", "owner"])(
    "lets an %s hold only matching scheduled posts and never bulk approves",
    async (role) => {
      state.memberRole = role;
      state.channelReviews = { x: "always" };
      const updateMany = vi.fn();
      const tx = {
        $queryRaw: async () => [{ id: PROJECT_ID }],
        project: {
          findFirst: async () => ({ id: PROJECT_ID }),
          findUniqueOrThrow: async () => ({
            cmoChannelReviews: state.channelReviews,
          }),
          update: async ({
            data,
          }: {
            data: { cmoChannelReviews: Record<string, string> };
          }) => {
            state.channelReviews = data.cmoChannelReviews;
          },
        },
        socialPost: { updateMany },
      };
      mockPrisma.$transaction.mockImplementation(async (run) => run(tx));
      const now = Date.now();
      const response = await posting("review-week");
      expect(response.status).toBe(200);
      const { data } = await response.json();
      const until = new Date(data.channelReviews.linkedin);
      expect(until.getTime()).toBeGreaterThanOrEqual(now + 7 * 86_400_000);
      expect(until.getTime()).toBeLessThanOrEqual(Date.now() + 7 * 86_400_000);
      expect(updateMany).toHaveBeenCalledWith({
        where: {
          projectId: PROJECT_ID,
          OR: [
            { marketingStrategyId: { not: null } },
            { planning: { path: ["commercialJobId"], not: Prisma.AnyNull } },
          ],
          provider: { equals: "linkedin", mode: "insensitive" },
          status: "SCHEDULED",
          scheduledAt: { lt: until },
        },
        data: { status: "NEEDS_APPROVAL", revision: { increment: 1 } },
      });
      expect((await posting("review")).status).toBe(200);
      expect(state.channelReviews).toEqual({ x: "always", linkedin: "always" });
      expect((await posting("auto")).status).toBe(200);
      expect(state.channelReviews).toEqual({ x: "always" });
      expect(updateMany).toHaveBeenCalledTimes(2);
    },
  );

  it("returns populated overview including joined comments, post revisions, and billing", async () => {
    state.postRevision = 2;
    const response = await createApp().request(`/projects/${PROJECT_ID}`);
    expect(response.status).toBe(200);
    const { data } = await response.json();

    expect(data.projectId).toBe(PROJECT_ID);
    expect(data.workspaceId).toBe(WORKSPACE_ID);
    expect(data.seoReview).toEqual({
      id: "seo-1",
      title: "Clarify the pricing title",
    });
    expect(data.sokoBotId).toBe(BOT_ID);
    expect(data.roomId).toBe(ROOM_ID);
    expect(data.chatUnreadCount).toBe(2);
    expect(data.chatUnreadAt).toEqual([2000, 1000]);
    expect(data.chatRoomRevision).toBe("2026-01-05T09:00:00.000Z");
    expect(mockPrisma.$queryRaw).toHaveBeenCalledWith(
      expect.objectContaining({
        values: expect.arrayContaining([ROOM_ID, "user-1"]),
      }),
    );
    expect(data.strategyVersion?.id).toBe(STRATEGY_ID);
    expect(data.mailingListSize).toBe(42);
    expect(data.postRevisions).toEqual({ [POST_ID]: 2 });
    expect(data.comments).toEqual([
      expect.objectContaining({
        id: "comment-1",
        network: "x",
        status: "replied",
        author: "Alice",
        reply: "Thanks Alice!",
        postUrl: "https://x.com/acme/status/123",
      }),
      expect.objectContaining({
        id: "comment-2",
        network: "linkedin",
        status: "owner",
        author: "Bob",
        note: "Sales lead",
        postUrl: null,
      }),
    ]);
    expect(data.billing.hasTesterCredits).toBe(true);
    // approvedStrategy is deduplicated on the wire when approved.id === newest.id.
    expect(data.approvedStrategy).toBeNull();
    expect(data.strategy?.calendar[0]).toMatchObject({
      id: POST_ID,
      firstComment: "Get started: https://example.com/start",
      date: "2026-01-07",
      time: "17:00",
    });
    expect(data.calendarRevision).toBeTruthy();
    expect(data.updatesRevision).toBe("0::::");
    expect(cmoBrandMedia).not.toHaveBeenCalled();
  });

  it("produces no unhandled rejection when the Tester-credit read fails for a non-allowlisted user", async () => {
    state.allowlistEmails = ["other@acme.example"];
    state.testerCreditsError = new Error("tester credit query failed");
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => {
      unhandled.push(reason);
    };
    process.on("unhandledRejection", onUnhandled);
    try {
      const response = await createApp().request(`/projects/${PROJECT_ID}`);
      expect(response.status).toBe(500);
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(unhandled).toEqual([]);
      expect(state.testerCreditsCalls).toBe(1);
    } finally {
      process.off("unhandledRejection", onUnhandled);
    }
  });

  it("returns waiting production when the approved plan cannot be parsed", async () => {
    state.strategyPlan = {};
    state.mediaJobsError = new Error("media jobs query failed");

    const response = await createApp().request(`/projects/${PROJECT_ID}`);
    expect(response.status).toBe(200);
    const { data } = await response.json();

    expect(data.production.state).toBe("waiting");
    expect(
      mockPrisma.$queryRaw.mock.calls.some(([sql]) =>
        sqlText(sql).includes("assetId"),
      ),
    ).toBe(false);
  });

  it("reads approved calendar posts only after the approved strategy resolves so fresh same-ID strategy sees revision 1", async () => {
    state.postRevision = 0;
    state.onStrategiesResolve = async () => {
      await new Promise<void>((resolve) => setImmediate(resolve));
      // Simulate a concurrent write committing revision 1 on the same strategy
      // before the strategy read completes.
      state.postRevision = 1;
    };
    const response = await createApp().request(`/projects/${PROJECT_ID}`);
    expect(response.status).toBe(200);
    const { data } = await response.json();

    expect(state.postsReadBeforeStrategyResolved).toBe(false);
    expect(data.postRevisions).toEqual({ [POST_ID]: 1 });
  });

  it("uses the hiring zone for both the preview and Calendar before any rhythm exists", async () => {
    state.botSchedules = [];
    state.projectSchedules = [];
    const response = await createApp().request(`/projects/${PROJECT_ID}`);
    const { data } = await response.json();
    expect(data.timeZone).toBe("America/Los_Angeles");
    expect(data.strategy.calendar[0]).toMatchObject({
      date: "2026-01-07",
      time: "17:00",
    });
  });

  it("keeps project-wide timezone resolution when only a prior bot has a project rhythm", async () => {
    state.botSchedules = [];
    state.projectSchedules = [
      {
        timezone: "America/Los_Angeles",
        sokoBot: { projectId: PROJECT_ID },
      },
    ];
    const response = await createApp().request(`/projects/${PROJECT_ID}`);
    expect(response.status).toBe(200);
    const { data } = await response.json();

    expect(data.approvedStrategy).toBeNull();
    expect(data.strategy?.calendar[0]).toMatchObject({
      id: POST_ID,
      date: "2026-01-07",
      time: "17:00",
    });
  });

  it("serves lightweight /shell without loading social posts, reports, or brandMedia", async () => {
    state.postRevision = 3;
    const response = await createApp().request(`/projects/${PROJECT_ID}/shell`);
    expect(response.status).toBe(200);
    const { data } = await response.json();

    expect(data.projectId).toBe(PROJECT_ID);
    expect(data.chatUnreadCount).toBe(2);
    expect(data.chatUnreadAt).toEqual([2000, 1000]);
    expect(data.chatRoomRevision).toBe("2026-01-05T09:00:00.000Z");
    expect(data.calendarRevision).toContain("|3|");
    expect(data.seoReview).toEqual({
      id: "seo-1",
      title: "Clarify the pricing title",
    });
    expect(data.updatesRevision).toBe("0::::");
    expect(data).not.toHaveProperty("strategy");
    expect(data).not.toHaveProperty("approvedStrategy");
    expect(data).not.toHaveProperty("updates");
    expect(data).not.toHaveProperty("brandMedia");
    expect(mockPrisma.socialPost.findMany).not.toHaveBeenCalled();
    expect(listCmoReports).not.toHaveBeenCalled();
    expect(cmoBrandMedia).not.toHaveBeenCalled();
  });

  it("keeps a live post published while exposing a failed reply and the current retry revision", async () => {
    const [row] = await mockPrisma.socialPost.findMany();
    if (!row) throw new Error("Expected the calendar post");
    const live = {
      ...row,
      status: "PUBLISHED",
      firstCommentStatus: "failed",
      publishedUrl: "https://www.linkedin.com/posts/live",
    };
    mockPrisma.socialPost.findMany.mockResolvedValueOnce([live]);
    const response = await createApp().request(
      `/projects/${PROJECT_ID}/calendar`,
    );
    expect(response.status).toBe(200);
    const { data } = await response.json();
    expect(data.strategy.calendar[0]).toMatchObject({
      status: "published",
      firstComment: "Get started: https://example.com/start",
      firstCommentStatus: "failed",
      publishedUrl: live.publishedUrl,
    });
    expect(data.postRevisions[POST_ID]).toBe(live.revision);
  });
  it("puts the /calendar read's phase times on the request event", async () => {
    const response = await createApp("user", { wideEvent: true }).request(
      `/projects/${PROJECT_ID}/calendar`,
    );
    expect(response.status).toBe(200);
    const ms = expect.any(Number);
    expect(coreLogEvents().at(-1)?.cmoCalendarRead).toEqual({
      contextMs: ms,
      strategiesMs: ms,
      revisionMs: ms,
      postsStartMs: ms,
      postsMs: ms,
      channelsMs: ms,
      calendarMs: ms,
      commercialsMs: ms,
      productionMs: ms,
      readMs: ms,
      buildMs: ms,
      validateMs: ms,
      stringifyMs: ms,
      entries: 1,
      posts: 1,
    });
  });

  it("windows /calendar entries and postRevisions when from/to query params are given", async () => {
    state.postRevision = 4;
    const inRange = await createApp().request(
      `/projects/${PROJECT_ID}/calendar?from=2026-01-01&to=2026-01-31`,
    );
    expect(inRange.status).toBe(200);
    const inBody = await inRange.json();
    expect(inBody.data.strategy?.calendar[0].firstComment).toBe(
      "Get started: https://example.com/start",
    );
    expect(inBody.data.strategy?.calendar).toHaveLength(1);
    expect(inBody.data.approvedStrategy).toBeNull();
    expect(inBody.data.postRevisions).toEqual({ [POST_ID]: 4 });
    expect(inBody.data.calendarRevision).toContain("|4|");

    const outOfRange = await createApp().request(
      `/projects/${PROJECT_ID}/calendar?from=2026-02-01&to=2026-02-28`,
    );
    expect(outOfRange.status).toBe(200);
    const outBody = await outOfRange.json();
    expect(outBody.data.strategy?.calendar).toEqual([]);
    expect(outBody.data.postRevisions).toEqual({});
  });

  it("serves paginated /updates with nextCursor, nextCursorId, and updatesRevision", async () => {
    const UPD_2 = "11111111-1111-4111-8111-000000000002";
    const UPD_1 = "11111111-1111-4111-8111-000000000001";
    vi.mocked(listCmoReports).mockResolvedValueOnce([
      {
        id: UPD_2,
        kind: "weekly",
        headline: "Week 2",
        done: [],
        upNext: [],
        changes: [],
        at: "2026-01-14T10:00:00.000Z",
        turnId: null,
      },
      {
        id: UPD_1,
        kind: "weekly",
        headline: "Week 1",
        done: [],
        upNext: [],
        changes: [],
        at: "2026-01-14T10:00:00.000Z",
        turnId: null,
      },
    ]);
    const response = await createApp().request(
      `/projects/${PROJECT_ID}/updates?limit=1`,
    );
    expect(response.status).toBe(200);
    const { data } = await response.json();
    expect(data.updates).toHaveLength(1);
    expect(data.updates[0].id).toBe(UPD_2);
    expect(data.nextCursor).toBe("2026-01-14T10:00:00.000Z");
    expect(data.nextCursorId).toBe(UPD_2);
    expect(data.updatesRevision).toBe("0::::");

    // Second page passes both before and beforeId so tied timestamps are never dropped.
    vi.mocked(listCmoReports).mockResolvedValueOnce([
      {
        id: UPD_1,
        kind: "weekly",
        headline: "Week 1",
        done: [],
        upNext: [],
        changes: [],
        at: "2026-01-14T10:00:00.000Z",
        turnId: null,
      },
    ]);
    const page2 = await createApp().request(
      `/projects/${PROJECT_ID}/updates?limit=1&before=${encodeURIComponent(data.nextCursor)}&beforeId=${encodeURIComponent(data.nextCursorId)}`,
    );
    expect(page2.status).toBe(200);
    const page2Body = await page2.json();
    expect(page2Body.data.updates.map((u: { id: string }) => u.id)).toEqual([
      UPD_1,
    ]);
    expect(listCmoReports).toHaveBeenLastCalledWith(
      BOT_ID,
      2,
      expect.anything(),
      {
        before: new Date("2026-01-14T10:00:00.000Z"),
        beforeId: UPD_2,
      },
    );
  });

  it("denies non-members with 404 across /shell, /calendar, /updates, and /brand-media", async () => {
    mockPrisma.$queryRaw.mockImplementationOnce(async () => []);
    expect(
      (await createApp().request(`/projects/${PROJECT_ID}/shell`)).status,
    ).toBe(404);
    mockPrisma.$queryRaw.mockImplementationOnce(async () => []);
    expect(
      (await createApp().request(`/projects/${PROJECT_ID}/calendar`)).status,
    ).toBe(404);
    mockPrisma.$queryRaw.mockImplementationOnce(async () => []);
    expect(
      (await createApp().request(`/projects/${PROJECT_ID}/updates`)).status,
    ).toBe(404);
    mockPrisma.$queryRaw.mockImplementationOnce(async () => []);
    expect(
      (await createApp().request(`/projects/${PROJECT_ID}/brand-media`)).status,
    ).toBe(404);
    expect(mockPrisma.projectSeoSuggestion.findFirst).not.toHaveBeenCalled();
    expect(mockPrisma.socialPost.findMany).not.toHaveBeenCalled();
    expect(listCmoReports).not.toHaveBeenCalled();
    expect(cmoBrandMedia).not.toHaveBeenCalled();
  });

  it("preserves 60-report history in monolithic overview", async () => {
    const response = await createApp().request(`/projects/${PROJECT_ID}`);
    expect(response.status).toBe(200);
    expect(listCmoReports).toHaveBeenCalledWith(BOT_ID, 60);
  });

  it("reads calendarRevision before calendar posts so concurrent writes never pair stale payload with a newer token", async () => {
    const order: string[] = [];
    mockPrisma.socialPost.aggregate.mockImplementationOnce(async () => {
      order.push("revision");
      return {
        _count: { _all: 1 },
        _max: { updatedAt: APPROVED_AT, revision: 1 },
      };
    });
    mockPrisma.socialPost.findMany.mockImplementationOnce(async () => {
      order.push("posts");
      state.postRevision = 2;
      return [
        {
          id: POST_ID,
          projectId: PROJECT_ID,
          provider: "linkedin",
          text: "Launch note",
          firstComment: null,
          media: [],
          status: "SCHEDULED",
          lastError: null,
          revision: 2,
          scheduledAt: SCHEDULED_AT,
          createdAt: APPROVED_AT,
          planning: {
            id: "cal-1",
            title: "Launch note",
            format: "post",
            textAuthored: true,
          },
        },
      ];
    });

    const response = await createApp().request(
      `/projects/${PROJECT_ID}/calendar`,
    );
    expect(response.status).toBe(200);
    const { data } = await response.json();
    expect(order).toEqual(["revision", "posts"]);
    expect(data.strategy.calendar[0]).not.toHaveProperty("firstComment");
    // Token reflects pre-write revision 1 (never newer than payload).
    expect(data.calendarRevision).toContain("|1|");
  });

  it("reads updatesRevision before listing reports on /updates", async () => {
    const order: string[] = [];
    vi.mocked(readCmoUpdatesRevision).mockImplementationOnce(async () => {
      order.push("revision");
      return "1:upd-1:2026-01-07T10:00:00.000Z::";
    });
    vi.mocked(listCmoReports).mockImplementationOnce(async () => {
      order.push("list");
      return [];
    });

    const response = await createApp().request(
      `/projects/${PROJECT_ID}/updates`,
    );
    expect(response.status).toBe(200);
    expect(order).toEqual(["revision", "list"]);
  });

  it("serves onboarding /brand-media on demand", async () => {
    vi.mocked(cmoBrandMedia).mockResolvedValueOnce({
      capturedAt: "2026-01-05T09:00:00.000Z",
      pages: [],
      sections: [],
      competitors: [],
      pictures: [],
      logos: { logo: null, dark: null, mark: null },
    });
    const response = await createApp().request(
      `/projects/${PROJECT_ID}/brand-media`,
    );
    expect(response.status).toBe(200);
    const { data } = await response.json();
    expect(cmoBrandMedia).toHaveBeenCalledTimes(1);
    expect(data.brandMedia?.capturedAt).toBe("2026-01-05T09:00:00.000Z");
  });

  it("bounds concurrent DB read fan-out per overview call", async () => {
    state.queryDelayMs = 10;
    const response = await createApp().request(`/projects/${PROJECT_ID}`);
    expect(response.status).toBe(200);

    // Every limited overview read shares `CMO_OVERVIEW_READ_CONCURRENCY`; even
    // allowing for internal 2-3 query helpers (billing/production), total
    // concurrent reads stay well below the old 20+ unbounded burst.
    expect(state.maxInFlight).toBeLessThanOrEqual(
      CMO_OVERVIEW_READ_CONCURRENCY + 4,
    );
  });

  it("exposes canAdminRestart strictly from platform admin role on overview and shell", async () => {
    const userOverview = await createApp("user").request(
      `/projects/${PROJECT_ID}`,
    );
    expect(userOverview.status).toBe(200);
    expect((await userOverview.json()).data.canAdminRestart).toBe(false);

    const adminOverview = await createApp("admin").request(
      `/projects/${PROJECT_ID}`,
    );
    expect(adminOverview.status).toBe(200);
    expect((await adminOverview.json()).data.canAdminRestart).toBe(true);

    const userShell = await createApp("user").request(
      `/projects/${PROJECT_ID}/shell`,
    );
    expect(userShell.status).toBe(200);
    expect((await userShell.json()).data.canAdminRestart).toBe(false);

    const adminShell = await createApp("user,admin").request(
      `/projects/${PROJECT_ID}/shell`,
    );
    expect(adminShell.status).toBe(200);
    expect((await adminShell.json()).data.canAdminRestart).toBe(true);
  });
});
