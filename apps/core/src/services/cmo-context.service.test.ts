import type { SokoBotVersion } from "@sokosumi/soko-bot";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { expectCoreLog } from "@/test/core-log";
import {
  connectionFindMany,
  cusoFind,
  fileLinkFindMany,
  messageFindMany,
  polarSubscriptionFindFirst,
  postFindMany,
  projectFindMany,
  projectFindUnique,
  resetCmoServiceMocks,
  seedStrategy,
  strategy,
  subscriptionFindFirst,
} from "@/test-fixtures/cmo-service";

const readDesignMd = vi.hoisted(() => vi.fn());
const versionOverride = vi.hoisted(() => ({
  current: null as SokoBotVersion | null,
}));
vi.mock("@sokosumi/soko-bot", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@sokosumi/soko-bot")>();
  return {
    ...actual,
    getSokoBotVersion: (id?: string | null) =>
      versionOverride.current ?? actual.getSokoBotVersion(id),
  };
});
const recentCompetitorMoves = vi.hoisted(() =>
  vi.fn(async () => [] as unknown[]),
);
const buildDailyTrendPacket = vi.hoisted(() =>
  vi.fn(async () => ({ markdown: "", breakoutCount: 0, risingFormatCount: 0 })),
);
const buildMonthlyTrendPacket = vi.hoisted(() =>
  vi.fn(async () => ({ markdown: "", breakoutCount: 0, risingFormatCount: 0 })),
);
const buildWeeklyTrendPacket = vi.hoisted(() =>
  vi.fn(async () => ({ markdown: "", breakoutCount: 0, risingFormatCount: 0 })),
);
const buildDailySignalsPacket = vi.hoisted(() =>
  vi.fn(async () => ({
    markdown: null as string | null,
    winners: [] as unknown[],
    adAlerts: [] as unknown[],
  })),
);
const buildDailyNewsPacket = vi.hoisted(() =>
  vi.fn(async () => ({ markdown: "", itemCount: 0, refreshed: false })),
);
vi.mock("@/services/competitor-feed.service", () => ({
  recentCompetitorMoves,
}));
vi.mock("@/services/cmo-trend-packet.service", () => ({
  buildDailyTrendPacket,
  buildMonthlyTrendPacket,
  buildWeeklyTrendPacket,
}));
vi.mock("@/services/cmo-daily-news.service", () => ({
  buildDailyNewsPacket,
}));
vi.mock("@/services/cmo-daily-signals.service", () => ({
  buildDailySignalsPacket,
}));
vi.mock("@/lib/design-md-blob", () => ({
  readDesignMdContent: readDesignMd,
  uploadDesignMdContent: vi.fn(),
}));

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

import {
  CMO_CONTEXT_BUDGET_BYTES,
  fitCmoMarketingContext,
  fullCmoMarketingContext,
  loadCmoMarketingContext,
} from "./cmo-context.service";

beforeEach(resetCmoServiceMocks);

describe("loadCmoMarketingContext", () => {
  it("gives Cuso the Project's logo, DESIGN.md and Brand research pictures", async () => {
    const { loadCmoMarketingContext } = await import("./cmo-context.service");
    cusoFind.mockResolvedValue({
      sokoBotId: "bot-1",
      projectId: "project-1",
      brandBrain: null,
      mockPlan: null,
      updates: [],
    });
    subscriptionFindFirst.mockResolvedValue(null);
    connectionFindMany.mockResolvedValue([]);
    projectFindUnique.mockResolvedValue({
      logo: "https://blob.example/logo.png",
      designMdUrl: "https://blob.example/DESIGN.md",
    });
    readDesignMd.mockResolvedValue('---\nname: Acme\n---\nPrimary: "#ff6a00"');
    const research = "drive/organizations/org-1/Brand research";
    fileLinkFindMany.mockResolvedValue([
      {
        resource: {
          id: "f-shoe",
          sourceId: `${research}/Pictures/01-red-shoe.jpg`,
        },
      },
      { resource: { id: "f-home", sourceId: `${research}/home.jpg` } },
    ]);

    const context = await loadCmoMarketingContext("bot-1");

    expect(context).toMatchObject({
      brandLook: {
        logoUrl: "https://blob.example/logo.png",
        designMd: '---\nname: Acme\n---\nPrimary: "#ff6a00"',
      },
      brandPictures: [
        { fileId: "f-home", alt: "Home page screenshot" },
        { fileId: "f-shoe", alt: "red shoe" },
      ],
      writingSkills: expect.arrayContaining([
        expect.objectContaining({ id: "brand-voice", name: "Brand voice" }),
        expect.objectContaining({ id: "linkedin", use: expect.any(String) }),
      ]),
    });
    expect(context).not.toHaveProperty("brandVisual");
    // The list names each skill; read_writing_skill brings its words.
    expect(JSON.stringify(context?.writingSkills)).not.toContain(
      "## Before you save",
    );
    expect(projectFindUnique).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: "project-1" } }),
    );
  });

  it("includes trend-adaptation in writingSkills only when version.trendRadar is enabled", async () => {
    const { getSokoBotVersion } = await import("@sokosumi/soko-bot");
    cusoFind.mockResolvedValue({
      sokoBotId: "bot-1",
      projectId: "project-1",
      brandBrain: null,
      mockPlan: null,
      updates: [],
    });
    subscriptionFindFirst.mockResolvedValue(null);
    connectionFindMany.mockResolvedValue([]);
    projectFindUnique.mockResolvedValue({ logo: null, designMdUrl: null });
    fileLinkFindMany.mockResolvedValue([]);

    const baseVersion = getSokoBotVersion("cmo-v29");
    try {
      versionOverride.current = { ...baseVersion };
      const withoutFlag = await loadCmoMarketingContext("bot-1");
      expect(JSON.stringify(withoutFlag?.writingSkills)).not.toContain(
        "trend-adaptation",
      );

      versionOverride.current = { ...baseVersion, trendRadar: true };
      const withFlag = await loadCmoMarketingContext("bot-1");
      expect(withFlag?.writingSkills).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            id: "trend-adaptation",
            name: "Adapting breakout trends",
          }),
        ]),
      );
    } finally {
      versionOverride.current = null;
    }
  });

  it("includes viral-storytelling in writingSkills only when version.launchVideoStorytelling is enabled", async () => {
    const { getSokoBotVersion } = await import("@sokosumi/soko-bot");
    cusoFind.mockResolvedValue({
      sokoBotId: "bot-1",
      projectId: "project-1",
      brandBrain: null,
      mockPlan: null,
      updates: [],
    });
    subscriptionFindFirst.mockResolvedValue(null);
    connectionFindMany.mockResolvedValue([]);
    projectFindUnique.mockResolvedValue({ logo: null, designMdUrl: null });
    fileLinkFindMany.mockResolvedValue([]);

    const baseVersion = getSokoBotVersion("cmo-v29");
    try {
      versionOverride.current = { ...baseVersion };
      const withoutFlag = await loadCmoMarketingContext("bot-1");
      expect(JSON.stringify(withoutFlag?.writingSkills)).not.toContain(
        "viral-storytelling",
      );

      versionOverride.current = {
        ...baseVersion,
        launchVideoStorytelling: true,
      };
      const withFlag = await loadCmoMarketingContext("bot-1");
      expect(withFlag?.writingSkills).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            id: "viral-storytelling",
            name: "Short-form video storytelling",
          }),
        ]),
      );
    } finally {
      versionOverride.current = null;
    }
  });

  it("includes marketing-council in writingSkills only when version.marketingCouncil is enabled", async () => {
    const { getSokoBotVersion } = await import("@sokosumi/soko-bot");
    cusoFind.mockResolvedValue({
      sokoBotId: "bot-1",
      projectId: "project-1",
      brandBrain: null,
      mockPlan: null,
      updates: [],
    });
    subscriptionFindFirst.mockResolvedValue(null);
    connectionFindMany.mockResolvedValue([]);
    projectFindUnique.mockResolvedValue({ logo: null, designMdUrl: null });
    fileLinkFindMany.mockResolvedValue([]);

    const baseVersion = getSokoBotVersion("cmo-v29");
    try {
      versionOverride.current = { ...baseVersion };
      const withoutFlag = await loadCmoMarketingContext("bot-1");
      expect(JSON.stringify(withoutFlag?.writingSkills)).not.toContain(
        "marketing-council",
      );

      versionOverride.current = {
        ...baseVersion,
        marketingCouncil: true,
      };
      const withFlag = await loadCmoMarketingContext("bot-1");
      expect(withFlag?.writingSkills).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            id: "marketing-council",
            name: "Marketing Council",
          }),
        ]),
      );
    } finally {
      versionOverride.current = null;
    }
  });
});

