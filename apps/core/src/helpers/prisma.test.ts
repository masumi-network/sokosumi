import { isPrismaUniqueViolation } from "@sokosumi/database/prisma-unique-violation";
import { describe, expect, it } from "vitest";

import * as coreErrors from "@/helpers/prisma";

const prismaErrors = { ...coreErrors, isPrismaUniqueViolation };

describe("requireWrittenRow", () => {
  it("returns the written row", () => {
    const row = { id: "row" };
    expect(prismaErrors.requireWrittenRow(row)).toBe(row);
  });

  it.each([null, undefined])("refuses %s as record not found", (row) => {
    expect(() => prismaErrors.requireWrittenRow(row)).toThrow(
      expect.objectContaining({ code: "P2025" }),
    );
  });
});

describe("isPrismaForeignKeyViolation", () => {
  it("detects Prisma P2003 foreign-key errors", () => {
    expect(
      prismaErrors.isPrismaForeignKeyViolation(
        Object.assign(new Error("Foreign key constraint failed"), {
          code: "P2003",
        }),
      ),
    ).toBe(true);
  });

  it("ignores unrelated errors", () => {
    expect(
      prismaErrors.isPrismaForeignKeyViolation(new Error("connection lost")),
    ).toBe(false);
    expect(
      prismaErrors.isPrismaForeignKeyViolation(
        Object.assign(new Error("unique"), { code: "P2002" }),
      ),
    ).toBe(false);
  });
});

describe("isPrismaRecordNotFoundError", () => {
  it("detects Prisma P2025 record-not-found errors", () => {
    expect(
      prismaErrors.isPrismaRecordNotFoundError(
        Object.assign(new Error("No record was found for an update."), {
          code: "P2025",
        }),
      ),
    ).toBe(true);
  });

  it("ignores unrelated errors", () => {
    expect(
      prismaErrors.isPrismaRecordNotFoundError(new Error("connection lost")),
    ).toBe(false);
    expect(
      prismaErrors.isPrismaRecordNotFoundError(
        Object.assign(new Error("unique"), { code: "P2002" }),
      ),
    ).toBe(false);
  });
});

describe("isPrismaTransactionConflict", () => {
  it("detects Prisma P2034 serialization failures", () => {
    expect(
      prismaErrors.isPrismaTransactionConflict(
        Object.assign(new Error("serialization failure"), { code: "P2034" }),
      ),
    ).toBe(true);
  });

  it("detects DriverAdapterError write conflicts", () => {
    expect(
      prismaErrors.isPrismaTransactionConflict(
        Object.assign(new Error("TransactionWriteConflict"), {
          name: "DriverAdapterError",
        }),
      ),
    ).toBe(true);
  });

  it("ignores unrelated errors", () => {
    expect(
      prismaErrors.isPrismaTransactionConflict(new Error("connection lost")),
    ).toBe(false);
  });
});

describe("isProjectIdentifierUniqueConstraintError", () => {
  it("detects a P2002 on the composite workspace identifier", () => {
    expect(
      prismaErrors.isProjectIdentifierUniqueConstraintError({
        code: "P2002",
        meta: { target: ["workspaceId", "identifier"] },
      }),
    ).toBe(true);
  });

  it("detects the driver-adapter constraint shape", () => {
    expect(
      prismaErrors.isProjectIdentifierUniqueConstraintError({
        code: "P2002",
        meta: {
          driverAdapterError: {
            cause: {
              constraint: { fields: ["workspaceId", "identifier"] },
            },
          },
        },
      }),
    ).toBe(true);
  });

  it("ignores other unique violations", () => {
    expect(
      prismaErrors.isProjectIdentifierUniqueConstraintError({
        code: "P2002",
        meta: { target: ["slug"] },
      }),
    ).toBe(false);
    expect(
      prismaErrors.isProjectIdentifierUniqueConstraintError(new Error("boom")),
    ).toBe(false);
  });
});

