/**
 * Two releases of Core at once on one today's-layout database: this file is
 * run by two processes together, each on its own checkout (`origin/main` and
 * this head, in both roles), and they meet through a gate table.
 *
 * 1. One payment reference sent to both: the holder's payment is held inside
 *    its transaction until the other's has been sent; one answers 201 and the
 *    other 409, and the node is asked for one purchase.
 * 2. Both claim crons at once: one answers 200 and the other 409, and the
 *    claim's purchase is made once.
 * 3. Both workers on one claim at once: one buys it, the other finds it
 *    leased.
 *
 * Opt-in: only with RELEASE_OVERLAP_ROLE (`holder` or `other`), the same
 * RELEASE_OVERLAP_RUN in both processes, and RELEASE_OVERLAP_OUT for each
 * process's answers. Today's layout only, the database itself, no per-worker
 * copy.
 */
// First: schemas built before this module loads have no `.openapi`, and the
// `/v1` router needs it on the ones `@sokosumi/utils` exports.
import "@hono/zod-openapi";

import { randomBytes, randomUUID } from "node:crypto";
import { writeFileSync } from "node:fs";
import { ok } from "neverthrow";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { onSplitLayout } from "@/test/split-layout";

vi.hoisted(() => {
  vi.stubEnv("NETWORK", "Mainnet");
  vi.stubEnv("CRON_SECRET", "release-overlap-cron");
});

const ROLE = process.env.RELEASE_OVERLAP_ROLE as "holder" | "other" | undefined;
const RUN = process.env.RELEASE_OVERLAP_RUN ?? "";
const OTHER = ROLE === "holder" ? "other" : "holder";

const outside = vi.hoisted(() => ({
  background: [] as Promise<unknown>[],
  node: [] as string[],
  deferPurchase: false,
  /** The task whose event write waits for the gate step, inside its transaction. */
  heldTask: null as null | {
    taskId: string;
    reached: () => void;
    until: () => Promise<void>;
  },
  /** Before the node answers, wait for this. */
  beforeReply: null as null | (() => Promise<void>),
}));
vi.mock("@vercel/functions", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@vercel/functions")>()),
  waitUntil: (promise: Promise<unknown>) => {
    outside.background.push(promise);
  },
}));
vi.mock("@/clients/masumi", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/clients/masumi")>()),
  masumiClients: (network: string) => ({
    payment: {
      createPurchaseFromMasumiTaskPayment: async () => {
        outside.node.push(`${network} create`);
        await outside.beforeReply?.();
        return ok({ id: `purchase-${randomUUID()}` });
      },
    },
  }),
}));
vi.mock("@/services/task-payment-claim.service", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("@/services/task-payment-claim.service")
    >();
  return {
    ...actual,
    processTaskPaymentClaim: ((...args: unknown[]) =>
      outside.deferPurchase
        ? Promise.resolve({ status: "skipped" })
        : (actual.processTaskPaymentClaim as (...a: unknown[]) => unknown)(
            ...args,
          )) as typeof actual.processTaskPaymentClaim,
  };
});
vi.mock(
  "@/routes/v1/tasks/[id]/events/map-created-event",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("@/routes/v1/tasks/[id]/events/map-created-event")
      >();
    return {
      mapCreatedTaskEventForResponse: (async (...args) => {
        const [tx, eventId] = args;
        const held = outside.heldTask;
        if (held) {
          const { taskId } = await tx.taskEvent.findUniqueOrThrow({
            where: { id: eventId },
            select: { taskId: true },
          });
          if (taskId === held.taskId) {
            outside.heldTask = null;
            held.reached();
            await held.until();
          }
        }
        return actual.mapCreatedTaskEventForResponse(...args);
      }) satisfies typeof actual.mapCreatedTaskEventForResponse,
    };
  },
);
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

import { convertCreditsToCents } from "@sokosumi/utils";
import { Hono } from "hono";

import { errorHandler } from "@/helpers/error-handler";
import { createPersonalWorkspace } from "@/helpers/personal-workspace";
import { createNetworkScope } from "@/lib/db/network-scope";
import prisma from "@/lib/db/prisma";
import syncRouter from "@/routes/sync/index";
import { takeCoreLogFailures } from "@/test/core-log";
import {
  createCoreApp,
  createCoworkerKey,
  createPasswordUser,
  ORIGIN,
} from "@/test-fixtures/core-session";

const enabled =
  ROLE !== undefined &&
  !onSplitLayout &&
  process.env.RUN_DATABASE_INTEGRATION_TESTS === "true" &&
  Boolean(process.env.DATABASE_URL?.startsWith("postgres"));

const CASE_TIMEOUT = 120_000;
const mainnet = () => createNetworkScope("mainnet").networkDb;
const answers: Record<string, unknown> = {};