describe("buildCmoBeatPacket", () => {
  it("stays well under the message limit with a long plan", async () => {
    const { buildCmoBeatPacket } = await import("./cmo-context.service");
    const long = "x".repeat(2_000);
    cusoFind.mockResolvedValue({
      userId: "user-1",
      workspaceId: "ws-1",
      projectId: "project-1",
      businessName: "Acme",
      websiteUrl: "https://acme.io",
      goals: "More leads",
      brandBrain: { summary: long },
      updates: [],
    });
    seedStrategy(
      {
        ...strategy,
        calendar: Array.from({ length: 30 }, (_, index) => ({
          ...strategy.calendar[0],
          id: `e${index}`,
          title: long,
        })),
      },
      { approvedAt: new Date("2026-10-01T09:00:00Z") },
    );
    polarSubscriptionFindFirst.mockResolvedValue({ id: "sub-1" });
    connectionFindMany.mockResolvedValue([]);
    postFindMany.mockResolvedValue([]);
    const { packet, skip } = await buildCmoBeatPacket(
      "bot-1",
      new Date("2026-10-06T07:00:00Z"),
      "cmo-daily-run",
    );
    expect(skip).toBe(false);
    expect(packet).toContain("workspace.marketing");
    expect(packet.length).toBeLessThan(5_000);
  });

  it("skips the daily run while the owner has paused the month", async () => {
    const { buildCmoBeatPacket } = await import("./cmo-context.service");
    cusoFind.mockResolvedValue({
      userId: "user-1",
      workspaceId: "ws-1",
      projectId: "project-1",
      businessName: "Acme",
      websiteUrl: "https://acme.io",
      goals: "More leads",
      brandBrain: { summary: "Acme" },
      updates: [],
      productionPausedAt: new Date("2026-10-05T07:00:00Z"),
    });
    seedStrategy(strategy, { approvedAt: new Date("2026-10-01T09:00:00Z") });
    expect(
      await buildCmoBeatPacket(
        "bot-1",
        new Date("2026-10-06T07:00:00Z"),
        "cmo-daily-run",
      ),
    ).toEqual({ packet: "", skip: true });
  });

  it("skips every rhythm of an unpaid Cuso before it buys news", async () => {
    const { getSokoBotVersion } =
      await vi.importActual<typeof import("@sokosumi/soko-bot")>(
        "@sokosumi/soko-bot",
      );
    versionOverride.current = {
      ...getSokoBotVersion("cmo-v42"),
      editorialCraft: true,
    };
    const { buildCmoBeatPacket } = await import("./cmo-context.service");
    const billing = await import("./cmo-billing.service");
    const paid = vi.spyOn(billing, "isCmoSubscribed").mockResolvedValue(false);
    try {
      cusoFind.mockResolvedValue({
        userId: "user-1",
        workspaceId: "ws-1",
        projectId: "project-1",
        businessName: "Acme",
        websiteUrl: "https://acme.io",
        goals: "More leads",
        brandBrain: { summary: "Acme" },
        updates: [],
      });
      seedStrategy(strategy, { approvedAt: new Date("2026-10-01T09:00:00Z") });
      connectionFindMany.mockResolvedValue([]);
      postFindMany.mockResolvedValue([]);
      const now = new Date("2026-10-06T07:00:00Z");
      buildDailyNewsPacket.mockClear();
      for (const key of [
        "cmo-daily-run",
        "cmo-weekly-review",
        "cmo-monthly-strategy",
        "cmo-brand-refresh",
      ] as const)
        expect(await buildCmoBeatPacket("bot-1", now, key)).toEqual({
          packet: "",
          skip: true,
        });
      expect(buildDailyNewsPacket).not.toHaveBeenCalled();

      paid.mockResolvedValue(true);
      const daily = await buildCmoBeatPacket("bot-1", now, "cmo-daily-run");
      expect(daily.skip).toBe(false);
      expect(buildDailyNewsPacket).toHaveBeenCalledTimes(1);
    } finally {
      paid.mockRestore();
      versionOverride.current = null;
    }
  });

  it.each([
    { change: "ends", before: true, after: false },
    { change: "starts", before: false, after: true },
  ])(
    "follows a subscription that $change while the packet's sources are read",
    async ({ before, after }) => {
      const { buildCmoBeatPacket } = await import("./cmo-context.service");
      const billing = await import("./cmo-billing.service");
      const paid = vi
        .spyOn(billing, "isCmoSubscribed")
        .mockResolvedValueOnce(before)
        .mockResolvedValue(after);
      try {
        cusoFind.mockResolvedValue({
          userId: "user-1",
          workspaceId: "ws-1",
          projectId: "project-1",
          businessName: "Acme",
          websiteUrl: "https://acme.io",
          goals: "More leads",
          brandBrain: { summary: "Acme" },
          updates: [],
        });
        seedStrategy(strategy, {
          approvedAt: new Date("2026-10-01T09:00:00Z"),
        });
        connectionFindMany.mockResolvedValue([]);
        postFindMany.mockResolvedValue([]);
        const { skip } = await buildCmoBeatPacket(
          "bot-1",
          new Date("2026-10-06T07:00:00Z"),
          "cmo-daily-run",
        );
        expect(skip).toBe(!after);
      } finally {
        paid.mockRestore();
      }
    },
  );

  it("includes Search recommendations in the paid weekly review only", async () => {
    const { buildCmoBeatPacket } = await import("./cmo-context.service");
    const billing = await import("./cmo-billing.service");
    const tuning = await import("./cmo-ad-tuning.service");
    const paid = vi.spyOn(billing, "isCmoSubscribed").mockResolvedValue(true);
    const review = vi
      .spyOn(tuning, "weeklySearchPacket")
      .mockResolvedValue("Exclude the exact search trial jobs");
    try {
      cusoFind.mockResolvedValue({
        userId: "user-1",
        workspaceId: "ws-1",
        projectId: "project-1",
        businessName: "Acme",
        websiteUrl: "https://acme.io",
        goals: "More leads",
        brandBrain: { summary: "Acme" },
        updates: [],
      });
      seedStrategy(
        {
          ...strategy,
          ads: {
            monthly: 300,
            currency: "EUR",
            expect: "Orders",
            without: "Organic",
          },
        },
        { approvedAt: new Date("2026-10-02T08:00:00Z") },
      );
      connectionFindMany.mockResolvedValue([]);
      postFindMany.mockResolvedValue([]);
      const now = new Date("2026-10-12T08:00:00Z");
      await buildCmoBeatPacket("bot-1", now, "cmo-daily-run");
      const { packet } = await buildCmoBeatPacket(
        "bot-1",
        now,
        "cmo-weekly-review",
      );
      expect(packet).toContain("Exclude the exact search trial jobs");
      paid.mockResolvedValue(false);
      await buildCmoBeatPacket("bot-1", now, "cmo-weekly-review");
      expect(review).toHaveBeenCalledTimes(1);
    } finally {
      paid.mockRestore();
      review.mockRestore();
    }
  });

  it("dates the weekly review and lists only what went out last week", async () => {
    // entry.fyi, 23 November: the review read December's drafts as last week.
    const { buildCmoBeatPacket } = await import("./cmo-context.service");
    cusoFind.mockResolvedValue({
      userId: "user-1",
      workspaceId: "ws-1",
      projectId: "project-1",
      businessName: "Acme",
      websiteUrl: "https://acme.io",
      goals: "More leads",
      brandBrain: { summary: "Acme" },
      updates: [],
    });
    seedStrategy(strategy, { approvedAt: new Date("2026-11-01T09:00:00Z") });
    polarSubscriptionFindFirst.mockResolvedValue({ id: "sub-1" });
    connectionFindMany.mockResolvedValue([]);
    postFindMany.mockResolvedValue([
      {
        id: "post-1",
        provider: "x",
        status: "PUBLISHED",
        scheduledAt: new Date("2026-11-18T10:00:00Z"),
        publishedAt: new Date("2026-11-18T10:00:05Z"),
        publishedUrl: "https://x.com/acme/status/1",
        text: "Shipped on Wednesday",
      },
    ]);

    const { packet } = await buildCmoBeatPacket(
      "bot-1",
      new Date("2026-11-23T08:00:00Z"),
      "cmo-weekly-review",
    );

    expect(packet).toContain(
      "## Today: 2026-11-23. Last week: 2026-11-16 to 2026-11-22.",
    );
    expect(packet).toContain(
      "## Social posts published last week (2026-11-16 to 2026-11-22)",
    );
    expect(packet).not.toContain("last 14 days");
    expect(postFindMany).toHaveBeenLastCalledWith(
      expect.objectContaining({
        where: {
          projectId: "project-1",
          status: "PUBLISHED",
          publishedAt: {
            gte: new Date("2026-11-16T00:00:00Z"),
            lt: new Date("2026-11-23T00:00:00Z"),
          },
        },
      }),
    );
  });

  it("injects trend packets on monthly and weekly beats ONLY when trendRadar is enabled and runs zero trend queries on cmo-v29", async () => {
    const { getSokoBotVersion } = await import("@sokosumi/soko-bot");
    const { buildCmoBeatPacket } = await import("./cmo-context.service");
    const now = new Date("2026-11-23T08:00:00Z");

    cusoFind.mockResolvedValue({
      userId: "user-1",
      workspaceId: "ws-1",
      projectId: "project-1",
      businessName: "Acme",
      websiteUrl: "https://acme.io",
      goals: "More leads",
      brandBrain: { summary: "Acme" },
      updates: [],
    });
    seedStrategy(strategy, { approvedAt: new Date("2026-11-01T09:00:00Z") });
    polarSubscriptionFindFirst.mockResolvedValue({ id: "sub-1" });
    connectionFindMany.mockResolvedValue([]);
    postFindMany.mockResolvedValue([]);
    buildMonthlyTrendPacket.mockClear();
    buildWeeklyTrendPacket.mockClear();

    // Base cmo-v29: zero Trend Radar queries and identical output.
    versionOverride.current = getSokoBotVersion("cmo-v29");
    try {
      const offMonthly = await buildCmoBeatPacket(
        "bot-1",
        now,
        "cmo-monthly-strategy",
      );
      const offWeekly = await buildCmoBeatPacket(
        "bot-1",
        now,
        "cmo-weekly-review",
      );
      expect(buildMonthlyTrendPacket).not.toHaveBeenCalled();
      expect(buildWeeklyTrendPacket).not.toHaveBeenCalled();
      expect(offMonthly.packet).not.toContain("What's Working Right Now");
      expect(offWeekly.packet).not.toContain("This Week's Trend Signals");

      // Opt-in trendRadar: true injects monthly + weekly trend packets and skips daily runs.
      versionOverride.current = {
        ...getSokoBotVersion("cmo-v29"),
        trendRadar: true,
      };
      buildMonthlyTrendPacket.mockResolvedValueOnce({
        markdown:
          "## What's Working Right Now\n- [tiktok] @creator1: Pattern A",
        breakoutCount: 1,
        risingFormatCount: 0,
      });
      const onMonthly = await buildCmoBeatPacket(
        "bot-1",
        now,
        "cmo-monthly-strategy",
      );
      expect(buildMonthlyTrendPacket).toHaveBeenCalledTimes(1);
      expect(onMonthly.packet).toContain("## What's Working Right Now");

      buildWeeklyTrendPacket.mockResolvedValueOnce({
        markdown:
          "## This Week's Trend Signals\n- [tiktok] @creator1: Pattern B",
        breakoutCount: 1,
        risingFormatCount: 0,
      });
      const onWeekly = await buildCmoBeatPacket(
        "bot-1",
        now,
        "cmo-weekly-review",
      );
      expect(buildWeeklyTrendPacket).toHaveBeenCalledTimes(1);
      expect(onWeekly.packet).toContain("## This Week's Trend Signals");

      // Daily beat runs zero trend queries even when opted in.
      buildMonthlyTrendPacket.mockClear();
      buildWeeklyTrendPacket.mockClear();
      await buildCmoBeatPacket("bot-1", now, "cmo-daily-run");
      expect(buildMonthlyTrendPacket).not.toHaveBeenCalled();
      expect(buildWeeklyTrendPacket).not.toHaveBeenCalled();

      // Fail-open when trend query throws.
      expectCoreLog("warn", "Could not build monthly trend packet");
      buildMonthlyTrendPacket.mockRejectedValueOnce(new Error("db timeout"));
      const failOpenMonthly = await buildCmoBeatPacket(
        "bot-1",
        now,
        "cmo-monthly-strategy",
      );
      expect(failOpenMonthly.skip).toBe(false);
      expect(failOpenMonthly.packet).not.toContain("What's Working Right Now");

      buildDailyTrendPacket.mockResolvedValueOnce({
        markdown:
          "## Breaking Formats (last 72h)\n- [tiktok · global] @duolingo (6.4x baseline)",
        breakoutCount: 1,
        risingFormatCount: 0,
      });
      const onDaily = await buildCmoBeatPacket("bot-1", now, "cmo-daily-run");
      expect(onDaily.skip).toBe(false);
      expect(onDaily.packet).toContain("## Breaking Formats (last 72h)");
      expect(buildDailyTrendPacket).toHaveBeenCalledWith({
        projectId: "project-1",
        now,
      });

      expectCoreLog("warn", "Could not build daily trend packet");
      buildDailyTrendPacket.mockRejectedValueOnce(new Error("db timeout"));
      const failOpenDaily = await buildCmoBeatPacket(
        "bot-1",
        now,
        "cmo-daily-run",
      );
      expect(failOpenDaily.skip).toBe(false);
      expect(failOpenDaily.packet).not.toContain(
        "## Breaking Formats (last 72h)",
      );
    } finally {
      versionOverride.current = null;
    }
  });

  it("appends the Marketing Council monthly stress-test ONLY on cmo-monthly-strategy when marketingCouncil is enabled", async () => {
    const { CMO_MARKETING_COUNCIL_MONTHLY_STRESS_TEST, getSokoBotVersion } =
      await import("@sokosumi/soko-bot");
    const { buildCmoBeatPacket } = await import("./cmo-context.service");
    const now = new Date("2026-11-23T08:00:00Z");

    cusoFind.mockResolvedValue({
      userId: "user-1",
      workspaceId: "ws-1",
      projectId: "project-1",
      businessName: "Acme",
      websiteUrl: "https://acme.io",
      goals: "More leads",
      brandBrain: { summary: "Acme" },
      updates: [],
    });
    seedStrategy(strategy, { approvedAt: new Date("2026-11-01T09:00:00Z") });
    polarSubscriptionFindFirst.mockResolvedValue({ id: "sub-1" });
    connectionFindMany.mockResolvedValue([]);
    postFindMany.mockResolvedValue([]);

    try {
      versionOverride.current = getSokoBotVersion("cmo-v29");
      const offMonthly = await buildCmoBeatPacket(
        "bot-1",
        now,
        "cmo-monthly-strategy",
      );
      expect(offMonthly.packet).not.toContain(
        CMO_MARKETING_COUNCIL_MONTHLY_STRESS_TEST,
      );

      versionOverride.current = {
        ...getSokoBotVersion("cmo-v29"),
        marketingCouncil: true,
      };
      const onMonthly = await buildCmoBeatPacket(
        "bot-1",
        now,
        "cmo-monthly-strategy",
      );
      expect(onMonthly.packet).toContain(
        CMO_MARKETING_COUNCIL_MONTHLY_STRESS_TEST,
      );

      const onWeekly = await buildCmoBeatPacket(
        "bot-1",
        now,
        "cmo-weekly-review",
      );
      expect(onWeekly.packet).not.toContain(
        CMO_MARKETING_COUNCIL_MONTHLY_STRESS_TEST,
      );

      const onDaily = await buildCmoBeatPacket("bot-1", now, "cmo-daily-run");
      expect(onDaily.packet).not.toContain(
        CMO_MARKETING_COUNCIL_MONTHLY_STRESS_TEST,
      );
    } finally {
      versionOverride.current = null;
    }
  });

  it("injects daily signals ONLY on cmo-daily-run when dailySignals is enabled (cmo-v39) and adds nothing when quiet or throwing", async () => {
    const { getSokoBotVersion } = await import("@sokosumi/soko-bot");
    const { buildCmoBeatPacket } = await import("./cmo-context.service");
    const now = new Date("2026-12-14T08:00:00Z");

    cusoFind.mockResolvedValue({
      userId: "user-1",
      workspaceId: "ws-1",
      projectId: "project-1",
      businessName: "Acme",
      websiteUrl: "https://acme.io",
      goals: "More leads",
      brandBrain: { summary: "Acme" },
      updates: [],
    });
    seedStrategy(strategy, { approvedAt: new Date("2026-12-01T09:00:00Z") });
    polarSubscriptionFindFirst.mockResolvedValue({ id: "sub-1" });
    connectionFindMany.mockResolvedValue([]);
    postFindMany.mockResolvedValue([]);
    buildDailySignalsPacket.mockClear();

    const v38 = getSokoBotVersion("cmo-v38");
    const v39 = getSokoBotVersion("cmo-v39");
    try {
      // cmo-v38: zero daily signal calls.
      versionOverride.current = v38;
      const v38Daily = await buildCmoBeatPacket("bot-1", now, "cmo-daily-run");
      expect(buildDailySignalsPacket).not.toHaveBeenCalled();
      expect(v38Daily.packet).not.toContain("## 24h-72h Breakout Winners");

      // cmo-v39 weekly review: zero daily signal calls.
      versionOverride.current = v39;
      await buildCmoBeatPacket("bot-1", now, "cmo-weekly-review");
      expect(buildDailySignalsPacket).not.toHaveBeenCalled();

      // cmo-v39 daily run when quiet (markdown: null): zero extra prompt text.
      buildDailySignalsPacket.mockResolvedValueOnce({
        markdown: null,
        winners: [],
        adAlerts: [],
      });
      const quietDaily = await buildCmoBeatPacket(
        "bot-1",
        now,
        "cmo-daily-run",
      );
      expect(buildDailySignalsPacket).toHaveBeenCalledTimes(1);
      expect(quietDaily.packet).not.toContain("## 24h-72h Breakout Winners");
      expect(quietDaily.packet).not.toContain("## Ad-Spend & CPC Alerts");

      // cmo-v39 daily run when signals fire: appends packet.
      buildDailySignalsPacket.mockResolvedValueOnce({
        markdown:
          "## 24h-72h Breakout Winners\n- [x] postId=p-1 | 3.8x median clicks",
        winners: [{ postId: "p-1" }],
        adAlerts: [],
      });
      const activeDaily = await buildCmoBeatPacket(
        "bot-1",
        now,
        "cmo-daily-run",
      );
      expect(activeDaily.packet).toContain("## 24h-72h Breakout Winners");
      expect(activeDaily.packet).toContain("3.8x median clicks");

      // Fail-open when buildDailySignalsPacket throws.
      expectCoreLog("warn", "Could not build daily signals packet");
      buildDailySignalsPacket.mockRejectedValueOnce(new Error("boom"));
      const failOpen = await buildCmoBeatPacket("bot-1", now, "cmo-daily-run");
      expect(failOpen.skip).toBe(false);
      expect(failOpen.packet).not.toContain("## 24h-72h Breakout Winners");
    } finally {
      versionOverride.current = null;
    }
  });
});