describe("isPrismaUniqueViolation", () => {
  it("detects Prisma P2002 and ignores raw SQL P2010/23505 globally", () => {
    expect(prismaErrors.isPrismaUniqueViolation({ code: "P2002" })).toBe(true);
    expect(
      prismaErrors.isPrismaUniqueViolation({
        code: "P2010",
        meta: {
          code: "23505",
          driverAdapterError: {
            cause: {
              originalCode: "23505",
              kind: "UniqueConstraintViolation",
              constraint: { index: "organization_pkey" },
            },
          },
        },
      }),
    ).toBe(false);
  });
});

describe("isCreditBucketReferenceUniqueConstraintError", () => {
  it("detects Prisma P2002 on referenceId + referenceType", () => {
    expect(
      prismaErrors.isCreditBucketReferenceUniqueConstraintError({
        code: "P2002",
        meta: { target: ["referenceId", "referenceType"] },
      }),
    ).toBe(true);
  });

  it("ignores raw SQL P2010 and other P2002 constraints", () => {
    expect(
      prismaErrors.isCreditBucketReferenceUniqueConstraintError({
        code: "P2010",
        meta: {
          driverAdapterError: {
            cause: {
              originalCode: "23505",
              kind: "UniqueConstraintViolation",
              constraint: {
                index: "credit_bucket_referenceId_referenceType_key",
              },
            },
          },
        },
      }),
    ).toBe(false);
    expect(
      prismaErrors.isCreditBucketReferenceUniqueConstraintError({
        code: "P2002",
        meta: { target: ["id"] },
      }),
    ).toBe(false);
  });
});

describe("isPostgresLockTimeout", () => {
  it("matches SQLSTATE 55P03 on direct and driver-adapter errors", () => {
    expect(prismaErrors.isPostgresLockTimeout({ code: "55P03" })).toBe(true);
    expect(
      prismaErrors.isPostgresLockTimeout({
        code: "P2010",
        meta: { driverAdapterError: { cause: { originalCode: "55P03" } } },
      }),
    ).toBe(true);
  });

  it("ignores message text without SQLSTATE 55P03", () => {
    expect(
      prismaErrors.isPostgresLockTimeout(
        new Error("canceling statement due to lock timeout"),
      ),
    ).toBe(false);
    expect(prismaErrors.isPostgresLockTimeout(null)).toBe(false);
  });
});

/** A model query's error: Prisma's own code, with the driver error in `meta`. */
function model(code: string, meta?: object) {
  return Object.assign(new Error(`model query failed ${code}`), {
    name: "PrismaClientKnownRequestError",
    code,
    meta,
  });
}

/** A raw query's error: P2010, the SQLSTATE only in the driver error. */
function raw(sqlState: string, cause: object = {}) {
  return Object.assign(
    new Error(`Raw query failed. Code: \`${sqlState}\`. Message: \`x\``),
    {
      name: "PrismaClientKnownRequestError",
      code: "P2010",
      meta: {
        driverAdapterError: { cause: { originalCode: sqlState, ...cause } },
      },
    },
  );
}

const target = (...fields: string[]) => model("P2002", { target: fields });
const rawUnique = (index: string) => raw("23505", { constraint: { index } });
const claimRefusal = {
  modelName: "User",
  driverAdapterError: {
    cause: {
      kind: "ForeignKeyConstraintViolation",
      constraint: { index: "task_payment_claim_transactionId_fkey" },
    },
  },
};

type Predicate = Exclude<
  keyof typeof prismaErrors,
  | "getPrismaErrorCode"
  | "getDriverSqlState"
  | "getUserClaimRefusalKey"
  | "requireWrittenRow"
>;

