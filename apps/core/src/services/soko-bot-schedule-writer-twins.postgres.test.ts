/**
 * Ticket 54, slice 15b: the twin test. On the split layout a shared-side
 * transaction reaches a schedule table by raw SQL, and the Network's client
 * can still run the Prisma call each raw statement replaces. Each case seeds
 * the same rows once, runs the Prisma call on the Network's client and the raw
 * statement on a shared-side transaction, each rolled back, and requires the
 * returned value and every row of the three schedule tables to be equal.
 *
 * Hostile rows: an authority that is NULL and one that is a nested object; an
 * empty and a five-element capability list; names with `%`, `_` and mixed
 * case, which the name match reads literally; two schedules of one name on one
 * bot; a schedule of another member on a shared bot; a built-in rhythm; ten
 * active schedules and one disabled; a run change on the same `originalAt`;
 * a one-time schedule that ran.
 */

import { randomUUID } from "node:crypto";
import type { Prisma } from "@sokosumi/database";
import { netTable } from "@sokosumi/database/sql-tables";
import {
  afterAll,
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { createNetworkScope, type NetworkDb } from "@/lib/db/network-scope";
import prisma from "@/lib/db/prisma";
import {
  authorityScheduleReads,
  isScheduleRowRevoked,
} from "@/lib/soko-bot/owner-authority";
import { taintScheduleReads } from "@/lib/soko-bot/owner-schedule-taint";
import { onSplitLayout } from "@/test/split-layout";

import { scheduleScopeReads } from "./soko-bot-runtime/schedule-scope";
import { scheduleStatements as sql } from "./soko-bot-schedule.service";

const enabled =
  process.env.RUN_DATABASE_INTEGRATION_TESTS === "true" &&
  process.env.DATABASE_URL?.startsWith("postgres") &&
  onSplitLayout;
const NOW = new Date("2030-01-07T00:30:00.000Z");
const ORIGINAL = new Date("2030-01-07T02:00:00.000Z");

class Rolled<T> extends Error {
  constructor(
    readonly value: T,
    readonly rows: unknown,
  ) {
    super("rolled back");
  }
}

describe.skipIf(!enabled)("Soko Bot schedule raw statements, twin test", () => {
  const scope = createNetworkScope("mainnet");
  const net = () => scope.networkDb;
  let ownerId: string;
  let memberId: string;
  let workspaceId: string;
  let botId: string;
  let sharedBotId: string;
  let turnId: string;
  let plainId: string;
  let nestedId: string;
  let ranId: string;
  let builtInId: string;
  let sharedScheduleId: string;
  let disabledId: string;

  const base = () => ({
    network: "mainnet",
    sokoBotId: botId,
    requestedByUserId: ownerId,
    workspaceId,
    timezone: "UTC",
    cronExpression: "0 * * * *",
    prompt: "Check in.",
    nextRunAt: new Date("2030-01-08T00:00:00.000Z"),
  });

  beforeEach(async () => {
    ownerId = randomUUID();
    memberId = randomUUID();
    for (const id of [ownerId, memberId])
      await prisma.user.create({
        data: {
          id,
          name: "Twin user",
          email: `${id}@example.test`,
          emailVerified: true,
          createdAt: new Date(),
          updatedAt: new Date(),
        },
      });
    workspaceId = (await prisma.workspace.create({ data: { userId: ownerId } }))
      .id;
    botId = (
      await prisma.sokoBot.create({
        data: { userId: ownerId, workspaceId, projectId: null },
      })
    ).id;
    sharedBotId = (
      await prisma.sokoBot.create({ data: { userId: null, workspaceId } })
    ).id;
    turnId = (
      await prisma.sokoBotTurn.create({
        data: {
          sokoBotId: botId,
          requestedByUserId: ownerId,
          workspaceId,
          source: "SCHEDULE",
          status: "RUNNING",
          clientTurnId: `schedule:${randomUUID()}:slot`,
          userMessage: "Work.",
          capabilityNames: [],
          deadlineAt: new Date(NOW.getTime() + 3_600_000),
        },
      })
    ).id;
    const db = net();
    plainId = (
      await db.sokoBotSchedule.create({
        data: { ...base(), name: "Plain" },
      })
    ).id;
    nestedId = (
      await db.sokoBotSchedule.create({
        data: {
          ...base(),
          name: "Nested",
          capabilityNames: ["a", "b", "c", "d", "e"],
          authority: {
            origin: "owner",
            deep: { list: [1, "two", { three: null }], flag: true },
          },
        },
      })
    ).id;
    for (const name of [
      "50% off_deal",
      "MiXed Case",
      "Twin",
      "Twin",
      "Filler 1",
      "Filler 2",
      "Filler 3",
      "Filler 4",
    ])
      await db.sokoBotSchedule.create({
        data: { ...base(), name, prompt: `Prompt of ${name}` },
      });
    disabledId = (
      await db.sokoBotSchedule.create({
        data: { ...base(), name: "Disabled", enabled: false },
      })
    ).id;
    builtInId = (
      await db.sokoBotSchedule.create({
        data: { ...base(), name: "Standup", systemKey: "standup" },
      })
    ).id;
    ranId = (
      await db.sokoBotSchedule.create({
        data: {
          ...base(),
          name: "Ran once",
          runOnce: true,
          enabled: false,
          lastRunAt: new Date("2030-01-06T00:00:00.000Z"),
        },
      })
    ).id;
    sharedScheduleId = (
      await db.sokoBotSchedule.create({
        data: {
          ...base(),
          sokoBotId: sharedBotId,
          requestedByUserId: memberId,
          name: "Shared member's",
        },
      })
    ).id;
    await db.sokoBotScheduleRunChange.create({
      data: { scheduleId: plainId, originalAt: ORIGINAL, scheduledAt: NOW },
    });
    await db.sokoBotScheduleRunChange.create({
      data: {
        scheduleId: plainId,
        originalAt: new Date("2030-01-07T03:00:00.000Z"),
        scheduledAt: null,
      },
    });
    await db.sokoBotScheduleRun.create({
      data: {
        scheduleId: plainId,
        scheduledFor: ORIGINAL,
        status: "CLAIMED",
        turnId,
        prompt: "Check in.",
      },
    });
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(NOW);
  });

  afterEach(async () => {
    vi.useRealTimers();
    await net().sokoBotSchedule.deleteMany({
      where: { sokoBotId: { in: [botId, sharedBotId] } },
    });
    await prisma.sokoBotTurn.deleteMany({ where: { sokoBotId: botId } });
    await prisma.sokoBot.deleteMany({
      where: { id: { in: [botId, sharedBotId] } },
    });
    await prisma.workspace.deleteMany({ where: { id: workspaceId } });
    await prisma.user.deleteMany({
      where: { id: { in: [ownerId, memberId] } },
    });
  });

  afterAll(async () => {
    await prisma.$disconnect();
  });

  /** Every row of the three tables of these bots, without what a database or a generator chooses. */
  const dump = async (tx: Pick<Prisma.TransactionClient, "$queryRaw">) => {
    const bots = [botId, sharedBotId];
    const strip = (rows: Record<string, unknown>[], keep: string[] = []) =>
      rows
        .map((row) =>
          Object.fromEntries(
            Object.entries(row).filter(
              ([key]) =>
                keep.includes(key) || !["id", "createdAt"].includes(key),
            ),
          ),
        )
        .sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));
    const schedules = await tx.$queryRaw<Record<string, unknown>[]>`
      SELECT * FROM ${netTable("mainnet", "soko_bot_schedule")}
      WHERE "sokoBotId" = ANY(${bots}::uuid[])`;
    const ids = schedules.map((row) => row.id as string);
    const runs = await tx.$queryRaw<Record<string, unknown>[]>`
      SELECT * FROM ${netTable("mainnet", "soko_bot_schedule_run")}
      WHERE "scheduleId" = ANY(${ids}::uuid[])`;
    const changes = await tx.$queryRaw<Record<string, unknown>[]>`
      SELECT * FROM ${netTable("mainnet", "soko_bot_schedule_run_change")}
      WHERE "scheduleId" = ANY(${ids}::uuid[])`;
    return {
      schedules: strip(schedules),
      runs: strip(runs),
      changes: strip(changes),
    };
  };

  const viaPrisma = async <T>(run: (db: NetworkDb) => Promise<T>) => {
    try {
      await scope.netTransaction(async (tx) => {
        throw new Rolled(await run(tx), await dump(tx));
      }, "twin");
    } catch (error) {
      if (error instanceof Rolled) return error as Rolled<T>;
      throw error;
    }
    throw new Error("unreachable");
  };
  const viaRaw = async <T>(
    run: (tx: Prisma.TransactionClient) => Promise<T>,
  ) => {
    try {
      await prisma.$transaction(async (tx) => {
        throw new Rolled(await run(tx), await dump(tx));
      });
    } catch (error) {
      if (error instanceof Rolled) return error as Rolled<T>;
      throw error;
    }
    throw new Error("unreachable");
  };

  /** Runs both sides on the same seed; their values (as `shape` reads them) and tables must be equal. */
  const twin = async <T, V = T>(
    prismaCall: (db: NetworkDb) => Promise<T>,
    rawCall: (tx: Prisma.TransactionClient) => Promise<T>,
    shape: (value: T) => V = (value) => value as unknown as V,
  ) => {
    const expected = await viaPrisma(prismaCall);
    const actual = await viaRaw(rawCall);
    expect(shape(actual.value)).toEqual(shape(expected.value));
    expect(actual.rows).toEqual(expected.rows);
    return shape(expected.value);
  };

  const withoutGenerated = <T extends { id: unknown; createdAt: unknown }>(
    row: T,
  ) => {
    const { id, createdAt, ...rest } = row;
    expect(typeof id).toBe("string");
    expect(createdAt).toBeInstanceOf(Date);
    return rest;
  };

  it("reads a bot's built-in rhythm names and counts its active schedules, as the Prisma calls do", async () => {
    const names = await twin(
      (db) =>
        db.sokoBotSchedule.findMany({
          where: { sokoBotId: botId, systemKey: { not: null } },
          select: { name: true },
        }),
      (tx) => sql.readBuiltInRhythmNames(scope, tx, botId),
    );
    expect(names).toEqual([{ name: "Standup" }]);
    const count = await twin(
      (db) =>
        db.sokoBotSchedule.count({
          where: { sokoBotId: botId, enabled: true, systemKey: null },
        }),
      (tx) => sql.countActiveSchedules(scope, tx, botId),
    );
    // Ten active, one disabled, one that ran, one built-in: only the ten count.
    expect(count).toBe(10);
  });

  it.each([
    ["no authority, no tools", undefined, [] as string[]],
    [
      "a nested authority and five tools",
      { origin: "owner", deep: { list: [1, "two", { three: null }] } },
      ["a", "b", "c", "d", "e"],
    ],
  ])(
    "inserts a schedule with %s as the Prisma create does",
    async (_, authority, capabilityNames) => {
      const row = {
        network: "preprod" as const,
        preprodGeneration: 7,
        sokoBotId: botId,
        requestedByUserId: ownerId,
        workspaceId,
        name: "Inserted 100%_x",
        timezone: "Europe/Berlin",
        cronExpression: "5 4 * * *",
        runOnce: true,
        prompt: "New prompt",
        nextRunAt: new Date("2030-02-01T10:00:00.000Z"),
        capabilityNames,
        taskId: null,
        jobId: null,
      };
      const created = await twin(
        async (db) =>
          withoutGenerated(
            await db.sokoBotSchedule.create({
              data: {
                ...row,
                ...(authority === undefined
                  ? {}
                  : { authority: authority as Prisma.InputJsonValue }),
              },
            }),
          ),
        async (tx) =>
          withoutGenerated(
            await sql.insertSchedule(scope, tx, {
              ...row,
              id: randomUUID(),
              authority: authority as never,
            }),
          ),
      );
      expect(created.authority).toEqual(authority ?? null);
      expect(created.capabilityNames).toEqual(capabilityNames);
    },
  );

  it("finds a member's own schedules, a shared bot's, by id and by exact name, as the Prisma reads do", async () => {
    const ownBots = [botId];
    const sorted = <T extends { createdAt: Date; id: string }>(rows: T[]) =>
      [...rows].sort(
        (a, b) =>
          a.createdAt.getTime() - b.createdAt.getTime() ||
          a.id.localeCompare(b.id),
      );
    const own = await twin(
      async (db) =>
        db.sokoBotSchedule.findMany({
          where: { sokoBotId: { in: ownBots }, workspaceId },
          orderBy: [{ createdAt: "asc" }, { id: "asc" }],
        }),
      (tx) =>
        sql.readSchedules(scope, tx, { ownerUserId: ownerId, workspaceId }),
      sorted,
    );
    expect(own.map((row) => row.name)).toContain("50% off_deal");
    expect(own).toHaveLength(13);
    const names = own.filter((row) => row.name.toLowerCase() === "twin");
    expect(names).toHaveLength(2);
    // Another member's bot is not the owner's, and a shared bot is read by its own ids.
    expect(
      await sql.readSchedules(scope, prisma, {
        ownerUserId: memberId,
        workspaceId,
      }),
    ).toEqual([]);
    await twin(
      (db) =>
        db.sokoBotSchedule.findMany({
          where: { sokoBotId: sharedBotId, workspaceId },
          orderBy: [{ createdAt: "asc" }, { id: "asc" }],
        }),
      (tx) =>
        sql.readSchedules(scope, tx, {
          workspaceId,
          sokoBotId: sharedBotId,
        }),
      sorted,
    );
    await twin(
      (db) =>
        db.sokoBotSchedule.findMany({
          where: { id: sharedScheduleId, sokoBotId: sharedBotId },
        }),
      (tx) =>
        sql.readSchedules(scope, tx, {
          id: sharedScheduleId,
          sokoBotId: sharedBotId,
        }),
    );
    // The built-in rhythm and the one that ran are the owner's too.
    expect(own.map((row) => row.id)).toEqual(
      expect.arrayContaining([builtInId, ranId, disabledId]),
    );
  });

  it("reads one schedule and a schedule's run changes", async () => {
    await twin(
      (db) => db.sokoBotSchedule.findUnique({ where: { id: nestedId } }),
      (tx) => sql.readScheduleById(scope, tx, nestedId),
    );
    expect(await sql.readScheduleById(scope, prisma, randomUUID())).toBeNull();
    const changes = await twin(
      (db) =>
        db.sokoBotScheduleRunChange.findMany({
          where: { scheduleId: plainId },
          select: { originalAt: true, scheduledAt: true },
          orderBy: { originalAt: "asc" },
        }),
      (tx) => sql.readRunChanges(scope, tx, plainId),
    );
    expect(changes).toEqual([
      { originalAt: ORIGINAL, scheduledAt: NOW },
      { originalAt: new Date("2030-01-07T03:00:00.000Z"), scheduledAt: null },
    ]);
  });

  it.each([
    ["a rename", { name: "Renamed" }],
    ["a switch off", { enabled: false }],
    [
      "new timing and a recurring schedule",
      {
        timezone: "Asia/Tokyo",
        cronExpression: "1 2 * * *",
        runOnce: false,
        nextRunAt: new Date("2030-03-01T00:00:00.000Z"),
      },
    ],
    ["a re-enable", { enabled: true, consecutiveFailures: 0 }],
    [
      "a prompt, tools and a nested authority",
      {
        prompt: "Changed prompt",
        capabilityNames: [] as string[],
        authority: { origin: "owner", deep: { list: [], flag: false } },
      },
    ],
  ])(
    "updates a schedule with %s as the Prisma update does",
    async (_, edit) => {
      for (const id of [plainId, nestedId, disabledId]) {
        await twin(
          (db) =>
            db.sokoBotSchedule.update({
              where: { id },
              data: edit as Prisma.SokoBotScheduleUpdateInput,
            }),
          (tx) => sql.editSchedule(scope, tx, id, edit as never),
        );
      }
    },
  );

  it("deletes one run change or all of a schedule's, and writes one per original time", async () => {
    await twin(
      (db) =>
        db.sokoBotScheduleRunChange.deleteMany({
          where: { scheduleId: plainId, originalAt: ORIGINAL },
        }),
      async (tx) => {
        await sql.deleteRunChanges(scope, tx, plainId, ORIGINAL);
        return { count: 1 };
      },
    );
    await twin(
      (db) =>
        db.sokoBotScheduleRunChange.deleteMany({
          where: { scheduleId: plainId },
        }),
      async (tx) => {
        await sql.deleteRunChanges(scope, tx, plainId);
        return { count: 2 };
      },
    );
    // A second change for one original time replaces its time: no second row.
    const later = new Date("2030-01-07T03:30:00.000Z");
    await twin(
      (db) =>
        db.sokoBotScheduleRunChange.upsert({
          where: {
            scheduleId_originalAt: {
              scheduleId: plainId,
              originalAt: ORIGINAL,
            },
          },
          create: {
            scheduleId: plainId,
            originalAt: ORIGINAL,
            scheduledAt: later,
          },
          update: { scheduledAt: later },
        }),
      async (tx) => {
        await sql.upsertRunChange(scope, tx, {
          scheduleId: plainId,
          originalAt: ORIGINAL,
          scheduledAt: later,
        });
        return undefined as never;
      },
      () => undefined,
    );
    await twin(
      (db) =>
        db.sokoBotScheduleRunChange.upsert({
          where: {
            scheduleId_originalAt: {
              scheduleId: nestedId,
              originalAt: ORIGINAL,
            },
          },
          create: {
            scheduleId: nestedId,
            originalAt: ORIGINAL,
            scheduledAt: null,
          },
          update: { scheduledAt: null },
        }),
      async (tx) => {
        await sql.upsertRunChange(scope, tx, {
          scheduleId: nestedId,
          originalAt: ORIGINAL,
          scheduledAt: null,
        });
        return undefined as never;
      },
      () => undefined,
    );
  });

  it("switches a schedule on or off, moves a one-time run and sets the next run, as the Prisma updates do", async () => {
    await twin(
      (db) =>
        db.sokoBotSchedule.update({
          where: { id: ranId },
          data: { enabled: true },
        }),
      (tx) => sql.setScheduleEnabled(scope, tx, ranId, true),
    );
    await twin(
      (db) =>
        db.sokoBotSchedule.update({
          where: { id: plainId },
          data: { enabled: false },
        }),
      (tx) => sql.setScheduleEnabled(scope, tx, plainId, false),
    );
    const at = new Date("2030-02-02T09:15:00.000Z");
    await twin(
      (db) =>
        db.sokoBotSchedule.update({
          where: { id: ranId },
          data: { enabled: true, nextRunAt: at, cronExpression: "15 9 2 2 *" },
        }),
      (tx) =>
        sql.moveOneTimeSchedule(scope, tx, ranId, {
          nextRunAt: at,
          cronExpression: "15 9 2 2 *",
        }),
    );
    await twin(
      (db) =>
        db.sokoBotSchedule.update({
          where: { id: plainId },
          data: { nextRunAt: at },
        }),
      (tx) => sql.setScheduleNextRun(scope, tx, plainId, at),
    );
  });

  it("deletes a schedule with its runs and run changes, and says when none was there", async () => {
    await twin(
      (db) => db.sokoBotSchedule.delete({ where: { id: plainId } }),
      async (tx) => {
        await sql.deleteScheduleRow(scope, tx, plainId);
        return undefined as never;
      },
      () => undefined,
    );
    await expect(
      prisma.$transaction((tx) =>
        sql.deleteScheduleRow(scope, tx, randomUUID()),
      ),
    ).rejects.toThrow("Schedule not found.");
  });

  it("reads the run of a turn with its schedule, as the Prisma read does", async () => {
    const expected = await net().sokoBotScheduleRun.findUnique({
      where: { turnId },
      select: {
        id: true,
        status: true,
        schedule: {
          select: {
            id: true,
            name: true,
            prompt: true,
            sokoBotId: true,
            workspaceId: true,
            completedRuns: true,
            authority: true,
          },
        },
      },
    });
    const bot = await prisma.sokoBot.findUnique({
      where: { id: botId },
      select: {
        userId: true,
        archivedAt: true,
        status: true,
        adminPausedAt: true,
        projectId: true,
        versionId: true,
      },
    });
    await prisma.$transaction(async (tx) => {
      expect(await scheduleScopeReads.readRunOfTurn(scope, tx, turnId)).toEqual(
        {
          ...expected,
          schedule: { ...expected?.schedule, sokoBot: bot },
        },
      );
      expect(
        await scheduleScopeReads.readRunOfTurn(scope, tx, randomUUID()),
      ).toBeNull();
      expect(
        await scheduleScopeReads.readOwnScheduleOfTurn(scope, tx, turnId),
      ).toEqual({
        schedule: await net().sokoBotSchedule.findUniqueOrThrow({
          where: { id: plainId },
          select: { id: true, name: true, capabilityNames: true },
        }),
      });
    });
  });

  it("reads an owner's schedule authority as the Prisma reads do", async () => {
    const select = {
      id: true,
      enabled: true,
      runOnce: true,
      lastRunAt: true,
      systemKey: true,
      authority: true,
    } as const;
    const expectedSchedule = await net().sokoBotSchedule.findFirst({
      where: { id: nestedId, sokoBotId: botId },
      select: {
        ...select,
        sokoBotId: true,
        workspaceId: true,
        requestedByUserId: true,
      },
    });
    const botRow = await prisma.sokoBot.findUniqueOrThrow({
      where: { id: botId },
      select: { projectId: true },
    });
    const withBot = (row: object | null | undefined) =>
      row ? { ...row, sokoBot: botRow } : null;
    expect(
      await authorityScheduleReads.readSocialSchedule(prisma, {
        id: nestedId,
        sokoBotId: botId,
      }),
    ).toEqual(withBot(expectedSchedule));
    // Another bot's id never finds it.
    expect(
      await authorityScheduleReads.readSocialSchedule(prisma, {
        id: nestedId,
        sokoBotId: sharedBotId,
      }),
    ).toBeNull();

    const run = await net().sokoBotScheduleRun.findFirst({
      where: { turnId, schedule: { sokoBotId: botId } },
      select: {
        id: true,
        scheduledFor: true,
        schedule: {
          select: {
            ...select,
            sokoBotId: true,
            workspaceId: true,
            requestedByUserId: true,
          },
        },
      },
    });
    const viaTurn = await authorityScheduleReads.readSocialScheduleRun(prisma, {
      turnId,
      sokoBotId: botId,
    });
    expect(viaTurn).toEqual({
      id: run?.id,
      scheduledFor: run?.scheduledFor,
      schedule: withBot(run?.schedule),
    });
    expect(
      await authorityScheduleReads.readSocialScheduleRun(prisma, {
        runId: run?.id,
        sokoBotId: botId,
      }),
    ).toEqual(viaTurn);
    expect(
      await authorityScheduleReads.readSocialScheduleRun(prisma, {
        turnId,
        sokoBotId: sharedBotId,
      }),
    ).toBeNull();

    const ids = [plainId, nestedId, ranId, disabledId, randomUUID()];
    const live = await authorityScheduleReads.readScheduleLiveness(prisma, ids);
    expect(live.sort((a, b) => a.id.localeCompare(b.id))).toEqual(
      (
        await net().sokoBotSchedule.findMany({
          where: { id: { in: ids } },
          select: {
            id: true,
            sokoBotId: true,
            enabled: true,
            runOnce: true,
            lastRunAt: true,
          },
        })
      ).sort((a, b) => a.id.localeCompare(b.id)),
    );
    // A one-time schedule that ran is not revoked, a disabled recurring one is.
    expect(
      live.filter((row) => isScheduleRowRevoked(row)).map((row) => row.id),
    ).toEqual([disabledId]);

    const turn = await authorityScheduleReads.readScheduledTurn(prisma, turnId);
    expect(turn?.scheduleRun?.schedule.id).toBe(plainId);
    expect(turn?.scheduleRun?.scheduledFor).toEqual(ORIGINAL);
    expect(
      await authorityScheduleReads.readScheduledTurn(prisma, randomUUID()),
    ).toBeNull();
  });

  it("reads a schedule for the taint check as the Prisma reads do", async () => {
    const expected = await net().sokoBotSchedule.findFirst({
      where: { id: nestedId, sokoBotId: botId },
      select: {
        id: true,
        sokoBotId: true,
        workspaceId: true,
        name: true,
        prompt: true,
        systemKey: true,
        requestedByUserId: true,
        enabled: true,
        runOnce: true,
        lastRunAt: true,
        authority: true,
      },
    });
    expect(
      await taintScheduleReads.readTaintSchedule(prisma, {
        id: nestedId,
        sokoBotId: botId,
      }),
    ).toEqual({ ...expected, sokoBot: { userId: ownerId } });
    const run = await taintScheduleReads.readTaintRun(prisma, {
      turnId,
      sokoBotId: botId,
    });
    const expectedRun = await net().sokoBotScheduleRun.findFirst({
      where: { turnId },
      select: { prompt: true, createdAt: true },
    });
    expect(run).toMatchObject(expectedRun as object);
    expect(run?.schedule.id).toBe(plainId);
    expect(run?.schedule.sokoBot).toEqual({ userId: ownerId });
    expect(
      await taintScheduleReads.readTaintRun(prisma, {
        turnId,
        sokoBotId: sharedBotId,
      }),
    ).toBeNull();
  });
});