describe("loadCmoMarketingContext", () => {
  it("shows a rhythm the approved version and every other turn the newest draft", async () => {
    cusoFind.mockResolvedValue({
      workspaceId: "ws-1",
      projectId: "project-1",
      websiteUrl: "https://acme.io",
      brandBrain: null,
      mockPlan: null,
      updates: [],
    });
    connectionFindMany.mockResolvedValue([]);
    seedStrategy(strategy, { approvedAt: new Date("2026-10-01T09:00:00Z") });
    seedStrategy({ ...strategy, summary: "A draft waiting for approval." });
    const now = new Date("2026-10-06T07:00:00Z");

    const rhythm = await loadCmoMarketingContext("bot-1", now, {
      executing: true,
    });
    const chat = await loadCmoMarketingContext("bot-1", now);

    expect(rhythm).toMatchObject({
      strategyApproved: true,
      strategy: { summary: strategy.summary },
    });
    expect(chat).toMatchObject({
      strategyApproved: false,
      strategy: { summary: "A draft waiting for approval." },
    });
  });

  it("gives Cuso his latest reports from the cards in his room", async () => {
    cusoFind.mockResolvedValue({
      workspaceId: "ws-1",
      projectId: "project-1",
    });
    subscriptionFindFirst.mockResolvedValue(null);
    connectionFindMany.mockResolvedValue([]);
    messageFindMany.mockResolvedValue([
      {
        id: "message-1",
        createdAt: new Date("2026-10-05T09:03:00Z"),
        metadata: {
          cmo_report: {
            kind: "weekly",
            headline: "Week 1",
            done: [],
            upNext: [],
            changes: [],
            previousVersionId: "strategy-0",
          },
        },
      },
    ]);
    const context = await loadCmoMarketingContext("bot-1");
    expect(messageFindMany.mock.calls[0]?.[0]).toMatchObject({
      where: { senderSokoBotId: "bot-1" },
      take: 60,
    });
    expect(context?.recentUpdates).toEqual([
      expect.objectContaining({ id: "message-1", headline: "Week 1" }),
    ]);
    expect(JSON.stringify(context)).not.toContain("previousVersionId");
  });

  it("counts an account connected to the business's other Cuso for the same site", async () => {
    // NMKR's Facebook Page sat on its first Cuso; the second read "New: Open an account".
    const { loadCmoMarketingContext } = await import("./cmo-context.service");
    cusoFind.mockResolvedValue({
      sokoBotId: "bot-1",
      projectId: "project-1",
      brandBrain: null,
      mockPlan: null,
      updates: [],
    });
    seedStrategy(strategy);
    subscriptionFindFirst.mockResolvedValue(null);
    projectFindMany.mockResolvedValueOnce([
      { id: "project-old", websiteUrl: "https://www.acme.io/" },
      { id: "project-other", websiteUrl: "https://other.io" },
    ]);
    connectionFindMany.mockImplementation(
      async (args: { where?: { projectId?: { in?: string[] } } }) =>
        args.where?.projectId?.in
          ? [{ provider: "facebook" }, { provider: "instagram" }]
          : [],
    );
    const context = await loadCmoMarketingContext("bot-1");
    expect(context?.existingAccounts).toEqual(["facebook", "instagram"]);
    const query = connectionFindMany.mock.calls.find(
      ([args]) =>
        (args as { where?: { projectId?: { in?: string[] } } }).where?.projectId
          ?.in,
    )?.[0] as { where: { projectId: { in: string[] } } };
    expect(query.where.projectId.in.sort()).toEqual([
      "project-1",
      "project-old",
    ]);
  });

  it("gives Cuso the competitor moves of the last weeks, and none when quiet", async () => {
    cusoFind.mockResolvedValue({ workspaceId: "ws-1", projectId: "project-1" });
    subscriptionFindFirst.mockResolvedValue(null);
    connectionFindMany.mockResolvedValue([]);
    messageFindMany.mockResolvedValue([]);
    expect(await loadCmoMarketingContext("bot-1")).not.toHaveProperty(
      "competitorMoves",
    );
    const move = {
      week: "2026-11-16",
      competitor: "Calendly",
      happened: "Calendly raised Standard from $10 to $12 per seat.",
      meaning: "Our Teams plan is now cheaper for small teams.",
      move: "Lead with the price per seat.",
    };
    recentCompetitorMoves.mockResolvedValueOnce([move]);
    const context = await loadCmoMarketingContext("bot-1");
    expect(recentCompetitorMoves).toHaveBeenCalledWith(
      "project-1",
      expect.any(Date),
    );
    expect(context?.competitorMoves).toEqual([move]);
  });
});

