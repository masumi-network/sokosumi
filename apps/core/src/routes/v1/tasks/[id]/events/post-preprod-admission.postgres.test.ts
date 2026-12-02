/**
 * A credit-only Task event on Preprod, behind Preprod's pause, through Core's
 * `/v1` with a real Coworker key on a real PostgreSQL (ticket 29, slice 3c):
 * while Preprod is open the charge is recorded at its price on Preprod with no
 * credits taken, the Task moves as for a funded Mainnet charge, and no claim
 * is written; paused, without its pause row, or with a control it cannot read,
 * the request answers the retryable 503 and writes nothing in any schema.
 *
 * The admission is one moment: the payment's serializable transaction locks
 * the pause row FOR SHARE (`networkStamp`) before its first write and holds
 * it to the commit. Against the operator's real pause, gated, in both orders:
 * the payment first commits and the pause waits for it; the pause first makes
 * the payment's transaction fail with 40001, retry and answer 503. Against
 * the operator's real raise the same two orders: the payment first commits
 * at the old generation and the raise waits; the raise first makes it retry
 * and be admitted at the raised one.
 *
 * Opt-in (`RUN_HIRE_LOCK_HOLD=true`): with the pause row held 6.25 s, a
 * Preprod charge waits and a Mainnet charge does not, on both layouts.
 *
 * Split layout only, but the Mainnet hold case runs on both.
 * RUN_DATABASE_INTEGRATION_TESTS=true DATABASE_URL=… [DATABASE_SCHEMA_*=… SPLIT_LAYOUT_RUN=must-pass] pnpm --filter core test src/routes/v1/tasks/[id]/events/post-preprod-admission.postgres.test.ts
 */
// First: schemas built before this module loads have no `.openapi`, and the
// `/v1` router needs it on the ones `@sokosumi/utils` exports.
import "@hono/zod-openapi";

import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import { onSplitLayout } from "@/test/split-layout";

// Before any import reads the environment: Preprod is on in the split run
// only, on a deployment whose `NETWORK` is Mainnet, as the unified one.
await vi.hoisted(async () => {
  const { isSplitLayout } = await import("@/test/split-layout-pending");
  vi.stubEnv(
    "NETWORK_PREPROD_ENABLED",
    isSplitLayout(process.env) ? "true" : "false",
  );
  vi.stubEnv("NETWORK", "Mainnet");
});

const outside = vi.hoisted(() => ({
  background: [] as Promise<unknown>[],
  /** Held after the stamp, before the charge: the payment's backend. */
  charge: null as null | {
    reached: (pid: number) => void;
    release: Promise<void>;
  },
  /** Held after the operator's update, before its commit: its backend. */
  operator: null as null | {
    reached: (pid: number) => void;
    release: Promise<void>;
  },
  /** Each `networkStamp` call of a payment: whether it threw a conflict. */
  stamps: [] as string[],
  email: vi.fn(async () => undefined),
}));
vi.mock("@vercel/functions", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@vercel/functions")>()),
  waitUntil: (promise: Promise<unknown>) => {
    outside.background.push(promise);
  },
}));
vi.mock("@/helpers/preprod-control", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/helpers/preprod-control")>();
  const { isPrismaTransactionConflict } = await import("@/helpers/prisma");
  return {
    ...actual,
    networkStamp: (async (...args) => {
      try {
        const stamped = await actual.networkStamp(...args);
        outside.stamps.push(`open ${stamped.preprodGeneration ?? "-"}`);
        return stamped;
      } catch (error) {
        outside.stamps.push(
          isPrismaTransactionConflict(error)
            ? "conflict"
            : String(
                (error as { cause?: { kind?: string } }).cause?.kind ?? error,
              ),
        );
        throw error;
      }
    }) satisfies typeof actual.networkStamp,
  };
});
vi.mock("@/helpers/preprod-access", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/helpers/preprod-access")>();
  return {
    ...actual,
    recordPreprodAccessChange: (async (...args) => {
      const held = outside.operator;
      if (held) {
        outside.operator = null;
        const [{ pid }] = await args[0].$queryRaw<
          [{ pid: number }]
        >`SELECT pg_backend_pid() AS pid`;
        held.reached(pid);
        await held.release;
      }
      return actual.recordPreprodAccessChange(...args);
    }) satisfies typeof actual.recordPreprodAccessChange,
  };
});
vi.mock(
  "@/routes/v1/tasks/[id]/events/settle-charge",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("@/routes/v1/tasks/[id]/events/settle-charge")
      >();
    return {
      settleTaskEventCharge: (async (...args) => {
        const held = outside.charge;
        if (held) {
          outside.charge = null;
          const [{ pid }] = await args[0].tx.$queryRaw<
            [{ pid: number }]
          >`SELECT pg_backend_pid() AS pid`;
          held.reached(pid);
          await held.release;
        }
        return actual.settleTaskEventCharge(...args);
      }) satisfies typeof actual.settleTaskEventCharge,
    };
  },
);
vi.mock("@/helpers/billing-notification-email", () => ({
  sendBillingNotificationEmail: outside.email,
}));
vi.mock("@/helpers/notification-publish-queue", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/helpers/notification-publish-queue")
  >()),
  scheduleNotificationPublish: vi.fn(),
}));
vi.mock("@/helpers/notification-email-dispatch", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/helpers/notification-email-dispatch")
  >()),
  dispatchNotificationEmail: vi.fn(async () => undefined),
}));
vi.mock("@/lib/ably/publish", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/ably/publish")>()),
  publishTaskEventData: vi.fn(),
}));
vi.mock("@/helpers/calendar-invalidation", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/helpers/calendar-invalidation")>()),
  deliverCalendarInvalidationsNow: vi.fn(),
}));
vi.mock("@/helpers/task-notifications", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/helpers/task-notifications")>()),
  notifyTaskParticipantsAdded: vi.fn(),
  notifyTaskStatusEvent: vi.fn(),
}));

