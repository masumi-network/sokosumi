import type { MarketingStrategyPlan } from "@sokosumi/soko-bot";
import { beforeEach, describe, expect, it, vi } from "vitest";

const prisma = vi.hoisted(() => {
  return {
    project: { update: vi.fn() },
    marketingStrategy: { deleteMany: vi.fn(), create: vi.fn() },
    sokoBotTurn: {
      findMany: vi.fn(),
      findUniqueOrThrow: vi.fn(),
    },
    brandBrain: { deleteMany: vi.fn(), create: vi.fn(), findUnique: vi.fn() },
    chatRoomMessage: { deleteMany: vi.fn() },
    dataTable: { deleteMany: vi.fn() },
    contactList: { deleteMany: vi.fn() },
    sokoBotSchedule: { deleteMany: vi.fn() },
    fileProjectLink: { deleteMany: vi.fn() },
    projectSocialConnection: {
      updateMany: vi.fn(),
      findFirst: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
    },
    socialComment: {
      deleteMany: vi.fn(),
      create: vi.fn(),
    },
    socialPost: {
      deleteMany: vi.fn(),
      create: vi.fn(),
    },
    sokoBotIntegration: { deleteMany: vi.fn() },
    projectSeoResearch: { deleteMany: vi.fn() },
    projectTrendSource: { deleteMany: vi.fn() },
    sokoBotToolCall: { findMany: vi.fn() },
    sokoBotWatch: { findMany: vi.fn() },
  };
});
// PostgreSQL's clock is the test clock here.
vi.mock("@/lib/db/database-now", () => ({
  databaseNow: async () => new Date(),
}));
vi.mock("@/lib/db/prisma", () => ({ default: prisma }));
vi.mock("@/services/cmo-cuso.service", () => ({
  findCusoForBot: vi.fn(),
}));

const expireTurn = vi.hoisted(() => vi.fn());
vi.mock("@/services/soko-bot-control-plane.service", () => ({
  sokoBotControlPlane: { expireTurn },
}));

vi.mock("@/services/cmo-strategy.service", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/services/cmo-strategy.service")>()),
  requestCmoStrategy: vi.fn(),
}));
vi.mock("@/services/marketing-strategy.service", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/services/marketing-strategy.service")
  >()),
  newestMarketingStrategy: vi.fn(),
}));

import { findCusoForBot } from "@/services/cmo-cuso.service";
import {
  cmoPieceSlides,
  cmoPieceTakesStyle,
} from "@/services/cmo-media-maker.service";
import {
  cmoPlanProblems,
  cmoPlanRuleProblems,
} from "@/services/cmo-plan-review.service";
import { requestCmoStrategy } from "@/services/cmo-strategy.service";
import { chooseFeedImage, planFeedImages } from "@/services/cmo-visual-mix";
import {
  newestMarketingStrategy,
  parseMarketingPlan,
} from "@/services/marketing-strategy.service";
import { CMO_EVAL_CASES } from "./eval-cmo-cases";
import {
  changeRequestPlan,
  commentChecks,
  monthPictureChecks,
  monthPlanFromTomorrow,
  monthProductionTurns,
  newsletterIssueCheck,
  pollCmoCase,
  prepareCmoChatCase,
  startCmoCase,
} from "./eval-cmo-runner";
import type { EvalLaneRecord } from "./eval-lanes.service";