// Per helper: a model-query error it accepts, a raw-query error, and its answer
// to that one. Keyed by export name, so a new helper does not compile without a row.
const cases: Record<Predicate, [Error, Error, boolean]> = {
  isPrismaUniqueViolation: [model("P2002"), raw("23505"), false],
  isPrismaRecordNotFoundError: [model("P2025"), raw("P0002"), false],
  isPrismaForeignKeyViolation: [model("P2003"), raw("23503"), false],
  isPrismaRequiredRelationViolation: [model("P2014"), raw("23502"), false],
  isPrismaTransactionApiError: [model("P2028"), raw("25P02"), false],
  isPrismaTransactionExpired: [
    Object.assign(model("P2028"), {
      message: "A query cannot be executed on an expired transaction.",
    }),
    raw("25P02"),
    false,
  ],
  isPrismaPoolTimeout: [model("P2024"), raw("53300"), false],
  isPrismaDatabaseUnreachable: [model("P1001"), raw("08006"), false],
  isPrismaRetryableScheduleError: [model("P2034"), raw("40001"), false],
  isPrismaTransientCode: [model("P2034"), raw("40001"), false],
  isPrismaRawQueryConflict: [raw("40P01"), raw("40001"), true],
  isPrismaTransactionConflict: [model("P2034"), raw("40001"), true],
  isPrismaMissingSchemaObject: [model("P2021"), raw("42P01"), false],
  isPrismaBoundExceeded: [model("P2028"), raw("57014"), true],
  isPostgresLockTimeout: [model("55P03"), raw("55P03"), true],
  isPostgresLockNotAvailable: [model("55P03"), raw("55P03"), true],
  isSlugUniqueConstraintError: [
    target("slug"),
    rawUnique("organization_slug_key"),
    false,
  ],
  isProjectIdentifierUniqueConstraintError: [
    target("workspaceId", "identifier"),
    rawUnique("project_workspaceId_identifier_key"),
    false,
  ],
  isCreatedByUserUniqueConstraintError: [
    target("createdByUserId"),
    rawUnique("vendor_createdByUserId_key"),
    false,
  ],
  isOperationIdUniqueConstraintError: [
    target("operationId"),
    rawUnique("ledger_operationId_key"),
    false,
  ],
  isDirectKeyUniqueConstraintError: [
    target("directKey"),
    rawUnique("chat_room_personal_directKey_key"),
    false,
  ],
  isBlockchainIdentifierUniqueConstraintError: [
    target("network", "blockchainIdentifier"),
    rawUnique("task_payment_claim_network_blockchainIdentifier_key"),
    false,
  ],
  isIdempotencyKeyUniqueConstraintError: [
    target("taskId", "idempotencyKey"),
    rawUnique("task_x402_payment_taskId_idempotencyKey_key"),
    true,
  ],
  isCreditBucketReferenceUniqueConstraintError: [
    target("referenceId", "referenceType"),
    rawUnique("credit_bucket_referenceId_referenceType_key"),
    false,
  ],
  isMemberUserOrganizationUniqueConstraintError: [
    target("userId", "organizationId"),
    rawUnique("member_userId_organizationId_key"),
    false,
  ],
  isLockKeyUniqueConstraintError: [
    model("P2002", {
      driverAdapterError: { cause: { constraint: { index: "Lock_key_key" } } },
    }),
    rawUnique("Lock_key_key"),
    false,
  ],
};

describe.each(Object.entries(cases))(
  "%s",
  (name, [modelError, rawError, rawAnswer]) => {
    const helper = prismaErrors[name as Predicate];

    it("accepts the model-query shape", () => {
      expect(helper(modelError)).toBe(true);
    });

    it("answers the raw-query shape", () => {
      expect(helper(rawError)).toBe(rawAnswer);
    });

    it("refuses values that are no database error", () => {
      expect(helper(null)).toBe(false);
      expect(helper(new Error("boom"))).toBe(false);
    });
  },
);

describe("error readers", () => {
  it("read the Prisma code and the driver SQLSTATE of both shapes", () => {
    expect(prismaErrors.getPrismaErrorCode(model("P2002"))).toBe("P2002");
    expect(prismaErrors.getPrismaErrorCode(raw("23505"))).toBe("P2010");
    expect(prismaErrors.getDriverSqlState(model("P2002"))).toBeNull();
    expect(prismaErrors.getDriverSqlState(raw("23505"))).toBe("23505");
  });

  it("name the payment claim that refused a User delete on the model shape only", () => {
    expect(
      prismaErrors.getUserClaimRefusalKey(model("P2003", claimRefusal)),
    ).toBe("task_payment_claim_transactionId_fkey");
    expect(
      prismaErrors.getUserClaimRefusalKey(
        raw("23503", claimRefusal.driverAdapterError.cause),
      ),
    ).toBeNull();
  });
});
