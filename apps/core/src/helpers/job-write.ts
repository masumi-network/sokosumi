import {
  AgentJobStatus,
  type Job,
  JobType,
  type Prisma,
  type Transaction,
} from "@sokosumi/database";
import type { CreditBucketProjectOption } from "@sokosumi/database/helpers";
import { InsufficientBalanceError } from "@sokosumi/database/repositories";
import { netType } from "@sokosumi/database/sql-tables";
import {
  type JobWithListSummaryRelations,
  jobListSummaryInclude,
} from "@sokosumi/database/types/job";
import type {
  InputSchemaSchemaType,
  InputSchemaType,
  StartFreeJobResponseSchemaType,
  StartPaidJobResponseSchemaType,
} from "@sokosumi/masumi/schemas";
import { CORE_API_ERROR_KINDS } from "@sokosumi/utils";
import { v7 as uuidv7 } from "uuid";
import { normalizeMasumiTimestampToMs } from "@/helpers/coworker-credit-safety";
import type { CoworkerSpendGuardContext } from "@/helpers/coworker-spend-guard";
import { loadJobSharedRelations } from "@/helpers/job";
import { creatorFields, type WorkCreator } from "@/helpers/work-creator";
import { getBalance } from "@/lib/credits/balance";
import { chargesCredits } from "@/lib/credits/policy";
import { spend } from "@/lib/credits/spend";
import type { NetworkScope, SharedDb } from "@/lib/db/network-scope";
import type { AgentCost } from "./agent-cost";
import {
  badRequest,
  conflict,
  internalServerError,
  unprocessableEntity,
} from "./error";
import { networkStamp } from "./preprod-control";

function masumiTimestampToDate(value: number | string | bigint | Date): Date {
  if (value instanceof Date) return value;
  if (typeof value === "number" && Number.isInteger(value) && value > 0) {
    return new Date(Number(normalizeMasumiTimestampToMs(value)));
  }
  if (typeof value === "bigint") {
    return new Date(
      Number(value > 0n ? normalizeMasumiTimestampToMs(value) : value),
    );
  }
  if (typeof value === "string" && /^\d+$/.test(value)) {
    return new Date(Number(normalizeMasumiTimestampToMs(value)));
  }
  return new Date(value);
}

/**
 * Validates that user or organization has sufficient credit balance.
 * `projectId` is the Project the charge will carry: its Project credits
 * count, then the pool. None sees only the pool (ADR 0067).
 */
export async function validateCreditBalance(
  scope: NetworkScope,
  userId: string | null,
  organizationId: string | null,
  costCents: bigint,
  tx: Prisma.TransactionClient,
  options: CreditBucketProjectOption = {},
): Promise<void> {
  // A Network that charges no credits has no balance to cover the price.
  if (costCents <= 0 || !chargesCredits(scope.network)) {
    return;
  }

  const centsBalance = await getBalance(
    scope,
    userId,
    organizationId,
    tx,
    options,
  );

  if (centsBalance < costCents) {
    throw badRequest("Insufficient balance");
  }
}

/** The Project a Job charges with: the explicit one, else the Job's own. */
export function resolveCreditProjectId(input: {
  projectId?: string | null;
  creditProjectId?: string | null;
}): string | null {
  return input.creditProjectId === undefined
    ? (input.projectId ?? null)
    : input.creditProjectId;
}

/** The Job's Creator (ADR 0057). */
export function creatorConnect(creator: WorkCreator) {
  const fields = creatorFields(creator);
  return {
    ...(fields.creatorUserId && {
      creatorUser: { connect: { id: fields.creatorUserId } },
    }),
    ...(fields.creatorCoworkerId && {
      creatorCoworker: { connect: { id: fields.creatorCoworkerId } },
    }),
    ...(fields.creatorSokoBotId && {
      creatorSokoBot: { connect: { id: fields.creatorSokoBotId } },
    }),
  };
}

/**
 * Creates a paid job (payment records and credit consumption FIFO).
 * Requires a transaction client so the caller controls the transaction boundary.
 */