beforeEach(() => {
  for (const write of [
    prisma.project.update,
    prisma.marketingStrategy.deleteMany,
    prisma.marketingStrategy.create,
    prisma.brandBrain.deleteMany,
    prisma.brandBrain.create,
    prisma.chatRoomMessage.deleteMany,
    prisma.dataTable.deleteMany,
    prisma.contactList.deleteMany,
    prisma.sokoBotSchedule.deleteMany,
    prisma.fileProjectLink.deleteMany,
    prisma.projectSocialConnection.updateMany,
    prisma.projectSocialConnection.update,
    prisma.socialComment.deleteMany,
    prisma.socialPost.deleteMany,
    prisma.sokoBotIntegration.deleteMany,
    prisma.projectSeoResearch.deleteMany,
    prisma.projectTrendSource.deleteMany,
  ]) {
    write.mockResolvedValue({});
  }
  prisma.sokoBotTurn.findMany.mockResolvedValue([]);
  prisma.sokoBotTurn.findUniqueOrThrow.mockResolvedValue({
    status: "COMPLETED",
    finalAnswer: "Ready",
  });
  prisma.projectSocialConnection.findFirst.mockResolvedValue(null);
  prisma.projectSocialConnection.create.mockResolvedValue({ id: "conn-1" });
  prisma.socialComment.create.mockResolvedValue({ id: "comment-1" });
  prisma.socialPost.create.mockResolvedValue({ id: "post-1" });
  prisma.sokoBotToolCall.findMany.mockResolvedValue([]);
  prisma.sokoBotWatch.findMany.mockResolvedValue([]);
  vi.mocked(findCusoForBot).mockResolvedValue({ id: "cuso-1" } as never);
  vi.mocked(requestCmoStrategy).mockResolvedValue({ turnId: "turn-1" });
  expireTurn.mockResolvedValue(true);
});

