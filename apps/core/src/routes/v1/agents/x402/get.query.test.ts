// Enable the Preprod request scope without discarding the rest of the config —
// modules loaded through the route's import graph (Stripe client via
// lib/auth) read other env keys at module load.
import "@/test-fixtures/preprod-env";
import { configureSqlTables } from "@sokosumi/database/sql-tables";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  BASE_SEPOLIA,
  createAgentRow,
  createApp,
  createCreditCostRow,
  createReadinessRow,
  createRelationRows,
  PAY_TO,
  relationSql,
  USDC_ADDRESS,
} from "./__tests__/fixtures/get.fixtures";

/**
 * How the listing ASKS Postgres for its page: pagination bounds, the cursor
 * and its tiebreak, relation ordering, the shared snapshot, and the narrowed
 * column set. The per-agent fail-closed gates, authorization, and drop
 * logging live in `get.test.ts`.
 */
const {
  agentCountMock,
  agentFindManyMock,
  creditCostFindManyMock,
  prismaTransactionMock,
  queryRawMock,
  syncMetadataFindUniqueMock,
} = vi.hoisted(() => ({
  agentCountMock: vi.fn(),
  agentFindManyMock: vi.fn(),
  creditCostFindManyMock: vi.fn(),
  prismaTransactionMock: vi.fn(),
  queryRawMock: vi.fn(),
  syncMetadataFindUniqueMock: vi.fn(),
}));

vi.mock("@/lib/db/prisma", () => {
  const network = {
    agent: { findMany: agentFindManyMock, count: agentCountMock },
    creditCost: { findMany: creditCostFindManyMock },
    // A spy, not a bare passthrough: the snapshot's ISOLATION LEVEL is the
    // second argument, and a mock that discarded it left the option free to
    // delete with every test still green.
    $queryRaw: queryRawMock,
    $transaction: (...args: unknown[]) =>
      prismaTransactionMock(...args, network),
  };
  // The shared side holds no Network model: the list reads those through
  // its scope's Network client.
  return {
    default: { syncMetadata: { findUnique: syncMetadataFindUniqueMock } },
    networkPrisma: () => network,
  };
});

