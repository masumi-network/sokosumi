import { createPrismaClient } from "@sokosumi/database/client";
import { Pool } from "pg";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { expectCoreLog } from "@/test/core-log";

const accountAccess = vi.hoisted(() => vi.fn());
vi.mock("./soko-bot-github.service", () => ({
  githubBotAccess: accountAccess,
}));

const { db, startTurnMock } = vi.hoisted(() => {
  const mockedDb = {
    $transaction: vi.fn(async (fn: (tx: typeof mockedDb) => Promise<unknown>) =>
      fn(mockedDb),
    ),
    $executeRaw: vi.fn(async () => 1),
    projectImageJob: { findUnique: vi.fn(), findFirst: vi.fn() },
    sokoBotTurn: {
      findUnique: vi.fn(),
      findUniqueOrThrow: vi.fn(),
      findFirst: vi.fn(),
      findMany: vi.fn(),
    },
    sokoBotRuntimeEvent: {
      findFirst: vi.fn(),
      create: vi.fn(),
    },
    chatRoomMessage: { findMany: vi.fn(), findFirst: vi.fn() },
    chatRoomMention: { findMany: vi.fn() },
    chatRoomSokoBotMember: { findUnique: vi.fn() },
    sokoBotIntegration: { findUnique: vi.fn() },
    sokoBotSchedule: { findMany: vi.fn(), findFirst: vi.fn() },
    sokoBotWatch: {
      findFirst: vi.fn(),
      count: vi.fn(),
      create: vi.fn(),
      findMany: vi.fn(),
      updateMany: vi.fn(),
      update: vi.fn(),
    },
  };
  return {
    db: mockedDb,
    startTurnMock: vi.fn(),
  };
});

// PostgreSQL's clock is the test clock here.
vi.mock("@/lib/db/database-now", () => ({
  databaseNow: async () => new Date(),
}));
vi.mock("@/lib/db/prisma", () => ({ default: db }));
vi.mock("@vercel/functions", () => ({ waitUntil: vi.fn() }));
vi.mock("@/services/soko-bot-control-plane.service", () => {
  class SokoBotBusyError extends Error {}
  return {
    SokoBotBusyError,
    sokoBotControlPlane: {
      startTurn: startTurnMock,
      reconcileTurn: vi.fn(async () => undefined),
    },
  };
});
vi.mock("@/services/soko-bot-runtime.service", () => ({
  SokoBotRuntimeValidationError: class extends Error {},
}));

import {
  followUpCapabilities,
  followUpConnectedApp,
  followUpMessage,
  registerWatch,
  syncSokoBotWatches,
  watchOutcome,
} from "./soko-bot-watches.service";

const NOW = new Date("2026-11-01T10:00:00.000Z");

const authorized = (overrides: Record<string, unknown> = {}) =>
  ({
    turn: {
      id: "turn-1",
      sokoBotId: "bot-1",
      workspaceId: "ws-1",
      actingUserId: "user-1",
      requestedByUserId: "user-1",
      eveSessionId: null,
      versionId: "v31",
      source: "CHAT",
      chainDepth: 0,
    },
    reader: { sharedScope: null },
    ...overrides,
  }) as never;

const studio = {
  kind: "studio_job",
  targetId: "job-1",
  projectId: "project-1",
  sokoBotId: "bot-1",
  createdAt: NOW,
};

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
  db.$transaction.mockImplementation(
    async (fn: (tx: typeof db) => Promise<unknown>) => fn(db),
  );
  db.$executeRaw.mockResolvedValue(1);
  db.sokoBotRuntimeEvent.findFirst.mockResolvedValue(null);
  db.sokoBotTurn.findUniqueOrThrow.mockResolvedValue({
    parentTurnId: null,
    askedByUserId: null,
    chainDepth: 0,
  });
  db.sokoBotWatch.count.mockResolvedValue(0);
  db.chatRoomMessage.findFirst.mockResolvedValue(null);
  db.chatRoomMention.findMany.mockResolvedValue([]);
  db.projectImageJob.findFirst.mockResolvedValue({ id: "job-1" });
  db.sokoBotWatch.create.mockImplementation(async ({ data }) => ({
    id: "watch-1",
    expiresAt: data.expiresAt,
  }));
});

