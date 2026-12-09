import { beforeEach, describe, expect, it, vi } from "vitest";

const { findManyMock, countMock, filterMock } = vi.hoisted(() => ({
  findManyMock: vi.fn(),
  countMock: vi.fn(),
  filterMock: vi.fn(),
}));

vi.mock("@/lib/db/prisma", () => ({
  default: {
    sokoBotPendingDecision: { findMany: findManyMock, count: countMock },
  },
}));

vi.mock("@/helpers/soko-bot-delegation-job", () => ({
  filterBotPendingDecisions: filterMock,
}));

import { listWaitingSokoBotDecisions } from "./soko-bot-waiting-decisions.service";

const now = new Date("2026-12-09T10:00:00Z");

function row(id: string, botName: string | null = "Jarvis") {
  return {
    id,
    turnId: `turn-${id}`,
    toolName: "create_task",
    proposal: {},
    reason: "Shall I create it?",
    status: "PENDING",
    sokoBot: { id: "bot-1", name: botName },
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  filterMock.mockImplementation(async (rows) => rows);
});

describe("listWaitingSokoBotDecisions", () => {
  it("reads only live, pending decisions on the viewer's own bot or asked by them on a shared bot", async () => {
    findManyMock.mockResolvedValue([]);
    countMock.mockResolvedValue(0);

    await listWaitingSokoBotDecisions("user-1", "ws-1", now);

    const where = {
      workspaceId: "ws-1",
      status: "PENDING",
      expiresAt: { gt: now },
      sokoBot: { archivedAt: null, deletedAt: null },
      OR: [
        { sokoBot: { userId: "user-1" } },
        { sokoBot: { userId: null }, requestedByUserId: "user-1" },
      ],
    };
    expect(findManyMock).toHaveBeenCalledWith(
      expect.objectContaining({
        where,
        orderBy: { createdAt: "desc" },
        take: 20,
      }),
    );
    expect(countMock).toHaveBeenCalledWith({ where });
  });

  it("names the bot on each decision and counts every waiting one", async () => {
    findManyMock.mockResolvedValue([row("d1"), row("d2", null)]);
    countMock.mockResolvedValue(25);

    const result = await listWaitingSokoBotDecisions("user-1", "ws-1", now);

    expect(result.total).toBe(25);
    expect(result.decisions).toEqual([
      expect.objectContaining({
        id: "d1",
        sokoBotId: "bot-1",
        sokoBotName: "Jarvis",
      }),
      expect.objectContaining({ id: "d2", sokoBotName: null }),
    ]);
    expect(result.decisions[0]).not.toHaveProperty("sokoBot");
  });

  it("leaves out decisions the viewer may not see and does not count them", async () => {
    findManyMock.mockResolvedValue([row("d1"), row("d2")]);
    countMock.mockResolvedValue(2);
    filterMock.mockImplementation(async (rows) => rows.slice(0, 1));

    const result = await listWaitingSokoBotDecisions("user-1", "ws-1", now);

    expect(filterMock).toHaveBeenCalledWith(expect.any(Array), "ws-1", {
      viewer: { userId: "user-1" },
    });
    expect(result.decisions.map((d) => d.id)).toEqual(["d1"]);
    expect(result.total).toBe(1);
  });
});
