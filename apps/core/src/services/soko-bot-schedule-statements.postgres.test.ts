/**
 * Ticket 54, slice 14: the raw statements that name a Soko Bot schedule table
 * (S1 to S5 of the slice's brief), each driven once through the function that
 * sends it, on today's layout. With SCHEDULE_STATEMENTS_OUT set, every
 * statement the pool sends during a call is written there with its bound
 * values, one JSON file per call, so two checkouts' outputs compare with
 * `diff -r`. Ids are replaced by their order of first appearance; the clock is
 * fixed. Imports only what `origin/main` has, so the same file runs on both.
 */

import { randomUUID } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  afterAll,
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import { applyJobRules } from "@/helpers/user-deletion-crossing-rules";
import { findTransactionHistoryPage } from "@/lib/credits/history";
import { createNetworkScope } from "@/lib/db/network-scope";
import prisma from "@/lib/db/prisma";
import { recordStatements } from "@/test/record-statements";
import { onSplitLayout } from "@/test/split-layout";

vi.mock("@/services/soko-bot-proactive.service", async (original) => ({
  ...(await original<object>()),
  proactiveGate: async () => ({ ok: true, usedToday: 0, limit: 1_000 }),
}));

import { sokoBotControlPlane } from "./soko-bot-control-plane.service";
import {
  createSokoBotSchedule,
  disableScheduleIfCountLimitMet,
  purgeSokoBotSchedules,
  SOKO_BOT_SCHEDULE_RETENTION_MS,
  updateSokoBotSchedule,
} from "./soko-bot-schedule.service";
import { SokoBotSchedulesSyncService } from "./soko-bot-schedules-sync.service";

const enabled =
  process.env.RUN_DATABASE_INTEGRATION_TESTS === "true" &&
  process.env.DATABASE_URL?.startsWith("postgres") &&
  !onSplitLayout;
const OUT = process.env.SCHEDULE_STATEMENTS_OUT;
const NOW = new Date("2030-01-07T00:30:00.000Z");
const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;

/** Runs `run`, writing every statement it sent to OUT; returns its result. */
async function recorded<T>(name: string, run: () => Promise<T>): Promise<T> {
  const recorder = recordStatements();
  let result: T;
  try {
    result = await run();
  } finally {
    recorder.restore();
  }
  const statements = recorder.texts.map((text, index) => ({
    text,
    values: recorder.statements[index],
  }));
  if (OUT) {
    const ids = new Map<string, string>();
    const json = JSON.stringify(
      statements,
      (_, value) => (typeof value === "bigint" ? `${value}n` : value),
      2,
    ).replace(UUID, (id) => {
      const key = id.toLowerCase();
      if (!ids.has(key)) ids.set(key, `<id ${ids.size + 1}>`);
      return ids.get(key) as string;
    });
    mkdirSync(OUT, { recursive: true });
    writeFileSync(join(OUT, `${name}.json`), `${json}\n`);
  }
  return result;
}

