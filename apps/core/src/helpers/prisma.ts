import { isPrismaUniqueViolation } from "@sokosumi/database/prisma-unique-violation";

export function getPrismaErrorCode(error: unknown): string | null {
  if (error === null || typeof error !== "object" || !("code" in error)) {
    return null;
  }

  const code = (error as { code: unknown }).code;
  return typeof code === "string" ? code : null;
}

/** The driver's own SQLSTATE of a failed statement, from the adapter error. */
export function getDriverSqlState(error: unknown): string | null {
  if (error === null || typeof error !== "object") {
    return null;
  }
  const { meta } = error as {
    meta?: { driverAdapterError?: { cause?: { originalCode?: unknown } } };
  };
  const originalCode = meta?.driverAdapterError?.cause?.originalCode;
  return typeof originalCode === "string" ? originalCode : null;
}

function hasPrismaCode(error: unknown, ...codes: string[]): boolean {
  const code = getPrismaErrorCode(error);
  return code !== null && codes.includes(code);
}

/**
 * Returns true when Prisma could not find a required record for an update or
 * delete (P2025). Useful for soft-acking irreversible webhook races such as a
 * Stripe customer whose local owner was deleted before write-back.
 */
export function isPrismaRecordNotFoundError(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    error.code === "P2025"
  );
}

class RecordNotWrittenError extends Error {
  readonly code = "P2025";
}

/**
 * Refuses an `update` or `delete` that matched no row. Prisma 7 throws P2025
 * itself; Prisma 8 answers null. Use it wherever that throw refuses, rolls back
 * or skips what follows, so `isPrismaRecordNotFoundError` still sees it.
 */
export function requireWrittenRow<T>(row: T): NonNullable<T> {
  if (!row) throw new RecordNotWrittenError("No row matched the write");
  return row;
}

/**
 * Returns true if the error is a Prisma foreign-key constraint failure (P2003).
 */
export function isPrismaForeignKeyViolation(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    error.code === "P2003"
  );
}

/** P2014: the write would break a required relation. */
export function isPrismaRequiredRelationViolation(error: unknown): boolean {
  return hasPrismaCode(error, "P2014");
}

/** P2028: any Transaction API error, such as an expired or unstarted one. */
export function isPrismaTransactionApiError(error: unknown): boolean {
  return hasPrismaCode(error, "P2028");
}

/** P2024: no pool connection in time. */
export function isPrismaPoolTimeout(error: unknown): boolean {
  return hasPrismaCode(error, "P2024");
}

/** Postgres did not answer, rather than refusing the statement. */
export function isPrismaDatabaseUnreachable(error: unknown): boolean {
  return hasPrismaCode(error, "P1001", "P1002", "P1008", "P2024");
}

/** A failure under load or an outage that a later schedule run can clear. */
export function isPrismaRetryableScheduleError(error: unknown): boolean {
  return hasPrismaCode(error, "P1001", "P1002", "P2024", "P2028", "P2034");
}

/** A write conflict, Transaction API error or closed connection. */
export function isPrismaTransientCode(error: unknown): boolean {
  return hasPrismaCode(error, "P2034", "P2028", "P1017");
}

/**
 * A raw statement that lost a deadlock or a serialization race: P2010 with the
 * driver's SQLSTATE. Only that structured code counts: the message quotes data
 * and identifiers of the statement.
 */
export function isPrismaRawQueryConflict(error: unknown): boolean {
  if (!hasPrismaCode(error, "P2010")) return false;
  const sqlState = getDriverSqlState(error);
  return sqlState === "40P01" || sqlState === "40001";
}

/** P2021: table missing; P2022: column missing. */
export function isPrismaMissingSchemaObject(error: unknown): boolean {
  return hasPrismaCode(error, "P2021", "P2022");
}

/**
 * A statement or lock wait ran past its bound (SQLSTATE 57014, 55P03), or
 * Prisma answered a Transaction API error.
 */
export function isPrismaBoundExceeded(error: unknown): boolean {
  const sqlState = getDriverSqlState(error);
  return (
    sqlState === "57014" ||
    sqlState === "55P03" ||
    isPrismaTransactionApiError(error)
  );
}

/** P2028 also covers other failures, including waiting too long to start. */
export function isPrismaTransactionExpired(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    error.code === "P2028" &&
    "message" in error &&
    typeof error.message === "string" &&
    error.message.includes("cannot be executed on an expired transaction.")
  );
}

