import { isDeepStrictEqual } from "node:util";

import { beforeEach, describe, expect, it, vi } from "vitest";

import { buildSokoBotOwnerTaskVisibilityWhere } from "@/helpers/task-visibility";

const {
  botFindUniqueOrThrowMock,
  delegationFindManyMock,
  getEnvMock,
  memoryFindFirstMock,
  nudgeFindManyMock,
  scheduleCreateMock,
  scheduleFindManyMock,
  taskFindManyMock,
  triageMailMock,
  turnCountMock,
  botFindUniqueMock,
  turnFindFirstMock,
} = vi.hoisted(() => ({
  botFindUniqueMock: vi.fn(),
  turnFindFirstMock: vi.fn(),
  scheduleCreateMock: vi.fn(),
  scheduleFindManyMock: vi.fn(),
  triageMailMock: vi.fn(),
  botFindUniqueOrThrowMock: vi.fn(),
  delegationFindManyMock: vi.fn(),
  getEnvMock: vi.fn(),
  memoryFindFirstMock: vi.fn(),
  nudgeFindManyMock: vi.fn(),
  taskFindManyMock: vi.fn(),
  turnCountMock: vi.fn(),
}));

// PostgreSQL's clock is the test clock here.
vi.mock("@/lib/db/database-now", () => ({
  databaseNow: async () => new Date(),
}));
vi.mock("@/lib/db/prisma", () => {
  const client = {
    sokoBot: {
      findUniqueOrThrow: botFindUniqueOrThrowMock,
      findUnique: botFindUniqueMock,
    },
    sokoBotTurn: { count: turnCountMock, findFirst: turnFindFirstMock },
    sokoBotDelegation: { findMany: delegationFindManyMock },
    sokoBotMemoryRevision: { findFirst: memoryFindFirstMock },
    sokoBotNudge: {
      findMany: nudgeFindManyMock,
      updateMany: sokoBotNudgeUpdateManyMock,
    },
    task: { findMany: taskFindManyMock },
    sokoBotSchedule: {
      findMany: scheduleFindManyMock,
      create: scheduleCreateMock,
    },
    // No organization: the stand-up has no raise block.
    workspace: { findUnique: workspaceFindUniqueMock },
    $transaction: (callback: (tx: unknown) => Promise<unknown>) =>
      callback(client),
  };
  return { default: client };
});
vi.mock("@/services/chat-signal-views.service", () => ({
  listChatOpenLoops: listChatOpenLoopsMock,
}));

vi.mock("@/config/env", () => ({ getEnv: getEnvMock }));

vi.mock("@/services/soko-bot-activity-stats.service", () => ({
  activityStats: activityStatsMock,
  activityStatsLines: () => ["## This week in numbers", "- (stats)", ""],
}));
vi.mock("@/services/connected-calendar-events", async () => {
  const { botCalendarReads } = await import("@/test/bot-calendar-reads");
  const integrations = await import("@/services/soko-bot-integrations.service");
  return {
    connectedCalendarEvents: {
      readForBot: botCalendarReads(
        (...args) => integrations.activeIntegrationsForBot(...args),
        (integration, range) =>
          integrations.fetchCalendarEvents(integration, { ...range, limit: 0 }),
      ),
    },
  };
});
vi.mock("@/services/soko-bot-integrations.service", () => ({
  activeIntegrationsForBot: vi.fn(),
  fetchCalendarEvents: vi.fn(),
  fetchInboxMessages: vi.fn(),
  withOwnerReplies: async (_integration: unknown, messages: unknown) =>
    messages,
}));
vi.mock("@/services/contacts-context.service", () => ({
  calendarPeopleBlock: calendarPeopleBlockMock,
}));
vi.mock(
  "@/services/soko-bot-meeting-evidence.service",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@/services/soko-bot-meeting-evidence.service")
    >()),
    meetingsInWindow: meetingsInWindowMock,
    meetingEvidence: async () => ({
      lines: ["### 16:00 Pilot kickoff", "- Nina Keller (Acme)"],
    }),
  }),
);
vi.mock("@/lib/soko-bot/mail-triage", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/soko-bot/mail-triage")>()),
  triageMail: triageMailMock,
}));

