import { Prisma } from "@sokosumi/database";
import {
  type MarketingStrategyPlan,
  marketingStrategyPlanSchema,
} from "@sokosumi/soko-bot";
import {
  afterAll,
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";
import { keepAnswers } from "@/helpers/question-answers";
import prisma from "@/lib/db/prisma";
import { detectSiteLanguage } from "@/lib/site-platform";
import { expectCoreLog } from "@/test/core-log";
import {
  brainFindUnique,
  brainUpdate,
  cancelSocialPost,
  connectionFindMany,
  cusoFind,
  eventFindFirst,
  eventFindMany,
  expireTurn,
  memoryRevisionFindFirst,
  messageFindFirst,
  postCreateMany,
  postFindFirst,
  postFindMany,
  postUpdateMany,
  projectAdAccountFindFirst,
  projectAdAccountUpdateMany,
  projectFindFirst,
  projectUpdate,
  referenceFindMany,
  resetCmoServiceMocks,
  revised,
  seedStrategy,
  sokoBotFindUnique,
  startTurn,
  strategy,
  strategyRows,
  turnFindFirst,
  turnFindMany,
  turnFindUnique,
} from "@/test-fixtures/cmo-service";

const kickCmoProduction = vi.hoisted(() => vi.fn());
const postSokoBotOwnerNotice = vi.hoisted(() => vi.fn());
// Meta ads are off (META_ADS_OFFERED); tests turn it off where that matters.
const meta = vi.hoisted(() => ({ offered: true }));
vi.mock("@sokosumi/utils", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@sokosumi/utils")>()),
  get META_ADS_OFFERED() {
    return meta.offered;
  },
}));

vi.mock("@/services/soko-bot-chat.service", () => ({
  postSokoBotOwnerNotice,
  sokoBotNoticeClientMessageId: (key: string) => `soko-bot:notice:${key}`,
}));
vi.mock("@/services/cmo-production.service", () => ({ kickCmoProduction }));
const logUnwrittenRecoveryEmail = vi.hoisted(() => vi.fn());
vi.mock("@/services/cuso-email-asks.service", () => ({
  logUnwrittenRecoveryEmail,
}));
vi.mock("@/services/cmo-industry.service", () => ({
  cmoIndustryBeforePlan: vi.fn(async () => undefined),
  cmoIndustryPillarProblems: vi.fn(async () => null),
}));

const libraryAvailable = vi.hoisted(() => vi.fn(() => false));
vi.mock("@/services/reference-library.service", () => ({
  referenceLibraryAvailable: libraryAvailable,
}));

// PostgreSQL's clock is the test clock here.
const pgClock = vi.hoisted(() => ({ now: null as Date | null }));
vi.mock("@/lib/db/database-now", () => ({
  databaseNow: async () => pgClock.now ?? new Date(),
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
  afterCmoTurn,
  answerCmoBrandQuestion,
  applyCmoPlanAnswers,
  cmoPlanAnswerNote,
  cmoStrategyCalendarIncomplete,
  cmoStrategyShortfall,
  fixCmoBrandSection,
  keepCalendarWork,
  patchPlan,
  pauseCmoCalendarEntry,
  requestCmoStrategy,
  requireCmoStrategyFitted,
  resumeCmoMonthFinishes,
  saveCmoStrategy,
  setCmoAdBudget,
  startCmoPlanAfterResearch,
  startNextCmoChange,
  withoutDashes,
  withoutUnaskedAds,
  withoutUnpaidAds,
} from "./cmo-strategy.service";

const detectSiteLanguageMock = vi.hoisted(() => vi.fn());

beforeEach(resetCmoServiceMocks);

const HIRE = {
  sokoBotId: "bot-1",
  workspaceId: "ws-1",
  projectId: "project-1",
};
const plan = (row: { plan: unknown }) => row.plan as typeof strategy;
const approvedRows = () => strategyRows.filter((row) => row.approvedAt);

const { isEvalCusoProject } = vi.hoisted(() => ({
  isEvalCusoProject: vi.fn(async () => false),
}));
vi.mock("@/lib/evals/eval-guard", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/evals/eval-guard")>()),
  isEvalCusoProject,
}));

vi.mock("@/lib/site-platform", () => ({
  detectSiteLanguage: detectSiteLanguageMock,
}));

beforeEach(() => {
  detectSiteLanguageMock.mockResolvedValue("German");
});

describe("requestCmoStrategy", () => {
  const brandBrain = {
    summary: "Acme sells rockets.",
    voice: { tone: "Direct", do: [], dont: [], examples: [] },
    audience: ["Founders"],
    products: ["Rockets"],
    competitors: [],
    channels: [],
    profile: {},
  };
  const cuso = {
    ...HIRE,
    userId: "user-1",
    businessName: "Acme",
    goals: "More sales",
    brandBrain,
  };

  it("leaves the approved version running while Cuso writes a new one", async () => {
    cusoFind.mockResolvedValue(cuso);
    seedStrategy(strategy, { approvedAt: new Date("2026-10-01T09:00:00Z") });
    startTurn.mockResolvedValue({ turnId: "turn-9" });

    await expect(
      requestCmoStrategy({ projectId: "project-1", userId: "user-1" }),
    ).resolves.toEqual({
      turnId: "turn-9",
    });

    expect(approvedRows()).toHaveLength(1);
    expect(strategyRows).toHaveLength(1);
  });

  // NMKR (2026-11-23): approved, never paid, so paused (ADR 0068); a new
  // strategy goes back to hiring instead of being refused.
  it("reopens an unpaid hire's approved strategy and writes the new one over it", async () => {
    cusoFind.mockResolvedValue(cuso);
    const approved = seedStrategy(strategy, {
      approvedAt: new Date("2026-10-01T09:00:00Z"),
    });
    projectFindFirst.mockResolvedValue({ id: "project-1" });
    startTurn.mockResolvedValue({ turnId: "turn-9" });

    await requestCmoStrategy({ projectId: "project-1", userId: "user-1" });

    expect(approvedRows()).toHaveLength(0);
    expect(strategyRows).toHaveLength(2);
    expect(strategyRows.find((row) => row.id === approved.id)?.plan).toEqual(
      approved.plan,
    );
  });

  it("restores the approval when the new strategy does not start", async () => {
    cusoFind.mockResolvedValue(cuso);
    seedStrategy(strategy, { approvedAt: new Date("2026-10-01T09:00:00Z") });
    projectFindFirst.mockResolvedValue({ id: "project-1" });
    startTurn.mockRejectedValue(new Error("no seat"));

    await expect(
      requestCmoStrategy({ projectId: "project-1", userId: "user-1" }),
    ).rejects.toThrow("no seat");
    expect(approvedRows()).toHaveLength(1);
  });

  it("keeps cmoPendingAdBudget when starting the ad-budget turn throws and lets afterCmoTurn finish announcing ready", async () => {
    const queuedCuso = {
      ...cuso,
      pendingAdBudget: { monthly: 500, currency: "USD", userId: "user-1" },
    };
    cusoFind.mockResolvedValue(queuedCuso);
    seedStrategy(strategy);
    startTurn.mockRejectedValueOnce(new Error("Cuso is busy"));

    await expect(
      setCmoAdBudget({
        projectId: "project-1",
        userId: "user-1",
        monthly: 500,
        currency: "usd",
      }),
    ).rejects.toThrow("Cuso is busy");
    expect(projectUpdate).not.toHaveBeenCalledWith(
      expect.objectContaining({
        data: { cmoPendingAdBudget: Prisma.DbNull },
      }),
    );

    expectCoreLog(
      "warn",
      "Queued ad budget turn did not start after turn settled",
    );
    startTurn.mockRejectedValueOnce(new Error("still busy"));
    const next = await afterCmoTurn({
      sokoBotId: "bot-1",
      userId: "user-1",
      clientTurnId: "cmo:strategy:bot-1:plan:1",
    });
    expect(next).toBeNull();
  });

  it("forbids a non-owner org member from reopening an approved unpaid strategy", async () => {
    const { memberFindUnique } = await import("@/test-fixtures/cmo-service");
    cusoFind.mockResolvedValue(cuso);
    seedStrategy(strategy, {
      approvedAt: new Date("2026-10-01T09:00:00Z"),
    });
    projectFindFirst.mockResolvedValue({ id: "project-1" });
    memberFindUnique.mockResolvedValueOnce({ role: "member" });

    await expect(
      requestCmoStrategy({ projectId: "project-1", userId: "member-2" }),
    ).rejects.toThrow("Only an owner or admin can reopen an approved strategy");
    expect(approvedRows()).toHaveLength(1);
    expect(startTurn).not.toHaveBeenCalled();
  });

  it("starts a new strategy over a draft from an empty month, keeping the draft", async () => {
    cusoFind.mockResolvedValue(cuso);
    const draft = seedStrategy(strategy);
    startTurn.mockResolvedValue({ turnId: "turn-9" });

    await requestCmoStrategy({ projectId: "project-1", userId: "user-1" });

    expect(strategyRows).toHaveLength(2);
    const fresh = strategyRows.find((row) => row.id !== draft.id);
    expect((fresh?.plan as unknown as MarketingStrategyPlan).calendar).toEqual(
      [],
    );
    expect((draft.plan as unknown as MarketingStrategyPlan).calendar).toEqual(
      strategy.calendar,
    );
  });

  it("has Cuso correct each section the owner said no to before he plans", async () => {
    const question = {
      id: "q1",
      question: "Do most customers find you through Google?",
      statement: "Most customers find the business through Google",
      section: "marketing",
    };
    cusoFind.mockResolvedValue({
      ...cuso,
      brandBrain: {
        ...brandBrain,
        questions: [
          { ...question, answer: "no", note: "LinkedIn", corrected: false },
          { ...question, id: "q2", answer: "no", corrected: true },
          {
            ...question,
            id: "q3",
            section: "company",
            answer: "no",
            corrected: false,
          },
        ],
      },
    });
    startTurn.mockResolvedValue({ turnId: "turn-9" });

    await requestCmoStrategy({ projectId: "project-1", userId: "user-1" });
    await requestCmoStrategy({
      projectId: "project-1",
      userId: "user-1",
      note: "Fewer posts",
    });

    for (const [call] of startTurn.mock.calls) {
      const message: string = JSON.stringify(call);
      expect(message).toContain("First correct the Brand Brain");
      expect(message).toContain(
        '- marketing: you asked \\"Do most customers find you through Google?\\" and the owner said no. True instead: LinkedIn',
      );
      expect(message).toContain("- company: you asked");
      expect(message).toContain("Say the opposite plainly");
      expect(message.match(/- \w+: you asked/g)).toHaveLength(2);
    }
  });

  it("tells a cmo-v3 Cuso who is on each network before he sets roles", async () => {
    cusoFind.mockResolvedValue(cuso);
    startTurn.mockResolvedValue({ turnId: "turn-9" });
    sokoBotFindUnique.mockResolvedValueOnce({ versionId: "cmo-v3" });
    await requestCmoStrategy({ projectId: "project-1", userId: "user-1" });
    const v3 = JSON.stringify(startTurn.mock.lastCall);
    expect(v3).toContain("Who is on each network");
    expect(v3).toContain("- LinkedIn: People at work: buyers inside companies");
    sokoBotFindUnique.mockResolvedValueOnce({ versionId: "cmo-v2" });
    await requestCmoStrategy({ projectId: "project-1", userId: "user-1" });
    expect(JSON.stringify(startTurn.mock.lastCall)).not.toContain(
      "Who is on each network",
    );
  });

  it("posts in the language the website is written in", async () => {
    cusoFind.mockResolvedValue(cuso);
    startTurn.mockResolvedValue({ turnId: "turn-9" });

    await requestCmoStrategy({ projectId: "project-1", userId: "user-1" });

    expect(JSON.stringify(startTurn.mock.lastCall)).toContain(
      "The website is written in German: set contentLanguage to German",
    );
  });

  // NMKR, 21 Nov 2026: "send the whole calendar" did not fit a 160-entry month.
  it("has cmo-v13 save an owner's change as a part patch, never the whole calendar", async () => {
    cusoFind.mockResolvedValue(cuso);
    seedStrategy(strategy, { approvedAt: new Date("2026-10-01T09:00:00Z") });
    startTurn.mockResolvedValue({ turnId: "turn-9" });

    sokoBotFindUnique.mockResolvedValueOnce({ versionId: "cmo-v13" });
    await requestCmoStrategy({
      projectId: "project-1",
      userId: "user-1",
      note: "2 a day on X",
    });
    const v13 = JSON.stringify(startTurn.mock.lastCall);
    expect(v13).toContain(
      "Save with save_strategy part patch: only the calendar entries you change",
    );
    expect(v13).not.toContain("(send the whole calendar)");

    sokoBotFindUnique.mockResolvedValueOnce({ versionId: "cmo-v10" });
    await requestCmoStrategy({
      projectId: "project-1",
      userId: "user-1",
      note: "2 a day on X",
    });
    expect(JSON.stringify(startTurn.mock.lastCall)).toContain(
      "(send the whole calendar)",
    );
  });

  it("uses the frozen site language without reading the live German site", async () => {
    cusoFind.mockResolvedValue(cuso);
    startTurn.mockResolvedValue({ turnId: "turn-9" });
    vi.mocked(detectSiteLanguage).mockClear();

    await requestCmoStrategy({
      projectId: "project-1",
      userId: "user-1",
      siteLanguage: "English",
    });

    expect(detectSiteLanguage).not.toHaveBeenCalled();
    const message = JSON.stringify(startTurn.mock.lastCall);
    expect(message).toContain("set contentLanguage to English");
    expect(message).toContain(
      "Every piece is in it, from its calendar title, brief and story",
    );
    expect(message).toContain(
      "Write acme.io's marketing strategy for the four weeks",
    );
  });

  it("plans four dated weeks around the season, with no week five", async () => {
    vi.useFakeTimers({
      now: new Date("2026-11-08T12:00:00Z"),
      toFake: ["Date"],
    });
    cusoFind.mockResolvedValue(cuso);
    startTurn.mockResolvedValue({ turnId: "turn-9" });

    await requestCmoStrategy({ projectId: "project-1", userId: "user-1" });
    vi.useRealTimers();

    const message = JSON.stringify(startTurn.mock.lastCall);
    expect(message).toContain(
      "for the four weeks from 2026-11-09 to 2026-12-06. No calendar entry after 2026-12-06.",
    );
    expect(message).toContain(
      "list the dates between 2026-11-09 and 2026-12-06",
    );
    expect(message).toContain("Never invent a discount");
    // A "short" save once read as a short calendar: 20 pieces for a pace of 60.
    expect(message).not.toContain("short calls");
    expect(message).toContain(
      "The calendar holds every piece the pace and each channel's cadence call for",
    );
  });

  it("asks for no correction once every no is in the Brand Brain", async () => {
    cusoFind.mockResolvedValue(cuso);
    startTurn.mockResolvedValue({ turnId: "turn-9" });

    await requestCmoStrategy({ projectId: "project-1", userId: "user-1" });

    expect(JSON.stringify(startTurn.mock.lastCall)).not.toContain(
      "First correct the Brand Brain",
    );
  });

  it("keeps a no to ads on the same version when the plan has none", async () => {
    cusoFind.mockResolvedValue(cuso);
    const approvedAt = new Date("2026-10-01T09:00:00Z");
    const row = seedStrategy(
      {
        ...strategy,
        ads: {
          monthly: 0,
          currency: "CHF",
          expect: "More searches.",
          without: "Posts alone.",
          suggest: { channel: "google_ads", monthly: 600 },
        },
      },
      { approvedAt },
    );

    await expect(
      setCmoAdBudget({
        projectId: "project-1",
        userId: "user-1",
        monthly: 0,
        currency: "chf",
      }),
    ).resolves.toEqual({ turnId: null, queued: false });

    expect(startTurn).not.toHaveBeenCalled();
    expect(strategyRows).toHaveLength(1);
    expect(row.approvedAt).toEqual(approvedAt);
    expect(row.plan).toMatchObject({
      ads: { monthly: 0, setByOwner: true, suggest: { monthly: 600 } },
    });
  });

  it("writes one version for an ad budget, which Cuso's re-plan completes", async () => {
    cusoFind.mockResolvedValue(cuso);
    const running = seedStrategy(strategy, {
      approvedAt: new Date("2026-10-01T09:00:00Z"),
    });
    startTurn.mockResolvedValue({ turnId: "turn-9" });

    await setCmoAdBudget({
      projectId: "project-1",
      userId: "user-1",
      monthly: 500,
      currency: "eur",
    });
    expect(cusoFind).toHaveBeenCalledTimes(1);
    await saveCmoStrategy(
      { sokoBotId: "bot-1" },
      { summary: "Ads around the owner's budget." },
      { turnId: "turn-9" },
    );

    expect(strategyRows).toHaveLength(2);
    const added = strategyRows.find((row) => row.id !== running.id)!;
    expect(added).toMatchObject({
      authorUserId: "user-1",
      authorTurnId: "turn-9",
    });
    expect(plan(added).summary).toBe("Ads around the owner's budget.");
    expect(added.plan).toMatchObject({
      // The managed budget is US dollars, whatever currency was sent.
      ads: { monthly: 500, currency: "USD", setByOwner: true },
    });
  });
});

describe("the managed budget and the Meta budget are apart", () => {
  const oldAds = {
    monthly: 400,
    currency: "EUR",
    expect: "Orders",
    without: "Posts",
    setByOwner: true,
  };

  const cuso = {
    ...HIRE,
    userId: "user-1",
    businessName: "Acme",
    goals: "More sales",
    brandBrain: {
      summary: "Acme sells rockets.",
      voice: { tone: "Direct", do: [], dont: [], examples: [] },
      audience: ["Founders"],
      products: ["Rockets"],
      competitors: [],
      channels: [],
      profile: {},
    },
  };

  it("moves a budget from before the split to the Meta account, then sets US dollars", async () => {
    cusoFind.mockResolvedValue(cuso);
    // 400.019 approved: the account gets it rounded down, never up.
    const running = seedStrategy(
      { ...strategy, ads: { ...oldAds, monthly: 400.019 } },
      { approvedAt: new Date("2026-10-01T09:00:00Z") },
    );
    projectAdAccountFindFirst.mockResolvedValue({
      currency: "EUR",
      monthlyBudget: 400.01,
    });
    startTurn.mockResolvedValue({ turnId: "turn-9" });

    await setCmoAdBudget({
      projectId: "project-1",
      userId: "user-1",
      monthly: 500,
    });

    expect(projectAdAccountUpdateMany).toHaveBeenCalledWith({
      where: {
        projectId: "project-1",
        provider: "meta_ads",
        currency: { equals: "EUR", mode: "insensitive" },
        monthlyBudget: null,
      },
      data: { monthlyBudget: 400.01 },
    });
    const added = strategyRows.find((row) => row.id !== running.id)!;
    expect(added.plan).toMatchObject({
      ads: {
        monthly: 500,
        currency: "USD",
        meta: { monthly: 400.01, currency: "EUR" },
      },
    });
    expect(startTurn.mock.lastCall?.[0]).toMatchObject({
      message: expect.stringContaining("fully managed Google ads is USD 500"),
    });
  });

  it("never copies a draft's amount to the Meta account", async () => {
    cusoFind.mockResolvedValue(cuso);
    seedStrategy(
      { ...strategy, ads: { ...oldAds, monthly: 300 } },
      { approvedAt: new Date("2026-10-01T09:00:00Z") },
    );
    // Cuso's newer proposal, which the owner never approved.
    seedStrategy({ ...strategy, ads: { ...oldAds, monthly: 3000 } });
    projectAdAccountFindFirst.mockResolvedValue({
      currency: "EUR",
      monthlyBudget: 300,
    });
    startTurn.mockResolvedValue({ turnId: "turn-9" });
    await setCmoAdBudget({
      projectId: "project-1",
      userId: "user-1",
      monthly: 500,
    });
    expect(projectAdAccountUpdateMany).toHaveBeenCalledTimes(1);
    expect(projectAdAccountUpdateMany).toHaveBeenCalledWith(
      expect.objectContaining({ data: { monthlyBudget: 300 } }),
    );
  });

  it("copies nothing when only a draft carries the old budget", async () => {
    cusoFind.mockResolvedValue(cuso);
    seedStrategy({ ...strategy, ads: oldAds });
    projectAdAccountFindFirst.mockResolvedValue({
      currency: "EUR",
      monthlyBudget: null,
    });
    startTurn.mockResolvedValue({ turnId: "turn-9" });
    await setCmoAdBudget({
      projectId: "project-1",
      userId: "user-1",
      monthly: 500,
    });
    expect(projectAdAccountUpdateMany).not.toHaveBeenCalled();
    const added = strategyRows.at(-1)!;
    expect(added.plan).toMatchObject({ ads: { monthly: 500 } });
    expect((added.plan as { ads: object }).ads).not.toHaveProperty(
      "meta.monthly",
    );
  });

  it.each([
    [44.699999999999996, 44.69],
    [34.8, 34.8],
  ])(
    "carries %d over as %d, never a cent more",
    async (approvedMonthly, stored) => {
      cusoFind.mockResolvedValue(cuso);
      seedStrategy(
        { ...strategy, ads: { ...oldAds, monthly: approvedMonthly } },
        { approvedAt: new Date("2026-10-01T09:00:00Z") },
      );
      startTurn.mockResolvedValue({ turnId: "turn-9" });
      await setCmoAdBudget({
        projectId: "project-1",
        userId: "user-1",
        monthly: 500,
      });
      expect(projectAdAccountUpdateMany).toHaveBeenCalledWith(
        expect.objectContaining({ data: { monthlyBudget: stored } }),
      );
    },
  );

  it("leaves the Meta account alone when the budget was US dollars already", async () => {
    cusoFind.mockResolvedValue(cuso);
    seedStrategy({ ...strategy, ads: { ...oldAds, currency: "usd" } });
    startTurn.mockResolvedValue({ turnId: "turn-9" });
    await setCmoAdBudget({
      projectId: "project-1",
      userId: "user-1",
      monthly: 500,
    });
    expect(projectAdAccountUpdateMany).not.toHaveBeenCalled();
  });

  it("saves the Meta budget the account holds, whatever Cuso sent", async () => {
    cusoFind.mockResolvedValue(HIRE);
    seedStrategy({
      ...strategy,
      ads: {
        ...oldAds,
        monthly: 0,
        currency: "USD",
        meta: { monthly: 9999, currency: "EUR" },
      },
    });
    const newest = () =>
      plan(strategyRows.at(-1)!) as unknown as MarketingStrategyPlan;
    projectAdAccountFindFirst.mockResolvedValue({
      currency: "eur",
      monthlyBudget: new Prisma.Decimal("250.50"),
    } as never);
    await saveCmoStrategy({ sokoBotId: "bot-1" }, { summary: "One." });
    expect(newest().ads).toMatchObject({
      monthly: 0,
      meta: { monthly: 250.5, currency: "EUR" },
    });

    projectAdAccountFindFirst.mockResolvedValue({
      currency: "EUR",
      monthlyBudget: new Prisma.Decimal(0),
    } as never);
    await saveCmoStrategy({ sokoBotId: "bot-1" }, { summary: "Two." });
    expect(newest().summary).toBe("Two.");
    expect(newest().ads?.meta).toBeUndefined();
  });

  const entry = (id: string, channel: string) => ({
    id,
    date: "2026-11-20",
    channel,
    format: "ad",
    title: id,
    status: "idea",
  });
  const both = (ads: object) =>
    ({
      channels: [],
      funnel: [],
      calendar: [entry("g", "google_ads"), entry("m", "meta_ads")],
      ads: { ...oldAds, currency: "USD", ...ads },
    }) as unknown as MarketingStrategyPlan;
  const skipped = (stored: MarketingStrategyPlan) =>
    stored.calendar
      .filter((item) => item.status === "skipped")
      .map((item) => item.id);

  it("skips the ads of each budget that is zero, and only those", () => {
    expect(skipped(withoutUnpaidAds(both({ monthly: 300 })))).toEqual(["m"]);
    expect(
      skipped(
        withoutUnpaidAds(
          both({ monthly: 0, meta: { monthly: 200, currency: "EUR" } }),
        ),
      ),
    ).toEqual(["g"]);
    expect(skipped(withoutUnpaidAds(both({ monthly: 0 })))).toEqual(["g", "m"]);
    // An amount from before the split, in another currency, funds no Google ad.
    expect(
      skipped(withoutUnpaidAds(both({ monthly: 300, currency: "EUR" }))),
    ).toEqual(["g", "m"]);
    expect(
      skipped(
        withoutUnpaidAds(
          both({ monthly: 300, meta: { monthly: 200, currency: "EUR" } }),
        ),
      ),
    ).toEqual([]);
  });
});

