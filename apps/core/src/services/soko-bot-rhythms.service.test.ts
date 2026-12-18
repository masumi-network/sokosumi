import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  bot,
  event,
  gmail,
  message,
} from "./__tests__/fixtures/soko-bot-rhythm.fixtures";

const {
  taskFindManyMock,
  userFindUniqueMock,
  memoryFindFirstMock,
  integrationsMock,
  calendarMock,
  inboxMock,
  chargedMock,
  turnFindManyMock,
  toolCallFindManyMock,
  scheduleRunFindFirstMock,
} = vi.hoisted(() => ({
  turnFindManyMock: vi.fn(),
  toolCallFindManyMock: vi.fn(),
  scheduleRunFindFirstMock: vi.fn(),
  taskFindManyMock: vi.fn(),
  userFindUniqueMock: vi.fn(),
  memoryFindFirstMock: vi.fn(),
  integrationsMock: vi.fn(),
  calendarMock: vi.fn(),
  inboxMock: vi.fn(),
  chargedMock: vi.fn(),
}));

vi.mock("@/lib/db/prisma", () => ({
  default: {
    task: { findMany: taskFindManyMock },
    user: { findUnique: userFindUniqueMock },
    sokoBotMemoryRevision: { findFirst: memoryFindFirstMock },
    sokoBotTurn: { findMany: turnFindManyMock },
    sokoBotToolCall: { findMany: toolCallFindManyMock },
    sokoBotScheduleRun: { findFirst: scheduleRunFindFirstMock },
  },
}));
vi.mock("@/services/connected-calendar-events", async () => {
  const { botCalendarReads } = await import("@/test/bot-calendar-reads");
  return {
    connectedCalendarEvents: {
      readForBot: botCalendarReads(integrationsMock, calendarMock),
    },
  };
});
vi.mock("@/services/soko-bot-integrations.service", () => ({
  activeIntegrationsForBot: integrationsMock,
  fetchCalendarEvents: calendarMock,
  fetchInboxMessages: inboxMock,
  withOwnerReplies: async (_integration: unknown, messages: unknown) =>
    messages,
}));
vi.mock("@/lib/soko-bot/task-charges", () => ({
  taskCreditsCharged: chargedMock,
  roundCredits: (n: number) => Math.round(n * 100) / 100,
}));
const { statsMock } = vi.hoisted(() => ({ statsMock: vi.fn() }));
vi.mock("@/services/soko-bot-activity-stats.service", async (original) => ({
  ...(await original<
    typeof import("@/services/soko-bot-activity-stats.service")
  >()),
  activityStats: statsMock,
}));

import {
  buildRhythmPacket,
  chatTurnRequest,
  dueSoonBlock,
} from "./soko-bot-rhythms.service";

beforeEach(() => {
  vi.clearAllMocks();
  taskFindManyMock.mockResolvedValue([]);
  userFindUniqueMock.mockResolvedValue({ email: "patrick@nmkr.io" });
  memoryFindFirstMock.mockResolvedValue(null);
  integrationsMock.mockResolvedValue([gmail]);
  calendarMock.mockResolvedValue([]);
  inboxMock.mockResolvedValue([]);
  chargedMock.mockResolvedValue(new Map());
  turnFindManyMock.mockResolvedValue([]);
  toolCallFindManyMock.mockResolvedValue([]);
  scheduleRunFindFirstMock.mockResolvedValue(null);
});

describe("end of day", () => {
  it("is silent when nothing happened and nothing waits", async () => {
    const packet = await buildRhythmPacket({
      key: "end-of-day",
      bot,
      now: new Date("2026-10-01T17:30:00.000Z"),
      dayStart: new Date("2026-10-01T00:00:00.000Z"),
    });
    expect(packet.skip).toBe(true);
  });

  it("states that nothing got done and nothing waits beside tomorrow's meetings", async () => {
    calendarMock.mockResolvedValue([
      event({ title: "Board sync", startsAt: "2026-10-02T09:00:00.000Z" }),
    ]);
    const packet = await buildRhythmPacket({
      key: "end-of-day",
      bot,
      now: new Date("2026-10-01T17:30:00.000Z"),
      dayStart: new Date("2026-10-01T00:00:00.000Z"),
    });
    const text = packet.lines.join("\n");
    expect(packet.skip).toBe(false);
    expect(text).toContain("## Done today\n- Nothing.");
    expect(text).toContain("## Waiting on you\n- Nothing.");
    expect(text).toContain("Board sync");
  });

  it("lists what got done, what waits and tomorrow", async () => {
    taskFindManyMock
      .mockResolvedValueOnce([
        { name: "Ship brief", assignee: { name: "Hannah" } },
      ])
      .mockResolvedValueOnce([
        { id: "task-2", name: "Budget", assignee: { name: "Jamal" } },
      ]);
    calendarMock.mockResolvedValue([
      event({ title: "Board sync", startsAt: "2026-10-02T09:00:00.000Z" }),
    ]);
    const packet = await buildRhythmPacket({
      key: "end-of-day",
      bot,
      now: new Date("2026-10-01T17:30:00.000Z"),
      dayStart: new Date("2026-10-01T00:00:00.000Z"),
    });
    const text = packet.lines.join("\n");
    expect(text).toContain('## Done today\n- "Ship brief" · Hannah');
    expect(text).toContain('"Budget" (id task-2) · asked by Jamal');
    expect(text).toContain("Board sync");
  });
});

