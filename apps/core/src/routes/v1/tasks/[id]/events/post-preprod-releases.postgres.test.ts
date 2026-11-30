/**
 * Two releases of Core at once on one split-layout database with Preprod on
 * (ticket 29, slice 3c, proof 5): this file is run by two processes together,
 * each on its own checkout (`origin/main` and this head, in both roles), and
 * they meet through a gate table. It imports nothing this slice added, so it
 * runs unchanged on either release.
 *
 * 1. Each release sends a Preprod Cardano payment and a Preprod credit-only
 *    event: `origin/main` refuses both (403), this head records both (201).
 * 2. One Mainnet payment reference sent to both: one answers 201, the other
 *    409, and the node is asked for one purchase.
 * 3. Both claim crons at once: one answers 200 and the other 409, and the
 *    claim's purchase is made once.
 * 4. Both workers on one Mainnet claim at once: one buys it, the other finds
 *    it leased.
 * 5. A Preprod claim the new release wrote, read by the old release's cron
 *    and its worker as that cron calls it: both leave it as it is; the new
 *    worker, with its fence, then buys it once.
 *
 * Cases 2 to 4 each pass their answer to the other process through the
 * gate, and both assert the pair: the two status codes, the node calls of
 * both, the rows and their state.
 *
 * Opt-in: only with RELEASE_OVERLAP_ROLE (`holder` or `other`), the same
 * RELEASE_OVERLAP_RUN in both processes, and RELEASE_OVERLAP_OUT for each
 * process's answers. Split layout only, the database itself, no per-worker
 * copy. The holder alone creates the gate table; the other waits for it.
 */
// First: schemas built before this module loads have no `.openapi`, and the
// `/v1` router needs it on the ones `@sokosumi/utils` exports.
import "@hono/zod-openapi";

import { randomBytes, randomUUID } from "node:crypto";
import { writeFileSync } from "node:fs";
import { ok } from "neverthrow";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { onSplitLayout } from "@/test/split-layout";