describe("while Meta ads are off", () => {
  const ad = (id: string, channel: string) => ({
    id,
    date: "2026-11-20",
    time: "09:00",
    channel,
    format: "image_ad",
    title: id,
    status: "idea" as const,
  });
  const metaChannel = {
    channel: "meta_ads",
    why: "Reach",
    cadence: "1 a week",
  };
  const newest = () =>
    plan(strategyRows.at(-1)!) as unknown as MarketingStrategyPlan;
  afterAll(() => {
    meta.offered = true;
  });
  beforeEach(() => {
    meta.offered = false;
    cusoFind.mockResolvedValue(HIRE);
    // A Meta budget, so only the switch can keep the pieces out.
    projectAdAccountFindFirst.mockResolvedValue({
      currency: "EUR",
      monthlyBudget: new Prisma.Decimal(250),
    } as never);
  });

  it("saves no new Meta ads channel or piece", async () => {
    seedStrategy(strategy);
    await saveCmoStrategy({ sokoBotId: "bot-1" }, {
      channels: [...strategy.channels, metaChannel],
      calendar: [...strategy.calendar, ad("m-new", "meta_ads")],
    } as never);
    expect(newest().channels.map((c) => c.channel)).not.toContain("meta_ads");
    expect(newest().calendar.map((e) => e.id)).not.toContain("m-new");
  });

  it("keeps the Meta channel and pieces already planned", async () => {
    seedStrategy({
      ...strategy,
      channels: [...strategy.channels, metaChannel],
      calendar: [...strategy.calendar, ad("m-old", "meta_ads")],
    } as never);
    await saveCmoStrategy({ sokoBotId: "bot-1" }, { summary: "Sharper." });
    expect(newest().channels.map((c) => c.channel)).toContain("meta_ads");
    expect(newest().calendar.map((e) => e.id)).toContain("m-old");
  });

  it("saves no new Meta ads proposal, campaign channel or before and after", async () => {
    seedStrategy(strategy);
    await saveCmoStrategy({ sokoBotId: "bot-1" }, {
      proposals: [
        { channel: "meta_ads", what: "Feed ads", why: "Reach", perMonth: 4 },
      ],
      beforeAfter: [{ channel: "meta_ads", before: "None", after: "Weekly" }],
      campaigns: [
        {
          id: "launch",
          name: "Launch",
          message: "Try it",
          channels: ["linkedin", "meta_ads"],
          start: "2026-11-01",
          end: "2026-11-30",
          metric: "Signups",
        },
      ],
    } as never);
    expect(JSON.stringify(newest())).not.toContain("meta_ads");
  });

  it("tells a chat calendar save too", async () => {
    seedStrategy(strategy);
    await expect(
      saveCmoStrategy(
        { sokoBotId: "bot-1" },
        { calendar: [ad("m-new", "meta_ads")] } as never,
        { turnId: "turn-1", part: "calendar" },
      ),
    ).rejects.toThrow("Meta ads are not available yet");
  });

  it("drops them quietly on Core's own strategy turn", async () => {
    seedStrategy(strategy);
    turnFindUnique.mockResolvedValue({
      clientTurnId: "cmo:strategy:bot-1:1",
    } as never);
    await saveCmoStrategy(
      { sokoBotId: "bot-1" },
      { calendar: [...strategy.calendar, ad("m-new", "meta_ads")] } as never,
      { turnId: "turn-1", part: "all" },
    );
    expect(newest().calendar.map((e) => e.id)).not.toContain("m-new");
    turnFindUnique.mockReset();
  });

  it("tells Cuso when a chat change adds a Meta ad", async () => {
    seedStrategy(strategy);
    await expect(
      saveCmoStrategy(
        { sokoBotId: "bot-1" },
        { calendar: [ad("m-new", "meta_ads")] } as never,
        { turnId: "turn-1", part: "patch" },
      ),
    ).rejects.toThrow("Meta ads are not available yet");
    expect(strategyRows).toHaveLength(1);
  });
});

describe("the plan starts when the research ends", () => {
  const essentials = {
    summary: "Acme sells rockets.",
    voice: { tone: "Direct", do: [], dont: [], examples: [] },
    audience: ["Founders"],
    products: ["Rockets"],
    competitors: [],
    channels: [],
    profile: {},
  };
  const cuso = {
    ...HIRE,
    userId: "user-1",
    businessName: "Acme",
    goals: "More sales",
    brandBrain: essentials,
  };
  const now = new Date("2026-11-10T10:00:00Z");
  const planTurn = (minutesAgo: number, status = "RUNNING") => ({
    id: "plan-1",
    status,
    eveSessionId: "sess-1",
    clientTurnId: "cmo:strategy:bot-1:1",
    createdAt: new Date(now.getTime() - minutesAgo * 60_000),
  });

  // clearAllMocks keeps implementations; the race test sets its own.
  const resetTurns = () => {
    turnFindFirst.mockReset();
    startTurn.mockReset();
  };
  afterEach(() => {
    resetTurns();
    pgClock.now = null;
    vi.useRealTimers();
  });

  beforeEach(() => {
    resetTurns();
    pgClock.now = now;
    cusoFind.mockResolvedValue(cuso);
    // The plan turn keeps making progress.
    eventFindFirst.mockResolvedValue({ createdAt: now });
  });

  it("after a chat turn reads only the Cuso when no fix is open", async () => {
    await expect(
      afterCmoTurn({
        sokoBotId: "bot-1",
        userId: "user-1",
        clientTurnId: "chat:1",
      }),
    ).resolves.toBeNull();
    expect(cusoFind).toHaveBeenCalledTimes(1);
    expect(turnFindFirst).not.toHaveBeenCalled();
    expect(isEvalCusoProject).not.toHaveBeenCalled();
    expect(startTurn).not.toHaveBeenCalled();
    expect(kickCmoProduction).not.toHaveBeenCalled();
  });

  it("logs a recovery turn that ended without its email, and only that kind", async () => {
    await afterCmoTurn({
      sokoBotId: "bot-1",
      userId: "user-1",
      clientTurnId: "cmo:recovery:thread-1",
      turnId: "turn-9",
    });
    expect(logUnwrittenRecoveryEmail).toHaveBeenCalledWith("turn-9", "bot-1");
    logUnwrittenRecoveryEmail.mockClear();
    await afterCmoTurn({
      sokoBotId: "bot-1",
      userId: "user-1",
      clientTurnId: "chat:1",
      turnId: "turn-10",
    });
    expect(logUnwrittenRecoveryEmail).not.toHaveBeenCalled();
  });

  it("defers post-apply production scoped to the patch's entries and skips production when zero entries need it", async () => {
    // 1. Mid-month patch left zero newly unmaterialized entries (e.g. moves/cancels
    //    only, despite any untouched pre-existing calendar entries): never kicks production.
    eventFindMany.mockResolvedValueOnce([
      {
        data: {
          state: "saved",
          versionId: "ver-2",
          apply: {
            applied: true,
            receipts: ["Moved LinkedIn post to Dec 12"],
            refused: [],
            productionEntryIds: [],
          },
        },
      },
    ]);
    await expect(
      afterCmoTurn({
        sokoBotId: "bot-1",
        userId: "user-1",
        clientTurnId: "chat:zero-pending",
        turnId: "turn-chat-zero",
      }),
    ).resolves.toBeNull();
    expect(kickCmoProduction).not.toHaveBeenCalled();

    // 2. Mid-month patch added/modified specific entries across steps: scopes deferred
    //    production strictly to the union of those entry IDs.
    eventFindMany.mockResolvedValueOnce([
      {
        data: {
          state: "saved",
          versionId: "ver-3",
          apply: {
            applied: true,
            receipts: ["Moved LinkedIn post to Dec 12"],
            refused: [],
            productionEntryIds: [],
          },
        },
      },
      {
        data: {
          state: "saved",
          versionId: "ver-4",
          apply: {
            applied: true,
            receipts: ["Added draft for Dec 14"],
            refused: [],
            productionEntryIds: ["entry-new-1", "entry-new-2"],
          },
        },
      },
    ]);
    await expect(
      afterCmoTurn({
        sokoBotId: "bot-1",
        userId: "user-1",
        clientTurnId: "chat:scoped",
        turnId: "turn-chat-scoped",
      }),
    ).resolves.toBeNull();
    expect(kickCmoProduction).toHaveBeenCalledWith("bot-1", {
      onlyIfPending: true,
      onlyForEntryIds: ["entry-new-1", "entry-new-2"],
    });

    // 3. Legacy event without productionEntryIds falls back cleanly to onlyIfPending.
    kickCmoProduction.mockClear();
    eventFindMany.mockResolvedValueOnce([
      {
        data: {
          state: "saved",
          versionId: "ver-legacy",
          apply: {
            applied: true,
            receipts: ["Created draft for Dec 12"],
            refused: [],
          },
        },
      },
    ]);
    await expect(
      afterCmoTurn({
        sokoBotId: "bot-1",
        userId: "user-1",
        clientTurnId: "chat:1",
        turnId: "turn-chat-1",
      }),
    ).resolves.toBeNull();
    expect(eventFindMany).toHaveBeenCalledWith({
      where: { turnId: "turn-chat-1", type: "cmo.strategy_step.ended" },
      select: { data: true },
    });
    expect(kickCmoProduction).toHaveBeenCalledWith("bot-1", {
      onlyIfPending: true,
    });
  });

  it("keeps entry-ID scope when a scoped post-apply production run finishes, while keeping unscoped runs unscoped", async () => {
    eventFindMany.mockResolvedValueOnce([
      {
        data: {
          versionId: "ver-4",
          approvedAtMs: 1795131677092,
          postRevisions: {},
          entryIds: ["entry-new-1"],
        },
      },
    ]);
    await expect(
      afterCmoTurn({
        sokoBotId: "bot-1",
        userId: "user-1",
        clientTurnId: "cmo:production:bot-1:1795131677092:1:0",
        turnId: "turn-prod-scoped",
      }),
    ).resolves.toBeNull();
    expect(kickCmoProduction).toHaveBeenCalledWith("bot-1", {
      onlyIfPending: true,
      onlyForEntryIds: ["entry-new-1"],
    });

    // Unscoped initial-approval production run (no entryIds on snapshot) continues unscoped.
    kickCmoProduction.mockClear();
    eventFindMany.mockResolvedValueOnce([
      {
        data: {
          versionId: "ver-1",
          approvedAtMs: 1795131677092,
          postRevisions: {},
        },
      },
    ]);
    await expect(
      afterCmoTurn({
        sokoBotId: "bot-1",
        userId: "user-1",
        clientTurnId: "cmo:production:bot-1:1795131677092:1:2",
        turnId: "turn-prod-full",
      }),
    ).resolves.toBeNull();
    expect(kickCmoProduction).toHaveBeenCalledWith("bot-1");
  });

  it("does not trigger post-apply production when a settled chat turn declined apply or ran no strategy step", async () => {
    eventFindMany.mockResolvedValueOnce([
      {
        data: {
          state: "saved",
          versionId: "ver-2",
          apply: { applied: false, reason: "waits for owner approval" },
        },
      },
    ]);
    await afterCmoTurn({
      sokoBotId: "bot-1",
      userId: "user-1",
      clientTurnId: "chat:2",
      turnId: "turn-chat-2",
    });
    expect(kickCmoProduction).not.toHaveBeenCalled();

    eventFindMany.mockResolvedValueOnce([]);
    await afterCmoTurn({
      sokoBotId: "bot-1",
      userId: "user-1",
      clientTurnId: "chat:3",
      turnId: "turn-chat-3",
    });
    expect(kickCmoProduction).not.toHaveBeenCalled();
  });

  it("plans an ad budget the owner set while Cuso was busy, once his turn ends", async () => {
    vi.useFakeTimers({ now, toFake: ["Date"] });
    seedStrategy(strategy);
    cusoFind.mockResolvedValue({
      ...cuso,
      pendingAdBudget: { monthly: 300, currency: "USD", userId: "user-1" },
    });
    turnFindFirst.mockResolvedValue(planTurn(1, "COMPLETED"));
    startTurn.mockResolvedValue({ turnId: "ads-1" });
    await expect(
      afterCmoTurn({
        sokoBotId: "bot-1",
        userId: "user-1",
        clientTurnId: "cmo:strategy:bot-1:1",
      }),
    ).resolves.toEqual({ turnId: "ads-1" });
    expect(JSON.stringify(startTurn.mock.calls[0])).toContain(
      "My budget for fully managed Google ads is USD 300 a month",
    );
    expect(projectUpdate).toHaveBeenCalledWith({
      where: { id: "project-1" },
      data: { cmoPendingAdBudget: Prisma.DbNull },
    });
  });

  it("drops a budget queued in another currency before the split", async () => {
    vi.useFakeTimers({ now, toFake: ["Date"] });
    seedStrategy(strategy);
    cusoFind.mockResolvedValue({
      ...cuso,
      pendingAdBudget: { monthly: 300, currency: "EUR", userId: "user-1" },
    });
    turnFindFirst.mockResolvedValue(planTurn(1, "COMPLETED"));
    await afterCmoTurn({
      sokoBotId: "bot-1",
      userId: "user-1",
      clientTurnId: "cmo:strategy:bot-1:1",
    });
    expect(JSON.stringify(startTurn.mock.calls)).not.toContain(
      "fully managed Google ads",
    );
    expect(projectUpdate).toHaveBeenCalledWith({
      where: { id: "project-1" },
      data: { cmoPendingAdBudget: Prisma.DbNull },
    });
  });

  it("moves the month on when a production run ends, without waiting for the sync", async () => {
    await expect(
      afterCmoTurn({
        sokoBotId: "bot-1",
        userId: "user-1",
        clientTurnId: "cmo:production:bot-1:1795131677092:1:2",
      }),
    ).resolves.toBeNull();
    expect(kickCmoProduction).toHaveBeenCalledWith("bot-1");
    expect(startTurn).not.toHaveBeenCalled();
  });

  it("starts the plan when the research turn settles", async () => {
    startTurn.mockResolvedValue({ turnId: "plan-1" });
    await expect(
      afterCmoTurn({
        sokoBotId: "bot-1",
        userId: "user-1",
        clientTurnId: "cmo:onboarding:project-1:1",
      }),
    ).resolves.toEqual({ turnId: "plan-1" });
    expect(cusoFind).toHaveBeenCalledTimes(1);
  });

  it("finishes a weekly month the plan turn left short of four weeks, twice at most", async () => {
    seedStrategy(strategy);
    sokoBotFindUnique.mockResolvedValue({ versionId: "cmo-v5" });
    startTurn.mockResolvedValue({ turnId: "finish-1" });
    await expect(
      afterCmoTurn({
        sokoBotId: "bot-1",
        userId: "user-1",
        clientTurnId: "cmo:strategy:bot-1:1",
      }),
    ).resolves.toEqual({ turnId: "finish-1" });
    const started = startTurn.mock.calls[0]?.[0] as {
      clientTurnId: string;
      message: string;
    };
    expect(started.clientTurnId).toMatch(/^cmo:strategy:bot-1:finish:\d+:1$/);
    expect(started.message).toContain(
      "Finish acme.io's marketing strategy: its calendar covers 3 of four weeks, up to 2026-10-20.",
    );

    startTurn.mockClear();
    await expect(
      afterCmoTurn({
        sokoBotId: "bot-1",
        userId: "user-1",
        clientTurnId: started.clientTurnId.replace(/:1$/, ":2"),
      }),
    ).resolves.toBeNull();
    expect(startTurn).not.toHaveBeenCalled();
  });

  it("finishes a cmo-v14 month the fresh plan turn left at one day", async () => {
    seedStrategy({ ...strategy, calendar: [strategy.calendar[0]] });
    sokoBotFindUnique.mockResolvedValue({ versionId: "cmo-v14" });
    startTurn.mockResolvedValue({ turnId: "finish-1" });
    await expect(
      afterCmoTurn({
        sokoBotId: "bot-1",
        userId: "user-1",
        clientTurnId: "cmo:strategy:bot-1:1795316055955",
      }),
    ).resolves.toEqual({ turnId: "finish-1" });
    const started = startTurn.mock.calls[0]?.[0] as { message: string };
    expect(started.message).toContain("covers 1 of four weeks");
    expect(started.message).toContain("lists the other two in alsoOn");
  });

  it("resumes a short draft whose finish turn never started, from the production sync", async () => {
    seedStrategy({ ...strategy, calendar: [strategy.calendar[0]] });
    sokoBotFindUnique.mockResolvedValue({ versionId: "cmo-v14" });
    cusoFind.mockResolvedValue(HIRE);
    startTurn.mockResolvedValue({ turnId: "finish-1" });
    const now = new Date("2026-11-22T03:10:00Z");
    turnFindMany.mockResolvedValueOnce([
      {
        id: "plan-1",
        status: "COMPLETED",
        eveSessionId: null,
        createdAt: new Date("2026-11-22T02:54:00Z"),
        updatedAt: new Date("2026-11-22T02:57:00Z"),
        clientTurnId: "cmo:strategy:bot-1:1795316055955",
        sokoBotId: "bot-1",
        requestedByUserId: "user-1",
      },
    ]);
    await expect(resumeCmoMonthFinishes(now)).resolves.toBe(1);
    expect(turnFindMany).toHaveBeenCalledWith(
      expect.objectContaining({
        select: expect.objectContaining({ requestedByUserId: true }),
      }),
    );
    const started = startTurn.mock.calls[0]?.[0] as {
      clientTurnId: string;
      userId: string;
    };
    expect(started.clientTurnId).toMatch(/^cmo:strategy:bot-1:finish:\d+:1$/);
    expect(started.userId).toBe("user-1");
  });

  it("finishes a four-week month short of its cadences: NMKR's test copy planned a third", async () => {
    // Four weeks, one LinkedIn piece a week against "3 a week".
    const week = (index: number) => ({
      ...strategy.calendar[0],
      id: `w${index}`,
      date: `2026-10-${String(1 + index * 7).padStart(2, "0")}`,
    });
    seedStrategy({ ...strategy, calendar: [0, 1, 2, 3].map(week) });
    sokoBotFindUnique.mockResolvedValue({ versionId: "cmo-v5" });
    startTurn.mockResolvedValue({ turnId: "finish-1" });
    await expect(
      afterCmoTurn({
        sokoBotId: "bot-1",
        userId: "user-1",
        clientTurnId: "cmo:strategy:bot-1:1",
      }),
    ).resolves.toEqual({ turnId: "finish-1" });
    const message = (startTurn.mock.calls[0]?.[0] as { message: string })
      .message;
    // entry.fyi's Cuso stopped six times: "I could only see part of the
    // existing calendar". The message names each week's gap and holdings.
    expect(message).toContain(
      "some weeks hold fewer pieces than its cadences say",
    );
    expect(message).toContain(
      `- 2026-10-01 to 2026-10-07: add 2 on linkedin. Saved that week, so make each new piece say something else: ${strategy.calendar[0]?.title}.`,
    );
    expect(message).toContain("you need nothing more from the calendar");
    expect(message).toContain("Never lower the pace or a cadence");
    // Two weeks a turn; the next turn takes the rest.
    expect(message).not.toContain("2026-10-15 to");
  });

  it("fits a month still short after its last finish turn, so the owner can approve it", async () => {
    const week = (index: number) => ({
      ...strategy.calendar[0],
      id: `w${index}`,
      date: `2026-10-${String(1 + index * 7).padStart(2, "0")}`,
    });
    const short = seedStrategy({
      ...strategy,
      calendar: [0, 1, 2, 3].map(week),
    });
    sokoBotFindUnique.mockResolvedValue({ versionId: "cmo-v5" });
    await expect(requireCmoStrategyFitted(HIRE, short.id)).rejects.toThrow(
      "Cuso is still filling this month",
    );
    await expect(
      afterCmoTurn({
        sokoBotId: "bot-1",
        userId: "user-1",
        clientTurnId: "cmo:strategy:bot-1:finish:1795308874573:2",
      }),
    ).resolves.toBeNull();
    expect(startTurn).not.toHaveBeenCalled();
    const fitted = short.plan as unknown as MarketingStrategyPlan;
    expect(
      fitted.channels.find((channel) => channel.channel === "linkedin")
        ?.cadence,
    ).toBe("1 a week");
    await requireCmoStrategyFitted(HIRE, short.id);
  });

  it("fits a cmo-v14 month after its sixth finish turn", async () => {
    const week = (index: number) => ({
      ...strategy.calendar[0],
      id: `v14-${index}`,
      date: `2026-10-${String(1 + index * 7).padStart(2, "0")}`,
    });
    const short = seedStrategy({
      ...strategy,
      calendar: [0, 1, 2, 3].map(week),
    });
    sokoBotFindUnique.mockResolvedValue({ versionId: "cmo-v14" });
    await expect(
      afterCmoTurn({
        sokoBotId: "bot-1",
        userId: "user-1",
        clientTurnId: "cmo:strategy:bot-1:finish:1795308874573:6",
      }),
    ).resolves.toBeNull();
    expect(startTurn).not.toHaveBeenCalled();
    await requireCmoStrategyFitted(HIRE, short.id);
  });

  it("finishes a month whose funnel promises video the calendar does not hold", async () => {
    // Four weeks at the owner's "3 a week", and a play that promises video.
    const day = (index: number) => ({
      ...strategy.calendar[0],
      id: `w${index}`,
      date: `2026-10-${String(1 + Math.floor(index / 3) * 7 + (index % 3) * 2).padStart(2, "0")}`,
    });
    seedStrategy({
      ...strategy,
      channels: [
        { channel: "linkedin", cadence: "3 a week", setByOwner: true },
      ],
      pace: { level: "all_in", why: "Top volume.", perWeek: 3 },
      funnel: [
        {
          stage: "interest",
          goal: "g",
          cusoDoes: "I post how-tos.",
          channels: ["linkedin"],
          metric: "Trials",
          plays: [{ channel: "linkedin", what: "A weekly founder video" }],
        },
      ],
      calendar: Array.from({ length: 12 }, (_, index) => day(index)),
    });
    sokoBotFindUnique.mockResolvedValue({ versionId: "cmo-v5" });
    startTurn.mockResolvedValue({ turnId: "finish-1" });
    await expect(
      afterCmoTurn({
        sokoBotId: "bot-1",
        userId: "user-1",
        clientTurnId: "cmo:strategy:bot-1:1",
      }),
    ).resolves.toEqual({ turnId: "finish-1" });
    const message = (startTurn.mock.calls[0]?.[0] as { message: string })
      .message;
    expect(message).toContain(
      "the funnel's interest play on linkedin promises video",
    );
    expect(message).toContain(
      "first add the network to the alsoOn of talking videos already planned",
    );
  });

  it("says once that the strategy is ready, only when no round follows", async () => {
    seedStrategy(strategy);
    sokoBotFindUnique.mockResolvedValue({ versionId: "cmo-v5" });
    startTurn.mockResolvedValue({ turnId: "finish-1" });
    const ended = {
      sokoBotId: "bot-1",
      userId: "user-1",
      clientTurnId: "cmo:strategy:bot-1:1",
    };
    await afterCmoTurn(ended);
    expect(postSokoBotOwnerNotice).not.toHaveBeenCalled();

    await afterCmoTurn({
      ...ended,
      clientTurnId: "cmo:strategy:bot-1:finish:1:2",
    });
    expect(postSokoBotOwnerNotice).toHaveBeenCalledTimes(1);
    const notice = postSokoBotOwnerNotice.mock.calls[0]?.[0];
    expect(notice).toMatchObject({ sokoBotId: "bot-1" });
    expect(notice.content).toMatch(/^Your strategy is ready\./);
    expect(notice.content).not.toContain("@");
    expect(notice.key).toMatch(/^cmo-strategy-ready:/);

    postSokoBotOwnerNotice.mockClear();
    seedStrategy(strategy, { approvedAt: new Date() });
    await afterCmoTurn(ended);
    await afterCmoTurn({ ...ended, clientTurnId: "chat:1" });
    expect(postSokoBotOwnerNotice).not.toHaveBeenCalled();
  });

  it("finds the ready notice of a version after any later save of it", async () => {
    const { cmoStrategyAnnouncedReady } = await import(
      "./cmo-strategy.service"
    );
    messageFindFirst.mockResolvedValueOnce({ id: "notice-1" });
    await expect(
      cmoStrategyAnnouncedReady("room-1", "strategy-1"),
    ).resolves.toBe(true);
    expect(messageFindFirst).toHaveBeenLastCalledWith({
      where: {
        roomId: "room-1",
        deletedAt: null,
        clientMessageId: {
          startsWith: "soko-bot:notice:cmo-strategy-ready:strategy-1:",
        },
      },
      select: { id: true },
    });

    messageFindFirst.mockResolvedValueOnce(null);
    await expect(
      cmoStrategyAnnouncedReady("room-1", "strategy-2"),
    ).resolves.toBe(false);
  });

  it("finishes nothing for a whole month, an approved one, or a Cuso who saves in two calls", async () => {
    // Four weeks at "3 a week", the cadence the owner asked for: twelve pieces.
    const day = (index: number) => ({
      ...strategy.calendar[0],
      id: `w${index}`,
      date: `2026-10-${String(1 + Math.floor(index / 3) * 7 + (index % 3) * 2).padStart(2, "0")}`,
    });
    seedStrategy({
      ...strategy,
      channels: [
        { channel: "linkedin", cadence: "3 a week", setByOwner: true },
      ],
      pace: { level: "all_in", why: "Top volume.", perWeek: 3 },
      calendar: Array.from({ length: 12 }, (_, index) => day(index)),
    });
    sokoBotFindUnique.mockResolvedValue({ versionId: "cmo-v5" });
    const ended = {
      sokoBotId: "bot-1",
      userId: "user-1",
      clientTurnId: "cmo:strategy:bot-1:1",
    };
    await expect(afterCmoTurn(ended)).resolves.toBeNull();
    seedStrategy(strategy, { approvedAt: new Date() });
    await expect(afterCmoTurn(ended)).resolves.toBeNull();
    seedStrategy(strategy);
    sokoBotFindUnique.mockResolvedValue({ versionId: "cmo-v2" });
    await expect(afterCmoTurn(ended)).resolves.toBeNull();
    expect(startTurn).not.toHaveBeenCalled();
  });

  it("starts no plan in an eval lane: its strategy cases ask for their own", async () => {
    isEvalCusoProject.mockResolvedValueOnce(true);

    await expect(
      startCmoPlanAfterResearch({ sokoBotId: "bot-1", userId: "user-1" }),
    ).resolves.toBeNull();
    expect(startTurn).not.toHaveBeenCalled();
  });

  it("starts the plan once the research saved the essentials", async () => {
    startTurn.mockResolvedValue({ turnId: "plan-1" });

    await expect(
      startCmoPlanAfterResearch({ sokoBotId: "bot-1", userId: "user-1" }),
    ).resolves.toEqual({ turnId: "plan-1" });

    expect(startTurn).toHaveBeenCalledTimes(1);
    expect(startTurn.mock.calls[0]?.[0]).toMatchObject({
      sokoBotId: "bot-1",
      userId: "user-1",
      clientTurnId: expect.stringMatching(/^cmo:strategy:bot-1:/),
    });
  });

  it("starts nothing when the research ended without the essentials", async () => {
    cusoFind.mockResolvedValue({ ...cuso, brandBrain: { profile: {} } });
    await expect(
      startCmoPlanAfterResearch({ sokoBotId: "bot-1", userId: "user-1" }),
    ).resolves.toBeNull();
    expect(startTurn).not.toHaveBeenCalled();
  });

  it("starts nothing once a plan was started or written", async () => {
    turnFindFirst.mockResolvedValueOnce(planTurn(30, "COMPLETED"));
    await expect(
      startCmoPlanAfterResearch({ sokoBotId: "bot-1", userId: "user-1" }),
    ).resolves.toBeNull();

    seedStrategy(strategy);
    await expect(
      startCmoPlanAfterResearch({ sokoBotId: "bot-1", userId: "user-1" }),
    ).resolves.toBeNull();
    expect(startTurn).not.toHaveBeenCalled();
  });

  it("starts the first plan after an admin in-place restart even when pre-restart strategy turns exist", async () => {
    const preRestart = planTurn(30, "COMPLETED");
    const restartedAt = new Date(preRestart.createdAt.getTime() + 60_000);
    memoryRevisionFindFirst.mockResolvedValueOnce({ createdAt: restartedAt });
    turnFindFirst.mockImplementationOnce(
      async (args?: { where?: { createdAt?: { gte?: Date } } }) => {
        if (
          args?.where?.createdAt?.gte &&
          preRestart.createdAt < args.where.createdAt.gte
        ) {
          return null;
        }
        return preRestart;
      },
    );
    startTurn.mockResolvedValue({ turnId: "plan-after-restart" });

    await expect(
      startCmoPlanAfterResearch({ sokoBotId: "bot-1", userId: "user-1" }),
    ).resolves.toEqual({ turnId: "plan-after-restart" });
    expect(turnFindFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          sokoBotId: "bot-1",
          createdAt: { gte: restartedAt },
        }),
      }),
    );
  });

  it("starts the first plan after a brand fix that ran before it", async () => {
    turnFindFirst.mockResolvedValue({
      ...planTurn(3, "COMPLETED"),
      id: "fix-1",
      clientTurnId: "cmo:strategy:bot-1:fix:1:1",
    });
    startTurn.mockResolvedValue({ turnId: "plan-2" });
    await expect(
      startCmoPlanAfterResearch({ sokoBotId: "bot-1", userId: "user-1" }),
    ).resolves.toEqual({ turnId: "plan-2" });
  });

  it("never takes a running fix or patch for the plan", async () => {
    for (const clientTurnId of [
      "cmo:strategy:bot-1:fix:1:1",
      "cmo:strategy:bot-1:patch:1",
    ]) {
      turnFindFirst.mockResolvedValue({
        ...planTurn(13),
        id: "change-1",
        clientTurnId,
      });
      // A change waits for it to land.
      await expect(
        requestCmoStrategy({
          projectId: "project-1",
          userId: "user-1",
          note: "Fewer posts",
        }),
      ).rejects.toThrow("finishing a change");
      // A plain ask gets it back: the first plan starts once it ends.
      await expect(
        requestCmoStrategy({ projectId: "project-1", userId: "user-1" }),
      ).resolves.toEqual({ turnId: "change-1" });
    }
    expect(expireTurn).not.toHaveBeenCalled();
    expect(startTurn).not.toHaveBeenCalled();
  });

  it("lets Looks like us confirm without starting a second plan", async () => {
    turnFindFirst.mockResolvedValue(planTurn(2));

    await expect(
      requestCmoStrategy({ projectId: "project-1", userId: "user-1" }),
    ).resolves.toEqual({ turnId: "plan-1" });

    expect(startTurn).not.toHaveBeenCalled();
  });

  it("starts one plan when Looks like us races the research's end", async () => {
    // Core runs one turn at a time per bot: the second start is refused,
    // and by then the first one's turn is there to read.
    let started = false;
    turnFindFirst.mockImplementation(async () =>
      started ? planTurn(0) : null,
    );
    startTurn.mockImplementation(async () => {
      if (started) throw new Error("Soko Bot is already working");
      started = true;
      return { turnId: "plan-1" };
    });

    const [fromResearch, fromApprove] = await Promise.all([
      startCmoPlanAfterResearch({ sokoBotId: "bot-1", userId: "user-1" }),
      requestCmoStrategy({ projectId: "project-1", userId: "user-1" }),
    ]);

    expect(fromResearch).toEqual({ turnId: "plan-1" });
    expect(fromApprove).toEqual({ turnId: "plan-1" });
    expect(started).toBe(true);
  });

  it("refuses a change while the plan is still being written", async () => {
    turnFindFirst.mockResolvedValue(planTurn(2));
    await expect(
      requestCmoStrategy({
        projectId: "project-1",
        userId: "user-1",
        note: "Fewer posts",
      }),
    ).rejects.toThrow("still writing the strategy");
    expect(startTurn).not.toHaveBeenCalled();
  });

  it("keeps an ad budget set while the plan is being written, for when it lands", async () => {
    // The budget reads the clock itself.
    vi.useFakeTimers({ now, toFake: ["Date"] });
    turnFindFirst.mockResolvedValue(planTurn(2));
    seedStrategy(strategy);
    await expect(
      setCmoAdBudget({
        projectId: "project-1",
        userId: "user-1",
        monthly: 500,
        currency: "eur",
      }),
    ).resolves.toEqual({ turnId: null, queued: true });
    expect(startTurn).not.toHaveBeenCalled();
    expect(projectUpdate).toHaveBeenCalledWith({
      where: { id: "project-1" },
      data: {
        cmoPendingAdBudget: { monthly: 500, currency: "USD", userId: "user-1" },
      },
    });
  });
});

