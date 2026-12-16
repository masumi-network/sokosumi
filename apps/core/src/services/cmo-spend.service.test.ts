import { beforeEach, describe, expect, it, vi } from "vitest";
import { cmoCreditUsageSchema } from "@/schemas/cmo.schema";
import { adminCmoSpendSchema } from "@/schemas/soko-bot.schema";

const {
  botFindManyMock,
  evalLaneFindManyMock,
  labTurnIdsWhereMock,
  projectJobChargesSinceMock,
  projectMediaChargesMock,
  projectMediaUsageSinceMock,
  projectTaskChargesSinceMock,
  queryRawMock,
  toolCallFindManyMock,
  turnChargesSinceMock,
  userFindManyMock,
} = vi.hoisted(() => ({
  botFindManyMock: vi.fn(),
  evalLaneFindManyMock: vi.fn(),
  labTurnIdsWhereMock: vi.fn(),
  projectJobChargesSinceMock: vi.fn(),
  projectMediaChargesMock: vi.fn(),
  projectMediaUsageSinceMock: vi.fn(),
  projectTaskChargesSinceMock: vi.fn(),
  queryRawMock: vi.fn(),
  toolCallFindManyMock: vi.fn(),
  turnChargesSinceMock: vi.fn(),
  userFindManyMock: vi.fn(),
}));

vi.mock("@/lib/db/prisma", () => ({
  default: {
    sokoBot: { findMany: botFindManyMock },
    evalLane: { findMany: evalLaneFindManyMock },
    user: { findMany: userFindManyMock },
    sokoBotToolCall: { findMany: toolCallFindManyMock },
    $queryRaw: queryRawMock,
  },
}));

vi.mock("@/lib/db/network-scope", () => ({
  createNetworkScope: () => ({}),
}));

vi.mock("@/lib/soko-bot/lab-turns", () => ({
  labTurnIdsWhere: labTurnIdsWhereMock,
}));

vi.mock("@/lib/credits/commercial-funding", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/lib/credits/commercial-funding")
  >()),
  projectJobChargesSince: projectJobChargesSinceMock,
  projectMediaCharges: projectMediaChargesMock,
  projectMediaUsageSince: projectMediaUsageSinceMock,
  projectTaskChargesSince: projectTaskChargesSinceMock,
  turnChargesSince: turnChargesSinceMock,
}));

import { cmoSpend, planChecks, readCmoCreditUsage } from "./cmo-spend.service";