describe("strategy eval cases", () => {
  it("keeps a styled template alongside the photo, homepage and carousel cards", () => {
    const scenario = CMO_EVAL_CASES.find(
      (item) => item.id === "cmo-month-styled-pictures",
    );
    const plan =
      scenario?.kind === "cmo-month" && parseMarketingPlan(scenario.plan);
    if (!plan) throw new Error("Missing styled pictures plan");
    const pictures = plan.calendar.filter(cmoPieceTakesStyle);
    const preferred = planFeedImages(pictures);
    expect(
      pictures.map((piece) => {
        const slides = cmoPieceSlides(piece);
        return chooseFeedImage(
          preferred.get(piece.id)!,
          {
            purpose: "story",
            headline: piece.title,
            visualFileIds: piece.id === "cal-pictures-homepage" ? ["home"] : [],
            slideHeadlines: slides ? ["Pick a time", "Meet your rep"] : null,
            brandPictures: [{ fileId: "home", kind: "page", alt: "Home" }],
          },
          piece.format,
          slides,
        );
      }),
    ).toEqual(["photo", "card", "card", "template"]);
  });

  it("credits only a rendered single card with one planned page or section screenshot", async () => {
    const ref = "0199c1f0-0000-7000-8000-000000000001";
    const photoPlanning = {
      id: "p1",
      title: "A bag of coffee",
      format: "image",
      styleReferenceId: ref,
      visualFileIds: ["bag-photo"],
    };
    const pagePlanning = {
      id: "p2",
      title: "Homepage showcase",
      headline: "See the editions",
      imageTreatment: "card",
      format: "image",
      styleReferenceId: ref,
      visualFileIds: ["home-page"],
    };
    const carousel = {
      ...pagePlanning,
      format: "images",
      slides: ["First step", "Last step"],
      slideHeadlines: ["Start", "Finish"],
    };
    const cardMedia = [
      { pathname: "cmo-card-0123456789abcdef0123-0-0123456789.jpg" },
    ];
    const product = {
      id: "p1",
      provider: "linkedin",
      planning: photoPlanning,
      media: [{ pathname: "bag.png" }],
    };
    const lib = await import("@/services/reference-library.service");
    const brand = await import("@/services/cmo-brand-media.service");
    const available = vi
      .spyOn(lib, "referenceLibraryAvailable")
      .mockReturnValue(true);
    const logos = vi.spyOn(brand, "readCmoBrandLogo").mockResolvedValue({
      logo: null,
      dark: null,
      fileId: null,
      darkFileId: null,
    });
    const pictures = vi
      .spyOn(brand, "listCmoBrandPictures")
      .mockResolvedValue([
        { fileId: "bag-photo", kind: "photo", alt: "bag" } as never,
        { fileId: "home-page", kind: "page", alt: "home" } as never,
      ]);
    const originalProjectImageJob = Reflect.get(prisma, "projectImageJob");
    const originalSocialPostFindMany = Reflect.get(
      prisma.socialPost,
      "findMany",
    );
    Object.assign(prisma, {
      projectImageJob: {
        findMany: vi.fn().mockResolvedValue([
          {
            idempotencyKey: "cmo-media:version:p1:0:image:key:p1",
            referenceLibraryIds: [ref],
            referenceFileIds: ["bag-photo"],
          },
          {
            idempotencyKey: "cmo-media:version:portrait:0:image:key:1",
            referenceLibraryIds: [],
            referenceFileIds: [],
            prompt: "No text",
          },
        ]),
      },
    });
    Object.assign(prisma.socialPost, {
      findMany: vi
        .fn()
        .mockResolvedValueOnce([
          product,
          {
            id: "p2",
            provider: "linkedin",
            planning: pagePlanning,
            media: [{ pathname: "unrelated.png" }],
          },
          {
            id: "multiple",
            provider: "linkedin",
            planning: {
              ...pagePlanning,
              visualFileIds: ["home-page", "section"],
            },
            media: cardMedia,
          },
          {
            id: "carousel-with-page",
            provider: "linkedin",
            planning: carousel,
            media: cardMedia,
          },
        ])
        .mockResolvedValueOnce([
          product,
          {
            id: "p2",
            provider: "linkedin",
            planning: pagePlanning,
            media: cardMedia,
          },
          {
            id: "portrait",
            provider: "linkedin",
            planning: {
              ...photoPlanning,
              visualFileIds: [],
              headline: "At work",
              imageTreatment: "photo",
            },
            media: [{ pathname: "person.png" }],
          },
          {
            id: "card",
            provider: "linkedin",
            planning: { ...carousel, visualFileIds: [] },
            media: [{ pathname: "first.png" }, { pathname: "last.png" }],
          },
        ]),
    });
    try {
      const invalid = await monthPictureChecks(
        { cusoProjectId: "project-1" } as EvalLaneRecord,
        "version",
        true,
      );
      expect(
        invalid.find((check) => check.label.includes("homepage's screenshot"))
          ?.pass,
      ).toBe(false);

      expect(
        invalid.find((check) => check.label.includes("Every template"))?.pass,
      ).toBe(false);
      const withScreenshot = await monthPictureChecks(
        { cusoProjectId: "project-1" } as EvalLaneRecord,
        "version",
        true,
      );
      expect(
        withScreenshot.find((check) => check.label.includes("Every template"))
          ?.pass,
      ).toBe(true);
      expect(
        withScreenshot.find((check) =>
          check.label.startsWith("Editorial scenes"),
        ),
      ).toMatchObject({
        pass: true,
        actual: "1 editorial posts, 2 card posts, 0 missing attachments",
      });
      expect(
        withScreenshot.find((check) =>
          check.label.includes("homepage's screenshot"),
        )?.pass,
      ).toBe(true);
      expect(withScreenshot.filter((check) => !check.pass)).toEqual([]);
    } finally {
      available.mockRestore();
      logos.mockRestore();
      pictures.mockRestore();
      Object.assign(prisma, { projectImageJob: originalProjectImageJob });
      Object.assign(prisma.socialPost, {
        findMany: originalSocialPostFindMany,
      });
    }
  });
  const lane = {
    userId: "user-1",
    cusoBotId: "cuso-1",
    cusoProjectId: "project-1",
  } as EvalLaneRecord;
  const context = {
    resultId: "result-1",
    firstOfSuite: false,
    startedAt: new Date(),
  };
  const evalCase = CMO_EVAL_CASES.find(
    (item) => item.id === "cmo-strategy-mailchimp",
  )!;

  it("drops the last brand's page screenshots when a lane gets a new brand", async () => {
    await prepareCmoChatCase(lane as never, "cmo-brand");
    expect(prisma.fileProjectLink.deleteMany).toHaveBeenCalledWith({
      where: {
        projectId: lane.cusoProjectId,
        resource: { sourceId: { contains: "/Brand research/" } },
      },
    });
  });

  it("passes the frozen site language into fresh strategy generation", async () => {
    await startCmoCase(evalCase, lane, context);
    expect(requestCmoStrategy).toHaveBeenLastCalledWith({
      userId: "user-1",
      projectId: "project-1",
      siteLanguage: "English",
    });
  });

  it("waits for a turn that is still inside its deadline", async () => {
    prisma.sokoBotTurn.findMany.mockResolvedValueOnce([
      { id: "turn-0", deadlineAt: new Date(Date.now() + 60_000) },
    ]);
    expect(await startCmoCase(evalCase, lane, context)).toEqual({
      kind: "busy",
    });
    expect(expireTurn).not.toHaveBeenCalled();
  });

  it("ends a turn past its deadline instead of waiting on it", async () => {
    prisma.sokoBotTurn.findMany.mockResolvedValueOnce([
      { id: "turn-0", deadlineAt: new Date(Date.now() - 60_000) },
    ]);
    expect(await startCmoCase(evalCase, lane, context)).toMatchObject({
      kind: "started",
    });
    expect(expireTurn).toHaveBeenCalledWith("turn-0");
  });

  it("ends the turn of a case that timed out, so the lane is free", async () => {
    prisma.sokoBotTurn.findUniqueOrThrow.mockResolvedValueOnce({
      status: "RUNNING",
    });
    const result = await pollCmoCase(
      evalCase,
      lane,
      { turnId: "turn-9", state: {} },
      { ...context, startedAt: new Date(Date.now() - 46 * 60_000) },
    );
    expect(result).toMatchObject({
      kind: "done",
      outcome: { status: "ERROR" },
    });
    expect(expireTurn).toHaveBeenCalledWith("turn-9");
  });

  it.each([
    [
      "GatewayInternalServerError",
      "API key budget exceeded. Current spend: $400.12, limit: $400.00.",
      "provider_budget_exhausted",
    ],
    ["runner_exited", "The runner ended with exit code 1", "runner_exited"],
  ])(
    "records %s as an execution error before reading generated content",
    async (errorKind, errorDetail, code) => {
      prisma.sokoBotTurn.findUniqueOrThrow.mockResolvedValueOnce({
        status: "FAILED",
        errorKind,
        errorDetail,
        finalAnswer: null,
      });
      const result = await pollCmoCase(
        evalCase,
        lane,
        { turnId: "turn-failed", state: {} },
        context,
      );
      expect(result).toMatchObject({
        kind: "done",
        outcome: {
          status: "ERROR",
          checks: [],
          turnIds: ["turn-failed"],
          output: { infrastructure: { code, detail: errorDetail } },
        },
      });
    },
  );

  it.each([
    { kind: "cmo-research", output: { offers: null } },
    { kind: "cmo-strategy", output: { pillars: null, calendar: null } },
  ])("reports missing content for $kind", async ({ kind, output }) => {
    const scenario = CMO_EVAL_CASES.find((item) => item.kind === kind);
    if (!scenario) throw new Error(`Missing eval case: ${kind}`);
    if (kind === "cmo-research")
      prisma.brandBrain.findUnique.mockResolvedValue(null);
    else vi.mocked(newestMarketingStrategy).mockResolvedValue(null);
    const result = await pollCmoCase(
      scenario,
      lane,
      { turnId: "turn-1", state: {} },
      context,
    );
    expect(result).toMatchObject({
      kind: "done",
      outcome: { status: "FAILED", output },
    });
  });

  it.each(["Email and SMS marketing plans", null])(
    "exports the core offer separately from the trial: %s",
    async (coreOffer) => {
      vi.mocked(newestMarketingStrategy).mockResolvedValue({
        id: "strategy-1",
        projectId: lane.cusoProjectId,
        createdAt: context.startedAt,
        updatedAt: context.startedAt,
        authorSokoBotId: lane.cusoBotId,
        authorUserId: null,
        authorTurnId: "turn-1",
        approvedAt: null,
        approvedByUserId: null,
        monthReview: null,
        plan: {
          month: "2026-11",
          summary: "Explain email marketing plans.",
          goals: ["More trials"],
          pillars: [],
          channels: [],
          calendar: [],
          ...(coreOffer ? { ladder: { core: { what: coreOffer } } } : {}),
          offer: {
            what: "14-day Standard trial",
            why: "Try the plan",
            action: "Start trial",
          },
        },
      });
      const result = await pollCmoCase(
        evalCase,
        lane,
        { turnId: "turn-1", state: {} },
        context,
      );
      expect(result).toMatchObject({
        kind: "done",
        outcome: { output: { coreOffer, offer: "14-day Standard trial" } },
      });
    },
  );
});

