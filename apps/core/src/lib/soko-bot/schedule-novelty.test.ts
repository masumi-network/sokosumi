import { beforeEach, describe, expect, it, vi } from "vitest";

const {
  askSmallModelMock,
  envState,
  queryRawMock,
  scheduleRunFindFirstMock,
  scheduleRunFindUniqueMock,
  toolCallFindManyMock,
  turnFindUniqueMock,
} = vi.hoisted(() => ({
  askSmallModelMock: vi.fn(),
  envState: { split: false },
  queryRawMock: vi.fn(),
  scheduleRunFindFirstMock: vi.fn(),
  scheduleRunFindUniqueMock: vi.fn(),
  toolCallFindManyMock: vi.fn(),
  turnFindUniqueMock: vi.fn(),
}));

vi.mock("@/config/env", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/config/env")>();
  return {
    ...actual,
    getEnv: () => ({
      ...actual.getEnv(),
      ...(envState.split
        ? {
            DATABASE_SCHEMA_SHARED: "shared",
            DATABASE_SCHEMA_MAINNET: "mainnet",
            DATABASE_SCHEMA_PREPROD: "preprod",
          }
        : {
            DATABASE_SCHEMA_SHARED: "public",
            DATABASE_SCHEMA_MAINNET: "public",
            DATABASE_SCHEMA_PREPROD: "public",
          }),
    }),
  };
});

vi.mock("@/lib/soko-bot/small-model", () => ({
  askSmallModel: askSmallModelMock,
}));

vi.mock("@/lib/db/prisma", () => ({
  default: {
    $queryRaw: queryRawMock,
    sokoBotScheduleRun: {
      findFirst: scheduleRunFindFirstMock,
      findUnique: scheduleRunFindUniqueMock,
    },
    sokoBotToolCall: {
      findMany: toolCallFindManyMock,
    },
    sokoBotTurn: {
      findUnique: turnFindUniqueMock,
    },
  },
}));

import { createNetworkScope } from "@/lib/db/network-scope";
import {
  CUSTOM_SCHEDULE_RULES_MARKER,
  MAX_LAST_DELIVERED_CHARS,
} from "@/lib/soko-bot/custom-schedule-prompt";
import {
  buildCustomSchedulePrompt,
  evaluateCustomScheduleNovelty,
  evaluateCustomScheduleTurnNovelty,
  extractCustomScheduleCandidateText,
  isVisibleMutatingToolCall,
  readLastDeliveredScheduleMessage,
  stripCustomSchedulePromptFraming,
} from "@/lib/soko-bot/schedule-novelty";
import { testNetworkScope } from "@/test-fixtures/network-scope";

const SCHEDULE_ID = "01960001-0001-7001-8001-000000000010";
const TURN_ID = "01960001-0001-7001-8001-000000000020";

describe("buildCustomSchedulePrompt & stripCustomSchedulePromptFraming", () => {
  it("wraps a custom schedule prompt with silence instructions when no prior update exists", () => {
    const base =
      '[Schedule "Arvemo-Marketing-Check" (scheduleId 01960001-0001-7001-8001-000000000010; owner grant grant-1). It repeats.]\n\nPrüfe Arvemo Marketing alle 20 Minuten.';
    const wrapped = buildCustomSchedulePrompt({
      schedulePrompt: base,
      lastDelivered: null,
    });

    expect(wrapped.startsWith(base)).toBe(true);
    expect(wrapped).toContain(CUSTOM_SCHEDULE_RULES_MARKER);
    expect(wrapped).toContain("Nothing to add.");
    expect(wrapped).not.toContain("Last delivered update");
    expect(stripCustomSchedulePromptFraming(wrapped)).toBe(base);
  });

  it("appends a bounded lastDelivered excerpt with timestamp and truncates long updates", () => {
    const sentAt = new Date("2026-12-02T09:40:00.000Z");
    const longText = "A".repeat(MAX_LAST_DELIVERED_CHARS + 120);
    const wrapped = buildCustomSchedulePrompt({
      schedulePrompt: "Check Arvemo campaigns.",
      lastDelivered: { scheduledFor: sentAt, text: longText },
    });

    expect(wrapped).toContain(
      "Last delivered update (2026-12-02T09:40:00.000Z):",
    );
    const excerptLine = wrapped.split("\n").at(-1) ?? "";
    expect(excerptLine.length).toBeLessThanOrEqual(MAX_LAST_DELIVERED_CHARS);
    expect(excerptLine.endsWith("…")).toBe(true);
  });

  it("is idempotent on retry and strips prior framing cleanly", () => {
    const first = buildCustomSchedulePrompt({
      schedulePrompt: "Check Arvemo campaigns.",
      lastDelivered: {
        scheduledFor: new Date("2026-12-02T09:20:00.000Z"),
        text: "Old report mentioning #Finance.",
      },
    });
    const second = buildCustomSchedulePrompt({
      schedulePrompt: first,
      lastDelivered: {
        scheduledFor: new Date("2026-12-02T09:40:00.000Z"),
        text: "Newer report.",
      },
    });

    expect(second.split(CUSTOM_SCHEDULE_RULES_MARKER)).toHaveLength(2);
    expect(second).not.toContain("Old report mentioning #Finance.");
    expect(second).toContain("Newer report.");
    expect(stripCustomSchedulePromptFraming(second)).toBe(
      "Check Arvemo campaigns.",
    );
  });
});

