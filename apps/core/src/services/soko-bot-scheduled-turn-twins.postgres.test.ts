/**
 * Ticket 54, slice 15a: every raw statement a turn's start, settlement and
 * delivery send to Mainnet's schedule tables on the split layout, each beside
 * the Prisma call it replaces. On the split layout the Network's client still
 * runs that Prisma call, so both run on the same seeded rows, each in a
 * transaction that is rolled back: what each returns and every row of the
 * three schedule tables must be equal, `updatedAt` compared as "set by this
 * call" or "kept". Split layout only.
 *
 * The seeds hold the rows a predicate can get wrong: a run with a NULL lease
 * token, a run with a NULL prompt and no turn, a run of another schedule with
 * the same attempt, a run already bound to the turn, a disabled recurring
 * schedule, a one-time schedule, a schedule of another bot in the same
 * Workspace, a PENDING run with a turn, and a schedule whose completed runs
 * meet its stop rule with the next one.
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
} from "vitest";

import { jsonInput } from "@/helpers/prisma-json";
import { createNetworkScope, type NetworkDb } from "@/lib/db/network-scope";
import prisma from "@/lib/db/prisma";
import { sokoBotScheduleActingUserWhere } from "@/lib/soko-bot/acting-user";
import {
  attenuateForChildWork,
  mintTurnOwnerAuthority,
} from "@/lib/soko-bot/owner-authority";
import { onSplitLayout } from "@/test/split-layout";

import { SokoBotControlPlane } from "./soko-bot-control-plane.service";
import { readDeliveryOnSplitTx } from "./soko-bot-delivery.service";
import {
  disableScheduleIfCountLimitMet,
  recordCompletedScheduleRun,
} from "./soko-bot-schedule.service";

const enabled =
  process.env.RUN_DATABASE_INTEGRATION_TESTS === "true" &&
  process.env.DATABASE_URL?.startsWith("postgres") &&
  onSplitLayout;

const mainnet = createNetworkScope("mainnet");
const NOW = new Date("2030-01-07T00:30:00.000Z");
const HOUR = 60 * 60 * 1_000;
const LEASE = "lease-1";
const PROMPT = "Check in.";

/** The control plane's private raw statements, called as its methods do. */
const control = new SokoBotControlPlane({} as never, {} as never, {} as never);
const bindRun = control["bindScheduleRunOnSplitTx"].bind(control);
const readBoundRun = control["readBoundScheduleRunOnSplitTx"].bind(control);
const retryRun = control["retryScheduleRunOnSplitTx"].bind(control);
const readSettlementTurn = control["readSettlementTurnOnSplitTx"].bind(control);
const settleRun = control["settleScheduleRunOnSplitTx"].bind(control);
const countFailure = control["countScheduleFailureOnSplitTx"].bind(control);

type Rows = Record<string, unknown>[];

class Rollback extends Error {
  constructor(readonly outcome: { value: unknown; rows: Rows }) {
    super("rollback");
  }
}

