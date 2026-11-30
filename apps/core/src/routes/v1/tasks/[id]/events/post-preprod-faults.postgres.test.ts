/**
 * A statement that fails inside a Preprod Task payment's transaction, on a
 * real PostgreSQL through Core's `/v1` with a real Coworker key (ticket 29,
 * slice 3c). After each statement of the payment's serializable transaction,
 * the fence's two reads included, PostgreSQL itself runs a failing statement
 * on the same connection: the transaction is aborted, as by any database
 * failure at that point. Every row of the payer and the Task stays as it was
 * in all three schemas, and no node is called. The fence comes before the
 * first write, so nothing is lost when it refuses.
 *
 * Split layout only: on today's layout Preprod's schema is Mainnet's.
 * `FAULT_OUTCOME_DIR` keeps the answers.
 * RUN_DATABASE_INTEGRATION_TESTS=true DATABASE_URL=… DATABASE_SCHEMA_*=… SPLIT_LAYOUT_RUN=must-pass pnpm --filter core test src/routes/v1/tasks/[id]/events/post-preprod-faults.postgres.test.ts
 */
// First: schemas built before this module loads have no `.openapi`, and the
// `/v1` router needs it on the ones `@sokosumi/utils` exports.
import "@hono/zod-openapi";

import { mkdirSync, writeFileSync } from "node:fs";
import { ok } from "neverthrow";
import type { Pool, PoolClient } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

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
  node: [] as string[],
  /** Statements of the last payment transaction that ran without a fault. */
  counted: 0,
  /** Each statement of the last payment transaction, in order. */
  texts: [] as string[],
  fault: null as null | { after: number; done: boolean },
}));
vi.mock("@vercel/functions", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@vercel/functions")>();
  return {
    ...actual,
    waitUntil: (promise: Promise<unknown>) => {
      outside.background.push(promise);
    },
    attachDatabasePool: (pool: Pool) => {
      pool.on("connect", (client: PoolClient) => {
        const run = client.query.bind(client) as (
          ...args: unknown[]
        ) => Promise<unknown>;
        // The payment's transaction on this connection, and its statements.
        let open: { payment: boolean; texts: string[] } | null = null;
        (client as { query: unknown }).query = async (...args: unknown[]) => {
          const [first] = args;
          const text =
            typeof first === "string"
              ? first
              : ((first as { text?: string } | undefined)?.text ?? "");
          const result = await run(...args);
          if (text === "BEGIN") {
            open = { payment: false, texts: [] };
            return result;
          }
          if (!open) return result;
          if (text === "COMMIT" || text === "ROLLBACK") {
            if (open.payment && text === "COMMIT") {
              outside.counted = open.texts.length;
              outside.texts = open.texts;
            }
            open = null;
            return result;
          }
          open.texts.push(text);
          // The route's payment is its one Serializable transaction.
          if (open.texts.length === 1)
            open.payment =
              text === "SET TRANSACTION ISOLATION LEVEL SERIALIZABLE";
          const fault = outside.fault;
          if (
            open.payment &&
            fault &&
            !fault.done &&
            fault.after === open.texts.length
          ) {
            fault.done = true;
            // PostgreSQL fails it: 22012, and the transaction is aborted.
            await run("SELECT 1 / 0");
          }
          return result;
        };
      });
      actual.attachDatabasePool(pool);
    },
  };
});
vi.mock("@/clients/masumi", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/clients/masumi")>()),
  masumiClients: (network: string) => ({
    payment: {
      createPurchaseFromMasumiTaskPayment: async () => {
        outside.node.push(`${network} create`);
        return ok({ id: `purchase-${network}` });
      },
      resolveMasumiTaskPaymentPurchase: async () => {
        outside.node.push(`${network} resolve`);
        return ok({ id: `purchase-${network}` });
      },
    },
  }),
}));
vi.mock("@/helpers/billing-notification-email", () => ({
  sendBillingNotificationEmail: vi.fn(async () => undefined),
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

import { expectCoreLog } from "@/test/core-log";
import { createCoreApp } from "@/test-fixtures/core-session";
import {
  coworkerOf,
  creditCosts,
  keepControl,
  made,
  owner,
  payment,
  removeMade,
  send,
  setControl,
  task,
  world,
} from "@/test-fixtures/preprod-task-payment";

const enabled =
  process.env.RUN_DATABASE_INTEGRATION_TESTS === "true" &&
  Boolean(process.env.DATABASE_URL?.startsWith("postgres")) &&
  onSplitLayout;

const SETUP_TIMEOUT = 60_000;
/** One case runs the payment once per statement of its transaction. */
const CASE_TIMEOUT = 240_000;

const record = made();
let app: ReturnType<typeof createCoreApp>;
let coworker: { id: string; token: string };
let unit: string;

async function pay(taskId: string, body: unknown, network?: "preprod") {
  const answer = await send(app, coworker.token, taskId, body, network);
  while (outside.background.length > 0) {
    await Promise.allSettled(outside.background.splice(0));
  }
  return answer.status;
}

describe.runIf(enabled)(
  "a statement that fails inside a Preprod Task payment's transaction",
  () => {
    beforeAll(async () => {
      app = createCoreApp();
      coworker = await coworkerOf(record);
      unit = await creditCosts(record);
      await keepControl(record);
      await setControl("open", "3");
    }, SETUP_TIMEOUT);

    afterAll(async () => {
      await removeMade(record);
    }, SETUP_TIMEOUT);

    it.each([
      ["a Cardano payment", "cardano"],
      ["a credit-only charge", "credits"],
    ] as const)(
      "writes nothing and calls no node when %s fails after any statement of its transaction",
      async (label, kind) => {
        // The Cardano payment names Preprod in its payload, the credit-only
        // charge in its header.
        const post = (taskId: string) =>
          pay(
            taskId,
            kind === "cardano"
              ? { masumiPayment: payment(unit, "Preprod") }
              : { credits: 1, status: "COMPLETED" },
            kind === "credits" ? "preprod" : undefined,
          );
        // A run without a fault counts the transaction's statements.
        const cleanPayer = await owner(record);
        outside.fault = null;
        expect(await post(await task(record, cleanPayer, coworker.id))).toBe(
          201,
        );
        const statements = outside.counted;
        const texts = [...outside.texts];
        expect(statements).toBeGreaterThan(5);
        const answers: unknown[] = [];
        for (let after = 1; after <= statements; after += 1) {
          const payer = await owner(record);
          const taskId = await task(record, payer, coworker.id);
          const before = await world(payer.id, taskId);
          outside.node.length = 0;
          outside.fault = { after, done: false };
          const status = await post(taskId);
          answers.push({ after, status, node: [...outside.node] });
          expect(outside.fault.done, `statement ${after}`).toBe(true);
          expect(status, `statement ${after}`).toBeGreaterThanOrEqual(400);
          expect(await world(payer.id, taskId), `statement ${after}`).toEqual(
            before,
          );
          expect(outside.node, `statement ${after}`).toEqual([]);
        }
        outside.fault = null;
        // A failure just before either of the fence's two reads fails that
        // read: the control counts as unreadable, the retryable 503, recorded.
        const unreadable = answers.filter(
          (answer) => (answer as { status: number }).status === 503,
        ).length;
        expect(unreadable).toBe(2);
        expectCoreLog(
          "error",
          "Could not read the Preprod pause and generation",
          unreadable,
        );
        const dir = process.env.FAULT_OUTCOME_DIR;
        if (dir) {
          mkdirSync(dir, { recursive: true });
          writeFileSync(
            `${dir}/preprod-${kind}.json`,
            `${JSON.stringify({ label, statements, texts, answers }, null, 2)}\n`,
          );
        }
      },
      CASE_TIMEOUT,
    );
  },
);