describe("watchOutcome", () => {
  it("waits while an image is being made, and says how to read it once ready", async () => {
    db.projectImageJob.findUnique.mockResolvedValueOnce({
      status: "RUNNING",
      kind: "GENERATE",
    });
    expect(await watchOutcome(studio)).toBeNull();
    db.projectImageJob.findUnique.mockResolvedValueOnce({
      status: "SUCCEEDED",
      kind: "GENERATE",
    });
    expect(await watchOutcome(studio)).toContain(
      "Call get_image with jobId job-1 and projectId project-1",
    );
    db.projectImageJob.findUnique.mockResolvedValueOnce({
      status: "FAILED",
      kind: "TEXT_TO_VIDEO",
    });
    expect(await watchOutcome(studio)).toContain("ended FAILED");
  });

  it("hands over a finished background run's report", async () => {
    const run = { ...studio, kind: "background_run", targetId: "run-1" };
    db.sokoBotTurn.findUnique.mockResolvedValueOnce({ status: "RUNNING" });
    expect(await watchOutcome(run)).toBeNull();
    db.sokoBotTurn.findUnique.mockResolvedValueOnce({
      status: "COMPLETED",
      finalAnswer: "Built the CRM table.",
      backgroundTitle: "CRM",
    });
    expect(await watchOutcome(run)).toBe(
      'The background run "CRM" ended COMPLETED. Its report: Built the CRM table.',
    );
  });

  const chat = { ...studio, kind: "chat_reply", targetId: "room-1" };
  const from = (name: string, content: string, extra = {}) => ({
    content,
    metadata: {},
    createdAt: new Date(NOW.getTime() - 5 * 60_000),
    senderUserId: null,
    senderUser: null,
    senderCoworker: { name },
    senderSokoBot: null,
    ...extra,
  });

  it("counts only replies from others since the bot's question", async () => {
    const asked = new Date(NOW.getTime() - 30_000);
    db.chatRoomMessage.findFirst.mockResolvedValue({ createdAt: asked });
    db.chatRoomMessage.findMany.mockResolvedValueOnce([]);
    expect(await watchOutcome(chat)).toBeNull();
    expect(db.chatRoomMessage.findMany.mock.calls[0][0].where).toMatchObject({
      roomId: "room-1",
      createdAt: { gt: asked },
      OR: [{ senderSokoBotId: null }, { senderSokoBotId: { not: "bot-1" } }],
    });
    db.chatRoomMessage.findMany.mockResolvedValueOnce([
      from("Mira", "Yes, about 200 credits."),
    ]);
    const outcome = await watchOutcome(chat);
    expect(outcome).toContain("- Mira: Yes, about 200 credits.");
    expect(outcome).toContain("nothing was cut");
  });

  it("waits until everyone it mentioned has finished, not their first message", async () => {
    db.chatRoomMention.findMany.mockResolvedValue([
      {
        status: "responded",
        error: null,
        coworker: null,
        sokoBot: { name: "Juno" },
      },
      {
        status: "sent",
        error: null,
        coworker: { name: "Mira" },
        sokoBot: null,
      },
    ]);
    db.chatRoomMessage.findMany.mockResolvedValue([
      from("Juno", "Hannah is on the pricing research."),
    ]);
    expect(await watchOutcome(chat)).toBeNull();

    db.chatRoomMention.findMany.mockResolvedValue([
      {
        status: "responded",
        error: null,
        coworker: null,
        sokoBot: { name: "Juno" },
      },
      {
        status: "failed",
        error: "Coworker returned an empty response",
        coworker: { name: "Mira" },
        sokoBot: null,
      },
    ]);
    const outcome = await watchOutcome(chat);
    expect(outcome).toContain("- Juno: Hannah is on the pricing research.");
    expect(outcome).toContain(
      "Mira did not answer (Coworker returned an empty response).",
    );
  });

  it("ends at once when nobody it asked could answer", async () => {
    db.chatRoomMention.findMany.mockResolvedValue([
      {
        status: "failed",
        error: null,
        coworker: { name: "Mira" },
        sokoBot: null,
      },
    ]);
    db.chatRoomMessage.findMany.mockResolvedValue([]);
    const outcome = await watchOutcome(chat);
    expect(outcome).toContain("No answer in the chat");
    expect(outcome).toContain("Mira did not answer.");
  });

  it("lets a person finish typing: their answer counts after a pause", async () => {
    const hannah = (content: string, secondsAgo: number) =>
      from("", content, {
        senderUserId: "hannah",
        senderUser: { name: "Hannah" },
        senderCoworker: null,
        createdAt: new Date(NOW.getTime() - secondsAgo * 1_000),
      });
    db.chatRoomMessage.findMany.mockResolvedValue([
      hannah("Two of the five are done.", 40),
      hannah("The rest by Thursday afternoon.", 10),
    ]);
    expect(await watchOutcome(chat)).toBeNull();
    db.chatRoomMessage.findMany.mockResolvedValue([
      hannah("Two of the five are done.", 150),
      hannah("The rest by Thursday afternoon.", 120),
    ]);
    const outcome = await watchOutcome(chat);
    expect(outcome).toContain("- Hannah: Two of the five are done.");
    expect(outcome).toContain("- Hannah: The rest by Thursday afternoon.");
  });

  it("hands over a long reply whole, and says plainly when even that was cut", async () => {
    // A 6,000-character comparison lost its bottom line at 4,000.
    const long = `${"Six marketplaces compared. ".repeat(230)}Bottom line: a DACH pilot in March 2027.`;
    expect(long.length).toBeGreaterThan(6_000);
    db.chatRoomMessage.findMany.mockResolvedValueOnce([from("Mira", long)]);
    const whole = await watchOutcome(chat);
    expect(whole).toContain("Bottom line: a DACH pilot in March 2027.");
    expect(whole).toContain("nothing was cut");

    db.chatRoomMessage.findMany.mockResolvedValueOnce([
      from("Mira", "a".repeat(30_000)),
    ]);
    const cut = await watchOutcome(chat);
    expect(cut).toContain("[cut here: 24,000 of 30,000 characters shown]");
    expect(cut).toContain("Not all of it fit");
  });

  it("waits while a Coworker's reply is still being written", async () => {
    db.chatRoomMessage.findMany.mockResolvedValueOnce([
      from("Mira", "Yes, abo", { metadata: { streaming: true } }),
    ]);
    expect(await watchOutcome(chat)).toBeNull();
    // An empty placeholder is never read at all.
    expect(db.chatRoomMessage.findMany.mock.calls[0][0].where).toMatchObject({
      content: { not: "" },
    });

    db.chatRoomMessage.findMany.mockResolvedValueOnce([
      from("Mira", "Yes, about 200 credits."),
    ]);
    expect(await watchOutcome(chat)).toContain(
      "- Mira: Yes, about 200 credits.",
    );
  });
});

describe("followUpMessage", () => {
  it("carries the result and the plan, and says not to ask again", () => {
    const text = followUpMessage({
      then: "post it in #Sokosumi",
      outcome: "The image is ready.",
      timedOut: false,
    });
    expect(text).toContain("The image is ready.");
    expect(text).toContain("Your plan: post it in #Sokosumi");
    expect(text).toContain("do not ask again");
    expect(text).toContain("DONE:");
  });

  it("asks the follow-up of an SEO check for the answer itself, not a note that it is covered", () => {
    const text = followUpMessage({
      then: "Tell the owner where the site ranks.",
      outcome: '- "nft minting platform" (mobile, US): not in the top 19.',
      timedOut: false,
      kind: "seo_check",
    });
    expect(text).toContain("not in the top 19");
    expect(text).toContain("Write the answer itself");
    expect(text).toContain("you post nothing yourself");
    expect(text).toContain("in the language they asked in");
    expect(text).toContain("start no new check now");
    expect(text).not.toContain("say in one or two sentences what you did");
  });
});

describe("followUpCapabilities", () => {
  const asked = [
    "read_seo",
    "save_seo_suggestions",
    "post_chat",
    "list_chats",
    "read_chat",
    "check_search_rankings",
    "start_background_run",
    "not_a_tool",
  ];

  it("gives an SEO check's follow-up no chat tools and no new check", () => {
    expect(followUpCapabilities("seo_check", asked)).toEqual([
      "read_seo",
      "save_seo_suggestions",
    ]);
  });

  it("keeps the asking turn's tools for every other follow-up, without run management", () => {
    expect(followUpCapabilities("studio_job", asked)).toEqual([
      "read_seo",
      "save_seo_suggestions",
      "post_chat",
      "list_chats",
      "read_chat",
      "check_search_rankings",
    ]);
  });
});

