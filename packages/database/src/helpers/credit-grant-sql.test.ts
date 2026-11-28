import { describe, expect, it, onTestFinished, vi } from "vitest";

import {
  CreditBucketReferenceType,
  Prisma,
} from "../generated/prisma/client.js";
import { isPrismaUniqueConstraintError } from "../prisma-errors.js";
import { configureSqlTables } from "../sql-tables.js";
import {
  findCreditBucketByReference,
  insertCreditGrant,
} from "./credit-grant-sql.js";

function makeTxMock(
  overrides: {
    executeRaw?: ReturnType<typeof vi.fn>;
    queryRaw?: ReturnType<typeof vi.fn>;
    schema?: string;
    asRootClient?: boolean;
  } = {},
) {
  const executeRaw = overrides.executeRaw ?? vi.fn().mockResolvedValue(1);
  const queryRaw = overrides.queryRaw ?? vi.fn().mockResolvedValue([]);
  return {
    executeRaw,
    queryRaw,
    tx: {
      $executeRaw: executeRaw,
      $queryRaw: queryRaw,
      ...(overrides.asRootClient
        ? {
            $connect: vi.fn(),
            $disconnect: vi.fn(),
          }
        : {}),
      ...(overrides.schema
        ? {
            _engineConfig: {
              adapter: { options: { schema: overrides.schema } },
            },
          }
        : {}),
    } as unknown as Prisma.TransactionClient,
  };
}

const baseParams = {
  amount: 100n,
  userId: null,
  organizationId: "org-1",
  expiresAt: null,
  referenceId: "ref-1",
  referenceType: CreditBucketReferenceType.FREE,
};