import {
  buildSystemBeatMessage,
  ensureSystemSchedules,
  findAttentionItems,
  followUpsBlock,
  isIdleSokoBot,
  localDayStart,
  proactiveGate,
} from "./soko-bot-proactive.service";

const {
  sokoBotNudgeUpdateManyMock,
  workspaceFindUniqueMock,
  listChatOpenLoopsMock,
  activityStatsMock,
  calendarPeopleBlockMock,
  meetingsInWindowMock,
} = vi.hoisted(() => ({
  meetingsInWindowMock: vi.fn(),
  sokoBotNudgeUpdateManyMock: vi.fn(),
  workspaceFindUniqueMock: vi.fn(),
  listChatOpenLoopsMock: vi.fn(),
  activityStatsMock: vi.fn(),
  calendarPeopleBlockMock: vi.fn(),
}));

describe("isIdleSokoBot", () => {
  const now = new Date("2026-11-25T08:00:00.000Z");
  const daysAgo = (days: number) =>
    new Date(now.getTime() - days * 24 * 60 * 60 * 1_000);

  it.each([
    ["no chat for 14 days", daysAgo(90), null, true],
    ["a chat this fortnight", daysAgo(90), { id: "turn-1" }, false],
    ["a bot made this fortnight", daysAgo(3), null, false],
  ])("with %s: %s", async (_label, createdAt, chat, idle) => {
    botFindUniqueMock.mockResolvedValue({ createdAt });
    turnFindFirstMock.mockResolvedValue(chat);
    expect(await isIdleSokoBot("bot-1", now)).toBe(idle);
    expect(turnFindFirstMock).toHaveBeenLastCalledWith({
      where: {
        sokoBotId: "bot-1",
        source: "CHAT",
        createdAt: { gte: daysAgo(14) },
      },
      select: { id: true },
    });
  });
});

describe("ensureSystemSchedules", () => {
  it("gives a CMO bot the marketing rhythms and the nightly dream instead of the stand-up", async () => {
    scheduleFindManyMock.mockResolvedValue([]);
    scheduleCreateMock.mockResolvedValue({});
    await ensureSystemSchedules({
      id: "bot-1",
      userId: "user-1",
      workspaceId: "ws-1",
      ingestTimezone: "Europe/Berlin",
      versionId: "cmo-v1",
    });
    const keys = scheduleCreateMock.mock.calls.map(
      (call) => call[0].data.systemKey,
    );
    expect(keys).toEqual([
      "cmo-daily-run",
      "cmo-weekly-review",
      "cmo-monthly-strategy",
      "cmo-brand-refresh",
      "cmo-strategy-nudge",
      "dreaming",
    ]);
    // His dream points to his daily run, never a stand-up he does not have.
    const dream = scheduleCreateMock.mock.calls.find(
      (call) => call[0].data.systemKey === "dreaming",
    )?.[0].data.prompt;
    expect(dream).toContain("your daily run does that");
    expect(dream).not.toContain("stand-up");
    // Never a personal assistant's rhythms.
    for (const personal of [
      "standup",
      "meeting-prep",
      "end-of-day",
      "follow-ups",
      "monday-plan",
    ]) {
      expect(keys).not.toContain(personal);
    }
  });
});