describe("registerWatch", () => {
  const input = {
    kind: "studio_job" as const,
    id: "job-1",
    projectId: "project-1",
    then: "post it in #Sokosumi",
  };

  const queued = () =>
    db.projectImageJob.findUnique.mockResolvedValue({
      status: "QUEUED",
      kind: "GENERATE",
    });

  it("waits an hour by default and belongs to the turn that asked", async () => {
    queued();
    const result = await registerWatch(authorized(), input);
    expect(result).toMatchObject({ waiting: true, watchId: "watch-1" });
    expect(db.sokoBotWatch.create.mock.calls[0][0].data).toMatchObject({
      turnId: "turn-1",
      kind: "studio_job",
      targetId: "job-1",
      then: "post it in #Sokosumi",
      expiresAt: new Date("2026-11-01T11:00:00.000Z"),
    });
  });

  it("says at once when it is already done, instead of waiting", async () => {
    db.projectImageJob.findUnique.mockResolvedValue({
      status: "SUCCEEDED",
      kind: "GENERATE",
    });
    const result = await registerWatch(authorized(), input);
    expect(result).toMatchObject({ waiting: false });
    expect(db.sokoBotWatch.create).not.toHaveBeenCalled();
  });

  it("works for a teammate's request and a shared bot too", async () => {
    queued();
    await expect(
      registerWatch(authorized({ reader: { sharedScope: {} } }), input),
    ).resolves.toMatchObject({ waiting: true });
  });

  it("lets a follow-up wait again, for the turn the owner asked in", async () => {
    db.sokoBotTurn.findUniqueOrThrow.mockResolvedValueOnce({
      parentTurnId: "turn-0",
      askedByUserId: null,
      chainDepth: 0,
    });
    db.sokoBotWatch.findFirst.mockResolvedValueOnce({ turnId: "turn-0" });
    db.chatRoomSokoBotMember.findUnique.mockResolvedValueOnce({ id: "m" });
    await registerWatch(authorized(), {
      kind: "chat_reply",
      id: "room-1",
      then: "summarise the answers",
    });
    expect(db.sokoBotWatch.create.mock.calls[0][0].data.turnId).toBe("turn-0");
  });

  it("lets a background run wait, for the turn that started it", async () => {
    queued();
    db.sokoBotTurn.findUniqueOrThrow.mockResolvedValueOnce({
      parentTurnId: "turn-0",
    });
    db.sokoBotWatch.findFirst.mockResolvedValueOnce(null);
    await registerWatch(authorized(), input);
    expect(db.sokoBotWatch.create.mock.calls[0][0].data.turnId).toBe("turn-0");
  });

  it("needs the Project of a Studio job and a room the bot is in", async () => {
    await expect(
      registerWatch(authorized(), { ...input, projectId: undefined }),
    ).rejects.toThrow("projectId is required");
    db.chatRoomSokoBotMember.findUnique.mockResolvedValueOnce(null);
    await expect(
      registerWatch(authorized(), {
        kind: "chat_reply",
        id: "room-x",
        then: "x",
      }),
    ).rejects.toThrow("not in that chat room");
  });
});