describe("cmoSpend", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    botFindManyMock.mockResolvedValue([]);
    evalLaneFindManyMock.mockResolvedValue([
      { workspaceId: "ws_eval", cusoProjectId: null },
    ]);
    labTurnIdsWhereMock.mockResolvedValue([]);
    projectMediaChargesMock.mockResolvedValue([]);
    queryRawMock.mockResolvedValue([]);
    toolCallFindManyMock.mockResolvedValue([]);
    turnChargesSinceMock.mockResolvedValue([]);
    userFindManyMock.mockResolvedValue([]);
  });

  it.each([
    ["exclude", { workspaceId: { notIn: ["ws_eval"] } }],
    ["only", { workspaceId: { in: ["ws_eval"] } }],
    ["include", {}],
  ] as const)(
    "with evals %s, filters eval-lane Cusos",
    async (evals, filter) => {
      await cmoSpend(new Date(), evals);

      expect(botFindManyMock).toHaveBeenLastCalledWith(
        expect.objectContaining({
          where: { AND: [expect.any(Object), filter] },
        }),
      );
    },
  );

  it("leaves eval-lane Cusos out by default", async () => {
    await cmoSpend(new Date());

    expect(botFindManyMock).toHaveBeenLastCalledWith(
      expect.objectContaining({
        where: {
          AND: [expect.any(Object), { workspaceId: { notIn: ["ws_eval"] } }],
        },
      }),
    );
  });

  it("adds fal.ai media USD into totalUsd, splits pictures/short videos/talking videos, and handles 0 media and multi-project sorting", async () => {
    botFindManyMock.mockResolvedValue([
      {
        id: "bot_llm_heavy",
        workspaceId: "ws_1",
        projectId: "11111111-1111-4111-8111-111111111111",
        createdByUserId: "user_1",
        project: { websiteUrl: "https://alpha.example" },
      },
      {
        id: "bot_media_heavy",
        workspaceId: "ws_2",
        projectId: "22222222-2222-4222-8222-222222222222",
        createdByUserId: "user_2",
        project: { websiteUrl: "https://beta.example" },
      },
      {
        id: "bot_no_project",
        workspaceId: "ws_3",
        projectId: null,
        createdByUserId: "user_2",
        project: null,
      },
    ]);
    userFindManyMock.mockResolvedValue([
      { id: "user_1", email: "alpha@example.com" },
      { id: "user_2", email: "beta@example.com" },
    ]);
    queryRawMock
      .mockResolvedValueOnce([
        { sokoBotId: "bot_llm_heavy", turns: 3n, overhead: 250_000n },
        { sokoBotId: "bot_media_heavy", turns: 2n, overhead: 100_000n },
      ])
      .mockResolvedValueOnce([
        {
          sokoBotId: "bot_llm_heavy",
          source: "openai/gpt-6",
          cost: 1.75,
          calls: 6,
          input: 10_000,
          output: 2_000,
        },
        {
          sokoBotId: "bot_media_heavy",
          source: "openai/gpt-6",
          cost: 0.4,
          calls: 2,
          input: 3_000,
          output: 500,
        },
      ])
      .mockResolvedValueOnce([]);
    projectMediaChargesMock.mockResolvedValue([
      {
        projectId: "22222222-2222-4222-8222-222222222222",
        picturesCents: 70_000_000_000n, // 7 credits = $0.07
        shortVideosCents: 350_000_000_000n, // 35 credits = $0.35
        talkingVideosCents: 2_510_000_000_000n, // 251 credits = $2.51
      },
    ]);
    turnChargesSinceMock.mockResolvedValue([
      { sokoBotId: "bot_llm_heavy", cents: 200_000_000_000n }, // 20 credits
      { sokoBotId: "bot_media_heavy", cents: 500_000_000_000n }, // 50 credits
    ]);

    const result = await cmoSpend(new Date("2026-11-01T00:00:00.000Z"));
    expect(() =>
      adminCmoSpendSchema.parse({
        since: "2026-11-01T00:00:00.000Z",
        bots: result,
      }),
    ).not.toThrow();

    // Media-heavy project ($0.50 LLM + $2.93 media = $3.43) sorts above LLM-only ($2.00 + $0 = $2.00).
    expect(result.map((bot) => bot.sokoBotId)).toEqual([
      "bot_media_heavy",
      "bot_llm_heavy",
      "bot_no_project",
    ]);

    const mediaBot = result[0]!;
    expect(mediaBot.llmUsd).toBeCloseTo(0.5);
    expect(mediaBot.picturesCredits).toBe(7);
    expect(mediaBot.picturesUsd).toBeCloseTo(0.07);
    expect(mediaBot.shortVideosCredits).toBe(35);
    expect(mediaBot.shortVideosUsd).toBeCloseTo(0.35);
    expect(mediaBot.talkingVideosCredits).toBe(251);
    expect(mediaBot.talkingVideosUsd).toBeCloseTo(2.51);
    expect(mediaBot.mediaCredits).toBe(293);
    expect(mediaBot.mediaUsd).toBeCloseTo(2.93);
    expect(mediaBot.imagesCredits).toBe(293);
    expect(mediaBot.totalUsd).toBeCloseTo(mediaBot.llmUsd + mediaBot.mediaUsd);
    expect(mediaBot.totalUsd).toBeCloseTo(3.43);
    expect(mediaBot.chargedCredits).toBe(343);

    const zeroMediaBot = result[1]!;
    expect(zeroMediaBot.llmUsd).toBeCloseTo(2.0);
    expect(zeroMediaBot.picturesCredits).toBe(0);
    expect(zeroMediaBot.picturesUsd).toBe(0);
    expect(zeroMediaBot.shortVideosCredits).toBe(0);
    expect(zeroMediaBot.shortVideosUsd).toBe(0);
    expect(zeroMediaBot.talkingVideosCredits).toBe(0);
    expect(zeroMediaBot.talkingVideosUsd).toBe(0);
    expect(zeroMediaBot.mediaCredits).toBe(0);
    expect(zeroMediaBot.mediaUsd).toBe(0);
    expect(zeroMediaBot.imagesCredits).toBe(0);
    expect(zeroMediaBot.totalUsd).toBeCloseTo(2.0);
    expect(zeroMediaBot.chargedCredits).toBe(20);

    expect(result[2]).toMatchObject({
      sokoBotId: "bot_no_project",
      totalUsd: 0,
      llmUsd: 0,
      mediaCredits: 0,
      mediaUsd: 0,
    });
  });
});

const save = (minutesAgo: number, review?: Record<string, unknown>) => ({
  createdAt: new Date(Date.UTC(2026, 9, 26, 12, 0) - minutesAgo * 60_000),
  result: review ? { saved: "strategy", review } : { saved: "strategy" },
});