describe("followUpsBlock", () => {
  const ARCHIVED = "01a0efbb-778c-7669-86b6-d50d81e74287";
  const OPEN = "01a0efbb-778c-7669-86b6-d50d81e74288";
  const KEANUS = "01a08162-3b3b-7099-825a-8a9b987034dc";
  const owner = { id: "bot-1", userId: "andreas", workspaceId: "ws-1" };
  const task = (id: string, extra: Record<string, unknown>) => ({
    id,
    name: "A task",
    status: "INPUT_REQUIRED",
    archivedAt: null,
    ownerId: "andreas",
    assigneeSokoBotId: null,
    owner: { name: "Andreas" },
    ...extra,
  });

  it("drops due follow-ups about closed Tasks and other people's Tasks", async () => {
    memoryFindFirstMock.mockResolvedValue({
      markdown: [
        "# Soko Bot memory",
        "## Follow-ups",
        `- 2026-09-29 check Hannah's estimate on ${ARCHIVED}`,
        `- 2026-09-29 chase the review on ${OPEN}`,
        `- 2026-09-29 resolve INPUT_REQUIRED on Themis task ${KEANUS}`,
        "- 2026-09-29 call the venue",
      ].join("\n\n"),
    });
    taskFindManyMock.mockResolvedValue([
      task(ARCHIVED, { archivedAt: new Date() }),
      task(OPEN, {}),
      task(KEANUS, {
        name: "Create greeting message",
        ownerId: "keanu",
        owner: { name: "Keanu Klestil" },
      }),
    ]);

    const text = (
      await followUpsBlock(
        owner,
        "Europe/Vienna",
        new Date("2026-09-30T08:00:00Z"),
      )
    ).join("\n");

    expect(text).not.toContain(`estimate on ${ARCHIVED}`);
    expect(text).toContain(OPEN);
    expect(text).toContain("call the venue");
    // Keanu's Task is named as his, never raised as the owner's follow-up.
    expect(text).not.toContain("resolve INPUT_REQUIRED on Themis");
    expect(text).toContain(
      `"Create greeting message" (id ${KEANUS}) belongs to Keanu Klestil.`,
    );
  });
});

const ALICE_USER_ID = "alice-user";
const ALICE_BOT_ID = "alice-bot";
const ALICE_WORKSPACE_ID = "org-workspace";

function whereHasOwnerVisibility(where: unknown, userId: string): boolean {
  if (!where || typeof where !== "object") return false;
  const and = (where as { AND?: unknown }).AND;
  if (!Array.isArray(and)) return false;
  const expected = buildSokoBotOwnerTaskVisibilityWhere(userId);
  return and.some((clause) => isDeepStrictEqual(clause, expected));
}

beforeEach(() => {
  sokoBotNudgeUpdateManyMock.mockResolvedValue({ count: 0 });
  workspaceFindUniqueMock.mockResolvedValue(null);
  listChatOpenLoopsMock.mockResolvedValue([]);
  activityStatsMock.mockResolvedValue(null);
  calendarPeopleBlockMock.mockResolvedValue([]);
  vi.clearAllMocks();
  getEnvMock.mockReturnValue({ SOKO_BOT_PROACTIVE_PAUSED: false });
  botFindUniqueOrThrowMock.mockResolvedValue({
    userId: "user-1",
    proactivePaused: false,
    proactiveDailyLimit: 20,
    ingestTimezone: "Europe/Vienna",
  });
  turnCountMock.mockResolvedValue(0);
  delegationFindManyMock.mockResolvedValue([]);
  nudgeFindManyMock.mockResolvedValue([]);
  memoryFindFirstMock.mockResolvedValue(null);
  taskFindManyMock.mockResolvedValue([]);
});

describe("proactiveGate", () => {
  it("counts what the bot decided to do, not what a person asked", async () => {
    await proactiveGate("bot-1");

    const where = turnCountMock.mock.calls[0]?.[0]?.where;
    expect(where.OR).toEqual([
      { source: { in: ["SCHEDULE", "EVENT", "INGEST"] } },
      // Another bot asking is a machine deciding, so it counts.
      { chainDepth: { gt: 0 } },
    ]);
    // A teammate mentioning the bot is a person asking a question, not work
    // the bot decided to do; it must not draw on the unprompted allowance.
    expect(JSON.stringify(where)).not.toContain("askedByUserId");
  });

  it("refuses once the daily allowance is spent", async () => {
    turnCountMock.mockResolvedValue(20);

    const gate = await proactiveGate("bot-1");

    expect(gate).toMatchObject({ ok: false, reason: "daily-limit", limit: 20 });
  });

  it("refuses while the owner has paused it", async () => {
    botFindUniqueOrThrowMock.mockResolvedValue({
      userId: "user-1",
      proactivePaused: true,
      proactiveDailyLimit: 20,
      ingestTimezone: "Europe/Vienna",
    });

    expect(await proactiveGate("bot-1")).toMatchObject({
      ok: false,
      reason: "paused",
    });
  });
});