/**
 * Returns true when Postgres aborted a transaction due to concurrent writes:
 * a serialization failure or a deadlock.
 * Prisma surfaces this as P2034; the pg driver adapter can also raise
 * `DriverAdapterError: TransactionWriteConflict` without a Prisma code.
 */
export function isPrismaTransactionConflict(error: unknown): boolean {
  if (!error || typeof error !== "object") {
    return false;
  }

  if ((error as { code?: unknown }).code === "P2034") {
    return true;
  }

  const message =
    error instanceof Error
      ? error.message
      : typeof (error as { message?: unknown }).message === "string"
        ? (error as { message: string }).message
        : "";

  const name =
    error instanceof Error
      ? error.name
      : typeof (error as { name?: unknown }).name === "string"
        ? (error as { name: string }).name
        : "";

  // Driver adapters (Neon) surface serialization failures either as a bare
  // DriverAdapterError or wrapped in a PrismaClientKnownRequestError whose
  // message embeds it; both are the same retryable condition.
  if (
    /transactionwriteconflict/i.test(message) &&
    (name === "DriverAdapterError" || /driverAdapterError/i.test(message))
  ) {
    return true;
  }
  // Raw queries (SELECT … FOR UPDATE) surface the Postgres serialization
  // failure directly: SQLSTATE 40001, or 40P01 for a deadlock. The driver
  // adapter files both under TransactionWriteConflict.
  return (
    /\b40001\b/.test(message) ||
    /could not serialize access/i.test(message) ||
    /\b40P01\b/.test(message) ||
    /deadlock detected/i.test(message)
  );
}

/** Returns true when Postgres aborted a statement on `lock_timeout` (SQLSTATE 55P03). */
export function isPostgresLockTimeout(error: unknown): boolean {
  if (!error || typeof error !== "object") {
    return false;
  }
  const { code, meta } = error as {
    code?: unknown;
    meta?: {
      code?: unknown;
      driverAdapterError?: { cause?: { originalCode?: unknown } };
    };
  };
  return (
    code === "55P03" ||
    meta?.code === "55P03" ||
    meta?.driverAdapterError?.cause?.originalCode === "55P03"
  );
}

/** A `NOWAIT` or `lock_timeout` refusal (SQLSTATE 55P03). */
export function isPostgresLockNotAvailable(error: unknown): boolean {
  if (isPostgresLockTimeout(error)) return true;
  if (!(error instanceof Error)) return false;
  return /\b55P03\b|could not obtain lock on row/i.test(error.message);
}

/**
 * True when a P2002 is on the `Lock` table's logical key: the unique index
 * `Lock_key_key`, or an exact single-field target `key`. The field matchers
 * below match by substring, and `Lock_pkey` contains `key` too. The pg adapter
 * reports the index in `meta.driverAdapterError.cause.constraint`, and older
 * clients in `meta.target`.
 */
export function isLockKeyUniqueConstraintError(error: unknown): boolean {
  if (!isPrismaUniqueViolation(error)) return false;
  const meta = (
    error as {
      meta?: {
        target?: unknown;
        driverAdapterError?: {
          cause?: { constraint?: { index?: unknown; fields?: unknown } };
        };
      };
    }
  ).meta;
  const constraint = meta?.driverAdapterError?.cause?.constraint;
  const isKeyOnly = (target: unknown) =>
    target === "Lock_key_key" ||
    (Array.isArray(target) && target.length === 1 && target[0] === "key");
  return (
    isKeyOnly(constraint?.index) ||
    isKeyOnly(constraint?.fields) ||
    isKeyOnly(meta?.target)
  );
}

/**
 * The `TaskPaymentClaim` foreign key that refused a User delete, or null.
 */
export function getUserClaimRefusalKey(error: unknown): string | null {
  if (!isPrismaForeignKeyViolation(error)) return null;
  const { meta } = error as {
    meta?: {
      modelName?: unknown;
      driverAdapterError?: {
        cause?: { kind?: unknown; constraint?: { index?: unknown } };
      };
    };
  };
  const cause = meta?.driverAdapterError?.cause;
  const key = cause?.constraint?.index;
  // PostgreSQL 18 reports RestrictViolation instead; it keeps the original 500.
  return meta?.modelName === "User" &&
    cause?.kind === "ForeignKeyConstraintViolation" &&
    (key === "task_payment_claim_transactionId_fkey" ||
      key === "task_payment_claim_refundTransactionId_fkey")
    ? key
    : null;
}

/**
 * Returns true if a Prisma P2002 unique violation targets the given field
 * (alone or as part of a composite unique).
 */