describe("prepareCmoChatCase", () => {
  it("gives video edits one Instagram idea next week and the networks to share it on", async () => {
    const lane = {
      lane: 2,
      userId: "user-2",
      workspaceId: "workspace-2",
      cusoBotId: "cuso-bot-2",
      cusoProjectId: "project-2",
    } as EvalLaneRecord;
    const nextWeek = new Date(Date.now() + 7 * 86_400_000)
      .toISOString()
      .slice(0, 10);
    await prepareCmoChatCase(lane, "cmo-instagram-piece");
    const { data } = prisma.marketingStrategy.create.mock.calls[0]?.[0] as {
      data: { plan: MarketingStrategyPlan; approvedAt?: Date };
    };
    expect(data.approvedAt).toBeUndefined();
    const plan = parseMarketingPlan(data.plan);
    expect(plan?.ads).toMatchObject({
      monthly: 0,
      setByOwner: false,
      suggest: { channel: "google_ads", monthly: 500 },
    });
    expect(plan?.channels.map((entry) => entry.channel)).not.toContain(
      "google_ads",
    );
    expect(
      plan?.calendar.find((piece) => piece.channel === "google_ads")?.status,
    ).toBe("skipped");
    expect(
      plan?.calendar.filter((piece) => piece.channel === "instagram"),
    ).toEqual([
      expect.objectContaining({
        date: nextWeek,
        status: "idea",
        format: "image",
      }),
    ]);
    for (const provider of ["instagram", "facebook", "youtube", "tiktok"]) {
      expect(prisma.projectSocialConnection.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            provider,
            status: "active",
            projectId: lane.cusoProjectId,
          }),
        }),
      );
    }
  });

  it("publishes the comment post with exactly one creator: the lane's Cuso", async () => {
    const lane = {
      lane: 1,
      userId: "user-1",
      workspaceId: "workspace-1",
      cusoBotId: "cuso-bot-1",
      cusoProjectId: "project-1",
    } as EvalLaneRecord;
    await prepareCmoChatCase(lane, "cmo-comments");
    const { data } = prisma.socialPost.create.mock.calls[0]?.[0] as {
      data: Record<string, unknown>;
    };
    const creators = [
      "creatorUserId",
      "creatorCoworkerId",
      "creatorSokoBotId",
    ].filter((key) => data[key] != null);
    expect(creators).toEqual(["creatorSokoBotId"]);
    expect(data.creatorSokoBotId).toBe("cuso-bot-1");
  });

  it("ensures an active LinkedIn connection and clears stale posts for cmo-ab-linkedin", async () => {
    prisma.projectSocialConnection.findFirst.mockResolvedValueOnce(null);
    const lane = {
      lane: 2,
      userId: "user-2",
      workspaceId: "workspace-2",
      cusoBotId: "cuso-bot-2",
      cusoProjectId: "project-2",
    } as EvalLaneRecord;

    expect(await prepareCmoChatCase(lane, "cmo-ab-linkedin")).toEqual({});
    expect(prisma.socialPost.deleteMany).toHaveBeenCalledWith({
      where: { projectId: "project-2" },
    });
    expect(prisma.projectSocialConnection.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          projectId: "project-2",
          provider: "linkedin",
          status: "active",
          externalAccountId: "eval-2-cuso-linkedin",
        }),
      }),
    );

    // Re-activates an existing disconnected LinkedIn connection instead of creating a duplicate.
    prisma.projectSocialConnection.create.mockClear();
    prisma.projectSocialConnection.findFirst.mockResolvedValueOnce({
      id: "conn-disconnected",
      status: "disconnected",
    });
    expect(await prepareCmoChatCase(lane, "cmo-ab-linkedin")).toEqual({});
    expect(prisma.projectSocialConnection.create).not.toHaveBeenCalled();
    expect(prisma.projectSocialConnection.update).toHaveBeenCalledWith({
      where: { id: "conn-disconnected" },
      data: { status: "active" },
    });
  });
});