describe("fitCmoMarketingContext", () => {
  const now = new Date("2026-11-01T09:00:00Z");
  const entry = (id: string, date: string) => ({
    id,
    date,
    channel: "instagram",
    format: "image",
    title: `Piece ${id}`,
    status: "draft",
    draft: "x".repeat(600),
    brief: "y".repeat(200),
  });
  const context = {
    brandBrain: { summary: "A shop", profile: {} },
    strategy: {
      summary: "Plan",
      weeks: ["w".repeat(2_000)],
      calendar: [entry("soon", "2026-11-02"), entry("later", "2026-11-20")],
    },
  };

  it("leaves a context that fits alone", () => {
    expect(fitCmoMarketingContext(context, now, 100_000)).toBe(context);
  });

  it("sheds later drafts first, then secondary plan parts, keeping the next days whole", () => {
    const fitted = fitCmoMarketingContext(context, now, 2_000) as {
      strategy: {
        calendar: Record<string, unknown>[];
        storedNotShown?: string[];
      };
    };
    const [soon, later] = fitted.strategy.calendar;
    expect(soon?.draft).toBeDefined();
    expect(later?.draft).toBeUndefined();
    expect(later?.detailsStored).toBe(true);
    expect(fitted.strategy.storedNotShown).toContain("weeks");
  });

  it("sheds a later piece's visual with its draft, and keeps only two weeks last", () => {
    const withVisual = (id: string, date: string) => ({
      ...entry(id, date),
      visual: "v".repeat(400),
      visualFileIds: ["file-1"],
    });
    const big = {
      ...context,
      strategy: {
        ...context.strategy,
        calendar: [
          withVisual("soon", "2026-11-02"),
          withVisual("later", "2026-11-10"),
          withVisual("far", "2026-11-25"),
        ],
      },
    };
    const shed = fitCmoMarketingContext(big, now, 2_600) as {
      strategy: { calendar: Record<string, unknown>[] };
    };
    expect(shed.strategy.calendar[0]?.visual).toBeDefined();
    expect(shed.strategy.calendar[1]?.visual).toBeUndefined();
    const twoWeeks = fitCmoMarketingContext(big, now, 1_700) as {
      strategy: { calendar: Record<string, unknown>[] };
    };
    expect(twoWeeks.strategy.calendar.map((piece) => piece.id)).toEqual([
      "soon",
      "later",
    ]);
  });

  it("always fits a top-volume month: NMKR's 116 pieces, 80 of them in two weeks", () => {
    const channels = ["x", "x", "x", "linkedin", "instagram", "facebook"];
    const month = {
      brandBrain: {
        summary: "s".repeat(400),
        competitors: Array.from({ length: 6 }, () => "c".repeat(220)),
        marketingToday: { summary: "m".repeat(1_400) },
        offers: "o".repeat(800),
        voice: "v".repeat(500),
        profile: {},
      },
      brandLook: { designMd: "d".repeat(1_600) },
      brandPictures: Array.from({ length: 20 }, (_, i) => ({
        fileId: `01a1f567-f147-734d-8c4d-0786f2e0c0${String(i).padStart(2, "0")}`,
        alt: "a".repeat(80),
        kind: "screenshot",
      })),
      writingSkills: Array.from({ length: 14 }, (_, i) => ({
        id: `skill-${i}`,
        use: "u".repeat(110),
      })),
      strategy: {
        summary: "Plan",
        channels: "h".repeat(800),
        pillars: "p".repeat(500),
        mix: "x".repeat(500),
        questions: "q".repeat(400),
        focus: "f".repeat(400),
        funnel: "f".repeat(3_000),
        patched: Array.from({ length: 60 }, (_, i) => ({
          id: `w2-x${i}`,
          was: null,
        })),
        start: { gaps: ["g".repeat(800)] },
        campaigns: [{ id: "conference-notes", message: "l".repeat(900) }],
        calendar: Array.from({ length: 116 }, (_, i) => ({
          id: `w${Math.floor(i / 29) + 1}-x${String(i).padStart(2, "0")}`,
          date: `2026-11-${String(Math.floor(i / 5.8) + 2).padStart(2, "0")}`,
          time: "07:20",
          channel: channels[i % channels.length],
          format: "post",
          approach: "product-led",
          pillar: "Project launch workflows",
          campaignId: "conference-notes",
          status: "idea",
          title: "Prepare sale choices before the mint",
          brief: "List buyer steps before choosing sale settings for the drop.",
          why: "A practical prompt for UBC 2026, Nov 20-21.",
        })),
      },
    };
    const fitted = fitCmoMarketingContext(month, now) as {
      strategy: { calendar?: Record<string, unknown>[] };
    };
    expect(Buffer.byteLength(JSON.stringify(fitted))).toBeLessThanOrEqual(
      CMO_CONTEXT_BUDGET_BYTES,
    );
    expect(fitted.strategy.calendar?.[0]?.id).toBe("w1-x00");
  });

  it("ends within its budget even when the calendar has to go", () => {
    const fitted = fitCmoMarketingContext(context, now, 200) as {
      strategy: { calendar?: unknown[]; storedNotShown?: string[] };
    };
    expect(Buffer.byteLength(JSON.stringify(fitted))).toBeLessThanOrEqual(200);
    expect(fitted.strategy.storedNotShown).toContain("calendar");
  });

  it("keeps every later piece as a short line before it drops any, so a change can reach weeks three and four", () => {
    const month = {
      brandBrain: { summary: "A shop", profile: {} },
      strategy: {
        summary: "Plan",
        calendar: Array.from({ length: 28 }, (_, day) => ({
          ...entry(`e${day}`, `2026-11-${String(day + 2).padStart(2, "0")}`),
          pillar: "Team booking",
          campaignId: "trial",
          why: "z".repeat(120),
        })),
      },
    };
    const fitted = fitCmoMarketingContext(month, now, 6_600) as {
      strategy: { calendar: Record<string, unknown>[] };
    };
    expect(fitted.strategy.calendar).toHaveLength(28);
    const far = fitted.strategy.calendar.at(-1);
    expect(Object.keys(far ?? {}).sort()).toEqual(
      ["channel", "date", "format", "id", "status", "title"].sort(),
    );
  });

  it("sheds the Brand Brain's open questions and profile answers before any calendar entry", () => {
    // marketingToday stays: the plan's before/after rows are written from it.
    const month = {
      brandBrain: {
        summary: "A shop",
        questions: ["q".repeat(1_500)],
        marketingToday: { summary: "m".repeat(300) },
        profile: { buyers: { headline: "Teams", answer: "a".repeat(3_000) } },
      },
      strategy: {
        summary: "Plan",
        calendar: Array.from({ length: 28 }, (_, day) =>
          entry(`e${day}`, `2026-11-${String(day + 2).padStart(2, "0")}`),
        ),
      },
    };
    const fitted = fitCmoMarketingContext(month, now, 7_000) as {
      brandBrain: Record<string, unknown> & {
        profile: Record<string, Record<string, unknown>>;
      };
      strategy: { calendar: unknown[] };
    };
    expect(fitted.strategy.calendar).toHaveLength(28);
    expect(fitted.brandBrain.questions).toBeUndefined();
    expect(fitted.brandBrain.marketingToday).toBeDefined();
    expect(fitted.brandBrain.profile.buyers).toEqual({ headline: "Teams" });
  });

  it("omits Core-only applyLog and monthWriter in fullCmoMarketingContext so large undo logs never blow the packet budget", () => {
    const built = fullCmoMarketingContext(
      {
        cuso: {
          sokoBotId: "bot-1",
          projectId: "project-1",
          workspaceId: "ws-1",
          businessName: "NMKR",
          websiteUrl: "https://nmkr.io",
          brandBrain: null,
          brandBrainUpdatedAt: null,
          brandBrainConfirmedAt: null,
          createdAt: now,
        },
        versionId: null,
        strategyVersion: null,
        strategy: {
          month: "2026-12",
          summary: "Main strategy",
          goals: ["Grow signups"],
          pillars: [],
          channels: [],
          calendar: [],
          previews: [],
          changes: [],
          patched: [],
          alternatives: [],
          beforeAfter: [],
          improvements: [],
          mix: [],
          campaigns: [],
          funnel: [],
          questions: [],
          leftOut: [],
          proposals: [],
          journey: [],
          weeks: [],
          openQuestions: [],
          monthWriter: { state: "written", attempts: 2, costUsd: 1.5 },
          applyLog: {
            baseVersionId: "v-1",
            baseUpdatedAt: "2026-12-09T00:00:00Z",
            state: "applied",
            startedAt: "2026-12-09T00:00:00Z",
            updatedAt: "2026-12-09T00:05:00Z",
            ops: Array.from({ length: 50 }, (_, i) => ({
              opId: `op-${i}`,
              entryId: `entry-${i}`,
              kind: "cancel" as const,
              state: "done" as const,
              postId: `post-${i}`,
              prior: {
                status: "SCHEDULED",
                scheduledAt: "2026-12-10T07:00:00Z",
                text: "x".repeat(4_000),
                planning: null,
                socialConnectionId: "conn-1",
                revision: 1,
              },
            })),
          },
        },
        brandBrain: null,
        project: null,
        designMd: null,
        brandPictures: [],
        reports: [],
        competitorMoves: [],
        channels: [],
        existingAccounts: [],
        subscriptionActive: true,
        sitePages: null,
        industry: null,
      },
      now,
    ) as { strategy: Record<string, unknown> };

    expect(built.strategy.applyLog).toBeUndefined();
    expect(built.strategy.monthWriter).toBeUndefined();
    expect(Buffer.byteLength(JSON.stringify(built))).toBeLessThan(10_000);
  });

  it("strips applyLog and monthWriter before other fields when passed directly to fitCmoMarketingContext", () => {
    const raw = {
      brandBrain: { summary: "A shop", profile: {} },
      strategy: {
        summary: "Plan",
        monthWriter: { state: "written", attempts: 1 },
        applyLog: { ops: Array.from({ length: 10 }, () => "x".repeat(5_000)) },
        calendar: [entry("soon", "2026-11-02")],
      },
    };
    const fitted = fitCmoMarketingContext(raw, now, 3_000) as {
      strategy: {
        applyLog?: unknown;
        monthWriter?: unknown;
        calendar?: unknown[];
        storedNotShown?: string[];
      };
    };
    expect(fitted.strategy.applyLog).toBeUndefined();
    expect(fitted.strategy.monthWriter).toBeUndefined();
    expect(fitted.strategy.calendar).toHaveLength(1);
    expect(fitted.strategy.storedNotShown).toBeUndefined();
    expect(Buffer.byteLength(JSON.stringify(fitted))).toBeLessThanOrEqual(
      3_000,
    );
  });

  it("sheds secondary top-level sections as last resort when a context still exceeds budget without calendar", () => {
    expectCoreLog(
      "warn",
      "CMO marketing context required last-resort shedding to fit",
    );
    const oversized = {
      brandBrain: { summary: "A shop", profile: {} },
      brandPictures: Array.from({ length: 200 }, (_, i) => ({
        fileId: `file-${i}`,
        alt: "a".repeat(80),
      })),
      recentUpdates: [{ text: "u".repeat(10_000) }],
      sitePages: {
        complete: true,
        pages: Array.from({ length: 10 }, () => "p".repeat(1_000)),
      },
      strategy: {
        summary: "Plan",
        calendar: [entry("soon", "2026-11-02")],
      },
    };
    const fitted = fitCmoMarketingContext(oversized, now, 1_000) as Record<
      string,
      unknown
    >;
    expect(Buffer.byteLength(JSON.stringify(fitted))).toBeLessThanOrEqual(
      1_000,
    );
    expect(fitted.brandPictures).toBeUndefined();
    expect(fitted.recentUpdates).toBeUndefined();
    expect(fitted.sitePages).toBeUndefined();
    expect(fitted.storedNotShown).toEqual(
      expect.arrayContaining(["brandPictures", "recentUpdates", "sitePages"]),
    );
  });

  it("fits a project whose oversized fields no shedding step names (SOKOSUMI-CORE-5Y)", () => {
    expectCoreLog(
      "warn",
      "CMO marketing context required last-resort shedding to fit",
    );
    // Brand Brain profile, offers and voice, and the plan's goals and journey,
    // are never in a named step; together they once kept the context over
    // budget and failed every strategy request for that project.
    const oversized = {
      brandBrain: {
        summary: "A shop",
        voice: "v".repeat(12_000),
        offers: Array.from(
          { length: 40 },
          (_, i) => `offer-${i} ${"o".repeat(400)}`,
        ),
        profile: {
          buyers: { headline: "Teams", answer: "b".repeat(20_000) },
        },
      },
      strategy: {
        summary: "Plan",
        goals: Array.from({ length: 30 }, () => "g".repeat(600)),
        journey: Array.from({ length: 30 }, () => "j".repeat(600)),
        calendar: [entry("soon", "2026-11-02")],
      },
    };
    const fitted = fitCmoMarketingContext(oversized, now) as {
      brandBrain: Record<string, unknown>;
      strategy: Record<string, unknown>;
      storedNotShown?: string[];
    };
    expect(Buffer.byteLength(JSON.stringify(fitted))).toBeLessThanOrEqual(
      CMO_CONTEXT_BUDGET_BYTES,
    );
    // Small facts stay; only what had to go is gone, and it says so.
    expect(fitted.brandBrain.summary).toBe("A shop");
    expect(fitted.strategy.summary).toBe("Plan");
    expect(fitted.brandBrain.profile).toEqual({
      buyers: { headline: "Teams" },
    });
    expect(fitted.storedNotShown).toEqual([
      "strategy.goals",
      "strategy.journey",
    ]);
  });

  it("keeps 24 bucket-balanced industry items and re-scopes structured topics to visible IDs when tight", () => {
    const items = Array.from(
      { length: 36 },
      (_, index) =>
        `i${index + 1} · trend · 2026-12-01 · Industry point ${index + 1} ${"x".repeat(40)}`,
    );
    const tight = {
      brandBrain: { summary: "NMKR", profile: {} },
      industryResearch: {
        researchedAt: "2026-12-01",
        industry: "Token launches",
        buyer: "Creators and teams",
        items,
        topics: [
          {
            name: "Creator Launch Playbooks",
            why: "How launches convert demand",
            itemIds: ["i1", "i18", "i35"],
          },
          {
            name: "Out-of-window Topic",
            why: "Only past 24",
            itemIds: ["i30", "i36"],
          },
        ],
      },
      strategy: {
        summary: "Plan",
        calendar: [entry("soon", "2026-11-02")],
      },
    };
    const rawBytes = Buffer.byteLength(JSON.stringify(tight));
    const fitted = fitCmoMarketingContext(tight, now, rawBytes - 400) as {
      industryResearch: {
        items: string[];
        topics: { name: string; why: string; itemIds: string[] }[];
      };
    };

    expect(fitted.industryResearch.items).toHaveLength(24);
    expect(fitted.industryResearch.topics).toEqual([
      {
        name: "Creator Launch Playbooks",
        why: "How launches convert demand",
        itemIds: ["i1", "i18"],
      },
    ]);
  });
});