describe("credit-grant-sql boundaries and error mapping", () => {
  it("refuses a root Prisma client before running any SQL", async () => {
    const mock = makeTxMock({ asRootClient: true });
    await expect(insertCreditGrant(baseParams, mock.tx)).rejects.toThrow(
      /open transaction/i,
    );
    expect(mock.executeRaw).not.toHaveBeenCalled();
  });

  it("refuses a Preprod network argument or Preprod transaction before running any SQL", async () => {
    onTestFinished(
      configureSqlTables({
        shared: "shared",
        mainnet: "mainnet",
        preprod: "preprod",
        preprodOn: true,
      }),
    );

    const networkMock = makeTxMock();
    await expect(
      insertCreditGrant(
        {
          ...baseParams,
          network: "preprod",
        } as unknown as Parameters<typeof insertCreditGrant>[0],
        networkMock.tx,
      ),
    ).rejects.toThrow(/Mainnet-only/i);
    expect(networkMock.executeRaw).not.toHaveBeenCalled();

    const preprodTxMock = makeTxMock({ schema: "preprod" });
    await expect(
      insertCreditGrant(baseParams, preprodTxMock.tx),
    ).rejects.toThrow(/Mainnet-only/i);
    expect(preprodTxMock.executeRaw).not.toHaveBeenCalled();

    await expect(
      findCreditBucketByReference(
        {
          referenceId: "ref-1",
          referenceType: CreditBucketReferenceType.FREE,
        },
        preprodTxMock.tx,
      ),
    ).rejects.toThrow(/Mainnet-only/i);
    expect(preprodTxMock.queryRaw).not.toHaveBeenCalled();
  });

  it("uses the fixed uuid v7 allocator monotonically and ignores caller-supplied mintId", async () => {
    const pinnedMs = Date.now();
    vi.useFakeTimers({ toFake: ["Date"], now: pinnedMs });
    try {
      const mock = makeTxMock();
      const rogueMint = vi.fn(() => "00000000-0000-4000-8000-000000000000");
      const first = await insertCreditGrant(
        {
          ...baseParams,
          mintId: rogueMint,
        } as unknown as Parameters<typeof insertCreditGrant>[0],
        mock.tx,
      );
      const second = await insertCreditGrant(baseParams, mock.tx);
      expect(rogueMint).not.toHaveBeenCalled();
      expect(first.transactionId[14]).toBe("7");
      expect(first.bucketId[14]).toBe("7");
      expect(first.transactionId < first.bucketId).toBe(true);
      expect(first.bucketId < second.transactionId).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it("maps raw P2010/23505 on credit_bucket_referenceId_referenceType_key to Prisma P2002 and leaves other 23505 errors raw", async () => {
    const bucketDup = new Prisma.PrismaClientKnownRequestError(
      'Raw query failed. Code: `23505`. Message: `duplicate key value violates unique constraint "credit_bucket_referenceId_referenceType_key"`',
      {
        code: "P2010",
        clientVersion: "7.10.1",
        meta: {
          code: "23505",
          message:
            'duplicate key value violates unique constraint "credit_bucket_referenceId_referenceType_key"',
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
      },
    );
    const dupMock = makeTxMock({
      executeRaw: vi
        .fn()
        .mockResolvedValueOnce(1)
        .mockRejectedValueOnce(bucketDup),
    });

    const dupError = await insertCreditGrant(baseParams, dupMock.tx).catch(
      (error: unknown) => error,
    );
    expect(dupError).toBeInstanceOf(Prisma.PrismaClientKnownRequestError);
    const knownDup = dupError as Prisma.PrismaClientKnownRequestError;
    expect(knownDup.code).toBe("P2002");
    expect(isPrismaUniqueConstraintError(knownDup)).toBe(true);
    expect(knownDup.meta?.target).toEqual(["referenceId", "referenceType"]);

    const otherDup = new Prisma.PrismaClientKnownRequestError(
      'Raw query failed. Code: `23505`. Message: `duplicate key value violates unique constraint "organization_pkey"`',
      {
        code: "P2010",
        clientVersion: "7.10.1",
        meta: {
          code: "23505",
          message:
            'duplicate key value violates unique constraint "organization_pkey"',
        },
      },
    );
    expect(isPrismaUniqueConstraintError(otherDup)).toBe(false);
    const otherMock = makeTxMock({
      executeRaw: vi.fn().mockRejectedValueOnce(otherDup),
    });
    await expect(insertCreditGrant(baseParams, otherMock.tx)).rejects.toBe(
      otherDup,
    );
  });

  it("maps raw P2010/23503 on Transaction_userId_fkey to P2025 when requireConnectedUser is true and P2003 otherwise", async () => {
    const missingUserFk = new Prisma.PrismaClientKnownRequestError(
      'Raw query failed. Code: `23503`. Message: `insert or update on table "Transaction" violates foreign key constraint "Transaction_userId_fkey"`',
      {
        code: "P2010",
        clientVersion: "7.10.1",
        meta: {
          code: "23503",
          message:
            'insert or update on table "Transaction" violates foreign key constraint "Transaction_userId_fkey"',
          driverAdapterError: {
            cause: {
              originalCode: "23503",
              kind: "ForeignKeyConstraintViolation",
              constraint: { index: "Transaction_userId_fkey" },
            },
          },
        },
      },
    );

    const connectedMock = makeTxMock({
      executeRaw: vi.fn().mockRejectedValueOnce(missingUserFk),
    });
    const connectedError = await insertCreditGrant(
      {
        ...baseParams,
        userId: "missing-user",
        organizationId: null,
        requireConnectedUser: true,
      },
      connectedMock.tx,
    ).catch((error: unknown) => error);
    expect(connectedError).toBeInstanceOf(Prisma.PrismaClientKnownRequestError);
    expect((connectedError as Prisma.PrismaClientKnownRequestError).code).toBe(
      "P2025",
    );

    const scalarMock = makeTxMock({
      executeRaw: vi.fn().mockRejectedValueOnce(missingUserFk),
    });
    const scalarError = await insertCreditGrant(
      {
        ...baseParams,
        userId: "missing-user",
        organizationId: null,
      },
      scalarMock.tx,
    ).catch((error: unknown) => error);
    expect(scalarError).toBeInstanceOf(Prisma.PrismaClientKnownRequestError);
    expect((scalarError as Prisma.PrismaClientKnownRequestError).code).toBe(
      "P2003",
    );
  });
});