describe("follow-up chaser", () => {
  const now = new Date("2026-10-01T10:00:00.000Z");

  it("skips when no mailbox is connected", async () => {
    integrationsMock.mockResolvedValue([]);
    const packet = await buildRhythmPacket({
      key: "follow-ups",
      bot,
      now,
      dayStart: now,
    });
    expect(packet.skip).toBe(true);
  });

  it("finds questions waiting on the owner and sent mail without a reply", async () => {
    inboxMock.mockImplementation(
      async (_integration: unknown, options: { query?: string }) => {
        if (options.query?.startsWith("in:sent"))
          return [
            message({
              id: "s-1",
              threadId: "t-sent",
              from: "patrick@nmkr.io",
              to: ["bob@bigco.com"],
              subject: "Proposal",
              receivedAt: "2026-09-24T09:00:00.000Z",
            }),
            message({
              id: "s-2",
              threadId: "t-replied",
              from: "patrick@nmkr.io",
              subject: "Answered",
              receivedAt: "2026-09-24T09:00:00.000Z",
            }),
          ];
        return [
          message({}),
          message({
            id: "m-2",
            threadId: "t-replied",
            subject: "Re: Answered",
            snippet: "thanks",
            receivedAt: "2026-09-25T09:00:00.000Z",
          }),
        ];
      },
    );
    const packet = await buildRhythmPacket({
      key: "follow-ups",
      bot,
      now,
      dayStart: now,
    });
    const text = packet.lines.join("\n");
    expect(text).toContain("## Waiting on you");
    expect(text).toContain("Can we meet?");
    expect(text).toContain("to bob@bigco.com");
    expect(text).not.toContain("**Answered**");
  });
});

describe("monthly review", () => {
  it("leads with the month's numbers for the owner, the bot and the team", async () => {
    statsMock.mockResolvedValue({
      own: { created: 12, completed: 9, failed: 1, viaBot: 4 },
      ownerMessages: 42,
      botTurns: 120,
      botMessages: 80,
      botCredits: 45.5,
      coworkerCredits: [
        { name: "Hannah", credits: 121.31 },
        { name: "Jamal", credits: 50 },
      ],
      team: [{ name: "Albina", completed: 5, created: 7 }],
    });
    inboxMock.mockResolvedValue([]);
    const packet = await buildRhythmPacket({
      key: "monthly-review",
      bot: { ...bot, name: "Jarvis" },
      now: new Date("2026-10-01T09:00:00.000Z"),
      dayStart: new Date("2026-10-01T00:00:00.000Z"),
    });
    const text = packet.lines.join("\n");
    expect(statsMock).toHaveBeenCalledWith(
      expect.objectContaining({ id: "bot-1" }),
      new Date("2026-08-31T00:00:00.000Z"),
      new Date("2026-10-01T00:00:00.000Z"),
    );
    expect(text).toContain("## Last 31 days in numbers");
    expect(text).toContain(
      "- Your Tasks: 12 created, 9 completed, 1 failed (4 completed through Jarvis)",
    );
    expect(text).toContain(
      "- Chat: you sent 42 messages; Jarvis ran 120 turns and posted 80 messages",
    );
    expect(text).toContain(
      "- Credits: 216.81 in total, 45.5 for Jarvis, Hannah 121.31, Jamal 50",
    );
    expect(text).toContain("- Team: Albina 5 completed / 7 created");
  });
});

