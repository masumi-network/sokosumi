import { beforeEach, describe, expect, it, vi } from "vitest";
import { adminCmoSpendSchema } from "@/schemas/soko-bot.schema";

const {
  botFindManyMock,
  evalLaneFindManyMock,
  labTurnIdsWhereMock,
  projectMediaChargesMock,
  queryRawMock,
  toolCallFindManyMock,
  turnChargesSinceMock,
  userFindManyMock,
} = vi.hoisted(() => ({
  botFindManyMock: vi.fn().mockResolvedValue([]),
  evalLaneFindManyMock: vi
    .fn()
    .mockResolvedValue([{ workspaceId: "ws_eval", cusoProjectId: null }]),
  labTurnIdsWhereMock: vi.fn().mockResolvedValue([]),
  projectMediaChargesMock: vi.fn().mockResolvedValue([]),
  queryRawMock: vi.fn().mockResolvedValue([]),
  toolCallFindManyMock: vi.fn().mockResolvedValue([]),
  turnChargesSinceMock: vi.fn().mockResolvedValue([]),
  userFindManyMock: vi.fn().mockResolvedValue([]),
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

vi.mock("@/lib/credits/commercial-funding", () => ({
  projectMediaCharges: projectMediaChargesMock,
  turnChargesSince: turnChargesSinceMock,
}));

import { cmoSpend, planChecks } from "./cmo-spend.service";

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
