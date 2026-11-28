import { v7 as uuidv7 } from "uuid";

import {
  type CreditBucketReferenceType,
  Prisma,
} from "../generated/prisma/client.js";
import { isConfiguredPreprodSchema, netTable, netType } from "../sql-tables.js";

const CREDIT_BUCKET_REFERENCE_UNIQUE_CONSTRAINT =
  "credit_bucket_referenceId_referenceType_key";
const TRANSACTION_USER_FKEY_CONSTRAINT = "Transaction_userId_fkey";

type OpenTransactionClient = Prisma.TransactionClient & {
  $connect?: never;
  $disconnect?: never;
};

interface PrismaClientInternals {
  $connect?: unknown;
  $disconnect?: unknown;
  _engineConfig?: { adapter?: { options?: { schema?: unknown } } };
  _appliedParent?: {
    _engineConfig?: { adapter?: { options?: { schema?: unknown } } };
  };
}

function assertMainnetClient(
  params: object,
  tx: object,
  options: { requireOpenTransaction: boolean },
): void {
  if (
    "network" in params &&
    (params as { network?: unknown }).network !== undefined &&
    (params as { network?: unknown }).network !== "mainnet"
  ) {
    throw new Error(
      `Credit grant SQL is Mainnet-only; got network "${String((params as { network?: unknown }).network)}"`,
    );
  }
  const client = tx as PrismaClientInternals;
  if (
    options.requireOpenTransaction &&
    (typeof client.$connect === "function" ||
      typeof client.$disconnect === "function")
  ) {
    throw new Error("insertCreditGrant must run inside an open transaction");
  }
  const schema =
    client._engineConfig?.adapter?.options?.schema ??
    client._appliedParent?._engineConfig?.adapter?.options?.schema;
  if (typeof schema === "string" && isConfiguredPreprodSchema(schema)) {
    throw new Error(
      `Credit grant SQL is Mainnet-only; refused Preprod transaction (schema "${schema}")`,
    );
  }
}

interface RawSqlErrorInfo {
  clientVersion: string;
  constraintName?: string;
  driverAdapterError?: unknown;
  sqlState?: string;
}

function extractRawSqlError(error: unknown): RawSqlErrorInfo | null {
  if (!error || typeof error !== "object") {
    return null;
  }
  const record = error as {
    code?: unknown;
    clientVersion?: unknown;
    meta?: {
      code?: unknown;
      message?: unknown;
      driverAdapterError?: {
        cause?: {
          originalCode?: unknown;
          originalMessage?: unknown;
          constraint?: { index?: unknown };
        };
      };
    };
  };
  if (record.code !== "P2010") {
    return null;
  }
  const driverAdapterError = record.meta?.driverAdapterError;
  const cause = driverAdapterError?.cause;
  const sqlState =
    typeof cause?.originalCode === "string"
      ? cause.originalCode
      : typeof record.meta?.code === "string"
        ? record.meta.code
        : undefined;
  const indexName =
    typeof cause?.constraint?.index === "string"
      ? cause.constraint.index
      : undefined;
  const messageText =
    typeof cause?.originalMessage === "string"
      ? cause.originalMessage
      : typeof record.meta?.message === "string"
        ? record.meta.message
        : undefined;
  const constraintName =
    indexName ?? messageText?.match(/constraint "([^"]+)"/)?.[1];

  return {
    clientVersion:
      typeof record.clientVersion === "string"
        ? record.clientVersion
        : Prisma.prismaVersion.client,
    constraintName,
    driverAdapterError,
    sqlState,
  };
}

function translateTransactionInsertError(
  error: unknown,
  requireConnectedUser: boolean,
): unknown {
  const raw = extractRawSqlError(error);
  if (
    raw?.sqlState === "23503" &&
    raw.constraintName === TRANSACTION_USER_FKEY_CONSTRAINT
  ) {
    if (requireConnectedUser) {
      const cause =
        "No 'User' record (needed to inline the relation on 'Transaction' record(s)) was found for a nested connect on one-to-many relation 'TransactionToUser'.";
      return new Prisma.PrismaClientKnownRequestError(
        `An operation failed because it depends on one or more records that were required but not found. ${cause}`,
        {
          code: "P2025",
          clientVersion: raw.clientVersion,
          meta: { modelName: "Transaction", cause },
        },
      );
    }
    return new Prisma.PrismaClientKnownRequestError(
      `Foreign key constraint violated on the constraint: \`${TRANSACTION_USER_FKEY_CONSTRAINT}\``,
      {
        code: "P2003",
        clientVersion: raw.clientVersion,
        meta: {
          modelName: "Transaction",
          field_name: TRANSACTION_USER_FKEY_CONSTRAINT,
          ...(raw.driverAdapterError !== undefined
            ? { driverAdapterError: raw.driverAdapterError }
            : {}),
        },
      },
    );
  }
  return error;
}