describe("saving versions", () => {
  it("also blocks a direct save that contradicts the brief after the writer falls back", async () => {
    cusoFind.mockResolvedValue(HIRE);
    seedStrategy({ ...strategy, contentLanguage: "German" });
    await expect(
      saveCmoStrategy(
        { sokoBotId: "bot-1" },
        { summary: "A new headline." },
        { turnId: "turn-1", requestedLanguage: "English" },
      ),
    ).rejects.toThrow("set contentLanguage to English");
    expect(strategyRows).toHaveLength(1);
  });

  it("adds a version per turn and completes it with the turn's later saves", async () => {
    cusoFind.mockResolvedValue(HIRE);
    const running = seedStrategy(strategy, {
      approvedAt: new Date("2026-10-01T09:00:00Z"),
    });

    await saveCmoStrategy(
      { sokoBotId: "bot-1" },
      { summary: "A sharper headline." },
      { turnId: "turn-1", now: new Date("2026-10-01T12:00:00Z") },
    );
    await saveCmoStrategy(
      { sokoBotId: "bot-1" },
      { calendar: [strategy.calendar[0]!] },
      { turnId: "turn-1", now: new Date("2026-10-01T12:00:00Z") },
    );

    expect(strategyRows).toHaveLength(2);
    const added = strategyRows.find((row) => row.id !== running.id)!;
    expect(added).toMatchObject({
      authorTurnId: "turn-1",
      authorSokoBotId: "bot-1",
      approvedAt: null,
    });
    expect(plan(added).summary).toBe("A sharper headline.");
    // The approved version is never rewritten by a new plan.
    expect(plan(running)).toEqual(strategy);
  });

  const ownerSet = (row: (typeof strategyRows)[number]) =>
    (plan(row).channels[0] as { setByOwner?: boolean } | undefined)?.setByOwner;

  it("marks a cadence the owner lowered in chat as theirs, and never one Cuso marks himself", async () => {
    cusoFind.mockResolvedValue(HIRE);
    seedStrategy(strategy);
    const linkedin = (cadence: string, setByOwner?: boolean) => ({
      channels: [
        { channel: "linkedin", cadence, role: "main" as const, setByOwner },
      ],
    });
    turnFindUnique.mockResolvedValueOnce({
      source: "CHAT",
      userMessage: "Only 1 a day on LinkedIn, please.",
    });
    await saveCmoStrategy({ sokoBotId: "bot-1" }, linkedin("1 a day"), {
      turnId: "turn-1",
    });
    expect(ownerSet(strategyRows.at(-1)!)).toBe(true);

    turnFindUnique.mockResolvedValueOnce({
      source: "SCHEDULE",
      userMessage: "Daily check",
    });
    await saveCmoStrategy({ sokoBotId: "bot-1" }, linkedin("1 a week", true), {
      turnId: "turn-2",
    });
    expect(ownerSet(strategyRows.at(-1)!)).toBeUndefined();
  });

  it("starts a new version once the turn's own one was approved", async () => {
    cusoFind.mockResolvedValue(HIRE);
    seedStrategy(strategy, {
      authorTurnId: "turn-1",
      approvedAt: new Date("2026-10-01T09:00:00Z"),
    });

    await saveCmoStrategy({ sokoBotId: "bot-1" }, revised, {
      turnId: "turn-1",
    });

    expect(strategyRows).toHaveLength(2);
    expect(plan(strategyRows[0]!)).toEqual(strategy);
  });

  describe("pictures of the approved month", () => {
    const STYLE_A = "01a1eb53-3608-720e-8fa1-84dcd2eb5ec9";
    const STYLE_B = "01a1eb55-a767-7259-af74-b1d86f203752";
    const picture = (patch: Record<string, unknown>) => ({
      ...strategy.calendar[0]!,
      format: "image",
      visual: "The booking page on a desk",
      ...patch,
    });
    const savePieces = (calendar: unknown[]) =>
      saveCmoStrategy({ sokoBotId: "bot-1" }, { calendar } as never, {
        turnId: "turn-2",
        part: "pieces",
      });

    beforeEach(() => {
      cusoFind.mockResolvedValue(HIRE);
      seedStrategy(strategy, { approvedAt: new Date("2026-10-01T09:00:00Z") });
      libraryAvailable.mockReturnValue(true);
      referenceFindMany.mockResolvedValue([{ id: STYLE_A }, { id: STYLE_B }]);
      postFindMany.mockResolvedValue([
        {
          id: "01a10b97-d4d3-7264-b4d5-0a396e87c0ad",
          status: "DRAFT",
          planning: {
            id: "other",
            title: "Styled before",
            format: "image",
            styleReferenceId: STYLE_B,
          },
        },
      ]);
    });
    afterEach(() => libraryAvailable.mockReturnValue(false));

    it("refuses a picture without a library style, and saves nothing", async () => {
      await expect(savePieces([picture({ id: "p1" })])).rejects.toThrow(
        "p1 has a picture and no style",
      );
      expect(postCreateMany).not.toHaveBeenCalled();
      expect(postUpdateMany).not.toHaveBeenCalled();
    });

    it("refuses a reference another piece of the month already uses", async () => {
      await expect(
        savePieces([picture({ id: "p1", styleReferenceId: STYLE_B })]),
      ).rejects.toThrow("p1 and other use the same style reference");
      await expect(
        savePieces([
          picture({ id: "p1", styleReferenceId: STYLE_A }),
          picture({ id: "p2", styleReferenceId: STYLE_A }),
        ]),
      ).rejects.toThrow("p2 and p1 use the same style reference");
    });

    it("allows cross-post siblings sharing a style reference in stored posts without blocking other pieces", async () => {
      postFindMany.mockResolvedValue([
        {
          id: "01a10b97-d4d3-7264-b4d5-0a396e87c0a1",
          status: "DRAFT",
          planning: {
            id: "m-tiktok-20261214-1",
            title: "Shared video",
            format: "video",
            channel: "tiktok",
            styleReferenceId: STYLE_B,
          },
        },
        {
          id: "01a10b97-d4d3-7264-b4d5-0a396e87c0a2",
          status: "DRAFT",
          planning: {
            id: "m-tiktok-20261214-1@instagram",
            videoOf: "m-tiktok-20261214-1",
            title: "Shared video",
            format: "reel",
            channel: "instagram",
            styleReferenceId: STYLE_B,
          },
        },
      ]);

      await expect(
        savePieces([picture({ id: "p1", styleReferenceId: STYLE_A })]),
      ).resolves.toBeDefined();
      await expect(
        savePieces([picture({ id: "p2", styleReferenceId: STYLE_B })]),
      ).rejects.toThrow(
        "p2 and m-tiktok-20261214-1 use the same style reference",
      );
    });

    // cmo-v9 (2026-11-21): NMKR's visuals named "cream paper, dark ink, one
    // green accent" and "no extra text", and the look overrode the print's.
    it("refuses a cmo-v9 styled visual that names its own look, and keeps a scene", async () => {
      const save = (visual: string, sceneVisuals: boolean) =>
        saveCmoStrategy(
          { sokoBotId: "bot-1" },
          {
            calendar: [
              picture({ id: "p1", styleReferenceId: STYLE_A, visual }),
            ],
          } as never,
          { turnId: "turn-2", part: "pieces", sceneVisuals },
        );
      const styledVisual =
        "A three-step pictogram of a mint, cream paper, dark ink and one green accent; no extra text.";
      await expect(save(styledVisual, true)).rejects.toThrow(
        "p1 (pictogram, accent, cream paper, dark ink, no extra text)",
      );
      await expect(save(styledVisual, true)).rejects.toThrow(
        "Describe the scene only",
      );
      expect(postCreateMany).not.toHaveBeenCalled();
      expect(postUpdateMany).not.toHaveBeenCalled();
      // cmo-v8 saves it as before.
      await expect(save(styledVisual, false)).resolves.toBeDefined();
      await expect(
        save(
          "A crane hook lifting a glowing green token above a factory city.",
          true,
        ),
      ).resolves.toBeDefined();
    });

    it("refuses a styled carousel without its words per slide, and an id the library lacks", async () => {
      const carousel = picture({
        id: "c1",
        format: "images",
        styleReferenceId: STYLE_A,
        slides: ["The board", "The gate"],
      });
      await expect(savePieces([carousel])).rejects.toThrow(
        "c1 needs slideHeadlines, one entry per slide (2)",
      );
      referenceFindMany.mockResolvedValue([]);
      await expect(
        savePieces([picture({ id: "p1", styleReferenceId: STYLE_A })]),
      ).rejects.toThrow(`${STYLE_A} is no style reference`);
    });

    it("saves styled pictures, a plain one where there is no library, and text as before", async () => {
      referenceFindMany.mockResolvedValue([
        { id: STYLE_A },
        { id: "01a1eb1e-6063-70a2-bcc4-03bab65abd2f" },
      ]);
      await savePieces([
        picture({ id: "p1", styleReferenceId: STYLE_A, headline: "Book it" }),
        picture({
          id: "c1",
          format: "images",
          styleReferenceId: "01a1eb1e-6063-70a2-bcc4-03bab65abd2f",
          slides: ["The board", "The gate"],
          slideHeadlines: ["Review the drafts", "Then it goes live"],
        }),
        { ...strategy.calendar[0]!, id: "t1", draft: "Words only." },
      ]);
      expect(postCreateMany).toHaveBeenCalledTimes(1);
      postCreateMany.mockClear();
      libraryAvailable.mockReturnValue(false);
      await savePieces([picture({ id: "p9" })]);
      expect(postCreateMany).toHaveBeenCalledTimes(1);
    });
  });

  it("fills pieces into the approved version's Social posts, not a newer draft", async () => {
    cusoFind.mockResolvedValue(HIRE);
    const running = seedStrategy(strategy, {
      approvedAt: new Date("2026-10-01T09:00:00Z"),
    });
    const draft = seedStrategy(revised);
    const postId = "01a10b97-d4d3-7264-b4d5-0a396e87c0ad";
    postFindMany.mockResolvedValue([
      {
        id: postId,
        status: "DRAFT",
        provider: "linkedin",
        text: "Customer story",
        revision: 0,
        planning: { id: "a", title: "Customer story", format: "post" },
      },
    ]);
    connectionFindMany.mockResolvedValue([
      { id: "conn-li", provider: "linkedin" },
    ]);
    const newsletter = {
      id: "nl",
      date: "2026-10-22",
      channel: "newsletter",
      title: "October issue",
      format: "issue",
      status: "draft" as const,
      draft: "Hello.",
    };

    await saveCmoStrategy(
      { sokoBotId: "bot-1" },
      {
        calendar: [
          // By the post's id, as Cuso's calendar shows it.
          {
            ...strategy.calendar[0]!,
            id: postId,
            draft: "Written.",
            hook: "Ten minutes.",
          },
          {
            ...strategy.calendar[0]!,
            id: "news",
            date: "2026-10-21",
            time: "08:00",
            title: "Award",
            brief: "We won.",
          },
          newsletter,
        ],
      },
      { turnId: "turn-2", part: "pieces" },
    );

    expect(postUpdateMany).toHaveBeenCalledWith({
      where: { id: postId, marketingStrategyId: running.id, revision: 0 },
      data: {
        planning: {
          id: "a",
          title: "Customer story",
          format: "post",
          hook: "Ten minutes.",
          textAuthored: true,
        },
        scheduledAt: new Date("2026-10-20T09:00:00Z"),
        text: "Written.",
        revision: { increment: 1 },
      },
    });
    // A piece the daily watch adds is a new draft of the running version.
    expect(postCreateMany).toHaveBeenCalledWith({
      data: [
        expect.objectContaining({
          marketingStrategyId: running.id,
          workspaceId: "ws-1",
          provider: "linkedin",
          socialConnectionId: "conn-li",
          status: "DRAFT",
          text: "We won.",
          scheduledAt: new Date("2026-10-21T08:00:00Z"),
          creatorSokoBotId: "bot-1",
          planning: expect.objectContaining({ id: "news", title: "Award" }),
        }),
      ],
    });
    // A new piece that is a file joins the running version's calendar
    // without its words, which its file holds; no other version changes.
    const { draft: _words, ...planned } = newsletter;
    expect(strategyRows).toHaveLength(2);
    expect(plan(running).calendar).toEqual([...strategy.calendar, planned]);
    expect(plan(draft)).toEqual(revised);
  });

  it("adds a search ad written in chat to the approved calendar, without its parts", async () => {
    cusoFind.mockResolvedValue(HIRE);
    const running = seedStrategy(strategy, {
      approvedAt: new Date("2026-10-01T09:00:00Z"),
    });
    const ad = {
      id: "kw-calendly-alternative",
      date: "2026-10-22",
      channel: "google_ads",
      title: "Calendly alternative search ad",
      format: "search_ad",
      status: "draft" as const,
      campaignId: "competitor-searches",
      draft: "Headlines:\n- Calendly Alternative",
      searchAd: {
        keywords: ["calendly alternative"],
        headlines: ["Calendly Alternative", "Open Source Scheduling", "Free"],
        descriptions: ["Scheduling you own.", "Start free in two minutes."],
        finalUrl: "https://acme.io",
        location: "United States",
      },
    };

    await saveCmoStrategy(
      { sokoBotId: "bot-1" },
      { calendar: [ad] },
      { turnId: "turn-2", part: "pieces" },
    );
    // Sent again, it is already planned and is not added twice.
    await saveCmoStrategy(
      { sokoBotId: "bot-1" },
      { calendar: [ad] },
      { turnId: "turn-3", part: "pieces" },
    );

    const { draft: _words, searchAd: _parts, ...planned } = ad;
    expect(plan(running).calendar).toEqual([...strategy.calendar, planned]);
  });

  it("refuses a new piece in a format its channel does not have", async () => {
    cusoFind.mockResolvedValue(HIRE);
    const running = seedStrategy(strategy, {
      approvedAt: new Date("2026-10-01T09:00:00Z"),
    });

    await expect(
      saveCmoStrategy(
        { sokoBotId: "bot-1" },
        {
          calendar: [
            {
              id: "page",
              date: "2026-10-22",
              channel: "google_ads",
              title: "Calendly alternative page",
              format: "landing_page",
              status: "draft" as const,
              draft: "# Calendly alternative",
            },
          ],
        },
        { turnId: "turn-2", part: "pieces" },
      ),
    ).rejects.toThrow('google_ads has no format "landing_page"');

    expect(plan(running)).toEqual(strategy);
  });

  describe("a short video made once for TikTok, Reels and Shorts", () => {
    beforeEach(() => {
      cusoFind.mockResolvedValue(HIRE);
      seedStrategy(strategy, { approvedAt: new Date("2026-10-01T09:00:00Z") });
    });

    it("plans a Reel and a Short of the one TikTok, each in its own format", async () => {
      await saveCmoStrategy(
        { sokoBotId: "bot-1" },
        {
          calendar: [
            {
              id: "sv",
              date: "2026-10-23",
              channel: "tiktok",
              title: "Mint in three taps",
              format: "video",
              status: "draft" as const,
              visual: "A phone screen minting an NFT in three taps",
              alsoOn: ["instagram", "youtube"],
            },
          ],
        },
        { turnId: "turn-2", part: "pieces" },
      );
      const drafts = postCreateMany.mock.calls[0]?.[0].data;
      expect(
        drafts.map(
          (draft: {
            provider: string;
            planning: { id: string; format: string; videoOf?: string };
          }) => [
            draft.provider,
            draft.planning.id,
            draft.planning.format,
            draft.planning.videoOf ?? null,
          ],
        ),
      ).toEqual([
        ["tiktok", "sv", "video", null],
        ["instagram", "sv@instagram", "reel", "sv"],
        ["youtube", "sv@youtube", "short", "sv"],
      ]);
    });

    it("refuses a short video's alsoOn outside TikTok, Reels and Shorts", async () => {
      await expect(
        saveCmoStrategy(
          { sokoBotId: "bot-1" },
          {
            calendar: [
              {
                id: "sv",
                date: "2026-10-23",
                channel: "tiktok",
                title: "Mint in three taps",
                format: "video",
                status: "draft" as const,
                alsoOn: ["x"],
              },
            ],
          },
          { turnId: "turn-2", part: "pieces" },
        ),
      ).rejects.toThrow(
        /sv cannot also go out on x: alsoOn takes instagram, youtube/,
      );
    });
  });

  describe("a talking video that also goes out on other networks", () => {
    const video = {
      id: "tv",
      date: "2026-10-23",
      time: "17:00",
      channel: "instagram",
      title: "One link, no emails",
      format: "talking_video",
      status: "draft" as const,
      script:
        "Stop emailing back and forth. Send one booking link and let people pick a time.",
      presenter: "maya",
      voice: "Sarah",
      alsoOn: ["youtube", "facebook"],
    };
    const stored = (planning: object, provider: string, id: string) => ({
      id,
      status: "DRAFT",
      provider,
      text: video.title,
      revision: 0,
      planning: { title: video.title, format: video.format, ...planning },
    });

    beforeEach(() => {
      cusoFind.mockResolvedValue(HIRE);
      seedStrategy(strategy, { approvedAt: new Date("2026-10-01T09:00:00Z") });
    });

    it("plans one post per network, each showing the one video", async () => {
      await saveCmoStrategy(
        { sokoBotId: "bot-1" },
        { calendar: [video] },
        { turnId: "turn-2", part: "pieces" },
      );

      const drafts = postCreateMany.mock.calls[0]?.[0].data;
      expect(
        drafts.map((draft: { provider: string; planning: object }) => [
          draft.provider,
          draft.planning,
        ]),
      ).toEqual([
        [
          "instagram",
          expect.objectContaining({
            id: "tv",
            alsoOn: ["youtube", "facebook"],
          }),
        ],
        [
          "youtube",
          expect.objectContaining({
            id: "tv@youtube",
            videoOf: "tv",
            script: video.script,
            presenter: "maya",
          }),
        ],
        [
          "facebook",
          expect.objectContaining({ id: "tv@facebook", videoOf: "tv" }),
        ],
      ]);
      expect(drafts[1].planning).not.toHaveProperty("alsoOn");
      expect(drafts[1].scheduledAt).toEqual(drafts[0].scheduledAt);
    });

    it("gives every post a new script and cancels a network taken off the list", async () => {
      postFindMany.mockResolvedValue([
        stored(
          { id: "tv", script: video.script, alsoOn: video.alsoOn },
          "instagram",
          "p-ig",
        ),
        stored(
          { id: "tv@youtube", videoOf: "tv", script: video.script },
          "youtube",
          "p-yt",
        ),
        stored(
          { id: "tv@facebook", videoOf: "tv", script: video.script },
          "facebook",
          "p-fb",
        ),
      ]);
      const script = `${video.script} Try it on your next call.`;

      await saveCmoStrategy(
        { sokoBotId: "bot-1" },
        { calendar: [{ ...video, id: "p-ig", script, alsoOn: ["youtube"] }] },
        { turnId: "turn-2", part: "pieces" },
      );

      expect(postUpdateMany).toHaveBeenCalledWith({
        where: expect.objectContaining({
          id: "p-fb",
          marketingStrategyId: expect.any(String),
          revision: 0,
        }),
        data: expect.objectContaining({ status: "CANCELED" }),
      });
      expect(postUpdateMany).toHaveBeenCalledWith({
        where: {
          id: "p-yt",
          marketingStrategyId: expect.any(String),
          revision: 0,
        },
        data: expect.objectContaining({
          planning: expect.objectContaining({ videoOf: "tv", script }),
        }),
      });
      expect(postCreateMany).not.toHaveBeenCalled();
    });

    it("keeps a copy speaking its entry's script when the copy itself is saved", async () => {
      postFindMany.mockResolvedValue([
        stored(
          { id: "tv@youtube", videoOf: "tv", script: video.script },
          "youtube",
          "p-yt",
        ),
      ]);

      await saveCmoStrategy(
        { sokoBotId: "bot-1" },
        {
          calendar: [
            {
              ...video,
              id: "p-yt",
              channel: "youtube",
              alsoOn: undefined,
              script:
                "Another script entirely, which only this post would speak.",
              hook: "No more email ping-pong",
            },
          ],
        },
        { turnId: "turn-2", part: "pieces" },
      );

      expect(postUpdateMany).toHaveBeenCalledWith({
        where: {
          id: "p-yt",
          marketingStrategyId: expect.any(String),
          revision: 0,
        },
        data: expect.objectContaining({
          planning: expect.objectContaining({
            videoOf: "tv",
            script: video.script,
            hook: "No more email ping-pong",
          }),
        }),
      });
      const planning = postUpdateMany.mock.lastCall?.[0]?.data.planning;
      expect(planning?.videoOf).toBe("tv");
      expect(planning).not.toHaveProperty("alsoOn");
    });

    it.each([
      [
        "a network without talking videos",
        { ...video, alsoOn: ["youtube", "x"] },
        /tv cannot also go out on x: alsoOn takes linkedin, facebook, youtube, tiktok, never its own channel/,
      ],
      [
        "its own channel",
        { ...video, alsoOn: ["instagram"] },
        /tv cannot also go out on instagram/,
      ],
      [
        "a piece that is not a talking video",
        { ...video, format: "image", script: undefined },
        /tv lists alsoOn, which only a video takes/,
      ],
    ])("refuses %s, writing nothing", async (_name, entry, message) => {
      await expect(
        saveCmoStrategy(
          { sokoBotId: "bot-1" },
          { calendar: [entry] },
          { turnId: "turn-2", part: "pieces" },
        ),
      ).rejects.toThrow(message);
      expect(postCreateMany).not.toHaveBeenCalled();
    });
  });

  it("refuses pieces while no version is approved, writing nothing", async () => {
    cusoFind.mockResolvedValue(HIRE);
    const draft = seedStrategy(strategy);

    await expect(
      saveCmoStrategy(
        { sokoBotId: "bot-1" },
        { calendar: [{ ...strategy.calendar[0]!, draft: "Written." }] },
        { turnId: "turn-2", part: "pieces" },
      ),
    ).rejects.toThrow(
      /no version is approved yet; until the owner approves, change entries with part patch/,
    );

    expect(strategyRows).toHaveLength(1);
    expect(plan(draft)).toEqual(strategy);
    expect(postCreateMany).not.toHaveBeenCalled();
  });

  it("builds a rhythm's version on the approved one, not a newer draft", async () => {
    cusoFind.mockResolvedValue(HIRE);
    seedStrategy(strategy, { approvedAt: new Date("2026-10-01T09:00:00Z") });
    seedStrategy({ ...revised, goals: ["Draft goal"] });

    const saved = await saveCmoStrategy(
      { sokoBotId: "bot-1" },
      { summary: "Weekly change." },
      { turnId: "turn-3", executing: true },
    );

    expect(plan(saved).goals).toEqual(strategy.goals);
  });

  it("keeps calendar entries outside the 31 days a turn can see", async () => {
    cusoFind.mockResolvedValue(HIRE);
    const far = {
      id: "d",
      date: "2026-12-01",
      channel: "linkedin",
      title: "December",
      format: "post",
      status: "idea" as const,
    };
    seedStrategy({ ...strategy, calendar: [...strategy.calendar, far] });
    const saved = await saveCmoStrategy(
      { sokoBotId: "bot-1" },
      { ...strategy, calendar: [strategy.calendar[0]!] },
      { turnId: "turn-1", now: new Date("2026-10-07T12:00:00Z") },
    );
    // Oct 2 and Dec 1 were outside the window. Oct 8 was inside it and omitted.
    expect(plan(saved).calendar.map((entry) => entry.id)).toEqual([
      "b",
      "a",
      "d",
    ]);
  });

  // cmo-v23 (ADR 0080): a chat or rhythm sees no calendar window, so a whole
  // calendar it sends must not drop pieces it never read.
  it("keeps every unsent entry for a turn that worked without the calendar", async () => {
    cusoFind.mockResolvedValue(HIRE);
    turnFindUnique.mockResolvedValue({
      versionId: "cmo-v23",
      clientTurnId: "chat:1",
      source: "CHAT",
      userMessage: "",
    });
    const far = {
      id: "d",
      date: "2026-12-01",
      channel: "linkedin",
      title: "December",
      format: "post",
      status: "idea" as const,
    };
    seedStrategy({ ...strategy, calendar: [...strategy.calendar, far] });
    const saved = await saveCmoStrategy(
      { sokoBotId: "bot-1" },
      { ...strategy, calendar: [strategy.calendar[0]!] },
      { turnId: "turn-1", now: new Date("2026-10-07T12:00:00Z") },
    );
    expect(
      plan(saved)
        .calendar.map((entry) => entry.id)
        .sort(),
    ).toEqual(
      strategy.calendar
        .map((entry) => entry.id)
        .concat("d")
        .sort(),
    );
  });

  it("keeps a strategy turn's window on cmo-v23", async () => {
    cusoFind.mockResolvedValue(HIRE);
    turnFindUnique.mockResolvedValue({
      versionId: "cmo-v23",
      clientTurnId: "cmo:strategy:bot-1:1",
      source: "EVENT",
      userMessage: "",
    });
    const far = {
      id: "d",
      date: "2026-12-01",
      channel: "linkedin",
      title: "December",
      format: "post",
      status: "idea" as const,
    };
    seedStrategy({ ...strategy, calendar: [...strategy.calendar, far] });
    const saved = await saveCmoStrategy(
      { sokoBotId: "bot-1" },
      { ...strategy, calendar: [strategy.calendar[0]!] },
      { turnId: "turn-1", now: new Date("2026-10-07T12:00:00Z") },
    );
    expect(plan(saved).calendar.map((entry) => entry.id)).toEqual([
      "b",
      "a",
      "d",
    ]);
  });

  it("keeps what a save leaves out, so a plan can arrive in short calls", async () => {
    cusoFind.mockResolvedValue(HIRE);
    seedStrategy(strategy);
    const saved = await saveCmoStrategy(
      { sokoBotId: "bot-1" },
      { summary: "A sharper headline." },
      { turnId: "turn-1", now: new Date("2026-10-01T12:00:00Z") },
    );
    expect(plan(saved).summary).toBe("A sharper headline.");
    expect(saved.plan).toStrictEqual(JSON.parse(JSON.stringify(saved.plan)));
    expect(plan(saved).goals).toEqual(strategy.goals);
    expect(plan(saved).calendar.map((entry) => entry.id)).toEqual(
      strategy.calendar.map((entry) => entry.id),
    );
  });

  it("keeps saved previews when a weekly drafting save sends none", async () => {
    cusoFind.mockResolvedValue(HIRE);
    const preview = {
      kind: "post" as const,
      channel: "linkedin",
      title: "Sample",
      body: "A sample post.",
    };
    seedStrategy({ ...strategy, previews: [preview] });
    const saved = await saveCmoStrategy({ sokoBotId: "bot-1" }, strategy, {
      turnId: "turn-1",
    });
    expect(plan(saved).previews).toEqual([preview]);
  });

  it("keeps what Cuso fills with an empty list or text", async () => {
    // A tool call fills every field: changing one channel's cadence sent the
    // goals, the summary and the calendar empty and wiped them.
    cusoFind.mockResolvedValue(HIRE);
    seedStrategy(strategy);
    const saved = await saveCmoStrategy(
      { sokoBotId: "bot-1" },
      { ...strategy, summary: "", goals: [], calendar: [] },
      { turnId: "turn-1" },
    );
    expect(plan(saved).summary).toBe(strategy.summary);
    expect(plan(saved).goals).toEqual(strategy.goals);
    expect(plan(saved).calendar.map((entry) => entry.id)).toEqual(
      strategy.calendar.map((entry) => entry.id),
    );
  });

  it("empties a list Cuso names in clear, and only that one", async () => {
    cusoFind.mockResolvedValue(HIRE);
    const preview = {
      kind: "post" as const,
      channel: "linkedin",
      title: "Sample",
      body: "Text.",
    };
    seedStrategy({ ...strategy, previews: [preview] });
    const saved = await saveCmoStrategy(
      { sokoBotId: "bot-1" },
      { ...strategy, previews: [], goals: [] },
      { turnId: "turn-1", clear: ["previews"] },
    );
    expect(plan(saved).previews).toEqual([]);
    expect(plan(saved).goals).toEqual(strategy.goals);
  });

  it("still lets an owner clear a list", async () => {
    cusoFind.mockResolvedValue(HIRE);
    seedStrategy({
      ...strategy,
      previews: [
        { kind: "post", channel: "linkedin", title: "Sample", body: "Text." },
      ],
    });
    const owner = await saveCmoStrategy(
      { userId: "user-1", projectId: "project-1" },
      { ...strategy, previews: [] },
    );
    expect(plan(owner).previews).toEqual([]);
  });

  it("lets an owner save replace the calendar, including hidden days", async () => {
    cusoFind.mockResolvedValue(HIRE);
    seedStrategy(strategy);
    const saved = await saveCmoStrategy(
      { projectId: "project-1", userId: "user-1" },
      { ...strategy, calendar: [strategy.calendar[0]!] },
    );
    expect(saved).toMatchObject({ authorUserId: "user-1", authorTurnId: null });
    expect(plan(saved).calendar.map((entry) => entry.id)).toEqual(["a"]);
  });
});