it("uses the midnight offset on a day when the local clocks change", () => {
  expect(
    localDayStart(new Date("2026-10-25T12:03:45.678Z"), "Europe/Vienna"),
  ).toEqual(new Date("2026-10-24T22:00:00.000Z"));
});

describe("buildSystemBeatMessage private Task visibility", () => {
  it("does not ingest Bob's PRIVATE task into Alice's followWholeBoard open-board list", async () => {
    const publicTask = {
      id: "public-1",
      name: "Public launch",
      status: "READY",
      assignee: { name: "Alice" },
    };
    const secretTask = {
      id: "secret-1",
      name: "Secret acquisition",
      status: "READY",
      assignee: { name: "Bob" },
    };
    taskFindManyMock.mockImplementation(
      async (args: { where?: { status?: { notIn?: unknown } } }) => {
        if (!args.where?.status || !("notIn" in args.where.status)) {
          return [];
        }
        if (whereHasOwnerVisibility(args.where, ALICE_USER_ID)) {
          return [publicTask];
        }
        return [publicTask, secretTask];
      },
    );

    const beat = await buildSystemBeatMessage({
      bot: {
        id: ALICE_BOT_ID,
        userId: ALICE_USER_ID,
        workspaceId: ALICE_WORKSPACE_ID,
        ingestTimezone: "Europe/Vienna",
        followWholeBoard: true,
      },
      key: "weekly-wrap",
      prompt: "Weekly wrap.",
      now: new Date("2026-09-16T12:00:00.000Z"),
    });

    expect(taskFindManyMock).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          workspaceId: ALICE_WORKSPACE_ID,
          archivedAt: null,
          AND: expect.arrayContaining([
            buildSokoBotOwnerTaskVisibilityWhere(ALICE_USER_ID),
          ]),
        }),
      }),
    );
    expect(beat.message).toContain("Public launch");
    expect(beat.message).toContain("public-1");
    expect(beat.message).not.toContain("Secret acquisition");
    expect(beat.message).not.toContain("secret-1");
  });
});