describe("syncSokoBotWatches", () => {
  const waiting = (overrides: Record<string, unknown> = {}) => ({
    id: "watch-1",
    kind: "studio_job",
    targetId: "job-1",
    projectId: "project-1",
    sokoBotId: "bot-1",
    createdAt: new Date("2026-11-01T09:55:00.000Z"),
    expiresAt: new Date("2026-11-01T10:55:00.000Z"),
    then: "post it in #Sokosumi, room room-9",
    turn: {
      id: "turn-1",
      network: "mainnet",
      preprodGeneration: null,
      requestedByUserId: "user-1",
      askedByUserId: null,
      chainDepth: 0,
      workspaceId: "ws-1",
      source: "CHAT",
      versionId: "v31",
      capabilityNames: ["post_chat", "get_image", "start_background_run"],
      destinationRoomId: "dm-1",
    },
    ...overrides,
  });
  const sync = () => syncSokoBotWatches({ shouldContinue: () => true });

  beforeEach(() => {
    db.sokoBotWatch.updateMany.mockResolvedValue({ count: 1 });
    startTurnMock.mockResolvedValue({ turnId: "follow-1", status: "QUEUED" });
  });

  it("starts the plan as a run of the asking turn, with its tools, posting where it was asked", async () => {
    db.sokoBotWatch.findMany.mockResolvedValue([waiting()]);
    db.projectImageJob.findUnique.mockResolvedValue({
      status: "SUCCEEDED",
      kind: "GENERATE",
    });
    expect(await sync()).toMatchObject({ fired: 1 });
    const start = startTurnMock.mock.calls[0][0];
    expect(start).toMatchObject({
      clientTurnId: "watch:watch-1",
      source: "CHAT",
      sokoBotId: "bot-1",
      background: { parentTurnId: "turn-1", destinationRoomId: "dm-1" },
    });
    expect(start.presetRoute.capabilities).toEqual(["post_chat", "get_image"]);
    expect(start.message).toContain(
      "Your plan: post it in #Sokosumi, room room-9",
    );
    expect(db.sokoBotWatch.update).toHaveBeenCalledWith({
      where: { id: "watch-1" },
      data: { firedTurnId: "follow-1" },
    });
  });

  it("runs a teammate's follow-up for that teammate, not the owner", async () => {
    db.sokoBotWatch.findMany.mockResolvedValue([
      waiting({
        turn: {
          ...waiting().turn,
          askedByUserId: "teammate-1",
          destinationRoomId: "channel-1",
        },
      }),
    ]);
    db.projectImageJob.findUnique.mockResolvedValue({
      status: "SUCCEEDED",
      kind: "GENERATE",
    });
    await sync();
    const start = startTurnMock.mock.calls[0][0];
    expect(start.chat).toEqual({
      askedByUserId: "teammate-1",
      askedByBot: false,
      chainDepth: 0,
    });
    expect(start.background.destinationRoomId).toBe("channel-1");
  });

  it("keeps waiting while the image is being made", async () => {
    db.sokoBotWatch.findMany.mockResolvedValue([waiting()]);
    db.projectImageJob.findUnique.mockResolvedValue({
      status: "RUNNING",
      kind: "GENERATE",
    });
    expect(await sync()).toMatchObject({ checked: 1, fired: 0 });
    expect(startTurnMock).not.toHaveBeenCalled();
  });

  it("runs the plan with what there is once time is up", async () => {
    vi.setSystemTime(new Date("2026-11-01T11:00:00.000Z"));
    db.sokoBotWatch.findMany.mockResolvedValue([waiting()]);
    db.projectImageJob.findUnique.mockResolvedValue({
      status: "RUNNING",
      kind: "GENERATE",
    });
    expect(await sync()).toMatchObject({ fired: 1 });
    expect(startTurnMock.mock.calls[0][0].message).toContain(
      "did not finish in time",
    );
  });

  it("hands over what was said so far when a chat wait runs out mid-answer", async () => {
    vi.setSystemTime(new Date("2026-11-01T11:00:00.000Z"));
    db.sokoBotWatch.findMany.mockResolvedValue([
      waiting({ kind: "chat_reply", targetId: "room-1" }),
    ]);
    db.chatRoomMention.findMany.mockResolvedValue([
      {
        status: "sent",
        error: null,
        coworker: { name: "Mira" },
        sokoBot: null,
      },
    ]);
    db.chatRoomMessage.findMany.mockResolvedValue([
      {
        content: "First half of the list.",
        metadata: {},
        createdAt: new Date("2026-11-01T10:30:00.000Z"),
        senderUserId: null,
        senderUser: null,
        senderCoworker: { name: "Alex's bot" },
        senderSokoBot: null,
      },
    ]);
    expect(await sync()).toMatchObject({ fired: 1 });
    const message = startTurnMock.mock.calls[0][0].message;
    expect(message).toContain("did not finish in time");
    expect(message).toContain("First half of the list.");
    expect(message).toContain("Mira is still answering.");
  });

  it("starts nothing when another tick already claimed it", async () => {
    db.sokoBotWatch.findMany.mockResolvedValue([waiting()]);
    db.projectImageJob.findUnique.mockResolvedValue({
      status: "SUCCEEDED",
      kind: "GENERATE",
    });
    db.sokoBotWatch.updateMany.mockResolvedValue({ count: 0 });
    await sync();
    expect(startTurnMock).not.toHaveBeenCalled();
  });

  it("puts it back for the next tick when the bot is busy", async () => {
    const { SokoBotBusyError } = await import(
      "@/services/soko-bot-control-plane.service"
    );
    db.sokoBotWatch.findMany.mockResolvedValue([waiting()]);
    db.projectImageJob.findUnique.mockResolvedValue({
      status: "SUCCEEDED",
      kind: "GENERATE",
    });
    startTurnMock.mockRejectedValueOnce(new SokoBotBusyError("busy"));
    expect(await sync()).toMatchObject({ deferred: 1 });
    expect(db.sokoBotWatch.update).toHaveBeenCalledWith({
      where: { id: "watch-1" },
      data: { status: "WAITING", firedAt: null, outcome: null },
    });
  });

  it("puts it back for the next tick when the daily credit limit is used up", async () => {
    const { SokoBotBillingAccessError } = await import(
      "@/services/soko-bot-billing.service"
    );
    db.sokoBotWatch.findMany.mockResolvedValue([waiting()]);
    db.projectImageJob.findUnique.mockResolvedValue({
      status: "SUCCEEDED",
      kind: "GENERATE",
    });
    startTurnMock.mockRejectedValueOnce(
      new SokoBotBillingAccessError("Daily credit limit used up", "daily_cap"),
    );
    expect(await sync()).toMatchObject({ deferred: 1 });
    expect(db.sokoBotWatch.update).toHaveBeenCalledWith({
      where: { id: "watch-1" },
      data: { status: "WAITING", firedAt: null, outcome: null },
    });
  });

  describe("an app being connected", () => {
    const app = (overrides: Record<string, unknown> = {}) =>
      waiting({
        kind: "app_connected",
        targetId: "hubspot",
        projectId: null,
        then: "count the open HubSpot deals",
        ...overrides,
      });

    it("checks only that bot when asked, and fires with the app's tools", async () => {
      db.sokoBotWatch.findMany.mockResolvedValue([app()]);
      db.sokoBotIntegration.findUnique.mockResolvedValue({ status: "ACTIVE" });
      await syncSokoBotWatches({
        shouldContinue: () => true,
        sokoBotId: "bot-1",
      });
      expect(db.sokoBotWatch.findMany.mock.calls[0][0].where).toEqual({
        status: "WAITING",
        id: { notIn: expect.any(Array) },
        sokoBotId: "bot-1",
      });
      const start = startTurnMock.mock.calls[0][0];
      expect(start.presetRoute.capabilities).toEqual([
        "post_chat",
        "get_image",
        "list_integration_tools",
        "run_integration_tool",
      ]);
      expect(start.message).toContain("hubspot is connected now");
    });

    it("waits for verified GitHub access and tells the bot which operations are available", async () => {
      const github = app({ targetId: "github" });
      db.sokoBotIntegration.findUnique.mockResolvedValue({
        status: "ACTIVE",
        composioAccountId: "selected",
      });
      accountAccess
        .mockResolvedValueOnce("reconnect")
        .mockResolvedValueOnce("unavailable")
        .mockResolvedValueOnce("read_only");
      expect(await watchOutcome(github)).toBeNull();
      expect(accountAccess).toHaveBeenCalledWith(
        expect.objectContaining({ composioAccountId: "selected" }),
      );
      expect(await watchOutcome(github)).toBeNull();
      expect(await watchOutcome(github)).toContain("read_only");
    });

    it("keeps waiting until it is connected", async () => {
      db.sokoBotWatch.findMany.mockResolvedValue([app()]);
      db.sokoBotIntegration.findUnique.mockResolvedValue({ status: "PENDING" });
      expect(await sync()).toMatchObject({ fired: 0 });
    });

    it("just ends when nobody connected it in time", async () => {
      vi.setSystemTime(new Date("2026-11-01T11:00:00.000Z"));
      db.sokoBotWatch.findMany.mockResolvedValue([app()]);
      db.sokoBotIntegration.findUnique.mockResolvedValue(null);
      await sync();
      expect(startTurnMock).not.toHaveBeenCalled();
      expect(db.sokoBotWatch.updateMany).toHaveBeenCalledWith({
        where: { id: "watch-1", status: "WAITING" },
        data: { status: "EXPIRED", outcome: "never connected" },
      });
    });

    it("waits a day by default and needs a provider slug", async () => {
      db.sokoBotIntegration.findUnique.mockResolvedValue(null);
      await registerWatch(authorized(), {
        kind: "app_connected",
        id: "hubspot",
        then: "count the open deals",
      });
      expect(db.sokoBotWatch.create.mock.calls[0][0].data.expiresAt).toEqual(
        new Date("2026-11-02T10:00:00.000Z"),
      );
      await expect(
        registerWatch(authorized(), {
          kind: "app_connected",
          id: "Hub Spot",
          then: "x",
        }),
      ).rejects.toThrow("provider from find_integrations");
    });
  });

  describe("followUpConnectedApp", () => {
    beforeEach(() => {
      db.sokoBotWatch.findMany.mockResolvedValue([]);
    });

    it("follows up the answer that gave the app's link", async () => {
      db.sokoBotTurn.findMany.mockResolvedValue([
        {
          id: "turn-other",
          userMessage: "x",
          finalAnswer: "[Connect](/personal-assistant?connect=hubspot_crm)",
        },
        {
          id: "turn-1",
          userMessage: "How many open deals do I have?",
          finalAnswer: "[Connect HubSpot](/personal-assistant?connect=hubspot)",
        },
      ]);
      db.sokoBotWatch.findFirst.mockResolvedValue(null);
      await followUpConnectedApp("bot-1", "hubspot");
      expect(db.sokoBotWatch.create.mock.calls[0][0].data).toMatchObject({
        sokoBotId: "bot-1",
        turnId: "turn-1",
        kind: "app_connected",
        targetId: "hubspot",
        then: 'Finish what was asked, which needed hubspot: "How many open deals do I have?"',
      });
      expect(db.sokoBotWatch.findMany.mock.calls[0][0].where).toEqual({
        status: "WAITING",
        id: { notIn: expect.any(Array) },
        sokoBotId: "bot-1",
      });
    });

    it("uses the wait the bot set itself", async () => {
      db.sokoBotTurn.findMany.mockResolvedValue([
        {
          id: "turn-1",
          userMessage: "deals?",
          finalAnswer: "/personal-assistant?connect=hubspot",
        },
      ]);
      db.sokoBotWatch.findFirst.mockResolvedValue({ id: "watch-0" });
      await followUpConnectedApp("bot-1", "hubspot");
      expect(db.sokoBotWatch.create).not.toHaveBeenCalled();
    });

    it("does nothing new when no answer gave the link", async () => {
      db.sokoBotTurn.findMany.mockResolvedValue([]);
      await followUpConnectedApp("bot-1", "hubspot");
      expect(db.sokoBotWatch.create).not.toHaveBeenCalled();
    });
  });

  describe("OwnerAuthority persistence and legacy resume", () => {
    it("persists OwnerAuthority on registerWatch without clamping to watch.expiresAt", async () => {
      db.projectImageJob.findUnique.mockResolvedValue({
        status: "QUEUED",
        kind: "GENERATE",
      });
      await registerWatch(authorized(), {
        kind: "studio_job",
        id: "job-1",
        projectId: "project-1",
        then: "post it in #Sokosumi",
      });
      const createdData = db.sokoBotWatch.create.mock.calls[0][0].data;
      expect(createdData.authority).toMatchObject({
        version: 1,
        grantId: "turn-1",
        origin: "owner_chat",
        sokoBotId: "bot-1",
        workspaceId: "ws-1",
        ownerUserId: "user-1",
        targetScope: { kind: "project", projectId: "project-1" },
        scope: "owner_writes",
      });
      expect(createdData.authority.expiresAt).toBeUndefined();
    });

    it("resumes legacy authority=null watches and clamps expired persisted watch authority to read-only", async () => {
      db.projectImageJob.findUnique.mockResolvedValue({
        status: "SUCCEEDED",
        kind: "GENERATE",
      });
      // Legacy pre-migration row (`authority: null`) resumes with its owner chat tools.
      db.sokoBotWatch.findMany.mockResolvedValueOnce([
        waiting({ authority: null }),
      ]);
      await sync();
      expect(startTurnMock.mock.calls[0][0].presetRoute.capabilities).toEqual([
        "post_chat",
        "get_image",
      ]);

      // Persisted expired OwnerAuthority degrades to read-only (drops post_chat).
      db.sokoBotWatch.findMany.mockResolvedValueOnce([
        waiting({
          authority: {
            version: 1,
            grantId: "turn-1",
            origin: "owner_chat",
            sokoBotId: "bot-1",
            workspaceId: "ws-1",
            ownerUserId: "user-1",
            rootTurnId: "turn-1",
            targetScope: { kind: "project", projectId: "project-1" },
            scope: "owner_writes",
            socialMode: "full",
            stopRule: { mode: "never" },
            expiresAt: "2026-10-01T00:00:00.000Z",
          },
        }),
      ]);
      await sync();
      expect(startTurnMock.mock.calls[1][0].presetRoute.capabilities).toEqual([
        "get_image",
      ]);
    });

    it("preserves capabilities on Project Cuso watches even when watch.projectId is null and rejects mismatched projectId", async () => {
      db.sokoBotTurn.findUnique.mockResolvedValue({
        status: "COMPLETED",
        finalAnswer: "Draft ready.",
        backgroundTitle: "Research",
      });
      const cusoWatchAuthority = {
        version: 1,
        grantId: "turn-cmo",
        origin: "owner_chat",
        sokoBotId: "bot-1",
        workspaceId: "ws-1",
        ownerUserId: "user-1",
        rootTurnId: "turn-cmo",
        targetScope: { kind: "project", projectId: "project-cmo" },
        scope: "owner_writes",
        socialMode: "full",
        stopRule: { mode: "never" },
      };
      const baseWait = waiting({
        kind: "background_run",
        targetId: "run-1",
        projectId: null,
        authority: cusoWatchAuthority,
      });
      db.sokoBotWatch.findMany.mockResolvedValueOnce([
        {
          ...baseWait,
          turn: {
            ...baseWait.turn,
            versionId: "cmo-v24",
            sokoBot: { userId: null, projectId: "project-cmo" },
          },
        },
      ]);
      await sync();
      expect(startTurnMock.mock.calls[0][0].presetRoute.capabilities).toEqual([
        "post_chat",
        "get_image",
      ]);

      // Mismatched explicit watch.projectId fails closed with zero tools.
      db.sokoBotWatch.findMany.mockResolvedValueOnce([
        {
          ...baseWait,
          id: "watch-mismatch",
          projectId: "project-other",
          turn: {
            ...baseWait.turn,
            versionId: "cmo-v24",
            sokoBot: { userId: null, projectId: "project-cmo" },
          },
        },
      ]);
      await sync();
      expect(startTurnMock.mock.calls[1][0].presetRoute.capabilities).toEqual(
        [],
      );
    });

    it("degrades watch wake capabilities to read-only when its bound schedule is disabled/deleted or rootTurnId is cancelled while keeping spent one-time schedules live", async () => {
      const SCHED_ID = "01960000-0000-7000-8000-000000000701";
      const ROOT_ID = "01960000-0000-7000-8000-000000000702";
      db.projectImageJob.findUnique.mockResolvedValue({
        status: "COMPLETED",
        outputUrl: "https://example.com/out.png",
        prompt: "Hero image",
      });
      const schedWatchAuthority = {
        version: 1,
        grantId: "sched-watch-grant",
        origin: "owner_chat",
        sokoBotId: "bot-1",
        workspaceId: "ws-1",
        ownerUserId: "user-1",
        rootTurnId: ROOT_ID,
        scheduleId: SCHED_ID,
        targetScope: { kind: "project", projectId: "project-1" },
        scope: "owner_writes",
        socialMode: "schedule_posts",
        stopRule: { mode: "never" },
      };
      const makeScheduleWatch = (id: string) => ({
        ...waiting({ id, authority: schedWatchAuthority }),
        turn: {
          ...waiting().turn,
          source: "SCHEDULE",
        },
      });

      // 1. Enabled schedule + live root -> retains post_chat and get_image.
      db.sokoBotWatch.findMany.mockResolvedValueOnce([
        makeScheduleWatch("watch-live"),
      ]);
      db.sokoBotSchedule.findMany.mockResolvedValueOnce([
        {
          id: SCHED_ID,
          sokoBotId: "bot-1",
          enabled: true,
          runOnce: false,
          lastRunAt: null,
        },
      ]);
      db.sokoBotTurn.findMany.mockResolvedValueOnce([]);
      await sync();
      expect(startTurnMock.mock.calls[0][0].presetRoute.capabilities).toEqual([
        "post_chat",
        "get_image",
      ]);

      // 2. Disabled recurring schedule -> degrades to read-only (drops post_chat).
      db.sokoBotWatch.findMany.mockResolvedValueOnce([
        makeScheduleWatch("watch-paused"),
      ]);
      db.sokoBotSchedule.findMany.mockResolvedValueOnce([
        {
          id: SCHED_ID,
          sokoBotId: "bot-1",
          enabled: false,
          runOnce: false,
          lastRunAt: NOW,
        },
      ]);
      db.sokoBotTurn.findMany.mockResolvedValueOnce([]);
      await sync();
      expect(startTurnMock.mock.calls[1][0].presetRoute.capabilities).toEqual([
        "get_image",
      ]);

      // 3. Deleted schedule (empty rows) -> degrades to read-only.
      db.sokoBotWatch.findMany.mockResolvedValueOnce([
        makeScheduleWatch("watch-deleted"),
      ]);
      db.sokoBotSchedule.findMany.mockResolvedValueOnce([]);
      db.sokoBotTurn.findMany.mockResolvedValueOnce([]);
      await sync();
      expect(startTurnMock.mock.calls[2][0].presetRoute.capabilities).toEqual([
        "get_image",
      ]);

      // 4. Cancelled rootTurnId -> degrades to read-only even when schedule is enabled.
      db.sokoBotWatch.findMany.mockResolvedValueOnce([
        makeScheduleWatch("watch-cancelled-root"),
      ]);
      db.sokoBotSchedule.findMany.mockResolvedValueOnce([
        {
          id: SCHED_ID,
          sokoBotId: "bot-1",
          enabled: true,
          runOnce: false,
          lastRunAt: null,
        },
      ]);
      db.sokoBotTurn.findMany.mockResolvedValueOnce([
        { id: ROOT_ID, sokoBotId: "bot-1" },
      ]);
      await sync();
      expect(startTurnMock.mock.calls[3][0].presetRoute.capabilities).toEqual([
        "get_image",
      ]);

      // 5. Spent one-time schedule (`runOnce: true, lastRunAt: NOW`) stays live.
      db.sokoBotWatch.findMany.mockResolvedValueOnce([
        makeScheduleWatch("watch-spent-once"),
      ]);
      db.sokoBotSchedule.findMany.mockResolvedValueOnce([
        {
          id: SCHED_ID,
          sokoBotId: "bot-1",
          enabled: false,
          runOnce: true,
          lastRunAt: NOW,
        },
      ]);
      db.sokoBotTurn.findMany.mockResolvedValueOnce([]);
      await sync();
      expect(startTurnMock.mock.calls[4][0].presetRoute.capabilities).toEqual([
        "post_chat",
        "get_image",
      ]);
    });

    it("records a legacy owner-chat watch with a mismatched Project as FAILED without granting access and continues syncing later watches", async () => {
      expectCoreLog("error", "Could not start a Soko Bot follow-up");
      db.projectImageJob.findUnique.mockResolvedValue({
        status: "SUCCEEDED",
        kind: "GENERATE",
      });
      const mismatchedLegacyWatch = waiting({
        id: "watch-legacy-mismatch",
        authority: null,
        projectId: "project-saved",
        turn: {
          ...waiting().turn,
          source: "CHAT",
          sokoBot: { userId: "user-1", projectId: "project-current" },
        },
      });
      const healthyWatch = waiting({
        id: "watch-later-ok",
        authority: null,
        projectId: "project-1",
        turn: {
          ...waiting().turn,
          id: "turn-2",
          source: "CHAT",
          sokoBot: { userId: "user-1", projectId: "project-1" },
        },
      });
      db.sokoBotTurn.findMany.mockResolvedValue([]);
      db.sokoBotWatch.findMany.mockResolvedValueOnce([
        mismatchedLegacyWatch,
        healthyWatch,
      ]);

      const result = await sync();

      expect(result).toEqual({
        checked: 2,
        fired: 1,
        deferred: 0,
        failed: 1,
      });
      expect(db.sokoBotWatch.update).toHaveBeenCalledWith({
        where: { id: "watch-legacy-mismatch" },
        data: {
          status: "FAILED",
          outcome: expect.stringContaining("could not start:"),
        },
      });
      expect(startTurnMock).toHaveBeenCalledTimes(1);
      expect(startTurnMock.mock.calls[0][0].clientTurnId).toBe(
        "watch:watch-later-ok",
      );
      expect(db.sokoBotWatch.update).toHaveBeenCalledWith({
        where: { id: "watch-later-ok" },
        data: { firedTurnId: "follow-1" },
      });
    });

    it("defers ready watches as WAITING when isOwnerAuthorityRevoked hits a transient Prisma P2024 pool timeout and fires them on the recovery tick", async () => {
      db.projectImageJob.findUnique.mockResolvedValue({
        status: "SUCCEEDED",
        kind: "GENERATE",
      });

      const ROOT_TURN_1 = "01960000-0000-7000-8000-000000000801";
      const ROOT_TURN_2 = "01960000-0000-7000-8000-000000000802";
      const store = new Map<
        string,
        ReturnType<typeof waiting> & {
          status: "WAITING" | "FIRED" | "FAILED" | "EXPIRED";
          firedAt: Date | null;
          outcome: string | null;
          firedTurnId: string | null;
        }
      >([
        [
          "watch-pool-1",
          {
            ...waiting({
              id: "watch-pool-1",
              authority: null,
              projectId: "project-1",
              turn: {
                ...waiting().turn,
                id: ROOT_TURN_1,
                source: "CHAT",
                sokoBot: { userId: "user-1", projectId: "project-1" },
              },
            }),
            status: "WAITING",
            firedAt: null,
            outcome: null,
            firedTurnId: null,
          },
        ],
        [
          "watch-pool-2",
          {
            ...waiting({
              id: "watch-pool-2",
              authority: null,
              projectId: "project-1",
              turn: {
                ...waiting().turn,
                id: ROOT_TURN_2,
                source: "CHAT",
                sokoBot: { userId: "user-1", projectId: "project-1" },
              },
            }),
            status: "WAITING",
            firedAt: null,
            outcome: null,
            firedTurnId: null,
          },
        ],
      ]);

      db.sokoBotWatch.findMany.mockImplementation(
        async (args?: { where?: { status?: string } }) =>
          [...store.values()].filter(
            (row) => !args?.where?.status || row.status === args.where.status,
          ),
      );
      db.sokoBotWatch.updateMany.mockImplementation(
        async (args: {
          where: { id: string; status: string };
          data: {
            status: "FIRED" | "EXPIRED";
            firedAt?: Date;
            outcome?: string;
          };
        }) => {
          const row = store.get(args.where.id);
          if (!row || row.status !== args.where.status) return { count: 0 };
          row.status = args.data.status ?? row.status;
          row.firedAt = args.data.firedAt ?? row.firedAt;
          row.outcome = args.data.outcome ?? row.outcome;
          return { count: 1 };
        },
      );
      db.sokoBotWatch.update.mockImplementation(
        async (args: {
          where: { id: string };
          data: Partial<{
            status: "WAITING" | "FIRED" | "FAILED" | "EXPIRED";
            firedAt: Date | null;
            outcome: string | null;
            firedTurnId: string | null;
          }>;
        }) => {
          const row = store.get(args.where.id);
          if (row) Object.assign(row, args.data);
          return row;
        },
      );

      // Tick 1: simulate a temporary Prisma P2024 connection-pool timeout during
      // `isOwnerAuthorityRevoked` (`sokoBotTurn.findMany`).
      const poolTimeout = Object.assign(
        new Error(
          "Timed out fetching a new connection from the connection pool.",
        ),
        { name: "PrismaClientKnownRequestError", code: "P2024" },
      );
      db.sokoBotTurn.findMany.mockRejectedValue(poolTimeout);

      const outageTick = await sync();

      expect(outageTick).toEqual({
        checked: 2,
        fired: 0,
        deferred: 2,
        failed: 0,
      });
      expect(db.sokoBotTurn.findMany).toHaveBeenCalledTimes(2);
      expect(startTurnMock).not.toHaveBeenCalled();
      expect(store.get("watch-pool-1")?.status).toBe("WAITING");
      expect(store.get("watch-pool-2")?.status).toBe("WAITING");
      // Only the checked stamp was written, never a status.
      expect(db.sokoBotWatch.updateMany).not.toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ status: expect.anything() }),
        }),
      );
      expect(db.sokoBotWatch.update).not.toHaveBeenCalled();

      // Tick 2: pool recovers; both WAITING watches are checked and fired.
      db.sokoBotTurn.findMany.mockResolvedValue([]);
      startTurnMock
        .mockResolvedValueOnce({ turnId: "follow-pool-1", status: "COMPLETED" })
        .mockResolvedValueOnce({
          turnId: "follow-pool-2",
          status: "COMPLETED",
        });

      const recoveryTick = await sync();

      expect(recoveryTick).toEqual({
        checked: 2,
        fired: 2,
        deferred: 0,
        failed: 0,
      });
      expect(db.sokoBotTurn.findMany).toHaveBeenCalledTimes(4);
      expect(startTurnMock).toHaveBeenCalledTimes(2);
      expect(startTurnMock.mock.calls.map((c) => c[0].clientTurnId)).toEqual([
        "watch:watch-pool-1",
        "watch:watch-pool-2",
      ]);
      expect(store.get("watch-pool-1")?.status).toBe("FIRED");
      expect(store.get("watch-pool-1")?.firedTurnId).toBe("follow-pool-1");
      expect(store.get("watch-pool-2")?.status).toBe("FIRED");
      expect(store.get("watch-pool-2")?.firedTurnId).toBe("follow-pool-2");
    });

    it.each([
      {
        label: "PostgreSQL 53300 connection limit (Prisma P2037)",
        pgError: Object.assign(new Error("sorry, too many clients already"), {
          code: "53300",
          severity: "FATAL",
        }),
        expectedPrismaCode: "P2037",
      },
      {
        label: "PostgreSQL 57014 statement timeout",
        pgError: Object.assign(
          new Error("canceling statement due to statement timeout"),
          {
            code: "57014",
            severity: "ERROR",
          },
        ),
        expectedPrismaCode: null,
      },
    ])(
      "defers ready watches as WAITING through the real PrismaPg adapter on $label and fires them on recovery",
      async ({ pgError, expectedPrismaCode }) => {
        db.projectImageJob.findUnique.mockResolvedValue({
          status: "SUCCEEDED",
          kind: "GENERATE",
        });

        const ROOT_TURN_1 = "01960000-0000-7000-8000-000000000901";
        const ROOT_TURN_2 = "01960000-0000-7000-8000-000000000902";
        const store = new Map<
          string,
          ReturnType<typeof waiting> & {
            status: "WAITING" | "FIRED" | "FAILED" | "EXPIRED";
            firedAt: Date | null;
            outcome: string | null;
            firedTurnId: string | null;
          }
        >([
          [
            "watch-adapter-1",
            {
              ...waiting({
                id: "watch-adapter-1",
                authority: null,
                projectId: "project-1",
                turn: {
                  ...waiting().turn,
                  id: ROOT_TURN_1,
                  source: "CHAT",
                  sokoBot: { userId: "user-1", projectId: "project-1" },
                },
              }),
              status: "WAITING",
              firedAt: null,
              outcome: null,
              firedTurnId: null,
            },
          ],
          [
            "watch-adapter-2",
            {
              ...waiting({
                id: "watch-adapter-2",
                authority: null,
                projectId: "project-1",
                turn: {
                  ...waiting().turn,
                  id: ROOT_TURN_2,
                  source: "CHAT",
                  sokoBot: { userId: "user-1", projectId: "project-1" },
                },
              }),
              status: "WAITING",
              firedAt: null,
              outcome: null,
              firedTurnId: null,
            },
          ],
        ]);

        db.sokoBotWatch.findMany.mockImplementation(
          async (args?: { where?: { status?: string } }) =>
            [...store.values()].filter(
              (row) => !args?.where?.status || row.status === args.where.status,
            ),
        );
        db.sokoBotWatch.updateMany.mockImplementation(
          async (args: {
            where: { id: string; status: string };
            data: {
              status: "FIRED" | "EXPIRED";
              firedAt?: Date;
              outcome?: string;
            };
          }) => {
            const row = store.get(args.where.id);
            if (!row || row.status !== args.where.status) return { count: 0 };
            row.status = args.data.status ?? row.status;
            row.firedAt = args.data.firedAt ?? row.firedAt;
            row.outcome = args.data.outcome ?? row.outcome;
            return { count: 1 };
          },
        );
        db.sokoBotWatch.update.mockImplementation(
          async (args: {
            where: { id: string };
            data: Partial<{
              status: "WAITING" | "FIRED" | "FAILED" | "EXPIRED";
              firedAt: Date | null;
              outcome: string | null;
              firedTurnId: string | null;
            }>;
          }) => {
            const row = store.get(args.where.id);
            if (row) Object.assign(row, args.data);
            return row;
          },
        );

        let failing = true;
        const fakePool = new Pool({
          connectionString: "postgresql://127.0.0.1:1/none",
        });
        const poolQuery = vi
          .spyOn(fakePool, "query")
          .mockImplementation((async () => {
            if (failing) throw pgError;
            return { rows: [], fields: [], rowCount: 0 };
          }) as never);
        vi.spyOn(fakePool, "end").mockResolvedValue(undefined);
        const adapterPrisma = createPrismaClient(fakePool);

        const observedErrors: unknown[] = [];
        db.sokoBotTurn.findMany.mockImplementation(async (args: unknown) => {
          try {
            return await adapterPrisma.sokoBotTurn.findMany(args as never);
          } catch (error) {
            observedErrors.push(error);
            throw error;
          }
        });

        const outageTick = await sync();

        expect(outageTick).toEqual({
          checked: 2,
          fired: 0,
          deferred: 2,
          failed: 0,
        });
        expect(observedErrors).toHaveLength(2);
        if (expectedPrismaCode) {
          for (const err of observedErrors) {
            expect((err as { code?: unknown }).code).toBe(expectedPrismaCode);
          }
        } else {
          for (const err of observedErrors) {
            expect(err instanceof Error ? err.message : String(err)).toContain(
              "statement timeout",
            );
          }
        }
        expect(startTurnMock).not.toHaveBeenCalled();
        expect(store.get("watch-adapter-1")?.status).toBe("WAITING");
        expect(store.get("watch-adapter-2")?.status).toBe("WAITING");
        // Only the checked stamp was written, never a status.
        expect(db.sokoBotWatch.updateMany).not.toHaveBeenCalledWith(
          expect.objectContaining({
            data: expect.objectContaining({ status: expect.anything() }),
          }),
        );
        expect(db.sokoBotWatch.update).not.toHaveBeenCalled();

        // Recovery tick: the database responds and both waiting watches fire.
        failing = false;
        startTurnMock
          .mockResolvedValueOnce({
            turnId: "follow-adapter-1",
            status: "COMPLETED",
          })
          .mockResolvedValueOnce({
            turnId: "follow-adapter-2",
            status: "COMPLETED",
          });

        const recoveryTick = await sync();

        expect(recoveryTick).toEqual({
          checked: 2,
          fired: 2,
          deferred: 0,
          failed: 0,
        });
        expect(poolQuery).toHaveBeenCalledTimes(4);
        expect(startTurnMock).toHaveBeenCalledTimes(2);
        expect(startTurnMock.mock.calls.map((c) => c[0].clientTurnId)).toEqual([
          "watch:watch-adapter-1",
          "watch:watch-adapter-2",
        ]);
        expect(store.get("watch-adapter-1")?.status).toBe("FIRED");
        expect(store.get("watch-adapter-1")?.firedTurnId).toBe(
          "follow-adapter-1",
        );
        expect(store.get("watch-adapter-2")?.status).toBe("FIRED");
        expect(store.get("watch-adapter-2")?.firedTurnId).toBe(
          "follow-adapter-2",
        );
        await adapterPrisma.$disconnect();
      },
    );
  });

  describe("serialized taint decision and watch persistence", () => {
    it("serializes advisory lock + taint check + watch insert inside one transaction for both wait_for and send_message in both race orderings", async () => {
      const { RuntimeEventLog, SokoBotTaintedActionError, WEB_TAINT_EVENT } =
        await import("@/lib/soko-bot/turn-loop");
      db.chatRoomSokoBotMember.findUnique.mockResolvedValue({ id: "mem-1" });
      db.sokoBotTurn.findFirst.mockResolvedValue({
        id: "turn-sched-1",
        sokoBotId: "bot-1",
        workspaceId: "ws-1",
        versionId: "v36",
        source: "SCHEDULE",
        status: "RUNNING",
        clientTurnId: "schedule:sched-1:2026-11-29T18:00:00.000Z",
        parentTurnId: null,
        askedByUserId: null,
        requestedByUserId: "user-1",
        chainDepth: 0,
        sokoBot: { userId: "user-1" },
      });

      const schedAuth = authorized({
        turn: {
          id: "turn-sched-1",
          sokoBotId: "bot-1",
          workspaceId: "ws-1",
          actingUserId: "user-1",
          requestedByUserId: "user-1",
          eveSessionId: null,
          versionId: "v36",
          source: "SCHEDULE",
          clientTurnId: "schedule:sched-1:2026-11-29T18:00:00.000Z",
          parentTurnId: null,
          askedByUserId: null,
          chainDepth: 0,
        },
      });

      // Simulate Postgres transaction-scoped pg_advisory_xact_lock serialization
      // on `soko-bot-runtime-event:<turnId>`.
      let taintCommitted = false;
      let lockQueue = Promise.resolve();
      const events: string[] = [];
      let onFirstLockAcquired: (() => void) | null = null;

      const runWithSimulatedAdvisoryLock = async <T>(
        fn: (tx: typeof db) => Promise<T>,
      ): Promise<T> => {
        let release!: () => void;
        const prev = lockQueue;
        lockQueue = new Promise<void>((resolve) => {
          release = resolve;
        });
        const tx: typeof db = {
          ...db,
          $executeRaw: vi.fn(async () => {
            await prev;
            const hook = onFirstLockAcquired;
            onFirstLockAcquired = null;
            hook?.();
            return 1;
          }),
          sokoBotRuntimeEvent: {
            ...db.sokoBotRuntimeEvent,
            findFirst: vi.fn(
              async (args: { where?: { type?: string } } = {}) => {
                if (
                  args.where?.type === WEB_TAINT_EVENT ||
                  args.where?.type === undefined
                ) {
                  return taintCommitted
                    ? { id: "ev-taint", startIndex: 0 }
                    : null;
                }
                return null;
              },
            ),
            create: vi.fn(async ({ data }: { data: { type: string } }) => {
              if (data.type === WEB_TAINT_EVENT) {
                taintCommitted = true;
                events.push("taint:insert");
              }
              return { id: "ev-taint" };
            }),
          },
          sokoBotWatch: {
            ...db.sokoBotWatch,
            create: vi.fn(async ({ data }: { data: { expiresAt: Date } }) => {
              events.push("watch:insert");
              return { id: "watch-serialized", expiresAt: data.expiresAt };
            }),
          },
        };
        try {
          return await fn(tx);
        } finally {
          release();
        }
      };

      // Ordering 1: watch transaction acquires the advisory lock FIRST while
      // untainted; concurrent web-taint append arrives mid-transaction and
      // blocks behind the lock until watch creation commits.
      db.$transaction.mockImplementation(runWithSimulatedAdvisoryLock);
      const log = new RuntimeEventLog("turn-sched-1", "sess-1");
      let taintSecond: Promise<void> | null = null;
      onFirstLockAcquired = () => {
        taintSecond = log.append({
          meta: { id: "ev-1", at: NOW.toISOString() },
          type: WEB_TAINT_EVENT,
          data: { source: "web_fetch" },
        } as never);
      };
      const watchRes = await registerWatch(schedAuth, {
        kind: "chat_reply",
        id: "room-1",
        then: "follow up",
      });
      expect(taintSecond).not.toBeNull();
      await taintSecond;
      expect(watchRes).toMatchObject({
        waiting: true,
        watchId: "watch-serialized",
      });
      expect(events).toEqual(["watch:insert", "taint:insert"]);

      // Ordering 2: web taint has already committed BEFORE the watch
      // transaction acquires the advisory lock -> watch registration refuses
      // inside the transaction with zero `sokoBotWatch.create`.
      events.length = 0;
      await expect(
        registerWatch(schedAuth, {
          kind: "chat_reply",
          id: "room-1",
          then: "spawn untainted follow-up",
        }),
      ).rejects.toBeInstanceOf(SokoBotTaintedActionError);
      expect(events).toEqual([]);
    });
  });
});
