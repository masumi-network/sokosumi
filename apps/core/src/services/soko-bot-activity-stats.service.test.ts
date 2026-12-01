import { beforeEach, describe, expect, it, vi } from "vitest";

const {
  taskCountMock,
  taskFindManyMock,
  eventFindManyMock,
  messageCountMock,
  turnCountMock,
  usageAggregateMock,
} = vi.hoisted(() => ({
  taskCountMock: vi.fn(),
  taskFindManyMock: vi.fn(),
  eventFindManyMock: vi.fn(),
  messageCountMock: vi.fn(),
  turnCountMock: vi.fn(),
  usageAggregateMock: vi.fn(),
}));

// These doubles describe the shared layout's Prisma relation loads.
vi.mock("@/lib/db/network-scope", async (load) => ({
  ...(await load<typeof import("@/lib/db/network-scope")>()),
  networkUsesSharedSchema: () => true,
}));

vi.mock("@/lib/db/prisma", () => ({
  networkPrisma: () => ({ sokoBotUsage: { aggregate: usageAggregateMock } }),
  default: {
    task: { count: taskCountMock, findMany: taskFindManyMock },
    taskEvent: { findMany: eventFindManyMock },
    chatRoomMessage: { count: messageCountMock },
    sokoBotTurn: { count: turnCountMock },
    sokoBotUsage: { aggregate: usageAggregateMock },
  },
}));

import {
  activityStats,
  activityStatsLines,
} from "./soko-bot-activity-stats.service";

const bot = {
  id: "bot-1",
  name: "Jarvis",
  userId: "andreas",
  workspaceId: "ws",
};
const since = new Date("2026-09-01T00:00:00Z");
const until = new Date("2026-10-01T00:00:00Z");

beforeEach(() => {
  vi.clearAllMocks();
  taskCountMock.mockResolvedValue(12);
  messageCountMock.mockImplementation(async ({ where }) =>
    where.senderUserId ? 42 : 80,
  );
  turnCountMock.mockResolvedValue(120);
  usageAggregateMock.mockResolvedValue({ _sum: { cents: 4_550_000n } });
  taskFindManyMock.mockResolvedValue([
    { owner: { name: "Albina" } },
    { owner: { name: "Albina" } },
    { owner: { name: "Keanu Klestil" } },
  ]);
  eventFindManyMock.mockImplementation(async ({ where }) => {
    if (where.charge) {
      return [
        {
          charge: { transaction: { amount: -10_000_000n } },
          task: { assignee: { name: "Hannah" } },
        },
        {
          charge: { transaction: { amount: -2_131_000n } },
          task: { assignee: { name: "Hannah" } },
        },
        // A charge from before the link: its column alone is no charge.
        {
          transactionId: "txn_old",
          charge: null,
          task: { assignee: { name: "Unlinked" } },
        },
      ];
    }
    if (where.task?.OR) {
      return [{ taskId: "t1", task: { owner: { name: "Albina" } } }];
    }
    if (where.status === "FAILED") return [{ taskId: "f" }];
    if (where.task?.sokoBotDelegations) return [{ taskId: "a" }];
    return [{ taskId: "a" }, { taskId: "b" }];
  });
});

describe("activityStats", () => {
  it("counts the owner's work, the bot's and the team's in the window", async () => {
    const stats = await activityStats(bot, since, until);
    expect(stats.own).toEqual({
      created: 12,
      completed: 2,
      failed: 1,
      viaBot: 1,
    });
    expect(stats.ownerMessages).toBe(42);
    expect(stats.botTurns).toBe(120);
    expect(stats.botMessages).toBe(80);
    expect(stats.coworkerCredits[0]?.name).toBe("Hannah");
    expect(stats.coworkerCredits).toHaveLength(1);
    expect(stats.team).toEqual([
      { name: "Albina", completed: 1, created: 2 },
      { name: "Keanu Klestil", completed: 0, created: 1 },
    ]);
    // Owner's Tasks only, and teammates' work respects private-Task visibility.
    expect(taskCountMock).toHaveBeenCalledWith({
      where: expect.objectContaining({ ownerId: "andreas", workspaceId: "ws" }),
    });
    expect(taskFindManyMock).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          OR: [{ ownerId: { not: "andreas" } }, { ownerId: null }],
          AND: [expect.anything()],
        }),
      }),
    );
  });

  it("counts teammates' work without an Owner as a teammate's", async () => {
    taskFindManyMock.mockResolvedValue([
      { owner: { name: "Albina" } },
      { owner: null },
    ]);
    const stats = await activityStats(bot, since, until);
    expect(stats.team).toEqual([
      { name: "Albina", completed: 1, created: 1 },
      { name: "A teammate", completed: 0, created: 1 },
    ]);
  });
});

describe("activityStats for a shared bot", () => {
  const shared = { ...bot, userId: null, projectId: null };

  it("counts no owner work and reads only public Tasks for the team", async () => {
    eventFindManyMock.mockResolvedValue([
      { taskId: "t1", task: { owner: { name: "Albina" } } },
    ]);
    const stats = await activityStats(shared, since, until);
    expect(stats.own).toBeNull();
    expect(stats.ownerMessages).toBeNull();
    expect(stats.coworkerCredits).toEqual([]);
    expect(stats.botMessages).toBe(80);
    expect(stats.team).toEqual([
      { name: "Albina", completed: 1, created: 2 },
      { name: "Keanu Klestil", completed: 0, created: 1 },
    ]);
    // Never an owner read, so a null id never reaches a filter.
    expect(taskCountMock).not.toHaveBeenCalled();
    expect(messageCountMock).toHaveBeenCalledOnce();
    expect(messageCountMock).toHaveBeenCalledWith({
      where: expect.objectContaining({ senderSokoBotId: "bot-1" }),
    });
    expect(taskFindManyMock).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          workspaceId: "ws",
          createdAt: { gte: since, lt: until },
          AND: [{ workspaceId: "ws", visibility: "PUBLIC" }],
        },
      }),
    );
    expect(eventFindManyMock).toHaveBeenCalledOnce();
  });

  it("counts a project bot's team numbers in its Project only", async () => {
    eventFindManyMock.mockResolvedValue([]);
    await activityStats({ ...shared, projectId: "project-1" }, since, until);
    const scope = {
      workspaceId: "ws",
      visibility: "PUBLIC",
      projectId: "project-1",
    };
    expect(taskFindManyMock).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ AND: [scope] }),
      }),
    );
    expect(eventFindManyMock).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          task: expect.objectContaining({ AND: [scope] }),
        }),
      }),
    );
  });
});

describe("activityStatsLines", () => {
  const base = {
    botTurns: 3,
    botMessages: 4,
    botCredits: 1,
    coworkerCredits: [],
    team: [],
  };

  it("speaks to the owner about their own work", () => {
    const lines = activityStatsLines(
      {
        ...base,
        own: { created: 1, completed: 1, failed: 0, viaBot: 1 },
        ownerMessages: 2,
      },
      "This week",
      "Jarvis",
    );
    expect(lines).toContain(
      "- Chat: you sent 2 messages; Jarvis ran 3 turns and posted 4 messages",
    );
    expect(lines.some((line) => line.startsWith("- Your Tasks:"))).toBe(true);
  });

  it("has no owner lines for a shared bot", () => {
    const lines = activityStatsLines(
      { ...base, own: null, ownerMessages: null },
      "This week",
      "Scout",
    );
    expect(lines).toContain("- Chat: Scout ran 3 turns and posted 4 messages");
    expect(lines.join("\n")).not.toMatch(/Your Tasks|you sent/);
  });
});