export async function createPaidJob(
  scope: NetworkScope,
  input: {
    agentId: string;
    agentBlockchainIdentifier: string;
    agentApiBaseUrl: string;
    ownerId: string | null;
    creator: WorkCreator;
    organizationId: string | null;
    workspaceId: string;
    inputData: InputSchemaType;
    inputSchema: InputSchemaSchemaType;
    name: string | null;
    projectId?: string | null;
    /** See `CreateAgentJobInput.creditProjectId`. */
    creditProjectId?: string | null;
    taskId?: string | null;
    coworkerSpendGuard?: CoworkerSpendGuardContext;
  },
  cost: AgentCost,
  agentJobResponse: StartPaidJobResponseSchemaType,
  identifierFromPurchaser: string,
  purchaseAmounts: { amount: string; unit: string }[],
  // Only true when these amounts were also sent to the payment node as the
  // drift guard. When the guard is omitted (legacy V1 metadata with more
  // amounts than POST /purchase accepts) the node may lock a drifted price, so
  // requiring an exact match would make the job-sync backfill refuse the
  // purchase forever instead of reconciling it.
  purchaseAmountMatchRequired: boolean,
  tx: Prisma.TransactionClient,
): Promise<JobWithListSummaryRelations> {
  const inputSchemaSnapshot = JSON.stringify(input.inputSchema);
  // The debit first, then the Job that links it, in the same transaction.
  const jobAttribution =
    input.creator.kind === "coworker"
      ? {
          coworkerId: input.creator.coworkerId,
          workspaceId: input.workspaceId,
          taskId: input.taskId ?? null,
        }
      : undefined;
  const spent = await spend({
    scope,
    tx,
    kind: "job_hire",
    payer: {
      // An empty id is no payer: the debit was connected only to a present
      // owner and Organization, so an empty one is null, for the read and
      // the write.
      userId: input.ownerId || null,
      organizationId: input.organizationId || null,
      projectId: resolveCreditProjectId(input),
    },
    quotedCents: cost.cents,
    mode: "in_full",
    ...(jobAttribution ? { attribution: jobAttribution } : {}),
    ...(input.coworkerSpendGuard
      ? { coworkerSpendGuard: input.coworkerSpendGuard }
      : {}),
  });
  // The balance read just before covered the price, so only a bucket read
  // that counts otherwise falls short: it throws as that read always did.
  if (spent.shortfall) {
    throw new InsufficientBalanceError(cost.cents, spent.availableCents);
  }
  // The debit's time is the Job's, its first event's and its input's: one
  // nested create gave all four one instant, and the history reads the Job's
  // spend at it.
  const { transactionId, createdAt } = spent;
  const at = { createdAt, updatedAt: createdAt };

  const job = await tx.job.create({
    data: {
      ...at,
      agentJobId: agentJobResponse.id,
      jobType: JobType.PAID,
      agent: { connect: { id: input.agentId } },
      ...(input.ownerId && { owner: { connect: { id: input.ownerId } } }),
      ...creatorConnect(input.creator),
      ...(input.organizationId && {
        organization: { connect: { id: input.organizationId } },
      }),
      workspace: { connect: { id: input.workspaceId } },
      ...(input.projectId && {
        project: { connect: { id: input.projectId } },
      }),
      ...(input.taskId && {
        task: { connect: { id: input.taskId } },
      }),
      events: {
        create: {
          ...at,
          status: AgentJobStatus.INITIATED,
          result: null,
          inputSchema: inputSchemaSnapshot,
          input: {
            create: {
              ...at,
              input: JSON.stringify(input.inputData),
              inputHash: agentJobResponse.input_hash,
            },
          },
        },
      },
      transaction: { connect: { id: transactionId } },
      name: input.name,
      payByTime: masumiTimestampToDate(agentJobResponse.payByTime),
      externalDisputeUnlockTime: masumiTimestampToDate(
        agentJobResponse.externalDisputeUnlockTime,
      ),
      submitResultTime: masumiTimestampToDate(
        agentJobResponse.submitResultTime,
      ),
      unlockTime: masumiTimestampToDate(agentJobResponse.unlockTime),
      blockchainIdentifier: agentJobResponse.blockchainIdentifier,
      agentBlockchainIdentifier: input.agentBlockchainIdentifier,
      agentApiBaseUrl: input.agentApiBaseUrl,
      ...(agentJobResponse.paymentSourceType !== undefined && {
        paymentSourceType: agentJobResponse.paymentSourceType,
      }),
      ...(agentJobResponse.supportedPaymentSourceIndex !== undefined && {
        supportedPaymentSourceIndex:
          agentJobResponse.supportedPaymentSourceIndex,
      }),
      purchaseAmounts,
      purchaseAmountMatchRequired,
      sellerVkey: agentJobResponse.sellerVKey,
      identifierFromPurchaser,
    },
    include: {
      ...jobListSummaryInclude,
    },
  });
  await tx.agent.update({
    where: { id: input.agentId },
    data: { jobCount: { increment: 1 } },
  });
  return job;
}

