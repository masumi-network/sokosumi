import { types } from "node:util";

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

// The errors below carry the code, message and meta Prisma's nested create
// throws on today's layout for the same outcome.
function createMissingConnectedUserError(): Prisma.PrismaClientKnownRequestError {
  return new Prisma.PrismaClientKnownRequestError(
    "An operation failed because it depends on one or more records that were required but not found. No 'User' record (needed to inline the relation on 'Transaction' record(s)) was found for a nested connect on one-to-many relation 'TransactionToUser'.",
    {
      code: "P2025",
      clientVersion: Prisma.prismaVersion.client,
      meta: {
        modelName: "Transaction",
        model: "User",
        relation: "TransactionToUser",
        relationType: "one-to-many",
        operation: "a nested connect",
        neededFor: "inline the relation on 'Transaction' record(s)",
      },
    },
  );
}

function createForeignKeyViolationError(
  table: "Transaction" | "credit_bucket",
  constraintName: string,
): Prisma.PrismaClientKnownRequestError {
  return new Prisma.PrismaClientKnownRequestError(
    `Foreign key constraint violated on the constraint: \`${constraintName}\``,
    {
      code: "P2003",
      clientVersion: Prisma.prismaVersion.client,
      meta: {
        modelName: "Transaction",
        driverAdapterError: {
          name: "DriverAdapterError",
          cause: {
            originalCode: "23503",
            originalMessage: `insert or update on table "${table}" violates foreign key constraint "${constraintName}"`,
            kind: "ForeignKeyConstraintViolation",
            constraint: { index: constraintName },
          },
        },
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
        driverAdapterError: {
          name: "DriverAdapterError",
          cause: {
            originalCode: "23505",
            originalMessage: `duplicate key value violates unique constraint "${CREDIT_BUCKET_REFERENCE_UNIQUE_CONSTRAINT}"`,
            kind: "UniqueConstraintViolation",
            constraint: { index: CREDIT_BUCKET_REFERENCE_UNIQUE_CONSTRAINT },
            table: "credit_bucket",
          },
        },
        modelName: "CreditBucket",
      },
    },
  );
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
  /** The admin who made the grant. Absent leaves the column out. */
  grantedByUserId?: string;
}

function createInvalidDateError(
  argument: "activatesAt" | "expiresAt",
): Prisma.PrismaClientValidationError {
  return new Prisma.PrismaClientValidationError(
    `Invalid value for argument \`${argument}\`: Provided Date object is invalid. Expected Date.`,
    { clientVersion: Prisma.prismaVersion.client },
  );
}

/**
 * Refuses what Prisma's create refuses before it sends anything, and returns
 * the dates as this realm's `Date`s for the binds. A genuine Date from another
 * realm (a VM context, a worker) is accepted, as Prisma's create accepts it.
 * Contract, narrower than Prisma's create: `amount` must be a bigint (an
 * integer JS number is refused) and each date a Date or null (an ISO string
 * is refused), as the declared types say.
 */
function validateGrantValues(params: InsertCreditGrantParams): {
  activatesAt: Date | null;
  expiresAt: Date | null;
} {
  if (typeof params.amount !== "bigint") {
    throw new Prisma.PrismaClientValidationError(
      "Invalid value for argument `amount`: Expected BigInt.",
      { clientVersion: Prisma.prismaVersion.client },
    );
  }
  const asDate = (argument: "activatesAt" | "expiresAt"): Date | null => {
    const value: unknown = params[argument];
    if (value === null || value === undefined) return null;
    // `instanceof Date` is false for a Date from another realm; `isDate` is not.
    const time = types.isDate(value) ? value.getTime() : Number.NaN;
    if (!Number.isFinite(time)) throw createInvalidDateError(argument);
    return new Date(time);
  };
  return { activatesAt: asDate("activatesAt"), expiresAt: asDate("expiresAt") };
}

interface GrantStatementRow {
  transactionUserOk: boolean;
  organizationOk: boolean;
  bucketUserOk: boolean;
  projectOk: boolean;
  referenceTaken: boolean;
  bucketId: string | null;
}

/**
 * Writes one positive grant Transaction and its CreditBucket on Mainnet in
 * ONE statement inside the caller's open transaction: the bucket is inserted
 * with `ON CONFLICT DO NOTHING` on its reference key, the Transaction only
 * from the bucket's RETURNING, so neither can be committed without the other.
 * Parents are checked with `EXISTS` (no row lock); the only row locks are the
 * foreign keys' `FOR KEY SHARE`, taken only when the rows are inserted, as
 * Prisma's nested create takes them on today's layout. Every expected outcome
 * (granted, duplicate reference, missing parent) comes from the statement's
 * one snapshot, without a failing statement, so a caller that catches the
 * error can go on in its transaction. Mints UUIDv7 IDs before reading
 * `new Date()`; Transaction and bucket share one `createdAt`/`updatedAt`.
 * Refuses Preprod scopes/transactions and root Prisma clients.
 */
