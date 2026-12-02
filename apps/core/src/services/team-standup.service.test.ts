import { beforeEach, describe, expect, it, vi } from "vitest";
import { emptyRecord } from "@/lib/team-standup/standup-text";
import { expectCoreLog } from "@/test/core-log";

const {
  askSmallModel,
  collectOwnerWorkContext,
  standupClaimsUnrecordedWork,
  prismaMock,
} = vi.hoisted(() => ({
  askSmallModel: vi.fn(),
  collectOwnerWorkContext: vi.fn(),
  standupClaimsUnrecordedWork: vi.fn(),
  prismaMock: {
    workspace: { findUniqueOrThrow: vi.fn(), findFirst: vi.fn() },
    sokoBot: { findMany: vi.fn() },
    sokoBotToolCall: { findMany: vi.fn() },
    task: { findMany: vi.fn() },
    teamStandup: { findUniqueOrThrow: vi.fn(), update: vi.fn() },
    teamStandupRun: {
      create: vi.fn(),
      findFirst: vi.fn(),
      update: vi.fn(),
    },
    chatRoom: { findFirst: vi.fn(), create: vi.fn(), update: vi.fn() },
    chatRoomCoworkerMember: { upsert: vi.fn() },
    chatRoomSokoBotMember: { upsert: vi.fn() },
    chatRoomUserMember: { upsert: vi.fn() },
    chatRoomMessage: { create: vi.fn() },
    chatRoomMention: { create: vi.fn() },
    coworker: { findUniqueOrThrow: vi.fn() },
    member: { findFirst: vi.fn() },
    $transaction: vi.fn(),
  },
}));

vi.mock("@/lib/db/prisma", () => ({ default: prismaMock }));
vi.mock("@/lib/db/database-now", () => ({
  databaseNow: vi.fn(async () => new Date("2026-12-02T09:00:00.000Z")),
}));
vi.mock("@/helpers/chat-room-message-realtime", () => ({
  publishChatRoomMessageRealtimeById: vi.fn(async () => {}),
}));
vi.mock("@/helpers/chat-human-mentions", () => ({
  persistChatHumanMentions: vi.fn(async () => []),
  emitChatMessageNotifications: vi.fn(async () => {}),
}));
vi.mock("@/lib/team-standup/work-context", () => ({
  collectOwnerWorkContext: (...args: unknown[]) =>
    collectOwnerWorkContext(...args),
}));
vi.mock("@/lib/soko-bot/small-model", () => ({
  askSmallModel: (...args: unknown[]) => askSmallModel(...args),
}));
vi.mock("@/lib/soko-bot/answer-claims", () => ({
  standupClaimsUnrecordedWork: (...args: unknown[]) =>
    standupClaimsUnrecordedWork(...args),
}));
vi.mock("@/services/soko-bot-proactive.service", () => ({
  proactiveGate: vi.fn(),
}));

const {
  collectAgentRecords,
  collectStandupRecords,
  runTeamStandup,
  writeBotUpdate,
} = await import("./team-standup.service");

const robin = { userId: "8Z5tyaPc4LmMPB74hrXbi9", name: "Robin Keller" };
const record = {
  ...emptyRecord({
    kind: "sokoBot" as const,
    id: "bot",
    name: "Joseph",
    ownerName: "Robin Keller",
  }),
  counts: ["5 files saved", "1 Task created"],
  touched: ['created "Tender research"'],
  waiting: [{ task: "Q1 plan", failed: false, waitsOn: robin }],
};

function modelSays(message: string) {
  askSmallModel.mockResolvedValueOnce({ output: { message }, costUsd: 0.001 });
}