describe("buildSystemBeatMessage stand-up board", () => {
  it("lists only the Owner's open Tasks and adds a short team note", async () => {
    const integrations = await import(
      "@/services/soko-bot-integrations.service"
    );
    vi.mocked(integrations.activeIntegrationsForBot).mockResolvedValue([]);
    taskFindManyMock.mockImplementation(
      async (args: {
        where?: Record<string, unknown>;
        select?: Record<string, unknown>;
      }) => {
        // The attention query has its own shape; nothing is stuck here.
        if (args.select?.events) return [];
        if (args.where?.OR) {
          return [
            {
              id: "mine-1",
              name: "My launch",
              status: "READY",
              assigneeSokoBotId: null,
              assignee: null,
              assigneeUser: null,
              assigneeSokoBot: null,
            },
            {
              id: "mine-2",
              name: "Polar checkout",
              status: "RUNNING",
              assigneeSokoBotId: null,
              assignee: { name: "CodePat" },
              assigneeUser: null,
              assigneeSokoBot: null,
            },
          ];
        }
        if (args.where?.AND) {
          return [
            {
              name: "Pricing research",
              status: "RUNNING",
              owner: { name: "Albina" },
              assignee: { name: "Hannah" },
            },
            {
              name: "Weekly digest",
              status: "COMPLETED",
              owner: null,
              assignee: null,
            },
          ];
        }
        return [];
      },
    );
    const beat = await buildSystemBeatMessage({
      bot: {
        id: ALICE_BOT_ID,
        userId: ALICE_USER_ID,
        workspaceId: ALICE_WORKSPACE_ID,
        ingestTimezone: "Europe/Vienna",
        followWholeBoard: true,
      },
      key: "standup",
      prompt: "Daily stand-up.",
      now: new Date("2026-09-16T06:00:00.000Z"),
    });
    const own = {
      OR: [{ ownerId: ALICE_USER_ID }, { assigneeSokoBotId: ALICE_BOT_ID }],
    };
    expect(taskFindManyMock).toHaveBeenCalledWith(
      expect.objectContaining({ where: expect.objectContaining(own) }),
    );
    expect(taskFindManyMock).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          AND: [
            buildSokoBotOwnerTaskVisibilityWhere(ALICE_USER_ID),
            { OR: [{ ownerId: { not: ALICE_USER_ID } }, { ownerId: null }] },
            {
              OR: [
                { assigneeSokoBotId: null },
                { assigneeSokoBotId: { not: ALICE_BOT_ID } },
              ],
            },
          ],
        }),
      }),
    );
    expect(beat.message).toContain("## Your open Tasks");
    // An unassigned Task is the owner's own work, not the bot's to hand out.
    expect(beat.message).toContain(
      '- READY · "My launch" (id mine-1) · unassigned: your owner\'s own work, not yours to hand out',
    );
    expect(beat.message).toContain(
      '- RUNNING · "Polar checkout" (id mine-2) · with CodePat',
    );
    expect(beat.message).toContain("## Team activity (last 24h)");
    expect(beat.message).toContain(
      'Albina · RUNNING · "Pricing research" · with Hannah',
    );
    // Work without an Owner is still the team's.
    expect(beat.message).toContain('A teammate · COMPLETED · "Weekly digest"');
  });
});

describe("buildSystemBeatMessage stand-up people", () => {
  it("adds who the owner meets today from Contacts, right after the calendar", async () => {
    const integrations = await import(
      "@/services/soko-bot-integrations.service"
    );
    const context = await import("@/services/contacts-context.service");
    vi.mocked(integrations.activeIntegrationsForBot).mockImplementation(
      async (_botId, kind) =>
        kind === "calendar"
          ? [
              {
                id: "int-1",
                sokoBotId: ALICE_BOT_ID,
                provider: {
                  id: "googlecalendar",
                  name: "Google Calendar",
                  kinds: ["calendar"],
                  tools: {},
                  logoUrl: "",
                },
                composioAccountId: "ca",
                connectorUserId: null,
                cursor: null,
              },
            ]
          : [],
    );
    vi.mocked(integrations.fetchCalendarEvents).mockResolvedValue([
      {
        provider: "googlecalendar",
        id: "e1",
        title: "Pilot kickoff",
        startsAt: "2026-09-16T08:00:00.000Z",
        endsAt: null,
        allDay: false,
        location: null,
        attendees: ["Nina <nina@acme.com>", "alice@sokosumi.test"],
        organizer: null,
        description: null,
        link: null,
      },
    ]);
    vi.mocked(context.calendarPeopleBlock).mockResolvedValue([
      "## People on your calendar (from Contacts)",
      "- Nina Keller — Head of Partnerships @ Acme · known by Bob (2)",
      "",
    ]);
    taskFindManyMock.mockResolvedValue([]);
    const beat = await buildSystemBeatMessage({
      bot: {
        id: ALICE_BOT_ID,
        userId: ALICE_USER_ID,
        workspaceId: ALICE_WORKSPACE_ID,
        ingestTimezone: "Europe/Vienna",
        followWholeBoard: true,
      },
      key: "standup",
      prompt: "Daily stand-up.",
      now: new Date("2026-09-16T06:00:00.000Z"),
    });
    expect(context.calendarPeopleBlock).toHaveBeenCalledWith({
      workspaceId: ALICE_WORKSPACE_ID,
      attendees: ["Nina <nina@acme.com>", "alice@sokosumi.test"],
      timeZone: "Europe/Vienna",
    });
    const calendarAt = beat.message.indexOf("## Calendar");
    const peopleAt = beat.message.indexOf("## People on your calendar");
    expect(calendarAt).toBeGreaterThanOrEqual(0);
    expect(peopleAt).toBeGreaterThan(calendarAt);
    expect(beat.message).toContain("Nina Keller — Head of Partnerships @ Acme");
  });
});

