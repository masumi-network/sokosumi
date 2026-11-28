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
  const queryRaw =
    overrides.queryRaw ?? vi.fn().mockResolvedValue([{ id: "row-id" }]);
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

  it("returns P2002 and deletes the uncommitted Transaction when ON CONFLICT DO NOTHING inserts zero rows, leaving unrelated raw 23505 errors untouched", async () => {
    const dupMock = makeTxMock({
      queryRaw: vi
        .fn()
        .mockResolvedValueOnce([{ id: "tx-1" }])
        .mockResolvedValueOnce([]),
    });

    const dupError = await insertCreditGrant(baseParams, dupMock.tx).catch(
      (error: unknown) => error,
    );
    expect(dupError).toBeInstanceOf(Prisma.PrismaClientKnownRequestError);
    const knownDup = dupError as Prisma.PrismaClientKnownRequestError;
    expect(knownDup.code).toBe("P2002");
    expect(isPrismaUniqueConstraintError(knownDup)).toBe(true);
    expect(knownDup.meta?.target).toEqual(["referenceId", "referenceType"]);
    expect(dupMock.executeRaw).toHaveBeenCalledOnce();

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
      queryRaw: vi.fn().mockRejectedValueOnce(otherDup),
    });
    await expect(insertCreditGrant(baseParams, otherMock.tx)).rejects.toBe(
      otherDup,
    );
  });

  it("raises P2025 or P2003 without a failing SQL statement when user, organization, or project is missing", async () => {
    const connectedMock = makeTxMock({
      queryRaw: vi.fn().mockResolvedValueOnce([]),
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
    expect(connectedMock.executeRaw).not.toHaveBeenCalled();

    const scalarUserMock = makeTxMock({
      queryRaw: vi.fn().mockResolvedValueOnce([]),
    });
    const scalarUserError = await insertCreditGrant(
      {
        ...baseParams,
        userId: "missing-user",
        organizationId: null,
      },
      scalarUserMock.tx,
    ).catch((error: unknown) => error);
    expect(scalarUserError).toBeInstanceOf(
      Prisma.PrismaClientKnownRequestError,
    );
    expect((scalarUserError as Prisma.PrismaClientKnownRequestError).code).toBe(
      "P2003",
    );
    expect(
      (scalarUserError as Prisma.PrismaClientKnownRequestError).meta
        ?.field_name,
    ).toBe("Transaction_userId_fkey");

    const missingOrgMock = makeTxMock({
      queryRaw: vi.fn().mockResolvedValueOnce([]),
    });
    const missingOrgError = await insertCreditGrant(
      {
        ...baseParams,
        userId: null,
        organizationId: "missing-org",
      },
      missingOrgMock.tx,
    ).catch((error: unknown) => error);
    expect(missingOrgError).toBeInstanceOf(
      Prisma.PrismaClientKnownRequestError,
    );
    expect((missingOrgError as Prisma.PrismaClientKnownRequestError).code).toBe(
      "P2003",
    );
    expect(
      (missingOrgError as Prisma.PrismaClientKnownRequestError).meta
        ?.field_name,
    ).toBe("Transaction_organizationId_fkey");

    const missingProjectMock = makeTxMock({
      queryRaw: vi
        .fn()
        .mockResolvedValueOnce([{ id: "tx-1" }])
        .mockResolvedValueOnce([])
        .mockResolvedValueOnce([]),
    });
    const missingProjectError = await insertCreditGrant(
      {
        ...baseParams,
        projectId: "00000000-0000-4000-8000-000000000099",
      },
      missingProjectMock.tx,
    ).catch((error: unknown) => error);
    expect(missingProjectError).toBeInstanceOf(
      Prisma.PrismaClientKnownRequestError,
    );
    expect(
      (missingProjectError as Prisma.PrismaClientKnownRequestError).code,
    ).toBe("P2003");
    expect(
      (missingProjectError as Prisma.PrismaClientKnownRequestError).meta
        ?.field_name,
    ).toBe("credit_bucket_projectId_fkey");
    expect(missingProjectMock.executeRaw).toHaveBeenCalledOnce();
  });
});
