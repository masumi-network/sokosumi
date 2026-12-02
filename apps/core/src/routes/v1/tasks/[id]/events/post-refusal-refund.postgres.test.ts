import { fixtureChargeIds } from "@/test/charge-link";
/**
 * A Cardano Task payment the payment node refuses for good, through Core's
 * `/v1` with a real Coworker key on a real PostgreSQL, on both layouts: the
 * request answers 201, its deferred purchase meets the refusal, and the claim's
 * refund gives the whole debit back in one transaction, each Project's part to
 * its Project (written off when no live Cuso is left there) and the rest to
 * the pool (ADR 0067). Also: the operator's refund, the operator's resolve that
 * confirms the purchase is absent, a repeated refund (no second refund) and a
 * stale lease token (throws, writes nothing).
 *
 * Finding 1 of #8634's review: on the split layout the refund's Cuso check
 * reached `mainnet.soko_bot` and the whole refund rolled back, so the payer
 * kept nothing. Every case states the same end state on both layouts; the
 * file runs unchanged on `origin/main`'s code, so `REFUSAL_OUTCOME_DIR` keeps
 * each run's rows for a comparison across releases.
 * RUN_DATABASE_INTEGRATION_TESTS=true DATABASE_URL=… [DATABASE_SCHEMA_*=… SPLIT_LAYOUT_RUN=must-pass] pnpm --filter core test src/routes/v1/tasks/[id]/events/post-refusal-refund.postgres.test.ts
 */
// First: schemas built before this module loads have no `.openapi`, and the
// `/v1` router needs it on the ones `@sokosumi/utils` exports.
import "@hono/zod-openapi";

import { randomBytes, randomUUID } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { err } from "neverthrow";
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

// Before any import reads the environment: a Mainnet deployment.
vi.hoisted(() => {
  vi.stubEnv("NETWORK", "Mainnet");
});