describe("dreaming and deadline watch", () => {
  beforeEach(() => {
    memoryFindFirstMock.mockResolvedValue({
      markdown:
        "# Soko Bot memory\n\n## Follow-ups\n- 2026-09-01 old check-in\n- 2026-10-02 send the agenda\n- 2026-10-20 renew domain\n",
    });
  });

  it("lists follow-ups dated more than a week ago", async () => {
    const packet = await buildRhythmPacket({
      key: "dreaming",
      bot,
      now: new Date("2026-10-01T18:00:00.000Z"),
      dayStart: new Date("2026-10-01T00:00:00.000Z"),
    });
    const text = packet.lines.join("\n");
    expect(text).toContain("old check-in");
    expect(text).not.toContain("renew domain");
  });

  it("flags only what is due in the next 48 hours", async () => {
    const block = await dueSoonBlock(bot, new Date("2026-10-01T06:00:00.000Z"));
    expect(block.join("\n")).toContain("send the agenda");
    expect(block.join("\n")).not.toContain("renew domain");
  });
});

describe("chatTurnRequest", () => {
  it("drops the chat history in front of a direct message", () => {
    expect(
      chatTurnRequest(
        "CONTEXT (last 2 messages in this chat):\n- Joseph: hi\n- Patrick: yo\n\nNew message:\nAlways file receipts",
      ),
    ).toBe("Always file receipts");
  });

  it("keeps who asked in a room, and a teammate's label", () => {
    expect(
      chatTurnRequest(
        "Albina (a teammate, not your owner) asked: CONTEXT (last 1 messages in #Sokosumi):\n- Andreas: hi\n\nAlbina mentioned you in #Sokosumi:\n\ncan you check?",
      ),
    ).toBe(
      "Albina (a teammate, not your owner) asked: Albina mentioned you in #Sokosumi:\n\ncan you check?",
    );
  });

  it("leaves a plain message alone", () => {
    expect(chatTurnRequest("hello")).toBe("hello");
  });
});

