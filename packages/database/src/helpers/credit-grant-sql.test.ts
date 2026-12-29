import { runInNewContext } from "node:vm";

import { describe, expect, it, onTestFinished, vi } from "vitest";
import { PrismaRaw } from "../client.js";
import {
  CreditBucketReferenceType,
  Prisma,
} from "../generated/prisma/client.js";
import { configureSqlTables } from "../sql-tables.js";
import {
  findCreditBucketByReference,
  insertCreditGrant,
} from "./credit-grant-sql.js";
import { isPrismaUniqueViolation } from "./prisma-unique-violation.js";

/** The one row the grant statement answers; granted unless overridden. */
function statementRow(overrides: Record<string, unknown> = {}) {
  return {
    transactionUserOk: true,
    organizationOk: true,
    bucketUserOk: true,
    projectOk: true,
    referenceTaken: false,
    bucketId: "bucket-id",
    ...overrides,
  };
}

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
    overrides.queryRaw ?? vi.fn().mockResolvedValue([statementRow()]);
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

function constraintOf(error: Prisma.PrismaClientKnownRequestError) {
  return (
    error.meta as {
      driverAdapterError?: { cause?: { constraint?: { index?: string } } };
    }
  ).driverAdapterError?.cause?.constraint?.index;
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
    expect(mock.queryRaw).not.toHaveBeenCalled();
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
    expect(networkMock.queryRaw).not.toHaveBeenCalled();

    const preprodTxMock = makeTxMock({ schema: "preprod" });
    await expect(
      insertCreditGrant(baseParams, preprodTxMock.tx),
    ).rejects.toThrow(/Mainnet-only/i);
    expect(preprodTxMock.queryRaw).not.toHaveBeenCalled();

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

  it("sends one statement and answers each outcome from its row, in today's layout's order", async () => {
    const cases: Array<{
      name: string;
      params?: Partial<Parameters<typeof insertCreditGrant>[0]>;
      row: Record<string, unknown>;
      code: string | null;
      field?: string;
    }> = [
      { name: "granted", row: {}, code: null },
      {
        name: "missing connected user",
        params: {
          userId: "u",
          organizationId: null,
          requireConnectedUser: true,
        },
        row: {
          transactionUserOk: false,
          bucketUserOk: false,
          bucketId: null,
          referenceTaken: true,
        },
        code: "P2025",
      },
      {
        name: "missing scalar user",
        params: { userId: "u", organizationId: null },
        row: { transactionUserOk: false, bucketUserOk: false, bucketId: null },
        code: "P2003",
        field: "Transaction_userId_fkey",
      },
      {
        name: "missing organization",
        row: { organizationOk: false, bucketId: null, referenceTaken: true },
        code: "P2003",
        field: "Transaction_organizationId_fkey",
      },
      {
        name: "proposed and not inserted: a conflict on the reference",
        row: { bucketId: null },
        code: "P2002",
      },
      {
        name: "missing Project with the reference taken",
        row: { projectOk: false, bucketId: null, referenceTaken: true },
        code: "P2002",
      },
      {
        name: "missing Project, reference free",
        row: { projectOk: false, bucketId: null },
        code: "P2003",
        field: "credit_bucket_projectId_fkey",
      },
      {
        name: "missing distinct bucket user, reference free",
        row: { bucketUserOk: false, bucketId: null },
        code: "P2003",
        field: "credit_bucket_userId_fkey",
      },
    ];
    for (const entry of cases) {
      const mock = makeTxMock({
        queryRaw: vi.fn().mockResolvedValueOnce([statementRow(entry.row)]),
      });
      const answer = await insertCreditGrant(
        { ...baseParams, ...entry.params },
        mock.tx,
      ).catch((error: unknown) => error);
      expect(mock.queryRaw, entry.name).toHaveBeenCalledOnce();
      expect(mock.executeRaw, entry.name).not.toHaveBeenCalled();
      if (entry.code === null) {
        expect(answer, entry.name).toHaveProperty("bucketId");
        continue;
      }
      expect(answer, entry.name).toBeInstanceOf(
        Prisma.PrismaClientKnownRequestError,
      );
      const known = answer as Prisma.PrismaClientKnownRequestError;
      expect(known.code, entry.name).toBe(entry.code);
      if (entry.code === "P2002") {
        expect(isPrismaUniqueViolation(known)).toBe(true);
        expect(constraintOf(known)).toBe(
          "credit_bucket_referenceId_referenceType_key",
        );
      }
      if (entry.field) {
        expect(constraintOf(known), entry.name).toBe(entry.field);
      }
    }
  });

  it("refuses an invalid date or a non-BigInt amount as Prisma does, before any statement", async () => {
    for (const params of [
      { expiresAt: new Date(Number.NaN) },
      { activatesAt: new Date("not a date") },
      { amount: 100 as unknown as bigint },
      // Outside the helper's contract, though Prisma's create would take them.
      { expiresAt: "2026-12-01T00:00:00.000Z" as unknown as Date },
      { amount: 100 as unknown as bigint, expiresAt: new Date() },
      { expiresAt: { [Symbol.toStringTag]: "Date" } as unknown as Date },
    ]) {
      const mock = makeTxMock();
      await expect(
        insertCreditGrant({ ...baseParams, ...params }, mock.tx),
      ).rejects.toBeInstanceOf(Prisma.PrismaClientValidationError);
      expect(mock.queryRaw).not.toHaveBeenCalled();
    }
  });

  it("binds a genuine Date from another realm as a local Date", async () => {
    const foreign = runInNewContext(
      'new Date("2026-12-01T00:00:00.000Z")',
    ) as Date;
    expect(foreign instanceof Date).toBe(false);
    const mock = makeTxMock();
    await insertCreditGrant(
      { ...baseParams, expiresAt: foreign, activatesAt: foreign },
      mock.tx,
    );
    expect(mock.queryRaw).toHaveBeenCalledTimes(1);
    const binds = mock.queryRaw.mock.calls[0]?.slice(1) ?? [];
    const dates = binds.filter((value) => value instanceof Date) as Date[];
    expect(dates.filter((d) => d.getTime() === foreign.getTime())).toHaveLength(
      2,
    );
  });

  // A column added to either model must be written here, as Prisma's create
  // writes its default on today's layout: fails instead of going missing on split.
  it("writes every CreditBucket and Transaction column", async () => {
    const mock = makeTxMock();
    await insertCreditGrant(
      { ...baseParams, grantedByUserId: "admin_1" },
      mock.tx,
    );
    // Rendered, so a column spliced in as a fragment is read too.
    const [strings, ...values] = mock.queryRaw.mock.calls[0] as unknown as [
      TemplateStringsArray,
      ...unknown[],
    ];
    const text: string = PrismaRaw.sql(strings, ...values).sql;
    const inserted = [...text.matchAll(/INSERT INTO[^(]*\(([^)]*)\)/g)].map(
      (match) =>
        (match[1] ?? "")
          .split(",")
          .map((column) => column.trim().replaceAll('"', ""))
          .sort(),
    );
    expect(inserted).toEqual([
      // consumedCents starts at its default 0; only its trigger writes it.
      Object.values(Prisma.CreditBucketScalarFieldEnum)
        .filter((column) => column !== "consumedCents")
        .sort(),
      Object.values(Prisma.TransactionScalarFieldEnum).sort(),
    ]);
  });
});