describe("a bot's stand-up update", () => {
  beforeEach(() => {
    askSmallModel.mockReset();
    standupClaimsUnrecordedWork.mockReset();
  });

  it("posts the bot's own words when they pass the claim check", async () => {
    modelSays(
      "I saved 5 files and set up the tender research.\nNext I need @8Z5tyaPc4LmMPB74hrXbi9 to answer on the Q1 plan.",
    );
    standupClaimsUnrecordedWork.mockResolvedValueOnce(false);
    const update = await writeBotUpdate(record);
    expect(update).toMatchObject({ source: "own", costUsd: 0.001 });
    expect(update.text).toContain("I saved 5 files");
    expect(update.text).not.toContain("cc @");
    const [, facts] = standupClaimsUnrecordedWork.mock.calls[0]!;
    expect(facts).toContain("did: 5 files saved");
    expect(facts).toContain("waiting: Q1 plan: waits on Robin Keller");
  });

  it("checks what it says about its person's Coworkers against their Tasks", async () => {
    modelSays(
      "Hannah finished the competitor report for Robin; CodePat is still on the app UX loop.",
    );
    standupClaimsUnrecordedWork.mockResolvedValueOnce(false);
    const update = await writeBotUpdate({
      ...record,
      counts: [],
      touched: [],
      waiting: [],
      coworkers: [
        {
          id: "h",
          name: "Hannah",
          finished: ["competitor report"],
          working: [],
        },
        { id: "c", name: "CodePat", finished: [], working: ["app UX loop"] },
      ],
    });
    expect(update.source).toBe("own");
    const [, facts] = standupClaimsUnrecordedWork.mock.calls[0]!;
    expect(facts).toEqual([
      "owner: Robin Keller",
      "Hannah finished: competitor report",
      "CodePat is still on: app UX loop",
    ]);
  });

  it("adds the mention when the bot only wrote the name", async () => {
    modelSays("I saved 5 files. Robin still has to answer on the Q1 plan.");
    standupClaimsUnrecordedWork.mockResolvedValueOnce(false);
    expect((await writeBotUpdate(record)).text).toMatch(
      /\ncc @8Z5tyaPc4LmMPB74hrXbi9$/,
    );
  });

  it.each([
    ["a number the record lacks", "I saved 7 files.", false],
    [
      "a mention of someone it does not wait on",
      "Thanks @someone-else.",
      false,
    ],
    ["a claim the check flags", "I published the launch post.", true],
    ["a claim check that failed", "I saved 5 files.", null],
  ])("posts the record instead for %s", async (_, message, claims) => {
    modelSays(message);
    standupClaimsUnrecordedWork.mockResolvedValueOnce(claims);
    const update = await writeBotUpdate(record);
    expect(update.source).toBe("record");
    expect(update.text).toBe(
      "Since the last stand-up: 5 files saved and 1 Task created.\nWaiting on @8Z5tyaPc4LmMPB74hrXbi9: Q1 plan.",
    );
  });

  it("posts the record when the model fails", async () => {
    askSmallModel.mockRejectedValueOnce(new Error("budget"));
    expectCoreLog("warn", "A Soko Bot's stand-up update fell back");
    expect((await writeBotUpdate(record)).source).toBe("record");
  });

  it("grounds owner calls, tasks, and email follow-ups plus ownerName in recorded facts and allows their times/numbers", async () => {
    modelSays(
      "Robin Keller has the 10:00 partner call with Acme on pilot rollout, wrapping up the Q4 launch deck and reviewing the onboarding checklist.\nAlso saved 1 file in the background.",
    );
    standupClaimsUnrecordedWork.mockResolvedValueOnce(false);

    const update = await writeBotUpdate({
      ...emptyRecord(record.agent),
      ownerCalls: ["10:00 Partner call with Acme on pilot rollout"],
      ownerEmails: ["following up on Q4 launch deck"],
      ownerActive: ["Review onboarding checklist"],
      ownerFinished: ["Finalize pricing sheet"],
      counts: ["1 file saved"],
    });

    expect(update.source).toBe("own");
    const [, facts] = standupClaimsUnrecordedWork.mock.calls[0]!;
    expect(facts).toEqual([
      "owner: Robin Keller",
      "call today: 10:00 Partner call with Acme on pilot rollout",
      "owner finished: Finalize pricing sheet",
      "owner working on: Review onboarding checklist",
      "email thread: following up on Q4 launch deck",
      "did: 1 file saved",
    ]);
  });

  it("omits owner entry in claim-check facts for shared bots without an owner", async () => {
    modelSays("Team shipped the release checklist.");
    standupClaimsUnrecordedWork.mockResolvedValueOnce(false);

    const update = await writeBotUpdate({
      ...emptyRecord({
        kind: "sokoBot",
        id: "shared_bot",
        name: "Ops Bot",
        ownerName: null,
        projectName: "Core",
      }),
      finished: ["Ship release checklist"],
    });

    expect(update.source).toBe("own");
    const [, facts] = standupClaimsUnrecordedWork.mock.calls[0]!;
    expect(facts).toEqual(["finished: Ship release checklist"]);
  });
});

