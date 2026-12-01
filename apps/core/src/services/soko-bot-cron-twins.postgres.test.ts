/**
 * Ticket 54, slice 15c: every raw statement the schedule cron sends on the
 * split layout, beside the Prisma call it replaces.
 *
 * Statements that stay inside the Network (the claim's switch-offs, changes,
 * advance and insert; the settlement's run end and failure count) run twice
 * on the same seeded rows, each in a transaction that is rolled back: once as
 * `origin/main`'s Prisma call on the Network's client, once as the raw
 * statement on a shared-side transaction. What each returns and every row of
 * the three schedule tables must be equal, `updatedAt` compared as "set by
 * this call" or "kept". Split layout only.
 *
 * Statements that join the shared side (the recovery's and the due pick's
 * ids, the claim's re-read, the purge's finished-watched-work ids) run on a
 * table of hostile rows with the expected pick written below: on the split
 * layout against the raw statement, on today's layout against
 * `origin/main`'s call, so both answer the same table. The hostile rows,
 * seeded first: a PENDING run with no lease and runs with an expired lease
 * at one time (the id decides), a CLAIMED run with a live lease, a run with a
 * turn on a disabled recurring schedule and one without, a one-time
 * schedule's run, runs and schedules of an archived, a paused and a
 * proactive-paused bot, two due schedules at one time, a schedule of another
 * bot in the same Workspace, a schedule at five failures, run changes on the
 * claimed time and on another, watched Tasks done, canceled, archived and
 * open, watched Jobs with and without a settled event, and runs of every
 * status. Their times lie in 2001, before every other file's rows, so a pick
 * reaches them first; the picks are filtered to this file's rows.
 */
import { randomUUID } from "node:crypto";
import type { Prisma } from "@sokosumi/database";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import { createNetworkScope, type NetworkDb } from "@/lib/db/network-scope";
import prisma from "@/lib/db/prisma";
import { nextEffectiveRun } from "@/lib/soko-bot/schedule-run-changes";
import { onSplitLayout } from "@/test/split-layout";

import {
  purgeSplitStatements,
  SokoBotScheduleNotFoundError,
} from "./soko-bot-schedule.service";
import { cronSplitStatements as split } from "./soko-bot-schedules-sync.service";

const enabled =
  process.env.RUN_DATABASE_INTEGRATION_TESTS === "true" &&
  process.env.DATABASE_URL?.startsWith("postgres");

const mainnet = createNetworkScope("mainnet");
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const T0 = new Date("2001-01-01T00:00:00.000Z");
const NOW = new Date("2001-01-02T00:00:00.000Z");
const at = (minutes: number) => new Date(T0.getTime() + minutes * MINUTE);

async function seedOwner() {
  const users: string[] = [];
  const person = async () => {
    const id = randomUUID();
    await prisma.user.create({
      data: {
        id,
        name: "Cron twin owner",
        email: `${id}@example.test`,
        emailVerified: true,
        createdAt: NOW,
        updatedAt: NOW,
      },
    });
    users.push(id);
    return id;
  };
  const userId = await person();
  const workspaceId = (await prisma.workspace.create({ data: { userId } })).id;
  /** A bot in the Workspace; a person has one bot per Workspace. */
  const bot = async (
    data: Partial<Prisma.SokoBotUncheckedCreateInput> = {},
    owner = userId,
  ) =>
    (
      await prisma.sokoBot.create({
        data: { userId: owner, workspaceId, ...data },
      })
    ).id;
  return { userId, workspaceId, bot, person, users };
}

async function removeOwner(users: string[], workspaceId: string) {
  await mainnet.networkDb.sokoBotSchedule.deleteMany({
    where: { workspaceId },
  });
  await prisma.sokoBotTurn.deleteMany({ where: { workspaceId } });
  await prisma.task.deleteMany({ where: { workspaceId } });
  await prisma.sokoBot.deleteMany({ where: { workspaceId } });
  await prisma.workspace.deleteMany({ where: { id: workspaceId } });
  await prisma.user.deleteMany({ where: { id: { in: users } } });
}