async function step(name: string, value = "") {
  await prisma.$executeRawUnsafe(
    `INSERT INTO release_overlap_gate (run, step, value) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING`,
    RUN,
    name,
    value,
  );
}
async function stepped(name: string, timeoutMs = 60_000) {
  const until = Date.now() + timeoutMs;
  while (Date.now() < until) {
    const rows = await prisma.$queryRawUnsafe<{ value: string }[]>(
      `SELECT value FROM release_overlap_gate WHERE run = $1 AND step = $2`,
      RUN,
      name,
    );
    if (rows[0]) return rows[0].value;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error(`Gate step ${name} never came`);
}
async function anyWaiter() {
  for (let tries = 0; tries < 80; tries += 1) {
    const rows = await prisma.$queryRawUnsafe<{ n: number }[]>(
      `SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = current_database() AND cardinality(pg_blocking_pids(pid)) > 0`,
    );
    if ((rows[0]?.n ?? 0) > 0) return true;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  return false;
}
async function settle() {
  while (outside.background.length > 0) {
    await Promise.allSettled(outside.background.splice(0));
  }
}

interface Fixture {
  token: string;
  unit: string;
  userId: string;
  workspaceId: string;
  coworkerId: string;
}
let fixture: Fixture;
const app = createCoreApp();
const cron = new Hono();
cron.onError(errorHandler);
cron.route("/sync", syncRouter);

async function task(name: string) {
  const created = await prisma.task.create({
    data: {
      ownerId: fixture.userId,
      creatorUserId: fixture.userId,
      workspaceId: fixture.workspaceId,
      assigneeId: fixture.coworkerId,
      name,
      status: "RUNNING",
    },
  });
  return created.id;
}

async function pay(taskId: string, reference: string) {
  const response = await app.request(`${ORIGIN}/v1/tasks/${taskId}/events`, {
    method: "POST",
    headers: {
      origin: ORIGIN,
      "content-type": "application/json",
      authorization: `Bearer ${fixture.token}`,
    },
    body: JSON.stringify({
      masumiPayment: {
        blockchainIdentifier: reference,
        identifierFromPurchaser: "aabbccddeeff00112233",
        agentIdentifier:
          "7e8bdaf2b2b919a3a4b94002cafb50086c0c845fe535d07a77ab7f7773756d6d617279426f74",
        sellerVkey: "0bde475ace6b116298363b268309fa62172f7208625a9a83eeaffdbd",
        submitResultTime: "1775681853000",
        payByTime: "1775737949000",
        unlockTime: "1775763149000",
        externalDisputeUnlockTime: "1775784749000",
        inputHash:
          "3b2d456a720bf5b3e2cc2cebaea9f9a937cd8b4d64267da3271bca937cb56af1",
        Amounts: [{ amount: "1", unit: fixture.unit }],
      },
    }),
  });
  const body = (await response.json()) as {
    message?: string;
    data?: { transactionId?: string };
  };
  return {
    status: response.status,
    message: body.message ?? null,
    transactionId: body.data?.transactionId,
  };
}

/** The claim worker as the cron calls it, with each release's signature. */
function processClaim(claimId: string) {
  return import("@/services/task-payment-claim.service").then(
    async (claims) => {
      const actual = (await vi.importActual(
        "@/services/task-payment-claim.service",
      )) as typeof claims;
      const run = actual.processTaskPaymentClaim as unknown as (
        ...args: unknown[]
      ) => Promise<unknown>;
      return run.length >= 2
        ? run(createNetworkScope("mainnet"), claimId)
        : run(claimId);
    },
  );
}

describe.runIf(enabled)(`two releases at once, ${ROLE}`, () => {
  beforeAll(async () => {
    await prisma.$executeRawUnsafe(
      `CREATE TABLE IF NOT EXISTS release_overlap_gate (run text, step text, value text, PRIMARY KEY (run, step))`,
    );
    if (ROLE === "holder") {
      const key = await createCoworkerKey();
      const row = await prisma.coworker.findFirstOrThrow({
        where: { vendorId: key.vendorId },
      });
      await prisma.coworker.update({
        where: { id: row.id },
        data: { capabilities: ["tasks"], isWhitelisted: true },
      });
      const unit = randomBytes(30).toString("hex");
      await mainnet().creditCost.create({
        data: { unit, centsPerUnit: convertCreditsToCents(1) },
      });
      const user = await createPasswordUser("Release overlap payer");
      const workspace = await createPersonalWorkspace(user.id);
      const cents = convertCreditsToCents(100);
      await mainnet().transaction.create({
        data: {
          amount: cents,
          userId: user.id,
          sourceCreditBucket: {
            create: {
              amount: cents,
              userId: user.id,
              expiresAt: new Date(Date.now() + 86_400_000),
            },
          },
        },
      });
      fixture = {
        token: key.token,
        unit,
        userId: user.id,
        workspaceId: workspace.id,
        coworkerId: row.id,
      };
      await step("fixture", JSON.stringify(fixture));
    } else {
      fixture = JSON.parse(await stepped("fixture")) as Fixture;
    }
  }, CASE_TIMEOUT);

  afterAll(async () => {
    writeFileSync(
      process.env.RELEASE_OVERLAP_OUT ?? "/dev/null",
      `${JSON.stringify(answers, null, 2)}\n`,
    );
  });

  it(
    "takes one payment reference once",
    async () => {
      outside.deferPurchase = false;
      outside.node.length = 0;
      const reference = `${RUN}-reference`;
      if (ROLE === "holder") {
        const taskId = await task("held payment");
        let reached!: () => void;
        const atGate = new Promise<void>((resolve) => {
          reached = resolve;
        });
        let waited = false;
        outside.heldTask = {
          taskId,
          reached,
          until: async () => {
            await stepped("1-sent");
            waited = await anyWaiter();
          },
        };
        const answer = pay(taskId, reference);
        await atGate;
        await step("1-held");
        const result = await answer;
        await settle();
        answers.reference = { ...result, waited, node: [...outside.node] };
        await step("1-done");
      } else {
        await stepped("1-held");
        const taskId = await task("second payment");
        const answer = pay(taskId, reference);
        await new Promise((resolve) => setTimeout(resolve, 100));
        await step("1-sent");
        const result = await answer;
        await settle();
        await stepped("1-done");
        answers.reference = { ...result, node: [...outside.node] };
      }
      answers.referenceClaims = await mainnet().taskPaymentClaim.count({
        where: { blockchainIdentifier: reference },
      });
      takeCoreLogFailures();
    },
    CASE_TIMEOUT,
  );

  it(
    "runs one of two claim crons at once",
    async () => {
      outside.node.length = 0;
      if (ROLE === "holder") {
        outside.deferPurchase = true;
        const made = await pay(await task("cron claim"), `${RUN}-cron`);
        expect(made.status).toBe(201);
        outside.deferPurchase = false;
        await step("2-claim");
      } else await stepped("2-claim");
      // The winner's node waits until the other process has its answer.
      outside.beforeReply = () =>
        stepped(`2-answered-${OTHER}`).then(() => undefined);
      await step(`2-ready-${ROLE}`);
      await stepped("2-ready-holder");
      await stepped("2-ready-other");
      const response = await cron.request(
        `${ORIGIN}/sync/task-payment-claims`,
        { headers: { authorization: "Bearer release-overlap-cron" } },
      );
      await step(`2-answered-${ROLE}`, String(response.status));
      await settle();
      outside.beforeReply = null;
      answers.cron = { status: response.status, node: [...outside.node] };
      await step(`2-done-${ROLE}`);
      await stepped("2-done-holder");
      await stepped("2-done-other");
      answers.cronClaim =
        (await mainnet().taskPaymentClaim.findFirst({
          where: { blockchainIdentifier: `${RUN}-cron` },
          select: { status: true, attemptCount: true },
        })) ?? null;
      takeCoreLogFailures();
    },
    CASE_TIMEOUT,
  );

  it(
    "gives one claim to one of two workers at once",
    async () => {
      outside.node.length = 0;
      let claimId: string;
      if (ROLE === "holder") {
        outside.deferPurchase = true;
        const made = await pay(await task("worker claim"), `${RUN}-worker`);
        outside.deferPurchase = false;
        const claim = await mainnet().taskPaymentClaim.findFirstOrThrow({
          where: { transactionId: made.transactionId ?? "" },
          select: { id: true },
        });
        claimId = claim.id;
        await step("3-claim", claimId);
      } else claimId = await stepped("3-claim");
      outside.beforeReply = () =>
        stepped(`3-answered-${OTHER}`).then(() => undefined);
      await step(`3-ready-${ROLE}`);
      await stepped("3-ready-holder");
      await stepped("3-ready-other");
      const result = (await processClaim(claimId)) as { status: string };
      await step(`3-answered-${ROLE}`, result.status);
      outside.beforeReply = null;
      answers.worker = { result: result.status, node: [...outside.node] };
      await step(`3-done-${ROLE}`);
      await stepped("3-done-holder");
      await stepped("3-done-other");
      answers.workerClaim = (
        await mainnet().taskPaymentClaim.findUniqueOrThrow({
          where: { id: claimId },
          select: { status: true, attemptCount: true },
        })
      ).status;
      takeCoreLogFailures();
    },
    CASE_TIMEOUT,
  );
});
