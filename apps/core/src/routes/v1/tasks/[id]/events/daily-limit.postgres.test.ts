/**
 * A Coworker's charge on a Task its owner's Soko Bot created, through Core's
 * `/v1` with a real Coworker key on a real PostgreSQL: it counts toward the
 * bot's daily credit limit, a charge over it pauses the Task with the reason
 * and no debit, and a person or a credit grant lets the Coworker try again.
 * RUN_DATABASE_INTEGRATION_TESTS=true DATABASE_URL=… [DATABASE_SCHEMA_*=… SPLIT_LAYOUT_RUN=must-pass] pnpm --filter core test src/routes/v1/tasks/[id]/events/daily-limit.postgres.test.ts
 */
// First: schemas built before this module loads have no `.openapi`, and the
// `/v1` router needs it on the ones `@sokosumi/utils` exports.
import "@hono/zod-openapi";

import type { TaskStatus } from "@sokosumi/database";
import { CORE_API_ERROR_KINDS, convertCreditsToCents } from "@sokosumi/utils";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

// Before any import reads the environment: a Mainnet deployment.
const pauseRead = vi.hoisted(() => {
  vi.stubEnv("NETWORK", "Mainnet");
  return { then: undefined as ((tx: unknown) => Promise<void>) | undefined };
});
vi.mock("@/lib/soko-bot/daily-credit-cap", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/lib/soko-bot/daily-credit-cap")>();
  return {
    ...actual,
    isPausedByDailyLimit: async (
      ...args: Parameters<typeof actual.isPausedByDailyLimit>
    ) => {
      const paused = await actual.isPausedByDailyLimit(...args);
      await pauseRead.then?.(args[0]);
      return paused;
    },
  };
});
// The flow publishes over Ably; the test env has no real key.
vi.mock("@/lib/ably/client", async () =>
  (await import("@/test/ably-client")).fakeAblyClientModule(),
);
vi.mock("@/helpers/calendar-invalidation", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/helpers/calendar-invalidation")>()),
  deliverCalendarInvalidationsNow: vi.fn(),
}));
vi.mock("@/helpers/task-notifications", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/helpers/task-notifications")>()),
  notifyTaskParticipantsAdded: vi.fn(),
  notifyTaskStatusEvent: vi.fn(),
}));

import { createPersonalWorkspace } from "@/helpers/personal-workspace";
import { createNetworkScope } from "@/lib/db/network-scope";
import prisma from "@/lib/db/prisma";
import { DAILY_LIMIT_PAUSE_COMMENT } from "@/lib/soko-bot/daily-credit-cap";
import { markOutOfCreditsTasksAsToppedUp } from "@/services/task-topup.service";
import { backendPid } from "@/test/lock-wait";
import {
  createApiKey,
  createCoreApp,
  createCoworkerKey,
  createPasswordUser,
  ORIGIN,
} from "@/test-fixtures/core-session";

const enabled =
  process.env.RUN_DATABASE_INTEGRATION_TESTS === "true" &&
  Boolean(process.env.DATABASE_URL?.startsWith("postgres"));
const TIMEOUT = 60_000;
const cents = convertCreditsToCents;
const mainnet = () => createNetworkScope("mainnet").networkDb;

const userIds: string[] = [];
const workspaceIds: string[] = [];
let app: ReturnType<typeof createCoreApp>;
let coworker: { id: string; token: string; vendorId: string };

/** An owner with `balance` credits and a Soko Bot limited to `limit` a day. */
async function owner(limit: number | null, balance = 1_000) {
  const user = await createPasswordUser("Daily limit fixture");
  userIds.push(user.id);
  const workspace = await createPersonalWorkspace(user.id);
  workspaceIds.push(workspace.id);
  await mainnet().creditBucket.deleteMany({ where: { userId: user.id } });
  await mainnet().transaction.deleteMany({ where: { userId: user.id } });
  await mainnet().transaction.create({
    data: {
      amount: cents(balance),
      userId: user.id,
      sourceCreditBucket: {
        create: { amount: cents(balance), userId: user.id },
      },
    },
  });
  const bot = await prisma.sokoBot.create({
    data: {
      userId: user.id,
      workspaceId: workspace.id,
      dailyCreditCap: limit,
    },
  });
  return {
    userId: user.id,
    workspaceId: workspace.id,
    botId: bot.id,
    token: await createApiKey(user.id),
  };
}
type Owner = Awaited<ReturnType<typeof owner>>;

async function task(
  payer: Owner,
  creator: "bot" | "person" = "bot",
  status: TaskStatus = "RUNNING",
) {
  const { id } = await prisma.task.create({
    data: {
      ownerId: payer.userId,
      ...(creator === "bot"
        ? { creatorSokoBotId: payer.botId }
        : { creatorUserId: payer.userId }),
      workspaceId: payer.workspaceId,
      assigneeId: coworker.id,
      name: "Daily limit fixture",
      status,
    },
  });
  return id;
}