describe("pauseCmoCalendarEntry", () => {
  const postId = "01a10b97-d4d3-7264-b4d5-0a396e87c0ad";

  it("cancels the entry's Social post and leaves the plan as approved", async () => {
    cusoFind.mockResolvedValue({ ...HIRE, userId: "user-1" });
    const running = seedStrategy(strategy, {
      approvedAt: new Date("2026-10-01T09:00:00Z"),
    });
    postFindFirst.mockResolvedValue({ status: "SCHEDULED", revision: 2 });
    cancelSocialPost.mockResolvedValue({});

    await pauseCmoCalendarEntry({
      projectId: "project-1",
      userId: "user-1",
      entryId: postId,
    });

    expect(postFindFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: postId, projectId: "project-1" },
      }),
    );
    expect(cancelSocialPost).toHaveBeenCalledWith(
      expect.objectContaining({ postId, revision: 2, projectId: "project-1" }),
    );
    expect(plan(running)).toEqual(strategy);
  });

  it("refuses a post that is already going out", async () => {
    cusoFind.mockResolvedValue({ ...HIRE, userId: "user-1" });
    seedStrategy(strategy, { approvedAt: new Date("2026-10-01T09:00:00Z") });
    postFindFirst.mockResolvedValue({ status: "PUBLISHING", revision: 3 });
    cancelSocialPost.mockRejectedValue(
      new Error("The post can no longer be canceled"),
    );

    await expect(
      pauseCmoCalendarEntry({
        projectId: "project-1",
        userId: "user-1",
        entryId: postId,
      }),
    ).rejects.toThrow("no longer be canceled");
    expect(cancelSocialPost).toHaveBeenCalledWith(
      expect.objectContaining({ postId, revision: 3 }),
    );
  });

  it("refuses an entry that is not a Social post and leaves the plan as approved", async () => {
    cusoFind.mockResolvedValue({ ...HIRE, userId: "user-1" });
    const newsletter = {
      id: "nl",
      date: "2026-10-22",
      channel: "newsletter",
      title: "October issue",
      format: "issue",
      status: "idea" as const,
    };
    const running = seedStrategy(
      { ...strategy, calendar: [...strategy.calendar, newsletter] },
      { approvedAt: new Date("2026-10-01T09:00:00Z") },
    );

    await expect(
      pauseCmoCalendarEntry({
        projectId: "project-1",
        userId: "user-1",
        entryId: "nl",
      }),
    ).rejects.toThrow(/Social post/);

    expect(plan(running).calendar.at(-1)?.status).toBe("idea");
  });
});