import { NotificationKind } from "@sokosumi/database";
import { BILLING_LOW_BALANCE_MESSAGE_KEY } from "@sokosumi/utils";

import {
  PREPROD_GENERATION_KEY,
  PREPROD_PAUSE_KEY,
  raisePreprodGeneration,
  setPreprodPaused,
} from "@/helpers/preprod-control";
import prisma from "@/lib/db/prisma";
import type { Network } from "@/lib/network";
import { expectCoreLog } from "@/test/core-log";
import { recordStatements } from "@/test/record-statements";
import { createCoreApp } from "@/test-fixtures/core-session";
import {
  type Answer,
  client,
  coworkerOf,
  credits,
  gate,
  heldRaise,
  keepControl,
  made,
  owner,
  removeMade,
  send,
  setControl,
  sharedSchema,
  task,
  waiterOn,
  world,
} from "@/test-fixtures/preprod-task-payment";

const enabled =
  process.env.RUN_DATABASE_INTEGRATION_TESTS === "true" &&
  Boolean(process.env.DATABASE_URL?.startsWith("postgres"));
const holding = enabled && process.env.RUN_HIRE_LOCK_HOLD === "true";

const SETUP_TIMEOUT = 60_000;
const CASE_TIMEOUT = 60_000;
const HOLD_MS = 6_250;

const record = made();
let app: ReturnType<typeof createCoreApp>;
let coworker: { id: string; token: string };

/** One credit-only event, its background work awaited. */
async function post(
  taskId: string,
  body: unknown,
  network?: Network,
): Promise<Answer> {
  const answer = await send(app, coworker.token, taskId, body, network);
  while (outside.background.length > 0) {
    await Promise.allSettled(outside.background.splice(0));
  }
  return answer;
}

beforeAll(async () => {
  if (!enabled) return;
  app = createCoreApp();
  coworker = await coworkerOf(record);
  await keepControl(record);
}, SETUP_TIMEOUT);

afterAll(async () => {
  if (enabled) await removeMade(record);
}, SETUP_TIMEOUT);

beforeEach(() => {
  outside.charge = null;
  outside.operator = null;
  outside.stamps.length = 0;
  outside.email.mockClear();
});