describe("buildSystemBeatMessage stand-up mail", () => {
  it("shows the last day's mail triaged by Jev: urgent in full, bulk as a count", async () => {
    const integrations = await import(
      "@/services/soko-bot-integrations.service"
    );
    vi.mocked(integrations.activeIntegrationsForBot).mockImplementation(
      async (_botId, kind) =>
        kind === "email"
          ? [
              {
                id: "int-2",
                sokoBotId: ALICE_BOT_ID,
                provider: {
                  id: "gmail",
                  name: "Gmail",
                  kinds: ["email"],
                  tools: {},
                  logoUrl: "",
                },
                composioAccountId: "ca",
                connectorUserId: null,
                cursor: null,
              },
            ]
          : [],
    );
    const inbox = ["Payout failed", "Weekly digest"].map((subject, index) => ({
      provider: "gmail",
      id: `m${index}`,
      threadId: null,
      from: "Stripe <support@stripe.com>",
      to: [],
      subject,
      snippet: subject,
      receivedAt: "2026-09-16T05:00:00.000Z",
      unread: true,
      labels: [],
    }));
    vi.mocked(integrations.fetchInboxMessages).mockResolvedValue(inbox);
    const emit = vi.fn();
    triageMailMock.mockResolvedValue({
      mail: [
        { message: inbox[0], tag: "URGENT", probability: 0.97 },
        { message: inbox[1], tag: "BULK", probability: 0.9 },
      ],
      failed: false,
      log: { set: vi.fn(), emit },
    });
    taskFindManyMock.mockResolvedValue([]);
    const beat = await buildSystemBeatMessage({
      bot: {
        id: ALICE_BOT_ID,
        userId: ALICE_USER_ID,
        workspaceId: ALICE_WORKSPACE_ID,
        ingestTimezone: "Europe/Vienna",
        followWholeBoard: true,
      },
      key: "standup",
      prompt: "Daily stand-up.",
      now: new Date("2026-09-16T06:00:00.000Z"),
    });
    expect(triageMailMock).toHaveBeenCalledWith({
      sokoBotId: ALICE_BOT_ID,
      mail: inbox,
      source: "standup",
    });
    expect(emit).toHaveBeenCalledOnce();
    expect(beat.message).toContain("a guide, not a fact");
    expect(beat.message).toContain("### Urgent (1)");
    expect(beat.message).toContain("**Payout failed**");
    expect(beat.message).toContain("### Bulk (1)\n- Stripe");
    expect(beat.message).not.toContain("Weekly digest");
  });
});