describe("isVisibleMutatingToolCall", () => {
  it("treats pure reads, searches, update_memory, and rejected writes as non-mutating", () => {
    expect(isVisibleMutatingToolCall({ capability: "list_tasks" })).toBe(false);
    expect(isVisibleMutatingToolCall({ capability: "get_task_status" })).toBe(
      false,
    );
    expect(isVisibleMutatingToolCall({ capability: "web_search" })).toBe(false);
    expect(isVisibleMutatingToolCall({ capability: "search_exa" })).toBe(false);
    expect(isVisibleMutatingToolCall({ capability: "update_memory" })).toBe(
      false,
    );
    expect(
      isVisibleMutatingToolCall({
        capability: "investor_warm_paths",
        input: {
          contactId: "01960001-0001-7001-8001-000000000099",
          research: false,
        },
      }),
    ).toBe(false);
    expect(
      isVisibleMutatingToolCall({
        capability: "create_task",
        disposition: "REJECTED",
      }),
    ).toBe(false);
  });

  it("treats visible workspace, CMO, and external writes as mutating", () => {
    expect(isVisibleMutatingToolCall({ capability: "create_task" })).toBe(true);
    expect(isVisibleMutatingToolCall({ capability: "reply_to_task" })).toBe(
      true,
    );
    expect(
      isVisibleMutatingToolCall({ capability: "schedule_social_post" }),
    ).toBe(true);
    expect(isVisibleMutatingToolCall({ capability: "send_email_draft" })).toBe(
      true,
    );
    expect(isVisibleMutatingToolCall({ capability: "post_chat" })).toBe(true);
    expect(isVisibleMutatingToolCall({ capability: "write_strategy" })).toBe(
      true,
    );
    expect(
      isVisibleMutatingToolCall({ capability: "start_background_run" }),
    ).toBe(true);
    expect(
      isVisibleMutatingToolCall({ capability: "stop_background_run" }),
    ).toBe(true);
    expect(isVisibleMutatingToolCall({ capability: "wait_for" })).toBe(true);
    expect(
      isVisibleMutatingToolCall({ capability: "save_competitor_feed" }),
    ).toBe(true);
    expect(
      isVisibleMutatingToolCall({ capability: "update_social_posts" }),
    ).toBe(true);
    expect(
      isVisibleMutatingToolCall({
        capability: "investor_warm_paths",
        input: {
          contactId: "01960001-0001-7001-8001-000000000099",
          research: true,
        },
      }),
    ).toBe(true);
  });
});