/**
 * Creates a free job.
 * Requires a transaction client so the caller controls the transaction boundary.
 */
export async function createFreeJob(
  input: {
    agentId: string;
    agentBlockchainIdentifier: string;
    agentApiBaseUrl: string;
    ownerId: string | null;
    creator: WorkCreator;
    organizationId: string | null;
    workspaceId: string;
    inputData: InputSchemaType;
    inputSchema: InputSchemaSchemaType;
    name: string | null;
    projectId?: string | null;
    taskId?: string | null;
  },
  agentJobResponse: StartFreeJobResponseSchemaType,
  tx: Prisma.TransactionClient,
): Promise<JobWithListSummaryRelations> {
  const inputSchemaSnapshot = JSON.stringify(input.inputSchema);
  const job = await tx.job.create({
    data: {
      agentJobId: agentJobResponse.id,
      jobType: JobType.FREE,
      agent: { connect: { id: input.agentId } },
      ...(input.ownerId && { owner: { connect: { id: input.ownerId } } }),
      ...creatorConnect(input.creator),
      ...(input.organizationId && {
        organization: { connect: { id: input.organizationId } },
      }),
      workspace: { connect: { id: input.workspaceId } },
      ...(input.projectId && {
        project: { connect: { id: input.projectId } },
      }),
      ...(input.taskId && {
        task: { connect: { id: input.taskId } },
      }),
      events: {
        create: {
          status: AgentJobStatus.INITIATED,
          result: null,
          inputSchema: inputSchemaSnapshot,
          input: {
            create: {
              input: JSON.stringify(input.inputData),
              inputHash: null,
            },
          },
        },
      },
      name: input.name,
      payByTime: null,
      externalDisputeUnlockTime: null,
      submitResultTime: null,
      unlockTime: null,
      blockchainIdentifier: null,
      agentBlockchainIdentifier: input.agentBlockchainIdentifier,
      agentApiBaseUrl: input.agentApiBaseUrl,
      sellerVkey: null,
      identifierFromPurchaser: null,
    },
    include: {
      ...jobListSummaryInclude,
    },
  });
  await tx.agent.update({
    where: { id: input.agentId },
    data: { jobCount: { increment: 1 } },
  });
  return job;
}

export const resetDuringHire = () =>
  conflict("Preprod was reset during the hire. Please hire again.", {
    kind: CORE_API_ERROR_KINDS.CONCURRENCY_CONFLICT,
  });

export type NewJob = Parameters<typeof createFreeJob>[0] & {
  creditProjectId?: string | null;
  coworkerSpendGuard?: CoworkerSpendGuardContext;
};

/**
 * An x402 Job's input: no seller-side input schema and no Masumi agent
 * identifier or URL. The input holds the request and the verified terms.
 */
export type X402NewJob = Omit<
  NewJob,
  "inputData" | "inputSchema" | "agentBlockchainIdentifier" | "agentApiBaseUrl"
> & {
  inputData: unknown;
  inputSchema: null;
  agentBlockchainIdentifier: null;
  agentApiBaseUrl: null;
};

export type NewJobStart =
  | { kind: "free"; response: StartFreeJobResponseSchemaType | null }
  | {
      kind: "paid";
      cost: AgentCost;
      response: StartPaidJobResponseSchemaType | null;
      identifierFromPurchaser: string | null;
      purchaseAmounts: { amount: string; unit: string }[] | null;
      purchaseAmountMatchRequired: boolean;
    }
  | {
      kind: "x402";
      cost: AgentCost;
      /** The Job's id, taken before signing; also its `agentJobId`. */
      jobId: string;
      idempotencyKey: string;
      /** The payment node's attempt id of the signed payment. */
      attemptId: string;
    };