export async function insertCreditGrant(
  params: InsertCreditGrantParams,
  tx: OpenTransactionClient,
): Promise<{ bucketId: string; transactionId: string }> {
  assertMainnetClient(params, tx, { requireOpenTransaction: true });
  const { activatesAt, expiresAt } = validateGrantValues(params);
  const transactionId = uuidv7();
  const bucketId = uuidv7();
  const now = new Date();
  const transactionUserId =
    params.transactionUserId === undefined
      ? params.userId
      : params.transactionUserId;
  const referenceNote = params.referenceNote ?? null;
  const projectId = params.projectId ?? null;
  // Only admin grants name the column: every other grant sends the SQL it did.
  const { grantedByUserId } = params;
  const grantedByColumn = grantedByUserId
    ? Prisma.sql`, "grantedByUserId"`
    : Prisma.empty;
  const grantedByValue = grantedByUserId
    ? Prisma.sql`, ${grantedByUserId}`
    : Prisma.empty;

  const [row] = await tx.$queryRaw<GrantStatementRow[]>`
    WITH found AS (
      SELECT
        (CAST(${transactionUserId} AS text) IS NULL OR EXISTS (
          SELECT 1 FROM ${sharedTable("user")} WHERE id = ${transactionUserId}
        )) AS "transactionUserOk",
        (CAST(${params.organizationId} AS text) IS NULL OR EXISTS (
          SELECT 1 FROM ${sharedTable("organization")} WHERE id = ${params.organizationId}
        )) AS "organizationOk",
        (CAST(${params.userId} AS text) IS NULL OR EXISTS (
          SELECT 1 FROM ${sharedTable("user")} WHERE id = ${params.userId}
        )) AS "bucketUserOk",
        (CAST(${projectId} AS text) IS NULL OR EXISTS (
          SELECT 1 FROM ${sharedTable("project")} WHERE id = CAST(${projectId}::text AS uuid)
        )) AS "projectOk",
        EXISTS (
          SELECT 1 FROM ${netTable("mainnet", "credit_bucket")}
          WHERE "referenceId" = ${params.referenceId} AND "referenceType" = CAST(${params.referenceType}::text AS ${netType("mainnet", "CreditBucketReferenceType")})
        ) AS "referenceTaken"
    ),
    bucket AS (
      INSERT INTO ${netTable("mainnet", "credit_bucket")}
        (id, "createdAt", "updatedAt", amount, "expiresAt", "activatesAt", "referenceId", "referenceType", "referenceNote", "sourceTransactionId", "userId", "organizationId", "projectId"${grantedByColumn})
      SELECT
        ${bucketId},
        ${now},
        ${now},
        ${params.amount},
        ${expiresAt},
        ${activatesAt},
        ${params.referenceId},
        CAST(${params.referenceType}::text AS ${netType("mainnet", "CreditBucketReferenceType")}),
        ${referenceNote},
        ${transactionId},
        ${params.userId},
        ${params.organizationId},
        CAST(${projectId}::text AS uuid)${grantedByValue}
      FROM found
      WHERE found."transactionUserOk" AND found."organizationOk"
        AND found."bucketUserOk" AND found."projectOk"
      ON CONFLICT ("referenceId", "referenceType") DO NOTHING
      RETURNING id, "sourceTransactionId", "createdAt", amount, "organizationId"
    ),
    granted AS (
      INSERT INTO ${netTable("mainnet", "Transaction")}
        (id, "createdAt", "updatedAt", amount, "userId", "organizationId", "coworkerId", "workspaceId", "taskId")
      SELECT "sourceTransactionId", "createdAt", "createdAt", amount, ${transactionUserId}, "organizationId", NULL, NULL, NULL
      FROM bucket
      RETURNING id
    )
    SELECT found.*, (SELECT bucket.id FROM bucket JOIN granted ON granted.id = bucket."sourceTransactionId") AS "bucketId"
    FROM found
  `;
  if (!row) throw new Error("Credit grant statement returned no row");
  if (row.bucketId !== null) return { bucketId, transactionId };

  // Today's layout answers in Prisma's order: the connect read or the
  // Transaction's keys, then the bucket's reference key, then its keys.
  if (!row.transactionUserOk) {
    throw params.requireConnectedUser === true
      ? createMissingConnectedUserError()
      : createForeignKeyViolationError(
          "Transaction",
          TRANSACTION_USER_FKEY_CONSTRAINT,
        );
  }
  if (!row.organizationOk) {
    throw createForeignKeyViolationError(
      "Transaction",
      TRANSACTION_ORGANIZATION_FKEY_CONSTRAINT,
    );
  }
  // Proposed and not inserted is a conflict on the reference key (DO NOTHING
  // after the other writer committed); not proposed is a duplicate only when
  // this snapshot holds the reference.
  if ((row.bucketUserOk && row.projectOk) || row.referenceTaken) {
    throw createCreditBucketReferenceUniqueError();
  }
  throw createForeignKeyViolationError(
    "credit_bucket",
    row.bucketUserOk
      ? CREDIT_BUCKET_PROJECT_FKEY_CONSTRAINT
      : CREDIT_BUCKET_USER_FKEY_CONSTRAINT,
  );
}
