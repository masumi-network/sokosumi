import { v7 as uuidv7 } from "uuid";

import {
  type CreditBucketReferenceType,
  Prisma,
} from "../generated/prisma/client.js";
import {
  isConfiguredPreprodSchema,
  netTable,
  netType,
  sharedTable,
} from "../sql-tables.js";

const CREDIT_BUCKET_REFERENCE_UNIQUE_CONSTRAINT =
  "credit_bucket_referenceId_referenceType_key";
const TRANSACTION_USER_FKEY_CONSTRAINT = "Transaction_userId_fkey";
const TRANSACTION_ORGANIZATION_FKEY_CONSTRAINT =
  "Transaction_organizationId_fkey";
const CREDIT_BUCKET_USER_FKEY_CONSTRAINT = "credit_bucket_userId_fkey";
const CREDIT_BUCKET_PROJECT_FKEY_CONSTRAINT = "credit_bucket_projectId_fkey";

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

function createMissingConnectedUserError(): Prisma.PrismaClientKnownRequestError {
  const cause =
    "No 'User' record (needed to inline the relation on 'Transaction' record(s)) was found for a nested connect on one-to-many relation 'TransactionToUser'.";
  return new Prisma.PrismaClientKnownRequestError(
    `An operation failed because it depends on one or more records that were required but not found. ${cause}`,
    {
      code: "P2025",
      clientVersion: Prisma.prismaVersion.client,
      meta: { modelName: "Transaction", cause },
    },
  );
}

function createForeignKeyViolationError(
  modelName: "Transaction" | "CreditBucket",
  constraintName: string,
): Prisma.PrismaClientKnownRequestError {
  return new Prisma.PrismaClientKnownRequestError(
    `Foreign key constraint violated on the constraint: \`${constraintName}\``,
    {
      code: "P2003",
      clientVersion: Prisma.prismaVersion.client,
      meta: {
        modelName,
        field_name: constraintName,
      },
    },
  );
}

function createCreditBucketReferenceUniqueError(): Prisma.PrismaClientKnownRequestError {
  return new Prisma.PrismaClientKnownRequestError(
    `Unique constraint failed on the constraint: \`${CREDIT_BUCKET_REFERENCE_UNIQUE_CONSTRAINT}\``,
    {
      code: "P2002",
      clientVersion: Prisma.prismaVersion.client,
      meta: {
        modelName: "CreditBucket",
        target: ["referenceId", "referenceType"],
      },
    },
  );
}

