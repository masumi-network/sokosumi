import { OpenAPIHono } from "@hono/zod-openapi";
import { PricingType } from "@sokosumi/database";
import { expectConsole } from "@sokosumi/utils/test-console";
import { beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { formatZodErrorMessage, unprocessableEntity } from "@/helpers/error";
import { expectCoreLogWhys } from "@/test/core-log";
import mountGetAgents from "./get";
import { relationSql } from "./x402/__tests__/fixtures/get.fixtures";

const {
  agentCountMock,
  agentFindManyMock,
  buildAvailableAgentWhereClauseMock,
  getAgentCostMock,
  getAgentAuthorImageMock,
  getAgentDescriptionMock,
  getAgentIconMock,
  getAgentImageMock,
  getAgentNameMock,
  getX402AgentCatalogWhereMock,
  prismaTransactionMock,
  queryRawMock,
} = vi.hoisted(() => ({
  agentCountMock: vi.fn(),
  agentFindManyMock: vi.fn(),
  buildAvailableAgentWhereClauseMock: vi.fn(),
  getAgentCostMock: vi.fn(),
  getAgentAuthorImageMock: vi.fn(),
  getAgentDescriptionMock: vi.fn(),
  getAgentIconMock: vi.fn(),
  getAgentImageMock: vi.fn(),
  getAgentNameMock: vi.fn(),
  getX402AgentCatalogWhereMock: vi.fn(),
  prismaTransactionMock: vi.fn(),
  queryRawMock: vi.fn(),
}));

vi.mock("@/helpers/agent", () => ({
  getAgentAuthorImage: getAgentAuthorImageMock,
  getAgentDescription: getAgentDescriptionMock,
  getAgentIcon: getAgentIconMock,
  getAgentImage: getAgentImageMock,
  getAgentName: getAgentNameMock,
}));

vi.mock("@/lib/agent-catalog/availability", async (load) => ({
  ...(await load<typeof import("@/lib/agent-catalog/availability")>()),
  buildAvailableAgentWhereClause: buildAvailableAgentWhereClauseMock,
  readListingInputs: async () => ({
    creditCosts: [],
    cardanoV2ReadySources: [],
    readySources: [],
    network: "Preprod",
  }),
}));
vi.mock("@/lib/agent-catalog/x402", () => ({
  getX402ReadySources: () => Promise.resolve([]),
  getX402AgentCatalogWhere: getX402AgentCatalogWhereMock,
  hasValidX402DiscoveryUrl: () => true,
}));

vi.mock("@/helpers/agent-cost", () => ({
  getAgentCost: getAgentCostMock,
}));

vi.mock("@/lib/db/prisma", () => {
  const network = {
    agent: {
      findMany: agentFindManyMock,
      count: agentCountMock,
    },
    creditCost: {
      findMany: vi.fn().mockResolvedValue([]),
    },
    $queryRaw: queryRawMock,
    $transaction: (...args: unknown[]) =>
      prismaTransactionMock(...args, network),
  };
  // The shared side holds no Network model: the list reads those through
  // its scope's Network client.
  return { default: {}, networkPrisma: () => network };
});

function standardAgent(id = "agent_123") {
  return {
    id,
    type: "STANDARD",
    createdAt: new Date("2026-03-17T10:00:00.000Z"),
    updatedAt: new Date("2026-03-17T10:00:00.000Z"),
    name: "Research Assistant",
    description: "Finds information",
    image: null,
    icon: null,
    summary: "A short summary",
    riskClassification: "MINIMAL",
    // main denormalised the popularity sort onto Agent.jobCount (#3642),
    // replacing the _count relation aggregate.
    jobCount: 2,
    overrideAuthorName: null,
    authorName: "Jane Doe",
    overrideAuthorImage: null,
    authorImage: null,
    overrideAuthorOrganization: null,
    authorOrganization: "Sokosumi",
    overrideAuthorContactEmail: null,
    authorContactEmail: "jane@example.com",
    overrideAuthorContactOther: null,
    authorContactOther: null,
    overrideLegalPrivacyPolicy: null,
    legalPrivacyPolicy: null,
    overrideLegalTerms: null,
    legalTerms: null,
    overrideLegalDpa: null,
    legalDpa: null,
    overrideLegalOther: null,
    legalOther: null,
  };
}

function relations(
  id: string,
  pricing: unknown = { pricingType: PricingType.FREE, fixedPricing: null },
) {
  return {
    id,
    pricing,
    categories: [],
    metadataOverride: null,
    paymentSources: null,
    ratingTotal: 0,
    ratingAverage: null,
  };
}

function createApp() {
  const app = new OpenAPIHono({
    defaultHook: (result) => {
      if (!result.success && result.error) {
        throw unprocessableEntity(formatZodErrorMessage(result.error));
      }
    },
  });

  app.use("*", async (c, next) => {
    c.set("requestId", "test-req-id");
    return await next();
  });

  mountGetAgents(app);
  return app;
}

describe("GET /agents", () => {
  beforeEach(() => {
    vi.clearAllMocks();

    // Interactive form: the callback runs against the transaction client.
    prismaTransactionMock.mockImplementation(
      async (
        callback: (tx: unknown) => Promise<unknown>,
        _options: unknown,
        tx: unknown,
      ) => callback(tx),
    );
    buildAvailableAgentWhereClauseMock.mockReturnValue({
      isAvailable: true,
    });
    getX402AgentCatalogWhereMock.mockReturnValue({
      type: { in: ["X402", "OPEN_API"] },
    });
    getAgentCostMock.mockReturnValue({ cents: BigInt(0) });
    getAgentAuthorImageMock.mockReturnValue(null);
    getAgentNameMock.mockImplementation((agent) => agent.name);
    getAgentDescriptionMock.mockImplementation((agent) => agent.description);
    getAgentImageMock.mockImplementation((agent) => agent.image);
    getAgentIconMock.mockImplementation((agent) => agent.icon);
    agentFindManyMock.mockResolvedValue([standardAgent()]);
    agentCountMock.mockResolvedValue(1);
    queryRawMock.mockResolvedValue([
      {
        ...relations("agent_123"),
        categories: [
          {
            id: "cat_123",
            createdAt: new Date("2026-03-17T10:00:00.000Z"),
            updatedAt: new Date("2026-03-17T10:00:00.000Z"),
            name: "Research",
            slug: "research",
            description: "Agents for research tasks",
            image: null,
            icon: null,
            priority: 0,
            styles: JSON.stringify({
              light: {
                color: "text-default-foreground",
              },
            }),
          },
        ],
        ratingTotal: 3,
        ratingAverage: 4.5,
      },
    ]);
  });

  it("reads page and relations in one snapshot and one relation statement", async () => {
    // A registry replay rewrites pricing between statements, so page and
    // relations share a REPEATABLE READ snapshot: at READ COMMITTED a FIXED
    // pricing could arrive without its amounts and price as zero. The
    // relations come in one statement, not one per Prisma `include`.
    const app = createApp();
    const response = await app.request("http://localhost/");

    expect(response.status).toBe(200);
    expect(prismaTransactionMock).toHaveBeenCalledTimes(1);
    expect(prismaTransactionMock).toHaveBeenCalledWith(
      expect.any(Function),
      { isolationLevel: "RepeatableRead" },
      expect.anything(),
    );
    expect(agentFindManyMock).toHaveBeenCalledTimes(1);
    expect(agentFindManyMock.mock.calls[0]?.[0]).not.toHaveProperty("include");
    expect(queryRawMock).toHaveBeenCalledTimes(1);
    expect(queryRawMock.mock.calls[0]?.slice(1)).toContainEqual(["agent_123"]);
  });

  it("counts only when the page cannot", async () => {
    const app = createApp();
    // A first page holding every match is its own count.
    const whole = await app.request("http://localhost/?limit=5");
    expect((await whole.json()).meta.pagination.total).toBe(1);
    expect(agentCountMock).not.toHaveBeenCalled();

    // Exactly `limit` candidates: no lookahead row, so still no count.
    const full = await app.request("http://localhost/?limit=1");
    const fullBody = await full.json();
    expect(fullBody.meta.pagination).toMatchObject({
      total: 1,
      nextCursor: null,
    });
    expect(agentCountMock).not.toHaveBeenCalled();

    agentCountMock.mockResolvedValue(7);
    const later = await app.request("http://localhost/?cursor=agent_000");
    expect((await later.json()).meta.pagination.total).toBe(7);
    expect(agentCountMock).toHaveBeenCalledTimes(1);

    agentFindManyMock.mockResolvedValue([
      standardAgent(),
      standardAgent("agent_more"),
    ]);
    const first = await app.request("http://localhost/?limit=1");
    expect((await first.json()).meta.pagination.total).toBe(7);
    expect(agentCountMock).toHaveBeenCalledTimes(2);
  });

  it("orders by jobCount without live jobs._count and skips average execution SQL", async () => {
    const app = createApp();
    const response = await app.request("http://localhost/");
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(agentFindManyMock).toHaveBeenCalledWith(
      expect.objectContaining({
        orderBy: [{ jobCount: "desc" }, { createdAt: "desc" }, { id: "desc" }],
      }),
    );
    const findManyArg = agentFindManyMock.mock.calls[0]?.[0] as {
      orderBy: unknown[];
    };
    expect(JSON.stringify(findManyArg.orderBy)).not.toContain("_count");
    expect(body.data[0]?.metrics.executions).toMatchObject({
      count: 2,
      averageTime: null,
    });
    expect(body.data[0]?.metrics.ratings).toMatchObject({
      total: 3,
      average: 4.5,
    });
  });

  it("filters by a single category slug and returns parsed category styles", async () => {
    const app = createApp();
    const response = await app.request(
      "http://localhost/?kind=cardano&category=research",
    );
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(agentFindManyMock).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          AND: [
            { isAvailable: true },
            {
              categories: {
                some: {
                  slug: {
                    in: ["research"],
                  },
                },
              },
            },
          ],
        },
      }),
    );
    expect(body.data[0]?.categories[0]).toMatchObject({
      id: "cat_123",
      slug: "research",
      styles: {
        light: {
          color: "text-default-foreground",
        },
      },
    });
    expect(body.data[0]).not.toHaveProperty("riskClassification");
  });

  it("parses repeated and comma-separated category filters", async () => {
    const app = createApp();
    const response = await app.request(
      "http://localhost/?kind=cardano&category=research,writing&category=research",
    );

    expect(response.status).toBe(200);
    expect(agentFindManyMock).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          AND: [
            { isAvailable: true },
            {
              categories: {
                some: {
                  slug: {
                    in: ["research", "writing"],
                  },
                },
              },
            },
          ],
        },
      }),
    );
  });

  it("matches uncategorized agents when category=uncategorized", async () => {
    const app = createApp();
    const response = await app.request(
      "http://localhost/?kind=cardano&category=uncategorized",
    );

    expect(response.status).toBe(200);
    expect(agentFindManyMock).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          AND: [
            { isAvailable: true },
            {
              categories: {
                none: {},
              },
            },
          ],
        },
      }),
    );
  });

  it("combines uncategorized and database categories with OR semantics", async () => {
    const app = createApp();
    const response = await app.request(
      "http://localhost/?kind=cardano&category=uncategorized&category=research",
    );

    expect(response.status).toBe(200);
    expect(agentFindManyMock).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          AND: [
            { isAvailable: true },
            {
              OR: [
                {
                  categories: {
                    none: {},
                  },
                },
                {
                  categories: {
                    some: {
                      slug: {
                        in: ["research"],
                      },
                    },
                  },
                },
              ],
            },
          ],
        },
      }),
    );
  });

  it("deduplicates uncategorized across repeated and comma-separated values", async () => {
    const app = createApp();
    const response = await app.request(
      "http://localhost/?kind=cardano&category=uncategorized,research&category=uncategorized",
    );

    expect(response.status).toBe(200);
    expect(agentFindManyMock).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          AND: [
            { isAvailable: true },
            {
              OR: [
                {
                  categories: {
                    none: {},
                  },
                },
                {
                  categories: {
                    some: {
                      slug: {
                        in: ["research"],
                      },
                    },
                  },
                },
              ],
            },
          ],
        },
      }),
    );
  });

  it("does not treat default as an uncategorized alias", async () => {
    const app = createApp();
    const response = await app.request(
      "http://localhost/?kind=cardano&category=default",
    );

    expect(response.status).toBe(200);
    expect(agentFindManyMock).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          AND: [
            { isAvailable: true },
            {
              categories: {
                some: {
                  slug: {
                    in: ["default"],
                  },
                },
              },
            },
          ],
        },
      }),
    );
  });

  it("rejects empty category values", async () => {
    const app = createApp();
    const response = await app.request("http://localhost/?category=research,");

    expect(response.status).toBe(422);
    expect(agentFindManyMock).not.toHaveBeenCalled();
    expect(agentCountMock).not.toHaveBeenCalled();
  });

  it("advances pagination from the consumed raw row when its summary is skipped", async () => {
    const warnings = expectCoreLogWhys(
      "warn",
      "An agent was left out of a listing while its pricing is rewritten",
      [
        "The agent has fixed pricing without amounts, as a registry replay leaves it for a moment",
      ],
    );
    onTestFinished(() => {
      expect(warnings[0]?.event).toMatchObject({ agentId: "agent_unreadable" });
    });
    agentFindManyMock.mockResolvedValue([
      { id: "agent_unreadable", type: "STANDARD" },
      { id: "agent_next_page", type: "STANDARD" },
    ]);
    queryRawMock.mockResolvedValue([
      relations("agent_unreadable", {
        pricingType: PricingType.FIXED,
        fixedPricing: { amounts: [] },
      }),
    ]);
    agentCountMock.mockResolvedValue(2);

    const app = createApp();
    const response = await app.request("http://localhost/?limit=1");
    const body = (await response.json()) as {
      data: unknown[];
      meta: { pagination: { nextCursor: string | null } };
    };

    expect(response.status).toBe(200);
    expect(body.data).toEqual([]);
    expect(body.meta.pagination.nextCursor).toBe("agent_unreadable");
    expect(getAgentCostMock).not.toHaveBeenCalled();
  });

  it("labels STANDARD agents as kind cardano on the public list", async () => {
    const app = createApp();
    const response = await app.request("http://localhost/");
    const body = (await response.json()) as { data: Array<{ kind: string }> };

    expect(response.status).toBe(200);
    expect(body.data[0]?.kind).toBe("cardano");
  });

  it("does not load payment sources for a cardano-only catalog page", async () => {
    const app = createApp();
    const response = await app.request("http://localhost/?kind=cardano");

    expect(response.status).toBe(200);
    expect(relationSql(queryRawMock.mock.calls[0])).not.toContain(
      "AgentPaymentSource",
    );
  });

  it("loads payment sources when the unfiltered catalog includes x402", async () => {
    const app = createApp();
    const response = await app.request("http://localhost/");

    expect(response.status).toBe(200);
    expect(relationSql(queryRawMock.mock.calls[0])).toContain(
      `s."scheme" IS NOT NULL`,
    );
  });

  it("accepts an anonymous request for kind=x402", async () => {
    const app = createApp();
    const response = await app.request("http://localhost/?kind=x402");

    expect(response.status).toBe(200);
    expect(agentFindManyMock).toHaveBeenCalled();
    const findManyArg = agentFindManyMock.mock.calls[0]?.[0] as {
      where: unknown;
    };
    expect(JSON.stringify(findManyArg.where)).toContain("X402");
  });

  it("rejects an unknown kind", async () => {
    const app = createApp();
    const response = await app.request("http://localhost/?kind=masumi");

    expect(response.status).toBe(422);
    expect(agentFindManyMock).not.toHaveBeenCalled();
  });

  it("rejects category when listing only x402 agents", async () => {
    const app = createApp();
    const response = await app.request(
      "http://localhost/?kind=x402&category=research",
    );

    expect(response.status).toBe(422);
    expect(agentFindManyMock).not.toHaveBeenCalled();
  });

  it("propagates unexpected pricing failures", async () => {
    expectConsole("error", "Error: unexpected pricing failure");
    getAgentCostMock.mockImplementation(() => {
      throw new Error("unexpected pricing failure");
    });

    const app = createApp();
    const response = await app.request("http://localhost/");

    expect(response.status).toBe(500);
  });
});