// Before any import reads the environment: Preprod is on in the split run
// only (Core refuses to start with it on today's layout).
await vi.hoisted(async () => {
  const { isSplitLayout } = await import("@/test/split-layout-pending");
  vi.stubEnv(
    "NETWORK_PREPROD_ENABLED",
    isSplitLayout(process.env) ? "true" : "false",
  );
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
import {
  PREPROD_GENERATION_KEY,
  PREPROD_PAUSE_KEY,
} from "@/helpers/preprod-control";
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
  onSplitLayout &&
  process.env.RUN_DATABASE_INTEGRATION_TESTS === "true" &&
  Boolean(process.env.DATABASE_URL?.startsWith("postgres"));

const CASE_TIMEOUT = 120_000;
const net = (network: "mainnet" | "preprod") =>
  createNetworkScope(network).networkDb;
const answers: Record<string, unknown> = {};
/** Which release this process runs: the new one has the claim fence. */
let release: "old" | "new";
let claims: typeof import("@/services/task-payment-claim.service");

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
/** This process's answer of a case to the other one, and both, in role order. */
async function exchange<T>(name: string, mine: T): Promise<[T, T]> {
  await step(`${name}-${ROLE}`, JSON.stringify(mine));
  const theirs = JSON.parse(await stepped(`${name}-${OTHER}`)) as T;
  return ROLE === "holder" ? [mine, theirs] : [theirs, mine];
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

async function send(
  taskId: string,
  body: unknown,
  network?: "mainnet" | "preprod",
) {
  const response = await app.request(`${ORIGIN}/v1/tasks/${taskId}/events`, {
    method: "POST",
    headers: {
      origin: ORIGIN,
      "content-type": "application/json",
      authorization: `Bearer ${fixture.token}`,
      ...(network && { "X-Sokosumi-Network": network }),
    },
    body: JSON.stringify(body),
  });
  const parsed = (await response.json()) as {
    message?: string;
    kind?: string;
    data?: { transactionId?: string };
  };
  return {
    status: response.status,
    kind: parsed.kind ?? null,
    message: parsed.message ?? null,
    transactionId: parsed.data?.transactionId,
  };
}

const cardano = (reference: string, source?: "Preprod") => ({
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
    ...(source && {
      PaymentSource: {
        network: source,
        policyId: "7e8bdaf2b2b919a3a4b94002cafb50086c0c845fe535d07a77ab7f77",
        smartContractAddress: "addr_test1_fixture_contract",
      },
    }),
  },
});

/** The claim worker as the cron calls it, with each release's signature. */
async function processClaim(
  network: "mainnet" | "preprod",
  claimId: string,
  fenced: boolean,
) {
  const actual = (await vi.importActual(
    "@/services/task-payment-claim.service",
  )) as typeof claims & {
    preprodClaimFence?: (generation: number) => unknown;
  };
  const run = actual.processTaskPaymentClaim as unknown as (
    ...args: unknown[]
  ) => Promise<{ status: string }>;
  const scope = createNetworkScope(network);
  return fenced && actual.preprodClaimFence
    ? run(scope, claimId, { fence: actual.preprodClaimFence(10) })
    : run(scope, claimId);
}

const observe = (work: Promise<unknown>) =>
  work.then(
    (result) => ({ ok: true as const, result }),
    (error: Error) => ({ ok: false as const, message: error.message }),
  );

describe.runIf(enabled)(
  `two releases at once on the split layout, ${ROLE}`,
  () => {
    beforeAll(async () => {
      claims = await import("@/services/task-payment-claim.service");
      release = "preprodClaimFence" in claims ? "new" : "old";
      // One CREATE, by the holder: two at once can collide on the type name.
      if (ROLE === "holder")
        await prisma.$executeRawUnsafe(
          `CREATE TABLE IF NOT EXISTS release_overlap_gate (run text, step text, value text, PRIMARY KEY (run, step))`,
        );
      else
        for (let tries = 0; ; tries += 1) {
          const [gate] = await prisma.$queryRawUnsafe<
            { name: string | null }[]
          >(`SELECT to_regclass('release_overlap_gate')::text AS name`);
          if (gate?.name) break;
          if (tries > 3_000) throw new Error("The gate table never came");
          await new Promise((resolve) => setTimeout(resolve, 20));
        }
      if (ROLE === "holder") {
        // The cron's lock row exists before the two crons meet: its first
        // creation under a race is a known 500 of origin/main
        // (sync-lock.service.ts), not this proof.
        await prisma.lock.upsert({
          where: { key: "task-payment-claims-sync" },
          create: { key: "task-payment-claims-sync" },
          update: {},
        });
        const key = await createCoworkerKey();
        const row = await prisma.coworker.findFirstOrThrow({
          where: { vendorId: key.vendorId },
        });
        await prisma.coworker.update({
          where: { id: row.id },
          data: { capabilities: ["tasks"], isWhitelisted: true },
        });
        const unit = randomBytes(30).toString("hex");
        for (const [network, credits] of [
          ["mainnet", 1],
          ["preprod", 3],
        ] as const) {
          await createNetworkScope(network).netTransaction(async (tx) => {
            // The unit trigger calls `public.canonical_credit_cost_unit`, which
            // the split layout moved to `shared` (ticket 19).
            await tx.$executeRaw`SET LOCAL session_replication_role = replica`;
            await tx.creditCost.create({
              data: { unit, centsPerUnit: convertCreditsToCents(credits) },
            });
          }, "Fixture conflict");
        }
        const user = await createPasswordUser("Release overlap payer");
        await prisma.user.update({
          where: { id: user.id },
          data: { preprodEnabled: true },
        });
        const workspace = await createPersonalWorkspace(user.id);
        const cents = convertCreditsToCents(100);
        await net("mainnet").transaction.create({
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
        for (const [key, value] of [
          [PREPROD_PAUSE_KEY, "open"],
          [PREPROD_GENERATION_KEY, "10"],
        ] as const) {
          await prisma.syncMetadata.upsert({
            where: { key },
            create: { key, cursorId: value, lastSyncedAt: new Date() },
            update: { cursorId: value },
          });
        }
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
      await step(`release-${ROLE}`, release);
    }, CASE_TIMEOUT);

    afterAll(async () => {
      writeFileSync(
        process.env.RELEASE_OVERLAP_OUT ?? "/dev/null",
        `${JSON.stringify({ role: ROLE, release, ...answers }, null, 2)}\n`,
      );
    });

    it(
      "answers a Preprod Task charge by its release: 403 on the old one, 201 on the new one",
      async () => {
        outside.node.length = 0;
        const cardanoTask = await task(`preprod cardano ${ROLE}`);
        const creditTask = await task(`preprod credits ${ROLE}`);
        const reference = `${RUN}-preprod-${ROLE}`;
        const paid = await send(cardanoTask, cardano(reference, "Preprod"));
        const credited = await send(creditTask, { credits: 1 }, "preprod");
        await settle();
        const preprodRows = {
          events: await prisma.taskEvent.count({
            where: { taskId: { in: [cardanoTask, creditTask] } },
          }),
          claims: await net("preprod").taskPaymentClaim.count({
            where: { blockchainIdentifier: reference },
          }),
        };
        answers.preprodCharge = {
          cardano: [paid.status, paid.kind],
          credits: [credited.status, credited.kind],
          rows: preprodRows,
          node: [...outside.node],
        };
        if (release === "old") {
          expect(answers.preprodCharge).toEqual({
            cardano: [403, "network_mismatch"],
            credits: [403, "network_mismatch"],
            rows: { events: 0, claims: 0 },
            node: [],
          });
        } else {
          expect(answers.preprodCharge).toEqual({
            cardano: [201, null],
            credits: [201, null],
            rows: { events: 2, claims: 1 },
            node: ["preprod create"],
          });
        }
        await step(`1-done-${ROLE}`);
        await stepped(`1-done-${OTHER}`);
        takeCoreLogFailures();
      },
      CASE_TIMEOUT,
    );

    it(
      "takes one Mainnet payment reference once",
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
              await stepped("2-sent");
              waited = await anyWaiter();
            },
          };
          const answer = send(taskId, cardano(reference));
          await atGate;
          await step("2-held");
          const result = await answer;
          await settle();
          answers.reference = {
            status: result.status,
            message: result.message,
            waited,
            node: [...outside.node],
          };
          await step("2-done");
        } else {
          await stepped("2-held");
          const taskId = await task("second payment");
          const answer = send(taskId, cardano(reference));
          await new Promise((resolve) => setTimeout(resolve, 100));
          await step("2-sent");
          const result = await answer;
          await settle();
          await stepped("2-done");
          answers.reference = {
            status: result.status,
            message: result.message,
            node: [...outside.node],
          };
        }
        const rows = await net("mainnet").taskPaymentClaim.findMany({
          where: { blockchainIdentifier: reference },
          select: { status: true },
        });
        answers.referenceClaims = rows.length;
        const pair = await exchange(
          "2-answer",
          answers.reference as {
            status: number;
            message: string | null;
            node: string[];
          },
        );
        expect(pair.map((answer) => answer.status).sort()).toEqual([201, 409]);
        expect(pair.find((answer) => answer.status === 409)?.message).toBe(
          "A task payment with this blockchainIdentifier already exists",
        );
        expect(pair.flatMap((answer) => answer.node)).toEqual([
          "mainnet create",
        ]);
        expect(rows).toEqual([{ status: "PURCHASED" }]);
        expect((answers.reference as { waited?: boolean }).waited ?? true).toBe(
          true,
        );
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
          const made = await send(
            await task("cron claim"),
            cardano(`${RUN}-cron`),
          );
          expect(made.status).toBe(201);
          outside.deferPurchase = false;
          await step("3-claim");
        } else await stepped("3-claim");
        // The winner's node waits until the other process has its answer.
        outside.beforeReply = () =>
          stepped(`3-answered-${OTHER}`).then(() => undefined);
        await step(`3-ready-${ROLE}`);
        await stepped("3-ready-holder");
        await stepped("3-ready-other");
        const response = await cron.request(
          `${ORIGIN}/sync/task-payment-claims`,
          { headers: { authorization: "Bearer release-overlap-cron" } },
        );
        await step(`3-answered-${ROLE}`, String(response.status));
        await settle();
        outside.beforeReply = null;
        answers.cron = { status: response.status, node: [...outside.node] };
        await step(`3-done-${ROLE}`);
        await stepped("3-done-holder");
        await stepped("3-done-other");
        answers.cronClaim =
          (await net("mainnet").taskPaymentClaim.findFirst({
            where: { blockchainIdentifier: `${RUN}-cron` },
            select: { status: true, attemptCount: true },
          })) ?? null;
        const pair = await exchange(
          "3-answer",
          answers.cron as {
            status: number;
            node: string[];
          },
        );
        expect(pair.map((answer) => answer.status).sort()).toEqual([200, 409]);
        expect(pair.flatMap((answer) => answer.node)).toEqual([
          "mainnet create",
        ]);
        expect(answers.cronClaim).toEqual({
          status: "PURCHASED",
          attemptCount: 1,
        });
        takeCoreLogFailures();
      },
      CASE_TIMEOUT,
    );

    it(
      "gives one Mainnet claim to one of two workers at once",
      async () => {
        outside.node.length = 0;
        let claimId: string;
        if (ROLE === "holder") {
          outside.deferPurchase = true;
          const made = await send(
            await task("worker claim"),
            cardano(`${RUN}-worker`),
          );
          outside.deferPurchase = false;
          const claim = await net("mainnet").taskPaymentClaim.findFirstOrThrow({
            where: { transactionId: made.transactionId ?? "" },
            select: { id: true },
          });
          claimId = claim.id;
          await step("4-claim", claimId);
        } else claimId = await stepped("4-claim");
        outside.beforeReply = () =>
          stepped(`4-answered-${OTHER}`).then(() => undefined);
        await step(`4-ready-${ROLE}`);
        await stepped("4-ready-holder");
        await stepped("4-ready-other");
        const result = await processClaim("mainnet", claimId, false);
        await step(`4-answered-${ROLE}`, result.status);
        outside.beforeReply = null;
        answers.worker = { result: result.status, node: [...outside.node] };
        await step(`4-done-${ROLE}`);
        await stepped("4-done-holder");
        await stepped("4-done-other");
        const workerClaim = await net(
          "mainnet",
        ).taskPaymentClaim.findUniqueOrThrow({
          where: { id: claimId },
          select: { status: true, attemptCount: true },
        });
        answers.workerClaim = workerClaim.status;
        const pair = await exchange(
          "4-answer",
          answers.worker as {
            result: string;
            node: string[];
          },
        );
        expect(pair.map((answer) => answer.result).sort()).toEqual([
          "purchased",
          "skipped",
        ]);
        expect(pair.flatMap((answer) => answer.node)).toEqual([
          "mainnet create",
        ]);
        expect(workerClaim).toEqual({ status: "PURCHASED", attemptCount: 1 });
        takeCoreLogFailures();
      },
      CASE_TIMEOUT,
    );

    it(
      "leaves a Preprod claim the new release wrote to the new release's fenced worker",
      async () => {
        outside.node.length = 0;
        const newRole =
          (await stepped("release-holder")) === "new" ? "holder" : "other";
        let claimId: string;
        if (ROLE === newRole) {
          outside.deferPurchase = true;
          const made = await send(
            await task("preprod claim"),
            cardano(`${RUN}-preprod-claim`, "Preprod"),
          );
          outside.deferPurchase = false;
          expect(made.status).toBe(201);
          const claim = await net("preprod").taskPaymentClaim.findFirstOrThrow({
            where: { transactionId: made.transactionId ?? "" },
            select: { id: true },
          });
          claimId = claim.id;
          await step("5-claim", claimId);
        } else claimId = await stepped("5-claim");
        const read = () =>
          net("preprod").taskPaymentClaim.findUniqueOrThrow({
            where: { id: claimId },
          });
        const written = await read();
        if (ROLE !== newRole) {
          // The old release's paths to a claim: its cron, which names Mainnet,
          // and its worker with Mainnet's scope, as that cron calls it. Nothing
          // in it calls its worker with Preprod's scope: its route refuses a
          // Preprod charge and its operator routes name Mainnet.
          const response = await cron.request(
            `${ORIGIN}/sync/task-payment-claims`,
            { headers: { authorization: "Bearer release-overlap-cron" } },
          );
          const asMainnet = await observe(
            processClaim("mainnet", claimId, false),
          );
          answers.oldReadsPreprodClaim = {
            cron: response.status,
            asMainnet,
            unchanged: JSON.stringify(await read()) === JSON.stringify(written),
            node: [...outside.node],
          };
          expect(answers.oldReadsPreprodClaim).toEqual({
            cron: 200,
            asMainnet: { ok: true, result: { status: "skipped" } },
            unchanged: true,
            node: [],
          });
          await step("5-old-done");
        } else {
          await stepped("5-old-done");
          const unchanged =
            JSON.stringify(await read()) === JSON.stringify(written);
          const result = await processClaim("preprod", claimId, true);
          answers.newBuysPreprodClaim = {
            unchangedByOld: unchanged,
            result: result.status,
            claim: (await read()).status,
            node: [...outside.node],
          };
          expect(answers.newBuysPreprodClaim).toEqual({
            unchangedByOld: true,
            result: "purchased",
            claim: "PURCHASED",
            node: ["preprod create"],
          });
        }
        await step(`5-done-${ROLE}`);
        await stepped(`5-done-${OTHER}`);
        takeCoreLogFailures();
      },
      CASE_TIMEOUT,
    );
  },
);