describe("dreaming", () => {
  const now = new Date("2026-11-01T03:00:00.000Z");
  const turn = (overrides: Record<string, unknown>) => ({
    createdAt: new Date("2026-10-31T14:00:00.000Z"),
    source: "CHAT",
    status: "COMPLETED",
    userMessage: "",
    finalAnswer: null,
    errorKind: null,
    errorDetail: null,
    ownerFeedback: null,
    qualityVerdict: null,
    backgroundTitle: null,
    ...overrides,
  });
  const dream = async () =>
    await buildRhythmPacket({
      key: "dreaming",
      bot,
      now,
      dayStart: new Date("2026-11-01T00:00:00.000Z"),
    });

  it("sleeps without a turn when nothing happened and nothing is stale", async () => {
    expect(await dream()).toEqual({ lines: [], skip: true });
  });

  describe("the rule lists of a dream that checks rules", () => {
    const rules = {
      markdown: [
        "# Soko Bot memory",
        "## Decisions",
        "- When posting on X, add three hashtags. [unconfirmed since 2026-09-15]",
        "- When asked for a summary, keep it short. [unconfirmed since 2026-10-20]",
        "- When the owner asks for meeting notes, send them as bullet points. [confirmed ×4, last 2026-09-01]",
        "- A rule from before rules carried evidence.",
      ].join("\n"),
    };
    const chat = turn({
      userMessage: "Please send me the meeting notes from today.",
      finalAnswer: "Here are the notes as bullet points.",
    });
    /** The chats of the day, and the nights a checked dream ran. */
    const happened = (reviews: number, chats: unknown[]) =>
      turnFindManyMock.mockImplementation(
        async ({ where }: { where: { classifierVersion?: string } }) =>
          where.classifierVersion
            ? Array.from({ length: reviews }, (_, index) => ({
                createdAt: new Date(
                  Date.parse("2026-09-16T03:00:00.000Z") + index * DAY,
                ),
              }))
            : chats,
      );
    const DAY = 24 * 60 * 60 * 1_000;
    const checked = async () =>
      await buildRhythmPacket({
        key: "dreaming",
        bot: { ...bot, versionId: "v46" },
        now,
        dayStart: new Date("2026-11-01T00:00:00.000Z"),
      });

    it("never wakes a dream for a rule's age alone", async () => {
      memoryFindFirstMock.mockResolvedValue(rules);
      happened(40, []);
      expect(await checked()).toEqual({ lines: [], skip: true });
    });

    it("lists a rule 30 reviews passed over, and the rules the chats touched", async () => {
      memoryFindFirstMock.mockResolvedValue(rules);
      happened(40, [chat]);
      const text = (await checked()).lines.join("\n");
      const unseen = text.split("## Rules not seen at work for a long time")[1];
      expect(unseen).toContain("three hashtags");
      expect(unseen).not.toContain("keep it short");
      expect(unseen).not.toContain("meeting notes");
      expect(unseen).not.toContain("before rules carried evidence");
      const touched = text
        .split("## Saved rules the chats may have touched")[1]
        ?.split("##")[0];
      expect(touched).toContain("meeting notes, send them as bullet points");
      expect(touched).not.toContain("hashtags");
      // Only this bot's completed dreams on a checking version count.
      const reviews = turnFindManyMock.mock.calls
        .map(([args]) => args.where)
        .find((where) => where.classifierVersion);
      expect(reviews).toMatchObject({
        source: "SCHEDULE",
        status: "COMPLETED",
        classification: { path: ["systemKey"], equals: "dreaming" },
      });
      expect(reviews.versionId.in).toEqual(
        expect.arrayContaining(["v46", "cmo-v41"]),
      );
      expect(reviews.versionId.in).not.toContain("v45");
    });

    it("lists no rule as unseen after an idle gap, whatever the calendar says", async () => {
      memoryFindFirstMock.mockResolvedValue(rules);
      // Six weeks since the rule was saved, ten reviews in them.
      happened(10, [chat]);
      expect((await checked()).lines.join("\n")).not.toContain(
        "Rules not seen at work",
      );
    });

    it("adds neither list for a version that does not check rules", async () => {
      memoryFindFirstMock.mockResolvedValue(rules);
      happened(40, [chat]);
      const text = (await dream()).lines.join("\n");
      expect(text).not.toContain("Rules not seen at work");
      expect(text).not.toContain("Saved rules the chats may have touched");
    });
  });

  it("never lists a rule for a memory without evidence", async () => {
    memoryFindFirstMock.mockResolvedValue({
      markdown:
        "# Soko Bot memory\n\n## Decisions\n- When asked for a summary, keep it short.\n",
    });
    expect(await dream()).toEqual({ lines: [], skip: true });
  });

  it("sleeps when only scheduled and inbox turns ran, last night's dream included", async () => {
    turnFindManyMock.mockResolvedValue([
      turn({ source: "SCHEDULE", userMessage: "Dreaming." }),
      turn({ source: "INGEST", userMessage: "## Mail" }),
    ]);
    expect(await dream()).toEqual({ lines: [], skip: true });
  });

  it.each([
    ["a chat", { source: "CHAT" }],
    ["owner feedback", { source: "EVENT", ownerFeedback: 1 }],
    ["a failed turn", { source: "SCHEDULE", status: "FAILED" }],
  ])("dreams after %s", async (_label, overrides) => {
    turnFindManyMock.mockResolvedValue([turn(overrides)]);
    expect((await dream()).skip).toBe(false);
  });

  it("looks back to the last dream, at most a week", async () => {
    scheduleRunFindFirstMock.mockResolvedValue({
      scheduledFor: new Date("2026-10-31T03:00:00.000Z"),
    });
    await dream();
    expect(turnFindManyMock.mock.calls[0][0].where.createdAt.gte).toEqual(
      new Date("2026-10-31T03:00:00.000Z"),
    );
    scheduleRunFindFirstMock.mockResolvedValue({
      scheduledFor: new Date("2026-09-01T03:00:00.000Z"),
    });
    await dream();
    // Two reads a dream: the newest turns, and the ones it can learn from.
    expect(turnFindManyMock.mock.calls[2][0].where.createdAt.gte).toEqual(
      new Date("2026-10-25T03:00:00.000Z"),
    );
  });

  /** The two turn reads as the database answers them: its OR, newest first, take. */
  function serveTurns(rows: ReturnType<typeof turn>[]) {
    const matches = (
      row: ReturnType<typeof turn>,
      clause: Record<string, unknown>,
    ) =>
      Object.entries(clause).every(([field, test]) => {
        const value = (row as Record<string, unknown>)[field];
        if (field === "qualityVerdict") {
          const { equals } = test as { path: string[]; equals: string };
          return (value as { verdict?: string } | null)?.verdict === equals;
        }
        if (test && typeof test === "object" && "not" in test)
          return value !== (test as { not: unknown }).not;
        return value === test;
      });
    turnFindManyMock.mockImplementation(
      async ({
        where,
        take,
      }: {
        where: { OR?: Record<string, unknown>[] };
        take: number;
      }) =>
        rows
          .filter(
            (row) =>
              !where.OR || where.OR.some((clause) => matches(row, clause)),
          )
          .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
          .slice(0, take),
    );
  }
  const minutes = (index: number) =>
    new Date(new Date("2026-10-31T04:00:00.000Z").getTime() + index * 60_000);

  // Codex's repros (codex-8244-dream-window.mjs, review-8271-dream-window):
  // one owner chat, then N routine turns. At N = 100 the chat fell out of the
  // newest hundred, the night skipped, and the skip moved the cutoff past it.
  it.each([
    [99, null],
    [100, null],
    [250, null],
    [100, { verdict: "pass", issues: [] }],
  ])(
    "learns from the owner's chat behind %i newer routine turns (review %j)",
    async (routineTurns, qualityVerdict) => {
      serveTurns(
        Array.from({ length: routineTurns + 1 }, (_, index) =>
          turn({
            createdAt: minutes(index),
            source: index === 0 ? "CHAT" : "SCHEDULE",
            userMessage:
              index === 0 ? "Always copy Finance on invoices" : "Meeting prep.",
            qualityVerdict: index === 0 ? null : qualityVerdict,
          }),
        ),
      );
      const packet = await dream();
      expect(packet.skip).toBe(false);
      expect(packet.lines.join("\n")).toContain(
        'Asked: "Always copy Finance on invoices"',
      );
      turnFindManyMock.mockResolvedValue([]);
    },
  );

  it("dreams over a lone weak review on a scheduled turn", async () => {
    serveTurns([
      ...Array.from({ length: 30 }, (_, index) =>
        turn({ createdAt: minutes(index), source: "SCHEDULE" }),
      ),
      turn({
        createdAt: minutes(31),
        source: "SCHEDULE",
        qualityVerdict: {
          verdict: "weak",
          issues: ["Stand-up named a Task that was already closed"],
        },
      }),
    ]);
    const packet = await dream();
    expect(packet.skip).toBe(false);
    expect(packet.lines.join("\n")).toContain(
      "weak: Stand-up named a Task that was already closed",
    );
    turnFindManyMock.mockResolvedValue([]);
  });

  it("quotes chats with the owner's thumbs, and only counts packet-driven turns", async () => {
    turnFindManyMock.mockResolvedValue([
      turn({
        createdAt: new Date("2026-10-31T15:00:00.000Z"),
        userMessage: "No, always file receipts too",
        finalAnswer: "Noted.",
        ownerFeedback: -1,
      }),
      turn({ source: "INGEST", userMessage: "## Mail\n- secret packet" }),
      turn({
        source: "SCHEDULE",
        status: "FAILED",
        errorKind: "timeout",
        errorDetail: "Raw turn provider diagnostic",
        userMessage: "Weekly wrap…",
      }),
    ]);
    const text = (await dream()).lines.join("\n");
    expect(text).toContain(
      "3 turns: 1 chats, 1 inbox checks, 1 scheduled, 0 Task events; 1 failed.",
    );
    expect(text).toContain(
      'Asked: "No, always file receipts too" → You: "Noted." [thumbs down]',
    );
    expect(text).not.toContain("secret packet");
    expect(text).toContain("## Turns that failed");
    expect(text).toContain("schedule: timeout");
    expect(text).not.toContain("Raw turn provider diagnostic");
  });

  it("groups failing tools so a repeat shows, and lists weak answers and saved attachments", async () => {
    turnFindManyMock.mockResolvedValue([
      turn({
        qualityVerdict: {
          verdict: "fail",
          issues: ["Claimed a Task was created without a tool result"],
        },
      }),
    ]);
    toolCallFindManyMock.mockImplementation(async ({ where }) =>
      where.status === "FAILED"
        ? [
            {
              capability: "read_email",
              errorKind: "provider_error",
              errorDetail: "Raw tool provider diagnostic",
            },
            {
              capability: "read_email",
              errorKind: "provider_error",
              errorDetail: "Raw tool provider diagnostic",
            },
          ]
        : [
            { input: { folder: "Finance/Invoices" } },
            { input: { folder: "Finance/Invoices" } },
          ],
    );
    const text = (await dream()).lines.join("\n");
    expect(text).not.toContain("Raw tool provider diagnostic");
    expect(text).toContain("- read_email (provider_error) ×2");
    expect(text).toContain(
      "fail: Claimed a Task was created without a tool result",
    );
    expect(text).toContain("Finance/Invoices ×2");
  });
});

describe("a shared bot's rhythms", () => {
  const shared = { ...bot, userId: null, projectId: "project-1" };

  it.each(["meeting-prep", "follow-ups"])(
    "skips %s, which reads one member's mailbox",
    async (key) => {
      vi.clearAllMocks();
      const packet = await buildRhythmPacket({
        key,
        bot: shared,
        now: new Date("2026-10-01T10:00:00.000Z"),
        dayStart: new Date("2026-10-01T00:00:00.000Z"),
      });
      expect(packet).toEqual({ lines: [], skip: true });
      expect(integrationsMock).not.toHaveBeenCalled();
      expect(taskFindManyMock).not.toHaveBeenCalled();
    },
  );
});
