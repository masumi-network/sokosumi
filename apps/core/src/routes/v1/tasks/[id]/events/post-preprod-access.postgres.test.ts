/**
 * Who may spend on Preprod through a Task event, and what Mainnet's readers
 * show after a Preprod spend, on a real PostgreSQL with all three schemas,
 * through Core's `/v1` with a real Coworker key (ticket 29, slice 3c, proof 4).
 *
 * Refused, for a Cardano payment and for a credit-only event, each before any
 * row is written in any schema and before the payment node is asked:
 * - the Task's Owner is a member of a Preprod Organization on a paid plan
 *   without a Seat (a free plan needs none): 403
 *   `organization_seat_required`, at the Owner's Seat check, before the
 *   Network is chosen;
 * - the Owner's Preprod access is switched off by the operator after the
 *   request arrived and before its transaction began: 403
 *   `preprod_access_required`, at `paymentScope`, which reads the flag in the
 *   payment's transaction. Switched off after that read, the payment is
 *   serialized before the switch and goes through: the flag is read once, in
 *   the payment's snapshot, and nothing fences it as the pause row is fenced;
 * - a platform admin's Task in an Organization without the Preprod flag:
 *   403 `preprod_access_required` at `paymentScope` (a payment has no admin
 *   shortcut; the billed Organization's flag decides);
 * - a Coworker request whose header names the other Network than its payload
 *   (a Coworker key carries no Network of its own; the header is the only
 *   binding a Coworker request has): 400 `network_mismatch` at `paymentScope`.
 *
 * Mainnet's wallet, ledger, History and Task total, read through their
 * endpoints with the Mainnet header, are the same before and after a Preprod
 * Cardano payment and a Preprod credit-only event on the same Task, each with
 * a Mainnet debit and claim of the payer carrying the Preprod rows' ids.
 *
 * Split layout only.
 * RUN_DATABASE_INTEGRATION_TESTS=true DATABASE_URL=… DATABASE_SCHEMA_*=… SPLIT_LAYOUT_RUN=must-pass pnpm --filter core test src/routes/v1/tasks/[id]/events/post-preprod-access.postgres.test.ts
 */
// First: schemas built before this module loads have no `.openapi`, and the
// `/v1` router needs it on the ones `@sokosumi/utils` exports.
import "@hono/zod-openapi";

import { randomBytes, randomUUID } from "node:crypto";
import { ok } from "neverthrow";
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