describe("planChecks", () => {
  it("counts reviewed saves and keeps the newest one sent back", () => {
    const checks = planChecks([
      save(1, { save: 2, mainOffer: "ok", problems: [] }),
      save(2, {
        save: 1,
        mainOffer: "drift",
        problems: ["the plan drifts from the main offer"],
      }),
      save(3, {
        save: 1,
        mainOffer: "unavailable",
        problems: ["mix is empty"],
      }),
      save(4),
    ]);
    expect(checks).toEqual({
      checked: 3,
      withProblems: 2,
      drifted: 1,
      unavailable: 1,
      last: {
        at: "2026-10-26T11:58:00.000Z",
        problems: ["the plan drifts from the main offer"],
      },
    });
  });

  it("reads saves from before the review as unchecked", () => {
    expect(planChecks([save(1), save(2)])).toMatchObject({
      checked: 0,
      last: null,
    });
  });
});

describe("readCmoCreditUsage", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    labTurnIdsWhereMock.mockResolvedValue([]);
    turnChargesSinceMock.mockResolvedValue([]);
    projectMediaUsageSinceMock.mockResolvedValue([]);
    projectTaskChargesSinceMock.mockResolvedValue([]);
    projectJobChargesSinceMock.mockResolvedValue([]);
  });

  it("starts project spend reads while lab turns are still being classified", async () => {
    const lab = Promise.withResolvers<string[]>();
    labTurnIdsWhereMock.mockReturnValueOnce(lab.promise);
    const usage = readCmoCreditUsage({
      limit: (read) => read(),
      projectId: "project-1",
      sokoBotId: "bot-1",
      tier: null,
      periodStart: null,
      now: new Date("2026-12-07T12:00:00.000Z"),
    });

    expect(projectMediaUsageSinceMock).toHaveBeenCalledOnce();
    expect(projectTaskChargesSinceMock).toHaveBeenCalledOnce();
    expect(projectJobChargesSinceMock).toHaveBeenCalledOnce();
    expect(turnChargesSinceMock).not.toHaveBeenCalled();

    lab.resolve(["lab-turn"]);
    await usage;
    expect(turnChargesSinceMock).toHaveBeenCalledWith(
      expect.anything(),
      ["bot-1"],
      ["lab-turn"],
      expect.any(Date),
    );
  });

  it("summarizes billing-period spend across turns, media, SEO audits, and other work", async () => {
    const periodStart = new Date("2026-12-01T00:00:00.000Z");
    const now = new Date("2026-12-07T12:00:00.000Z");
    turnChargesSinceMock.mockResolvedValue([
      { sokoBotId: "bot-1", cents: 3_205_000_000_000n }, // 320.5 credits
    ]);
    projectMediaUsageSinceMock.mockResolvedValue([
      {
        picturesCents: 3_360_000_000_000n, // 336 credits
        picturesCount: 42n,
        shortVideosCents: 1_960_000_000_000n, // 196 credits
        shortVideosCount: 14n,
        talkingVideosCents: 3_400_000_000_000n, // 340 credits
        talkingVideosCount: 2n,
      },
    ]);
    projectTaskChargesSinceMock.mockResolvedValue([
      {
        seoCents: 7_500_000_000_000n, // 750 credits
        seoCount: 1n,
        otherCents: 500_000_000_000n, // 50 credits
      },
    ]);
    projectJobChargesSinceMock.mockResolvedValue([
      { cents: 250_000_000_000n }, // 25 credits
    ]);

    const usage = await readCmoCreditUsage({
      limit: (read) => read(),
      projectId: "project-1",
      sokoBotId: "bot-1",
      tier: "growth",
      periodStart,
      now,
    });

    expect(() => cmoCreditUsageSchema.parse(usage)).not.toThrow();
    expect(usage).toEqual({
      since: periodStart,
      period: "billing_period",
      allowanceCredits: 25_000,
      usedCredits: 2017.5,
      writingCredits: 320.5,
      picturesCredits: 336,
      picturesCount: 42,
      shortVideosCredits: 196,
      shortVideosCount: 14,
      talkingVideosCredits: 340,
      talkingVideosCount: 2,
      seoCredits: 750,
      seoCount: 1,
      otherCredits: 75,
    });
    expect(projectMediaUsageSinceMock).toHaveBeenCalledWith(
      expect.anything(),
      "project-1",
      periodStart,
    );
  });

  it("falls back to the last 30 days and null allowance without an active subscription", async () => {
    const now = new Date("2026-12-07T12:00:00.000Z");

    const usage = await readCmoCreditUsage({
      limit: (read) => read(),
      projectId: "project-1",
      sokoBotId: "bot-1",
      tier: null,
      periodStart: null,
      now,
    });

    expect(usage.period).toBe("last_30_days");
    expect(usage.since).toEqual(new Date("2026-11-07T12:00:00.000Z"));
    expect(usage.allowanceCredits).toBeNull();
    expect(usage.usedCredits).toBe(0);
  });
});