describe("keepCalendarWork", () => {
  const entry = (id: string, date: string, title: string, draft?: string) => ({
    id,
    date,
    channel: "linkedin",
    title,
    format: "post",
    status: "idea" as const,
    ...(draft ? { draft } : {}),
  });

  it("gives a kept entry its draft back", () => {
    const kept = keepCalendarWork(
      [entry("a", "2026-11-02", "Customer story", "Full text")],
      [entry("a", "2026-11-02", "Customer story")],
    );
    expect(kept[0]?.draft).toBe("Full text");
  });

  it("keeps every field a kept entry leaves out", () => {
    const kept = keepCalendarWork(
      [
        {
          ...entry("a", "2026-11-02", "Customer story", "Full text"),
          imageFileId: "file-1",
        },
      ],
      [entry("a", "2026-11-09", "Customer story")],
    );
    expect(kept[0]).toMatchObject({
      date: "2026-11-09",
      draft: "Full text",
      imageFileId: "file-1",
    });
  });

  it("leaves the old piece's files behind when the entry changes channel", () => {
    const kept = keepCalendarWork(
      [
        {
          ...entry("a", "2026-11-02", "Customer story", "Full text"),
          imageFileId: "file-1",
        },
      ],
      [{ ...entry("a", "2026-11-02", "Customer story"), channel: "x" }],
    );
    expect(kept[0]?.draft).toBe("Full text");
    expect(kept[0]?.imageFileId).toBeUndefined();
  });

  it("drops a stale draft when the piece was rewritten", () => {
    const kept = keepCalendarWork(
      [entry("a", "2026-11-02", "Customer story", "Full text")],
      [entry("a", "2026-11-02", "A new angle")],
    );
    expect(kept[0]?.draft).toBeUndefined();
  });

  it("shows a moved piece once", () => {
    const kept = keepCalendarWork(
      [entry("a", "2026-11-04", "Launch day", "Text")],
      [
        entry("a", "2026-11-04", "Launch day", "Text"),
        entry("a2", "2026-11-07", "Launch day", "Text"),
        entry("b", "2026-11-05", "Something else"),
      ],
    );
    expect(kept.map((item) => item.id)).toEqual(["a2", "b"]);
  });

  it("keeps a series that repeats a title with new words", () => {
    const kept = keepCalendarWork(
      [entry("a", "2026-11-04", "Tip of the week", "Tip one")],
      [
        entry("a", "2026-11-04", "Tip of the week", "Tip one"),
        entry("b", "2026-11-11", "Tip of the week", "Tip two"),
      ],
    );
    expect(kept.map((item) => item.id)).toEqual(["a", "b"]);
  });
});

describe("withoutDashes", () => {
  it("rewrites em and en dashes, keeps number ranges", () => {
    expect(
      withoutDashes({
        hook: "Fresh bread — every morning",
        list: ["Open 7–11", "Soft – and warm"],
      }),
    ).toEqual({
      hook: "Fresh bread, every morning",
      list: ["Open 7-11", "Soft, and warm"],
    });
  });
});

describe("plan questions", () => {
  const question = (id: string, patch = {}) => ({
    id,
    question: "Do you get about 30 orders a week?",
    statement: "About 30 orders a week.",
    ...patch,
  });

  it("keeps the owner's answers when Cuso saves the questions again", () => {
    const kept = keepAnswers(
      [question("q1"), question("q2")],
      [question("q1", { answer: "no", note: "About 80" })],
    );
    expect(kept[0]).toMatchObject({ answer: "no", note: "About 80" });
    expect(kept[1]).not.toHaveProperty("answer");
  });

  it("drops a check that repeats a Brand Brain question when Cuso saves the strategy", async () => {
    cusoFind.mockResolvedValue(HIRE);
    brainFindUnique.mockResolvedValue({
      body: {
        summary: "Acme sells rockets.",
        voice: { tone: "Direct", do: [], dont: [], examples: [] },
        audience: ["Founders"],
        products: ["Rockets"],
        competitors: [],
        channels: [],
        profile: {},
        questions: [
          {
            id: "primary-buyer",
            question: "Are independent writers the main buyer for Acme?",
            statement: "Independent writers are the main buyer",
            section: "customers",
          },
        ],
      },
    });
    await saveCmoStrategy(
      { sokoBotId: "bot-1" },
      {
        ...strategy,
        questions: [
          question("buyers", {
            question: "Are independent writers your main buyers?",
          }),
          question("orders"),
        ],
      },
      { turnId: "turn-1" },
    );
    const saved = strategyRows.at(-1)?.plan as {
      questions: { id: string }[];
    };
    expect(saved.questions.map((asked) => asked.id)).toEqual(["orders"]);
  });

  it("turns each no into a change for Cuso, and all yes into none", () => {
    expect(
      cmoPlanAnswerNote([
        question("q1", { answer: "yes" }),
        question("q2", { answer: "unsure" }),
      ]),
    ).toBeNull();
    const note = cmoPlanAnswerNote([
      question("q1", { answer: "no", note: "About 80" }),
      question("q2", { answer: "yes" }),
    ]);
    expect(note).toContain(
      '"Do you get about 30 orders a week?" No. What is true: About 80',
    );
    expect(note).toContain("You had assumed: About 30 orders a week.");
    expect(
      cmoPlanAnswerNote([
        question("q1", { answer: "unsure", note: "We rebrand in January" }),
        question("q2", { answer: "yes", note: "Mostly in the US" }),
      ]),
    ).toMatch(
      /Not sure\. The owner added: We rebrand in January[\s\S]*Yes\. The owner added: Mostly in the US/,
    );
  });
});

/**
 * A first plan that keeps the hard rules: 16 pieces whose approach and
 * pillar shares match the plan's, and a short summary. Week one has its
 * briefs; weeks two to four are titles.
 */
function wholePlan() {
  const calendar = Array.from({ length: 16 }, (_, index) => ({
    id: `e${index + 1}`,
    date: `2026-11-${String(10 + index).padStart(2, "0")}`,
    time: "09:00",
    channel: "linkedin",
    format: "text",
    title: `Piece ${index + 1}`,
    status: "idea" as const,
    approach:
      index % 2 === 0 ? ("educational" as const) : ("product-led" as const),
    pillar: index % 2 === 0 ? "Setup" : "Proof",
    ...(index < 4
      ? { brief: `What piece ${index + 1} shows.`, why: "Week one." }
      : {}),
  }));
  return {
    month: "2026-11",
    summary: "Weeks one and two teach setup; weeks three and four show proof.",
    goals: ["More demo requests"],
    pillars: [
      { name: "Setup", share: 50 },
      { name: "Proof", share: 50 },
    ],
    channels: [{ channel: "linkedin", cadence: "4 posts a week" }],
    mix: [
      {
        approach: "educational" as const,
        share: 50,
        why: "Buyers learn first.",
      },
      { approach: "product-led" as const, share: 50, why: "Then they see it." },
    ],
    pace: { level: "steady" as const, why: "A calm start.", perWeek: 4 },
    ads: {
      monthly: 0,
      currency: "EUR",
      expect: "No ads yet.",
      without: "Posts carry the month.",
    },
    calendar,
  };
}

type WholePlan = ReturnType<typeof wholePlan> & {
  patched: unknown[];
  changes: string[];
};
const planOf = (row: { plan: unknown }) => row.plan as WholePlan;

describe("a plan in two parts", () => {
  beforeEach(() => cusoFind.mockResolvedValue(HIRE));

  it("shows the plan part before the calendar part exists", async () => {
    const { calendar, ...planPart } = wholePlan();

    await saveCmoStrategy({ sokoBotId: "bot-1" }, planPart, {
      turnId: "turn-1",
      rules: true,
    });

    expect(strategyRows).toHaveLength(1);
    const shown = planOf(strategyRows[0]!);
    expect(shown.summary).toBe(planPart.summary);
    expect(shown.pace).toMatchObject({ level: "steady" });
    expect(shown.calendar).toEqual([]);

    await saveCmoStrategy(
      { sokoBotId: "bot-1" },
      { calendar },
      { turnId: "turn-1", rules: true },
    );
    expect(strategyRows).toHaveLength(1);
    expect(plan(strategyRows[0]!).calendar).toHaveLength(16);
  });

  it.each([
    [
      "20-word summary",
      {
        summary:
          "One two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen twenty twentyone.",
      },
    ],
    ["16 pieces", { calendar: wholePlan().calendar.slice(0, 15) }],
    [
      "shares within 7 points",
      {
        calendar: wholePlan().calendar.map((entry) => ({
          ...entry,
          approach: "educational" as const,
        })),
      },
    ],
  ])(
    "refuses a plan that breaks the %s rule and saves nothing",
    async (rule, broken) => {
      await expect(
        saveCmoStrategy(
          { sokoBotId: "bot-1" },
          { ...wholePlan(), ...broken },
          { turnId: "turn-1", rules: true },
        ),
      ).rejects.toThrow(`"${rule}"`);
      expect(strategyRows).toHaveLength(0);
    },
  );
});

describe("a change in two parts", () => {
  beforeEach(() => cusoFind.mockResolvedValue(HIRE));

  it("checks the shares once the calendar arrives, not on the plan part before it", async () => {
    await saveCmoStrategy({ sokoBotId: "bot-1" }, wholePlan(), {
      turnId: "turn-1",
      rules: true,
    });
    const { calendar, ...planPart } = wholePlan();
    const mix = [
      { approach: "educational" as const, share: 75, why: "More teaching." },
      { approach: "product-led" as const, share: 25, why: "Less product." },
    ];

    await saveCmoStrategy(
      { sokoBotId: "bot-1" },
      { ...planPart, mix },
      { turnId: "turn-2", rules: true },
    );
    await expect(
      saveCmoStrategy(
        { sokoBotId: "bot-1" },
        { calendar },
        {
          turnId: "turn-2",
          rules: true,
        },
      ),
    ).rejects.toThrow('"shares within 7 points"');
  });
});

describe("a patch", () => {
  beforeEach(() => cusoFind.mockResolvedValue(HIRE));

  async function written() {
    await saveCmoStrategy({ sokoBotId: "bot-1" }, wholePlan(), {
      turnId: "turn-1",
      rules: true,
    });
    return strategyRows[0]!;
  }

  it("changes only the entries it names; the rest of the plan stays byte for byte", async () => {
    const first = await written();
    const before = planOf(first);
    const changed = { ...before.calendar[6]!, title: "A calmer piece seven" };

    await saveCmoStrategy(
      { sokoBotId: "bot-1" },
      { calendar: [changed], changes: ["Piece seven is calmer."] },
      { turnId: "turn-2", part: "patch", rules: true },
    );

    expect(strategyRows).toHaveLength(2);
    const after = planOf(strategyRows.find((row) => row.id !== first.id)!);
    expect(after.calendar[6]!.title).toBe("A calmer piece seven");
    const untouched = (calendar: { id: string }[]) =>
      JSON.stringify(calendar.filter((entry) => entry.id !== "e7"));
    expect(untouched(after.calendar)).toBe(untouched(before.calendar));
    const { calendar: _a, changes: _c, patched: _p, ...afterPlan } = after;
    const { calendar: _b, changes: _d, patched: _q, ...beforePlan } = before;
    expect(JSON.stringify(afterPlan)).toBe(JSON.stringify(beforePlan));
    // The entry as it was, so the screen can strike it through.
    expect(after.patched).toEqual([{ id: "e7", was: before.calendar[6] }]);
    expect(after.changes).toEqual(["Piece seven is calmer."]);
  });

  it("never stores a draft Cuso sends before approval, so the review never asks for what a patch cannot undo", async () => {
    const first = await written();
    const before = planOf(first);
    const drafted = {
      ...before.calendar[6]!,
      title: "A calmer piece seven",
      draft: "Written before the owner approved.",
    };

    await saveCmoStrategy(
      { sokoBotId: "bot-1" },
      { calendar: [drafted] },
      { turnId: "turn-2", part: "patch", rules: true },
    );

    const after = planOf(strategyRows.find((row) => row.id !== first.id)!);
    expect(after.calendar[6]!.title).toBe("A calmer piece seven");
    expect(after.calendar.some((entry) => "draft" in entry)).toBe(false);
  });

  it("keeps how an entry was across a turn's saves, even when sent again", async () => {
    const first = await written();
    const before = planOf(first);
    const changed = { ...before.calendar[6]!, title: "A calmer piece seven" };
    const patch = (calendar: typeof before.calendar) =>
      saveCmoStrategy(
        { sokoBotId: "bot-1" },
        { calendar },
        { turnId: "turn-2", part: "patch", rules: true },
      );

    await patch([changed]);
    await patch([changed, { ...before.calendar[7]!, title: "Eight, sharper" }]);

    const after = planOf(strategyRows.at(-1)!);
    expect(after.patched).toEqual([
      { id: "e7", was: before.calendar[6] },
      { id: "e8", was: before.calendar[7] },
    ]);
  });

  it("starts an ad budget's version with nothing struck through", async () => {
    seedStrategy({
      ...wholePlan(),
      patched: [{ id: "e7", was: wholePlan().calendar[6] }],
      changes: ["Piece seven is calmer."],
    });
    cusoFind.mockResolvedValue({
      ...HIRE,
      businessName: "Acme",
      brandBrain: {
        summary: "Acme sells rockets.",
        voice: { tone: "Direct", do: [], dont: [], examples: [] },
        audience: [],
        products: [],
        competitors: [],
        channels: [],
      },
    });
    startTurn.mockResolvedValue({ turnId: "turn-9" });

    await setCmoAdBudget({
      projectId: "project-1",
      userId: "user-1",
      monthly: 300,
      currency: "eur",
    });

    expect(planOf(strategyRows.at(-1)!)).toMatchObject({
      patched: [],
      changes: [],
    });
  });

  it("drops every ad piece when the owner says no ads", async () => {
    const plan = wholePlan();
    seedStrategy({
      ...plan,
      ads: { ...plan.ads, monthly: 500 },
      calendar: plan.calendar.map((entry, index) =>
        index === 15 ? { ...entry, channel: "meta_ads" } : entry,
      ),
    });
    cusoFind.mockResolvedValue({
      ...HIRE,
      businessName: "Acme",
      brandBrain: {
        summary: "Acme sells rockets.",
        voice: { tone: "Direct", do: [], dont: [], examples: [] },
        audience: [],
        products: [],
        competitors: [],
        channels: [],
      },
    });
    startTurn.mockResolvedValue({ turnId: "turn-9" });

    await setCmoAdBudget({
      projectId: "project-1",
      userId: "user-1",
      monthly: 0,
      currency: "eur",
    });

    const saved = planOf(strategyRows.at(-1)!);
    expect(saved.calendar.find((entry) => entry.id === "e16")).toMatchObject({
      channel: "meta_ads",
      status: "skipped",
    });
    expect(
      saved.calendar.filter((entry) => (entry.status as string) === "skipped"),
    ).toHaveLength(1);
  });

  it("keeps a $0 plan free of ads when Cuso's patch leaves one in", async () => {
    const first = await written();
    const before = planOf(first);

    await saveCmoStrategy(
      { sokoBotId: "bot-1" },
      {
        calendar: [{ ...before.calendar[15]!, channel: "google_ads" }],
      },
      { turnId: "turn-2", part: "patch", rules: true },
    );

    expect(
      planOf(strategyRows.at(-1)!).calendar.find((entry) => entry.id === "e16"),
    ).toMatchObject({ channel: "google_ads", status: "skipped" });
  });

  it("refuses a talking video that has no script or speaks as a customer", async () => {
    const first = await written();
    const before = planOf(first);
    const talking = {
      ...before.calendar[2]!,
      channel: "instagram",
      format: "talking_video",
    };

    await expect(
      saveCmoStrategy(
        { sokoBotId: "bot-1" },
        { calendar: [talking] },
        { turnId: "turn-2", part: "patch", rules: true },
      ),
    ).rejects.toThrow("has no script");
    await expect(
      saveCmoStrategy(
        { sokoBotId: "bot-1" },
        {
          calendar: [
            {
              ...talking,
              script:
                "I switched to this tool last month and it changed how my whole team books calls.",
            },
          ],
        },
        { turnId: "turn-2", part: "patch", rules: true },
      ),
    ).rejects.toThrow("speaks as a customer");
    expect(strategyRows).toHaveLength(1);

    await saveCmoStrategy(
      { sokoBotId: "bot-1" },
      {
        calendar: [
          {
            ...talking,
            script:
              "Still emailing back and forth to find a time? Send one booking link and let people pick a slot. Make yours today.",
            presenter: "maya",
            voice: "Sarah",
          },
        ],
      },
      { turnId: "turn-2", part: "patch", rules: true },
    );
    expect(
      planOf(strategyRows.at(-1)!).calendar.find(
        (entry) => entry.id === talking.id,
      ),
    ).toMatchObject({ format: "talking_video", presenter: "maya" });
  });

  it("keeps the plan whole: a patch that breaks a rule saves nothing", async () => {
    const first = await written();
    const before = planOf(first);

    await expect(
      saveCmoStrategy(
        { sokoBotId: "bot-1" },
        {
          calendar: before.calendar
            .slice(0, 3)
            .map((entry) => ({ ...entry, status: "skipped" as const })),
        },
        { turnId: "turn-2", part: "patch", rules: true },
      ),
    ).rejects.toThrow('"16 pieces"');
    expect(strategyRows).toHaveLength(1);
  });

  it("lets a patch through on a plan written before the hard rules, but never breaks a new one", async () => {
    // An older plan whose pillar shares are 25 points off the calendar.
    seedStrategy({
      ...wholePlan(),
      pillars: [
        { name: "Setup", share: 75 },
        { name: "Proof", share: 25 },
      ],
    });
    const before = planOf(strategyRows[0]!);

    await saveCmoStrategy(
      { sokoBotId: "bot-1" },
      { calendar: [{ ...before.calendar[6]!, title: "A calmer piece seven" }] },
      { turnId: "turn-2", part: "patch", rules: true },
    );
    expect(planOf(strategyRows.at(-1)!).calendar[6]?.title).toBe(
      "A calmer piece seven",
    );

    // A rule it kept still refuses the patch.
    await expect(
      saveCmoStrategy(
        { sokoBotId: "bot-1" },
        {
          calendar: before.calendar
            .slice(0, 3)
            .map((entry) => ({ ...entry, status: "skipped" as const })),
        },
        { turnId: "turn-3", part: "patch", rules: true },
      ),
    ).rejects.toThrow('"16 pieces"');
  });

  it("lets the pieces a change skips move the shares, but never a piece it rewrites", async () => {
    // 24 pieces, half educational and Setup, half product-led and Proof.
    const whole = wholePlan();
    seedStrategy({
      ...whole,
      calendar: Array.from({ length: 24 }, (_, index) => ({
        ...whole.calendar[index % 2]!,
        id: `e${index + 1}`,
        date: `2026-11-${String(5 + index).padStart(2, "0")}`,
        title: `Piece ${index + 1}`,
      })),
    });
    const before = planOf(strategyRows[0]!);
    const educational = before.calendar.filter(
      (entry) => entry.approach === "educational",
    );
    // "Fewer setup posts": four skipped leave 8 of 20 educational (40%).
    // What else a skip sends on its piece (a new pillar) counts for nothing.
    const skipped = educational.slice(0, 4).map((entry) => ({
      ...entry,
      status: "skipped" as const,
      pillar: "Proof",
    }));

    // Moving the shares by rewriting pieces is still refused.
    await expect(
      saveCmoStrategy(
        { sokoBotId: "bot-1" },
        {
          calendar: [
            ...skipped,
            ...educational.slice(4, 6).map((entry) => ({
              ...entry,
              approach: "product-led" as const,
            })),
          ],
        },
        { turnId: "turn-2", part: "patch", rules: true },
      ),
    ).rejects.toThrow('"shares within 7 points"');

    await saveCmoStrategy(
      { sokoBotId: "bot-1" },
      { calendar: skipped },
      { turnId: "turn-2", part: "patch", rules: true },
    );
    const ids = new Set(skipped.map((entry) => entry.id));
    expect(
      planOf(strategyRows.at(-1)!).calendar.filter((entry) =>
        ids.has(entry.id),
      ),
    ).toMatchObject(skipped.map(() => ({ status: "skipped" })));
  });

  it("refuses changes sent only in patched, which is Core's: nothing is saved", async () => {
    const first = await written();
    const before = planOf(first);
    const changed = { ...before.calendar[6]!, title: "A calmer piece seven" };

    await expect(
      saveCmoStrategy(
        { sokoBotId: "bot-1" },
        { calendar: [], patched: [{ id: "e7", was: changed }] },
        { turnId: "turn-2", part: "patch", rules: true },
      ),
    ).rejects.toThrow(/Send each entry you change in calendar/);
    expect(strategyRows).toHaveLength(1);
  });

  it("is cleared by the next whole save", async () => {
    await written();
    const before = planOf(strategyRows[0]!);
    await saveCmoStrategy(
      { sokoBotId: "bot-1" },
      { calendar: [{ ...before.calendar[0]!, title: "New" }] },
      { turnId: "turn-2", part: "patch", rules: true },
    );
    await saveCmoStrategy({ sokoBotId: "bot-1" }, wholePlan(), {
      turnId: "turn-3",
      rules: true,
    });

    const newest = strategyRows.at(-1)!;
    expect(plan(newest)).toMatchObject({ patched: [] });
  });
});