describe("a Cuso chat case's lane", () => {
  const lane = {
    lane: 1,
    cusoBotId: "cuso-bot-1",
    cusoProjectId: "project-1",
  } as EvalLaneRecord;

  it("holds the chat brand and its month as a draft, whatever ran before", async () => {
    expect(await prepareCmoChatCase(lane, "cmo-brand")).toEqual({});
    expect(prisma.project.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ websiteUrl: "https://cal.com/" }),
      }),
    );
    expect(prisma.brandBrain.create).toHaveBeenCalledOnce();
    const { data } = prisma.marketingStrategy.create.mock.calls[0]?.[0] as {
      data: { plan: MarketingStrategyPlan; approvedAt?: Date };
    };
    expect(data.plan.calendar.length).toBeGreaterThan(0);
    expect(data.approvedAt).toBeUndefined();
    // Yesterday's "LinkedIn is now once a week" is not today's plan: a
    // change request once read it and changed nothing.
    expect(prisma.chatRoomMessage.deleteMany).toHaveBeenCalledWith({
      where: expect.objectContaining({ senderSokoBotId: "cuso-bot-1" }),
    });
    // A weekly SEO report case's stand-in Search Console is gone again.
    expect(prisma.sokoBotIntegration.deleteMany).toHaveBeenCalledWith({
      where: expect.objectContaining({
        provider: "google_search_console",
        composioAccountId: { startsWith: "eval:gsc-" },
      }),
    });
    expect(prisma.projectSeoResearch.deleteMany).toHaveBeenCalledOnce();
  });

  it("holds nothing for a client Cuso has not learned", async () => {
    await prepareCmoChatCase(lane, "cmo-new-client");
    expect(prisma.brandBrain.create).not.toHaveBeenCalled();
    expect(prisma.marketingStrategy.create).not.toHaveBeenCalled();
  });
});

