import { marketingStrategyPlanSchema } from "@sokosumi/soko-bot";
import { describe, expect, it, vi } from "vitest";
import { namesAnyEntry, reviewCmoPlan, saveCmoRecord } from "./cmo";
import type { RuntimeOperations } from "./operations";

const mocks = vi.hoisted(() => ({
  turn: vi.fn(),
  save: vi.fn(),
  read: vi.fn(),
  language: vi.fn(),
  earlier: vi.fn(async (): Promise<unknown> => null),
  spread: vi.fn(async () => ({ pieces: new Map(), costUsd: 0 })),
  distinct: vi.fn(async () => ({ claims: new Map(), costUsd: 0 })),
}));
vi.mock("@/lib/soko-bot/action-receipts", () => ({
  commitActionReceipt: vi.fn(),
}));
vi.mock("@/lib/db/prisma", () => ({
  default: {
    $transaction: (run: (tx: unknown) => unknown) => run({}),
    sokoBotTurn: { findUnique: mocks.turn },
    sokoBotToolCall: { count: async () => 0 },
    marketingStrategy: { findFirst: mocks.earlier },
    sokoBot: { findUnique: async () => null, findFirst: async () => null },
  },
}));
vi.mock("@/services/cmo-strategy.service", async (original) => ({
  ...(await original<typeof import("@/services/cmo-strategy.service")>()),
  saveCmoStrategy: mocks.save,
}));
vi.mock("@/services/marketing-strategy.service", async (original) => ({
  ...(await original<typeof import("@/services/marketing-strategy.service")>()),
  readMarketingPlan: mocks.read,
}));
vi.mock("@/services/cmo-plan-review.service", async (original) => ({
  ...(await original<typeof import("@/services/cmo-plan-review.service")>()),
  cmoCalendarLanguage: mocks.language,
  cmoCalendarRepeats: async () => ({ problems: [], costUsd: 0 }),
  cmoPlanProblemsSince: () => [],
  cmoRejectedTerms: async () => ({ terms: [], costUsd: 0 }),
  cmoSpreadPoints: mocks.spread,
  cmoDistinctClaims: mocks.distinct,
}));

// cmo-v8: a weekly save hears only the repeats among the entries it sent.
describe("namesAnyEntry", () => {
  const problem =
    'w2-x-10, w3-ig-01 argue one claim ("A launch should say when a buyer pays"); 3 pieces a month at most, never two in one week. Keep w2-x-10 and give the others their own claim from their pillar.';

  it("finds a repeat among the entries a save sent", () => {
    expect(namesAnyEntry(problem, new Set(["w3-ig-01"]))).toBe(true);
    expect(
      namesAnyEntry(
        'w1-li-1, w1-li-2 say one thing ("A", "B"); keep w1-li-1.',
        new Set(["w1-li-2"]),
      ),
    ).toBe(true);
  });

  it("leaves out a repeat among earlier weeks only", () => {
    expect(namesAnyEntry(problem, new Set(["w4-x-01", "w2-x-1"]))).toBe(false);
  });
});

// LCX, 2026-12-21: a note about their wallet changed 8 posts and Core moved
// 62 others onto new points.
describe("Core's own rewrites of repeated points", () => {
  it.each([
    ["a new month", "cmo:strategy:bot:plan", true],
    ["an owner's correction", "cmo:strategy:bot:fix:1:2", false],
    ["a change asked for in chat", "chat", false],
  ])("on %s", async (_, clientTurnId, rewrites) => {
    vi.clearAllMocks();
    const strategy = marketingStrategyPlanSchema.parse({
      month: "2026-12",
      summary: "Compare swaps.",
      goals: ["More swaps"],
      channels: [],
      pillars: [
        { name: "Education", share: 60 },
        { name: "Product", share: 40 },
      ],
      calendar: ["2026-12-01", "2026-12-08", "2026-12-15", "2026-12-22"].map(
        (date, index) => ({
          id: `x${index}`,
          date,
          title: `Title ${index}`,
          channel: "x",
          format: "post",
          claim: "Compare the full cost",
          status: "idea",
        }),
      ),
    });
    mocks.earlier.mockResolvedValueOnce({ plan: strategy });
    mocks.turn.mockResolvedValue({
      source: clientTurnId === "chat" ? "CHAT" : "EVENT",
      clientTurnId,
      userMessage: "Write about the wallet too.",
    });
    await reviewCmoPlan(
      {} as RuntimeOperations,
      {
        turn: { id: "turn", sokoBotId: "bot", versionId: "cmo-v42" },
      } as never,
      { capability: "save_strategy", toolCallId: "save", input: {} } as never,
      {
        approved: false,
        projectId: "project",
        executing: false,
        strategy,
        planSent: false,
        calendarSent: false,
        versionId: "version",
      },
    );
    expect(mocks.spread).toHaveBeenCalledTimes(rewrites ? 1 : 0);
    expect(mocks.distinct).toHaveBeenCalledTimes(rewrites ? 1 : 0);
  });
});

describe("direct save_strategy language review", () => {
  it.each([
    ["all", "EVENT", false],
    ["patch", "CHAT", false],
    ["all", "CHAT", true],
  ] as const)(
    "checks saved text on %s from %s unless prechecked (%s)",
    async (part, source, checked) => {
      vi.clearAllMocks();
      mocks.turn.mockResolvedValue({
        source,
        clientTurnId: source === "CHAT" ? "chat" : "cmo:strategy:bot:plan",
        userMessage:
          source === "CHAT"
            ? "Write all posts in English."
            : "Write the plan.\nThe brief:\nContent language: English",
      });
      mocks.save.mockResolvedValue({
        id: "version",
        projectId: "project",
        approvedAt: null,
        updatedAt: new Date(),
      });
      const stored = {
        month: "2026-12",
        summary: "Grow.",
        contentLanguage: "English",
        goals: [],
        mix: [],
        channels: [],
        funnel: [],
        questions: [],
        pillars: part === "patch" ? [{ name: "Nachweise", share: 100 }] : [],
        calendar:
          part === "all"
            ? [
                {
                  id: "a",
                  date: "2026-12-14",
                  title: "Der Nachweis",
                  channel: "x",
                },
              ]
            : [],
      };
      mocks.read.mockResolvedValue(stored);
      mocks.language.mockResolvedValue({
        problems: ["wrong title language"],
        costUsd: 0,
      });
      const runtime = {
        requireMutationAuthority: vi.fn(),
        reviewCmoPlan: (
          ...args: Parameters<RuntimeOperations["reviewCmoPlan"]>
        ) => reviewCmoPlan(runtime as unknown as RuntimeOperations, ...args),
      };
      const result = await saveCmoRecord(
        runtime as unknown as RuntimeOperations,
        {
          askedByKind: "OWNER",
          turn: { id: "turn", sokoBotId: "bot", versionId: "cmo-v1" },
        } as never,
        {
          capability: "save_strategy",
          toolCallId: "save",
          cmoLanguageChecked: checked,
          input: {
            part,
            strategy: { contentLanguage: "English", summary: "Grow." },
          },
        } as never,
      );
      expect(mocks.save).toHaveBeenCalledWith(
        expect.anything(),
        expect.anything(),
        expect.objectContaining({ requestedLanguage: "English" }),
        expect.anything(),
      );
      if (checked) expect(mocks.language).not.toHaveBeenCalled();
      else {
        expect(mocks.language).toHaveBeenCalledWith(stored, null, "English");
        expect(result).toMatchObject({ problems: ["wrong title language"] });
      }
    },
  );
});