describe("changes after the plan", () => {
  const essentials = {
    summary: "Acme sells rockets.",
    voice: { tone: "Direct", do: [], dont: [], examples: [] },
    audience: ["Founders"],
    products: ["Rockets"],
    competitors: [],
    channels: [],
    profile: {
      company: { answer: "Acme builds rockets in Ohio.", findings: [] },
      pricing: { answer: "From 9 dollars a month.", findings: [] },
    },
  };
  const cuso = {
    ...HIRE,
    userId: "user-1",
    businessName: "Acme",
    goals: "More sales",
    brandBrain: essentials,
  };
  const now = new Date("2026-11-10T10:00:00Z");
  const turn = (kind: string, minutesAgo: number, status = "RUNNING") => ({
    id: `${kind}-turn`,
    status,
    eveSessionId: "sess-1",
    clientTurnId: `cmo:strategy:bot-1:${kind === "plan" ? "" : `${kind}:`}1`,
    createdAt: new Date(now.getTime() - minutesAgo * 60_000),
  });
  const message = () => JSON.stringify(startTurn.mock.lastCall);
  const resetTurns = () => {
    turnFindFirst.mockReset();
    startTurn.mockReset();
  };
  afterEach(() => {
    resetTurns();
    pgClock.now = null;
  });
  beforeEach(() => {
    resetTurns();
    pgClock.now = now;
    cusoFind.mockResolvedValue(cuso);
    eventFindFirst.mockResolvedValue({ createdAt: now });
    startTurn.mockResolvedValue({ turnId: "turn-9" });
  });

  it("patches the plan for a pace, never re-plans it", async () => {
    seedStrategy(wholePlan());

    await requestCmoStrategy({
      projectId: "project-1",
      userId: "user-1",
      note: "Switch to the active pace.",
      patch: true,
    });

    expect(startTurn.mock.lastCall?.[0]).toMatchObject({
      clientTurnId: expect.stringMatching(/^cmo:strategy:bot-1:patch:/),
    });
    expect(message()).toContain("Switch to the active pace.");
    expect(message()).toContain("part patch");
    expect(message()).not.toContain("Write Acme's marketing strategy");
  });

  // cmo-v8: a no to ballcaps once changed the goal and left caps in the
  // funnel's plays and a question.
  it("tells a cmo-v8 Cuso a correction is true everywhere", async () => {
    seedStrategy(wholePlan());
    sokoBotFindUnique.mockResolvedValueOnce({ versionId: "cmo-v8" });
    await requestCmoStrategy({
      projectId: "project-1",
      userId: "user-1",
      note: "No, we don't sell ballcaps anymore.",
      patch: true,
    });
    expect(message()).toContain("What the owner says is true everywhere.");
    expect(message()).not.toContain(
      "Change only the calendar entries and strategy fields this touches",
    );

    sokoBotFindUnique.mockResolvedValueOnce({ versionId: "cmo-v7" });
    await requestCmoStrategy({
      projectId: "project-1",
      userId: "user-1",
      note: "No, we don't sell ballcaps anymore.",
      patch: true,
    });
    expect(message()).toContain(
      "Change only the calendar entries and strategy fields this touches",
    );
    expect(message()).not.toContain("true everywhere");
  });

  it("patches the plan for the owner's nos and ad budget", async () => {
    seedStrategy({
      ...wholePlan(),
      questions: [
        {
          id: "q1",
          question: "Do buyers find you on LinkedIn?",
          statement: "Buyers find Acme on LinkedIn",
          answer: "no",
          note: "Through Google",
        },
      ],
    });

    await applyCmoPlanAnswers({ projectId: "project-1", userId: "user-1" });
    expect(message()).toContain("part patch");
    expect(message()).toContain("Through Google");

    await setCmoAdBudget({
      projectId: "project-1",
      userId: "user-1",
      monthly: 300,
      currency: "eur",
    });
    expect(startTurn.mock.lastCall?.[0]).toMatchObject({
      clientTurnId: expect.stringMatching(/:patch:/),
    });
    expect(message()).toContain("USD 300");
  });

  it("refuses to approve a month short of the volume it promises", async () => {
    sokoBotFindUnique.mockResolvedValue({ versionId: "cmo-v5" });
    // Three weeks, at steady: short of its weeks and the top volume.
    const short = seedStrategy(wholePlan());
    await expect(requireCmoStrategyFitted(HIRE, short.id)).rejects.toThrow(
      "Cuso is still filling this month",
    );
    // A Cuso who saves in two calls has no finish turn to fill it.
    sokoBotFindUnique.mockResolvedValue({ versionId: "cmo-v2" });
    await requireCmoStrategyFitted(HIRE, short.id);
  });

  it("refuses to approve a strategy that still shows an answer the owner said no to", async () => {
    sokoBotFindUnique.mockResolvedValue({ versionId: "cmo-v2" });
    const question = {
      id: "q1",
      question: "Can you spend about $300 on ads?",
      statement: "Acme spends $300 a month on ads",
    };
    const unfitted = seedStrategy({
      ...wholePlan(),
      questions: [{ ...question, answer: "no" }],
    });
    await expect(requireCmoStrategyFitted(HIRE, unfitted.id)).rejects.toThrow(
      "Update the strategy first",
    );

    // Cuso fitted it (his changes are listed), or nothing was a no.
    const fitted = seedStrategy({
      ...wholePlan(),
      questions: [{ ...question, answer: "no" }],
      changes: ["Removed Google Ads"],
    });
    const confirmed = seedStrategy({
      ...wholePlan(),
      questions: [{ ...question, answer: "yes" }],
    });
    await requireCmoStrategyFitted(HIRE, fitted.id);
    await requireCmoStrategyFitted(HIRE, confirmed.id);
  });

  it("refuses a patch while the plan is still being written", async () => {
    turnFindFirst.mockResolvedValue(turn("plan", 2));
    await expect(
      requestCmoStrategy({
        projectId: "project-1",
        userId: "user-1",
        note: "Switch to the active pace.",
        patch: true,
      }),
    ).rejects.toThrow("still writing the strategy");
    expect(startTurn).not.toHaveBeenCalled();
  });

  describe("an answer to a Brand Brain question", () => {
    const asked = {
      ...essentials,
      questions: [
        {
          id: "q1",
          section: "pricing" as const,
          question: "Do you start at 9 dollars a month?",
          statement: "Acme starts at 9 dollars a month.",
        },
      ],
    };
    const answer = (value: "yes" | "no" | "unsure", note?: string) =>
      answerCmoBrandQuestion({
        projectId: "project-1",
        userId: "user-1",
        questionId: "q1",
        answer: value,
        ...(note ? { note } : {}),
      });
    beforeEach(() => {
      // The stored brain follows each write.
      brainFindUnique.mockImplementation(async () => ({
        body: brainUpdate.mock.lastCall?.[0].data.body ?? asked,
      }));
    });

    it("waits on its section while the plan is written, then fixes it and patches the plan", async () => {
      // The plan started when the research ended, before the owner answered.
      turnFindFirst.mockResolvedValue(turn("plan", 2));

      await answer("no", "From 19 dollars a month.");

      const stored = brainUpdate.mock.lastCall?.[0].data.body;
      expect(stored.profile.pricing.fix).toMatchObject({
        note: expect.stringContaining("From 19 dollars a month."),
        fixed: false,
      });
      expect(startTurn).not.toHaveBeenCalled();

      // The plan lands: the fix starts as a short turn that patches it.
      seedStrategy(wholePlan());
      cusoFind.mockResolvedValue({ ...cuso, brandBrain: stored });
      turnFindFirst.mockResolvedValue(turn("plan", 1, "COMPLETED"));
      await expect(
        startNextCmoChange({ sokoBotId: "bot-1", userId: "user-1" }),
      ).resolves.toEqual({ turnId: "turn-9" });
      expect(startTurn.mock.lastCall?.[0]).toMatchObject({
        clientTurnId: expect.stringMatching(/^cmo:strategy:bot-1:fix:/),
      });
      expect(message()).toContain(
        'you asked \\"Do you start at 9 dollars a month?\\" and the owner said no',
      );
      expect(message()).toContain("part patch");
    });

    it("starts the fix at once when Cuso is free", async () => {
      seedStrategy(wholePlan());
      turnFindFirst.mockResolvedValue(turn("plan", 30, "COMPLETED"));

      await answer("no");

      expect(startTurn.mock.lastCall?.[0]).toMatchObject({
        clientTurnId: expect.stringMatching(/^cmo:strategy:bot-1:fix:/),
      });
    });

    it("takes the fix back when the owner changes a no, and never adds it twice", async () => {
      turnFindFirst.mockResolvedValue(turn("plan", 2));
      await answer("no");
      await answer("no", "From 19 dollars a month.");
      const again = brainUpdate.mock.lastCall?.[0].data.body;
      expect(again.profile.pricing.fix.note).toBe(
        "Not true: Acme starts at 9 dollars a month. True instead: From 19 dollars a month.",
      );

      await answer("yes");

      const stored = brainUpdate.mock.lastCall?.[0].data.body;
      expect(stored.profile.pricing.fix).toMatchObject({ fixed: true });
      // The plan ends: nothing is left to fix.
      seedStrategy(wholePlan());
      cusoFind.mockResolvedValue({ ...cuso, brandBrain: stored });
      turnFindFirst.mockResolvedValue(turn("plan", 1, "COMPLETED"));
      await expect(
        startNextCmoChange({ sokoBotId: "bot-1", userId: "user-1" }),
      ).resolves.toBeNull();
    });

    it("queues a no whose note is as long as a note may be, in the one write that saves the answer", async () => {
      turnFindFirst.mockResolvedValue(turn("plan", 2));
      const note = "From 19 dollars a month.".padEnd(400, ".");
      const transaction = vi.spyOn(prisma, "$transaction");
      onTestFinished(() => transaction.mockRestore());

      await answer("no", note);

      // The answer and its fix land together, or neither does.
      expect(transaction).toHaveBeenCalledTimes(1);
      const stored = brainUpdate.mock.lastCall?.[0].data.body;
      expect(stored.questions[0]).toMatchObject({ answer: "no", note });
      expect(stored.profile.pricing.fix).toMatchObject({
        note: `Not true: Acme starts at 9 dollars a month. True instead: ${note}`,
        fixed: false,
      });
    });

    it.each([
      ["unsure", "was not sure"],
      ["yes", "said yes"],
    ] as const)(
      "works a note on %s into the brand and the plan",
      async (value, said) => {
        turnFindFirst.mockResolvedValue(turn("plan", 2));

        await answer(value, "We rebrand and launch in the US on January 2.");

        const stored = brainUpdate.mock.lastCall?.[0].data.body;
        expect(stored.questions[0]).toMatchObject({ corrected: false });
        expect(stored.profile.pricing.fix).toMatchObject({
          note: expect.stringContaining("launch in the US on January 2."),
          fixed: false,
        });

        seedStrategy(wholePlan());
        cusoFind.mockResolvedValue({ ...cuso, brandBrain: stored });
        turnFindFirst.mockResolvedValue(turn("plan", 1, "COMPLETED"));
        await expect(
          startNextCmoChange({ sokoBotId: "bot-1", userId: "user-1" }),
        ).resolves.toEqual({ turnId: "turn-9" });
        expect(message()).toContain(
          `and the owner ${said}, and added: We rebrand and launch in the US on January 2.`,
        );
        expect(message()).toContain("part patch");
      },
    );

    it("takes a note back when the owner answers again without it", async () => {
      turnFindFirst.mockResolvedValue(turn("plan", 2));
      await answer("unsure", "We rebrand.");
      await answer("unsure");

      const stored = brainUpdate.mock.lastCall?.[0].data.body;
      expect(stored.profile.pricing.fix).toMatchObject({ fixed: true });
      expect(stored.questions[0]).not.toHaveProperty("corrected");
    });

    it("saves an answer whose note no longer fits beside the section's other fixes", async () => {
      turnFindFirst.mockResolvedValue(turn("plan", 2));
      const waiting = "x".repeat(1_900);
      const full = {
        ...asked,
        profile: {
          ...asked.profile,
          pricing: {
            ...asked.profile.pricing,
            fix: {
              note: waiting,
              at: "2026-01-01T00:00:00.000Z",
              fixed: false,
            },
          },
        },
      };
      brainFindUnique.mockImplementation(async () => ({
        body: brainUpdate.mock.lastCall?.[0].data.body ?? full,
      }));
      const note = "We launch in the US.".padEnd(400, ".");

      await answer("unsure", note);

      // The question carries the words; the fix's new time sends them.
      const stored = brainUpdate.mock.lastCall?.[0].data.body;
      expect(stored.questions[0]).toMatchObject({ note, corrected: false });
      expect(stored.profile.pricing.fix.note).toBe(waiting);
      expect(stored.profile.pricing.fix.at).not.toBe(
        "2026-01-01T00:00:00.000Z",
      );
    });

    it("asks nothing new when the same answer is tapped again after its section holds it", async () => {
      const done = {
        ...asked,
        questions: [
          {
            ...asked.questions[0],
            answer: "unsure",
            note: "We rebrand.",
            corrected: true,
          },
        ],
      };
      brainFindUnique.mockImplementation(async () => ({
        body: brainUpdate.mock.lastCall?.[0].data.body ?? done,
      }));
      seedStrategy(wholePlan());
      turnFindFirst.mockResolvedValue(turn("plan", 30, "COMPLETED"));

      await answer("unsure", "We rebrand.");

      expect(startTurn).not.toHaveBeenCalled();
    });

    it("leaves a yes in its section and starts nothing", async () => {
      seedStrategy(wholePlan());
      turnFindFirst.mockResolvedValue(turn("plan", 30, "COMPLETED"));

      await answer("yes");

      const stored = brainUpdate.mock.lastCall?.[0].data.body;
      expect(stored.profile.pricing.fix).toBeUndefined();
      expect(startTurn).not.toHaveBeenCalled();
    });
  });

  it("fixes one brand section in a short turn, then patches the plan it touches", async () => {
    brainFindUnique.mockResolvedValue({ body: essentials });
    seedStrategy(wholePlan());

    await fixCmoBrandSection({
      projectId: "project-1",
      userId: "user-1",
      section: "pricing",
      note: "From 19 dollars a month.",
    });

    // Only that section holds the fix; the others stay as they were.
    const body = brainUpdate.mock.lastCall?.[0].data.body;
    expect(body.profile.pricing.fix).toMatchObject({
      note: "From 19 dollars a month.",
      fixed: false,
    });
    expect(body.profile.company).toEqual({
      ...essentials.profile.company,
      openQuestions: [],
    });
    expect(startTurn.mock.lastCall?.[0]).toMatchObject({
      clientTurnId: expect.stringMatching(/^cmo:strategy:bot-1:fix:/),
    });
    expect(message()).toContain("- pricing: you wrote");
    expect(message()).toContain("From 19 dollars a month.");
    expect(message()).not.toContain("- company:");
    expect(message()).toContain("sections holding only these sections");
    expect(message()).toContain("part patch");
    expect(message()).not.toContain("send brandBrain with the essentials");
  });

  it("has a cmo-v8 Cuso fix the essentials that say what the fixed section says", async () => {
    brainFindUnique.mockResolvedValue({ body: essentials });
    seedStrategy(wholePlan());
    sokoBotFindUnique.mockResolvedValueOnce({ versionId: "cmo-v8" });

    await fixCmoBrandSection({
      projectId: "project-1",
      userId: "user-1",
      section: "company",
      note: "We build rockets in Texas, not Ohio.",
    });

    expect(message()).toContain(
      "In the same call, send brandBrain with the essentials that say the same thing rewritten to match",
    );
    expect(message()).toContain("What the owner says is true everywhere.");
  });

  it("names each question the owner said no to in a fix turn, never as 'True instead: Not true'", async () => {
    // The state the Brief me review hit: two nos on one section, each also
    // sent as that section's fix, and Cuso saved the opposite of both.
    const asked = new Date(now.getTime() - 60_000).toISOString();
    const no = {
      section: "marketing" as const,
      answer: "no" as const,
      corrected: false,
    };
    cusoFind.mockResolvedValue({
      ...cuso,
      brandBrain: {
        ...essentials,
        profile: {
          ...essentials.profile,
          marketing: {
            answer: "Word of mouth and Instagram.",
            findings: [],
            fix: {
              note: "Not true: Acme sends a customer newsletter. Not true: Acme is running paid ads.",
              at: asked,
              fixed: false,
            },
          },
        },
        questions: [
          {
            ...no,
            id: "q1",
            question: "Do you currently send a customer newsletter?",
            statement: "Acme sends a customer newsletter.",
          },
          {
            ...no,
            id: "q2",
            question: "Are you currently running paid ads?",
            statement: "Acme is running paid ads.",
          },
        ],
      },
    });
    turnFindFirst.mockResolvedValue(turn("plan", 1, "COMPLETED"));

    await startNextCmoChange({ sokoBotId: "bot-1", userId: "user-1" });

    expect(message()).not.toContain("True instead: Not true");
    expect(message()).toContain(
      'you asked \\"Do you currently send a customer newsletter?\\" and the owner said no, so this is false: \\"Acme sends a customer newsletter.\\"',
    );
    expect(message()).toContain(
      'you asked \\"Are you currently running paid ads?\\" and the owner said no',
    );
  });

  it("queues a fix while the plan is written and starts it when the plan ends", async () => {
    brainFindUnique.mockResolvedValue({ body: essentials });
    turnFindFirst.mockResolvedValue(turn("plan", 2));

    await expect(
      fixCmoBrandSection({
        projectId: "project-1",
        userId: "user-1",
        section: "pricing",
        note: "From 19 dollars a month.",
      }),
    ).resolves.toEqual({ queued: true });
    expect(startTurn).not.toHaveBeenCalled();

    const pending = brainUpdate.mock.lastCall?.[0].data.body;
    cusoFind.mockResolvedValue({ ...cuso, brandBrain: pending });
    turnFindFirst.mockResolvedValue(turn("plan", 1, "COMPLETED"));
    await expect(
      startNextCmoChange({ sokoBotId: "bot-1", userId: "user-1" }),
    ).resolves.toEqual({ turnId: "turn-9" });
    expect(message()).toContain("- pricing: you wrote");
  });

  it("never loops on a fix its own turn could not make", async () => {
    const asked = new Date(now.getTime() - 5 * 60_000).toISOString();
    const pending = {
      ...essentials,
      profile: {
        ...essentials.profile,
        pricing: {
          ...essentials.profile.pricing,
          fix: { note: "From 19 dollars.", at: asked, fixed: false },
        },
      },
    };
    cusoFind.mockResolvedValue({ ...cuso, brandBrain: pending });
    // The fix turn was sent this fix, and ended.
    turnFindFirst.mockResolvedValue({
      ...turn("fix", 3, "COMPLETED"),
      clientTurnId: `cmo:strategy:bot-1:fix:1:${Date.parse(asked)}`,
    });

    await expect(
      startNextCmoChange({ sokoBotId: "bot-1", userId: "user-1" }),
    ).resolves.toBeNull();
    expect(startTurn).not.toHaveBeenCalled();
  });

  it("runs a fix asked while the last fix turn was starting, which it never saw", async () => {
    const seen = new Date(now.getTime() - 5 * 60_000).toISOString();
    const later = new Date(now.getTime() - 4 * 60_000).toISOString();
    const pending = {
      ...essentials,
      profile: {
        company: {
          ...essentials.profile.company,
          fix: { note: "Ohio and Texas.", at: later, fixed: false },
        },
        pricing: {
          ...essentials.profile.pricing,
          fix: { note: "From 19 dollars.", at: seen, fixed: false },
        },
      },
    };
    cusoFind.mockResolvedValue({ ...cuso, brandBrain: pending });
    // Created after both fixes, but sent only the first.
    turnFindFirst.mockResolvedValue({
      ...turn("fix", 1, "COMPLETED"),
      clientTurnId: `cmo:strategy:bot-1:fix:1:${Date.parse(seen)}`,
    });

    await expect(
      startNextCmoChange({ sokoBotId: "bot-1", userId: "user-1" }),
    ).resolves.toEqual({ turnId: "turn-9" });
    expect(startTurn.mock.lastCall?.[0].clientTurnId).toMatch(
      new RegExp(`:fix:\\d+:${Date.parse(later)}$`),
    );
  });
});

