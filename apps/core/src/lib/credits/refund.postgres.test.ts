/**
 * The three credit refunds on a real PostgreSQL: a paid Job's (the refund
 * phase of Job sync), a Cardano Task payment claim's, and a Task x402
 * payment's (node refusal, operator goodwill refund, operator resolve). Each
 * runs through its own entry point, which opens its own transaction, on a
 * deployment whose `NETWORK` is Mainnet and on one whose `NETWORK` is Preprod
 * (the old Preprod), Preprod off. For each case: the answer, every credit row
 * of the fixture's payers in history order, the record's link, its audit
 * rows and the Cuso rows the refund touches, and the statements PostgreSQL
 * received, with each transaction's boundaries and isolation level.
 *
 * All of it is compared with `refund.base.json`, which this file wrote while
 * it ran on `origin/main`'s code. The closed-Project write-off cases were
 * recorded again after #8557 defined their bucket order. The long holds that
 * expire Cuso's end were recorded again after #8934 mapped that expiry to 409:
 * RECORD_CREDIT_REFUND_BASE=true RUN_DATABASE_INTEGRATION_TESTS=true DATABASE_URL=postgresql://… pnpm --filter core test src/lib/credits/refund.postgres.test.ts
 * Without `RECORD_CREDIT_REFUND_BASE` the same command compares. Each layout
 * has its own cases in the file.
 */
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { convertCreditsToCents } from "@sokosumi/utils";
import { Client, type Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { expectCoreLog } from "@/test/core-log";
import { inspectParityStatements } from "@/test/network-statement-invariants";
import {
  expectRecordedParity,
  recordingBaseline,
} from "@/test/parity-baseline";
import { copyPostgresTestDatabase } from "@/test/postgres-database-copy";
import { baseFile, plain, statements, thrown } from "@/test/spend-comparison";
import { onSplitLayout, testSchemaNames } from "@/test/split-layout";

const pools = vi.hoisted(() => [] as Pool[]);
const outside = vi.hoisted(() => ({
  /** The next refund waits for its release after it wrote its rows. */
  hold: undefined as
    | { reached: (backendPid: number) => void; release: Promise<void> }
    | undefined,
  /** See the x402 comparison: the recorder instance every pool reports to. */
  observing: undefined as
    | typeof import("@/test/spend-comparison").observing
    | undefined,
  /** The next archive's transaction waits for it after its writes. */
  archivePause: undefined as
    | ((
        tx: import("@sokosumi/database").Prisma.TransactionClient,
      ) => Promise<void>)
    | undefined,
}));
vi.mock("@vercel/functions", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@vercel/functions")>();
  const { observePool, observing } = await import("@/test/spend-comparison");
  outside.observing = observing;
  return {
    ...actual,
    attachDatabasePool: (pool: Pool) => {
      pools.push(pool);
      observePool(pool);
      actual.attachDatabasePool(pool);
    },
  };
});
vi.unmock("@/lib/db/prisma");
/** `sokoBotControlPlane.archive`'s conflict message: its transaction's. */
const ARCHIVE_CONFLICT = "Soko Bot archive collided with active work";
// The production archive's transaction, held after its own writes when a
// race asks: the end-first order. No statement of its own.
vi.mock("@/lib/db/transaction", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/db/transaction")>();
  return {
    ...actual,
    serializableTransaction: ((run, conflictMessage, timing) =>
      actual.serializableTransaction(
        async (tx) => {
          const result = await run(tx);
          const pause = outside.archivePause;
          if (pause && conflictMessage === ARCHIVE_CONFLICT) await pause(tx);
          return result;
        },
        conflictMessage,
        timing,
      )) satisfies typeof actual.serializableTransaction,
  };
});
// The step every refund takes, on `origin/main` and now: a case makes the
// first one wait, inside its transaction, after its rows. No statement of its own.
vi.mock("@/helpers/compensating-refund", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/helpers/compensating-refund")>();
  return {
    ...actual,
    createCompensatingRefund: (async (tx, input) => {
      const id = await actual.createCompensatingRefund(tx, input);
      const held = outside.hold;
      if (held) {
        outside.hold = undefined;
        // Which backend holds the rows, for the probe of who waits for it.
        // `observe` leaves this one statement out of what it records.
        const [backend] = await tx.$queryRaw<
          { pid: number }[]
        >`SELECT pg_backend_pid() AS pid`;
        held.reached(backend?.pid ?? -1);
        await held.release;
      }
      return id;
    }) satisfies typeof actual.createCompensatingRefund,
  };
});

/** The test's own statement inside a held refund, not the refund's. */
const HELD_BACKEND_SQL = "SELECT pg_backend_pid() AS pid";

const enabled =
  process.env.RUN_DATABASE_INTEGRATION_TESTS === "true" &&
  process.env.DATABASE_URL?.startsWith("postgres");

/** Reloads Core's modules: seconds on a loaded machine, past CI's 10 s hook limit. */
const SETUP_TIMEOUT = 60_000;
const CASE_TIMEOUT = 60_000;
const DAY = 86_400_000;
const CREDIT = convertCreditsToCents(1);
const LAYOUT = onSplitLayout ? "split layout" : "today's layout";

const base = baseFile(
  fileURLToPath(new URL("./refund.base.json", import.meta.url)),
  recordingBaseline(),
  // No debit is written: every statement is compared as recorded.
  { debitMoved: false },
);

/** What a case leaves that does not name a schema: all of it but the statements. */
function sameOnBothLayouts(observed: unknown) {
  const { statements: _named, ...rest } = observed as Record<string, unknown>;
  return rest;
}

/** The same case as today's layout recorded it. */
function recordedOnToday(splitKey: string): unknown {
  const todayKey = splitKey.replace(/^split layout, /, "today's layout, ");
  const recorded = JSON.parse(
    readFileSync(
      fileURLToPath(new URL("./refund.base.json", import.meta.url)),
      "utf8",
    ),
  ) as Record<string, unknown>;
  if (!(todayKey in recorded)) throw new Error(`No case "${todayKey}"`);
  return recorded[todayKey];
}