/**
 * The split layout's Job write: the Job, its first event and input and the
 * Agent's counter on the scope's Network tables, in the caller's shared
 * transaction with the debit, so they commit or roll back together. The same
 * rows as `createPaidJob` and `createFreeJob` write on today's layout, which
 * keeps them. The summary is read in the same transaction.
 */
export async function writeJobOnNetwork(
  scope: NetworkScope,
  tx: SharedDb,
  input: NewJob | X402NewJob,
  start: NewJobStart,
  /** The Preprod generation the hire was admitted under, before the seller. */
  admittedGeneration: number | undefined,
): Promise<JobWithListSummaryRelations> {
  // Preprod's fence (ticket 24), first in the transaction: paused now is a
  // 503; an operator's pause or raise waits for this commit, or this one
  // retries and reads it. A Mainnet hire reads nothing.
  const { preprodGeneration } = await networkStamp(scope.network, tx);
  if (preprodGeneration !== admittedGeneration) throw resetDuringHire();
  if (start.kind !== "x402" && !start.response) {
    throw unprocessableEntity(
      start.kind === "free"
        ? "Free agent job start failed"
        : "Paid agent job start failed",
    );
  }
  if (
    start.kind === "paid" &&
    (!start.identifierFromPurchaser || !start.purchaseAmounts)
  ) {
    throw unprocessableEntity("Paid agent job start failed");
  }
  const { network, networkTable } = scope;
  // The ids as Prisma's uuid(7) made them, taken before the row time (the
  // debit's, sampled in `spend`), so no id's time is after `createdAt`.
  const jobId = start.kind === "x402" ? start.jobId : uuidv7();
  const eventId = uuidv7();
  const inputId = uuidv7();

  let createdAt: Date;
  let transactionId: string | null = null;
  if (start.kind !== "free") {
    const jobAttribution =
      input.creator.kind === "coworker"
        ? {
            coworkerId: input.creator.coworkerId,
            workspaceId: input.workspaceId,
            taskId: input.taskId ?? null,
          }
        : undefined;
    const spent = await spend({
      scope,
      tx,
      kind: "job_hire",
      payer: {
        userId: input.ownerId || null,
        organizationId: input.organizationId || null,
        projectId: resolveCreditProjectId(input),
      },
      quotedCents: start.cost.cents,
      mode: "in_full",
      ...(jobAttribution ? { attribution: jobAttribution } : {}),
      ...(input.coworkerSpendGuard
        ? { coworkerSpendGuard: input.coworkerSpendGuard }
        : {}),
    });
    if (spent.shortfall) {
      throw new InsufficientBalanceError(
        start.cost.cents,
        spent.availableCents,
      );
    }
    ({ transactionId, createdAt } = spent);
  } else {
    createdAt = new Date();
  }

  const paid = start.kind === "paid" ? start : null;
  const paidResponse = paid
    ? (paid.response as StartPaidJobResponseSchemaType)
    : null;
  const x402 = start.kind === "x402" ? start : null;
  const creator = creatorFields(input.creator);
  // Empty ids connect nothing, as the nested create's `&&` did.
  const row = {
    id: jobId,
    createdAt,
    updatedAt: createdAt,
    ownerId: input.ownerId || null,
    creatorUserId: creator.creatorUserId || null,
    creatorCoworkerId: creator.creatorCoworkerId || null,
    creatorSokoBotId: creator.creatorSokoBotId || null,
    organizationId: input.organizationId || null,
    agentId: input.agentId,
    agentJobId:
      start.kind === "x402" ? start.jobId : (start.response?.id ?? ""),
    jobType: x402 ? JobType.X402 : paid ? JobType.PAID : JobType.FREE,
    blockchainIdentifier: paidResponse?.blockchainIdentifier ?? null,
    agentBlockchainIdentifier: input.agentBlockchainIdentifier,
    agentApiBaseUrl: input.agentApiBaseUrl,
    paymentSourceType: paidResponse?.paymentSourceType ?? null,
    supportedPaymentSourceIndex:
      paidResponse?.supportedPaymentSourceIndex ?? null,
    purchaseAmounts: paid ? JSON.stringify(paid.purchaseAmounts) : null,
    purchaseAmountMatchRequired: paid?.purchaseAmountMatchRequired ?? false,
    identifierFromPurchaser: paid?.identifierFromPurchaser ?? null,
    payByTime: paidResponse
      ? masumiTimestampToDate(paidResponse.payByTime)
      : null,
    submitResultTime: paidResponse
      ? masumiTimestampToDate(paidResponse.submitResultTime)
      : null,
    unlockTime: paidResponse
      ? masumiTimestampToDate(paidResponse.unlockTime)
      : null,
    externalDisputeUnlockTime: paidResponse
      ? masumiTimestampToDate(paidResponse.externalDisputeUnlockTime)
      : null,
    sellerVkey: paidResponse?.sellerVKey ?? null,
    transactionId,
    name: input.name,
    workspaceId: input.workspaceId,
    taskId: input.taskId || null,
    projectId: input.projectId || null,
    x402IdempotencyKey: x402?.idempotencyKey ?? null,
    x402AttemptId: x402?.attemptId ?? null,
    x402UnsettledAt: null,
    x402SettlementTxHash: null,
  } satisfies Record<
    Exclude<keyof typeof Prisma.JobScalarFieldEnum, "refundedTransactionId">,
    unknown
  >;
  // Literal column lists, so CI's prepare step can check this statement.
  const [job] = await tx.$queryRaw<Job[]>`
    INSERT INTO ${networkTable("Job")} ("id", "createdAt", "updatedAt", "ownerId", "creatorUserId", "creatorCoworkerId", "creatorSokoBotId", "organizationId", "agentId", "agentJobId", "jobType", "blockchainIdentifier", "agentBlockchainIdentifier", "agentApiBaseUrl", "paymentSourceType", "supportedPaymentSourceIndex", "purchaseAmounts", "purchaseAmountMatchRequired", "identifierFromPurchaser", "payByTime", "submitResultTime", "unlockTime", "externalDisputeUnlockTime", "sellerVkey", "transactionId", "name", "workspaceId", "taskId", "projectId", "x402IdempotencyKey", "x402AttemptId")
    VALUES (${row.id}, ${row.createdAt}, ${row.updatedAt}, ${row.ownerId}, ${row.creatorUserId}, ${row.creatorCoworkerId}, ${row.creatorSokoBotId}, ${row.organizationId}, ${row.agentId}, ${row.agentJobId}, ${row.jobType}::text::${netType(network, "JobType")}, ${row.blockchainIdentifier}, ${row.agentBlockchainIdentifier}, ${row.agentApiBaseUrl}, ${row.paymentSourceType}, ${row.supportedPaymentSourceIndex}, ${row.purchaseAmounts}::jsonb, ${row.purchaseAmountMatchRequired}, ${row.identifierFromPurchaser}, ${row.payByTime}, ${row.submitResultTime}, ${row.unlockTime}, ${row.externalDisputeUnlockTime}, ${row.sellerVkey}, ${row.transactionId}, ${row.name}, ${row.workspaceId}, ${row.taskId}, ${row.projectId}, ${row.x402IdempotencyKey}, ${row.x402AttemptId})
    RETURNING "id", "createdAt", "updatedAt", "ownerId", "creatorUserId", "creatorCoworkerId", "creatorSokoBotId", "organizationId", "agentId", "agentJobId", "jobType", "blockchainIdentifier", "agentBlockchainIdentifier", "agentApiBaseUrl", "paymentSourceType", "supportedPaymentSourceIndex", "purchaseAmounts", "purchaseAmountMatchRequired", "identifierFromPurchaser", "payByTime", "submitResultTime", "unlockTime", "externalDisputeUnlockTime", "sellerVkey", "transactionId", "refundedTransactionId", "name", "workspaceId", "taskId", "projectId", "x402IdempotencyKey", "x402AttemptId", "x402UnsettledAt", "x402SettlementTxHash"
  `;
  if (!job) throw internalServerError("The Job insert returned no row");
  const [event] = await tx.$queryRaw<
    { status: AgentJobStatus; createdAt: Date; result: string | null }[]
  >`
    INSERT INTO ${networkTable("jobEvent")} ("id", "createdAt", "updatedAt", "jobId", "status", "inputSchema", "result")
    VALUES (${eventId}, ${createdAt}, ${createdAt}, ${jobId}, ${AgentJobStatus.INITIATED}::text::${netType(network, "AgentJobStatus")}, ${input.inputSchema === null ? null : JSON.stringify(input.inputSchema)}, NULL)
    RETURNING "status", "createdAt", "result"
  `;
  const [jobInput] = await tx.$queryRaw<{ id: string }[]>`
    INSERT INTO ${networkTable("jobInput")} ("id", "createdAt", "updatedAt", "eventId", "input", "inputHash")
    VALUES (${inputId}, ${createdAt}, ${createdAt}, ${eventId}, ${JSON.stringify(input.inputData)}, ${paidResponse?.input_hash ?? null})
    RETURNING "id"
  `;
  if (!event || !jobInput) {
    throw internalServerError("The Job event insert returned no row");
  }
  const [transaction] =
    transactionId === null
      ? [null]
      : await tx.$queryRaw<Transaction[]>`
          SELECT "id", "createdAt", "updatedAt", "amount", "userId", "organizationId", "coworkerId", "workspaceId", "taskId"
          FROM ${networkTable("Transaction")}
          WHERE "id" = ${transactionId}
        `;
  const [withShared] = await loadJobSharedRelations(tx, [job], true);
  if (!withShared) throw internalServerError("The new Job was not read back");
  // Prisma's update clock: the time the counter is written.
  const counted = await tx.$queryRaw<{ id: string }[]>`
    UPDATE ${networkTable("Agent")}
    SET "jobCount" = "jobCount" + 1, "updatedAt" = ${new Date()}
    WHERE "id" = ${input.agentId}
    RETURNING "id"
  `;
  if (counted.length === 0) {
    throw internalServerError("The hired Agent's job counter was not found");
  }
  return {
    ...withShared,
    events: [{ ...event, input: jobInput }],
    transaction: transaction ?? null,
    purchase: null,
  };
}