describe.runIf(enabled && onSplitLayout)(
  "A credit-only Task event on Preprod, behind Preprod's pause",
  () => {
    it(
      "records an open Preprod charge at its price with no credits, the same Task transition, and no claim",
      async () => {
        await setControl("open", "4");
        // An empty wallet: Preprod is never short.
        const payer = await owner(record, 0);
        const taskId = await task(record, payer, coworker.id);
        const answer = await post(
          taskId,
          { credits: 2, status: "COMPLETED" },
          "preprod",
        );
        expect(answer.status).toBe(201);
        expect(answer.body.data).toMatchObject({
          status: "COMPLETED",
          credits: 2,
        });
        const after = await world(payer.id, taskId);
        expect(after.task.status).toBe("COMPLETED");
        expect(after.preprod.transactions.map((row) => row.amount)).toEqual([
          -credits(2),
        ]);
        expect([
          after.preprod.buckets,
          after.preprod.consumptions,
          after.preprod.claims,
        ]).toEqual([[], [], []]);
        expect(after.mainnet.transactions).toEqual([]);
        expect(after.events).toMatchObject([
          {
            status: "COMPLETED",
            network: "preprod",
            cents: credits(2),
            transactionId: after.preprod.transactions[0]?.id,
          },
        ]);
        expect(outside.stamps).toEqual(["open 4"]);
        expect(
          await prisma.notification.count({
            where: { userId: payer.id, kind: NotificationKind.BILLING },
          }),
        ).toBe(0);
        expect(outside.email).not.toHaveBeenCalled();

        // Funded below the warning threshold on Mainnet and empty on Preprod:
        // Preprod sends no notice, while a real Mainnet charge fires both row
        // and email so a wrong Mainnet warning would be observable.
        const lowMainnet = await owner(record, 5);
        const lowTask = await task(record, lowMainnet, coworker.id);
        const lowMainnetBefore = await world(lowMainnet.id, lowTask);
        const preprodLow = await post(lowTask, { credits: 2 }, "preprod");
        expect(preprodLow.status).toBe(201);
        const afterPreprodLow = await world(lowMainnet.id, lowTask);
        expect(afterPreprodLow.mainnet).toEqual(lowMainnetBefore.mainnet);
        expect(
          afterPreprodLow.preprod.transactions.map((row) => row.amount),
        ).toEqual([-credits(2)]);
        expect(
          await prisma.notification.count({
            where: { userId: lowMainnet.id, kind: NotificationKind.BILLING },
          }),
        ).toBe(0);
        expect(outside.email).not.toHaveBeenCalled();

        const mainnetLow = await post(lowTask, { credits: 1 }, "mainnet");
        expect(mainnetLow.status).toBe(201);
        expect(
          await prisma.notification.findMany({
            where: { userId: lowMainnet.id, kind: NotificationKind.BILLING },
            select: { userId: true, referenceId: true, messageKey: true },
          }),
        ).toEqual([
          {
            userId: lowMainnet.id,
            referenceId: lowMainnet.id,
            messageKey: BILLING_LOW_BALANCE_MESSAGE_KEY,
          },
        ]);
        expect(outside.email).toHaveBeenCalledTimes(1);
        expect(outside.email).toHaveBeenCalledWith(
          expect.objectContaining({
            userId: lowMainnet.id,
            messageKey: BILLING_LOW_BALANCE_MESSAGE_KEY,
          }),
        );

        // The same charge on Mainnet with no credits pauses the Task, as before.
        const short = await owner(record, 0);
        const shortTask = await task(record, short, coworker.id);
        const paused = await post(shortTask, { credits: 2 }, "mainnet");
        expect([paused.status, paused.body.kind]).toEqual([
          422,
          "insufficient_balance",
        ]);
      },
      CASE_TIMEOUT,
    );

    it(
      "reads Preprod's pause and generation once each, on the connection and inside the transaction that writes the charge",
      async () => {
        await setControl("open", "4");
        const payer = await owner(record);
        const taskId = await task(record, payer, coworker.id);
        const recorded = recordStatements();
        let answer: Answer;
        try {
          answer = await post(taskId, { credits: 1 }, "preprod");
        } finally {
          recorded.restore();
        }
        expect(answer.status).toBe(201);
        const { statements, texts, clients } = recorded;
        const keys = [PREPROD_PAUSE_KEY, PREPROD_GENERATION_KEY];
        const control = statements.flatMap((values, at) =>
          values.some((value) => keys.includes(value as string)) ? [at] : [],
        );
        // Each control row once in the whole request: no second read anywhere.
        expect(
          control.map((at) =>
            statements[at]?.find((value) => keys.includes(value as string)),
          ),
        ).toEqual(keys);
        const debitId = (await world(payer.id, taskId)).preprod.transactions[0]
          ?.id;
        const debit = statements.findIndex((values) =>
          values.includes(debitId),
        );
        expect(debit).toBeGreaterThan(-1);
        const writer = clients[debit];
        // The writer's own statements, in order: BEGIN, …, both control
        // reads, …, the debit, …, COMMIT, with no boundary in between.
        const own = texts.flatMap((text, at) =>
          clients[at] === writer ? [{ at, text: text.trim() }] : [],
        );
        const begin = own.findLast(
          ({ at, text }) => at < (control[0] ?? 0) && text === "BEGIN",
        );
        const commit = own.find(
          ({ at, text }) => at > debit && text === "COMMIT",
        );
        expect(begin).toBeDefined();
        expect(commit).toBeDefined();
        expect(
          control.every(
            (at) =>
              clients[at] === writer && at > (begin?.at ?? 0) && at < debit,
          ),
        ).toBe(true);
        expect(
          own.filter(
            ({ at, text }) =>
              at > (begin?.at ?? 0) &&
              at < (commit?.at ?? 0) &&
              ["BEGIN", "COMMIT", "ROLLBACK"].includes(text),
          ),
        ).toEqual([]);
      },
      CASE_TIMEOUT,
    );

    it.each([
      ["paused", "paused", "4", "preprod_paused"],
      ["without its pause row", null, "4", "preprod_paused"],
      [
        "with a generation it cannot read",
        "open",
        "x",
        "preprod_control_unavailable",
      ],
    ] as const)(
      "answers a Preprod charge with the retryable 503 %s, writing nothing; Mainnet charges go on",
      async (_label, pause, generation, kind) => {
        if (kind === "preprod_control_unavailable")
          expectCoreLog(
            "error",
            "Could not read the Preprod pause and generation",
          );
        await setControl(pause, generation);
        const payer = await owner(record);
        const taskId = await task(record, payer, coworker.id);
        const before = await world(payer.id, taskId);
        const refused = await post(
          taskId,
          { credits: 1, status: "COMPLETED" },
          "preprod",
        );
        expect([refused.status, refused.body.kind]).toEqual([503, kind]);
        // Every row of the payer and the Task in all three schemas.
        expect(await world(payer.id, taskId)).toEqual(before);

        const mainnet = await post(taskId, { credits: 1 }, "mainnet");
        expect(mainnet.status).toBe(201);
        expect(
          (await world(payer.id, taskId)).mainnet.transactions.map(
            (row) => row.amount,
          ),
        ).toEqual([credits(10), -credits(1)]);
      },
      CASE_TIMEOUT,
    );

    it(
      "commits a payment that holds the pause row before the operator's pause, which waits for it",
      async () => {
        await setControl("open", "5");
        const payer = await owner(record);
        const taskId = await task(record, payer, coworker.id);
        const watch = await client();
        try {
          const at = gate<number>();
          const release = gate();
          outside.charge = { reached: at.open, release: release.passed };
          const paying = post(taskId, { credits: 1 }, "preprod");
          const holder = await at.passed;
          const pausing = setPreprodPaused({
            paused: true,
            operatorId: "fixture-operator",
            reason: "fixture pause",
          });
          // The operator's update waits on the payment's FOR SHARE lock.
          await waiterOn(watch, holder);
          release.open();
          const answer = await paying;
          expect(answer.status).toBe(201);
          expect((await pausing).paused).toBe(true);
          expect(outside.stamps).toEqual(["open 5"]);
          const after = await world(payer.id, taskId);
          expect(after.preprod.transactions.map((row) => row.amount)).toEqual([
            -credits(1),
          ]);
          expect(after.events).toMatchObject([{ network: "preprod" }]);
          // Paused now: the next one is refused.
          const next = await post(taskId, { credits: 1 }, "preprod");
          expect([next.status, next.body.kind]).toEqual([
            503,
            "preprod_paused",
          ]);
        } finally {
          await watch.end();
        }
      },
      CASE_TIMEOUT,
    );

    it(
      "makes a payment that reaches the pause row after the operator's pause fail with 40001, retry and answer 503",
      async () => {
        await setControl("open", "5");
        const payer = await owner(record);
        const taskId = await task(record, payer, coworker.id);
        const before = await world(payer.id, taskId);
        const watch = await client();
        try {
          const at = gate<number>();
          const release = gate();
          outside.operator = { reached: at.open, release: release.passed };
          const pausing = setPreprodPaused({
            paused: true,
            operatorId: "fixture-operator",
            reason: "fixture pause",
          });
          const holder = await at.passed;
          const paying = post(taskId, { credits: 1 }, "preprod");
          // The payment's FOR SHARE waits on the operator's update.
          await waiterOn(watch, holder);
          release.open();
          expect((await pausing).paused).toBe(true);
          const answer = await paying;
          expect([answer.status, answer.body.kind]).toEqual([
            503,
            "preprod_paused",
          ]);
          // The first attempt saw the pause commit under it: 40001, then the
          // retry read the pause.
          expect(outside.stamps).toEqual(["conflict", "preprod_paused"]);
          expect(await world(payer.id, taskId)).toEqual(before);
        } finally {
          await watch.end();
        }
      },
      CASE_TIMEOUT,
    );
    it(
      "commits a payment that holds the pause row before the operator's raise at the old generation; the raise waits for it",
      async () => {
        await setControl("open", "5");
        const payer = await owner(record);
        const taskId = await task(record, payer, coworker.id);
        const watch = await client();
        try {
          const at = gate<number>();
          const release = gate();
          outside.charge = { reached: at.open, release: release.passed };
          const paying = post(taskId, { credits: 1 }, "preprod");
          const holder = await at.passed;
          const raising = raisePreprodGeneration();
          await waiterOn(watch, holder);
          release.open();
          expect((await paying).status).toBe(201);
          expect(await raising).toBe(6);
          expect(outside.stamps).toEqual(["open 5"]);
          expect(
            (await world(payer.id, taskId)).preprod.transactions.map(
              (row) => row.amount,
            ),
          ).toEqual([-credits(1)]);
        } finally {
          await watch.end();
        }
      },
      CASE_TIMEOUT,
    );

    it(
      "makes a payment that reaches the pause row after the operator's raise fail with 40001, retry and be admitted at the raised generation",
      async () => {
        await setControl("open", "5");
        const payer = await owner(record);
        const taskId = await task(record, payer, coworker.id);
        const watch = await client();
        try {
          const raise = await heldRaise(raisePreprodGeneration, watch);
          const paying = post(taskId, { credits: 1 }, "preprod");
          await waiterOn(watch, raise.pid);
          expect(await raise.commit()).toBe(6);
          expect((await paying).status).toBe(201);
          expect(outside.stamps).toEqual(["conflict", "open 6"]);
          expect(
            (await world(payer.id, taskId)).preprod.transactions.map(
              (row) => row.amount,
            ),
          ).toEqual([-credits(1)]);
        } finally {
          await watch.end();
        }
      },
      CASE_TIMEOUT,
    );
  },
);