/** Core's modules as a fresh start in this environment loads them. */
async function load(env: Record<string, string>) {
  delete (globalThis as { coreDatabase?: unknown }).coreDatabase;
  vi.resetModules();
  vi.unstubAllEnvs();
  for (const [key, value] of Object.entries(env)) vi.stubEnv(key, value);
  const fixture = await import("@/test-fixtures/core-session");
  const { default: prisma } = await import("@/lib/db/prisma");
  const { createNetworkScope } = await import("@/lib/db/network-scope");
  const { createPersonalWorkspace } = await import(
    "@/helpers/personal-workspace"
  );
  const { workspaceRepository } = await import(
    "@sokosumi/database/repositories"
  );
  const { CMO_SOKO_BOT_VERSION_IDS, DEFAULT_SOKO_BOT_VERSION_ID } =
    await import("@sokosumi/soko-bot");
  const { refundJob } = await import("@/services/job-refund");
  const { JOB_SYNC_TRANSACTION_OPTIONS } = await import(
    "@/services/job-sync-state.service"
  );
  const { refundFailedTaskPaymentClaim } = await import(
    "@/services/task-payment-claim.service"
  );
  const x402 = await import("@/services/task-x402-payment.refund");
  const { creditViewForRequest } = await import("./view");
  const { COMPENSATED_SPEND_CONSUMPTIONS_SELECT } = await import(
    "@/helpers/compensating-refund"
  );
  const { refund } = await import("./refund");
  const { networkUsesSharedSchema } = await import("@/lib/db/network-scope");
  const { serializableTransaction } = await import("@/lib/db/transaction");
  const { isPrismaTransactionConflict } = await import("@/helpers/prisma");
  const { isTransientPrismaError } = await import(
    "@/lib/external-service-errors"
  );
  const { sokoBotControlPlane } = await import(
    "@/services/soko-bot-control-plane.service"
  );
  const cusoCredits = await import("@/helpers/cuso-project-credits");
  const { createCompensatingRefund } = await import(
    "@/helpers/compensating-refund"
  );
  const { LIVE_CUSO_WHERE } = await import("@/services/cmo-cuso.service");
  const { observing } = outside;
  if (!observing) throw new Error("No pool reports to a recorder");
  type Tx = import("@sokosumi/database").Prisma.TransactionClient;
  const mainnet = createNetworkScope("mainnet");
  /** The test's own pause inside a transaction, after its writes. */
  type Pause = (tx: Tx) => Promise<void>;
  /**
   * The transaction a refund's payer opens: the default client's on today's
   * layout, as on `origin/main`; the Network's own on the split layout, one
   * attempt, Read Committed, 5 s, as the claim's `prisma.$transaction`.
   */
  function payerTransaction<T>(run: (tx: Tx) => Promise<T>): Promise<T> {
    if (networkUsesSharedSchema()) return prisma.$transaction(run);
    // Every model below `refund` is a Network model; the Cuso check is raw.
    return createNetworkScope("mainnet").netTransactionOnce(
      (tx) => run(tx as unknown as Tx),
      { timeout: 5_000 },
    );
  }
  return {
    observing,
    fixture,
    prisma,
    createNetworkScope,
    createPersonalWorkspace,
    workspaceRepository,
    LIVE_CUSO_WHERE,
    payerTransaction,
    serializableTransaction,
    isPrismaTransactionConflict,
    isTransientPrismaError,
    writeOffUnlessLiveCuso: cusoCredits.writeOffUnlessLiveCuso,
    createCompensatingRefund,
    cusoVersionId: CMO_SOKO_BOT_VERSION_IDS[0],
    /** The history readers as the routes call them, through the Mainnet billing view. */
    readers: creditViewForRequest(createNetworkScope("mainnet")),
    callers: {
      /** Job sync's refund phase: `syncRefundReconciliationJob`'s transaction. */
      job: (jobId: string) =>
        mainnet.netTransactionOnce(
          (tx) => refundJob(mainnet, jobId, tx),
          JOB_SYNC_TRANSACTION_OPTIONS,
        ),
      claim: (claimId: string) =>
        refundFailedTaskPaymentClaim(
          createNetworkScope("mainnet"),
          claimId,
          "fixture: permanently failed",
        ),
      x402Refusal: (paymentId: string) =>
        x402.refundRefusedTaskX402Payment(
          mainnet,
          paymentId,
          x402.TASK_X402_FAILURE_REASONS.NODE_REFUSED_OPERATIONAL,
        ),
      x402Refund: (paymentId: string, operatorId: string) =>
        x402.refundVerifiedTaskX402Payment(mainnet, {
          paymentId,
          operatorId,
          reason: "support_adjustment",
        }),
      x402Resolve: (paymentId: string, operatorId: string) =>
        x402.resolvePendingTaskX402Payment(mainnet, {
          paymentId,
          operatorId,
          reason: "node_unreachable",
        }),
      /**
       * `refund` as its payers hand it a transaction: the default client's on
       * today's layout, as on `origin/main`; on the split layout the
       * Network's own, where the Cuso check must reach the shared `soko_bot`
       * (Codex's finding 1 on #8634). One attempt, Read Committed, 5 s: the
       * claim's `prisma.$transaction` on `origin/main`.
       */
      seam: (chargeId: string) => {
        const scope = createNetworkScope("mainnet");
        const run = async (tx: Tx) => {
          const charge = await tx.transaction.findUniqueOrThrow({
            where: { id: chargeId },
            select: {
              amount: true,
              userId: true,
              organizationId: true,
              ...COMPENSATED_SPEND_CONSUMPTIONS_SELECT,
            },
          });
          return await refund({
            scope,
            tx,
            charge,
            referenceId: `seam:${chargeId}`,
            record: `Charge ${chargeId}`,
          });
        };
        return payerTransaction(run);
      },
      /**
       * A Cuso's archive: `sokoBotControlPlane.archive` itself, by an owner
       * of his Organization, its transaction held after its writes when
       * `pause` is given. It locks his row (`FOR UPDATE`) before it forfeits.
       */
      archive: async (
        sokoBotId: string,
        owner: { userId: string; workspaceId: string },
        pause?: Pause,
      ) => {
        outside.archivePause = pause;
        try {
          return await sokoBotControlPlane.archive(
            owner.userId,
            owner.workspaceId,
            { kind: "id", sokoBotId },
          );
        } finally {
          outside.archivePause = undefined;
        }
      },
      /** A version change off CMO: its credit statements, as the control plane runs them. */
      leaveCmo: (sokoBotId: string, pause?: Pause) =>
        serializableTransaction(async (tx) => {
          await cusoCredits.forfeitCusoProjectCreditsIfLeavingCmo(
            sokoBotId,
            DEFAULT_SOKO_BOT_VERSION_ID,
            tx,
          );
          await tx.sokoBot.updateMany({
            where: { id: sokoBotId, archivedAt: null },
            data: { versionId: DEFAULT_SOKO_BOT_VERSION_ID },
          });
          await pause?.(tx);
          return "committed";
        }, "Soko Bot version change collided with active work"),
    },
  };
}

type Loaded = Awaited<ReturnType<typeof load>>;

/** Whom a charge billed: a member, alone or of an Organization, with a Project. */
interface Payer {
  userId: string;
  organizationId: string | null;
  workspaceId: string;
  projectId: string;
}

/** A bucket's part of a charge. */
interface Part {
  bucket: string;
  cents: bigint;
}

type Kind = "job" | "claim" | "x402" | "seam";

/**
 * People, Organizations, credits, charges and the records they paid for,
 * each row under a name, and every row they leave, removed by the ids it
 * made.
 */