function isPrismaUniqueViolationOnField(
  error: unknown,
  field: string,
): boolean {
  if (!isPrismaUniqueViolation(error)) {
    return false;
  }

  const { meta } = error as {
    meta?: {
      target?: unknown;
      driverAdapterError?: {
        cause?: { constraint?: { fields?: unknown; index?: unknown } };
      };
    };
  };
  // Prisma's pg adapter reports partial unique indexes through the constraint,
  // without meta.target (for example chat_room_personal_directKey_key).
  const constraint = meta?.driverAdapterError?.cause?.constraint;
  const target = meta?.target ?? constraint?.fields ?? constraint?.index;
  if (Array.isArray(target)) {
    return target.includes(field);
  }
  if (typeof target === "string") {
    return target.includes(field);
  }

  return false;
}

/**
 * Returns true if the error is a Prisma unique constraint violation (P2002)
 * on the slug field. Used to map race-condition violations to conflict responses.
 */
export function isSlugUniqueConstraintError(error: unknown): boolean {
  return isPrismaUniqueViolationOnField(error, "slug");
}

/**
 * Returns true if the error is a Prisma unique constraint violation (P2002)
 * on `identifier` (the composite `workspaceId` + `identifier` on Project).
 */
export function isProjectIdentifierUniqueConstraintError(
  error: unknown,
): boolean {
  return isPrismaUniqueViolationOnField(error, "identifier");
}

/**
 * Self-service vendor cap. One non-null createdByUserId per user.
 */
export function isCreatedByUserUniqueConstraintError(error: unknown): boolean {
  return isPrismaUniqueViolationOnField(error, "createdByUserId");
}

/**
 * Returns true if the error is a Prisma unique constraint violation (P2002)
 * on an idempotency ledger's `operationId` (with its workspace).
 */
export function isOperationIdUniqueConstraintError(error: unknown): boolean {
  return isPrismaUniqueViolationOnField(error, "operationId");
}

/**
 * Returns true if the error is a Prisma unique constraint violation (P2002)
 * on `directKey` (including composite `organizationId` + `directKey`).
 */
export function isDirectKeyUniqueConstraintError(error: unknown): boolean {
  return isPrismaUniqueViolationOnField(error, "directKey");
}

/**
 * Returns true if the error is a Prisma unique constraint violation (P2002)
 * on `blockchainIdentifier` (including the composite `network` +
 * `blockchainIdentifier` on TaskPaymentClaim). Scoped on purpose: a bare P2002
 * check would relabel any other unique violation raised in the same
 * transaction as a duplicate payment identifier.
 */
export function isBlockchainIdentifierUniqueConstraintError(
  error: unknown,
): boolean {
  return isPrismaUniqueViolationOnField(error, "blockchainIdentifier");
}

/**
 * Returns true if the error is a Prisma unique constraint violation (P2002)
 * on `idempotencyKey` (the composite `taskId` + `idempotencyKey` on
 * TaskX402Payment). Scoped for the same reason as the blockchainIdentifier
 * matcher: a bare P2002 check would relabel any other unique violation raised
 * in the same transaction as a duplicate payment intent.
 */
export function isIdempotencyKeyUniqueConstraintError(error: unknown): boolean {
  if (isPrismaUniqueViolationOnField(error, "idempotencyKey")) return true;
  const raw = error as {
    code?: string;
    meta?: {
      driverAdapterError?: {
        cause?: {
          originalCode?: string;
          constraint?: { index?: string };
        };
      };
    };
  } | null;
  const cause = raw?.meta?.driverAdapterError?.cause;
  return (
    raw?.code === "P2010" &&
    cause?.originalCode === "23505" &&
    cause.constraint?.index === "task_x402_payment_taskId_idempotencyKey_key"
  );
}

/**
 * Credit bucket @@unique([referenceId, referenceType]): the grant of this
 * reference exists. Scoped so another unique violation in the same
 * transaction is not taken for an earlier grant.
 */
export function isCreditBucketReferenceUniqueConstraintError(
  error: unknown,
): boolean {
  return (
    isPrismaUniqueViolationOnField(error, "referenceId") &&
    isPrismaUniqueViolationOnField(error, "referenceType")
  );
}

/**
 * Member @@unique([userId, organizationId]). Do not treat a personal-workspace
 * unique on `userId` alone as an existing membership.
 */
export function isMemberUserOrganizationUniqueConstraintError(
  error: unknown,
): boolean {
  return (
    isPrismaUniqueViolationOnField(error, "userId") &&
    isPrismaUniqueViolationOnField(error, "organizationId")
  );
}
