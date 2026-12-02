import { SokoBotScheduleRunStatus, SokoBotStatus } from "@sokosumi/database";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { SokoBotValidationError } from "@/services/soko-bot-control-plane.service";
import { scheduleRetryInput } from "./soko-bot-admin-retry.service";

const buildScheduledSystemBeatMock = vi.hoisted(() => vi.fn());

vi.mock("@/services/soko-bot-scheduled-beat.service", () => ({
  buildScheduledSystemBeat: buildScheduledSystemBeatMock,
}));

type RetryBot = Parameters<typeof scheduleRetryInput>[0];
type RetryRun = Parameters<typeof scheduleRetryInput>[1];

const NOW = new Date("2026-12-01T08:00:00.000Z");

function makeBot(overrides: Partial<RetryBot> = {}): RetryBot {
  return {
    id: "01960000-0000-7000-8000-000000000001",
    createdAt: NOW,
    updatedAt: NOW,
    archivedAt: null,
    deletedAt: null,
    userId: "user-owner",
    projectId: null,
    createdByUserId: "user-owner",
    sharedRoomId: null,
    workspaceId: "01960000-0000-7000-8000-000000000002",
    ingestTimezone: "America/Los_Angeles",
    sandboxSetupCommands: [],
    followWholeBoard: true,
    joinsTeamStandup: false,
    leftTeamStandupAt: null,
    shareWorkContextInStandup: true,
    proactivePaused: false,
    proactiveDailyLimit: 20,
    mailAutoRead: false,
    lastBriefingAt: null,
    avatarImageUrl: null,
    avatarCode: null,
    name: "Joseph",
    avatarSeed: null,
    versionId: "v40",
    personalityTone: null,
    personalityDetail: null,
    personalityStyle: null,
    status: SokoBotStatus.IDLE,
    adminPausedAt: null,
    eveSessionId: null,
    runtimeVersion: null,
    runtimeDeployment: null,
    lastSandboxId: null,
    lastSandboxStatus: null,
    memoryVersion: 1,
    memoryHash: null,
    lastActivityAt: NOW,
    lastTurnAt: NOW,
    lastSucceededAt: NOW,
    lastFailedAt: null,
    consecutiveTurnFailures: 0,
    lastPolledAt: null,
    lastInboxMessageAt: null,
    lastSeenInboxAt: null,
    consecutivePollErrors: 0,
    ...overrides,
  };
}

function makeRun(
  overrides: {
    prompt?: string | null;
    turnId?: string | null;
    turn?: RetryRun["turn"];
    schedule?: Partial<RetryRun["schedule"]>;
  } = {},
): RetryRun {
  const barePrompt = "Monthly review bare schedule prompt.";
  return {
    id: "01960000-0000-7000-8000-000000000010",
    createdAt: NOW,
    updatedAt: NOW,
    scheduleId: "01960000-0000-7000-8000-000000000011",
    turnId: overrides.turnId ?? null,
    turn: overrides.turn ?? null,
    prompt: overrides.prompt !== undefined ? overrides.prompt : barePrompt,
    scheduledFor: NOW,
    status: SokoBotScheduleRunStatus.FAILED,
    attempt: 1,
    leaseToken: null,
    leaseExpiresAt: null,
    errorKind: "upstream",
    errorDetail: "buildScheduledSystemBeat failed",
    completedAt: NOW,
    schedule: {
      id: "01960000-0000-7000-8000-000000000011",
      createdAt: NOW,
      updatedAt: NOW,
      network: "mainnet",
      preprodGeneration: null,
      sokoBotId: "01960000-0000-7000-8000-000000000001",
      requestedByUserId: "user-owner",
      workspaceId: "01960000-0000-7000-8000-000000000002",
      name: "Monthly review",
      enabled: true,
      timezone: "America/Los_Angeles",
      cronExpression: "0 9 1 * *",
      runOnce: false,
      prompt: barePrompt,
      legacyScheduleId: null,
      systemKey: "monthly-review",
      capabilityNames: [],
      authority: null,
      nextRunAt: NOW,
      lastRunAt: NOW,
      consecutiveFailures: 1,
      completedRuns: 0,
      taskId: null,
      jobId: null,
      ...overrides.schedule,
    },
  };
}

describe("scheduleRetryInput built-in system rhythm beat rebuild", () => {
  beforeEach(() => {
    buildScheduledSystemBeatMock.mockReset();
  });

  it("rebuilds the beat packet on admin retry when a monthly-review failed with turnId null and bare schedule prompt", async () => {
    const rebuiltMessage =
      'Monthly review. From the packet below ("Last 31 days in numbers").\n\n## Last 31 days in numbers\n- Tasks created: 18';
    buildScheduledSystemBeatMock.mockResolvedValue({
      message: rebuiltMessage,
      nudgeKeys: [],
      skip: false,
    });
    const bot = makeBot();
    const run = makeRun();

    const retryInput = await scheduleRetryInput(bot, run, null);

    expect(buildScheduledSystemBeatMock).toHaveBeenCalledWith(
      bot,
      "monthly-review",
      NOW,
      run.schedule.prompt,
    );
    expect(retryInput.message).toBe(rebuiltMessage);
    expect(retryInput.presetRoute?.systemKey).toBe("monthly-review");
  });

  it("throws SokoBotValidationError cleanly when buildScheduledSystemBeat skips on retry", async () => {
    buildScheduledSystemBeatMock.mockResolvedValue({
      message: "",
      nudgeKeys: [],
      skip: true,
    });
    const bot = makeBot();
    const run = makeRun({
      prompt: null,
      schedule: { systemKey: "follow-ups", name: "Follow-up chaser" },
    });

    await expect(scheduleRetryInput(bot, run, null)).rejects.toThrow(
      new SokoBotValidationError("Nothing to brief for follow-ups retry"),
    );
  });

  it("keeps the saved beat packet without rebuilding when attempt 1 already built it or on bound replay", async () => {
    const savedBeat =
      "Monthly review.\n\n## Last 31 days in numbers\n- Tasks created: 9";
    const bot = makeBot();

    const failedAfterTurn = makeRun({
      turnId: "01960000-0000-7000-8000-000000000099",
      prompt: savedBeat,
    });
    const afterTurnInput = await scheduleRetryInput(bot, failedAfterTurn, null);
    expect(buildScheduledSystemBeatMock).not.toHaveBeenCalled();
    expect(afterTurnInput.message).toBe(savedBeat);

    const boundReplay = makeRun({
      turnId: "01960000-0000-7000-8000-000000000099",
      prompt: savedBeat,
    });
    const boundInput = await scheduleRetryInput(
      bot,
      boundReplay,
      "01960000-0000-7000-8000-000000000099",
    );
    expect(buildScheduledSystemBeatMock).not.toHaveBeenCalled();
    expect(boundInput.message).toBe(savedBeat);
  });

  it("does not call buildScheduledSystemBeat for custom user schedules", async () => {
    const bot = makeBot();
    const customRun = makeRun({
      prompt: "Send me a weekly digest",
      schedule: {
        systemKey: null,
        name: "Weekly digest",
        prompt: "Send me a weekly digest",
        capabilityNames: ["list_tasks"],
      },
    });

    const retryInput = await scheduleRetryInput(bot, customRun, null);

    expect(buildScheduledSystemBeatMock).not.toHaveBeenCalled();
    expect(retryInput.message).toBe("Send me a weekly digest");
  });
});