const outside = vi.hoisted(() => ({
  background: [] as Promise<unknown>[],
  create: "permanent" as "permanent" | "ambiguous",
  resolve: "not_found" as "not_found" | "ambiguous",
  node: [] as string[],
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
        return err({
          kind: outside.create,
          message: `the node says ${outside.create}`,
        });
      },
      resolveMasumiTaskPaymentPurchase: async () => {
        outside.node.push(`${network} resolve`);
        return err({
          kind: outside.resolve,
          message: `the node says ${outside.resolve}`,
        });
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

import { workspaceRepository } from "@sokosumi/database/repositories";
import { CMO_SOKO_BOT_VERSION_IDS } from "@sokosumi/soko-bot";
import { convertCreditsToCents } from "@sokosumi/utils";

import { createPersonalWorkspace } from "@/helpers/personal-workspace";
import { createNetworkScope } from "@/lib/db/network-scope";
import prisma from "@/lib/db/prisma";
import * as claims from "@/services/task-payment-claim.service";
import { expectCoreLog } from "@/test/core-log";
import {
  createCoreApp,
  createCoworkerKey,
  createOAuthToken,
  createPasswordUser,
  ORIGIN,
} from "@/test-fixtures/core-session";

const enabled =
  process.env.RUN_DATABASE_INTEGRATION_TESTS === "true" &&
  Boolean(process.env.DATABASE_URL?.startsWith("postgres"));

/** All of `/v1` and workspaces through the product's own path: past 10 s on CI's runner. */
const SETUP_TIMEOUT = 60_000;
const CASE_TIMEOUT = 60_000;
const DAY = 86_400_000;
const LAYOUT = onSplitLayout ? "split" : "today";
const credits = (value: number) => convertCreditsToCents(value);

const mainnet = () => createNetworkScope("mainnet").networkDb;

interface Payer {
  as: string;
  userId: string;
  organizationId: string | null;
  workspaceId: string;
  projectId: string | null;
}

const made = {
  userIds: [] as string[],
  organizationIds: [] as string[],
  workspaceIds: [] as string[],
  projectIds: [] as string[],
  sokoBotIds: [] as string[],
  taskIds: [] as string[],
  vendorIds: [] as string[],
  oauthClientIds: [] as string[],
};
const removals: (() => Promise<unknown>)[] = [];
const outcomes: Record<string, unknown> = {};
let app: ReturnType<typeof createCoreApp>;
let coworker: { id: string; token: string };
let admin: { id: string; token: string };
let unit: string;

const billedTo = () => ({
  OR: [
    { userId: { in: made.userIds } },
    { organizationId: { in: made.organizationIds } },
  ],
});

async function grant(
  owner: { userId: string } | { organizationId: string },
  cents: bigint,
  options: { projectId?: string; expiresInDays?: number } = {},
) {
  await mainnet().transaction.create({
    data: {
      amount: cents,
      ...owner,
      sourceCreditBucket: {
        create: {
          amount: cents,
          ...owner,
          expiresAt: new Date(Date.now() + (options.expiresInDays ?? 30) * DAY),
          ...(options.projectId && { projectId: options.projectId }),
        },
      },
    },
  });
}

async function project(workspaceId: string, as: string) {
  const { id } = await prisma.project.create({
    data: { workspaceId, name: `${as}'s Project` },
    select: { id: true },
  });
  made.projectIds.push(id);
  return id;
}

async function cuso(workspaceId: string, projectId: string, userId: string) {
  const bot = await prisma.sokoBot.create({
    data: {
      workspaceId,
      projectId,
      userId: null,
      createdByUserId: userId,
      versionId: CMO_SOKO_BOT_VERSION_IDS[0],
      name: "Cuso",
    },
    select: { id: true },
  });
  made.sokoBotIds.push(bot.id);
}

async function person(as: string) {
  const user = await createPasswordUser(as);
  made.userIds.push(user.id);
  const workspace = await createPersonalWorkspace(user.id);
  made.workspaceIds.push(workspace.id);
  // The sign-up grants are other writers': the case's own buckets replace them.
  await mainnet().creditBucket.deleteMany({ where: { userId: user.id } });
  await mainnet().transaction.deleteMany({ where: { userId: user.id } });
  return { userId: user.id, workspaceId: workspace.id };
}

/**
 * An Organization with one seated member. `pool` credits come in two buckets
 * of different expiry, so a charge can consume both; `project` credits sit
 * in the Organization's Project, whose Cuso is live or absent.
 */
async function organization(
  as: string,
  options: { pool: number; project: number; cuso: boolean },
): Promise<Payer> {
  const user = await createPasswordUser(`${as}'s member`);
  made.userIds.push(user.id);
  const organizationId = `refusal-refund-${randomUUID()}`;
  await prisma.organization.create({
    data: {
      id: organizationId,
      name: "Refusal refund fixture",
      slug: organizationId,
      members: {
        create: {
          userId: user.id,
          role: "member",
          seatAssignedAt: new Date(),
        },
      },
    },
  });
  made.organizationIds.push(organizationId);
  const workspace = await workspaceRepository.upsertOrganizationWorkspace({
    organizationId,
    tx: prisma,
  });
  made.workspaceIds.push(workspace.id);
  const projectId = await project(workspace.id, as);
  if (options.cuso) await cuso(workspace.id, projectId, user.id);
  const owner = { organizationId };
  if (options.pool > 0) {
    await grant(owner, credits(options.pool) - credits(0.25), {
      expiresInDays: 2,
    });
    await grant(owner, credits(0.25));
  }
  if (options.project > 0)
    await grant(owner, credits(options.project), { projectId });
  return {
    as,
    userId: user.id,
    organizationId,
    workspaceId: workspace.id,
    projectId,
  };
}

async function task(payer: Payer) {
  const created = await prisma.task.create({
    data: {
      ownerId: payer.userId,
      creatorUserId: payer.userId,
      organizationId: payer.organizationId,
      workspaceId: payer.workspaceId,
      projectId: payer.projectId,
      assigneeId: coworker.id,
      name: "Refusal refund fixture",
      status: "RUNNING",
    },
  });
  made.taskIds.push(created.id);
  return created.id;
}

/** A Cardano V1 payment of one unit, one credit. */
function payment() {
  return {
    blockchainIdentifier: randomBytes(20).toString("hex"),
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
    Amounts: [{ amount: "1", unit }],
  };
}

async function settle() {
  while (outside.background.length > 0) {
    await Promise.allSettled(outside.background.splice(0));
  }
}

async function pay(taskId: string) {
  const response = await app.request(`${ORIGIN}/v1/tasks/${taskId}/events`, {
    method: "POST",
    headers: {
      origin: ORIGIN,
      "content-type": "application/json",
      authorization: `Bearer ${coworker.token}`,
    },
    body: JSON.stringify({ masumiPayment: payment() }),
  });
  const body = (await response.json()) as { data?: { credits?: number } };
  await settle();
  return { status: response.status, credits: body.data?.credits };
}

async function operator(action: "refund" | "resolve", claimId: string) {
  const response = await app.request(
    `${ORIGIN}/v1/admin/task-payment-claims/${claimId}/${action}`,
    {
      method: "POST",
      headers: {
        origin: ORIGIN,
        "content-type": "application/json",
        authorization: `Bearer ${admin.token}`,
      },
      body: JSON.stringify({ reason: `operator ${action}` }),
    },
  );
  const body = (await response.json()) as { data?: unknown };
  await settle();
  return { status: response.status, data: body.data ?? null };
}

/** The claim's refund as the worker calls it, with each release's signature. */
function callRefund(claimId: string, reason: string, token?: string) {
  const refund = claims.refundFailedTaskPaymentClaim as unknown as (
    ...args: unknown[]
  ) => Promise<boolean>;
  // `origin/main` takes (claimId, reason, token); this head the scope first.
  return refund.length >= 4
    ? refund(createNetworkScope("mainnet"), claimId, reason, token)
    : refund(claimId, reason, token);
}

/**
 * Every money row of the payer and its Task's claim, ids named by first use
 * in `(createdAt, id)` order and times by equality: a release's whole
 * observable result, comparable across releases and layouts.
 */
async function rows(payer: Payer, taskId: string) {
  const owner = payer.organizationId
    ? { organizationId: payer.organizationId }
    : { userId: payer.userId };
  const db = mainnet();
  const transactions = await db.transaction.findMany({
    where: owner,
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    select: {
      id: true,
      createdAt: true,
      amount: true,
      userId: true,
      organizationId: true,
    },
  });
  const buckets = await db.creditBucket.findMany({
    where: owner,
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    select: {
      id: true,
      createdAt: true,
      amount: true,
      projectId: true,
      referenceId: true,
      referenceType: true,
      expiresAt: true,
      sourceTransactionId: true,
      userId: true,
      organizationId: true,
    },
  });
  const consumptions = await db.creditConsumption.findMany({
    where: { transaction: owner },
    orderBy: [{ transactionId: "asc" }, { bucketId: "asc" }],
    select: { amount: true, transactionId: true, bucketId: true },
  });
  const events = await fixtureChargeIds(
    await prisma.taskEvent.findMany({
      where: { taskId },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      select: { cents: true, id: true, status: true },
    }),
  );
  const debitIds = events.flatMap((event) =>
    event.transactionId ? [event.transactionId] : [],
  );
  const claimRows = await db.taskPaymentClaim.findMany({
    where: { transactionId: { in: debitIds } },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    select: {
      id: true,
      network: true,
      status: true,
      attemptCount: true,
      reviewRequiredAt: true,
      processingToken: true,
      failureReason: true,
      refundTransactionId: true,
      transactionId: true,
    },
  });
  const actions = await db.taskPaymentClaimAction.findMany({
    where: { claimId: { in: claimRows.map((claim) => claim.id) } },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    select: { action: true, reason: true },
  });
  const names = new Map<string, string>();
  const name = (id: string | null, prefix: string) => {
    if (id === null) return null;
    const known = names.get(id);
    if (known) return known;
    const label = `<${prefix} ${names.size}>`;
    names.set(id, label);
    return label;
  };
  for (const claim of claimRows) name(claim.id, "claim");
  for (const row of transactions) name(row.id, "transaction");
  for (const row of buckets) name(row.id, "bucket");
  name(payer.projectId, "Project");
  // Rows are listed in `(createdAt, id)` order, so the list order is the time
  // order. Whether two rows share a millisecond is the real clock's, not a
  // release's: a time says only where a row stands against the debit.
  const debitAt = transactions
    .find((row) => debitIds.includes(row.id))
    ?.createdAt.getTime();
  const time = (at: Date) =>
    debitAt === undefined || at.getTime() < debitAt
      ? "<before the debit>"
      : at.getTime() === debitAt
        ? "<the debit's>"
        : "<after the debit>";
  const reference = (value: string | null) => {
    if (value === null) return null;
    let text = value;
    for (const [id, label] of names) text = text.replaceAll(id, label);
    return text;
  };
  const task = await prisma.task.findUniqueOrThrow({
    where: { id: taskId },
    select: { status: true },
  });
  return {
    task: task.status,
    events: events.map((event) => ({
      status: event.status,
      cents: String(event.cents),
      transaction: name(event.transactionId, "transaction"),
    })),
    claims: claimRows.map((claim) => ({
      claim: name(claim.id, "claim"),
      network: claim.network,
      status: claim.status,
      attemptCount: claim.attemptCount,
      review: claim.reviewRequiredAt !== null,
      leased: claim.processingToken !== null,
      failureReason: claim.failureReason,
      refund: name(claim.refundTransactionId, "transaction"),
      debit: name(claim.transactionId, "transaction"),
    })),
    actions,
    transactions: transactions.map((row) => ({
      transaction: name(row.id, "transaction"),
      at: time(row.createdAt),
      amount: String(row.amount),
      user: row.userId === null ? null : "<payer>",
      organization: row.organizationId === null ? null : "<organization>",
    })),
    buckets: buckets.map((row) => ({
      bucket: name(row.id, "bucket"),
      at: time(row.createdAt),
      amount: String(row.amount),
      project: row.projectId === null ? null : name(row.projectId, "Project"),
      reference: reference(row.referenceId),
      referenceType: row.referenceType,
      expires: row.expiresAt !== null,
      source: name(row.sourceTransactionId, "transaction"),
      user: row.userId === null ? null : "<payer>",
      organization: row.organizationId === null ? null : "<organization>",
    })),
    consumptions: consumptions
      .map((row) => ({
        amount: String(row.amount),
        transaction: name(row.transactionId, "transaction"),
        bucket: name(row.bucketId, "bucket"),
      }))
      .sort((a, b) =>
        `${a.transaction}${a.bucket}`.localeCompare(
          `${b.transaction}${b.bucket}`,
        ),
      ),
  };
}
type Rows = Awaited<ReturnType<typeof rows>>;

/** What a scope can still spend: its buckets less what was consumed of them. */
function spendable(observed: Rows) {
  const left = { pool: 0n, project: 0n };
  for (const bucket of observed.buckets) {
    const used = observed.consumptions
      .filter((row) => row.bucket === bucket.bucket)
      .reduce((sum, row) => sum + BigInt(row.amount), 0n);
    left[bucket.project === null ? "pool" : "project"] +=
      BigInt(bucket.amount) - used;
  }
  return left;
}

/** The refund rows the refusal added after the debit, by kind. */
function refundParts(observed: Rows) {
  const debit = observed.claims[0]?.debit;
  const debitIndex = observed.transactions.findIndex(
    (row) => row.transaction === debit,
  );
  return observed.transactions.slice(debitIndex + 1).map((row) => {
    const bucket = observed.buckets.find(
      (candidate) => candidate.source === row.transaction,
    );
    return {
      amount: row.amount,
      linked: row.transaction === observed.claims[0]?.refund,
      reference: bucket?.reference ?? null,
      project: bucket ? bucket.project !== null : null,
      writeOff: bucket === undefined,
    };
  });
}

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g;

/** A case's result for the comparison across releases: ids in messages named. */
function keep(name: string, observed: unknown) {
  outcomes[name] = JSON.parse(
    JSON.stringify(observed)
      .replaceAll(admin.id, "<admin>")
      .replace(UUID, "<id>"),
  );
}

describe.skipIf(!enabled)(
  "a Task payment the node refuses, refunded through the claim",
  () => {
    beforeAll(async () => {
      app = createCoreApp();
      const key = await createCoworkerKey();
      made.vendorIds.push(key.vendorId);
      const row = await prisma.coworker.findFirstOrThrow({
        where: { vendorId: key.vendorId },
      });
      await prisma.coworker.update({
        where: { id: row.id },
        data: { capabilities: ["tasks"], isWhitelisted: true },
      });
      coworker = { id: row.id, token: key.token };
      const operatorUser = await createPasswordUser("Claim operator", "admin");
      made.userIds.push(operatorUser.id);
      const oauth = await createOAuthToken(operatorUser.id);
      made.oauthClientIds.push(oauth.clientId);
      admin = { id: operatorUser.id, token: oauth.token };
      unit = randomBytes(30).toString("hex");
      const id = randomUUID();
      const write = (remove: boolean) =>
        createNetworkScope("mainnet").netTransaction(async (tx) => {
          // shortcut: the unit trigger calls `public.canonical_credit_cost_unit`,
          // which the split layout moved to `shared`; drop this line with ticket 19.
          await tx.$executeRaw`SET LOCAL session_replication_role = replica`;
          if (remove) await tx.creditCost.deleteMany({ where: { id } });
          else
            await tx.creditCost.create({
              data: { id, unit, centsPerUnit: credits(1) },
            });
        }, "Fixture conflict");
      removals.push(() => write(true));
      await write(false);
    }, SETUP_TIMEOUT);

    beforeEach(() => {
      outside.create = "permanent";
      outside.resolve = "not_found";
      outside.node.length = 0;
    });

    afterAll(async () => {
      const dir = process.env.REFUSAL_OUTCOME_DIR;
      if (dir) {
        mkdirSync(dir, { recursive: true });
        writeFileSync(
          `${dir}/${LAYOUT}.json`,
          `${JSON.stringify(outcomes, null, 2)}\n`,
        );
      }
      const db = mainnet();
      const claimIds = (
        await db.taskPaymentClaim.findMany({
          where: { transaction: billedTo() },
          select: { id: true },
        })
      ).map((claim) => claim.id);
      await db.taskPaymentClaimAction.deleteMany({
        where: { claimId: { in: claimIds } },
      });
      await db.taskPaymentClaim.deleteMany({ where: { id: { in: claimIds } } });
      await prisma.task.deleteMany({ where: { id: { in: made.taskIds } } });
      await db.creditConsumption.deleteMany({
        where: { transaction: billedTo() },
      });
      await db.creditBucket.deleteMany({ where: billedTo() });
      await db.transaction.deleteMany({ where: billedTo() });
      for (const remove of removals.reverse()) await remove();
      await prisma.sokoBot.deleteMany({
        where: { id: { in: made.sokoBotIds } },
      });
      await prisma.project.deleteMany({
        where: { id: { in: made.projectIds } },
      });
      await prisma.workspace.deleteMany({
        where: { id: { in: made.workspaceIds } },
      });
      await prisma.organization.deleteMany({
        where: { id: { in: made.organizationIds } },
      });
      await prisma.subscription.deleteMany({
        where: { referenceId: { in: made.userIds } },
      });
      await prisma.oauthAccessToken.deleteMany({
        where: { clientId: { in: made.oauthClientIds } },
      });
      await prisma.oauthConsent.deleteMany({
        where: { clientId: { in: made.oauthClientIds } },
      });
      await prisma.oauthClient.deleteMany({
        where: { clientId: { in: made.oauthClientIds } },
      });
      await prisma.user.deleteMany({ where: { id: { in: made.userIds } } });
      await prisma.coworker.deleteMany({
        where: { vendorId: { in: made.vendorIds } },
      });
      await prisma.vendor.deleteMany({
        where: { id: { in: made.vendorIds } },
      });
    }, SETUP_TIMEOUT);

    it.each([
      [
        "0.25 Project credits and 0.75 pool credits, no live Cuso",
        { pool: 0.75, project: 0.25, cuso: false },
      ],
      [
        "0.25 Project credits and 0.75 pool credits, a live Cuso",
        { pool: 0.75, project: 0.25, cuso: true },
      ],
      ["pool credits only", { pool: 1, project: 0, cuso: false }],
      ["Project credits only", { pool: 0, project: 1, cuso: false }],
    ] as const)(
      "gives back %s",
      async (as, funds) => {
        const payer = await organization(as, funds);
        const taskId = await task(payer);
        const answer = await pay(taskId);
        const observed = await rows(payer, taskId);
        keep(as, { answer, node: [...outside.node], rows: observed });

        expect(answer).toEqual({ status: 201, credits: 1 });
        expect(outside.node).toEqual(["mainnet create"]);
        expect(observed.claims).toEqual([
          expect.objectContaining({
            network: "Mainnet",
            status: "REFUNDED",
            attemptCount: 1,
            review: false,
            leased: false,
            failureReason: "the node says permanent",
          }),
        ]);
        expect(observed.claims[0]?.refund).not.toBeNull();
        // The debit and one consumption per bucket it drew on.
        expect(
          observed.consumptions.filter(
            (row) => row.transaction === observed.claims[0]?.debit,
          ),
        ).toHaveLength(
          (funds.pool > 0.25 ? 2 : funds.pool > 0 ? 1 : 0) +
            (funds.project > 0 ? 1 : 0),
        );
        const project = {
          amount: String(credits(funds.project)),
          project: true,
        };
        const pool = { amount: String(credits(funds.pool)), project: false };
        // The Project's part first and linked, the pool's under `#pool`; a
        // Project part is written off when its Project has no live Cuso.
        expect(refundParts(observed)).toEqual([
          ...(funds.project > 0
            ? [
                {
                  ...project,
                  linked: true,
                  writeOff: false,
                  reference: `task-payment:${observed.claims[0]?.claim}`,
                },
              ]
            : []),
          ...(funds.pool > 0
            ? [
                {
                  ...pool,
                  linked: funds.project === 0,
                  writeOff: false,
                  reference:
                    funds.project === 0
                      ? `task-payment:${observed.claims[0]?.claim}`
                      : `task-payment:${observed.claims[0]?.claim}#pool`,
                },
              ]
            : []),
          ...(funds.project > 0 && !funds.cuso
            ? [
                {
                  amount: String(-credits(funds.project)),
                  linked: false,
                  reference: null,
                  project: null,
                  writeOff: true,
                },
              ]
            : []),
        ]);
        expect(spendable(observed)).toEqual({
          pool: credits(funds.pool),
          project: funds.cuso ? credits(funds.project) : 0n,
        });
      },
      CASE_TIMEOUT,
    );

    it(
      "gives a personal payer's charge back to them",
      async () => {
        const { userId, workspaceId } = await person("personal payer");
        await grant({ userId }, credits(2));
        const payer = {
          as: "personal payer",
          userId,
          organizationId: null,
          workspaceId,
          projectId: null,
        };
        const taskId = await task(payer);
        const answer = await pay(taskId);
        const observed = await rows(payer, taskId);
        keep("personal payer", {
          answer,
          node: [...outside.node],
          rows: observed,
        });
        expect(answer).toEqual({ status: 201, credits: 1 });
        expect(observed.claims).toMatchObject([{ status: "REFUNDED" }]);
        expect(refundParts(observed)).toEqual([
          {
            amount: String(credits(1)),
            linked: true,
            project: false,
            writeOff: false,
            reference: `task-payment:${observed.claims[0]?.claim}`,
          },
        ]);
        expect(observed.transactions.at(-1)?.user).toBe("<payer>");
        expect(spendable(observed)).toEqual({ pool: credits(2), project: 0n });
      },
      CASE_TIMEOUT,
    );

    /** A paid Task whose purchase the node left open: the claim waits for review. */
    async function heldForReview(as: string) {
      const payer = await organization(as, {
        pool: 0.75,
        project: 0.25,
        cuso: false,
      });
      const taskId = await task(payer);
      outside.create = "ambiguous";
      outside.resolve = "ambiguous";
      expectCoreLog("warn", "Scheduled a retry of a Masumi task purchase");
      const answer = await pay(taskId);
      expect(answer.status).toBe(201);
      const pending = await rows(payer, taskId);
      expect(pending.claims).toMatchObject([
        { status: "PENDING", review: false, leased: false },
      ]);
      const [claim] = await mainnet().taskPaymentClaim.findMany({
        where: { transaction: { organizationId: payer.organizationId } },
        select: { id: true },
      });
      if (!claim) throw new Error("claim missing");
      // As eight ambiguous attempts leave it: held for an operator.
      await mainnet().taskPaymentClaim.update({
        where: { id: claim.id },
        data: { reviewRequiredAt: new Date() },
      });
      outside.node.length = 0;
      return { payer, taskId, claimId: claim.id, pending };
    }

    it(
      "refunds on the operator's refund, and a second refund finds nothing to do",
      async () => {
        const { payer, taskId, claimId, pending } =
          await heldForReview("operator refund");
        const first = await operator("refund", claimId);
        const observed = await rows(payer, taskId);
        const again = await operator("refund", claimId);
        const afterAgain = await rows(payer, taskId);
        const direct = await callRefund(claimId, "again");
        keep("operator refund", {
          pending,
          first,
          rows: observed,
          again,
          direct,
          node: [...outside.node],
        });

        expect(first).toEqual({
          status: 200,
          data: {
            status: "refunded",
            reason: `Administrator ${admin.id} refunded claim: operator refund`,
            compensated: true,
          },
        });
        expect(outside.node).toEqual([]);
        expect(observed.claims).toMatchObject([{ status: "REFUNDED" }]);
        expect(observed.actions).toEqual([
          { action: "refund", reason: "operator refund" },
        ]);
        expect(spendable(observed)).toEqual({
          pool: credits(0.75),
          project: 0n,
        });
        expect(again.status).toBe(409);
        expect(direct).toBe(false);
        expect(afterAgain).toEqual(observed);
        expect(await rows(payer, taskId)).toEqual(observed);
      },
      CASE_TIMEOUT,
    );

    it(
      "refunds when the operator's resolve confirms the purchase is absent",
      async () => {
        const { payer, taskId, claimId } =
          await heldForReview("operator resolve");
        outside.resolve = "not_found";
        const resolved = await operator("resolve", claimId);
        const observed = await rows(payer, taskId);
        keep("operator resolve", {
          resolved,
          rows: observed,
          node: [...outside.node],
        });
        expect(resolved).toEqual({
          status: 200,
          data: {
            status: "refunded",
            reason:
              "Operator resolve confirmed not_found: the node says not_found",
            compensated: true,
          },
        });
        expect(outside.node).toEqual(["mainnet resolve"]);
        expect(observed.claims).toMatchObject([{ status: "REFUNDED" }]);
        expect(observed.actions).toEqual([
          { action: "resolve", reason: "operator resolve" },
        ]);
        expect(spendable(observed)).toEqual({
          pool: credits(0.75),
          project: 0n,
        });
      },
      CASE_TIMEOUT,
    );

    it(
      "writes nothing for a refund under a stale lease token",
      async () => {
        const payer = await organization("stale token", {
          pool: 0.75,
          project: 0.25,
          cuso: false,
        });
        const taskId = await task(payer);
        outside.create = "ambiguous";
        outside.resolve = "ambiguous";
        expectCoreLog("warn", "Scheduled a retry of a Masumi task purchase");
        expect((await pay(taskId)).status).toBe(201);
        const before = await rows(payer, taskId);
        const [claim] = await mainnet().taskPaymentClaim.findMany({
          where: { transaction: { organizationId: payer.organizationId } },
          select: { id: true },
        });
        if (!claim) throw new Error("claim missing");
        const refused = await callRefund(claim.id, "stale", randomUUID()).then(
          () => "refunded",
          (error: Error) => error.message,
        );
        const after = await rows(payer, taskId);
        keep("stale token", { before, refused, after });
        expect(refused).toBe(
          `Task payment claim ${claim.id} could not be refunded (status PENDING; lease no longer owned)`,
        );
        expect(after).toEqual(before);
      },
      CASE_TIMEOUT,
    );
  },
);