describe.skipIf(!enabled)(
  "a scheduled turn's raw statements against the Prisma calls they replace",
  () => {
    const ids = {
      user: "",
      workspace: "",
      bot: "",
      otherBot: "",
      turns: {} as Record<string, string>,
      schedules: {} as Record<string, string>,
      runs: {} as Record<string, string>,
      deliveries: {} as Record<string, string>,
    };
    let before: Map<string, unknown>;

    /** Every row of the three tables this file seeded, `updatedAt` as kept or set. */
    async function rowsOf(db: Pick<NetworkDb, "$queryRaw">): Promise<Rows> {
      const schedule = mainnet.networkTable("soko_bot_schedule");
      const run = mainnet.networkTable("soko_bot_schedule_run");
      const change = mainnet.networkTable("soko_bot_schedule_run_change");
      const rows = await db.$queryRaw<{ t: string; row: { id: string } }[]>`
        SELECT 'schedule' AS t, to_jsonb(s) AS row FROM ${schedule} s
        WHERE s."workspaceId" = ${ids.workspace}::uuid
        UNION ALL
        SELECT 'run', to_jsonb(r) FROM ${run} r
        JOIN ${schedule} s ON s."id" = r."scheduleId"
        WHERE s."workspaceId" = ${ids.workspace}::uuid
        UNION ALL
        SELECT 'change', to_jsonb(c) FROM ${change} c
        JOIN ${schedule} s ON s."id" = c."scheduleId"
        WHERE s."workspaceId" = ${ids.workspace}::uuid
        ORDER BY 1, 2
      `;
      return rows.map(({ t, row }) => {
        const updatedAt = (row as { updatedAt?: unknown }).updatedAt;
        return {
          t,
          ...row,
          updatedAt:
            before === undefined
              ? updatedAt
              : before.get(row.id) === updatedAt
                ? "kept"
                : "set",
        };
      });
    }

    /**
     * `rolledBack`'s outcome, after a fresh connection reads every seeded row
     * as it was before: the call wrote only through its transaction.
     */
    async function leavingRowsAsBefore(
      rolledBack: () => Promise<{ value: unknown; rows: Rows }>,
    ): Promise<{ value: unknown; rows: Rows }> {
      const snapshot = await rowsOf(prisma);
      const outcome = await rolledBack();
      expect(await rowsOf(prisma)).toEqual(snapshot);
      return outcome;
    }

    /** `origin/main`'s Prisma call on the Network's client, rolled back. */
    async function onNetwork(
      run: (db: NetworkDb) => Promise<unknown>,
    ): Promise<{ value: unknown; rows: Rows }> {
      try {
        await mainnet.netTransactionOnce(
          async (tx) => {
            const value = await run(tx);
            throw new Rollback({ value, rows: await rowsOf(tx) });
          },
          { timeout: 20_000 },
        );
      } catch (error) {
        if (error instanceof Rollback) return error.outcome;
        throw error;
      }
      throw new Error("not rolled back");
    }

    /** The raw statement on a shared-side transaction, rolled back. */
    async function onShared(
      run: (tx: Prisma.TransactionClient) => Promise<unknown>,
    ): Promise<{ value: unknown; rows: Rows }> {
      try {
        await prisma.$transaction(
          async (tx) => {
            const value = await run(tx);
            throw new Rollback({ value, rows: await rowsOf(tx) });
          },
          { timeout: 20_000 },
        );
      } catch (error) {
        if (error instanceof Rollback) return error.outcome;
        throw error;
      }
      throw new Error("not rolled back");
    }

    async function seedTurn(name: string, sokoBotId = ids.bot) {
      ids.turns[name] = (
        await prisma.sokoBotTurn.create({
          data: {
            network: "mainnet",
            sokoBotId,
            requestedByUserId: ids.user,
            workspaceId: ids.workspace,
            source: "SCHEDULE",
            status: "RUNNING",
            clientTurnId: `twin:${name}:${randomUUID()}`,
            userMessage: PROMPT,
            capabilityNames: [],
            deadlineAt: new Date(Date.now() + HOUR),
          },
        })
      ).id;
    }

    async function seedSchedule(
      name: string,
      data: Partial<Prisma.SokoBotScheduleUncheckedCreateInput> = {},
    ) {
      ids.schedules[name] = (
        await mainnet.networkDb.sokoBotSchedule.create({
          data: {
            sokoBotId: ids.bot,
            requestedByUserId: ids.user,
            workspaceId: ids.workspace,
            name,
            timezone: "UTC",
            cronExpression: "0 * * * *",
            prompt: PROMPT,
            nextRunAt: new Date(NOW.getTime() + HOUR),
            ...data,
          },
        })
      ).id;
    }

    let slot = 0;
    async function seedRun(
      name: string,
      schedule: string,
      data: Partial<Prisma.SokoBotScheduleRunUncheckedCreateInput>,
    ) {
      slot += 1;
      ids.runs[name] = (
        await mainnet.networkDb.sokoBotScheduleRun.create({
          data: {
            scheduleId: ids.schedules[schedule],
            scheduledFor: new Date(NOW.getTime() + slot * HOUR),
            status: "CLAIMED",
            attempt: 1,
            leaseToken: LEASE,
            prompt: PROMPT,
            ...data,
          },
        })
      ).id;
    }

    beforeAll(async () => {
      ids.user = randomUUID();
      await prisma.user.create({
        data: {
          id: ids.user,
          name: "Twin owner",
          email: `${ids.user}@example.test`,
          emailVerified: true,
          createdAt: new Date(),
          updatedAt: new Date(),
        },
      });
      ids.workspace = (
        await prisma.workspace.create({ data: { userId: ids.user } })
      ).id;
      ids.bot = (
        await prisma.sokoBot.create({
          data: { userId: ids.user, workspaceId: ids.workspace },
        })
      ).id;
      // A shared bot of the same Workspace: its schedules act for nobody.
      ids.otherBot = (
        await prisma.sokoBot.create({
          data: { userId: null, workspaceId: ids.workspace },
        })
      ).id;
      for (const name of [
        "new",
        "bound",
        "settled",
        "pending",
        "none",
        "rhythm",
      ])
        await seedTurn(name);

      await seedSchedule("on");
      await seedSchedule("off", { enabled: false });
      await seedSchedule("once", { enabled: false, runOnce: true });
      await seedSchedule("other", {
        sokoBotId: ids.otherBot,
        requestedByUserId: null,
      });
      await seedSchedule("failing", { consecutiveFailures: 2 });
      await seedSchedule("stop", { completedRuns: 2 });
      // A built-in rhythm: its delivery names its key.
      await seedSchedule("rhythm", { systemKey: "daily-briefing" });
      const rootTurnId = randomUUID();
      const authority = attenuateForChildWork(
        mintTurnOwnerAuthority({
          turn: {
            id: rootTurnId,
            sokoBotId: ids.bot,
            workspaceId: ids.workspace,
            versionId: null,
            source: "CHAT",
            parentTurnId: null,
            chainDepth: 0,
            askedByUserId: ids.user,
            requestedByUserId: ids.user,
          },
          actingUserId: ids.user,
          askedByKind: "OWNER",
          targetScope: { kind: "workspace" },
        }),
        "schedule",
        {
          versionId: null,
          scheduleId: ids.schedules.stop,
          scheduleEdit: {
            kind: "owner_chat",
            actorUserId: ids.user,
            sokoBotId: ids.bot,
            workspaceId: ids.workspace,
            turnId: rootTurnId,
            source: "CHAT",
            parentTurnId: null,
            chainDepth: 0,
            askedByKind: "OWNER",
          },
          stopRule: { mode: "ends_after_runs", maxRuns: 3 },
        },
      );
      await mainnet.networkDb.sokoBotSchedule.update({
        where: { id: ids.schedules.stop },
        data: { authority: jsonInput(authority) },
      });

      await seedRun("claimed", "on", {});
      await seedRun("sameAttempt", "other", {});
      await seedRun("bound", "off", { turnId: ids.turns.bound });
      await seedRun("off", "off", {});
      await seedRun("once", "once", {});
      await seedRun("nullPrompt", "on", { prompt: null });
      await seedRun("failed", "on", {
        status: "FAILED",
        attempt: 3,
        leaseToken: null,
        prompt: null,
        errorKind: "provider_down",
        completedAt: NOW,
      });
      await seedRun("settled", "failing", {
        status: "RUNNING",
        leaseToken: null,
        errorDetail: "An earlier detail",
        turnId: ids.turns.settled,
      });
      await seedRun("stopPendingTurn", "stop", {
        status: "PENDING",
        turnId: ids.turns.pending,
      });
      await seedRun("stopPending", "stop", { status: "PENDING" });
      await seedRun("stopClaimed", "stop", {});
      await seedRun("rhythm", "rhythm", {
        status: "RUNNING",
        leaseToken: null,
        turnId: ids.turns.rhythm,
      });

      for (const turn of ["bound", "none", "rhythm"])
        ids.deliveries[turn] = (
          await prisma.sokoBotDelivery.create({
            data: { turnId: ids.turns[turn] },
          })
        ).id;
      before = new Map(
        (await rowsOf(prisma)).map((row) => [
          (row as { id: string }).id,
          row.updatedAt,
        ]),
      );
    });

    afterAll(async () => {
      await mainnet.networkDb.sokoBotSchedule.deleteMany({
        where: { workspaceId: ids.workspace },
      });
      await prisma.user.deleteMany({ where: { id: ids.user } });
      await prisma.$disconnect();
    });

    async function expectTwins(
      prismaCall: (db: NetworkDb) => Promise<unknown>,
      raw: (tx: Prisma.TransactionClient) => Promise<unknown>,
      expected: unknown,
    ) {
      const viaPrisma = await leavingRowsAsBefore(() => onNetwork(prismaCall));
      const viaRaw = await leavingRowsAsBefore(() => onShared(raw));
      expect(viaRaw).toEqual(viaPrisma);
      expect(viaRaw.value).toEqual(expected);
      return viaRaw;
    }

    describe("A1: a turn binds the cron's reservation", () => {
      const cases: {
        name: string;
        run: string;
        turn: string;
        expectedPrompt?: string | null;
        leaseToken?: string;
        bot?: "bot" | "otherBot";
        actingUser?: boolean | "other";
        bound: number;
      }[] = [
        {
          name: "an unbound claimed run",
          run: "claimed",
          turn: "new",
          bound: 1,
        },
        {
          name: "a run already bound to this turn, on a disabled schedule",
          run: "bound",
          turn: "bound",
          bound: 1,
        },
        {
          name: "an unbound run of a disabled recurring schedule",
          run: "off",
          turn: "new",
          bound: 0,
        },
        {
          name: "an unbound run of a disabled one-time schedule",
          run: "once",
          turn: "new",
          bound: 1,
        },
        {
          name: "a NULL prompt expected as NULL",
          run: "nullPrompt",
          turn: "new",
          expectedPrompt: null,
          bound: 1,
        },
        {
          name: "a NULL prompt expected as text",
          run: "nullPrompt",
          turn: "new",
          expectedPrompt: PROMPT,
          bound: 0,
        },
        {
          name: "another lease",
          run: "claimed",
          turn: "new",
          leaseToken: "lease-2",
          bound: 0,
        },
        {
          name: "another bot's schedule with the same attempt",
          run: "sameAttempt",
          turn: "new",
          bound: 0,
        },
        {
          name: "a run acting for another person",
          run: "claimed",
          turn: "new",
          actingUser: "other",
          bound: 0,
        },
        {
          name: "a shared bot's schedule, acting for nobody",
          run: "sameAttempt",
          turn: "new",
          bot: "otherBot",
          actingUser: false,
          bound: 1,
        },
      ];
      it.each(cases)("$name", async (c) => {
        const input = {
          runId: ids.runs[c.run],
          attempt: 1,
          leaseToken: c.leaseToken ?? LEASE,
          expectedPrompt: "expectedPrompt" in c ? c.expectedPrompt : PROMPT,
          sokoBotId: ids[c.bot ?? "bot"],
          actingUserId:
            c.actingUser === false
              ? null
              : c.actingUser === "other"
                ? randomUUID()
                : ids.user,
          workspaceId: ids.workspace,
          turnId: ids.turns[c.turn],
        };
        await expectTwins(
          async (db) =>
            (
              await db.sokoBotScheduleRun.updateMany({
                where: {
                  id: input.runId,
                  status: "CLAIMED",
                  attempt: input.attempt,
                  leaseToken: input.leaseToken,
                  prompt: input.expectedPrompt,
                  schedule: {
                    sokoBotId: input.sokoBotId,
                    ...sokoBotScheduleActingUserWhere(input.actingUserId),
                    workspaceId: input.workspaceId,
                  },
                  OR: [
                    { turnId: input.turnId },
                    {
                      turnId: null,
                      schedule: { OR: [{ enabled: true }, { runOnce: true }] },
                    },
                  ],
                },
                data: { turnId: input.turnId },
              })
            ).count,
          (tx) => bindRun(mainnet, tx, input),
          c.bound,
        );
      });
    });

    it("A1: refuses an undefined expected prompt, as Prisma does", async () => {
      const input = {
        runId: ids.runs.nullPrompt,
        attempt: 1,
        leaseToken: LEASE,
        expectedPrompt: undefined,
        sokoBotId: ids.bot,
        actingUserId: ids.user,
        workspaceId: ids.workspace,
        turnId: ids.turns.new,
      };
      await expect(
        onNetwork((db) =>
          db.sokoBotScheduleRun.updateMany({
            where: { id: input.runId, prompt: input.expectedPrompt },
            data: { turnId: input.turnId },
          }),
        ),
      ).rejects.toThrow();
      await expect(
        onShared((tx) => bindRun(mainnet, tx, input)),
      ).rejects.toThrow("expected prompt is undefined");
    });

    describe("A2: an admin's bound replay reads its run", () => {
      it.each([
        ["a bound run", "bound"],
        ["a missing run", "missing"],
      ])("%s", async (_name, run) => {
        const runId = ids.runs[run] ?? randomUUID();
        const viaRaw = await expectTwins(
          async (db) => {
            const bound = await db.sokoBotScheduleRun.findUnique({
              where: { id: runId },
              select: {
                turnId: true,
                status: true,
                attempt: true,
                prompt: true,
                schedule: {
                  select: {
                    sokoBotId: true,
                    requestedByUserId: true,
                    systemKey: true,
                    workspaceId: true,
                  },
                },
              },
            });
            if (!bound) return null;
            const sokoBot = await prisma.sokoBot.findUniqueOrThrow({
              where: { id: bound.schedule.sokoBotId },
              select: { userId: true },
            });
            return { ...bound, schedule: { ...bound.schedule, sokoBot } };
          },
          (tx) => readBoundRun(mainnet, tx, runId),
          run === "missing" ? null : expect.anything(),
        );
        if (run === "bound")
          expect(viaRaw.value).toMatchObject({
            turnId: ids.turns.bound,
            schedule: { sokoBot: { userId: ids.user } },
          });
      });
    });

    describe("A3: an admin's retry takes a finished run", () => {
      const cases = [
        { name: "NULL previous turn and prompt", bound: 1 },
        {
          name: "a previous turn the run does not have",
          previousTurn: "bound",
          bound: 0,
        },
        { name: "another attempt", attempt: 2, bound: 0 },
        { name: "another bot", bot: "otherBot" as const, bound: 0 },
        { name: "another prompt", prompt: PROMPT, bound: 0 },
      ];
      it.each(cases)("$name", async (c) => {
        const input = {
          runId: ids.runs.failed,
          expectedStatus: "FAILED" as const,
          expectedAttempt: c.attempt ?? 3,
          previousTurnId: c.previousTurn ? ids.turns[c.previousTurn] : null,
          expectedPrompt: c.prompt ?? null,
          sokoBotId: ids[c.bot ?? "bot"],
          actingUserId: ids.user,
          workspaceId: ids.workspace,
          turnId: ids.turns.new,
          message: "Retry now.",
        };
        await expectTwins(
          async (db) =>
            (
              await db.sokoBotScheduleRun.updateMany({
                where: {
                  id: input.runId,
                  status: input.expectedStatus,
                  attempt: input.expectedAttempt,
                  turnId: input.previousTurnId,
                  prompt: input.expectedPrompt,
                  schedule: {
                    sokoBotId: input.sokoBotId,
                    ...sokoBotScheduleActingUserWhere(input.actingUserId),
                    workspaceId: input.workspaceId,
                  },
                },
                data: {
                  status: "RUNNING",
                  attempt: { increment: 1 },
                  turnId: input.turnId,
                  prompt: input.message,
                  completedAt: null,
                  errorKind: null,
                  errorDetail: null,
                  leaseToken: null,
                  leaseExpiresAt: null,
                },
              })
            ).count,
          (tx) => retryRun(mainnet, tx, input),
          c.bound,
        );
      });
    });

    describe("A4: the settlement loads the turn's run", () => {
      it.each([
        ["a turn with a run", "settled"],
        ["a turn without one", "none"],
      ])("%s", async (_name, turn) => {
        const turnId = ids.turns[turn];
        await expectTwins(
          (db) =>
            db.sokoBotScheduleRun.findUnique({
              where: { turnId },
              select: {
                id: true,
                scheduleId: true,
                status: true,
                attempt: true,
                leaseToken: true,
              },
            }),
          async (tx) =>
            (await readSettlementTurn(mainnet, tx, { id: turnId }, turnId))
              ?.scheduleRun,
          turn === "none"
            ? null
            : expect.objectContaining({ id: ids.runs.settled }),
        );
      });
    });

    describe("A5: the settlement ends the run", () => {
      const cases = [
        { name: "completed, NULL lease token", completed: true, bound: 1 },
        {
          name: "failed with a reason",
          completed: false,
          errorKind: "provider_down",
          errorDetail: "The provider is down",
          bound: 1,
        },
        {
          name: "failed, detail left as it is",
          completed: false,
          errorKind: "failed",
          errorDetail: undefined,
          bound: 1,
        },
        { name: "another attempt", completed: true, attempt: 2, bound: 0 },
        {
          name: "another lease token",
          completed: true,
          leaseToken: LEASE,
          bound: 0,
        },
        {
          name: "another status",
          completed: true,
          status: "CLAIMED" as const,
          bound: 0,
        },
      ];
      it.each(cases)("$name", async (c) => {
        const run = {
          id: ids.runs.settled,
          status: c.status ?? ("RUNNING" as const),
          attempt: c.attempt ?? 1,
          leaseToken: c.leaseToken ?? null,
        };
        const errorKind = c.completed ? null : (c.errorKind ?? null);
        const errorDetail = c.completed ? null : c.errorDetail;
        await expectTwins(
          async (db) =>
            (
              await db.sokoBotScheduleRun.updateMany({
                where: {
                  id: run.id,
                  status: run.status,
                  attempt: run.attempt,
                  leaseToken: run.leaseToken,
                },
                data: {
                  status: c.completed ? "COMPLETED" : "FAILED",
                  completedAt: NOW,
                  leaseToken: null,
                  leaseExpiresAt: null,
                  errorKind,
                  ...(errorDetail !== undefined ? { errorDetail } : {}),
                },
              })
            ).count,
          async (tx) =>
            (
              await settleRun(mainnet, tx, {
                run,
                completed: c.completed,
                now: NOW,
                errorKind,
                errorDetail,
              })
            ).count,
          c.bound,
        );
      });
    });

    describe("A6 to A8: a completed run counts, and the stop rule ends the schedule", () => {
      it("A6: counts a completed run and resets the failures", async () => {
        await expectTwins(
          async (db) => {
            await db.sokoBotSchedule.update({
              where: { id: ids.schedules.failing },
              data: {
                consecutiveFailures: 0,
                completedRuns: { increment: 1 },
              },
            });
            return { stopped: false };
          },
          (tx) =>
            recordCompletedScheduleRun(mainnet, tx, ids.schedules.failing, NOW),
          { stopped: false },
        );
      });

      it("A7 and A8: switches off a schedule whose stop rule is met and fences its unstarted runs", async () => {
        await expectTwins(
          async (db) => {
            await db.sokoBotSchedule.update({
              where: { id: ids.schedules.stop },
              data: {
                consecutiveFailures: 0,
                completedRuns: { increment: 1 },
              },
            });
            await db.sokoBotSchedule.update({
              where: { id: ids.schedules.stop },
              data: { enabled: false },
            });
            await db.sokoBotScheduleRun.updateMany({
              where: {
                scheduleId: ids.schedules.stop,
                status: { in: ["PENDING", "CLAIMED"] },
                turnId: null,
              },
              data: {
                status: "DEAD_LETTER",
                completedAt: NOW,
                leaseToken: null,
                leaseExpiresAt: null,
                errorKind: "schedule_stop_rule_met",
              },
            });
            return { stopped: true };
          },
          (tx) =>
            recordCompletedScheduleRun(mainnet, tx, ids.schedules.stop, NOW),
          { stopped: true },
        );
      });
    });

    describe("A9: a failed run counts against its schedule", () => {
      it("adds one failure", async () => {
        await expectTwins(
          async (db) => {
            await db.sokoBotSchedule.update({
              where: { id: ids.schedules.failing },
              data: { consecutiveFailures: { increment: 1 } },
            });
            return null;
          },
          async (tx) => {
            await countFailure(mainnet, tx, ids.schedules.failing);
            return null;
          },
          null,
        );
      });
    });

    describe("A11: a delivery reads its turn's schedule", () => {
      it.each([
        ["a scheduled turn", "bound"],
        ["a turn no schedule started", "none"],
        ["a built-in schedule's turn", "rhythm"],
      ])("%s", async (_name, turn) => {
        await expectTwins(
          (db) =>
            db.sokoBotScheduleRun.findUnique({
              where: { turnId: ids.turns[turn] },
              select: {
                schedule: { select: { name: true, systemKey: true } },
              },
            }),
          async (tx) =>
            (await readDeliveryOnSplitTx(mainnet, tx, ids.deliveries[turn]))
              .turn.scheduleRun,
          turn === "none"
            ? null
            : turn === "rhythm"
              ? { schedule: { name: "rhythm", systemKey: "daily-briefing" } }
              : { schedule: { name: "off", systemKey: null } },
        );
      });
    });
  },
);