async function postEvent(taskId: string, token: string, body: object) {
  const response = await app.request(`${ORIGIN}/v1/tasks/${taskId}/events`, {
    method: "POST",
    headers: {
      origin: ORIGIN,
      "content-type": "application/json",
      authorization: `Bearer ${token}`,
    },
    body: JSON.stringify(body),
  });
  return {
    status: response.status,
    body: (await response.json()) as {
      message?: string;
      kind?: string;
      data?: { status?: string };
    },
  };
}

const charge = (taskId: string, credits: number, status = "COMPLETED") =>
  postEvent(taskId, coworker.token, { status, comment: "The result", credits });

/** The Task's owner sets it to Ready, as in the status picker. */
const setReady = (payer: Owner, taskId: string) =>
  postEvent(taskId, payer.token, { status: "READY" });

/** What every credit grant to the owner runs. */
const grantWakes = (payer: Owner) =>
  prisma.$transaction((tx) =>
    markOutOfCreditsTasksAsToppedUp({
      organizationId: null,
      userId: payer.userId,
      tx,
    }),
  );

async function state(taskId: string) {
  const { status, events } = await prisma.task.findUniqueOrThrow({
    where: { id: taskId },
    select: {
      status: true,
      events: {
        orderBy: [{ createdAt: "asc" }, { id: "asc" }],
        select: { status: true, comment: true, cents: true, coworkerId: true },
      },
    },
  });
  return { status, events };
}

async function debited(payer: Owner) {
  const { _sum } = await mainnet().transaction.aggregate({
    where: { userId: payer.userId, amount: { lt: 0 } },
    _sum: { amount: true },
  });
  return -(_sum.amount ?? 0n);
}

const setLimit = (payer: Owner, dailyCreditCap: number | null) =>
  prisma.sokoBot.update({
    where: { id: payer.botId },
    data: { dailyCreditCap },
  });