describe.skipIf(!enabled)(
  "the cron's picks on hostile rows: the raw statement on the split layout, origin/main's call on today's",
  () => {
    const names = new Map<string, string>();
    const ids: Record<string, string> = {};
    const jobs: { jobId: string; agentId: string; pricingId: string }[] = [];
    let owner: Awaited<ReturnType<typeof seedOwner>>;
    let bots: Record<
      "live" | "archived" | "paused" | "proactive" | "other",
      string
    >;

    async function schedule(
      name: string,
      data: Partial<Prisma.SokoBotScheduleUncheckedCreateInput> = {},
    ) {
      const row = await mainnet.networkDb.sokoBotSchedule.create({
        data: {
          sokoBotId: bots.live,
          workspaceId: owner.workspaceId,
          requestedByUserId: owner.userId,
          name,
          timezone: "UTC",
          cronExpression: "0 * * * *",
          prompt: "Check in.",
          nextRunAt: new Date(NOW.getTime() + 24 * HOUR),
          ...data,
        },
      });
      ids[name] = row.id;
      names.set(row.id, name);
      return row.id;
    }

    /** A schedule of its own with one run, both named `name`. */
    async function run(
      name: string,
      data: Partial<Prisma.SokoBotScheduleRunUncheckedCreateInput>,
      scheduleData: Partial<Prisma.SokoBotScheduleUncheckedCreateInput> = {},
    ) {
      const scheduleId = await schedule(name, scheduleData);
      const row = await mainnet.networkDb.sokoBotScheduleRun.create({
        data: { scheduleId, scheduledFor: T0, status: "PENDING", ...data },
      });
      names.set(row.id, name);
    }

    async function job(status: "COMPLETED" | "RUNNING") {
      const db = mainnet.networkDb;
      const agent = await db.agent.create({
        data: {
          blockchainIdentifier: randomUUID(),
          name: "Cron twin agent",
          isShown: false,
          lastUptimeCheck: NOW,
          uptimeCount: 1,
          uptimeCheckCount: 1,
          pricing: { create: { pricingType: "FREE" } },
        },
      });
      const created = await db.job.create({
        data: {
          workspaceId: owner.workspaceId,
          ownerId: owner.userId,
          agentId: agent.id,
          agentJobId: randomUUID(),
          jobType: "FREE",
          name: "Watched Job",
          events: { create: { status } },
        },
      });
      jobs.push({
        jobId: created.id,
        agentId: agent.id,
        pricingId: agent.pricingId,
      });
      return created.id;
    }

    beforeAll(async () => {
      owner = await seedOwner();
      bots = {
        live: await owner.bot(),
        archived: await owner.bot({ archivedAt: T0 }, await owner.person()),
        paused: await owner.bot({ status: "PAUSED" }, await owner.person()),
        proactive: await owner.bot(
          { proactivePaused: true },
          await owner.person(),
        ),
        other: await owner.bot({}, await owner.person()),
      };
      const turnId = (
        await prisma.sokoBotTurn.create({
          data: {
            sokoBotId: bots.live,
            requestedByUserId: owner.userId,
            workspaceId: owner.workspaceId,
            source: "SCHEDULE",
            status: "RUNNING",
            clientTurnId: `cron-twin:${randomUUID()}`,
            userMessage: "Check in.",
            capabilityNames: [],
            deadlineAt: NOW,
          },
        })
      ).id;

      // Recoverable runs. Created in this order, so ids rise down the list.
      await run("no lease", { leaseExpiresAt: null, leaseToken: null });
      await run("expired, first id", {
        leaseExpiresAt: at(0),
        leaseToken: "old",
      });
      await run("claimed and expired, second id", {
        status: "CLAIMED",
        leaseExpiresAt: at(0),
        leaseToken: "old",
      });
      await run("expired earliest", { leaseExpiresAt: at(-60) });
      await run("claimed with a live lease", {
        status: "CLAIMED",
        leaseExpiresAt: new Date(NOW.getTime() + HOUR),
      });
      await run("pending with a live lease", {
        leaseExpiresAt: new Date(NOW.getTime() + HOUR),
      });
      await run("claimed without a lease end", {
        status: "CLAIMED",
        leaseExpiresAt: null,
      });
      await run("running", { status: "RUNNING", leaseExpiresAt: at(-90) });
      await run(
        "turn on a disabled recurring schedule",
        { turnId, leaseExpiresAt: at(1) },
        { enabled: false },
      );
      await run(
        "no turn on a disabled recurring schedule",
        { leaseExpiresAt: at(1) },
        { enabled: false },
      );
      await run(
        "disabled one-time schedule",
        { leaseExpiresAt: at(2) },
        { enabled: false, runOnce: true },
      );
      await run(
        "archived bot's run",
        { leaseExpiresAt: at(-120) },
        { sokoBotId: bots.archived },
      );
      await run(
        "paused bot's run",
        { leaseExpiresAt: at(-120) },
        { sokoBotId: bots.paused },
      );
      await run(
        "proactive-paused bot's run",
        { leaseExpiresAt: at(3) },
        { sokoBotId: bots.proactive },
      );
      await run(
        "other bot's run",
        { leaseExpiresAt: at(4) },
        { sokoBotId: bots.other },
      );

      // Due schedules.
      await schedule("due earliest", { nextRunAt: at(-60) });
      await schedule("due, first id", { nextRunAt: at(0) });
      await schedule("due, second id", { nextRunAt: at(0) });
      await schedule("due but disabled", {
        nextRunAt: at(-60),
        enabled: false,
      });
      await schedule("not due yet", {
        nextRunAt: new Date(NOW.getTime() + MINUTE),
      });
      await schedule("archived bot due", {
        nextRunAt: at(-120),
        sokoBotId: bots.archived,
      });
      await schedule("paused bot due", {
        nextRunAt: at(-120),
        sokoBotId: bots.paused,
      });
      await schedule("proactive-paused bot due", {
        nextRunAt: at(-120),
        sokoBotId: bots.proactive,
      });
      await schedule("other bot due", {
        nextRunAt: at(1),
        sokoBotId: bots.other,
      });
      await schedule("one-time due", { nextRunAt: at(2), runOnce: true });
      await schedule("five failures due", {
        nextRunAt: at(3),
        consecutiveFailures: 5,
      });

      // Watched work.
      const task = async (
        status: "COMPLETED" | "CANCELED" | "READY",
        archivedAt: Date | null = null,
      ) =>
        (
          await prisma.task.create({
            data: {
              workspaceId: owner.workspaceId,
              name: `Watched ${status}`,
              status,
              archivedAt,
            },
          })
        ).id;
      const done = await task("COMPLETED");
      await schedule("watches a done Task", { taskId: done });
      await schedule("watches a canceled Task", {
        taskId: await task("CANCELED"),
      });
      await schedule("watches an archived Task", {
        taskId: await task("READY", T0),
      });
      await schedule("watches an open Task", { taskId: await task("READY") });
      await schedule("watches a settled Job", {
        jobId: await job("COMPLETED"),
      });
      await schedule("watches a running Job", { jobId: await job("RUNNING") });
      await schedule("built-in rhythm on a done Task", {
        taskId: done,
        systemKey: "taskboard",
      });
      const busy = await schedule("done Task with a run in flight", {
        taskId: done,
      });
      await mainnet.networkDb.sokoBotScheduleRun.create({
        data: { scheduleId: busy, scheduledFor: T0, status: "CLAIMED" },
      });
      await schedule("protected, enabled", { taskId: done });
      await schedule("protected, disabled", { taskId: done, enabled: false });
    }, 60_000);

    afterAll(async () => {
      for (const { jobId, agentId, pricingId } of jobs) {
        await mainnet.networkDb.job.delete({ where: { id: jobId } });
        await mainnet.networkDb.agent.delete({ where: { id: agentId } });
        await mainnet.networkDb.agentPricing.delete({
          where: { id: pricingId },
        });
      }
      await removeOwner(owner.users, owner.workspaceId);
    });

    /** `origin/main`'s recovery pick, or the split layout's. */
    async function pickRecoverable(skipped: Set<string>) {
      if (onSplitLayout) {
        const run = await split.recoverableRunOnSplit(
          mainnet,
          undefined,
          skipped,
          NOW,
        );
        return run && { runId: run.id, scheduleId: run.scheduleId };
      }
      const run = await prisma.sokoBotScheduleRun.findFirst({
        where: {
          schedule: {
            ...(skipped.size ? { id: { notIn: [...skipped] } } : {}),
            sokoBot: { archivedAt: null, status: { not: "PAUSED" } },
          },
          AND: [
            {
              OR: [
                { turnId: { not: null } },
                { schedule: { enabled: true } },
                { schedule: { runOnce: true } },
              ],
            },
            {
              OR: [
                {
                  status: "PENDING",
                  OR: [
                    { leaseExpiresAt: null },
                    { leaseExpiresAt: { lte: NOW } },
                  ],
                },
                { status: "CLAIMED", leaseExpiresAt: { lte: NOW } },
              ],
            },
          ],
        },
        include: {
          schedule: {
            include: {
              sokoBot: {
                select: { userId: true, projectId: true, versionId: true },
              },
            },
          },
        },
        orderBy: [{ leaseExpiresAt: "asc" }, { id: "asc" }],
      });
      return run && { runId: run.id, scheduleId: run.scheduleId };
    }

    /** `origin/main`'s due pick, or the split layout's. */
    async function pickDue(skipped: Set<string>) {
      if (onSplitLayout)
        return (
          await split.dueScheduleOnSplit(mainnet, undefined, skipped, NOW)
        )?.id;
      return (
        await prisma.sokoBotSchedule.findFirst({
          where: {
            ...(skipped.size ? { NOT: { id: { in: [...skipped] } } } : {}),
            enabled: true,
            nextRunAt: { lte: NOW },
            sokoBot: {
              archivedAt: null,
              status: { not: "PAUSED" },
              proactivePaused: false,
            },
          },
          include: {
            sokoBot: {
              select: { userId: true, projectId: true, versionId: true },
            },
          },
          orderBy: [{ nextRunAt: "asc" }, { id: "asc" }],
        })
      )?.id;
    }

    it("C1: recovers runs by lease end, then id, with no lease last", async () => {
      const picked: string[] = [];
      const skipped = new Set<string>();
      for (let pick = await pickRecoverable(skipped); pick; ) {
        skipped.add(pick.scheduleId);
        const name = names.get(pick.runId);
        if (name) picked.push(name);
        pick = await pickRecoverable(skipped);
      }
      expect(picked).toEqual([
        "expired earliest",
        "expired, first id",
        "claimed and expired, second id",
        "turn on a disabled recurring schedule",
        "disabled one-time schedule",
        "proactive-paused bot's run",
        "other bot's run",
        "no lease",
      ]);
    });

    it("C3: picks due schedules by next run, then id", async () => {
      const picked: string[] = [];
      const skipped = new Set<string>();
      for (let id = await pickDue(skipped); id; id = await pickDue(skipped)) {
        skipped.add(id);
        const name = names.get(id);
        if (name) picked.push(name);
      }
      expect(picked).toEqual([
        "due earliest",
        "due, first id",
        "due, second id",
        "other bot due",
        "one-time due",
        "five failures due",
      ]);
    });

    it.each([
      ["the locked revision", "due, first id", at(0), true],
      ["another scheduled time", "due, first id", at(60), false],
      ["a disabled schedule", "due but disabled", at(-60), false],
      ["an archived bot", "archived bot due", at(-120), false],
      ["a paused bot", "paused bot due", at(-120), false],
      ["a proactive-paused bot", "proactive-paused bot due", at(-120), false],
    ] as const)(
      "C5: the claim's re-read of %s",
      async (_label, name, scheduledFor, found) => {
        const id = ids[name];
        if (!id) throw new Error(`No schedule ${name}`);
        const fresh = onSplitLayout
          ? await prisma.$transaction((tx) =>
              split.readLockedScheduleOnSplitTx(mainnet, tx, id, scheduledFor),
            )
          : await prisma.sokoBotSchedule.findFirst({
              where: {
                id,
                enabled: true,
                nextRunAt: scheduledFor,
                sokoBot: {
                  archivedAt: null,
                  status: { not: "PAUSED" },
                  proactivePaused: false,
                },
              },
              include: {
                sokoBot: {
                  select: { userId: true, projectId: true, versionId: true },
                },
              },
            });
        if (!found) {
          expect(fresh).toBeNull();
          return;
        }
        // The same object Prisma returns: every column, the bot's three.
        const row = await mainnet.networkDb.sokoBotSchedule.findUniqueOrThrow({
          where: { id },
        });
        const sokoBot = await prisma.sokoBot.findUniqueOrThrow({
          where: { id: row.sokoBotId },
          select: { userId: true, projectId: true, versionId: true },
        });
        expect(fresh).toEqual({ ...row, sokoBot });
      },
    );

    it("C14: picks idle custom schedules whose watched work finished, by id", async () => {
      const protectedIds = [
        ids["protected, enabled"],
        ids["protected, disabled"],
      ] as string[];
      const idle = {
        systemKey: null,
        runs: {
          none: { status: { in: ["PENDING", "CLAIMED", "RUNNING"] } },
        },
      } satisfies Prisma.SokoBotScheduleWhereInput;
      const finished = {
        OR: [
          {
            task: {
              OR: [
                { status: { in: ["COMPLETED", "CANCELED"] } },
                { archivedAt: { not: null } },
              ],
            },
          },
          {
            job: {
              events: { some: { status: { in: ["COMPLETED", "FAILED"] } } },
            },
          },
        ],
      } satisfies Prisma.SokoBotScheduleWhereInput;
      const pick = async (protectedOnly: boolean) => {
        const rows = onSplitLayout
          ? await purgeSplitStatements.finishedWatchedWorkOnSplit(
              mainnet,
              protectedIds,
              protectedOnly,
            )
          : await prisma.sokoBotSchedule.findMany({
              where: protectedOnly
                ? {
                    ...idle,
                    ...finished,
                    id: { in: protectedIds },
                    enabled: true,
                  }
                : { ...idle, ...finished, id: { notIn: protectedIds } },
              select: { id: true },
              orderBy: { id: "asc" },
              take: 200,
            });
        return rows.flatMap(({ id }) => names.get(id) ?? []);
      };
      expect(await pick(false)).toEqual([
        "watches a done Task",
        "watches a canceled Task",
        "watches an archived Task",
        "watches a settled Job",
      ]);
      expect(await pick(true)).toEqual(["protected, enabled"]);
    });
  },
);