/**
 * A10 opens and commits its own transaction, so its twin is the rows it
 * leaves against the rows `origin/main`'s calls leave in a rolled-back
 * transaction, on a schedule seeded for each test.
 */
describe.skipIf(!enabled)(
  "A10: the cron's count-limit check against the Prisma calls it replaces",
  () => {
    let userId: string;
    let workspaceId: string;
    let scheduleId: string;

    async function rowsOf(db: Pick<NetworkDb, "$queryRaw">) {
      const rows = await db.$queryRaw<{ row: Record<string, unknown> }[]>`
        SELECT to_jsonb(s) - 'updatedAt' AS row
        FROM ${mainnet.networkTable("soko_bot_schedule")} s
        WHERE s."workspaceId" = ${workspaceId}::uuid
        UNION ALL
        SELECT to_jsonb(r) - 'updatedAt'
        FROM ${mainnet.networkTable("soko_bot_schedule_run")} r
        JOIN ${mainnet.networkTable("soko_bot_schedule")} s ON s."id" = r."scheduleId"
        WHERE s."workspaceId" = ${workspaceId}::uuid
        ORDER BY 1
      `;
      return rows.map(({ row }) => row);
    }

    beforeEach(async () => {
      userId = randomUUID();
      await prisma.user.create({
        data: {
          id: userId,
          name: "Count-limit owner",
          email: `${userId}@example.test`,
          emailVerified: true,
          createdAt: new Date(),
          updatedAt: new Date(),
        },
      });
      workspaceId = (await prisma.workspace.create({ data: { userId } })).id;
      const botId = (
        await prisma.sokoBot.create({ data: { userId, workspaceId } })
      ).id;
      scheduleId = (
        await mainnet.networkDb.sokoBotSchedule.create({
          data: {
            sokoBotId: botId,
            requestedByUserId: userId,
            workspaceId,
            name: "Three runs",
            timezone: "UTC",
            cronExpression: "0 * * * *",
            prompt: PROMPT,
            nextRunAt: new Date(NOW.getTime() + HOUR),
            completedRuns: 3,
          },
        })
      ).id;
      const rootTurnId = randomUUID();
      await mainnet.networkDb.sokoBotSchedule.update({
        where: { id: scheduleId },
        data: {
          authority: jsonInput(
            attenuateForChildWork(
              mintTurnOwnerAuthority({
                turn: {
                  id: rootTurnId,
                  sokoBotId: botId,
                  workspaceId,
                  versionId: null,
                  source: "CHAT",
                  parentTurnId: null,
                  chainDepth: 0,
                  askedByUserId: userId,
                  requestedByUserId: userId,
                },
                actingUserId: userId,
                askedByKind: "OWNER",
                targetScope: { kind: "workspace" },
              }),
              "schedule",
              {
                versionId: null,
                scheduleId,
                scheduleEdit: {
                  kind: "owner_chat",
                  actorUserId: userId,
                  sokoBotId: botId,
                  workspaceId,
                  turnId: rootTurnId,
                  source: "CHAT",
                  parentTurnId: null,
                  chainDepth: 0,
                  askedByKind: "OWNER",
                },
                stopRule: { mode: "ends_after_runs", maxRuns: 3 },
              },
            ),
          ),
        },
      });
      for (const [offset, status] of [
        [1, "PENDING"],
        [2, "CLAIMED"],
      ] as const)
        await mainnet.networkDb.sokoBotScheduleRun.create({
          data: {
            scheduleId,
            scheduledFor: new Date(NOW.getTime() + offset * HOUR),
            status,
            prompt: PROMPT,
          },
        });
    });

    afterEach(async () => {
      await mainnet.networkDb.sokoBotSchedule.deleteMany({
        where: { workspaceId },
      });
      await prisma.user.deleteMany({ where: { id: userId } });
    });

    afterAll(async () => {
      await prisma.$disconnect();
    });

    it("switches off a met schedule and fences its unstarted runs as the Prisma calls do", async () => {
      let viaPrisma: Record<string, unknown>[] = [];
      await mainnet
        .netTransactionOnce(
          async (tx) => {
            await tx.$queryRaw`
              SELECT "id" FROM ${mainnet.networkTable("soko_bot_schedule")}
              WHERE "id" = ${scheduleId}::uuid
              FOR UPDATE
            `;
            await tx.sokoBotSchedule.update({
              where: { id: scheduleId },
              data: { enabled: false },
            });
            await tx.sokoBotScheduleRun.updateMany({
              where: {
                scheduleId,
                status: { in: ["PENDING", "CLAIMED"] },
                turnId: null,
              },
              data: {
                status: "DEAD_LETTER",
                completedAt: NOW,
                leaseToken: null,
                leaseExpiresAt: null,
                errorKind: "schedule_stop_rule_met",
              },
            });
            viaPrisma = await rowsOf(tx);
            throw new Rollback({ value: null, rows: [] });
          },
          { timeout: 20_000 },
        )
        .catch((error: unknown) => {
          if (!(error instanceof Rollback)) throw error;
        });

      expect(
        await disableScheduleIfCountLimitMet(mainnet, scheduleId, NOW),
      ).toBe(true);
      expect(await rowsOf(prisma)).toEqual(viaPrisma);
    });

    it("leaves a missing schedule alone", async () => {
      expect(
        await disableScheduleIfCountLimitMet(mainnet, randomUUID(), NOW),
      ).toBe(false);
    });
  },
);