/**
 * Creates an x402 Job on today's layout: the debit first, then the Job that
 * links it, its INITIATED event and its input, in the caller's transaction.
 * The split layout writes the same rows through `writeJobOnNetwork`.
 */
export async function createX402Job(
  scope: NetworkScope,
  input: X402NewJob,
  start: Extract<NewJobStart, { kind: "x402" }>,
  tx: Prisma.TransactionClient,
): Promise<JobWithListSummaryRelations> {
  const jobAttribution =
    input.creator.kind === "coworker"
      ? {
          coworkerId: input.creator.coworkerId,
          workspaceId: input.workspaceId,
          taskId: input.taskId ?? null,
        }
      : undefined;
  const spent = await spend({
    scope,
    tx,
    kind: "job_hire",
    payer: {
      userId: input.ownerId || null,
      organizationId: input.organizationId || null,
      projectId: resolveCreditProjectId(input),
    },
    quotedCents: start.cost.cents,
    mode: "in_full",
    ...(jobAttribution ? { attribution: jobAttribution } : {}),
    ...(input.coworkerSpendGuard
      ? { coworkerSpendGuard: input.coworkerSpendGuard }
      : {}),
  });
  if (spent.shortfall) {
    throw new InsufficientBalanceError(start.cost.cents, spent.availableCents);
  }
  const { transactionId, createdAt } = spent;
  const at = { createdAt, updatedAt: createdAt };

  const job = await tx.job.create({
    data: {
      ...at,
      id: start.jobId,
      agentJobId: start.jobId,
      jobType: JobType.X402,
      x402IdempotencyKey: start.idempotencyKey,
      x402AttemptId: start.attemptId,
      agent: { connect: { id: input.agentId } },
      ...(input.ownerId && { owner: { connect: { id: input.ownerId } } }),
      ...creatorConnect(input.creator),
      ...(input.organizationId && {
        organization: { connect: { id: input.organizationId } },
      }),
      workspace: { connect: { id: input.workspaceId } },
      ...(input.projectId && {
        project: { connect: { id: input.projectId } },
      }),
      ...(input.taskId && {
        task: { connect: { id: input.taskId } },
      }),
      events: {
        create: {
          ...at,
          status: AgentJobStatus.INITIATED,
          result: null,
          inputSchema: null,
          input: {
            create: {
              ...at,
              input: JSON.stringify(input.inputData),
              inputHash: null,
            },
          },
        },
      },
      transaction: { connect: { id: transactionId } },
      name: input.name,
      agentBlockchainIdentifier: null,
      agentApiBaseUrl: null,
    },
    include: {
      ...jobListSummaryInclude,
    },
  });
  await tx.agent.update({
    where: { id: input.agentId },
    data: { jobCount: { increment: 1 } },
  });
  return job;
}
