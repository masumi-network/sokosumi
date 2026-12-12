import { describe, expect, it, vi } from "vitest";
import { namesAnyEntry, reviewCmoPlan, saveCmoRecord } from "./cmo";
import type { RuntimeOperations } from "./operations";

const mocks = vi.hoisted(() => ({
  turn: vi.fn(),
  save: vi.fn(),
  read: vi.fn(),
  language: vi.fn(),
}));
vi.mock("@/lib/soko-bot/action-receipts", () => ({
  commitActionReceipt: vi.fn(),
}));
vi.mock("@/lib/db/prisma", () => ({
  default: {
    $transaction: (run: (tx: unknown) => unknown) => run({}),
    sokoBotTurn: { findUnique: mocks.turn },
    sokoBotToolCall: { count: async () => 0 },
    marketingStrategy: { findFirst: async () => null },
    sokoBot: { findUnique: async () => null },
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