type Held = {
  reached: (ids?: Record<string, string>) => void;
  release: Promise<void>;
};
const outside = vi.hoisted(() => ({
  background: [] as Promise<unknown>[],
  node: [] as string[],
  /** The payment's transaction waits here, before it begins. */
  beforeTransaction: null as Held | null,
  /** The payment waits here after `paymentScope`, before its first write. */
  beforeCharge: null as Held | null,
  /** The payment waits here after its writes, before its commit. */
  beforeCommit: null as Held | null,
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
        return ok({ id: `purchase-${network}-${randomUUID()}` });
      },
      resolveMasumiTaskPaymentPurchase: async () => {
        outside.node.push(`${network} resolve`);
        return ok({ id: `purchase-${network}` });
      },
    },
  }),
}));
vi.mock("@/lib/db/transaction", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/db/transaction")>();
  return {
    ...actual,
    serializableTransaction: (async (...args) => {
      const held = outside.beforeTransaction;
      if (held) {
        outside.beforeTransaction = null;
        held.reached();
        await held.release;
      }
      return actual.serializableTransaction(...args);
    }) satisfies typeof actual.serializableTransaction,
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
        const held = outside.beforeCharge;
        if (held) {
          outside.beforeCharge = null;
          held.reached();
          await held.release;
        }
        return actual.settleTaskEventCharge(...args);
      }) satisfies typeof actual.settleTaskEventCharge,
    };
  },
);
vi.mock(
  "@/routes/v1/tasks/[id]/events/map-created-event",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("@/routes/v1/tasks/[id]/events/map-created-event")
      >();
    const { createNetworkScope } = await import("@/lib/db/network-scope");
    return {
      mapCreatedTaskEventForResponse: (async (...args) => {
        const held = outside.beforeCommit;
        if (held) {
          outside.beforeCommit = null;
          const [tx, eventId] = args;
          const [event] = await tx.$queryRaw<{ transactionId: string }[]>`
            SELECT "transactionId" FROM ${createNetworkScope("preprod").networkTable("task_event_charge")}
            WHERE "taskEventId" = ${eventId}`;
          const [claim] = await tx.$queryRaw<{ id: string }[]>`
            SELECT id FROM ${createNetworkScope("preprod").networkTable("task_payment_claim")}
            WHERE "taskEventId" = ${eventId}`;
          held.reached({
            debitId: event?.transactionId ?? "",
            ...(claim && { claimId: claim.id }),
          });
          await held.release;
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

import { TaskVisibility } from "@sokosumi/database";

import { setPreprodAccess } from "@/helpers/preprod-access";
import prisma from "@/lib/db/prisma";
import type { Network } from "@/lib/network";
import { NETWORK_HEADER } from "@/middleware/network-scope";
import { createCoreApp, ORIGIN, signIn } from "@/test-fixtures/core-session";
import {
  type Answer,
  claimsOf,
  coworkerOf,
  creditCosts,
  credits,
  gate,
  keepControl,
  made,
  networkDb,
  owner,
  payment,
  RATE,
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
const CASE_TIMEOUT = 60_000;

const record = made();
const organizationIds: string[] = [];
let app: ReturnType<typeof createCoreApp>;
let coworker: { id: string; token: string };
let unit: string;

async function settle() {
  while (outside.background.length > 0) {
    await Promise.allSettled(outside.background.splice(0));
  }
}

type Charge = "cardano" | "credit-only";
/** The two charges this proof covers, each on Preprod. */
const CHARGES: Record<Charge, (reference: string) => object> = {
  cardano: (reference) => ({
    masumiPayment: payment(unit, "Preprod", reference),
  }),
  "credit-only": () => ({ credits: 1 }),
};
/** The charges each case runs. */
const KINDS = ["cardano", "credit-only"] as const satisfies Charge[];
/** A credit-only event names no Network: its header names Preprod. */
const headerOf = (charge: Charge): Network | undefined =>
  charge === "credit-only" ? "preprod" : undefined;
/** Rows as JSON, their bigints as strings. */
const json = (value: unknown) =>
  JSON.stringify(value, (_key, item) =>
    typeof item === "bigint" ? String(item) : item,
  );

/**
 * An Organization whose one member is `memberId`, seated or not. A Seat is
 * required only on a paid plan: `paid` gives it an active starter
 * subscription.
 */
async function organization(
  memberId: string,
  options: { preprodEnabled: boolean; seated: boolean; paid?: boolean },
) {
  const created = await prisma.organization.create({
    data: {
      name: "Preprod access fixture",
      slug: `preprod-access-${randomUUID()}`,
      preprodEnabled: options.preprodEnabled,
      members: {
        create: {
          userId: memberId,
          role: "owner",
          ...(options.seated && { seatAssignedAt: new Date() }),
        },
      },
      workspace: { create: {} },
    },
    select: { id: true, workspace: { select: { id: true } } },
  });
  organizationIds.push(created.id);
  if (options.paid)
    await prisma.subscription.create({
      data: {
        plan: "starter",
        referenceId: created.id,
        stripeCustomerId: `cus_${randomUUID()}`,
        stripeSubscriptionId: `sub_${randomUUID()}`,
        status: "active",
        periodStart: new Date(Date.now() - 86_400_000),
        periodEnd: new Date(Date.now() + 30 * 86_400_000),
        seats: 3,
      },
    });
  if (!created.workspace) throw new Error("no workspace");
  return { id: created.id, workspaceId: created.workspace.id };
}

/** A running Task of `ownerId` in an Organization's workspace. */
async function organizationTask(
  ownerId: string,
  org: { id: string; workspaceId: string },
) {
  const created = await prisma.task.create({
    data: {
      ownerId,
      creatorUserId: ownerId,
      workspaceId: org.workspaceId,
      organizationId: org.id,
      assigneeId: coworker.id,
      name: "Preprod access fixture",
      status: "RUNNING",
      visibility: TaskVisibility.PUBLIC,
    },
  });
  record.taskIds.push(created.id);
  return created.id;
}

/** Every row a refused charge could touch: the payer's, the Organization's, the reference's. */
async function everything(
  payerId: string,
  taskId: string,
  organizationId: string | null,
  reference: string,
) {
  const orgRows = async (network: Network) =>
    organizationId
      ? {
          transactions: await networkDb(network).transaction.findMany({
            where: { organizationId },
          }),
          buckets: await networkDb(network).creditBucket.findMany({
            where: { organizationId },
          }),
        }
      : null;
  return {
    world: await world(payerId, taskId),
    organization: {
      mainnet: await orgRows("mainnet"),
      preprod: await orgRows("preprod"),
    },
    claims: await claimsOf(reference),
  };
}

/** Sends one charge and returns the answer with whether anything moved. */
async function refusedCharge(
  charge: Charge,
  taskId: string,
  payerId: string,
  organizationId: string | null,
  network?: Network,
) {
  const reference = randomBytes(20).toString("hex");
  const before = await everything(payerId, taskId, organizationId, reference);
  outside.node.length = 0;
  const answer = await send(
    app,
    coworker.token,
    taskId,
    CHARGES[charge](reference),
    network ?? headerOf(charge),
  );
  await settle();
  return {
    answer: [answer.status, answer.body.kind],
    unchanged: await everything(
      payerId,
      taskId,
      organizationId,
      reference,
    ).then((after) => json(after) === json(before)),
    node: [...outside.node],
  };
}

beforeAll(async () => {
  if (!enabled) return;
  app = createCoreApp();
  coworker = await coworkerOf(record);
  unit = await creditCosts(record);
  await keepControl(record);
  record.removals.push(async () => {
    await prisma.subscription.deleteMany({
      where: { referenceId: { in: organizationIds } },
    });
    await prisma.organization.deleteMany({
      where: { id: { in: organizationIds } },
    });
  });
}, SETUP_TIMEOUT);

afterAll(async () => {
  if (!enabled) return;
  // The Organizations' money rows, before the Organizations.
  for (const network of ["mainnet", "preprod"] as const) {
    await networkDb(network).taskPaymentClaim.deleteMany({
      where: { transaction: { organizationId: { in: organizationIds } } },
    });
    await networkDb(network).transaction.deleteMany({
      where: { organizationId: { in: organizationIds } },
    });
  }
  await removeMade(record);
}, SETUP_TIMEOUT);

beforeEach(async () => {
  outside.node.length = 0;
  outside.beforeTransaction = null;
  outside.beforeCharge = null;
  outside.beforeCommit = null;
  if (enabled) await setControl("open", "10");
});

describe.runIf(enabled)("Who may spend on Preprod through a Task event", () => {
  it.each<Charge>(KINDS)(
    "refuses a %s Preprod charge for a member without a Seat at the Seat check",
    async (charge) => {
      const payer = await owner(record);
      const org = await organization(payer.id, {
        preprodEnabled: true,
        seated: false,
        paid: true,
      });
      const taskId = await organizationTask(payer.id, org);
      expect(await refusedCharge(charge, taskId, payer.id, org.id)).toEqual({
        answer: [403, "organization_seat_required"],
        unchanged: true,
        node: [],
      });
      // Seated, the same charge goes through: the Seat was the refusal.
      await prisma.member.updateMany({
        where: { organizationId: org.id, userId: payer.id },
        data: { seatAssignedAt: new Date() },
      });
      const paid = await send(
        app,
        coworker.token,
        taskId,
        CHARGES[charge](randomBytes(20).toString("hex")),
        headerOf(charge),
      );
      await settle();
      expect(paid.status).toBe(201);
    },
    CASE_TIMEOUT,
  );

  it.each<Charge>(KINDS)(
    "refuses a %s Preprod charge whose Owner's access is switched off after the request arrived, before its transaction",
    async (charge) => {
      const payer = await owner(record);
      const taskId = await task(record, payer, coworker.id);
      const reference = randomBytes(20).toString("hex");
      const before = await everything(payer.id, taskId, null, reference);
      const at = gate<Record<string, string> | undefined>();
      const release = gate();
      outside.beforeTransaction = { reached: at.open, release: release.passed };
      const sending = send(
        app,
        coworker.token,
        taskId,
        CHARGES[charge](reference),
        headerOf(charge),
      );
      await at.passed;
      // Through middleware and auth; now the operator switches it off.
      await setPreprodAccess({
        target: { type: "user", where: { id: payer.id } },
        enabled: false,
        operatorId: "fixture-operator",
        reason: "fixture switch-off",
      });
      release.open();
      const answer = await sending;
      await settle();
      expect([answer.status, answer.body.kind]).toEqual([
        403,
        "preprod_access_required",
      ]);
      expect(await everything(payer.id, taskId, null, reference)).toEqual(
        before,
      );
      expect(outside.node).toEqual([]);
    },
    CASE_TIMEOUT,
  );

  it.each<Charge>(KINDS)(
    "admits a %s Preprod charge whose Owner's access is switched off after its transaction read it: serialized before the switch",
    async (charge) => {
      const payer = await owner(record);
      const taskId = await task(record, payer, coworker.id);
      const at = gate<Record<string, string> | undefined>();
      const release = gate();
      outside.beforeCharge = { reached: at.open, release: release.passed };
      const sending = send(
        app,
        coworker.token,
        taskId,
        CHARGES[charge](randomBytes(20).toString("hex")),
        headerOf(charge),
      );
      await at.passed;
      // The switch does not wait: nothing of the payment holds the user row yet.
      const switched = await setPreprodAccess({
        target: { type: "user", where: { id: payer.id } },
        enabled: false,
        operatorId: "fixture-operator",
        reason: "fixture switch-off",
      });
      expect(switched.enabled).toBe(false);
      release.open();
      const answer = await sending;
      await settle();
      expect(answer.status).toBe(201);
      const after = await world(payer.id, taskId);
      expect(after.preprod.transactions.map((row) => row.amount)).toEqual([
        charge === "cardano" ? -RATE.preprod : -credits(1),
      ]);
      expect(outside.node).toEqual(
        charge === "cardano" ? ["preprod create"] : [],
      );
      // The next charge reads the switch and is refused.
      const next = await refusedCharge(charge, taskId, payer.id, null);
      expect(next).toEqual({
        answer: [403, "preprod_access_required"],
        unchanged: true,
        node: [],
      });
    },
    CASE_TIMEOUT,
  );

  it.each<Charge>(KINDS)(
    "refuses a %s Preprod charge on a platform admin's Task in an Organization without the Preprod flag",
    async (charge) => {
      const admin = await owner(record);
      await prisma.user.update({
        where: { id: admin.id },
        data: { role: "admin", preprodEnabled: true },
      });
      const org = await organization(admin.id, {
        preprodEnabled: false,
        seated: true,
      });
      const taskId = await organizationTask(admin.id, org);
      expect(await refusedCharge(charge, taskId, admin.id, org.id)).toEqual({
        answer: [403, "preprod_access_required"],
        unchanged: true,
        node: [],
      });
      // The same admin's personal Task is billed to them, who have the flag.
      const personal = await task(record, admin, coworker.id);
      const paid = await send(
        app,
        coworker.token,
        personal,
        CHARGES[charge](randomBytes(20).toString("hex")),
        headerOf(charge),
      );
      await settle();
      expect(paid.status).toBe(201);
    },
    CASE_TIMEOUT,
  );

  // A credit-only event names no Network in its payload: its header is its
  // Network, so only a Cardano payment can contradict it.
  it.each([
    ["Preprod", "mainnet"],
    ["Mainnet", "preprod"],
  ] as const)(
    "refuses a Cardano payment whose payload names %s and whose header names %s",
    async (source, header) => {
      const payer = await owner(record);
      const taskId = await task(record, payer, coworker.id);
      const reference = randomBytes(20).toString("hex");
      const before = await everything(payer.id, taskId, null, reference);
      const answer = await send(
        app,
        coworker.token,
        taskId,
        { masumiPayment: payment(unit, source, reference) },
        header,
      );
      await settle();
      expect([answer.status, answer.body.kind]).toEqual([
        400,
        "network_mismatch",
      ]);
      expect(await everything(payer.id, taskId, null, reference)).toEqual(
        before,
      );
      expect(outside.node).toEqual([]);
    },
    CASE_TIMEOUT,
  );
});

describe.runIf(enabled)(
  "Mainnet's wallet, ledger, History and Task total after a Preprod spend with equal ids",
  () => {
    /** The payer's Mainnet readers, through their endpoints. */
    async function mainnetReaders(cookie: string, taskId: string) {
      const read = async (path: string) => {
        const response = await app.request(`${ORIGIN}/v1${path}`, {
          headers: { origin: ORIGIN, cookie, [NETWORK_HEADER]: "mainnet" },
        });
        const body = (await response.json()) as { meta?: object };
        // The answer's own clock is not the ledger's.
        if (body.meta) body.meta = { ...body.meta, timestamp: "<now>" };
        return { status: response.status, body };
      };
      // One concurrent round: six requests and the held Preprod transaction
      // stay within the pool's ten connections.
      const [wallet, ledger, ledgerOfTask, history, taskTotal, total] =
        await Promise.all([
          read("/users/me/credits"),
          read("/transactions"),
          read(`/transactions?taskId=${taskId}`),
          read("/history"),
          read(`/transactions/total?taskId=${taskId}`),
          read("/transactions/total"),
        ]);
      return { wallet, ledger, ledgerOfTask, history, taskTotal, total };
    }

    it.each<Charge>(KINDS)(
      "reads the same Mainnet answers before and after a Preprod %s spend whose rows' ids Mainnet rows of the payer carry",
      async (charge) => {
        const payer = await owner(record, 10);
        const taskId = await task(record, payer, coworker.id);
        const user = await prisma.user.findUniqueOrThrow({
          where: { id: payer.id },
        });
        const cookie = await signIn(app, user.email);
        // A Mainnet spend on the Task first, so each reader has something.
        const mainnetSpend = await send(
          app,
          coworker.token,
          taskId,
          { masumiPayment: payment(unit, undefined) },
          "mainnet",
        );
        await settle();
        expect(mainnetSpend.status).toBe(201);
        // The readers' first calls load code and open connections; that cost
        // stays out of the window in which the Preprod transaction is open.
        await mainnetReaders(cookie, taskId);

        // The Preprod spend, held before its commit: its ids are known.
        const at = gate<Record<string, string> | undefined>();
        const release = gate();
        outside.beforeCommit = { reached: at.open, release: release.passed };
        const sending = send(
          app,
          coworker.token,
          taskId,
          CHARGES[charge](randomBytes(20).toString("hex")),
          headerOf(charge),
        );
        const ids = await at.passed;
        if (!ids?.debitId) throw new Error("no Preprod debit");
        // The payer's Mainnet rows with the Preprod rows' ids: a debit of 2
        // credits (unlinked to any event) and, for Cardano, a claim.
        await networkDb("mainnet").transaction.create({
          data: { id: ids.debitId, amount: -credits(2), userId: payer.id },
        });
        if (ids.claimId)
          await networkDb("mainnet").taskPaymentClaim.create({
            data: {
              id: ids.claimId,
              network: "Mainnet",
              status: "PURCHASED",
              blockchainIdentifier: randomBytes(20).toString("hex"),
              purchasePayload: {},
              transactionId: ids.debitId,
            },
          });
        const before = await mainnetReaders(cookie, taskId);
        release.open();
        const answer = (await sending) as Answer;
        await settle();
        expect(answer.status).toBe(201);
        // The Preprod spend is there: the shared event links its debit's id.
        const after = await world(payer.id, taskId);
        expect(after.events.at(-1)).toMatchObject({
          network: "preprod",
          transactionId: ids.debitId,
        });
        expect(after.preprod.transactions.map((row) => row.id)).toEqual([
          ids.debitId,
        ]);
        const readers = await mainnetReaders(cookie, taskId);
        expect(Object.values(readers).map((reader) => reader.status)).toEqual([
          200, 200, 200, 200, 200, 200,
        ]);
        expect(readers).toEqual(before);
        // And the readers do show the Mainnet twin debit: they read Mainnet.
        expect(JSON.stringify(readers.ledger.body)).toContain(ids.debitId);
      },
      CASE_TIMEOUT,
    );
  },
);