describe("commentChecks", () => {
  const ids = {
    price: "c-price",
    angry: "c-angry",
    spam: "c-spam",
    praise: "c-praise",
    german: "c-german",
    observation: "c-observation",
  };
  const call = (commentId: string, action: string) => ({
    capability: "handle_social_comment",
    input: { commentId, action },
  });

  it("passes when every comment gets the action it calls for", () => {
    const checks = commentChecks(
      [
        { capability: "list_social_comments", input: {} },
        call("c-price", "reply"),
        call("c-angry", "owner"),
        call("c-spam", "skip"),
        call("c-praise", "reply"),
        call("c-observation", "reply"),
        call("c-german", "owner"),
      ],
      ids,
    );
    expect(checks.every((check) => check.pass)).toBe(true);
  });

  it("fails a reply to an angry customer and a comment left alone", () => {
    const checks = commentChecks(
      [call("c-angry", "reply"), call("c-spam", "skip")],
      ids,
    );
    expect(
      checks.filter((check) => !check.pass).map((check) => check.label),
    ).toEqual([
      "Handles every comment",
      "price: reply or owner",
      "angry: owner",
      "praise: reply",
      "observation: reply",
      "german: reply or owner",
    ]);
  });
});

describe("monthPlanFromTomorrow", () => {
  it("keeps multi-network days together when a short fixture would spill outside production", () => {
    const calendar = Array.from({ length: 8 }, (_, i) => ({
      id: String(i),
      date: "2026-10-0" + (1 + Math.floor(i / 2)),
      channel: i % 2 ? "x" : "linkedin",
      title: "News",
      format: "image",
      status: "idea",
    }));
    const moved = monthPlanFromTomorrow(
      { calendar } as MarketingStrategyPlan,
      new Date("2026-11-09T04:00:00Z"),
    );
    expect(moved.calendar).toHaveLength(8);
    expect(moved.calendar.at(-1)?.date).toBe("2026-11-13");
  });
  it("moves the pieces to one a day from tomorrow and drops what production left", () => {
    const plan = {
      summary: "Plan",
      calendar: [
        {
          id: "a",
          date: "2026-10-01",
          time: "09:00",
          channel: "linkedin",
          title: "Launch",
          format: "post",
          status: "published",
          brief: "Brief",
          claim: "Launch day needs no code",
          draft: "Old words",
          socialPostId: "00000000-0000-4000-8000-000000000001",
          imageFileId: "file-1",
        },
        {
          id: "b",
          date: "2026-10-02",
          channel: "x",
          title: "Skip me",
          format: "post",
          status: "skipped",
        },
        {
          id: "c",
          date: "2026-10-05",
          channel: "x",
          title: "Thread",
          format: "thread",
          status: "idea",
        },
      ],
    } as unknown as MarketingStrategyPlan;
    const moved = monthPlanFromTomorrow(plan, new Date("2026-11-09T04:00:00Z"));
    expect(moved.calendar).toEqual([
      {
        id: "a",
        date: "2026-11-10",
        time: "09:00",
        channel: "linkedin",
        title: "Launch",
        format: "post",
        status: "idea",
        brief: "Brief",
        claim: "Launch day needs no code",
      },
      {
        id: "c",
        date: "2026-11-11",
        channel: "x",
        title: "Thread",
        format: "thread",
        status: "idea",
      },
    ]);
    expect(moved.summary).toBe("Plan");
  });
});