describe("extractCustomScheduleCandidateText", () => {
  it("returns null for empty, silent sentinels, SILENT narratives, and bare CLARIFY", () => {
    expect(extractCustomScheduleCandidateText(null)).toBeNull();
    expect(extractCustomScheduleCandidateText("Nothing to add.")).toBeNull();
    expect(
      extractCustomScheduleCandidateText("Nichts hinzuzufügen."),
    ).toBeNull();
    expect(extractCustomScheduleCandidateText("Keine Neuigkeiten.")).toBeNull();
    expect(
      extractCustomScheduleCandidateText(
        JSON.stringify({ kind: "SILENT", message: null }),
      ),
    ).toBeNull();
    expect(
      extractCustomScheduleCandidateText(
        JSON.stringify({
          kind: "CLARIFY",
          message: null,
          question: "APPROVAL",
        }),
      ),
    ).toBeNull();
  });

  it("extracts plain text and REPORT narrative messages", () => {
    expect(
      extractCustomScheduleCandidateText("Keine neuen Marketingänderungen."),
    ).toBe("Keine neuen Marketingänderungen.");
    expect(
      extractCustomScheduleCandidateText(
        JSON.stringify({
          kind: "REPORT",
          message: "Keine neuen Marketingänderungen.",
        }),
      ),
    ).toBe("Keine neuen Marketingänderungen.");
  });
});

describe("readLastDeliveredScheduleMessage", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    envState.split = false;
  });

  it("queries only PUBLISHED FINAL non-SILENT deliveries on today's layout without touching raw SQL", async () => {
    const sentAt = new Date("2026-12-02T09:00:00.000Z");
    const previousTurnId = "01960001-0001-7001-8001-000000000019";
    scheduleRunFindFirstMock.mockResolvedValue({
      scheduledFor: sentAt,
      turnId: previousTurnId,
    });
    turnFindUniqueMock.mockResolvedValue({
      finalAnswer: "Arvemo Update: Neue Kampagne live.",
    });

    const result = await readLastDeliveredScheduleMessage(
      testNetworkScope(),
      SCHEDULE_ID,
      TURN_ID,
    );

    expect(result).toEqual({
      scheduledFor: sentAt,
      text: "Arvemo Update: Neue Kampagne live.",
    });
    expect(scheduleRunFindFirstMock).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          scheduleId: SCHEDULE_ID,
          turnId: { not: null, notIn: [TURN_ID] },
          turn: {
            deliveries: {
              some: {
                status: "PUBLISHED",
                purpose: "FINAL",
                OR: [{ reason: null }, { reason: { not: "SILENT" } }],
              },
            },
          },
        }),
        orderBy: { scheduledFor: "desc" },
        select: { scheduledFor: true, turnId: true },
      }),
    );
    expect(turnFindUniqueMock).toHaveBeenCalledWith({
      where: { id: previousTurnId },
      select: { finalAnswer: true },
    });
    expect(queryRawMock).not.toHaveBeenCalled();
  });

  it("skips the sokoBotTurn lookup when no prior delivered run exists on today's layout", async () => {
    scheduleRunFindFirstMock.mockResolvedValue(null);

    const result = await readLastDeliveredScheduleMessage(
      testNetworkScope(),
      SCHEDULE_ID,
      TURN_ID,
    );

    expect(result).toBeNull();
    expect(scheduleRunFindFirstMock).toHaveBeenCalledTimes(1);
    expect(turnFindUniqueMock).not.toHaveBeenCalled();
    expect(queryRawMock).not.toHaveBeenCalled();
  });

  it("uses scope.sharedDb.$queryRaw on split layout instead of global prisma.$queryRaw", async () => {
    const sentAt = new Date("2026-12-02T09:00:00.000Z");
    envState.split = true;
    const scopeQueryRaw = vi
      .fn()
      .mockResolvedValue([
        { scheduledFor: sentAt, finalAnswer: "Split layout update." },
      ]);
    const baseScope = createNetworkScope("mainnet");
    const splitScope: typeof baseScope = Object.defineProperty(
      Object.create(baseScope),
      "sharedDb",
      { value: { ...baseScope.sharedDb, $queryRaw: scopeQueryRaw } },
    );

    const result = await readLastDeliveredScheduleMessage(
      splitScope,
      SCHEDULE_ID,
      TURN_ID,
    );

    expect(result).toEqual({
      scheduledFor: sentAt,
      text: "Split layout update.",
    });
    expect(scopeQueryRaw).toHaveBeenCalledTimes(1);
    expect(queryRawMock).not.toHaveBeenCalled();
    expect(scheduleRunFindFirstMock).not.toHaveBeenCalled();
    expect(turnFindUniqueMock).not.toHaveBeenCalled();
  });
});