describe.runIf(holding)(
  "A Task charge behind Preprod's pause row held 6.25 s",
  () => {
    it.each(
      onSplitLayout
        ? (["preprod", "mainnet"] as const)
        : (["mainnet"] as const),
    )(
      "a %s charge, the row held after PostgreSQL reports the wait",
      async (network) => {
        if (onSplitLayout) await setControl("open", "6");
        const payer = await owner(record);
        const taskId = await task(record, payer, coworker.id);
        const holder = await client();
        const watch = await client();
        try {
          const {
            rows: [self],
          } = await holder.query("SELECT pg_backend_pid() AS pid");
          await holder.query("BEGIN");
          // The operator's fence: the pause row's update, uncommitted.
          await holder.query(
            `UPDATE "${sharedSchema()}"."sync_metadata" SET "cursorId" = "cursorId" WHERE "key" = $1`,
            [PREPROD_PAUSE_KEY],
          );
          const sent = Date.now();
          const paying = post(taskId, { credits: 1 }, network);
          if (network === "preprod") {
            // The read of the pause row outlasts Prisma's 5 s transaction
            // limit: the control counts as unreadable, the retryable 503.
            expectCoreLog(
              "error",
              "Could not read the Preprod pause and generation",
            );
            const before = await world(payer.id, taskId);
            await waiterOn(watch, self.pid);
            const waiting = Date.now();
            await new Promise((resolve) => setTimeout(resolve, HOLD_MS));
            await holder.query("ROLLBACK");
            const answer = await paying;
            expect([answer.status, answer.body.kind]).toEqual([
              503,
              "preprod_control_unavailable",
            ]);
            // It waited until the limit, not less.
            expect(Date.now() - sent).toBeGreaterThanOrEqual(5_000);
            expect(Date.now() - waiting).toBeGreaterThanOrEqual(HOLD_MS);
            expect(await world(payer.id, taskId)).toEqual(before);
          } else {
            const answer = await paying;
            expect(answer.status).toBe(201);
            expect(Date.now() - sent).toBeLessThan(HOLD_MS);
            await holder.query("ROLLBACK");
          }
        } finally {
          await holder.end();
          await watch.end();
        }
      },
      CASE_TIMEOUT,
    );
  },
);