describe("GET /agents?kind=x402 catalog query", () => {
  // The relation statement names Preprod's tables, which the mocked client
  // module leaves unconfigured. The returned restore runs after each test.
  beforeEach(() =>
    configureSqlTables({
      shared: "shared",
      mainnet: "mainnet",
      preprod: "preprod",
      preprodOn: true,
    }),
  );

  beforeEach(() => {
    vi.clearAllMocks();

    // Interactive form: the callback runs against the transaction client,
    // whose relation statement answers for the page findMany returned.
    prismaTransactionMock.mockImplementation(
      async (
        callback: (tx: unknown) => Promise<unknown>,
        _options: unknown,
        tx: unknown,
      ) => callback(tx),
    );
    queryRawMock.mockImplementation(async () =>
      createRelationRows(await agentFindManyMock.mock.results.at(-1)?.value),
    );
    syncMetadataFindUniqueMock.mockResolvedValue(
      createReadinessRow([
        {
          caip2Network: BASE_SEPOLIA,
          asset: USDC_ADDRESS,
          evmWalletId: "wallet-1",
        },
      ]),
    );
    creditCostFindManyMock.mockResolvedValue([
      // 2 credits per whole USDC.
      createCreditCostRow(
        `${BASE_SEPOLIA}/erc20:${USDC_ADDRESS}`,
        2n * 10n ** 10n,
      ),
    ]);
    agentFindManyMock.mockResolvedValue([createAgentRow()]);
    agentCountMock.mockResolvedValue(1);
  });

  it("queries every online X402 and OpenAPI entry on Preprod", async () => {
    const app = createApp();

    const response = await app.request("http://localhost/?kind=x402");

    expect(response.status).toBe(200);
    expect(agentFindManyMock).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          OR: [
            {
              type: "X402",
              x402ResourcesUrl: { not: null },
            },
            {
              type: "OPEN_API",
              openApiSpecUrl: { not: null },
              paymentSources: {
                some: {
                  scheme: { not: null },
                },
              },
            },
          ],
          status: "ONLINE",
        },
      }),
    );
    expect(relationSql(queryRawMock.mock.calls[0])).toContain(
      `s."scheme" IS NOT NULL`,
    );
  });

  it("requires curated agents in the Mainnet catalog query", async () => {
    // The query shape is the subject: an empty Mainnet page drops nothing.
    agentFindManyMock.mockResolvedValue([]);
    agentCountMock.mockResolvedValue(0);
    const app = createApp({ network: "mainnet" });

    // A later page: the first page that holds every match is its own count.
    const response = await app.request(
      "http://localhost/?kind=x402&cursor=agent_x402_0",
    );

    expect(response.status).toBe(200);
    expect(agentFindManyMock).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          status: "ONLINE",
          isShown: true,
        }),
      }),
    );
    expect(agentCountMock).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ isShown: true }),
      }),
    );
  });

  it("bounds the catalog page and reports pagination metadata", async () => {
    // Registry entries are third-party-created. Without a bound, one listing
    // call loads every X402 agent with every payment source and amount row.
    const app = createApp();

    const response = await app.request("http://localhost/?kind=x402");

    expect(response.status).toBe(200);
    const query = agentFindManyMock.mock.calls[0]?.[0];
    // One over the page size is how the next-page probe works.
    expect(query.take).toBe(21);
    expect(query.cursor).toBeUndefined();
    expect(query.skip).toBeUndefined();
    const body = (await response.json()) as {
      meta: { pagination: unknown };
    };
    expect(body.meta.pagination).toEqual({
      cursor: null,
      limit: 20,
      total: 1,
      nextCursor: null,
    });
  });

  it("hands back a next cursor keyed on the raw page, not the payable subset", async () => {
    // Cursoring off the FILTERED list would park the cursor on a dropped
    // agent forever. The last RAW row of the page is the cursor.
    const rawPage = Array.from({ length: 3 }, (_, index) =>
      createAgentRow({
        id: `agent_x402_${index}`,
        // Only the first is payable; the rest must still advance the cursor.
        paymentSources:
          index === 0
            ? undefined
            : [
                {
                  sourceIndex: 0,
                  network: BASE_SEPOLIA,
                  payTo: PAY_TO,
                  pricingType: "FIXED",
                  scheme: "upto",
                  amounts: [
                    { unit: USDC_ADDRESS, amount: 250000n, decimals: 6 },
                  ],
                },
              ],
      }),
    );
    agentFindManyMock.mockResolvedValue(rawPage);
    agentCountMock.mockResolvedValue(9);
    const app = createApp();

    const response = await app.request("http://localhost/?kind=x402&limit=2");

    expect(response.status).toBe(200);
    expect(agentFindManyMock.mock.calls[0]?.[0].take).toBe(3);
    const body = (await response.json()) as {
      data: { id: string }[];
      meta: {
        pagination: { limit: number; total: number; nextCursor: string };
      };
    };
    expect(body.data.map((agent) => agent.id)).toEqual(["agent_x402_0"]);
    expect(body.data).toHaveLength(1);
    expect(body.meta.pagination).toEqual({
      cursor: null,
      limit: 2,
      // Candidate count, not listed count — one payable item, nine rows.
      total: 9,
      // Second raw row of the page, even though it was dropped.
      nextCursor: "agent_x402_1",
    });
  });

  it("resumes from a supplied cursor", async () => {
    const app = createApp();

    const response = await app.request(
      "http://localhost/?kind=x402&cursor=agent_x402_0&limit=5",
    );

    expect(response.status).toBe(200);
    const query = agentFindManyMock.mock.calls[0]?.[0];
    expect(query.cursor).toEqual({ id: "agent_x402_0" });
    // Skip the cursor row itself.
    expect(query.skip).toBe(1);
    expect(query.take).toBe(6);
  });

  it("rejects a limit above the maximum instead of honouring it", async () => {
    const app = createApp();

    const response = await app.request(
      "http://localhost/?kind=x402&limit=5000",
    );

    expect(response.status).toBe(422);
    expect(agentFindManyMock).not.toHaveBeenCalled();
  });

  it("orders amount rows deterministically so row identity is stable", async () => {
    // Unordered, the relation comes back in Postgres heap order and the
    // listing's "first row for this asset" can disagree with the pay
    // endpoint's — the same triple resolving to two different prices.
    const app = createApp();

    const response = await app.request("http://localhost/?kind=x402");

    expect(response.status).toBe(200);
    const sql = relationSql(queryRawMock.mock.calls[0]);
    expect(sql).toContain(`ORDER BY m."unit", m."id"`);
    expect(sql).toContain(`ORDER BY s."sourceIndex"`);
    expect(sql).toContain(`s."scheme" IS NOT NULL`);
  });

  it("reads the page, its count and its relations in one repeatable-read snapshot", async () => {
    // Page, count and relations are separate statements. At READ COMMITTED a
    // registry replay committing between them returns a FIXED payment source
    // whose amount rows are already gone, so the listing advertises a price
    // whose row no longer exists — listed but unpayable, the one invariant
    // this route exists to hold. Only the page's ids are worked out between
    // the statements, so the connection waits on no other application code.
    const app = createApp();

    const response = await app.request(
      "http://localhost/?kind=x402&cursor=agent_x402_0",
    );

    expect(response.status).toBe(200);
    // The real AGENT_PRICING_READ_TRANSACTION_OPTIONS — this file does not
    // mock @/helpers/agent — so the literal pins the shipped value.
    expect(prismaTransactionMock).toHaveBeenCalledTimes(1);
    expect(prismaTransactionMock).toHaveBeenCalledWith(
      expect.any(Function),
      { isolationLevel: "RepeatableRead" },
      expect.anything(),
    );
    expect(agentFindManyMock).toHaveBeenCalledTimes(1);
    expect(agentCountMock).toHaveBeenCalledTimes(1);
    expect(queryRawMock).toHaveBeenCalledTimes(1);
  });

  it("breaks the non-unique catalog order with a unique id tiebreak", async () => {
    // `agentOrderBy` is (jobCount desc, createdAt desc) and neither column is
    // unique. Cursor pagination resolves the cursor row's sort key and reads
    // on from there, so without a unique final key agents sharing a
    // (jobCount, createdAt) can be skipped or repeated across pages — a
    // payable agent that no amount of paging ever reveals.
    const app = createApp();

    const response = await app.request("http://localhost/?kind=x402");

    expect(response.status).toBe(200);
    expect(agentFindManyMock).toHaveBeenCalledWith(
      expect.objectContaining({
        orderBy: [{ jobCount: "desc" }, { createdAt: "desc" }, { id: "desc" }],
      }),
    );
  });

  it("includes metadata overrides needed by both rails", async () => {
    const app = createApp();

    const response = await app.request("http://localhost/?kind=x402");

    expect(response.status).toBe(200);
    expect(relationSql(queryRawMock.mock.calls[0])).toContain(
      "AgentMetadataOverride",
    );
  });
});