describe("evaluateCustomScheduleNovelty & evaluateCustomScheduleTurnNovelty", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    envState.split = false;
    toolCallFindManyMock.mockResolvedValue([]);
    scheduleRunFindFirstMock.mockResolvedValue(null);
    turnFindUniqueMock.mockResolvedValue(null);
  });

  it("suppresses German no-op marketing check repeating the same old unanswered question", async () => {
    const previousSentAt = new Date("2026-12-02T09:20:00.000Z");
    const previousText =
      "Arvemo-Marketing-Check: Keine neuen Änderungen. Offene Frage von Dienstag: Sollen wir das LinkedIn-Budget um 20% erhöhen?";
    const candidateText =
      "Keine neuen Marketingänderungen seit dem letzten Check. Weiterhin offen seit Dienstag: Sollen wir das LinkedIn-Budget um 20% erhöhen?";

    scheduleRunFindUniqueMock.mockResolvedValue({
      scheduleId: SCHEDULE_ID,
      schedule: {
        name: "Arvemo-Marketing-Check alle 20 Minuten",
        prompt:
          "Prüfe alle 20 Minuten ob es Neuigkeiten im Arvemo Marketing gibt.",
        systemKey: null,
      },
    });
    // Read-only checks plus internal memory update still go through novelty gate.
    toolCallFindManyMock.mockResolvedValue([
      { capability: "list_tasks", input: {}, disposition: null },
      { capability: "update_memory", input: {}, disposition: "APPLIED" },
    ]);
    scheduleRunFindFirstMock.mockResolvedValue({
      scheduledFor: previousSentAt,
      turnId: "01960001-0001-7001-8001-000000000019",
    });
    turnFindUniqueMock.mockResolvedValue({
      finalAnswer: previousText,
    });
    askSmallModelMock.mockResolvedValue({
      output: {
        shouldPost: false,
        reason:
          "Repeats no new marketing changes and the exact same open question already sent.",
      },
      costUsd: 0.0002,
    });

    const verdict = await evaluateCustomScheduleTurnNovelty({
      scope: testNetworkScope(),
      turnId: TURN_ID,
      source: "SCHEDULE",
      parentTurnId: null,
      finalAnswer: candidateText,
    });

    expect(verdict.shouldPost).toBe(false);
    expect(askSmallModelMock).toHaveBeenCalledTimes(1);
    const call = askSmallModelMock.mock.calls[0]?.[0];
    expect(call?.label).toBe("custom-schedule-novelty");
    expect(JSON.parse(call?.prompt)).toEqual({
      scheduleName: "Arvemo-Marketing-Check alle 20 Minuten",
      schedulePrompt:
        "Prüfe alle 20 Minuten ob es Neuigkeiten im Arvemo Marketing gibt.",
      candidateMessage: candidateText,
      previousDelivered: {
        sentAt: previousSentAt.toISOString(),
        text: previousText,
      },
    });
  });

  it("passes through genuinely new findings", async () => {
    scheduleRunFindUniqueMock.mockResolvedValue({
      scheduleId: SCHEDULE_ID,
      schedule: {
        name: "Arvemo-Marketing-Check alle 20 Minuten",
        prompt:
          "Prüfe alle 20 Minuten ob es Neuigkeiten im Arvemo Marketing gibt.",
        systemKey: null,
      },
    });
    askSmallModelMock.mockResolvedValue({
      output: {
        shouldPost: true,
        reason: "Reports a new campaign approval reply from Lisa.",
      },
      costUsd: 0.0002,
    });

    const verdict = await evaluateCustomScheduleTurnNovelty({
      scope: testNetworkScope(),
      turnId: TURN_ID,
      source: "SCHEDULE",
      parentTurnId: null,
      finalAnswer:
        "Neu bei Arvemo: Lisa hat gerade das neue LinkedIn-Creative freigegeben.",
    });

    expect(verdict.shouldPost).toBe(true);
    expect(askSmallModelMock).toHaveBeenCalledTimes(1);
  });

  it("passes through explicit unconditional reminders", async () => {
    askSmallModelMock.mockResolvedValue({
      output: {
        shouldPost: true,
        reason: "Schedule asks for an unconditional daily reminder.",
      },
      costUsd: 0.0002,
    });

    const verdict = await evaluateCustomScheduleNovelty({
      scheduleName: "Daily standup reminder",
      schedulePrompt:
        "Remind me every weekday at 9am to join the team standup, always send the reminder.",
      candidateMessage: "Reminder: team standup starts in 5 minutes.",
      previousDelivered: {
        scheduledFor: new Date("2026-12-01T08:55:00.000Z"),
        text: "Reminder: team standup starts in 5 minutes.",
      },
    });

    expect(verdict.shouldPost).toBe(true);
  });

  it("always posts without calling the classifier when the turn committed a visible mutating tool call", async () => {
    scheduleRunFindUniqueMock.mockResolvedValue({
      scheduleId: SCHEDULE_ID,
      schedule: {
        name: "Arvemo-Marketing-Check alle 20 Minuten",
        prompt: "Check marketing and create tasks when needed.",
        systemKey: null,
      },
    });
    toolCallFindManyMock.mockResolvedValue([
      { capability: "create_task", input: {}, disposition: "APPLIED" },
    ]);

    const verdict = await evaluateCustomScheduleTurnNovelty({
      scope: testNetworkScope(),
      turnId: TURN_ID,
      source: "SCHEDULE",
      parentTurnId: null,
      finalAnswer: "Created a follow-up task for the Arvemo campaign.",
    });

    expect(verdict).toEqual({ shouldPost: true, reason: "committed_write" });
    expect(askSmallModelMock).not.toHaveBeenCalled();
  });

  it("never runs on built-in system schedules (systemKey !== null)", async () => {
    scheduleRunFindUniqueMock.mockResolvedValue({
      scheduleId: SCHEDULE_ID,
      schedule: {
        name: "Daily stand-up",
        prompt: "Daily stand-up.",
        systemKey: "standup",
      },
    });

    const verdict = await evaluateCustomScheduleTurnNovelty({
      scope: testNetworkScope(),
      turnId: TURN_ID,
      source: "SCHEDULE",
      parentTurnId: null,
      finalAnswer: "Morning brief: 2 meetings today.",
    });

    expect(verdict).toEqual({ shouldPost: true, reason: "system_schedule" });
    expect(toolCallFindManyMock).not.toHaveBeenCalled();
    expect(askSmallModelMock).not.toHaveBeenCalled();
  });

  it("never runs on non-SCHEDULE turns, background child turns, or already-silent answers", async () => {
    expect(
      await evaluateCustomScheduleTurnNovelty({
        scope: testNetworkScope(),
        turnId: TURN_ID,
        source: "CHAT",
        parentTurnId: null,
        finalAnswer: "Keine neuen Marketingänderungen.",
      }),
    ).toEqual({ shouldPost: true, reason: "not_custom_schedule" });

    expect(
      await evaluateCustomScheduleTurnNovelty({
        scope: testNetworkScope(),
        turnId: TURN_ID,
        source: "SCHEDULE",
        parentTurnId: "parent-turn-1",
        finalAnswer: "Keine neuen Marketingänderungen.",
      }),
    ).toEqual({ shouldPost: true, reason: "not_custom_schedule" });

    expect(
      await evaluateCustomScheduleTurnNovelty({
        scope: testNetworkScope(),
        turnId: TURN_ID,
        source: "SCHEDULE",
        parentTurnId: null,
        finalAnswer: "Nichts hinzuzufügen.",
      }),
    ).toEqual({ shouldPost: true, reason: "already_silent" });

    expect(scheduleRunFindUniqueMock).not.toHaveBeenCalled();
    expect(askSmallModelMock).not.toHaveBeenCalled();
  });

  it("fails open when askSmallModel throws so real updates are never swallowed", async () => {
    askSmallModelMock.mockRejectedValue(new Error("AI gateway timeout"));

    const verdict = await evaluateCustomScheduleNovelty({
      scheduleName: "Arvemo check",
      schedulePrompt: "Check Arvemo",
      candidateMessage: "Keine neuen Änderungen.",
      previousDelivered: null,
    });

    expect(verdict).toEqual({ shouldPost: true, reason: "classifier_error" });
  });
});