function createWorld(loaded: Loaded) {
  const { prisma } = loaded;
  const mainnet = () => loaded.createNetworkScope("mainnet").networkDb;
  const labels = new Map<string, string>();
  const buckets = new Map<string, string>();
  const made = {
    userIds: [] as string[],
    organizationIds: [] as string[],
    workspaceIds: [] as string[],
    projectIds: [] as string[],
    sokoBotIds: [] as string[],
    taskIds: [] as string[],
    agentIds: [] as string[],
    pricingIds: [] as string[],
    jobIds: [] as string[],
    claimIds: [] as string[],
    paymentIds: [] as string[],
    /** Charges refunded straight through `refund` (the seam). */
    seamIds: [] as string[],
    payers: [] as Payer[],
  };
  const name = (id: string, as: string) => {
    labels.set(id, as);
    return id;
  };
  const billedTo = () => ({
    OR: [
      { userId: { in: made.userIds } },
      { organizationId: { in: made.organizationIds } },
    ],
  });

  async function grant(
    as: string,
    owner: { userId: string } | { organizationId: string },
    cents: bigint,
    options: { expiresInDays?: number; projectId?: string } = {},
  ) {
    const created = await mainnet().transaction.create({
      data: {
        amount: cents,
        ...owner,
        sourceCreditBucket: {
          create: {
            amount: cents,
            ...owner,
            expiresAt: new Date(
              Date.now() + (options.expiresInDays ?? 30) * DAY,
            ),
            ...(options.projectId && { projectId: options.projectId }),
          },
        },
      },
      select: { id: true, sourceCreditBucket: { select: { id: true } } },
    });
    name(created.id, `<grant of ${as}>`);
    const bucketId = created.sourceCreditBucket?.id;
    if (!bucketId) throw new Error("No bucket created");
    buckets.set(as, name(bucketId, `<bucket ${as}>`));
  }

  async function project(workspaceId: string, as: string) {
    const { id } = await prisma.project.create({
      data: { workspaceId, name: `${as}'s Project` },
      select: { id: true },
    });
    made.projectIds.push(id);
    return name(id, `<${as}'s Project>`);
  }

  async function user(as: string) {
    const created = await loaded.fixture.createPasswordUser(as);
    made.userIds.push(created.id);
    name(created.id, `<${as}>`);
    name(created.email, `<${as}'s email>`);
    return created.id;
  }

  async function agent(as: string) {
    const ids = { agent: randomUUID(), pricing: randomUUID() };
    made.agentIds.push(ids.agent);
    made.pricingIds.push(ids.pricing);
    await mainnet().agent.create({
      data: {
        id: name(ids.agent, `<${as}>`),
        blockchainIdentifier: name(randomUUID(), `<${as}'s identifier>`),
        name: "Credit refund fixture",
        isShown: true,
        lastUptimeCheck: new Date(),
        uptimeCount: 1,
        uptimeCheckCount: 1,
        pricing: { create: { id: ids.pricing, pricingType: "UNKNOWN" } },
      },
    });
    return ids.agent;
  }

  return {
    labels,
    made,
    grant,
    project,

    /** A person in their personal workspace, with a Project and two pool buckets. */
    async person(as: string): Promise<Payer> {
      const userId = await user(as);
      const workspace = await loaded.createPersonalWorkspace(userId);
      made.workspaceIds.push(workspace.id);
      name(workspace.id, `<${as}'s workspace>`);
      // The sign-up and free plan grants are other writers': the fixture's
      // own buckets replace them.
      await mainnet().creditBucket.deleteMany({ where: { userId } });
      await mainnet().transaction.deleteMany({ where: { userId } });
      await grant(`soon of ${as}`, { userId }, CREDIT, { expiresInDays: 2 });
      await grant(`later of ${as}`, { userId }, 3n * CREDIT);
      const payer = {
        userId,
        organizationId: null,
        workspaceId: workspace.id,
        projectId: await project(workspace.id, as),
      };
      made.payers.push(payer);
      return payer;
    },

    /**
     * An Organization with one seated member and a Project with credits of
     * its own beside the pool. `cuso` gives the Project a Cuso: live, or
     * archived, which closes the Project's credits.
     */
    async organization(
      as: string,
      cuso: "live" | "archived" | "none",
    ): Promise<Payer> {
      const userId = await user(`${as}'s member`);
      const organizationId = name(`credit-refund-${randomUUID()}`, `<${as}>`);
      await prisma.organization.create({
        data: {
          id: organizationId,
          name: "Credit refund fixture",
          slug: organizationId,
          members: {
            create: { userId, role: "member", seatAssignedAt: new Date() },
          },
        },
      });
      made.organizationIds.push(organizationId);
      const workspace =
        await loaded.workspaceRepository.upsertOrganizationWorkspace({
          organizationId,
          tx: prisma,
        });
      made.workspaceIds.push(workspace.id);
      name(workspace.id, `<${as}'s workspace>`);
      const projectId = await project(workspace.id, as);
      if (cuso !== "none") {
        const bot = await prisma.sokoBot.create({
          data: {
            workspaceId: workspace.id,
            projectId,
            userId: null,
            createdByUserId: userId,
            versionId: loaded.cusoVersionId,
            name: "Cuso",
            ...(cuso === "archived" && { archivedAt: new Date() }),
          },
          select: { id: true },
        });
        made.sokoBotIds.push(name(bot.id, `<${as}'s Cuso>`));
      }
      const owner = { organizationId };
      await grant(`pool of ${as}`, owner, 3n * CREDIT);
      await grant(`Project of ${as}`, owner, CREDIT, { projectId });
      const payer = {
        userId,
        organizationId,
        workspaceId: workspace.id,
        projectId,
      };
      made.payers.push(payer);
      return payer;
    },

    /**
     * A charge as its payer's writer left it: a debit and one consumption
     * per part, in the order the buckets were chosen. `userId: null` is an
     * Organization pool charge with no member (ADR 0057).
     */
    async charge(
      as: string,
      payer: Payer,
      parts: readonly Part[],
      options: { userId?: null } = {},
    ) {
      const cents = parts.reduce((sum, part) => sum + part.cents, 0n);
      const { id } = await mainnet().transaction.create({
        data: {
          amount: -cents,
          userId: options.userId === null ? null : payer.userId,
          organizationId: payer.organizationId,
          creditConsumptions: {
            create: parts.map((part) => {
              const bucketId = buckets.get(part.bucket);
              if (!bucketId) throw new Error(`No bucket ${part.bucket}`);
              return { amount: part.cents, bucketId };
            }),
          },
        },
        select: { id: true },
      });
      return name(id, `<charge of ${as}>`);
    },

    /** Lets every bucket of the payer expire, as time passing would. */
    expire: (payer: Payer) =>
      mainnet().creditBucket.updateMany({
        where: payer.organizationId
          ? { organizationId: payer.organizationId }
          : { userId: payer.userId },
        data: { expiresAt: new Date(Date.now() - DAY) },
      }),

    /** The record a charge paid for, in the state its refund is due in. */
    async record(
      kind: Kind,
      as: string,
      payer: Payer,
      chargeId: string,
      x402Status: "PENDING" | "VERIFIED" = "PENDING",
    ): Promise<string> {
      const db = mainnet();
      if (kind === "seam") {
        made.seamIds.push(chargeId);
        return chargeId;
      }
      if (kind === "claim") {
        const { id } = await db.taskPaymentClaim.create({
          data: {
            network: "Preprod",
            blockchainIdentifier: name(randomUUID(), `<${as}'s identifier>`),
            purchasePayload: { fixture: true },
            transactionId: chargeId,
            status: "PENDING",
            nextAttemptAt: new Date(0),
          },
          select: { id: true },
        });
        made.claimIds.push(id);
        return name(id, `<${as}>`);
      }
      const agentId = await agent(`${as}'s Agent`);
      if (kind === "job") {
        const { id } = await db.job.create({
          data: {
            agentId,
            agentJobId: name(randomUUID(), `<${as}'s agent job>`),
            jobType: "PAID",
            // A paid Job's purchase, which `paid_job_blockchain_required` asks for.
            blockchainIdentifier: name(randomUUID(), `<${as}'s purchase>`),
            identifierFromPurchaser: "aabbccddeeff00",
            sellerVkey: "cd".repeat(28),
            payByTime: new Date("2026-01-01T00:00:00.000Z"),
            submitResultTime: new Date("2026-01-01T01:00:00.000Z"),
            unlockTime: new Date("2026-01-01T02:00:00.000Z"),
            externalDisputeUnlockTime: new Date("2026-01-01T03:00:00.000Z"),
            workspaceId: payer.workspaceId,
            ownerId: payer.userId,
            organizationId: payer.organizationId,
            projectId: payer.projectId,
            transactionId: chargeId,
          },
          select: { id: true },
        });
        made.jobIds.push(id);
        return name(id, `<${as}>`);
      }
      const task = await prisma.task.create({
        data: {
          ownerId: payer.userId,
          creatorUserId: payer.userId,
          organizationId: payer.organizationId,
          workspaceId: payer.workspaceId,
          projectId: payer.projectId,
          name: "Credit refund fixture",
          status: "RUNNING",
        },
        select: { id: true },
      });
      made.taskIds.push(name(task.id, `<${as}'s Task>`));
      const { id } = await db.taskX402Payment.create({
        data: {
          idempotencyKey: name(randomUUID(), `<${as}'s key>`),
          caip2Network: "eip155:8453",
          asset: "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913",
          amount: "2000000",
          payTo: "0x1111111111111111111111111111111111111111",
          taskId: task.id,
          agentId,
          transactionId: chargeId,
          status: x402Status,
          signAttemptCount: 1,
          // Long past every sign lease and risk window: an operator may resolve it.
          processingAt: new Date(Date.now() - 7 * DAY),
        },
        select: { id: true },
      });
      made.paymentIds.push(id);
      return name(id, `<${as}>`);
    },

    /** Every row of the fixture: credits in history order, records, audit rows, Cusos. */
    async rows() {
      const db = mainnet();
      return {
        // The ledger's order, `(createdAt, id)`, as the history pages it.
        transactions: await db.transaction.findMany({
          where: billedTo(),
          orderBy: [{ createdAt: "asc" }, { id: "asc" }],
        }),
        buckets: await db.creditBucket.findMany({
          where: billedTo(),
          orderBy: [{ createdAt: "asc" }, { id: "asc" }],
        }),
        consumptions: await db.creditConsumption.findMany({
          where: { transaction: billedTo() },
          orderBy: [{ createdAt: "asc" }, { id: "asc" }],
        }),
        jobs: await db.job.findMany({
          where: { id: { in: made.jobIds } },
          select: {
            id: true,
            updatedAt: true,
            transactionId: true,
            refundedTransactionId: true,
          },
        }),
        claims: await db.taskPaymentClaim.findMany({
          where: { id: { in: made.claimIds } },
        }),
        payments: await db.taskX402Payment.findMany({
          where: { id: { in: made.paymentIds } },
        }),
        paymentActions: await db.taskX402PaymentAction.findMany({
          where: { paymentId: { in: made.paymentIds } },
          orderBy: [{ createdAt: "asc" }, { id: "asc" }],
        }),
        cusos: await prisma.sokoBot.findMany({
          where: { id: { in: made.sokoBotIds } },
          select: { id: true, updatedAt: true, archivedAt: true },
        }),
      };
    },

    /** Every row the fixture caused. */
    async remove() {
      const db = mainnet();
      await db.taskX402PaymentAction.deleteMany({
        where: { paymentId: { in: made.paymentIds } },
      });
      await db.taskX402Payment.deleteMany({
        where: { id: { in: made.paymentIds } },
      });
      await prisma.task.deleteMany({ where: { id: { in: made.taskIds } } });
      await db.taskPaymentClaim.deleteMany({
        where: { id: { in: made.claimIds } },
      });
      await db.job.deleteMany({ where: { id: { in: made.jobIds } } });
      await db.agent.deleteMany({ where: { id: { in: made.agentIds } } });
      await db.agentPricing.deleteMany({
        where: { id: { in: made.pricingIds } },
      });
      await db.creditConsumption.deleteMany({
        where: { transaction: billedTo() },
      });
      await db.creditBucket.deleteMany({ where: billedTo() });
      await db.transaction.deleteMany({ where: billedTo() });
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
      // The free plan `createPersonalWorkspace` grants is not tied to the user.
      await prisma.subscription.deleteMany({
        where: { referenceId: { in: made.userIds } },
      });
      await prisma.user.deleteMany({ where: { id: { in: made.userIds } } });
    },
  };
}

type World = ReturnType<typeof createWorld>;

/**
 * A Prisma error as a caller sees it, without the invocation's file and line,
 * which name this checkout: its class, code and message's last line.
 */
function failure(error: unknown) {
  const { code } = error as { code?: unknown };
  if (typeof code !== "string") return thrown(error);
  const { name, message } = error as Error;
  return { name, code, message: message.trim().split("\n").at(-1) };
}

/** Every credit row that is not the fixture's, by id: none may change. */
async function controlRows() {
  const client = new Client({ connectionString: process.env.DATABASE_URL });
  await client.connect();
  try {
    const { DATABASE_SCHEMA_MAINNET: network } = testSchemaNames();
    const digest = async (table: string) =>
      (
        await client.query(
          `SELECT count(*)::text AS n, md5(coalesce(string_agg(t::text, '|' ORDER BY t.id), '')) AS digest FROM "${network}"."${table}" t`,
        )
      ).rows[0];
    return {
      transactions: await digest("Transaction"),
      buckets: await digest("credit_bucket"),
      consumptions: await digest("credit_consumption"),
    };
  } finally {
    await client.end();
  }
}

/**
 * Runs `act` and records what it answered and sent, and the rows after it.
 * Asserted on the raw rows first, before ids and times become names: a
 * refund's rows are UUID v7, written in the order the statements bound them,
 * and the ledger order of the new credit rows is their write order.
 */