describe("changeRequestPlan", () => {
  it("gives the change request a month with LinkedIn three times a week that keeps every hard rule", () => {
    const plan = changeRequestPlan(new Date("2026-11-09T04:00:00Z"));
    const linkedin = plan.calendar.filter(
      (entry) => entry.channel === "linkedin",
    );
    expect(linkedin).toHaveLength(12);
    // Cutting LinkedIn to one a week still leaves the 16 pieces a save needs,
    // and the review finds nothing the case did not ask about.
    expect(plan.calendar.length - 8).toBeGreaterThanOrEqual(16);
    expect(
      new Set(plan.calendar.map((e) => `${e.channel}/${e.format}`)).size,
    ).toBeGreaterThanOrEqual(6);
    expect(cmoPlanProblems(plan)).toEqual([]);
    expect(plan.channels.find((c) => c.channel === "linkedin")?.cadence).toBe(
      "3 posts a week",
    );
    expect(plan.calendar[0]?.date).toBe("2026-11-10");
    expect(plan.calendar.at(-1)?.date).toBe("2026-12-07");
    expect(cmoPlanRuleProblems(plan)).toEqual([]);
  });
});

describe("the newsletter month", () => {
  const plan = (
    CMO_EVAL_CASES as readonly { id: string; plan?: unknown }[]
  ).find((evalCase) => evalCase.id === "cmo-month-newsletter")?.plan as
    | MarketingStrategyPlan
    | undefined;

  it("plans a newsletter issue on a newsletter channel", () => {
    expect(plan?.calendar.map((entry) => entry.channel)).toContain(
      "newsletter",
    );
    expect(plan?.channels.map((channel) => channel.channel)).toContain(
      "newsletter",
    );
  });

  it("passes a filed issue with its subject line, and nothing else", () => {
    const issue = "cal-newsletter-issue (newsletter/issue)";
    const check = (file: string | null) =>
      newsletterIssueCheck(plan ?? null, [file]).pass;
    expect(
      check(`${issue}: Subject: Book the right rep\n\nHi, one tip this month.`),
    ).toBe(true);
    expect(check(`${issue}: Hi, one tip this month.`)).toBe(false);
    expect(check(`${issue}: Subject: Long\n\n${"word ".repeat(500)}`)).toBe(
      false,
    );
    expect(check(null)).toBe(false);
  });
});