type Rows = Record<string, unknown>[];

class Rollback extends Error {
  constructor(readonly outcome: { value: unknown; rows: Rows }) {
    super("rollback");
  }
}

describe.skipIf(!enabled || !onSplitLayout)(
  "the cron's raw statements against the Prisma calls they replace",
  () => {
    const ids: Record<string, string> = {};
    let owner: Awaited<ReturnType<typeof seedOwner>>;
    let before: Map<string, unknown>;

    /** Every row of the three tables this file seeded: a new row's id as new and its `updatedAt` as set; an old row's `updatedAt` as kept or set. */
    async function rowsOf(db: Pick<NetworkDb, "$queryRaw">): Promise<Rows> {
      const schedule = mainnet.networkTable("soko_bot_schedule");
      const run = mainnet.networkTable("soko_bot_schedule_run");
      const change = mainnet.networkTable("soko_bot_schedule_run_change");
      const rows = await db.$queryRaw<{ t: string; row: { id: string } }[]>`
        SELECT 'schedule' AS t, to_jsonb(s) AS row FROM ${schedule} s
        WHERE s."workspaceId" = ${owner.workspaceId}::uuid
        UNION ALL
        SELECT 'run', to_jsonb(r) FROM ${run} r
        JOIN ${schedule} s ON s."id" = r."scheduleId"
        WHERE s."workspaceId" = ${owner.workspaceId}::uuid
        UNION ALL
        SELECT 'change', to_jsonb(c) FROM ${change} c
        JOIN ${schedule} s ON s."id" = c."scheduleId"
        WHERE s."workspaceId" = ${owner.workspaceId}::uuid
      `;
      return rows
        .map(({ t, row }) => {
          const { updatedAt, createdAt, ...rest } = row as {
            id: string;
            updatedAt?: unknown;
            createdAt?: unknown;
          };
          const known = before.has(row.id);
          return {
            t,
            ...rest,
            id: known ? row.id : "new",
            createdAt,
            updatedAt: before.get(row.id) === updatedAt ? "kept" : "set",
          };
        })
        .sort((a, b) =>
          JSON.stringify(a) < JSON.stringify(b)
            ? -1
            : JSON.stringify(a) > JSON.stringify(b)
              ? 1
              : 0,
        );
    }

    async function outcome(
      open: (run: (tx: never) => Promise<never>) => Promise<unknown>,
      call: (tx: never) => Promise<unknown>,
    ): Promise<{ value: unknown; rows: Rows }> {
      try {
        await open(async (tx) => {
          let value: unknown;
          try {
            value = await call(tx);
          } catch (error) {
            // Both sides throw on a missing row, each its own error.
            value = {
              threw:
                error instanceof SokoBotScheduleNotFoundError ||
                (error as { code?: string }).code === "P2025",
            };
          }
          throw new Rollback({ value, rows: await rowsOf(tx) });
        });
      } catch (error) {
        if (error instanceof Rollback) return error.outcome;
        throw error;
      }
      throw new Error("not rolled back");
    }

    /** `origin/main`'s Prisma call on the Network's client, and the raw statement on a shared-side transaction, each rolled back. */
    async function twins(
      prismaCall: (tx: NetworkDb) => Promise<unknown>,
      rawCall: (tx: Prisma.TransactionClient) => Promise<unknown>,
    ) {
      const prismaSide = await outcome(
        (run) => mainnet.netTransactionOnce(run as never, { timeout: 20_000 }),
        prismaCall as never,
      );
      const rawSide = await outcome(
        (run) => prisma.$transaction(run as never, { timeout: 20_000 }),
        rawCall as never,
      );
      expect(rawSide).toEqual(prismaSide);
      return rawSide;
    }

    beforeAll(async () => {
      owner = await seedOwner();
      const bot = await owner.bot();
      const turn = async () =>
        (
          await prisma.sokoBotTurn.create({
            data: {
              sokoBotId: bot,
              requestedByUserId: owner.userId,
              workspaceId: owner.workspaceId,
              source: "SCHEDULE",
              status: "RUNNING",
              clientTurnId: `cron-twin:${randomUUID()}`,
              userMessage: "Check in.",
              capabilityNames: [],
              deadlineAt: NOW,
            },
          })
        ).id;
      ids.turn = await turn();
      ids.otherTurn = await turn();
      const schedule = async (
        name: string,
        data: Partial<Prisma.SokoBotScheduleUncheckedCreateInput> = {},
      ) => {
        ids[name] = (
          await mainnet.networkDb.sokoBotSchedule.create({
            data: {
              sokoBotId: bot,
              workspaceId: owner.workspaceId,
              requestedByUserId: owner.userId,
              name,
              timezone: "UTC",
              cronExpression: "0 * * * *",
              prompt: "Check in.",
              nextRunAt: at(0),
              consecutiveFailures: 2,
              ...data,
            },
          })
        ).id;
      };
      await schedule("recurring");
      await schedule("one-time", { runOnce: true });
      await schedule("disabled", { enabled: false });
      await schedule("other", {});
      await mainnet.networkDb.sokoBotScheduleRunChange.createMany({
        data: [
          {
            scheduleId: ids.recurring as string,
            originalAt: at(60),
            scheduledAt: at(90),
          },
          {
            scheduleId: ids.recurring as string,
            originalAt: at(120),
            scheduledAt: null,
          },
          {
            scheduleId: ids.other as string,
            originalAt: at(60),
            scheduledAt: null,
          },
        ],
      });
      const run = async (
        name: string,
        data: Partial<Prisma.SokoBotScheduleRunUncheckedCreateInput>,
      ) => {
        ids[name] = (
          await mainnet.networkDb.sokoBotScheduleRun.create({
            data: {
              scheduleId: ids.recurring as string,
              scheduledFor: at(Object.keys(ids).length),
              status: "CLAIMED",
              attempt: 1,
              leaseToken: "lease-1",
              leaseExpiresAt: NOW,
              prompt: "Check in.",
              ...data,
            },
          })
        ).id;
      };
      await run("claimed", {});
      await run("claimed with a turn", { turnId: ids.otherTurn });
      await run("claimed without a token", { leaseToken: null });
      await run("pending", { status: "PENDING" });
      await run("other schedule's run", { scheduleId: ids.other as string });
      const rows = await mainnet.networkDb.$queryRaw<
        { id: string; updatedAt: unknown }[]
      >`
        SELECT s."id", to_jsonb(s)->'updatedAt' AS "updatedAt"
        FROM ${mainnet.networkTable("soko_bot_schedule")} s
        WHERE s."workspaceId" = ${owner.workspaceId}::uuid
        UNION ALL
        SELECT r."id", to_jsonb(r)->'updatedAt'
        FROM ${mainnet.networkTable("soko_bot_schedule_run")} r
        JOIN ${mainnet.networkTable("soko_bot_schedule")} s ON s."id" = r."scheduleId"
        WHERE s."workspaceId" = ${owner.workspaceId}::uuid
        UNION ALL
        SELECT c."id", to_jsonb(c)->'updatedAt'
        FROM ${mainnet.networkTable("soko_bot_schedule_run_change")} c
        JOIN ${mainnet.networkTable("soko_bot_schedule")} s ON s."id" = c."scheduleId"
        WHERE s."workspaceId" = ${owner.workspaceId}::uuid
      `;
      before = new Map(rows.map((row) => [row.id, row.updatedAt]));
    }, 60_000);

    beforeEach(() => {
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(NOW);
    });

    afterEach(() => {
      vi.useRealTimers();
    });

    afterAll(async () => {
      await removeOwner(owner.users, owner.workspaceId);
    });

    const id = (name: string) => {
      const value = ids[name];
      if (!value) throw new Error(`No row ${name}`);
      return value;
    };

    it.each(["recurring", "disabled", "missing"])(
      "C5: switches off a spent failure budget: %s",
      async (name) => {
        const scheduleId = name === "missing" ? randomUUID() : id(name);
        await twins(
          async (tx) =>
            (
              await tx.sokoBotSchedule.updateMany({
                where: { id: scheduleId, enabled: true },
                data: { enabled: false },
              })
            ).count,
          (tx) =>
            split.disableEnabledScheduleOnSplitTx(mainnet, tx, scheduleId),
        );
      },
    );

    it.each(["recurring", "missing"])(
      "C5: switches off a cron with no next time: %s",
      async (name) => {
        const scheduleId = name === "missing" ? randomUUID() : id(name);
        await twins(
          async (tx) => {
            await tx.sokoBotSchedule.update({
              where: { id: scheduleId },
              data: { enabled: false, consecutiveFailures: { increment: 1 } },
            });
          },
          (tx) => split.disableUnschedulableOnSplitTx(mainnet, tx, scheduleId),
        );
      },
    );

    it("C5: reads the schedule's run changes, and their order does not decide the next run", async () => {
      const sorted = (rows: unknown) =>
        [...(rows as { originalAt: Date }[])].sort(
          (a, b) => a.originalAt.getTime() - b.originalAt.getTime(),
        );
      const { value } = await twins(
        async (tx) =>
          sorted(
            await tx.sokoBotScheduleRunChange.findMany({
              where: { scheduleId: id("recurring") },
              select: { originalAt: true, scheduledAt: true },
            }),
          ),
        async (tx) =>
          sorted(await split.runChangesOnSplitTx(mainnet, tx, id("recurring"))),
      );
      const changes = value as { originalAt: Date; scheduledAt: Date | null }[];
      expect(changes).toHaveLength(2);
      const cron = { cronExpression: "0 * * * *", timezone: "UTC" };
      for (const after of [at(0), at(60), at(100)]) {
        expect(nextEffectiveRun(cron, [...changes].reverse(), after)).toEqual(
          nextEffectiveRun(cron, changes, after),
        );
      }
    });

    it.each([
      ["a recurring schedule moves on", "recurring", at(0)],
      ["a one-time schedule is spent", "one-time", at(0)],
      ["another scheduled time moves nothing", "recurring", at(30)],
      ["a disabled schedule moves nothing", "disabled", at(0)],
    ] as const)("C5: the advance: %s", async (_label, name, scheduledFor) => {
      const runOnce = name === "one-time";
      const nextRunAt = at(60);
      await twins(
        async (tx) =>
          (
            await tx.sokoBotSchedule.updateMany({
              where: { id: id(name), enabled: true, nextRunAt: scheduledFor },
              data: runOnce
                ? { enabled: false, lastRunAt: scheduledFor }
                : { nextRunAt, lastRunAt: scheduledFor },
            })
          ).count,
        (tx) =>
          split.advanceScheduleOnSplitTx(
            mainnet,
            tx,
            { id: id(name), runOnce },
            scheduledFor,
            nextRunAt,
          ),
      );
    });

    it("C5: inserts the claimed run, its id minted before its time", async () => {
      const data = {
        scheduleId: id("recurring"),
        scheduledFor: at(600),
        prompt: "[Schedule] Check in.",
        status: "CLAIMED" as const,
        attempt: 1,
        leaseToken: "lease-new",
        leaseExpiresAt: new Date(NOW.getTime() + 5 * MINUTE),
      };
      const masked = (run: unknown) => {
        const {
          id: runId,
          createdAt,
          updatedAt,
          ...rest
        } = run as {
          id: string;
          createdAt: Date;
          updatedAt: Date;
        };
        return {
          ...rest,
          uuidV7: /^[0-9a-f]{8}-[0-9a-f]{4}-7/.test(runId),
          createdAt: createdAt.getTime(),
          updatedAt: updatedAt.getTime(),
        };
      };
      const { value } = await twins(
        async (tx) => masked(await tx.sokoBotScheduleRun.create({ data })),
        async (tx) =>
          masked(await split.insertClaimedRunOnSplitTx(mainnet, tx, data)),
      );
      // One clock reading for both times, as Prisma binds them.
      expect(value).toMatchObject({
        uuidV7: true,
        createdAt: NOW.getTime(),
        updatedAt: NOW.getTime(),
        status: "CLAIMED",
      });
    });

    it.each([
      [
        "completed, with its turn",
        "claimed",
        1,
        "lease-1",
        "COMPLETED",
        "turn",
      ],
      [
        "failed, keeping its turn",
        "claimed with a turn",
        1,
        "lease-1",
        "FAILED",
        null,
      ],
      ["another attempt", "claimed", 2, "lease-1", "COMPLETED", null],
      ["another token", "claimed", 1, "lease-2", "COMPLETED", null],
      [
        "a run without a token",
        "claimed without a token",
        1,
        "lease-1",
        "COMPLETED",
        null,
      ],
      ["a run not claimed", "pending", 1, "lease-1", "COMPLETED", null],
    ] as const)(
      "C7: ends a terminal occurrence's run: %s",
      async (_label, name, attempt, leaseToken, status, turn) => {
        const runId = id(name);
        const turnId = turn ? id(turn) : null;
        const errorKind = status === "FAILED" ? "failed" : null;
        await twins(
          async (tx) =>
            (
              await tx.sokoBotScheduleRun.updateMany({
                where: { id: runId, status: "CLAIMED", attempt, leaseToken },
                data: {
                  status,
                  ...(turnId != null ? { turnId } : {}),
                  completedAt: new Date(),
                  leaseToken: null,
                  leaseExpiresAt: null,
                  errorKind,
                },
              })
            ).count,
          (tx) =>
            split.settleClaimedRunOnSplitTx(
              mainnet,
              tx,
              { id: runId, attempt, leaseToken },
              { status, turnId, errorKind },
            ),
        );
      },
    );

    it.each([
      ["counted", "recurring", false],
      ["counted and switched off", "recurring", true],
      ["missing", "missing", false],
    ] as const)("C7: counts a failure: %s", async (_label, name, disables) => {
      const scheduleId = name === "missing" ? randomUUID() : id(name);
      await twins(
        async (tx) => {
          await tx.sokoBotSchedule.update({
            where: { id: scheduleId },
            data: {
              consecutiveFailures: { increment: 1 },
              ...(disables ? { enabled: false as const } : {}),
            },
          });
        },
        (tx) =>
          split.countScheduleFailureOnSplitTx(
            mainnet,
            tx,
            scheduleId,
            disables,
          ),
      );
    });
  },
);