function translateBucketInsertError(error: unknown): unknown {
  const raw = extractRawSqlError(error);
  if (
    raw?.sqlState === "23505" &&
    raw.constraintName === CREDIT_BUCKET_REFERENCE_UNIQUE_CONSTRAINT
  ) {
    return new Prisma.PrismaClientKnownRequestError(
      `Unique constraint failed on the constraint: \`${CREDIT_BUCKET_REFERENCE_UNIQUE_CONSTRAINT}\``,
      {
        code: "P2002",
        clientVersion: raw.clientVersion,
        meta: {
          modelName: "CreditBucket",
          target: ["referenceId", "referenceType"],
          ...(raw.driverAdapterError !== undefined
            ? { driverAdapterError: raw.driverAdapterError }
            : {}),
        },
      },
    );
  }
  return error;
}

export async function findCreditBucketByReference(
  params: {
    referenceId: string;
    referenceType: CreditBucketReferenceType;
  },
  tx: Prisma.TransactionClient,
): Promise<{
  activatesAt: Date | null;
  expiresAt: Date | null;
  id: string;
} | null> {
  assertMainnetClient(params, tx, { requireOpenTransaction: false });
  const rows = await tx.$queryRaw<
    Array<{
      activatesAt: Date | null;
      expiresAt: Date | null;
      id: string;
    }>
  >`
    SELECT id, "activatesAt", "expiresAt"
    FROM ${netTable("mainnet", "credit_bucket")}
    WHERE "referenceId" = ${params.referenceId}
      AND "referenceType" = CAST(${params.referenceType}::text AS ${netType("mainnet", "CreditBucketReferenceType")})
    LIMIT 1
  `;
  return rows[0] ?? null;
}

interface InsertCreditGrantParams {
  amount: bigint;
  userId: string | null;
  organizationId: string | null;
  /** Defaults to `userId`; override when bucket and transaction actors differ. */
  transactionUserId?: string | null;
  /** True when the Prisma path uses `user: { connect }` (P2025 on missing user). */
  requireConnectedUser?: boolean;
  activatesAt?: Date | null;
  expiresAt: Date | null;
  projectId?: string | null;
  referenceId: string;
  referenceType: CreditBucketReferenceType;
  referenceNote?: string | null;
}

/**
 * Writes one positive grant Transaction and its CreditBucket on Mainnet
 * using qualified raw SQL inside the caller's open transaction. Mints UUIDv7
 * IDs before reading `new Date()` so ID timestamps never exceed `createdAt`,
 * and Transaction and CreditBucket share one `createdAt`/`updatedAt` instant.
 * Refuses Preprod scopes/transactions and root Prisma clients so a Transaction
 * can never be committed without its bucket.
 */
export async function insertCreditGrant(
  params: InsertCreditGrantParams,
  tx: OpenTransactionClient,
): Promise<{ bucketId: string; transactionId: string }> {
  assertMainnetClient(params, tx, { requireOpenTransaction: true });
  const transactionId = uuidv7();
  const bucketId = uuidv7();
  const now = new Date();
  const transactionUserId =
    params.transactionUserId === undefined
      ? params.userId
      : params.transactionUserId;
  const activatesAt = params.activatesAt ?? null;
  const referenceNote = params.referenceNote ?? null;
  const projectId = params.projectId ?? null;

  try {
    await tx.$executeRaw`
      INSERT INTO ${netTable("mainnet", "Transaction")}
        (id, "createdAt", "updatedAt", amount, "userId", "organizationId")
      VALUES (
        ${transactionId},
        ${now},
        ${now},
        ${params.amount},
        ${transactionUserId},
        ${params.organizationId}
      )
    `;
  } catch (error) {
    throw translateTransactionInsertError(
      error,
      params.requireConnectedUser === true,
    );
  }

  try {
    await tx.$executeRaw`
      INSERT INTO ${netTable("mainnet", "credit_bucket")}
        (id, "createdAt", "updatedAt", amount, "expiresAt", "activatesAt", "referenceId", "referenceType", "referenceNote", "sourceTransactionId", "userId", "organizationId", "projectId")
      VALUES (
        ${bucketId},
        ${now},
        ${now},
        ${params.amount},
        ${params.expiresAt},
        ${activatesAt},
        ${params.referenceId},
        CAST(${params.referenceType}::text AS ${netType("mainnet", "CreditBucketReferenceType")}),
        ${referenceNote},
        ${transactionId},
        ${params.userId},
        ${params.organizationId},
        CAST(${projectId}::text AS uuid)
      )
    `;
  } catch (error) {
    throw translateBucketInsertError(error);
  }

  return { bucketId, transactionId };
}