describe("withoutUnaskedAds", () => {
  const plan = {
    channels: [
      { channel: "linkedin", cadence: "3 a week" },
      { channel: "Google_Ads", cadence: "2 ads this month" },
    ],
    calendar: [
      {
        id: "p1",
        date: "2026-11-20",
        channel: "linkedin",
        format: "post",
        title: "A post",
        status: "idea",
      },
      {
        id: "ad1",
        date: "2026-11-21",
        channel: "google_ads",
        format: "search_ad",
        title: "An ad",
        status: "idea",
      },
    ],
    funnel: [
      {
        stage: "awareness",
        goal: "g",
        metric: "Visits",
        channels: ["linkedin", "google_ads"],
        plays: [
          { channel: "linkedin", what: "Posts" },
          { channel: "google_ads", what: "Search ads" },
        ],
      },
    ],
    ads: {
      monthly: 600,
      currency: "USD",
      expect: "Clicks",
      without: "Posts",
      setByOwner: false,
    },
  } as unknown as MarketingStrategyPlan;

  it("takes ads Cuso planned himself out, and keeps his amount as a suggestion", () => {
    const kept = withoutUnaskedAds(plan);
    expect(kept.channels.map((channel) => channel.channel)).toEqual([
      "linkedin",
    ]);
    expect(kept.calendar.find((entry) => entry.id === "ad1")?.status).toBe(
      "skipped",
    );
    expect(kept.funnel[0]?.plays.map((play) => play.channel)).toEqual([
      "linkedin",
    ]);
    expect(kept.funnel[0]?.channels).toEqual(["linkedin"]);
    expect(kept.ads).toMatchObject({
      monthly: 0,
      suggest: { channel: "google_ads", monthly: 600 },
    });
  });

  it("keeps Meta ads on the owner's own Meta budget, and still takes Google ads out", () => {
    const withMeta = {
      ...plan,
      channels: [...plan.channels, { channel: "meta_ads", cadence: "2 ads" }],
      calendar: [
        ...plan.calendar,
        { ...plan.calendar[1], id: "meta1", channel: "meta_ads" },
      ],
      ads: { ...plan.ads, meta: { monthly: 200, currency: "EUR" } },
    } as unknown as MarketingStrategyPlan;
    const kept = withoutUnaskedAds(withMeta);
    expect(kept.channels.map((channel) => channel.channel)).toEqual([
      "linkedin",
      "meta_ads",
    ]);
    expect(kept.calendar.find((entry) => entry.id === "meta1")?.status).toBe(
      "idea",
    );
    expect(kept.calendar.find((entry) => entry.id === "ad1")?.status).toBe(
      "skipped",
    );
    expect(kept.ads).toMatchObject({
      monthly: 0,
      meta: { monthly: 200, currency: "EUR" },
    });
    // Without a Meta budget the Meta ads go too.
    const none = withoutUnaskedAds({
      ...withMeta,
      ads: { ...withMeta.ads!, meta: undefined },
    });
    expect(none.calendar.find((entry) => entry.id === "meta1")?.status).toBe(
      "skipped",
    );
  });

  it("keeps the ads once the owner said yes and set an amount", () => {
    const yes = {
      ...plan,
      ads: { ...plan.ads, setByOwner: true },
    } as MarketingStrategyPlan;
    expect(withoutUnaskedAds(yes)).toEqual(yes);
  });

  it("takes Meta ads out when the Yes is for the managed budget and Meta has none", () => {
    const yes = {
      ...plan,
      channels: [...plan.channels, { channel: "meta_ads", cadence: "2 ads" }],
      calendar: [
        ...plan.calendar,
        { ...plan.calendar[1], id: "meta1", channel: "meta_ads" },
      ],
      funnel: [
        {
          ...plan.funnel[0],
          channels: ["linkedin", "google_ads", "meta_ads"],
          plays: [
            ...plan.funnel[0]!.plays,
            { channel: "meta_ads", what: "Meta ads" },
          ],
        },
      ],
      ads: { ...plan.ads, setByOwner: true },
    } as unknown as MarketingStrategyPlan;
    const kept = withoutUnaskedAds(yes);
    expect(kept.channels.map((channel) => channel.channel)).toEqual([
      "linkedin",
      "Google_Ads",
    ]);
    expect(kept.calendar.find((entry) => entry.id === "meta1")?.status).toBe(
      "skipped",
    );
    expect(kept.calendar.find((entry) => entry.id === "ad1")?.status).toBe(
      "idea",
    );
    expect(kept.funnel[0]?.channels).toEqual(["linkedin", "google_ads"]);
    expect(kept.funnel[0]?.plays.map((play) => play.channel)).toEqual([
      "linkedin",
      "google_ads",
    ]);
    expect(kept.ads?.monthly).toBe(600);
    // With a Meta budget of the owner's own, they stay.
    const paid = {
      ...yes,
      ads: { ...yes.ads!, meta: { monthly: 200, currency: "EUR" } },
    };
    expect(withoutUnaskedAds(paid)).toBe(paid);
  });

  it("clamps budget, currency, and ad destinations on approved-strategy patches without fresh owner authorization", async () => {
    cusoFind.mockResolvedValue({
      sokoBotId: "bot-1",
      projectId: "project-1",
      workspaceId: "workspace-1",
    });
    sokoBotFindUnique.mockResolvedValue({ versionId: "cmo-v5" });
    const baseAds = {
      monthly: 500,
      currency: "USD",
      expect: "Visits",
      without: "Organic",
      setByOwner: false,
    };
    const approved = marketingStrategyPlanSchema.parse({
      ...strategy,
      ads: baseAds,
      channels: [{ channel: "google_ads", cadence: "weekly" }],
    });
    const row = seedStrategy(approved, {
      approvedAt: new Date("2026-10-01T09:00:00Z"),
    });

    // Expanding budget, changing currency, and adding an unapproved ad network without setByOwner: true is blocked.
    const saved = await saveCmoStrategy(
      { sokoBotId: "bot-1" },
      {
        ads: { ...baseAds, monthly: 5000, currency: "GBP" },
        channels: [
          ...approved.channels,
          { channel: "meta_ads", cadence: "weekly" },
        ],
      },
      { turnId: "changed-budget", part: "patch", baseVersionId: row.id },
    );
    const result = saved.plan as MarketingStrategyPlan;
    expect(result.ads?.monthly).toBe(500);
    expect(result.ads?.currency).toBe("USD");
    expect(result.channels.map((c) => c.channel)).toEqual(["google_ads"]);

    // Even when the approved base had setByOwner: true, a patch omitting ads cannot sneak in a new ad destination.
    const approvedWithYes = marketingStrategyPlanSchema.parse({
      ...approved,
      ads: { ...baseAds, setByOwner: true },
    });
    const yesRow = seedStrategy(approvedWithYes, {
      approvedAt: new Date("2026-10-02T09:00:00Z"),
    });
    const snuck = await saveCmoStrategy(
      { sokoBotId: "bot-1" },
      {
        channels: [
          ...approvedWithYes.channels,
          { channel: "meta_ads", cadence: "weekly" },
        ],
      },
      { turnId: "snuck-destination", part: "patch", baseVersionId: yesRow.id },
    );
    const snuckPlan = snuck.plan as MarketingStrategyPlan;
    expect(snuckPlan.ads?.monthly).toBe(500);
    expect(snuckPlan.channels.map((c) => c.channel)).toEqual(["google_ads"]);

    // A fresh owner authorization (setByOwner: true on this patch) allows expanding budget and destinations.
    // Meta ads run on the Meta account's own budget, so that account needs one.
    projectAdAccountFindFirst.mockResolvedValue({
      currency: "EUR",
      monthlyBudget: 200,
    });
    const authorized = await saveCmoStrategy(
      { sokoBotId: "bot-1" },
      {
        ads: { ...baseAds, monthly: 2000, setByOwner: true },
        channels: [
          ...approved.channels,
          { channel: "meta_ads", cadence: "weekly" },
        ],
      },
      { turnId: "fresh-ad-yes", part: "patch", baseVersionId: row.id },
    );
    const authorizedPlan = authorized.plan as MarketingStrategyPlan;
    expect(authorizedPlan.ads?.monthly).toBe(2000);
    expect(authorizedPlan.channels.map((c) => c.channel)).toEqual([
      "google_ads",
      "meta_ads",
    ]);
  });

  it("preserves already-approved paid ads during mid-month patches while still blocking unasked ads on unapproved plans", async () => {
    cusoFind.mockResolvedValue({
      sokoBotId: "bot-1",
      projectId: "project-1",
      workspaceId: "workspace-1",
    });
    sokoBotFindUnique.mockResolvedValue({ versionId: "cmo-v5" });
    const approvedWithAds: MarketingStrategyPlan =
      marketingStrategyPlanSchema.parse({
        ...strategy,
        channels: [
          { channel: "linkedin", cadence: "3 a week", role: "main" },
          { channel: "google_ads", cadence: "2 ads this month", role: "side" },
        ],
        calendar: [
          {
            ...strategy.calendar[0]!,
            id: "li-1",
            channel: "linkedin",
            format: "post",
          },
          {
            ...strategy.calendar[0]!,
            id: "ad-1",
            channel: "google_ads",
            format: "search_ad",
            title: "Approved search ad",
          },
        ],
        funnel: [
          {
            stage: "awareness",
            name: "Hear",
            goal: "Reach buyers",
            channels: ["linkedin", "google_ads"],
            metric: "Visits",
            plays: [
              { channel: "linkedin", what: "Posts", cadence: "3 a week" },
              {
                channel: "google_ads",
                what: "Search ads",
                cadence: "2 ads this month",
              },
            ],
          },
        ],
        ads: {
          monthly: 500,
          currency: "USD",
          expect: "Qualified clicks",
          without: "Organic reach",
          setByOwner: false,
        },
      });
    const approvedRow = seedStrategy(approvedWithAds, {
      approvedAt: new Date("2026-10-01T09:00:00Z"),
    });

    // Round 1 patch on the approved base preserves approved paid ads.
    const round1 = await saveCmoStrategy(
      { sokoBotId: "bot-1" },
      { summary: "Updated summary mid-month" },
      {
        turnId: "turn-patch-ads",
        part: "patch",
        baseVersionId: approvedRow.id,
      },
    );
    const round1Plan = round1.plan as MarketingStrategyPlan;
    expect(round1Plan.ads?.monthly).toBe(500);
    expect(round1Plan.channels.map((item) => item.channel)).toContain(
      "google_ads",
    );
    expect(
      round1Plan.calendar.find((item) => item.id === "ad-1")?.status,
    ).not.toBe("skipped");

    // Round 2 repair patch with baseVersionId + candidateId still preserves approved ads.
    const round2 = await saveCmoStrategy(
      { sokoBotId: "bot-1" },
      { summary: "Repaired summary mid-month" },
      {
        turnId: "turn-patch-ads",
        part: "patch",
        baseVersionId: approvedRow.id,
        candidateId: round1.id,
      },
    );
    const round2Plan = round2.plan as MarketingStrategyPlan;
    expect(round2Plan.ads?.monthly).toBe(500);
    expect(round2Plan.channels.map((item) => item.channel)).toContain(
      "google_ads",
    );

    // Explicitly zeroing monthly ads still strips paid ad channels via withoutUnpaidAds.
    const pausedAds = await saveCmoStrategy(
      { sokoBotId: "bot-1" },
      {
        ads: {
          monthly: 0,
          currency: "USD",
          expect: "None",
          without: "Organic only",
          setByOwner: true,
        },
      },
      {
        turnId: "turn-pause-ads",
        part: "patch",
        baseVersionId: approvedRow.id,
      },
    );
    const pausedPlan = pausedAds.plan as MarketingStrategyPlan;
    expect(pausedPlan.channels.map((item) => item.channel)).not.toContain(
      "google_ads",
    );

    // Unapproved base with setByOwner: false still strips unasked ads.
    const unapprovedRow = seedStrategy(approvedWithAds, { approvedAt: null });
    const unapprovedPatch = await saveCmoStrategy(
      { sokoBotId: "bot-1" },
      { summary: "Draft tweak" },
      {
        turnId: "turn-draft-ads",
        part: "patch",
        baseVersionId: unapprovedRow.id,
      },
    );
    const unapprovedPlan = unapprovedPatch.plan as MarketingStrategyPlan;
    expect(unapprovedPlan.ads?.monthly).toBe(0);
    expect(unapprovedPlan.channels.map((item) => item.channel)).not.toContain(
      "google_ads",
    );
  });
});

describe("cmo-v22: the plan and examples before payment", () => {
  const brandBrain = {
    summary: "Acme sells rockets.",
    voice: { tone: "Direct", do: [], dont: [], examples: [] },
    audience: ["Founders"],
    products: ["Rockets"],
    competitors: [],
    channels: [],
    profile: {},
  };
  const examples = [0, 1, 2].map((index) => ({
    ...strategy.calendar[0]!,
    id: `ex-${index}`,
    date: "2026-10-21",
    status: "idea" as const,
  }));
  const shaped = {
    ...strategy,
    calendar: examples,
    monthWriter: { state: "examples" as const, attempts: 0 },
  };

  it("asks Cuso for a few example posts, never the month's calendar", async () => {
    cusoFind.mockResolvedValue({ ...HIRE, businessName: "Acme", brandBrain });
    startTurn.mockResolvedValue({ turnId: "turn-9" });
    sokoBotFindUnique.mockResolvedValue({ versionId: "cmo-v22" });
    await requestCmoStrategy({ projectId: "project-1", userId: "user-1" });
    const message = (startTurn.mock.lastCall?.[0] as { message: string })
      .message;
    expect(message).toContain(
      "then part calendar with 3 to 5 example posts in full",
    );
    expect(message).toContain("Never write the month's calendar");
    expect(message).toContain("Who is on each network");
    expect(message).not.toContain("one week a call");
  });

  it("marks a new month's save as examples, and keeps an older month's shape on a change", async () => {
    cusoFind.mockResolvedValue(HIRE);
    seedStrategy({ ...strategy, calendar: [] });
    sokoBotFindUnique.mockResolvedValue({ versionId: "cmo-v22" });
    turnFindUnique.mockResolvedValue({
      clientTurnId: "cmo:strategy:bot-1:1795400000000",
      userMessage: "Write the strategy",
      source: "EVENT",
    });
    await saveCmoStrategy(
      { sokoBotId: "bot-1" },
      { summary: "Launch help first." },
      { turnId: "turn-1" },
    );
    expect(plan(strategyRows.at(-1)!)).toMatchObject({
      monthWriter: { state: "examples", attempts: 0 },
    });

    strategyRows.length = 0;
    seedStrategy(strategy);
    turnFindUnique.mockResolvedValue({
      clientTurnId: "cmo:strategy:bot-1:patch:1795400000000",
      userMessage: "Patch it. The owner asked: fewer posts",
      source: "EVENT",
    });
    await saveCmoStrategy(
      { sokoBotId: "bot-1" },
      { calendar: [strategy.calendar[0]!] },
      { turnId: "turn-2", part: "patch" },
    );
    expect(
      (plan(strategyRows.at(-1)!) as { monthWriter?: unknown }).monthWriter,
    ).toBeUndefined();
  });

  it("never marks a cmo-v21 month", async () => {
    cusoFind.mockResolvedValue(HIRE);
    seedStrategy({ ...strategy, calendar: [] });
    sokoBotFindUnique.mockResolvedValue({ versionId: "cmo-v21" });
    turnFindUnique.mockResolvedValue({
      clientTurnId: "cmo:strategy:bot-1:1795400000000",
      userMessage: "Write the strategy",
      source: "EVENT",
    });
    await saveCmoStrategy(
      { sokoBotId: "bot-1" },
      { summary: "Launch help first." },
      { turnId: "turn-1" },
    );
    expect(
      (plan(strategyRows.at(-1)!) as { monthWriter?: unknown }).monthWriter,
    ).toBeUndefined();
  });

  it("refuses a calendar longer than the examples, and saves nothing", async () => {
    cusoFind.mockResolvedValue(HIRE);
    seedStrategy(shaped, { authorTurnId: "turn-1" });
    sokoBotFindUnique.mockResolvedValue({ versionId: "cmo-v22" });
    turnFindUnique.mockResolvedValue({
      clientTurnId: "cmo:strategy:bot-1:1795400000000",
      userMessage: "Write the strategy",
      source: "EVENT",
    });
    const six = [0, 1, 2, 3, 4, 5].map((index) => ({
      ...examples[0]!,
      id: `six-${index}`,
    }));
    await expect(
      saveCmoStrategy(
        { sokoBotId: "bot-1" },
        { calendar: six },
        { turnId: "turn-1", part: "calendar", rules: true },
      ),
    ).rejects.toThrow('Rule "5 example posts"');
    expect(plan(strategyRows.at(-1)!).calendar).toHaveLength(3);
  });

  it("is approvable with its examples, and starts no turn to fill the month", async () => {
    const draft = seedStrategy(shaped);
    sokoBotFindUnique.mockResolvedValue({ versionId: "cmo-v22" });
    await requireCmoStrategyFitted(HIRE, draft.id);
    startTurn.mockResolvedValue({ turnId: "finish-1" });
    await expect(
      afterCmoTurn({
        sokoBotId: "bot-1",
        userId: "user-1",
        clientTurnId: "cmo:strategy:bot-1:1",
      }),
    ).resolves.toBeNull();
    expect(startTurn).not.toHaveBeenCalled();
  });
});

describe("cmoStrategyCalendarIncomplete", () => {
  it("stays true when four weeks meet cadence but a funnel-promised video is still missing", () => {
    const week = (index: number) =>
      new Date(Date.UTC(2026, 9, 6 + index * 7)).toISOString().slice(0, 10);
    const missingVideo = {
      ...strategy,
      pace: { level: "all_in" as const, why: "Top volume", perWeek: 2 },
      channels: [
        {
          channel: "linkedin",
          cadence: "1 a week",
          role: "main" as const,
          setByOwner: true,
        },
        {
          channel: "instagram",
          cadence: "1 a week",
          role: "side" as const,
          setByOwner: true,
        },
      ],
      funnel: [
        {
          stage: "interest" as const,
          goal: "Show proof",
          channels: ["instagram"],
          owner: "cuso" as const,
          cusoDoes: "Shares weekly video moments",
          plays: [
            {
              channel: "instagram",
              what: "Moments, including weekly video",
            },
          ],
          metric: "Saves",
        },
      ],
      calendar: [0, 1, 2, 3].flatMap((n) => [
        {
          id: `l${n}`,
          date: week(n),
          channel: "linkedin",
          format: "post",
          title: `Note ${n}`,
          status: "idea" as const,
        },
        {
          id: `i${n}`,
          date: week(n),
          channel: "instagram",
          format: "image",
          title: `Picture ${n}`,
          status: "idea" as const,
        },
      ]),
    };

    // Numeric shortfall is null, yet Core's finish turn still needs to add the promised video.
    expect(cmoStrategyShortfall("cmo-v10", missingVideo)).toBeNull();
    expect(cmoStrategyCalendarIncomplete("cmo-v10", missingVideo)).toBe(true);

    // Once a talking video goes out on Instagram (and top-volume/cadence hold), calendar writing finishes.
    const withVideo = {
      ...missingVideo,
      calendar: [
        ...missingVideo.calendar,
        {
          id: "v1",
          date: week(1),
          channel: "linkedin",
          format: "talking_video",
          alsoOn: ["instagram"],
          title: "Weekly demo",
          status: "idea" as const,
        },
      ],
    };
    expect(cmoStrategyCalendarIncomplete("cmo-v10", withVideo)).toBe(false);
  });

  it("checks the minimum example post count for cmo-v22 example-only versions", () => {
    const partialExamples = {
      ...strategy,
      calendar: strategy.calendar.slice(0, 2),
      monthWriter: { state: "examples" as const, attempts: 0 },
    };
    expect(cmoStrategyCalendarIncomplete("cmo-v22", partialExamples)).toBe(
      true,
    );
    expect(
      cmoStrategyCalendarIncomplete("cmo-v22", {
        ...partialExamples,
        calendar: strategy.calendar,
      }),
    ).toBe(false);
  });
});