async function observe(
  loaded: Loaded,
  world: World,
  act: () => Promise<unknown>,
) {
  const before = await world.rows();
  // The call window starts strictly after every earlier row.
  const latestBefore = Math.max(
    0,
    ...before.transactions.map((row) => row.createdAt.getTime()),
  );
  while (Date.now() <= latestBefore) {
    await new Promise((resolve) => setTimeout(resolve, 1));
  }
  const call = { start: new Date(), end: new Date() };
  const { outcome, log: sentWithProbe } = await loaded.observing(async () => {
    call.start = new Date();
    try {
      return { answer: await act() };
    } catch (error) {
      return { threw: failure(error) };
    } finally {
      call.end = new Date();
    }
  });
  await inspectParityStatements(sentWithProbe);
  const log = sentWithProbe.filter(({ text }) => text !== HELD_BACKEND_SQL);
  // Every refund reads its record first, its id bound: an observation
  // without that read recorded nothing, even while recording.
  const recordIds = [
    ...world.made.jobIds,
    ...world.made.claimIds,
    ...world.made.paymentIds,
    ...world.made.seamIds,
  ];
  expect(
    log.filter(
      ({ text, values }) =>
        /^\s*(SELECT|UPDATE)/.test(text) &&
        values.some((value) => recordIds.includes(String(value))),
    ).length,
  ).toBeGreaterThan(0);
  const left = await world.rows();
  const sent = statements(log, { asSent: true });
  const known = new Set(before.transactions.map((row) => row.id));
  const written = left.transactions.filter((row) => !known.has(row.id));
  const insertOrder = sent.transactions
    .flat()
    .filter(({ sql }) => /^INSERT INTO "\w+"\."Transaction"/.test(sql))
    .map(({ values }) => values.find((value) => typeof value === "string"));
  // The rows written are the ones inserted, in the ledger in the order sent,
  // one creation time no earlier than the one before.
  expect(written.map((row) => row.id)).toEqual(
    insertOrder.filter((id) => written.some((row) => row.id === id)),
  );
  const times = written.map((row) => row.createdAt.getTime());
  expect(times).toEqual([...times].sort((a, b) => a - b));
  const relations = timeRelations(before, left, call);
  // A refund's rows are dated by the call that wrote them: Prisma fills
  // `createdAt`/`updatedAt` in Core's process (schema `@default(now())`,
  // `@updatedAt`), so the application's clock, bound in the INSERT.
  for (const row of relations.rows)
    expect(row, row.row).toMatchObject({ during: "the call" });
  return plain(
    {
      outcome,
      statements: {
        transactions: sent.transactions,
        outsideTransactions: sent.outsideTransactions,
      },
      rows: left,
      times: relations,
      readers: await readAround(loaded, world, call),
    },
    world.labels,
  );
}

type Rows = Awaited<ReturnType<World["rows"]>>;

/** Where an instant lies against the call: before it, during it, or after it. */
function against(time: Date, call: { start: Date; end: Date }) {
  if (time < call.start) return "before the call";
  if (time > call.end) return "after the call";
  return "the call";
}

/**
 * The time relations of the rows a call wrote or changed, read raw, before
 * ids and times become names. `during` places each against the call (which
 * also places it after the charge, written before the call). Every row of
 * one Prisma create shares one instant on `origin/main`: a refund
 * transaction's `updatedAt` and its source bucket's `createdAt` equal its
 * `createdAt`, and a write-off's consumption is its transaction's instant.
 * Rows of different statements are only ordered (`observe`), never equal by
 * rule. An x402 failure row is dated by the database's trigger, at the
 * transaction's start (`now()`), and is only placed against the call.
 */
function timeRelations(
  before: Rows,
  after: Rows,
  call: { start: Date; end: Date },
) {
  const isNew = <T extends { id: string }>(old: T[], now: T[]) => {
    const known = new Set(old.map((row) => row.id));
    return now.filter((row) => !known.has(row.id));
  };
  const charges = before.transactions.filter((row) => row.amount < 0n);
  const latestCharge = Math.max(
    ...charges.map((row) => row.createdAt.getTime()),
  );
  const transactions = isNew(before.transactions, after.transactions);
  const buckets = isNew(before.buckets, after.buckets);
  const consumptions = isNew(before.consumptions, after.consumptions);
  const rows = [
    ...transactions.map((row) => ({
      row: `transaction ${row.id}`,
      during: against(row.createdAt, call),
      afterTheCharge: row.createdAt.getTime() > latestCharge,
      updatedAtIsCreatedAt: row.updatedAt.getTime() === row.createdAt.getTime(),
    })),
    ...buckets.map((row) => ({
      row: `bucket ${row.id}`,
      during: against(row.createdAt, call),
      atItsTransaction:
        row.createdAt.getTime() ===
        transactions
          .find((transaction) => transaction.id === row.sourceTransactionId)
          ?.createdAt.getTime(),
    })),
    ...consumptions.map((row) => ({
      row: `consumption ${row.id}`,
      during: against(row.createdAt, call),
      atItsTransaction:
        row.createdAt.getTime() ===
        transactions
          .find((transaction) => transaction.id === row.transactionId)
          ?.createdAt.getTime(),
    })),
    ...isNew(before.paymentActions, after.paymentActions).map((row) => ({
      row: `payment action ${row.id}`,
      during: against(row.createdAt, call),
    })),
    // The record's link, and a Cuso the write-off check touched.
    ...[...after.jobs, ...after.claims, ...after.payments, ...after.cusos]
      .filter(
        (row) =>
          row.updatedAt.getTime() !==
          [
            ...before.jobs,
            ...before.claims,
            ...before.payments,
            ...before.cusos,
          ]
            .find((old) => old.id === row.id)
            ?.updatedAt.getTime(),
      )
      .map((row) => ({
        row: `changed ${row.id}`,
        during: against(row.updatedAt, call),
      })),
  ];
  return { rows };
}

/**
 * What the history readers answer for each payer of the case: the page, the
 * count, the total and the CSV, within the call's window (`to` is exclusive,
 * so one millisecond past its end) and before it. On `origin/main` a refund
 * is inside the first and not in the second.
 */
async function readAround(
  loaded: Loaded,
  world: World,
  call: { start: Date; end: Date },
) {
  const windows = {
    "during the call": {
      from: call.start,
      to: new Date(call.end.getTime() + 1),
    },
    "before the call": { to: call.start },
  };
  const read = [];
  for (const payer of world.made.payers) {
    const scope: Parameters<Loaded["readers"]["count"]>[0] =
      payer.organizationId
        ? {
            scope: "workspace",
            userContext: {
              source: "context",
              userId: payer.userId,
              organizationId: payer.organizationId,
            },
            workspaceContext: {
              workspaceId: payer.workspaceId,
              userId: null,
              organizationId: payer.organizationId,
            },
          }
        : {
            scope: "owned",
            userContext: {
              source: "context",
              userId: payer.userId,
              organizationId: null,
            },
            workspaceContext: {
              workspaceId: payer.workspaceId,
              userId: payer.userId,
              organizationId: null,
            },
          };
    for (const [window, bounds] of Object.entries(windows)) {
      const params = { ...scope, ...bounds };
      const page = await loaded.readers.page(params, { take: 50 });
      // The recorded CSV used to log a warning here for Agent previews on split.
      read.push({
        payer: payer.organizationId ?? payer.userId,
        window,
        page: page.rows.map((row) => ({
          id: row.id,
          agentId: row.agentId,
          kind: row.kind,
          amount: row.amount,
          projectId: row.projectId,
          refundSource: row.refundSource,
          refundX402Kind: row.refundX402Kind,
        })),
        count: await loaded.readers.count(params),
        total: await loaded.readers.total(params),
        csvTotals: (await new Response(loaded.readers.csv(params)).text())
          .trim()
          .split("\r\n")
          .slice(-3),
      });
    }
  }
  return read;
}