describe.skipIf(!enabled)(
  "Coworker charges and a bot's daily limit (PostgreSQL)",
  () => {
    beforeAll(async () => {
      app = createCoreApp();
      const key = await createCoworkerKey();
      const row = await prisma.coworker.findFirstOrThrow({
        where: { vendorId: key.vendorId },
      });
      await prisma.coworker.update({
        where: { id: row.id },
        data: { capabilities: ["tasks"], isWhitelisted: true },
      });
      coworker = { id: row.id, ...key };
    }, TIMEOUT);

    afterAll(async () => {
      const billed = { userId: { in: userIds } };
      await prisma.task.deleteMany({
        where: { workspaceId: { in: workspaceIds } },
      });
      await mainnet().creditConsumption.deleteMany({
        where: { transaction: billed },
      });
      await mainnet().creditBucket.deleteMany({ where: billed });
      await mainnet().transaction.deleteMany({ where: billed });
      await prisma.sokoBot.deleteMany({ where: billed });
      await prisma.workspace.deleteMany({
        where: { id: { in: workspaceIds } },
      });
      await prisma.subscription.deleteMany({
        where: { referenceId: { in: userIds } },
      });
      await prisma.user.deleteMany({ where: { id: { in: userIds } } });
      await prisma.coworker.deleteMany({
        where: { vendorId: coworker.vendorId },
      });
      await prisma.vendor.delete({ where: { id: coworker.vendorId } });
    }, TIMEOUT);

    it(
      "pauses the Task over the limit without a debit until a retried charge fits",
      async () => {
        const payer = await owner(10);
        const first = await task(payer);
        const second = await task(payer);
        expect((await charge(first, 6)).status).toBe(201);

        const refused = await charge(second, 6);
        expect(refused.status).toBe(422);
        expect(refused.body).toMatchObject({
          message: DAILY_LIMIT_PAUSE_COMMENT,
          kind: CORE_API_ERROR_KINDS.INSUFFICIENT_BALANCE,
        });
        // The work and the open charge stay visible, with the reason last.
        expect(await state(second)).toEqual({
          status: "OUT_OF_CREDITS",
          events: [
            {
              status: "OUT_OF_CREDITS",
              comment: "The result",
              cents: cents(6),
              coworkerId: coworker.id,
            },
            {
              status: null,
              comment: DAILY_LIMIT_PAUSE_COMMENT,
              cents: null,
              coworkerId: null,
            },
          ],
        });
        expect(await debited(payer)).toBe(cents(6));

        // New credits wake it like any pause; the limit still refuses the charge.
        await grantWakes(payer);
        expect((await state(second)).status).toBe("CREDITS_TOPPED_UP");
        expect((await charge(second, 6)).body.message).toBe(
          DAILY_LIMIT_PAUSE_COMMENT,
        );
        expect((await state(second)).status).toBe("OUT_OF_CREDITS");
        expect(await debited(payer)).toBe(cents(6));

        // Resumed too early, the charge is refused and explained again.
        await setLimit(payer, 11);
        const resumed = await setReady(payer, second);
        expect(resumed).toMatchObject({
          status: 201,
          body: { data: { status: "CREDITS_TOPPED_UP" } },
        });
        expect((await state(second)).status).toBe("CREDITS_TOPPED_UP");
        expect((await charge(second, 6)).body.message).toBe(
          DAILY_LIMIT_PAUSE_COMMENT,
        );
        expect((await state(second)).status).toBe("OUT_OF_CREDITS");
        expect(await debited(payer)).toBe(cents(6));

        await setLimit(payer, 12);
        expect((await setReady(payer, second)).status).toBe(201);
        expect((await charge(second, 6)).status).toBe(201);
        expect((await state(second)).status).toBe("COMPLETED");
        expect(await debited(payer)).toBe(cents(12));
      },
      TIMEOUT,
    );

    it(
      "resumes the charge once when two people set the Task to Ready together",
      async () => {
        const payer = await owner(5);
        const id = await task(payer);
        expect((await charge(id, 6)).status).toBe(422);

        // Both read the pause on their own connection before either writes.
        const pids: number[] = [];
        const bothRead = Promise.withResolvers<void>();
        pauseRead.then = async (tx) => {
          if (pids.length === 2) return;
          pids.push(await backendPid(tx as Parameters<typeof backendPid>[0]));
          if (pids.length === 2) bothRead.resolve();
          await bothRead.promise;
        };
        const answers = await Promise.all([
          setReady(payer, id),
          setReady(payer, id),
        ]).finally(() => {
          pauseRead.then = undefined;
        });

        expect(new Set(pids).size).toBe(2);
        expect(answers.map(({ status }) => status).sort()).toEqual([201, 409]);
        expect(answers.find(({ status }) => status === 409)?.body.kind).toBe(
          CORE_API_ERROR_KINDS.TASK_STATUS_CONFLICT,
        );
        const after = await state(id);
        expect(after.status).toBe("CREDITS_TOPPED_UP");
        expect(after.events).toHaveLength(3);
      },
      TIMEOUT,
    );

    it(
      "resumes the charge when a newer pause replaced the limit pause a Ready read",
      async () => {
        const payer = await owner(5, 1);
        const id = await task(payer);
        expect((await charge(id, 6)).status).toBe(422);

        // After the read: another Ready resumes the Task, and a short balance
        // pauses it again before the first Ready writes.
        pauseRead.then = async () => {
          pauseRead.then = undefined;
          expect((await setReady(payer, id)).status).toBe(201);
          await setLimit(payer, null);
          expect((await charge(id, 6)).body.message).toBe(
            "Insufficient balance",
          );
        };
        const late = await setReady(payer, id);

        expect(pauseRead.then).toBeUndefined();
        expect(late).toMatchObject({
          status: 201,
          body: { data: { status: "CREDITS_TOPPED_UP" } },
        });
        expect((await state(id)).status).toBe("CREDITS_TOPPED_UP");
        expect(await debited(payer)).toBe(0n);
      },
      TIMEOUT,
    );

    it(
      "keeps Ready as it is on a short balance, also after a limit pause",
      async () => {
        const payer = await owner(5, 1);
        const id = await task(payer);
        expect((await charge(id, 6)).status).toBe(422);
        await setLimit(payer, null);
        await setReady(payer, id);
        expect((await charge(id, 6)).body.message).toBe("Insufficient balance");
        // A person who quotes the reason does not turn it into a limit pause.
        await postEvent(id, payer.token, {
          comment: DAILY_LIMIT_PAUSE_COMMENT,
        });
        await setReady(payer, id);
        expect((await state(id)).status).toBe("READY");
      },
      TIMEOUT,
    );

    it(
      "keeps an ended Task as it is",
      async () => {
        const payer = await owner(5);
        const id = await task(payer, "bot", "COMPLETED");
        expect((await charge(id, 6)).status).toBe(422);
        expect(await state(id)).toEqual({ status: "COMPLETED", events: [] });
        expect(await debited(payer)).toBe(0n);
      },
      TIMEOUT,
    );

    it(
      "leaves a person's Tasks and a short balance to the balance alone",
      async () => {
        const payer = await owner(5, 10);
        const own = await task(payer, "person");
        expect((await charge(own, 6)).status).toBe(201);

        await setLimit(payer, null);
        const short = await task(payer);
        const refused = await charge(short, 6);
        expect(refused.body.message).toBe("Insufficient balance");
        expect((await state(short)).events).toHaveLength(1);
        // Ready stays Ready there: only a limit pause resumes the charge.
        await setReady(payer, short);
        expect((await state(short)).status).toBe("READY");
      },
      TIMEOUT,
    );

    it(
      "debits only one of two charges sent together",
      async () => {
        const payer = await owner(10);
        const tasks = [await task(payer), await task(payer)];
        const answers = await Promise.all(tasks.map((id) => charge(id, 6)));
        expect(answers.map(({ status }) => status).sort()).toEqual([201, 422]);
        expect(await debited(payer)).toBe(cents(6));
        expect(
          (
            await Promise.all(tasks.map(async (id) => (await state(id)).status))
          ).sort(),
        ).toEqual(["COMPLETED", "OUT_OF_CREDITS"]);
      },
      TIMEOUT,
    );
  },
);