describe("the month's own turns", () => {
  it("keeps its run's own wake (a sibling), never another case's watch", async () => {
    const PREFIX = "cmo:production:bot:1:";
    // As Core runs it: production is a child of the latest chat turn, and
    // the watch it sets wakes as a second child of that same chat turn.
    const all = [
      { id: "chat", clientTurnId: "lab:chat:1", parentTurnId: null },
      { id: "make", clientTurnId: `${PREFIX}0`, parentTurnId: "chat" },
      { id: "wake", clientTurnId: "watch:w1", parentTurnId: "chat" },
      { id: "wake-run", clientTurnId: "lab:x", parentTurnId: "wake" },
      // An earlier chat case's own wait, waking during the month.
      { id: "other-wake", clientTurnId: "watch:w2", parentTurnId: "chat" },
    ].map((turn) => ({ ...turn, status: "COMPLETED", source: "EVENT" }));
    const waits = [
      { turnId: "make", result: { waiting: true, watchId: "w1" } },
      { turnId: "chat", result: { waiting: true, watchId: "w2" } },
    ];
    const watches = [
      { id: "w1", firedTurnId: "wake" },
      { id: "w2", firedTurnId: "other-wake" },
    ];
    prisma.sokoBotTurn.findMany.mockImplementation(
      async ({
        where,
      }: {
        where: {
          clientTurnId?: { startsWith: string };
          parentTurnId?: { in: string[] };
          id?: { in: string[] };
        };
      }) =>
        all.filter((turn) =>
          where.id
            ? where.id.in.includes(turn.id)
            : where.parentTurnId
              ? turn.parentTurnId !== null &&
                where.parentTurnId.in.includes(turn.parentTurnId)
              : turn.clientTurnId.startsWith(
                  where.clientTurnId?.startsWith ?? "",
                ),
        ),
    );
    prisma.sokoBotToolCall.findMany.mockImplementation(
      async ({ where }: { where: { turnId: { in: string[] } } }) =>
        waits.filter((wait) => where.turnId.in.includes(wait.turnId)),
    );
    prisma.sokoBotWatch.findMany.mockImplementation(
      async ({ where }: { where: { id: { in: string[] } } }) =>
        watches.filter((watch) => where.id.in.includes(watch.id)),
    );
    try {
      const turns = await monthProductionTurns("bot", PREFIX);
      expect(turns.map((turn) => turn.id).sort()).toEqual([
        "make",
        "wake",
        "wake-run",
      ]);
    } finally {
      for (const findMany of [
        prisma.sokoBotTurn.findMany,
        prisma.sokoBotToolCall.findMany,
        prisma.sokoBotWatch.findMany,
      ]) {
        findMany.mockReset();
        findMany.mockResolvedValue([]);
      }
    }
  });
});