/** Waits until a session waits for a lock the held refund's backend holds. */
async function someoneWaitsFor(heldPid: number) {
  const client = new Client({ connectionString: process.env.DATABASE_URL });
  await client.connect();
  try {
    for (let tries = 0; tries < 200; tries += 1) {
      const { rows } = await client.query(
        `SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = current_database() AND $1::int = ANY(pg_blocking_pids(pid))`,
        [heldPid],
      );
      if ((rows[0] as { n: number }).n > 0) return;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    throw new Error("The second refund never waited for the first");
  } finally {
    await client.end();
  }
}

/** The file's own copy of the migrated database: no other suite's rows. */
let database: Awaited<ReturnType<typeof copyPostgresTestDatabase>> | undefined;
beforeAll(async () => {
  if (!enabled) return;
  const source =
    process.env.POSTGRES_TEST_TEMPLATE_URL ?? process.env.DATABASE_URL;
  if (!source) throw new Error("The refund comparison needs PostgreSQL");
  database = await copyPostgresTestDatabase(source, "credit_refund_test");
}, SETUP_TIMEOUT);

afterAll(async () => {
  vi.unstubAllEnvs();
  await Promise.all(pools.map((pool) => pool.end()));
  await database?.drop();
}, SETUP_TIMEOUT);

/** The private copy's URL, for Core and for this file's own connections. */
function databaseEnv() {
  if (!database) throw new Error("No private database");
  return { DATABASE_URL: database.url, DATABASE_URL_UNPOOLED: database.url };
}

const CALLERS = [
  ["job", "a paid Job (Job sync)"],
  ["claim", "a Cardano Task payment claim"],
  ["x402", "a node-refused Task x402 payment"],
  ["seam", "a refund in its payer's transaction"],
] as const;

describe.runIf(enabled).each(["Mainnet", "Preprod"] as const)(
  "the credit refunds on a deployment with NETWORK=%s, Preprod off, as on origin/main (PostgreSQL)",
  (deploymentNetwork) => {
    let loaded: Loaded;
    const key = (name: string) =>
      `${LAYOUT}, NETWORK=${deploymentNetwork}: ${name}`;

    let setup: Promise<void> | undefined;
    beforeAll(() => {
      setup = (async () => {
        loaded = await load({ NETWORK: deploymentNetwork, ...databaseEnv() });
      })();
      return setup;
    }, SETUP_TIMEOUT);
    afterAll(() => setup?.catch(() => undefined), SETUP_TIMEOUT);

    async function withWorld(run: (world: World) => Promise<void>) {
      const controls = await controlRows();
      const world = createWorld(loaded);
      try {
        await run(world);
      } finally {
        await world.remove();
      }
      // On the recorded base, CSV reads that looked up their rows' Agents on
      // the split layout used the default client, which has no Agent table.
      // Each logged one warning, declared at the end of the case. The scoped
      // reader looks up those same Agents on Mainnet on both layouts.
      expectCoreLog(
        "warn",
        "Failed to load agent previews for history feed",
        0,
      );
      // Removed by the ids it made: every other credit row is as it was.
      expect(await controlRows()).toEqual(controls);
    }

    function refundOf(kind: Kind, recordId: string) {
      const { callers } = loaded;
      if (kind === "job") return () => callers.job(recordId);
      if (kind === "claim") return () => callers.claim(recordId);
      if (kind === "seam") return () => callers.seam(recordId);
      return () => callers.x402Refusal(recordId);
    }

    describe.each(CALLERS)("%s: %s", (kind, caller) => {
      const name = (what: string) => key(`${caller}, ${what}`);
      /**
       * As recorded; and on the split layout the seam answers and leaves
       * the rows today's layout does, its statements aside.
       */
      const expectCase = (caseKey: string, observed: unknown) => {
        // The split Job baseline stopped on shared.Job. The working public
        // result is the reference for the scoped Job refund.
        if (!(kind === "job" && onSplitLayout)) {
          base.expectAsOnBase(caseKey, observed);
        }
        if (onSplitLayout && (kind === "seam" || kind === "job")) {
          expectRecordedParity(
            sameOnBothLayouts(observed),
            sameOnBothLayouts(recordedOnToday(caseKey)),
            { caseName: caseKey },
          );
        }
      };

      it(
        "gives a personal charge back to the pool",
        () =>
          withWorld(async (world) => {
            const payer = await world.person("person");
            const chargeId = await world.charge("person", payer, [
              { bucket: "soon of person", cents: CREDIT },
              { bucket: "later of person", cents: CREDIT },
            ]);
            const id = await world.record(kind, "record", payer, chargeId);
            expectCase(
              name("a personal charge"),
              await observe(loaded, world, refundOf(kind, id)),
            );
          }),
        CASE_TIMEOUT,
      );

      it(
        "gives back a charge whose buckets have expired since, in a bucket that does not expire",
        () =>
          withWorld(async (world) => {
            const payer = await world.person("person");
            const chargeId = await world.charge("person", payer, [
              { bucket: "soon of person", cents: CREDIT },
              { bucket: "later of person", cents: CREDIT / 2n },
            ]);
            const id = await world.record(kind, "record", payer, chargeId);
            await world.expire(payer);
            expectCase(
              name("after the buckets expired"),
              await observe(loaded, world, refundOf(kind, id)),
            );
          }),
        CASE_TIMEOUT,
      );

      for (const cuso of ["live", "archived", "none"] as const) {
        it(
          `splits an Organization charge between its Project (${cuso} Cuso) and the pool`,
          () =>
            withWorld(async (world) => {
              const payer = await world.organization("Organization", cuso);
              // The Project's credits first, then the pool, as a spend chooses.
              const chargeId = await world.charge("Organization", payer, [
                { bucket: "Project of Organization", cents: CREDIT / 2n },
                { bucket: "pool of Organization", cents: CREDIT },
              ]);
              const id = await world.record(kind, "record", payer, chargeId);
              expectCase(
                name(`an Organization charge, Project and pool, ${cuso} Cuso`),
                await observe(loaded, world, refundOf(kind, id)),
              );
            }),
          CASE_TIMEOUT,
        );
      }

      it(
        "refunds once when asked twice",
        () =>
          withWorld(async (world) => {
            const payer = await world.organization("Organization", "live");
            const chargeId = await world.charge("Organization", payer, [
              { bucket: "Project of Organization", cents: CREDIT / 2n },
              { bucket: "pool of Organization", cents: CREDIT },
            ]);
            const id = await world.record(kind, "record", payer, chargeId);
            const first = await observe(loaded, world, refundOf(kind, id));
            const second = await observe(loaded, world, refundOf(kind, id));
            expectCase(name("asked twice, first"), first);
            expectCase(name("asked twice, second"), second);
          }),
        CASE_TIMEOUT,
      );

      it(
        "refunds once when asked twice at once",
        () =>
          withWorld(async (world) => {
            const payer = await world.organization("Organization", "live");
            const chargeId = await world.charge("Organization", payer, [
              { bucket: "Project of Organization", cents: CREDIT / 2n },
              { bucket: "pool of Organization", cents: CREDIT },
            ]);
            const id = await world.record(kind, "record", payer, chargeId);
            let reached = (_pid: number) => {};
            let release = () => {};
            const atHold = new Promise<number>((resolve) => {
              reached = resolve;
            });
            outside.hold = {
              reached,
              release: new Promise<void>((resolve) => {
                release = resolve;
              }),
            };
            const refund = refundOf(kind, id);
            const observed = await observe(loaded, world, async () => {
              // The first holds its rows, uncommitted; the second starts
              // and waits for them; then the first commits.
              const first = refund().then(
                (answer) => ({ answer }),
                (error: unknown) => ({ threw: failure(error) }),
              );
              const heldPid = await Promise.race([
                atHold,
                first.then(() => null),
              ]);
              if (heldPid === null) {
                // Stopped before its rows: nothing to wait for.
                outside.hold = undefined;
                const second = await refund().then(
                  (answer) => ({ answer }),
                  (error: unknown) => ({ threw: failure(error) }),
                );
                return { first: await first, second };
              }
              const second = refund().then(
                (answer) => ({ answer }),
                (error: unknown) => ({ threw: failure(error) }),
              );
              await someoneWaitsFor(heldPid);
              release();
              return { first: await first, second: await second };
            });
            expectCase(name("asked twice at once"), observed);
          }),
        CASE_TIMEOUT,
      );

      it(
        "gives an Organization pool charge with no member back, except through x402",
        () =>
          withWorld(async (world) => {
            const payer = await world.organization("Organization", "none");
            const chargeId = await world.charge(
              "Organization",
              payer,
              [{ bucket: "pool of Organization", cents: CREDIT }],
              { userId: null },
            );
            const id = await world.record(kind, "record", payer, chargeId);
            // The x402 action audit needs a charged user, so it still refuses.
            if (kind === "x402") {
              expectCase(
                name("a pool charge with no member"),
                await observe(loaded, world, refundOf(kind, id)),
              );
              return;
            }
            const before = await world.rows();
            const known = new Set(before.transactions.map((row) => row.id));
            await refundOf(kind, id)();
            const { transactions } = await world.rows();
            expect(
              transactions.filter((row) => !known.has(row.id)),
            ).toMatchObject([
              {
                amount: CREDIT,
                userId: null,
                organizationId: payer.organizationId,
              },
            ]);
          }),
        CASE_TIMEOUT,
      );

      it(
        "answers a charge of zero as it does",
        () =>
          withWorld(async (world) => {
            const payer = await world.person("person");
            const chargeId = await world.charge("person", payer, []);
            const id = await world.record(kind, "record", payer, chargeId);
            expectCase(
              name("a charge of zero"),
              await observe(loaded, world, refundOf(kind, id)),
            );
          }),
        CASE_TIMEOUT,
      );
    });

    describe.each([
      [
        "x402Refund",
        "VERIFIED",
        "an operator's goodwill refund of a Task x402 payment",
      ],
      [
        "x402Resolve",
        "PENDING",
        "an operator's resolve of a pending Task x402 payment",
      ],
    ] as const)("%s: %s", (lever, status, caller) => {
      it.each([undefined, "mainnet", "preprod"])(
        "settles the Mainnet payment with Preprod off and Network header %s",
        (header) =>
          withWorld(async (world) => {
            const payer = await world.person("operator");
            const admin = await loaded.prisma.user.update({
              where: { id: payer.userId },
              data: { role: "admin" },
              select: { email: true },
            });
            const app = loaded.fixture.createCoreApp();
            const cookie = await loaded.fixture.signIn(app, admin.email);
            const charge = await world.charge("payment", payer, [
              { bucket: "soon of operator", cents: CREDIT },
            ]);
            const id = await world.record(
              "x402",
              "payment",
              payer,
              charge,
              status,
            );
            const refund = lever === "x402Refund";
            const response = await app.request(
              `${loaded.fixture.ORIGIN}/v1/admin/task-x402-payments/${id}/${refund ? "refund" : "resolve"}`,
              {
                method: "POST",
                headers: {
                  cookie,
                  origin: loaded.fixture.ORIGIN,
                  "content-type": "application/json",
                  ...(header && { "X-Sokosumi-Network": header }),
                },
                body: JSON.stringify({
                  reason: refund ? "support_adjustment" : "node_unreachable",
                }),
              },
            );
            expect(response.status).toBe(200);
            const db = loaded.createNetworkScope("mainnet").networkDb;
            expect(
              await db.taskX402PaymentAction.count({
                where: { paymentId: id },
              }),
            ).toBe(1);
            expect(
              await db.taskX402Payment.count({
                where: {
                  id,
                  status: "REFUNDED",
                  refundTransactionId: { not: null },
                },
              }),
            ).toBe(1);
          }),
        CASE_TIMEOUT,
      );

      it(
        "rolls back the refund when its action cannot be written",
        () =>
          withWorld(async (world) => {
            const payer = await world.person("action payer");
            const charge = await world.charge("payment", payer, [
              { bucket: "soon of action payer", cents: CREDIT },
            ]);
            const id = await world.record(
              "x402",
              "payment",
              payer,
              charge,
              status,
            );
            const before = await world.rows();
            const client = new Client({
              connectionString: process.env.DATABASE_URL,
            });
            await client.connect();
            const schema = testSchemaNames().DATABASE_SCHEMA_MAINNET;
            const table = `"${schema}".task_x402_payment_action`;
            try {
              await client.query(`CREATE FUNCTION "${schema}".test_refuse_payment_action() RETURNS trigger
            LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'fixture action write refused'; END $$`);
              await client.query(`CREATE TRIGGER test_refuse_action BEFORE INSERT ON ${table}
            FOR EACH ROW EXECUTE FUNCTION "${schema}".test_refuse_payment_action()`);
              expect(
                await loaded.callers[lever](id, payer.userId).then(
                  () => false,
                  () => true,
                ),
              ).toBe(true);
              const after = await world.rows();
              expect(after.payments[0]?.status).toBe(status);
              expect(after.payments[0]?.refundTransactionId == null).toBe(true);
              expect(after.transactions.length).toBe(
                before.transactions.length,
              );
              expect(after.buckets.length).toBe(before.buckets.length);
              expect(after.paymentActions.length).toBe(0);
            } finally {
              try {
                await client.query(
                  `DROP TRIGGER IF EXISTS test_refuse_action ON ${table}`,
                );
                await client.query(
                  `DROP FUNCTION IF EXISTS "${schema}".test_refuse_payment_action()`,
                );
              } finally {
                await client.end();
              }
            }
            const retry = await loaded.callers[lever](id, payer.userId);
            expect(retry.status).toBe(
              lever === "x402Refund" ? "refunded" : "resolved",
            );
            const afterRetry = await world.rows();
            expect(afterRetry.paymentActions.length).toBe(1);
            expect(Boolean(afterRetry.payments[0]?.refundTransactionId)).toBe(
              true,
            );
          }),
        CASE_TIMEOUT,
      );

      it(
        "restores the charged credits on Mainnet once",
        () =>
          withWorld(async (world) => {
            const payer = await world.person("refund owner");
            const charge = await world.charge("payment", payer, [
              { bucket: "soon of refund owner", cents: CREDIT },
              { bucket: "later of refund owner", cents: CREDIT },
            ]);
            const id = await world.record(
              "x402",
              "payment",
              payer,
              charge,
              status,
            );
            const before = await world.rows();
            const invoke = () => loaded.callers[lever](id, payer.userId);
            expect((await invoke()).status).toBe(
              lever === "x402Refund" ? "refunded" : "resolved",
            );
            expect((await invoke()).status).toBe(
              lever === "x402Refund" ? "already_refunded" : "already_resolved",
            );
            const after = await world.rows();
            const newBuckets = after.buckets.filter(
              (bucket) => !before.buckets.some(({ id }) => id === bucket.id),
            );
            expect(
              newBuckets.reduce(
                (total, bucket) => total + bucket.amount,
                0n,
              ) ===
                2n * CREDIT,
            ).toBe(true);
            expect(Boolean(after.payments[0]?.refundTransactionId)).toBe(true);
            expect(
              after.paymentActions.filter((action) => action.paymentId === id)
                .length,
            ).toBe(1);
            if (onSplitLayout) {
              const client = new Client({
                connectionString: process.env.DATABASE_URL,
              });
              await client.connect();
              try {
                const schema = testSchemaNames().DATABASE_SCHEMA_PREPROD;
                const { rows } = await client.query<{ untouched: boolean }>(
                  `SELECT
                  NOT EXISTS (SELECT 1 FROM "${schema}".credit_bucket WHERE "userId"=$1)
                  AND NOT EXISTS (SELECT 1 FROM "${schema}".task_x402_payment_action WHERE "paymentId"=$2) AS untouched`,
                  [payer.userId, id],
                );
                expect(rows[0]?.untouched).toBe(true);
              } finally {
                await client.end();
              }
            }
          }),
        CASE_TIMEOUT,
      );

      it(
        "splits an Organization charge between its Project and the pool, and refunds once when asked twice",
        () =>
          withWorld(async (world) => {
            const payer = await world.organization("Organization", "archived");
            const chargeId = await world.charge("Organization", payer, [
              { bucket: "Project of Organization", cents: CREDIT / 2n },
              { bucket: "pool of Organization", cents: CREDIT },
            ]);
            const id = await world.record(
              "x402",
              "record",
              payer,
              chargeId,
              status,
            );
            const act = () => loaded.callers[lever](id, payer.userId);
            const first = await observe(loaded, world, act);
            const second = await observe(loaded, world, act);
            base.expectAsOnBase(key(`${caller}, first`), first);
            base.expectAsOnBase(key(`${caller}, asked again`), second);
          }),
        CASE_TIMEOUT,
      );
    });
  },
);

/** Cents left in one Project's buckets: granted, refunded, minus every consumption. */
function projectCentsLeft(rows: Rows, projectId: string): bigint {
  const ids = new Set(
    rows.buckets
      .filter((bucket) => bucket.projectId === projectId)
      .map((bucket) => bucket.id),
  );
  const granted = rows.buckets
    .filter((bucket) => ids.has(bucket.id))
    .reduce((sum, bucket) => sum + bucket.amount, 0n);
  const used = rows.consumptions
    .filter((consumption) => ids.has(consumption.bucketId))
    .reduce((sum, consumption) => sum + consumption.amount, 0n);
  return granted - used;
}

/**
 * The statement a session runs while PostgreSQL reports it waiting for the
 * held backend: the write that serializes the two. Within 3 s, or the race
 * has no waiter.
 */
async function waiterOn(heldPid: number): Promise<string> {
  const client = new Client({ connectionString: process.env.DATABASE_URL });
  await client.connect();
  try {
    for (let tries = 0; tries < 120; tries += 1) {
      const { rows: blocked } = await client.query<{ pid: number }>(
        `SELECT pid FROM pg_stat_activity WHERE datname = current_database() AND $1::int = ANY(pg_blocking_pids(pid))`,
        [heldPid],
      );
      const [waiter] = blocked;
      if (waiter) {
        // Read `query` in a new snapshot after `pg_blocking_pids` observed the
        // block, so a single `pg_stat_activity` scan cannot pair the live lock
        // wait with the previous statement.
        const { rows } = await client.query<{ query: string }>(
          `SELECT query FROM pg_stat_activity WHERE pid = $1::int AND state = 'active' AND wait_event_type = 'Lock' AND $2::int = ANY(pg_blocking_pids(pid))`,
          [waiter.pid, heldPid],
        );
        const [row] = rows;
        if (row) return row.query.replace(/\s+/g, " ").slice(0, 60);
      }
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    throw new Error("Nobody waited for the held transaction");
  } finally {
    await client.end();
  }
}

/**
 * An answer or a failure; an expired transaction's message without the
 * milliseconds it ran, which vary by run (its deadline is the case's point).
 */
const settle = (work: Promise<unknown>) =>
  work.then(
    (answer) => ({ answer }),
    (error: unknown) => {
      const threw = failure(error);
      return {
        threw: {
          ...threw,
          message:
            typeof threw.message === "string"
              ? threw.message.replace(
                  /however \d+ ms passed/,
                  "however more than 5000 ms passed",
                )
              : threw.message,
        },
      };
    },
  );

const ENDS = [
  ["archive", "a Cuso's archive"],
  ["leaveCmo", "a version change off CMO"],
] as const;
const ORDERS = ["the refund first", "the end first"] as const;
const HOLDS = [
  ["a short hold", 250],
  // Past the 5 s every transaction here may run: the holder's own deadline ends it.
  ["a 6.25 s hold", 6_250],
] as const;
/**
 * Opt-in, as the hire's lock case (`job-hire-network.postgres.test.ts`):
 * while a Serializable holder waits past its 5 s deadline, PostgreSQL keeps
 * the predicate locks of every Serializable transaction the other workers
 * commit (the lock table is the cluster's), and files that write 1,000 rows
 * that way beside it run out of shared memory (53200). Run them on their own:
 * RUN_HIRE_LOCK_HOLD=true with the command above.
 */
const runsHold = (holdMs: number) =>
  holdMs < 5_000 || process.env.RUN_HIRE_LOCK_HOLD === "true";

describe.runIf(enabled)(
  "the refund's Cuso check against a Cuso's end, on a deployment with NETWORK=Mainnet (PostgreSQL)",
  () => {
    let loaded: Loaded;
    let setup: Promise<void> | undefined;
    beforeAll(() => {
      setup = (async () => {
        loaded = await load({ NETWORK: "Mainnet", ...databaseEnv() });
      })();
      return setup;
    }, SETUP_TIMEOUT);
    afterAll(() => setup?.catch(() => undefined), SETUP_TIMEOUT);

    async function withWorld(run: (world: World) => Promise<void>) {
      const controls = await controlRows();
      const world = createWorld(loaded);
      try {
        await run(world);
      } finally {
        await world.remove();
      }
      expect(await controlRows()).toEqual(controls);
    }

    /**
     * The first holds the Cuso's row, uncommitted, after its writes; the
     * second starts and PostgreSQL reports it waiting for that backend; the
     * hold runs from then; then the first goes on to its commit.
     */
    async function race(
      order: (typeof ORDERS)[number],
      end: (typeof ENDS)[number][0],
      sokoBotId: string,
      chargeId: string,
      holdMs: number,
      owner: { userId: string; workspaceId: string },
    ) {
      const { callers } = loaded;
      let reached = (_pid: number) => {};
      let release = () => {};
      const atHold = new Promise<number>((resolve) => {
        reached = resolve;
      });
      const released = new Promise<void>((resolve) => {
        release = resolve;
      });
      const ending = (pause?: Parameters<typeof callers.leaveCmo>[1]) =>
        end === "archive"
          ? callers.archive(sokoBotId, owner, pause)
          : callers.leaveCmo(sokoBotId, pause);
      let first: Promise<unknown>;
      if (order === "the refund first") {
        outside.hold = { reached, release: released };
        first = settle(callers.seam(chargeId));
      } else {
        let paused = false;
        first = settle(
          ending(async (tx) => {
            // A retry of the end runs on without the hold.
            if (paused) return;
            paused = true;
            const [backend] =
              await tx.$queryRawUnsafe<{ pid: number }[]>(HELD_BACKEND_SQL);
            reached(backend?.pid ?? -1);
            await released;
          }),
        );
      }
      const heldPid = await Promise.race([atHold, first.then(() => null)]);
      if (heldPid === null) {
        outside.hold = undefined;
        throw new Error(
          `The first stopped before its hold: ${JSON.stringify(await first)}`,
        );
      }
      // The second opens a second later, so its own 5 s deadline falls well
      // after the holder's: which of the two a long hold ends is not left to
      // a few milliseconds.
      // A short hold ends well before either deadline and needs no gap: the
      // second opens at once, so the holder pins the predicate locks of
      // other workers' Serializable transactions (see `runsHold`) for less.
      if (holdMs > 5_000) {
        await new Promise((resolve) => setTimeout(resolve, 1_000));
      }
      let secondDoneAt = 0;
      const second = settle(
        order === "the refund first" ? ending() : callers.seam(chargeId),
      ).finally(() => {
        secondDoneAt = Date.now();
      });
      const waiter = await waiterOn(heldPid);
      const waiting = Date.now();
      await new Promise((resolve) => setTimeout(resolve, holdMs));
      release();
      const answers = { first: await first, second: await second };
      return {
        ...answers,
        waiter,
        // The waiter went on only once the holder let go: at its release, or
        // at the holder's own deadline before it.
        waiterWentOnDuringTheHold: secondDoneAt - waiting < holdMs,
      };
    }

    describe.each(ENDS)("%s: %s", (end, what) => {
      for (const order of ORDERS) {
        for (const [hold, holdMs] of HOLDS) {
          it.runIf(runsHold(holdMs))(
            `${order}, ${hold}: no refunded Project credit outlives the Cuso`,
            () =>
              withWorld(async (world) => {
                const payer = await world.organization("Organization", "live");
                // The whole Project bucket and one pool credit: before the
                // refund the Project has nothing left to write off.
                const chargeId = await world.charge("Organization", payer, [
                  { bucket: "Project of Organization", cents: CREDIT },
                  { bucket: "pool of Organization", cents: CREDIT },
                ]);
                await world.record("seam", "record", payer, chargeId);
                const [sokoBotId] = world.made.sokoBotIds;
                if (!sokoBotId) throw new Error("No Cuso");
                // Only an owner of the Organization may archive its Cuso.
                await loaded.prisma.member.updateMany({
                  where: {
                    userId: payer.userId,
                    organizationId: payer.organizationId ?? "",
                  },
                  data: { role: "owner" },
                });
                if (order === "the end first" && holdMs > 5_000) {
                  expectCoreLog(
                    "warn",
                    "Serializable database transaction expired",
                  );
                }
                const observed = await observe(loaded, world, () =>
                  race(order, end, sokoBotId, chargeId, holdMs, payer),
                );
                // The race ran: a waiter on the held row, both parties settled.
                expect(observed).not.toHaveProperty("outcome.threw");
                base.expectAsOnBase(
                  `${LAYOUT}, NETWORK=Mainnet: the refund against ${what}, ${order}, ${hold}`,
                  observed,
                );
                const rows = await world.rows();
                const [bot] = await loaded.prisma.sokoBot.findMany({
                  where: { id: sokoBotId },
                  select: { archivedAt: true, versionId: true },
                });
                const ended =
                  bot?.archivedAt != null ||
                  bot?.versionId !== loaded.cusoVersionId;
                if (ended) {
                  expect(projectCentsLeft(rows, payer.projectId)).toBe(0n);
                }
              }),
            CASE_TIMEOUT,
          );
        }
      }
    });

    it(
      "touches exactly the rows LIVE_CUSO_WHERE selects, and writes off a Project it matched none in",
      () =>
        withWorld(async (world) => {
          const { prisma } = loaded;
          const payer = await world.organization("Matrix", "none");
          const owner = { organizationId: payer.organizationId ?? "" };
          // Two live Cusos in one Project: the Project index is not unique.
          const kinds = [
            "live Cuso",
            "two live Cusos",
            "archived Cuso",
            "deleted Cuso",
            "bot of another version",
            "no bot",
          ] as const;
          const projects = new Map<string, string>();
          for (const kind of kinds) {
            const projectId = await world.project(payer.workspaceId, kind);
            projects.set(kind, projectId);
            await world.grant(`Project ${kind}`, owner, CREDIT, { projectId });
            if (kind === "no bot") continue;
            for (let n = kind === "two live Cusos" ? 2 : 1; n > 0; n -= 1) {
              const bot = await prisma.sokoBot.create({
                data: {
                  workspaceId: payer.workspaceId,
                  projectId,
                  userId: null,
                  createdByUserId: payer.userId,
                  versionId:
                    kind === "bot of another version"
                      ? "v34"
                      : loaded.cusoVersionId,
                  name: kind,
                  ...(kind === "archived Cuso" && { archivedAt: new Date() }),
                  ...(kind === "deleted Cuso" && { deletedAt: new Date() }),
                },
                select: { id: true },
              });
              world.made.sokoBotIds.push(bot.id);
            }
          }
          // Bots no Project's check may touch: a person's, the workspace's
          // (no Project), on CMO's version. The owner CHECK allows no row
          // with both a person and a Project, so `"userId" IS NULL` decides
          // nothing a valid row can hold.
          for (const as of ["person", "workspace"] as const) {
            const bot = await prisma.sokoBot.create({
              data: {
                workspaceId: payer.workspaceId,
                projectId: null,
                userId: as === "person" ? payer.userId : null,
                createdByUserId: payer.userId,
                versionId: loaded.cusoVersionId,
                name: `${as}'s bot`,
              },
              select: { id: true },
            });
            world.made.sokoBotIds.push(bot.id);
          }
          const old = new Date("2000-01-01T00:00:00.000Z");
          const seen = [];
          for (const [kind, projectId] of [
            ...projects,
            ["the Organization's Project, no bot", payer.projectId] as const,
          ]) {
            await prisma.sokoBot.updateMany({
              where: { id: { in: world.made.sokoBotIds } },
              data: { updatedAt: old },
            });
            const selected = await prisma.sokoBot.findMany({
              where: { ...loaded.LIVE_CUSO_WHERE, projectId },
              select: { id: true },
            });
            await loaded.payerTransaction((tx) =>
              loaded.writeOffUnlessLiveCuso(projectId, tx),
            );
            const touched = await prisma.sokoBot.findMany({
              where: {
                id: { in: world.made.sokoBotIds },
                updatedAt: { not: old },
              },
              select: { id: true },
            });
            const left = projectCentsLeft(await world.rows(), projectId);
            seen.push({ kind, touched: touched.length, left: left.toString() });
            expect(touched.map((row) => row.id).sort(), kind).toEqual(
              selected.map((row) => row.id).sort(),
            );
            // A Project whose Cuso lives keeps its credit; any other is written off.
            expect(left, kind).toBe(selected.length > 0 ? CREDIT : 0n);
          }
          expect(seen.map(({ kind, touched }) => [kind, touched])).toEqual([
            ["live Cuso", 1],
            ["two live Cusos", 2],
            ["archived Cuso", 0],
            ["deleted Cuso", 0],
            ["bot of another version", 0],
            ["no bot", 0],
            ["the Organization's Project, no bot", 0],
          ]);
        }),
      CASE_TIMEOUT,
    );

    // Both generators are monotonic within a millisecond; 50 repeats leave margin.
    const ORDER_REPEATS = 50;

    it(
      `orders a refund before the write-off that drains it when both share a millisecond, ${ORDER_REPEATS} times`,
      () =>
        withWorld(async (world) => {
          const payer = await world.organization("Order", "none");
          const { organizationId } = payer;
          if (!organizationId) throw new Error("No Organization");
          // A Project with no credits and no Cuso: each refund's write-off
          // drains exactly the bucket that refund made.
          const projectId = await world.project(payer.workspaceId, "Order");
          const refundIds: string[] = [];
          // One millisecond for every row, after the fixture's own grants:
          // their order is their ids' alone.
          const at = new Date(Date.now() + 1_000);
          vi.useFakeTimers({ toFake: ["Date"], now: at });
          try {
            for (let n = 0; n < ORDER_REPEATS; n += 1) {
              refundIds.push(
                await loaded.payerTransaction((tx) =>
                  loaded.createCompensatingRefund(tx, {
                    amount: CREDIT,
                    actorUserId: payer.userId,
                    organizationId,
                    referenceId: `order:${n}`,
                    consumptions: [{ amount: CREDIT, bucket: { projectId } }],
                  }),
                ),
              );
            }
          } finally {
            vi.useRealTimers();
          }
          // The ledger's order, `(createdAt, id)`: each refund, then its write-off.
          const rows = await loaded
            .createNetworkScope("mainnet")
            .networkDb.transaction.findMany({
              where: { organizationId, createdAt: at },
              orderBy: [{ createdAt: "asc" }, { id: "asc" }],
              select: { id: true, amount: true },
            });
          expect(rows).toHaveLength(ORDER_REPEATS * 2);
          expect(
            rows.filter((_, i) => i % 2 === 0).map((row) => row.id),
          ).toEqual(refundIds);
          expect(rows.map((row) => row.amount)).toEqual(
            rows.map((_, i) => (i % 2 === 0 ? CREDIT : -CREDIT)),
          );
          // The refund buckets, nested in their Transactions' writes: in the
          // same millisecond their ids too sort in write order.
          const buckets = await loaded
            .createNetworkScope("mainnet")
            .networkDb.creditBucket.findMany({
              where: { organizationId, createdAt: at },
              orderBy: [{ createdAt: "asc" }, { id: "asc" }],
              select: {
                id: true,
                referenceId: true,
                sourceTransactionId: true,
              },
            });
          expect(
            buckets.map(({ referenceId, sourceTransactionId }) => ({
              referenceId,
              sourceTransactionId,
            })),
          ).toEqual(
            refundIds.map((id, n) => ({
              referenceId: `order:${n}`,
              sourceTransactionId: id,
            })),
          );
          // Each bucket's id lies between its refund's and its write-off's:
          // all three come from the one generator, in write order.
          const position = new Map(rows.map((row, i) => [row.id, i]));
          const misplaced = buckets.flatMap((bucket) => {
            const i = position.get(bucket.sourceTransactionId ?? "") ?? -1;
            const refund = rows[i]?.id ?? "";
            const writeOff = rows[i + 1]?.id ?? "";
            return refund < bucket.id && bucket.id < writeOff
              ? []
              : [{ refund, bucket: bucket.id, writeOff }];
          });
          expect(misplaced).toEqual([]);
          // Credit History, newest first: the last write-off above its refund.
          const page = await loaded.readers.page(
            {
              scope: "workspace",
              userContext: {
                source: "context",
                userId: payer.userId,
                organizationId,
              },
              workspaceContext: {
                workspaceId: payer.workspaceId,
                userId: null,
                organizationId,
              },
              from: at,
              to: new Date(at.getTime() + 1),
            },
            { take: 2 },
          );
          expect(page.rows.map((row) => [row.id, row.amount])).toEqual([
            [rows[ORDER_REPEATS * 2 - 1]?.id, -CREDIT],
            [rows[ORDER_REPEATS * 2 - 2]?.id, CREDIT],
          ]);
        }),
      CASE_TIMEOUT,
    );

    it(
      "fails a Cuso check on a stale Serializable snapshot as a conflict the retry wrapper recognizes, and commits on the retry",
      () =>
        withWorld(async (world) => {
          const { prisma } = loaded;
          const payer = await world.organization("Retry", "live");
          const [sokoBotId] = world.made.sokoBotIds;
          if (!sokoBotId) throw new Error("No Cuso");
          const failures: unknown[] = [];
          let attempts = 0;
          // The post-ending write-off's wrapper and message
          // (`revokeSubscriptionsLeftByEnding`): the one retry around the check.
          await loaded.serializableTransaction(async (tx) => {
            attempts += 1;
            // The snapshot is taken here; another session then writes Cuso's row.
            await tx.$queryRawUnsafe("SELECT 1");
            if (attempts === 1) {
              await prisma.sokoBot.update({
                where: { id: sokoBotId },
                data: { updatedAt: new Date() },
              });
            }
            try {
              await loaded.writeOffUnlessLiveCuso(payer.projectId, tx);
            } catch (error) {
              failures.push(error);
              throw error;
            }
          }, "The write-off raced another write to the same credits");
          expect(attempts).toBe(2);
          expect(failures).toHaveLength(1);
          const [stale] = failures;
          // Raw SQL on the split layout: Prisma's P2010 with SQLSTATE 40001,
          // where the model call on today's layout answers P2034.
          expect(failure(stale)).toMatchObject(
            onSplitLayout
              ? { code: "P2010", message: expect.stringContaining("40001") }
              : { code: "P2034" },
          );
          expect(loaded.isPrismaTransactionConflict(stale)).toBe(true);
          // Transient for Sentry on both layouts: P2034 always, and the split
          // layout's raw P2010 whose driver SQLSTATE is 40001.
          expect(loaded.isTransientPrismaError(stale)).toBe(true);
          // The retry saw the Cuso live: the Project keeps its credit.
          expect(projectCentsLeft(await world.rows(), payer.projectId)).toBe(
            CREDIT,
          );
        }),
      CASE_TIMEOUT,
    );

    it.runIf(onSplitLayout)(
      "fails the victim of a real deadlock with the driver's SQLSTATE 40P01, which the Sentry classifier takes as transient",
      () =>
        withWorld(async (world) => {
          const { prisma } = loaded;
          await world.organization("Deadlock A", "live");
          await world.organization("Deadlock B", "live");
          const [rowA, rowB] = world.made.sokoBotIds;
          if (!rowA || !rowB) throw new Error("No two Cusos");
          const { DATABASE_SCHEMA_SHARED: shared } = testSchemaNames();
          const touch = (
            tx: import("@sokosumi/database").Prisma.TransactionClient,
            id: string,
          ) =>
            tx.$executeRawUnsafe(
              `UPDATE "${shared}"."soko_bot" SET "updatedAt" = now() WHERE id = $1`,
              id,
            );
          // Both hold their first row before either asks for the other's, so
          // the two waits close a cycle. The short timeout makes PostgreSQL
          // look for it at once; nothing is held longer than that.
          let locked = 0;
          let bothLocked = () => {};
          const barrier = new Promise<void>((resolve) => {
            bothLocked = resolve;
          });
          const crossing = (first: string, second: string) =>
            prisma.$transaction(async (tx) => {
              await tx.$executeRawUnsafe("SET LOCAL deadlock_timeout = '50ms'");
              await touch(tx, first);
              if (++locked === 2) bothLocked();
              await barrier;
              await touch(tx, second);
            });
          const outcomes = await Promise.allSettled([
            crossing(rowA, rowB),
            crossing(rowB, rowA),
          ]);
          const victims = outcomes.flatMap((outcome) =>
            outcome.status === "rejected" ? [outcome.reason] : [],
          );
          // One transaction ended the cycle, the other committed.
          expect(victims.map(failure)).toHaveLength(1);
          const [victim] = victims;
          expect(failure(victim)).toMatchObject({ code: "P2010" });
          expect(
            (
              victim as {
                meta?: {
                  driverAdapterError?: { cause?: { originalCode?: string } };
                };
              }
            ).meta?.driverAdapterError?.cause?.originalCode,
          ).toBe("40P01");
          expect(loaded.isTransientPrismaError(victim)).toBe(true);
        }),
      CASE_TIMEOUT,
    );
  },
);

it.runIf(enabled && onSplitLayout)(
  "rejects a failed Mainnet statement on a missing table",
  async () => {
    const entry = { text: 'SELECT id FROM "shared"."task_x402_payment"' };
    await expect(inspectParityStatements([entry])).rejects.toThrow(
      "Cannot classify statement",
    );
  },
);