async function deleteUncommittedTransaction(
  transactionId: string,
  tx: OpenTransactionClient,
): Promise<void> {
  await tx.$executeRaw`
    DELETE FROM ${netTable("mainnet", "Transaction")}
    WHERE id = ${transactionId}
  `;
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

  // Detect missing parents and duplicate bucket references without raising a
  // PostgreSQL error so an open transaction stays usable if the caller catches
  // the mapped Prisma error and continues.
  if (transactionUserId !== null && params.organizationId === null) {
    const insertedTx = await tx.$queryRaw<Array<{ id: string }>>`
      WITH owner_user AS (
        SELECT id
        FROM ${sharedTable("user")}
        WHERE id = ${transactionUserId}
        FOR KEY SHARE
      )
      INSERT INTO ${netTable("mainnet", "Transaction")}
        (id, "createdAt", "updatedAt", amount, "userId", "organizationId")
      SELECT
        ${transactionId},
        ${now},
        ${now},
        ${params.amount},
        owner_user.id,
        NULL
      FROM owner_user
      RETURNING id
    `;
    if (insertedTx.length === 0) {
      throw params.requireConnectedUser === true
        ? createMissingConnectedUserError()
        : createForeignKeyViolationError(
            "Transaction",
            TRANSACTION_USER_FKEY_CONSTRAINT,
          );
    }
  } else if (transactionUserId === null && params.organizationId !== null) {
    const insertedTx = await tx.$queryRaw<Array<{ id: string }>>`
      WITH owner_org AS (
        SELECT id
        FROM ${sharedTable("organization")}
        WHERE id = ${params.organizationId}
        FOR KEY SHARE
      )
      INSERT INTO ${netTable("mainnet", "Transaction")}
        (id, "createdAt", "updatedAt", amount, "userId", "organizationId")
      SELECT
        ${transactionId},
        ${now},
        ${now},
        ${params.amount},
        NULL,
        owner_org.id
      FROM owner_org
      RETURNING id
    `;
    if (insertedTx.length === 0) {
      throw createForeignKeyViolationError(
        "Transaction",
        TRANSACTION_ORGANIZATION_FKEY_CONSTRAINT,
      );
    }
  } else {
    if (transactionUserId !== null) {
      const existingUser = await tx.$queryRaw<Array<{ id: string }>>`
        SELECT id
        FROM ${sharedTable("user")}
        WHERE id = ${transactionUserId}
        FOR KEY SHARE
      `;
      if (existingUser.length === 0) {
        throw params.requireConnectedUser === true
          ? createMissingConnectedUserError()
          : createForeignKeyViolationError(
              "Transaction",
              TRANSACTION_USER_FKEY_CONSTRAINT,
            );
      }
    }
    if (params.organizationId !== null) {
      const existingOrg = await tx.$queryRaw<Array<{ id: string }>>`
        SELECT id
        FROM ${sharedTable("organization")}
        WHERE id = ${params.organizationId}
        FOR KEY SHARE
      `;
      if (existingOrg.length === 0) {
        throw createForeignKeyViolationError(
          "Transaction",
          TRANSACTION_ORGANIZATION_FKEY_CONSTRAINT,
        );
      }
    }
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
  }

  if (params.userId !== null && params.userId !== transactionUserId) {
    const bucketUser = await tx.$queryRaw<Array<{ id: string }>>`
      SELECT id
      FROM ${sharedTable("user")}
      WHERE id = ${params.userId}
      FOR KEY SHARE
    `;
    if (bucketUser.length === 0) {
      await deleteUncommittedTransaction(transactionId, tx);
      throw createForeignKeyViolationError(
        "CreditBucket",
        CREDIT_BUCKET_USER_FKEY_CONSTRAINT,
      );
    }
  }

  const insertedBucket =
    projectId !== null
      ? await tx.$queryRaw<Array<{ id: string }>>`
          WITH target_project AS (
            SELECT id
            FROM ${sharedTable("project")}
            WHERE id = CAST(${projectId}::text AS uuid)
            FOR KEY SHARE
          )
          INSERT INTO ${netTable("mainnet", "credit_bucket")}
            (id, "createdAt", "updatedAt", amount, "expiresAt", "activatesAt", "referenceId", "referenceType", "referenceNote", "sourceTransactionId", "userId", "organizationId", "projectId")
          SELECT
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
            target_project.id
          FROM target_project
          ON CONFLICT ("referenceId", "referenceType") DO NOTHING
          RETURNING id
        `
      : await tx.$queryRaw<Array<{ id: string }>>`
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
            NULL
          )
          ON CONFLICT ("referenceId", "referenceType") DO NOTHING
          RETURNING id
        `;

  if (insertedBucket.length === 0) {
    await deleteUncommittedTransaction(transactionId, tx);
    if (projectId !== null) {
      const existingProject = await tx.$queryRaw<Array<{ id: string }>>`
        SELECT id
        FROM ${sharedTable("project")}
        WHERE id = CAST(${projectId}::text AS uuid)
        LIMIT 1
      `;
      if (existingProject.length === 0) {
        throw createForeignKeyViolationError(
          "CreditBucket",
          CREDIT_BUCKET_PROJECT_FKEY_CONSTRAINT,
        );
      }
    }
    throw createCreditBucketReferenceUniqueError();
  }

  return { bucketId, transactionId };
}