describe("user-centric record collection and cross-agent matching", () => {
  const since = new Date("2026-12-01T09:00:00.000Z");
  const until = new Date("2026-12-02T09:00:00.000Z");

  beforeEach(() => {
    vi.clearAllMocks();
    prismaMock.workspace.findUniqueOrThrow.mockResolvedValue({
      organizationId: "org_1",
    });
    prismaMock.sokoBotToolCall.findMany.mockResolvedValue([]);
    prismaMock.task.findMany.mockResolvedValue([]);
    collectOwnerWorkContext.mockResolvedValue({
      calls: [],
      emailTopics: [],
      needs: [],
      costUsd: 0,
    });
  });

  it("collects work context only for participating personal bots with shareWorkContextInStandup enabled and includes them even without tool receipts", async () => {
    prismaMock.sokoBot.findMany.mockResolvedValue([
      {
        id: "bot_ada",
        name: "Juno",
        projectId: null,
        shareWorkContextInStandup: true,
        ingestTimezone: "Europe/Berlin",
        user: { id: "user_ada", name: "Ada" },
        project: null,
      },
      {
        id: "bot_ben",
        name: "Echo",
        projectId: null,
        shareWorkContextInStandup: false,
        ingestTimezone: "Europe/Berlin",
        user: { id: "user_ben", name: "Ben" },
        project: null,
      },
      {
        id: "bot_shared",
        name: "Ops Bot",
        projectId: "proj_1",
        shareWorkContextInStandup: true,
        ingestTimezone: "UTC",
        user: null,
        project: { name: "Ops" },
      },
    ]);
    collectOwnerWorkContext.mockResolvedValueOnce({
      calls: ["10:00 Partner call with Acme on pilot rollout"],
      emailTopics: ["following up on Q4 launch deck"],
      needs: ["Acme pilot rollout"],
      costUsd: 0.003,
    });

    const result = await collectStandupRecords({
      workspaceId: "ws_1",
      since,
      until,
      timeZone: "America/New_York",
      mayPost: async () => true,
    });

    expect(collectOwnerWorkContext).toHaveBeenCalledTimes(1);
    expect(collectOwnerWorkContext).toHaveBeenCalledWith({
      sokoBotId: "bot_ada",
      ownerName: "Ada",
      timeZone: "America/New_York",
      now: until,
    });
    expect(result.workContextCostUsd).toBeCloseTo(0.003);
    expect(result.records).toHaveLength(1);
    expect(result.records[0]).toMatchObject({
      agent: { id: "bot_ada", ownerName: "Ada" },
      ownerCalls: ["10:00 Partner call with Acme on pilot rollout"],
      ownerEmails: ["following up on Q4 launch deck"],
      ownerNeeds: ["Acme pilot rollout"],
    });
  });

  it("collectAgentRecords includes owner active/finished public tasks without reading mail or calendars", async () => {
    prismaMock.sokoBot.findMany.mockResolvedValue([
      {
        id: "bot_ada",
        name: "Juno",
        projectId: null,
        shareWorkContextInStandup: true,
        ingestTimezone: "Europe/Berlin",
        user: { id: "user_ada", name: "Ada" },
        project: null,
      },
    ]);
    prismaMock.task.findMany.mockImplementation(
      async (args: {
        where?: { assigneeUserId?: string; status?: unknown };
      }) => {
        if (
          args.where?.assigneeUserId === "user_ada" &&
          args.where?.status === "COMPLETED"
        ) {
          return [{ name: "Shipped onboarding guide" }];
        }
        if (args.where?.assigneeUserId === "user_ada") {
          return [{ name: "Finalize Acme pilot plan" }];
        }
        return [];
      },
    );

    const records = await collectAgentRecords({
      workspaceId: "ws_1",
      since,
      until,
    });

    expect(collectOwnerWorkContext).not.toHaveBeenCalled();
    expect(records).toHaveLength(1);
    expect(records[0]).toMatchObject({
      ownerActive: ["Finalize Acme pilot plan"],
      ownerFinished: ["Shipped onboarding guide"],
      ownerCalls: [],
      ownerEmails: [],
    });
  });

  it("feeds ownerNeeds and other bots' ownerActive tasks into openNeeds and hostStandup and records workContextCostUsd", async () => {
    prismaMock.teamStandup.findUniqueOrThrow.mockResolvedValue({
      id: "standup_1",
      organizationId: "org_1",
      roomId: "room_1",
      timezone: "Europe/Berlin",
      costCapUsdMicros: 500_000n,
    });
    prismaMock.teamStandupRun.create.mockResolvedValue({ id: "run_1" });
    prismaMock.teamStandupRun.findFirst.mockResolvedValue(null);
    prismaMock.teamStandupRun.update.mockResolvedValue({});
    prismaMock.workspace.findFirst.mockResolvedValue({ id: "ws_1" });
    prismaMock.sokoBot.findMany.mockResolvedValue([
      {
        id: "bot_ada",
        name: "Juno",
        projectId: null,
        shareWorkContextInStandup: true,
        ingestTimezone: "Europe/Berlin",
        user: { id: "user_ada", name: "Ada" },
        userId: "user_ada",
        project: null,
      },
      {
        id: "bot_ben",
        name: "Echo",
        projectId: null,
        shareWorkContextInStandup: true,
        ingestTimezone: "Europe/Berlin",
        user: { id: "user_ben", name: "Ben" },
        userId: "user_ben",
        project: null,
      },
    ]);
    collectOwnerWorkContext
      .mockResolvedValueOnce({
        calls: ["10:00 Partner call with Acme on pilot rollout"],
        emailTopics: [],
        needs: ["Acme pilot rollout"],
        costUsd: 0.002,
      })
      .mockResolvedValueOnce({
        calls: [],
        emailTopics: [],
        needs: [],
        costUsd: 0.001,
      });
    prismaMock.task.findMany.mockImplementation(
      async (args: {
        where?: {
          assigneeId?: unknown;
          assigneeUserId?: unknown;
          status?: unknown;
          OR?: unknown;
        };
      }) => {
        if (
          typeof args.where?.assigneeUserId === "string" &&
          args.where.assigneeUserId === "user_ben" &&
          args.where.status !== "COMPLETED"
        ) {
          return [{ name: "Acme pilot architecture notes" }];
        }
        if (
          typeof args.where?.assigneeUserId === "object" &&
          args.where.assigneeUserId !== null &&
          args.where?.OR
        ) {
          return [
            {
              name: "Acme pilot architecture notes",
              description: "Pilot rollout milestones",
              assigneeUserId: "user_ben",
              status: "RUNNING",
            },
          ];
        }
        return [];
      },
    );
    prismaMock.chatRoom.findFirst.mockResolvedValue({ id: "room_1" });
    prismaMock.$transaction.mockImplementation(
      async (fn: (tx: typeof prismaMock) => unknown) => fn(prismaMock),
    );
    prismaMock.chatRoomMessage.create
      .mockResolvedValueOnce({ id: "msg_opener" })
      .mockResolvedValueOnce({ id: "msg_ada" })
      .mockResolvedValueOnce({ id: "msg_ben" })
      .mockResolvedValueOnce({ id: "msg_handoff" });
    prismaMock.chatRoomMention.create.mockResolvedValue({ id: "mention_1" });

    type HostFn = NonNullable<Parameters<typeof runTeamStandup>[0]["host"]>;
    const hostSpy = vi.fn<HostFn>(async () => ({
      matches: [
        {
          needingAgentId: "bot_ada",
          offeringAgentId: "bot_ben",
          need: "Acme pilot rollout",
          offer: "is working on Acme pilot architecture notes",
          askedFor: "Can you share your Acme pilot architecture notes?",
        },
      ],
      costUsd: 0.002,
    }));

    const outcome = await runTeamStandup({
      standupId: "standup_1",
      scheduledFor: until,
      mayPost: async () => true,
      shorten: async () => ({ short: new Map(), costUsd: 0.001 }),
      host: hostSpy,
      writeBot: async (rec) => ({
        text: `${rec.agent.name} update`,
        source: "own",
        costUsd: 0.002,
      }),
      dispatch: async () => {},
    });

    expect(outcome?.status).toBe("POSTED");
    expect(outcome?.mentionIds).toEqual(["mention_1"]);
    const hostInput = hostSpy.mock.calls[0]?.[0];
    expect(hostInput).toBeDefined();
    expect(hostInput?.needs).toEqual([
      { agentId: "bot_ada", need: "Acme pilot rollout", detail: "" },
    ]);
    expect(hostInput?.work).toEqual([
      {
        agentId: "bot_ben",
        task: "Acme pilot architecture notes",
        status: "RUNNING",
        detail: "Pilot rollout milestones",
      },
    ]);
    expect(prismaMock.chatRoomMention.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          sokoBotId: "bot_ben",
          coworkerId: null,
        }),
      }),
    );
    // workContext (0.003) + host (0.002) + shorten (0.001) + writeBot x2 (0.004) = 0.010 -> 10_000 micros
    expect(prismaMock.teamStandupRun.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          status: "POSTED",
          costUsdMicros: 10_000n,
        }),
      }),
    );
  });
});