describe("mid-month patch UUID canonicalization and same-turn repair skips", () => {
  it("resolves a materialized SocialPost.id UUID in saveCmoStrategy(part: patch) back to its canonical calendar entry id without duplicating", async () => {
    cusoFind.mockResolvedValue(HIRE);
    seedStrategy(strategy);
    const targetEntry = strategy.calendar[0]!;
    const postUuid = "019a1111-2222-7333-8444-555566667777";
    postFindMany.mockResolvedValue([
      {
        id: postUuid,
        planning: {
          ...targetEntry,
          id: targetEntry.id,
        },
      },
    ]);

    await saveCmoStrategy(
      { sokoBotId: "bot-1" },
      {
        calendar: [
          {
            ...targetEntry,
            id: postUuid,
            title: "Updated through post UUID",
          },
        ],
      },
      { turnId: "turn-uuid-patch", part: "patch" },
    );

    const saved = plan(strategyRows.at(-1)!);
    expect(saved.calendar).toHaveLength(strategy.calendar.length);
    expect(saved.calendar.some((item) => item.id === postUuid)).toBe(false);
    expect(
      saved.calendar.find((item) => item.id === targetEntry.id)?.title,
    ).toBe("Updated through post UUID");
    expect(postFindMany).toHaveBeenCalledWith({
      where: { projectId: HIRE.projectId, id: { in: [postUuid] } },
      select: { id: true, planning: true },
    });

    // When a patch explicitly sends both the canonical entry and a skipped UUID
    // alias for the same post, the explicit canonical entry is kept intact.
    postFindMany.mockClear();
    await saveCmoStrategy(
      { sokoBotId: "bot-1" },
      {
        calendar: [
          { ...targetEntry, title: "Canonical update" },
          { ...targetEntry, id: postUuid, status: "skipped" },
        ],
      },
      { turnId: "turn-uuid-both", part: "patch" },
    );
    const savedBoth = plan(strategyRows.at(-1)!);
    expect(
      savedBoth.calendar.find((item) => item.id === targetEntry.id),
    ).toMatchObject({
      title: "Canonical update",
      status: targetEntry.status,
    });

    // Normal non-UUID slug IDs skip querying socialPost entirely.
    postFindMany.mockClear();
    await saveCmoStrategy(
      { sokoBotId: "bot-1" },
      {
        calendar: [
          { ...targetEntry, id: "cal-brand-new-slug", title: "Brand new post" },
        ],
      },
      { turnId: "turn-slug-only", part: "patch" },
    );
    expect(postFindMany).not.toHaveBeenCalled();
  });

  it("canonicalizes uppercase UUIDs, ignores linked videoOf copies, and prefers non-skipped when duplicate UUIDs map to one entry", async () => {
    cusoFind.mockResolvedValue(HIRE);
    seedStrategy(strategy);
    const targetEntry = strategy.calendar[0]!;
    const lowerUuid = "019a1111-2222-7333-8444-555566667777";
    const upperUuid = lowerUuid.toUpperCase();
    const secondUuid = "019a9999-2222-7333-8444-555566667777";
    const videoCopyUuid = "019a8888-2222-7333-8444-555566667777";

    // 1) Uppercase UUID resolves case-insensitively and queries lowercase UUID.
    postFindMany.mockResolvedValueOnce([
      {
        id: lowerUuid,
        planning: { ...targetEntry, id: targetEntry.id },
      },
    ]);
    await saveCmoStrategy(
      { sokoBotId: "bot-1" },
      {
        calendar: [
          {
            ...targetEntry,
            id: upperUuid,
            title: "Updated via uppercase UUID",
          },
        ],
      },
      { turnId: "turn-uuid-upper", part: "patch" },
    );
    const savedUpper = plan(strategyRows.at(-1)!);
    expect(savedUpper.calendar).toHaveLength(strategy.calendar.length);
    expect(
      savedUpper.calendar.find((item) => item.id === targetEntry.id)?.title,
    ).toBe("Updated via uppercase UUID");
    expect(postFindMany).toHaveBeenLastCalledWith({
      where: { projectId: HIRE.projectId, id: { in: [lowerUuid] } },
      select: { id: true, planning: true },
    });

    // 2) Linked videoOf copy post never hijacks a primary calendar entry ID.
    postFindMany.mockResolvedValueOnce([
      {
        id: videoCopyUuid,
        planning: {
          ...targetEntry,
          id: targetEntry.id,
          videoOf: targetEntry.id,
        },
      },
    ]);
    await saveCmoStrategy(
      { sokoBotId: "bot-1" },
      {
        calendar: [
          {
            ...targetEntry,
            id: videoCopyUuid,
            title: "Linked copy edit",
          },
        ],
      },
      { turnId: "turn-uuid-video-copy", part: "patch" },
    );
    const savedCopy = plan(strategyRows.at(-1)!);
    expect(
      savedCopy.calendar.find((item) => item.id === targetEntry.id)?.title,
    ).toBe("Updated via uppercase UUID");

    // 3) Duplicate distinct UUIDs mapping to the same canonical entry prefer
    // the non-skipped entry regardless of ordering (skipped first or second).
    seedStrategy(strategy);
    postFindMany.mockResolvedValueOnce([
      { id: lowerUuid, planning: { ...targetEntry, id: targetEntry.id } },
      { id: secondUuid, planning: { ...targetEntry, id: targetEntry.id } },
    ]);
    await saveCmoStrategy(
      { sokoBotId: "bot-1" },
      {
        calendar: [
          { ...targetEntry, id: lowerUuid, status: "skipped" },
          {
            ...targetEntry,
            id: secondUuid,
            title: "Active wins over skipped first",
          },
        ],
      },
      { turnId: "turn-uuid-dup-skip-first", part: "patch" },
    );
    const savedSkipFirst = plan(strategyRows.at(-1)!);
    expect(
      savedSkipFirst.calendar.find((item) => item.id === targetEntry.id),
    ).toMatchObject({
      title: "Active wins over skipped first",
      status: targetEntry.status,
    });

    seedStrategy(strategy);
    postFindMany.mockResolvedValueOnce([
      { id: lowerUuid, planning: { ...targetEntry, id: targetEntry.id } },
      { id: secondUuid, planning: { ...targetEntry, id: targetEntry.id } },
    ]);
    await saveCmoStrategy(
      { sokoBotId: "bot-1" },
      {
        calendar: [
          {
            ...targetEntry,
            id: lowerUuid,
            title: "Active wins over skipped second",
          },
          { ...targetEntry, id: secondUuid, status: "skipped" },
        ],
      },
      { turnId: "turn-uuid-dup-skip-second", part: "patch" },
    );
    const savedSkipSecond = plan(strategyRows.at(-1)!);
    expect(
      savedSkipSecond.calendar.find((item) => item.id === targetEntry.id),
    ).toMatchObject({
      title: "Active wins over skipped second",
      status: targetEntry.status,
    });
  });

  it("scans canonicalCalendar and ignores skipped entries in talking-video patch checks", async () => {
    cusoFind.mockResolvedValue(HIRE);
    const talkingEntry = {
      ...strategy.calendar[0]!,
      id: "cal-talk-1",
      channel: "instagram",
      format: "talking_video",
      title: "Founder walk-through",
      script:
        "Here is how we cut weekly reporting from four hours to ten minutes using one shared workflow. Try it on your next sprint.",
      presenter: "owner",
      voice: "alloy",
    };
    const baseWithTalk = {
      ...strategy,
      calendar: [talkingEntry, ...strategy.calendar.slice(1)],
    };
    seedStrategy(baseWithTalk);
    const talkUuid = "019a7777-2222-7333-8444-555566667777";
    postFindMany.mockResolvedValue([
      {
        id: talkUuid,
        planning: { ...talkingEntry, id: talkingEntry.id },
      },
    ]);

    // Dual-entry talking-video patch (explicit canonical with script + skipped
    // UUID alias without script) saves cleanly without throwing 422.
    await expect(
      saveCmoStrategy(
        { sokoBotId: "bot-1" },
        {
          calendar: [
            { ...talkingEntry, title: "Updated founder walk-through" },
            {
              ...talkingEntry,
              id: talkUuid,
              status: "skipped",
              script: undefined,
            },
          ],
        },
        { turnId: "turn-talk-dual", part: "patch" },
      ),
    ).resolves.toBeDefined();

    // Skipping a talking video directly without resending script does not throw 422.
    await expect(
      saveCmoStrategy(
        { sokoBotId: "bot-1" },
        {
          calendar: [{ ...talkingEntry, status: "skipped", script: undefined }],
        },
        { turnId: "turn-talk-skip", part: "patch" },
      ),
    ).resolves.toBeDefined();

    // Active unscripted talking video referenced by UUID still fails 422 and
    // reports the canonical entry ID (not the raw post UUID).
    seedStrategy(baseWithTalk);
    await expect(
      saveCmoStrategy(
        { sokoBotId: "bot-1" },
        {
          calendar: [
            {
              ...talkingEntry,
              id: talkUuid,
              script: undefined,
            },
          ],
        },
        { turnId: "turn-talk-unscripted", part: "patch" },
      ),
    ).rejects.toThrow(`The talking video ${talkingEntry.id} has no script.`);

    // Customer testimonial script referenced by UUID also reports the canonical entry ID.
    await expect(
      saveCmoStrategy(
        { sokoBotId: "bot-1" },
        {
          calendar: [
            {
              ...talkingEntry,
              id: talkUuid,
              script:
                "As a customer, I switched to this tool last month and it cut our reporting time in half.",
            },
          ],
        },
        { turnId: "turn-talk-testimonial", part: "patch" },
      ),
    ).rejects.toThrow(
      `The talking video ${talkingEntry.id} speaks as a customer.`,
    );
  });

  it("deletes a same-turn newly-added entry skipped during repair while keeping pre-existing base skips", () => {
    const base = marketingStrategyPlanSchema.parse(strategy);
    const existing = base.calendar[0]!;
    const added = {
      ...existing,
      id: "cal-same-turn-dup",
      title: "Accidental duplicate",
    };

    // Round 1 adds cal-same-turn-dup (recorded in patched as { was: null }).
    const round1 = patchPlan(base, { calendar: [added] }, []);
    expect(round1.calendar.some((item) => item.id === added.id)).toBe(true);
    expect(round1.patched).toContainEqual({ id: added.id, was: null });

    // Round 2 repair marks BOTH the same-turn duplicate and a pre-existing base
    // entry as skipped, plus sends a brand-new skipped entry.
    const round2 = patchPlan(
      round1,
      {
        calendar: [
          { ...added, status: "skipped" },
          { ...existing, status: "skipped" },
          { ...existing, id: "cal-never-added", status: "skipped" },
        ],
      },
      round1.patched,
    );

    // Same-turn duplicate and never-added skipped entries are gone completely.
    expect(round2.calendar.some((item) => item.id === added.id)).toBe(false);
    expect(round2.patched.some((item) => item.id === added.id)).toBe(false);
    expect(round2.calendar.some((item) => item.id === "cal-never-added")).toBe(
      false,
    );

    // Pre-existing base entry stays status: "skipped" so apply cancels its post.
    expect(
      round2.calendar.find((item) => item.id === existing.id)?.status,
    ).toBe("skipped");
    expect(round2.patched).toContainEqual({
      id: existing.id,
      was: existing,
    });
  });

  it("deep-merges nested measurement, offer, and ads fields on patch without wiping omitted sub-fields", () => {
    const base = marketingStrategyPlanSchema.parse({
      ...strategy,
      offer: {
        what: "Team workflow plan",
        why: "Remove manual handoffs",
        proof: ["Starts at $15 per user monthly", "Rated 4.7 on G2"],
        action: "See pricing",
      },
      ads: {
        monthly: 500,
        currency: "USD",
        expect: "Measure high-intent search visits.",
        without: "Focus on organic social and SEO.",
        setByOwner: false,
        suggest: { channel: "google_ads", monthly: 500 },
      },
      measurement: {
        primary: "Team plan visits",
        supporting: ["Search ad clicks", "Pricing page visits"],
        tracking: ["Tag all social and search links"],
        rules: [
          {
            when: "Clicks rise but pricing visits lag",
            then: "Tighten landing headline",
          },
        ],
        sourceOfTruth:
          "Google Analytics key events; no connected sales source is available.",
        experiment: {
          change: "Baseline test",
          expect: "More visits",
          judge: "After two weeks",
        },
      },
    });

    const patchedMeasurement = patchPlan(
      base,
      {
        calendar: [],
        measurement: {
          primary: "Team plan visits",
          supporting: [],
          tracking: [],
          rules: [],
          experiment: {
            change: "Open one post with a verified customer result.",
            expect: "Higher link clicks than a walkthrough opening.",
            judge: "Compare clicks over each post's first 48 hours.",
          },
        },
      },
      [],
    );
    expect(patchedMeasurement.measurement).toEqual({
      primary: "Team plan visits",
      supporting: ["Search ad clicks", "Pricing page visits"],
      tracking: ["Tag all social and search links"],
      rules: [
        {
          when: "Clicks rise but pricing visits lag",
          then: "Tighten landing headline",
        },
      ],
      sourceOfTruth:
        "Google Analytics key events; no connected sales source is available.",
      experiment: {
        change: "Baseline test",
        expect: "More visits",
        judge: "After two weeks",
      },
      experiments: [
        {
          change: "Open one post with a verified customer result.",
          expect: "Higher link clicks than a walkthrough opening.",
          judge: "Compare clicks over each post's first 48 hours.",
        },
      ],
    });

    // Additive supporting/tracking/rules merge preserves existing items and deduplicates.
    const additiveMeasurement = patchPlan(
      patchedMeasurement,
      {
        calendar: [],
        measurement: {
          primary: "Team plan visits",
          supporting: ["Pricing page visits", "Newsletter clicks"],
          tracking: ["UTM tag newsletter links"],
          rules: [
            {
              when: "Newsletter clicks rise",
              then: "Feature top issue link on social",
            },
          ],
          experiment: {
            change: "Open one post with a verified customer result.",
            expect: "Higher link clicks than a walkthrough opening.",
            judge: "Compare clicks over each post's first 48 hours.",
          },
        },
      },
      [],
    );
    expect(additiveMeasurement.measurement?.supporting).toEqual([
      "Search ad clicks",
      "Pricing page visits",
      "Newsletter clicks",
    ]);
    expect(additiveMeasurement.measurement?.tracking).toEqual([
      "Tag all social and search links",
      "UTM tag newsletter links",
    ]);
    expect(additiveMeasurement.measurement?.rules).toHaveLength(2);
    expect(additiveMeasurement.measurement?.experiments).toHaveLength(1);

    // Explicit clear of measurement.experiment replaces the primary experiment.
    const replacedPrimaryExperiment = patchPlan(
      base,
      {
        calendar: [],
        measurement: {
          primary: "Team plan visits",
          supporting: [],
          tracking: [],
          rules: [],
          experiment: {
            change: "Explicit replacement test",
            expect: "Higher conversion",
            judge: "After 14 days",
          },
        },
      },
      [],
      { clear: ["measurement.experiment"] },
    );
    expect(replacedPrimaryExperiment.measurement?.experiment).toEqual({
      change: "Explicit replacement test",
      expect: "Higher conversion",
      judge: "After 14 days",
    });
    expect(replacedPrimaryExperiment.measurement?.experiments).toBeUndefined();

    const patchedOfferAndAds = patchPlan(
      base,
      {
        calendar: [],
        offer: {
          what: "Team workflow pricing",
          why: "Remove manual handoffs",
          proof: [],
          action: "View pricing",
        },
        ads: {
          monthly: 0,
          currency: "USD",
          expect: "No recurring ad spend.",
          without: "Focus on organic social and SEO.",
          setByOwner: true,
        },
      },
      [],
    );
    expect(patchedOfferAndAds.offer?.proof).toEqual(base.offer?.proof);
    expect(patchedOfferAndAds.offer?.what).toBe("Team workflow pricing");
    expect(patchedOfferAndAds.ads?.monthly).toBe(0);
    expect(patchedOfferAndAds.ads?.setByOwner).toBe(true);
    expect(patchedOfferAndAds.ads?.suggest).toEqual(base.ads?.suggest);

    // Explicit clear allows emptying offer.proof or measurement.rules intentionally,
    // and Zod-defaulted setByOwner: false on partial ads must never downgrade true.
    const clearedAndPreserved = patchPlan(
      patchedOfferAndAds,
      {
        calendar: [],
        offer: {
          what: "Team workflow pricing",
          why: "Remove manual handoffs",
          proof: [],
          action: "View pricing",
        },
        measurement: {
          primary: "Team plan visits",
          supporting: [],
          tracking: [],
          rules: [],
        },
        ads: {
          monthly: 100,
          currency: "USD",
          expect: "Targeted search clicks.",
          without: "Organic only.",
          setByOwner: false,
        },
      },
      [],
      { clear: ["offer.proof", "measurement.rules"] },
    );
    expect(clearedAndPreserved.offer?.proof).toEqual([]);
    expect(clearedAndPreserved.measurement?.rules).toEqual([]);
    expect(clearedAndPreserved.measurement?.supporting).toEqual(
      base.measurement?.supporting,
    );
    expect(clearedAndPreserved.ads?.setByOwner).toBe(true);
  });

  it("preserves nested budget, focus, and start arrays on partial patches unless explicitly cleared (P2 #2)", () => {
    const base = marketingStrategyPlanSchema.parse({
      ...strategy,
      budget: {
        total: "$600/month",
        basis: "assumption",
        lines: [
          { item: "Search", amount: "$400" },
          { item: "Retargeting", amount: "$200" },
        ],
      },
      focus: {
        segment: "Operations leads at 50-person SaaS teams",
        problem: "Manual triage delays customer responses",
        trigger: "Support backlog crosses 200 tickets a week",
        objections: ["Migration takes weeks", "Requires engineering time"],
        where: ["LinkedIn", "Operations newsletters"],
      },
      start: {
        working: [{ text: "Organic founder posts", basis: "fact" }],
        gaps: [{ text: "No comparison page", basis: "fact" }],
        resources: [{ text: "Two recorded product demos", basis: "fact" }],
      },
    });

    // Partial patch carrying Zod-defaulted empty arrays must preserve existing arrays & trigger.
    const partial = patchPlan(
      base,
      {
        calendar: [],
        budget: {
          total: "$500/month",
          basis: "fact",
          lines: [],
        },
        focus: {
          segment: "Operations leads at 50-person SaaS teams",
          problem: "Manual handoffs slow onboarding",
          objections: [],
          where: [],
        },
        start: {
          working: [],
          gaps: [{ text: "Missing pricing FAQ", basis: "fact" }],
          resources: [],
        },
      },
      [],
    );
    expect(partial.budget).toEqual({
      total: "$500/month",
      basis: "fact",
      lines: base.budget?.lines,
    });
    expect(partial.focus).toEqual({
      segment: "Operations leads at 50-person SaaS teams",
      problem: "Manual handoffs slow onboarding",
      trigger: "Support backlog crosses 200 tickets a week",
      objections: base.focus?.objections,
      where: base.focus?.where,
    });
    expect(partial.start).toEqual({
      working: base.start?.working,
      gaps: [{ text: "Missing pricing FAQ", basis: "fact" }],
      resources: base.start?.resources,
    });

    // Explicit clear allows emptying targeted sub-arrays and trigger.
    const cleared = patchPlan(
      partial,
      {
        calendar: [],
        budget: { total: "$0", basis: "fact", lines: [] },
        focus: {
          segment: "Operations leads at 50-person SaaS teams",
          problem: "Manual handoffs slow onboarding",
          objections: [],
          where: [],
        },
        start: { working: [], gaps: [], resources: [] },
      },
      [],
      { clear: ["budget.lines", "focus.trigger", "focus.where", "start.gaps"] },
    );
    expect(cleared.budget?.lines).toEqual([]);
    expect(cleared.focus?.trigger).toBeUndefined();
    expect(cleared.focus?.where).toEqual([]);
    expect(cleared.focus?.objections).toEqual(base.focus?.objections);
    expect(cleared.start?.gaps).toEqual([]);
    expect(cleared.start?.working).toEqual(base.start?.working);
  });

  it("normalizes newly added or undrafted status: draft entries to idea on Cuso strategy saves while preserving existing drafted entries", async () => {
    cusoFind.mockResolvedValue(HIRE);
    seedStrategy({
      ...strategy,
      calendar: [
        {
          ...strategy.calendar[0]!,
          id: "existing-draft",
          status: "draft",
          socialPostId: "0195b800-0000-7000-8000-000000000001",
        },
        {
          ...strategy.calendar[0]!,
          id: "existing-idea",
          status: "idea",
        },
      ],
    });
    turnFindUnique.mockResolvedValue({
      clientTurnId: null,
      userMessage: "Add a launch entry and update existing slots.",
      source: "CHAT",
    });

    await saveCmoStrategy(
      { sokoBotId: "bot-1" },
      {
        calendar: [
          {
            ...strategy.calendar[0]!,
            id: "existing-draft",
            status: "draft",
            title: "Moved existing draft",
          },
          {
            ...strategy.calendar[0]!,
            id: "existing-idea",
            status: "draft",
            draft: "Unapproved draft copy that must be stripped.",
            title: "Updated idea slot",
          },
          {
            ...strategy.calendar[0]!,
            id: "new-launch-slot",
            status: "draft",
            draft: "Brand new unapproved draft copy.",
            title: "Planned launch entry",
          },
          {
            ...strategy.calendar[0]!,
            id: "new-spoofed-social-id",
            status: "draft",
            socialPostId: "0195b800-0000-7000-8000-000000000099",
            title: "Brand new entry with unlinked socialPostId",
          },
        ],
      },
      { turnId: "turn-draft-norm", part: "patch" },
    );

    const savedPlan = marketingStrategyPlanSchema.parse(
      strategyRows.at(-1)?.plan,
    );
    const byId = new Map(savedPlan.calendar.map((item) => [item.id, item]));
    expect(byId.get("existing-draft")?.status).toBe("draft");
    expect(byId.get("existing-idea")?.status).toBe("idea");
    expect(byId.get("existing-idea")?.draft).toBeUndefined();
    expect(byId.get("new-launch-slot")?.status).toBe("idea");
    expect(byId.get("new-launch-slot")?.draft).toBeUndefined();
    expect(byId.get("new-spoofed-social-id")?.status).toBe("idea");
  });

  it("prunes restored channels from inherited leftOut on a whole-strategy turn save with empty leftOut", async () => {
    cusoFind.mockResolvedValue(HIRE);
    seedStrategy({
      ...strategy,
      channels: [
        { channel: "linkedin", cadence: "2 a day", why: "Primary." },
        { channel: "x", cadence: "6 a day", why: "Primary." },
      ],
      leftOut: [
        { channel: "youtube", why: "Owner: Prioritize LinkedIn and X." },
        { channel: "tiktok", why: "Owner: Prioritize LinkedIn and X." },
        { channel: "facebook", why: "Owner: No Facebook for now." },
      ],
    });
    turnFindUnique.mockResolvedValue({
      clientTurnId: null,
      userMessage: "Bring YouTube and TikTok back into the strategy.",
      source: "CHAT",
    });

    await saveCmoStrategy(
      { sokoBotId: "bot-1" },
      {
        ...strategy,
        channels: [
          { channel: "linkedin", cadence: "2 a day", why: "Primary." },
          { channel: "x", cadence: "6 a day", why: "Primary." },
          { channel: "youtube", cadence: "3 a week", why: "Restored." },
          { channel: "tiktok", cadence: "3 a week", why: "Restored." },
        ],
        leftOut: [],
      },
      { turnId: "turn-restore-channels" },
    );

    const savedPlan = marketingStrategyPlanSchema.parse(
      strategyRows.at(-1)?.plan,
    );
    expect(savedPlan.channels.map((item) => item.channel)).toEqual([
      "linkedin",
      "x",
      "youtube",
      "tiktok",
    ]);
    expect(savedPlan.leftOut).toEqual([
      { channel: "facebook", why: "Owner: No Facebook for now." },
    ]);
  });

  it("migrates leaked research IDs from pillar.why and calendar[].brief into sourceIds and strips founder-facing prose", async () => {
    cusoFind.mockResolvedValue({
      sokoBotId: "bot-1",
      projectId: "project-1",
      workspaceId: "ws-1",
      businessName: "NMKR",
      websiteUrl: "https://nmkr.io",
      brandBrain: null,
      brandBrainUpdatedAt: null,
      brandBrainConfirmedAt: null,
      createdAt: new Date("2026-12-01T00:00:00Z"),
    });
    const saved = await saveCmoStrategy(
      { sokoBotId: "bot-1" },
      {
        ...strategy,
        pillars: [
          {
            name: "Creator Launch Playbooks",
            share: 50,
            why: "Separate project setup from confirmed delivery (i3, i7, i11).",
            sourceIds: ["i1", "i3"],
          },
          {
            name: "Enterprise Tokenization",
            share: 50,
            why: "Show real institutional adoption benchmarks (sources: i5, i8 and i9).",
          },
        ],
        calendar: [
          {
            ...strategy.calendar[0]!,
            id: "ex-1",
            brief:
              "Walk through how a launch avoids checkout drop-off (i2, i6, i10, i12, i14, i16, i18).",
            sourceIds: ["i2"],
          },
        ],
      },
      { turnId: "turn-sanitize-ids" },
    );

    const savedPlan = marketingStrategyPlanSchema.parse(saved.plan);
    expect(savedPlan.pillars).toEqual([
      {
        name: "Creator Launch Playbooks",
        share: 50,
        why: "Separate project setup from confirmed delivery.",
        sourceIds: ["i1", "i3", "i7", "i11"],
      },
      {
        name: "Enterprise Tokenization",
        share: 50,
        why: "Show real institutional adoption benchmarks.",
        sourceIds: ["i5", "i8", "i9"],
      },
    ]);
    expect(savedPlan.calendar[0]?.brief).toBe(
      "Walk through how a launch avoids checkout drop-off.",
    );
    expect(savedPlan.calendar[0]?.sourceIds).toEqual([
      "i2",
      "i6",
      "i10",
      "i12",
      "i14",
      "i16",
    ]);
  });

  it("strips leaked research IDs from calendar why/claim/story/title and summary/plan why", async () => {
    cusoFind.mockResolvedValue({
      sokoBotId: "bot-1",
      projectId: "project-1",
      workspaceId: "ws-1",
      businessName: "NMKR",
      websiteUrl: "https://nmkr.io",
      brandBrain: null,
      brandBrainUpdatedAt: null,
      brandBrainConfirmedAt: null,
      createdAt: new Date("2026-12-01T00:00:00Z"),
    });
    const saved = await saveCmoStrategy(
      { sokoBotId: "bot-1" },
      {
        ...strategy,
        summary: "Show real minting results (i1).",
        why: "Ground the month in live proof; i4.",
        pillars: [
          { name: "Product", share: 100, why: "Real Studio mechanics." },
        ],
        calendar: [
          {
            ...strategy.calendar[0]!,
            id: "ex-why-1",
            title: "Book drops (i3)",
            brief: "Highlight real Cardano book drops.",
            why: "Show real Cardano book sales; i2.",
            claim:
              "More than 70 book titles shipped via our API (sources: i7).",
            story: "Book.io used NMKR Studio (i9).",
          },
        ],
      },
      { turnId: "turn-sanitize-why" },
    );

    const savedPlan = marketingStrategyPlanSchema.parse(saved.plan);
    expect(savedPlan.summary).toBe("Show real minting results.");
    expect(savedPlan.why).toBe("Ground the month in live proof.");
    expect(savedPlan.calendar[0]).toMatchObject({
      title: "Book drops",
      why: "Show real Cardano book sales.",
      claim: "More than 70 book titles shipped via our API.",
      story: "Book.io used NMKR Studio.",
      sourceIds: ["i3", "i2", "i7", "i9"],
    });
  });
});