describe("findAttentionItems ownership", () => {
  it("only chases the Owner's Tasks from turns they asked for or the bot started", async () => {
    delegationFindManyMock.mockResolvedValue([{ taskId: "t1" }]);
    taskFindManyMock.mockResolvedValue([]);
    await findAttentionItems({
      id: "bot-1",
      userId: "andreas",
      workspaceId: "ws",
      followWholeBoard: true,
      now: new Date("2026-10-01T08:00:00Z"),
    });
    expect(delegationFindManyMock).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          turn: {
            sokoBotId: "bot-1",
            OR: [{ askedByUserId: null }, { askedByUserId: "andreas" }],
          },
        }),
      }),
    );
    expect(taskFindManyMock).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ ownerId: "andreas" }),
      }),
    );
  });

  it("raises an unchanged failure once, not every day", async () => {
    const now = new Date("2026-10-19T17:00:00Z");
    delegationFindManyMock.mockResolvedValue([{ taskId: "t1" }]);
    taskFindManyMock.mockResolvedValue([
      {
        id: "t1",
        name: "YC import",
        status: "FAILED",
        assigneeId: "hannah",
        assigneeSokoBotId: null,
        assignee: { name: "Hannah" },
        assigneeSokoBot: null,
        events: [
          {
            id: "e1",
            createdAt: new Date("2026-10-15T12:00:00Z"),
            status: "FAILED",
            sokoBotId: null,
          },
        ],
      },
    ]);
    nudgeFindManyMock.mockResolvedValue([{ key: "failed:t1:e1" }]);
    const items = await findAttentionItems({
      id: "bot-1",
      userId: "faizan",
      workspaceId: "ws",
      followWholeBoard: false,
      now,
    });
    expect(items).toEqual([]);
    expect(nudgeFindManyMock.mock.calls.at(-1)?.[0].where.OR).toContainEqual({
      lastDeliveredAt: { not: null },
    });
  });

  it("chases every shared bot delegation inside its scope", async () => {
    delegationFindManyMock.mockResolvedValue([{ taskId: "t1" }]);
    taskFindManyMock.mockResolvedValue([]);
    await findAttentionItems({
      id: "bot-1",
      userId: null,
      projectId: "project-1",
      workspaceId: "ws",
      followWholeBoard: false,
      now: new Date("2026-10-01T08:00:00Z"),
    });
    expect(delegationFindManyMock).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ turn: { sokoBotId: "bot-1" } }),
      }),
    );
    const where = taskFindManyMock.mock.calls[0]?.[0].where;
    expect(where).toMatchObject({
      workspaceId: "ws",
      visibility: "PUBLIC",
      projectId: "project-1",
    });
    expect(where).not.toHaveProperty("ownerId");
  });
});

describe("buildSystemBeatMessage stand-up meeting prep", () => {
  const beat = () =>
    buildSystemBeatMessage({
      bot: {
        id: ALICE_BOT_ID,
        userId: ALICE_USER_ID,
        workspaceId: ALICE_WORKSPACE_ID,
        ingestTimezone: "Europe/Vienna",
        followWholeBoard: true,
      },
      key: "standup",
      prompt: "Daily stand-up.",
      now: new Date("2026-09-16T06:00:00.000Z"),
    });

  beforeEach(async () => {
    const integrations = await import(
      "@/services/soko-bot-integrations.service"
    );
    vi.mocked(integrations.activeIntegrationsForBot).mockResolvedValue([]);
    taskFindManyMock.mockResolvedValue([]);
    meetingsInWindowMock.mockReset();
    meetingsInWindowMock.mockResolvedValue({ events: [], people: {} });
  });

  it("preps the rest of today's meetings when the owner keeps it on", async () => {
    botFindUniqueMock.mockResolvedValue({ meetingPrepInBrief: true });
    const { message, meetingPrep } = await beat();
    expect(message).toContain(
      "## Meeting prep (today's meetings with outside guests)",
    );
    expect(message).toContain("### 16:00 Pilot kickoff");
    expect(meetingPrep).toBeDefined();
    // From now to the end of the Vienna day.
    expect(meetingsInWindowMock).toHaveBeenCalledWith(
      expect.objectContaining({ id: ALICE_BOT_ID }),
      new Date("2026-09-16T06:00:00.000Z"),
      new Date("2026-09-16T22:00:00.000Z"),
      25,
    );
  });

  it("leaves it out when the owner turned it off", async () => {
    botFindUniqueMock.mockResolvedValue({ meetingPrepInBrief: false });
    const { message, meetingPrep } = await beat();
    expect(message).not.toContain("## Meeting prep");
    expect(meetingPrep).toBeUndefined();
    expect(meetingsInWindowMock).not.toHaveBeenCalled();
  });
});