describe.skipIf(!enabled)("Soko Bot schedule raw statements", () => {
  let userId: string;
  let workspaceId: string;
  let botId: string;
  let scheduleId: string;

  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(NOW);
    userId = randomUUID();
    await prisma.user.create({
      data: {
        id: userId,
        name: "Schedule owner",
        email: `${userId}@example.test`,
        emailVerified: true,
        createdAt: new Date(),
        updatedAt: new Date(),
      },
    });
    workspaceId = (await prisma.workspace.create({ data: { userId } })).id;
    botId = (
      await prisma.sokoBot.create({
        data: { userId, workspaceId, proactiveDailyLimit: 10_000 },
      })
    ).id;
    scheduleId = (
      await createSokoBotSchedule({
        network: "mainnet",
        userId,
        workspaceId,
        name: "Hourly check",
        timezone: "UTC",
        cronExpression: "0 * * * *",
        prompt: "Check in.",
      })
    ).id;
    // Each run's turn finishes at once, the way a settled duplicate does.
    vi.spyOn(sokoBotControlPlane, "startTurn").mockImplementation(
      async (input) => {
        const turn = await prisma.sokoBotTurn.create({
          data: {
            sokoBotId: botId,
            requestedByUserId: userId,
            workspaceId,
            source: "SCHEDULE",
            status: "COMPLETED",
            clientTurnId: input.clientTurnId,
            userMessage: input.message,
            capabilityNames: [],
            deadlineAt: new Date(Date.now() + 60 * 60 * 1_000),
          },
        });
        return {
          turnId: turn.id,
          sokoBotId: botId,
          sessionId: "fixture",
          status: "COMPLETED",
          route: "DELEGATE_TASK",
          capabilities: [],
          duplicate: true,
        };
      },
    );
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    vi.useRealTimers();
    await prisma.sokoBotWatch.deleteMany({ where: { sokoBotId: botId } });
    await prisma.sokoBotSchedule.deleteMany({ where: { sokoBotId: botId } });
    await prisma.sokoBotTurn.deleteMany({ where: { sokoBotId: botId } });
    await prisma.task.deleteMany({ where: { workspaceId } });
    await prisma.sokoBot.deleteMany({ where: { id: botId } });
    await prisma.workspace.deleteMany({ where: { id: workspaceId } });
    await prisma.user.deleteMany({ where: { id: userId } });
  });

  afterAll(async () => {
    await prisma.$disconnect();
  });

  it("S1: locks the schedule row before an update", async () => {
    await recorded("s1-update", () =>
      updateSokoBotSchedule({
        network: "mainnet",
        userId,
        scheduleId,
        name: "Renamed check",
      }),
    );
    expect(
      await prisma.sokoBotSchedule.findUnique({
        where: { id: scheduleId },
        select: { name: true },
      }),
    ).toEqual({ name: "Renamed check" });
  });

  it("S1: locks the schedule row before a run change", async () => {
    await recorded("s1-run-change", () =>
      updateSokoBotSchedule({
        network: "mainnet",
        userId,
        scheduleId,
        run: {
          originalAt: "2030-01-07T02:00:00.000Z",
          expectedAt: "2030-01-07T02:00:00.000Z",
          action: "skip",
        },
      }),
    );
    expect(
      await prisma.sokoBotScheduleRunChange.count({ where: { scheduleId } }),
    ).toBe(1);
  });

  it("S1: locks the schedule row before the stop-rule check", async () => {
    // No stop rule: it locks, reads, and leaves the schedule on.
    expect(
      await recorded("s1-stop-rule", () =>
        disableScheduleIfCountLimitMet(
          createNetworkScope("mainnet"),
          scheduleId,
          NOW,
        ),
      ),
    ).toBe(false);
  });

  it("S2: purges a spent one-time schedule and a finished Task's schedules, and retires a protected one", async () => {
    const old = new Date(NOW.getTime() - 2 * SOKO_BOT_SCHEDULE_RETENTION_MS);
    const task = await prisma.task.create({
      data: { workspaceId, name: "Watched", status: "COMPLETED" },
      select: { id: true },
    });
    const base = {
      sokoBotId: botId,
      workspaceId,
      requestedByUserId: userId,
      network: "mainnet",
      timezone: "UTC",
      cronExpression: "0 * * * *",
      prompt: "Follow up.",
      nextRunAt: NOW,
    };
    await prisma.sokoBotSchedule.create({
      data: {
        ...base,
        name: "Spent reminder",
        runOnce: true,
        enabled: false,
        lastRunAt: old,
        updatedAt: old,
      },
    });
    await prisma.sokoBotSchedule.create({
      data: { ...base, name: "Watched Task", taskId: task.id },
    });
    const protectedSchedule = await prisma.sokoBotSchedule.create({
      data: { ...base, name: "Protected watch", taskId: task.id },
      select: { id: true },
    });
    const turn = await prisma.sokoBotTurn.create({
      data: {
        sokoBotId: botId,
        requestedByUserId: userId,
        workspaceId,
        source: "SCHEDULE",
        status: "COMPLETED",
        clientTurnId: randomUUID(),
        userMessage: "watch",
        capabilityNames: [],
        deadlineAt: NOW,
      },
      select: { id: true },
    });
    await prisma.sokoBotWatch.create({
      data: {
        sokoBotId: botId,
        turnId: turn.id,
        kind: "task",
        targetId: task.id,
        then: "Follow up.",
        expiresAt: new Date(NOW.getTime() + 60 * 60 * 1_000),
        authority: { scheduleId: protectedSchedule.id },
      },
    });
    await recorded("s2-purge", () =>
      purgeSokoBotSchedules(createNetworkScope("mainnet"), NOW),
    );
    expect(
      await prisma.sokoBotSchedule.findMany({
        where: { sokoBotId: botId },
        select: { name: true, enabled: true, runOnce: true },
        orderBy: { name: "asc" },
      }),
    ).toEqual([
      { name: "Hourly check", enabled: true, runOnce: false },
      { name: "Protected watch", enabled: false, runOnce: true },
    ]);
  });

  it("S3: the cron locks a due custom schedule before it claims the occurrence", async () => {
    vi.setSystemTime(new Date("2030-01-07T01:00:05.000Z"));
    let budget = 3;
    await recorded("s3-claim", () =>
      new SokoBotSchedulesSyncService().syncDueSchedules(
        createNetworkScope("mainnet"),
        {
          shouldContinue: () => budget-- > 0,
        },
      ),
    );
    expect(
      await prisma.sokoBotScheduleRun.findMany({
        where: { scheduleId },
        select: { scheduledFor: true },
      }),
    ).toEqual([{ scheduledFor: new Date("2030-01-07T01:00:00.000Z") }]);
  });

  it("S4: an account deletion leaves the schedules of the Jobs it removed to their key", async () => {
    expect(
      Object.keys(
        await recorded("s4-job-rules", () =>
          prisma.$transaction((tx) =>
            applyJobRules(tx, "mainnet", [randomUUID()]),
          ),
        ),
      ),
    ).not.toContain("soko_bot_schedule.jobId");
  });

  it("S5: the ledger joins a turn to its schedule run and schedule", async () => {
    const organizationId = randomUUID();
    const page = await recorded("s5-ledger", () =>
      findTransactionHistoryPage(
        {
          billingScope: createNetworkScope("mainnet"),
          scope: "workspace",
          userContext: { source: "context", userId, organizationId },
          workspaceContext: { workspaceId, userId: null, organizationId },
        },
        { take: 10 },
      ),
    );
    expect(page).toEqual({ rows: [], hasMore: false });
  });
});
