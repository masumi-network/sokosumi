import { inspectParityStatements } from "@/test/network-statement-invariants";
import {
  expectRecordedParity,
  recordingBaseline,
  sqlFieldsFor,
  withoutRecordedFields,
  writeRecordedBaseline,
} from "@/test/parity-baseline";
// Recorded on origin/main at 18d849492, with the same routes, seed and clock.
// RECORD_AGENT_CATALOG_BASE=true writes the public-layout recording.
import "@hono/zod-openapi";
import { readFileSync } from "node:fs";
import { Hono } from "hono";
import type { Pool } from "pg";
import { afterAll, expect, it, onTestFinished, vi } from "vitest";
import { coreLogEvents, expectCoreLog } from "@/test/core-log";
import { copyPostgresTestDatabase } from "@/test/postgres-database-copy";
import { observing, statements } from "@/test/spend-comparison";
import { onSplitLayout } from "@/test/split-layout";

let catalogDatabase:
  | Awaited<ReturnType<typeof copyPostgresTestDatabase>>
  | undefined;

const state = vi.hoisted(() => ({
  network: "Mainnet" as "Mainnet" | "Preprod",
  preprodEnabled: false,
  pools: [] as Pool[],
  work: [] as Promise<unknown>[],
}));
vi.mock("@/config/env", async (load) => {
  const actual = await load<typeof import("@/config/env")>();
  return {
    ...actual,
    getEnv: () => ({
      ...actual.getEnv(),
      NETWORK: state.network,
      NETWORK_PREPROD_ENABLED: state.preprodEnabled,
    }),
  };
});
vi.mock("@vercel/functions", async (load) => {
  const actual = await load<typeof import("@vercel/functions")>();
  const { observePool } = await import("@/test/spend-comparison");
  return {
    ...actual,
    waitUntil: (work: Promise<unknown>) => state.work.push(work),
    attachDatabasePool: (pool: Pool) => {
      state.pools.push(pool);
      observePool(pool);
      actual.attachDatabasePool(pool);
    },
  };
});
async function prepareCatalogDatabase() {
  // Snapshot the migrated layout before Core or Better Auth can write to it.
  const source =
    process.env.POSTGRES_TEST_TEMPLATE_URL ?? process.env.DATABASE_URL;
  if (!source)
    throw new Error("Catalog comparison requires a PostgreSQL database");
  catalogDatabase = await copyPostgresTestDatabase(source, "catalog_test");
  vi.stubEnv("DATABASE_URL", catalogDatabase.url);
  vi.stubEnv("DATABASE_URL_UNPOOLED", catalogDatabase.url);
  // A standalone run can clone a populated database, including our fixed ids.
  // Connect only to the private copy when clearing its catalog.
  const { Client } = await import("pg");
  const { testSchemaNames } = await import("@/test/split-layout");
  const names = testSchemaNames();
  const network = names.DATABASE_SCHEMA_MAINNET;
  const client = new Client({ connectionString: catalogDatabase.url });
  await client.connect();
  try {
    await client.query(`TRUNCATE "${network}"."Agent", "${network}"."AgentPricing",
      "${network}"."CreditCost", "${network}"."Category",
      "${names.DATABASE_SCHEMA_SHARED}"."sync_metadata" CASCADE`);
  } finally {
    await client.end();
  }
}
async function releaseCatalogDatabase() {
  try {
    await Promise.all(state.pools.map((pool) => pool.end()));
  } finally {
    vi.unstubAllEnvs();
    await catalogDatabase?.drop();
  }
}

const clock = new Date("2026-11-27T12:00:00.000Z");
const createdAt = new Date("2026-11-25T01:02:03.456Z");
const updatedAt = new Date("2026-11-26T04:05:06.789Z");
const ids = [
  "catalog-a",
  "catalog-b",
  "catalog-c",
  "catalog-d",
  "catalog-hidden",
];

const enabled = process.env.RUN_DATABASE_INTEGRATION_TESTS === "true";
const recording = recordingBaseline() && !onSplitLayout;

// Import the full /v1 router during file collection, as the recording did.
// A busy worker can take minutes to transform it before any test starts.
if (enabled) {
  try {
    await prepareCatalogDatabase();
    // biome-ignore lint/plugin/no-dynamic-import-in-try: Test setup releases its database and rethrows import failures.
    await import("@/test-fixtures/core-session");
  } catch (error) {
    await releaseCatalogDatabase();
    throw error;
  }
  afterAll(releaseCatalogDatabase);
}

it
  .skipIf(!enabled)
  .each([
    ["Mainnet", "mainnet"],
    ["Preprod", "mainnet"],
    ...(onSplitLayout ? [["Mainnet", "preprod"] as const] : []),
  ] as const)(
  "preserves catalog responses and SQL with deployment NETWORK=%s and request scope %s",
  async (network, scopeNetwork) => {
    state.network = network;
    state.preprodEnabled = scopeNetwork === "preprod";
    // Core builds its pool on import. The private database must already exist.
    const { createNetworkScope } = await import("@/lib/db/network-scope");
    const { coreEvlogMiddleware } = await import("@/lib/evlog");
    const { createPersonalWorkspace } = await import(
      "@/helpers/personal-workspace"
    );
    const { createApiKey, createCoreApp, createPasswordUser } = await import(
      "@/test-fixtures/core-session"
    );
    if (state.preprodEnabled) {
      const { configureSqlTables } = await import(
        "@sokosumi/database/sql-tables"
      );
      const { testSchemaNames } = await import("@/test/split-layout");
      const names = testSchemaNames();
      onTestFinished(
        configureSqlTables({
          shared: names.DATABASE_SCHEMA_SHARED,
          mainnet: names.DATABASE_SCHEMA_MAINNET,
          preprod: names.DATABASE_SCHEMA_PREPROD,
          preprodOn: true,
        }),
      );
    }
    const scope = createNetworkScope(scopeNetwork);
    const { readinessKey } = await import("@/lib/agent-catalog/readiness");
    const key = readinessKey(scopeNetwork, "x402");
    const shared = scope.sharedDb;
    const app = new Hono();
    app.use(coreEvlogMiddleware());
    app.use(async (c, next) => {
      c.set("requestId", "catalog-request");
      await next();
    });
    app.route("/", createCoreApp());

    const chain = scopeNetwork === "mainnet" ? "eip155:8453" : "eip155:84532";
    const asset =
      scopeNetwork === "mainnet"
        ? "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913"
        : "0x036cbd53842c5426634e7929541ec2318f3dcf7e";
    const payTo = "0x1111111111111111111111111111111111111111";
    const previous = await shared.syncMetadata.findUnique({ where: { key } });
    const owner = await createPasswordUser("Catalog comparison");
    let createdAgents = false;
    let createdRate = false;
    const sql: string[] = [];
    const results: string[] = [];
    const calls: Record<string, number> = {};
    // Intern identical statements and answers, including the two header forms.
    function intern(table: string[], value: string) {
      const index = table.indexOf(value);
      return index === -1 ? table.push(value) - 1 : index;
    }
    try {
      await createPersonalWorkspace(owner.id);
      if (state.preprodEnabled)
        await shared.user.update({
          where: { id: owner.id },
          data: { preprodEnabled: true },
        });
      const token = await createApiKey(
        owner.id,
        state.preprodEnabled ? "soko_preprod_" : undefined,
      );
      await scope.netTransaction(async (tx) => {
        await tx.category.create({
          data: {
            id: "catalog-category",
            name: "Catalog",
            slug: "catalog-test",
            priority: 1,
            createdAt,
            updatedAt,
          },
        });
        for (const id of ids) {
          const x402 = id === "catalog-b" || id === "catalog-c";
          await tx.agent.create({
            data: {
              id,
              name: id,
              description: "Catalog fixture",
              blockchainIdentifier: id,
              createdAt,
              updatedAt,
              jobCount: 5,
              lastUptimeCheck: createdAt,
              uptimeCount: 1,
              uptimeCheckCount: 1,
              isShown: id !== "catalog-hidden",
              apiBaseUrl: x402 ? null : "https://agent.example.com",
              type: x402 ? "X402" : "STANDARD",
              x402ResourcesUrl: x402
                ? id === "catalog-c"
                  ? "invalid"
                  : "https://agent.example.com/x402"
                : null,
              pricing: {
                create: {
                  id: `${id}-pricing`,
                  pricingType: x402 ? "UNKNOWN" : "FREE",
                },
              },
              ...(id === "catalog-a" && {
                categories: { connect: { id: "catalog-category" } },
              }),
              ...(id === "catalog-b" && {
                paymentSources: {
                  create: {
                    id: "catalog-source",
                    sourceIndex: 0,
                    chain: "EVM",
                    network: chain,
                    scheme: "exact",
                    payTo,
                    address: asset,
                    pricingType: "FIXED",
                    amounts: {
                      create: {
                        id: "catalog-amount",
                        unit: asset,
                        amount: 2_000_000n,
                        decimals: 6,
                      },
                    },
                  },
                },
              }),
            },
          });
        }
      }, "Fixture conflict");
      createdAgents = true;
      const readiness = {
        cursorId: JSON.stringify([
          {
            caip2Network: chain,
            asset,
            decimals: 6,
            evmWalletId: "catalog-wallet",
            evmWalletAddress: payTo,
          },
        ]),
        lastSyncedAt: createdAt,
      };
      await shared.syncMetadata.upsert({
        where: { key },
        create: { key, ...readiness },
        update: readiness,
      });
      // Warm the bearer’s workspace and auth before counting database reads.
      for (let warm = 0; warm < 2; warm++) {
        await app.request("/v1/users/me", {
          headers: { authorization: `Bearer ${token}` },
        });
        await Promise.all(state.work.splice(0));
      }
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(clock);
      async function compare(label: string, path: string, status = 200) {
        let cursor: string | null = null;
        for (const header of ["absent", scopeNetwork]) {
          const start = coreLogEvents().length;
          const { outcome, log } = await observing(async () => {
            const response = await app.request(path, {
              headers: {
                authorization: `Bearer ${token}`,
                ...(header !== "absent" && { "X-Sokosumi-Network": header }),
              },
            });
            const body = await response.text();
            await Promise.all(state.work.splice(0));
            return { status: response.status, body };
          });
          await inspectParityStatements(log, scopeNetwork);
          if ("threw" in outcome)
            throw new Error(JSON.stringify(outcome.threw));
          expect(outcome.status, path).toBe(status);
          if (label === "x402") {
            const response = JSON.parse(outcome.body);
            expect(
              response.data.map((agent: { id: string }) => agent.id),
            ).toEqual(["catalog-b"]);
            expect(outcome.body).toContain(chain);
          }
          cursor =
            JSON.parse(outcome.body).meta?.pagination?.nextCursor ?? null;
          const drops = coreLogEvents()
            .slice(start)
            .flatMap((e) => (e.x402Listing ? [e.x402Listing] : []));
          const grouped = statements(log);
          const record = {
            ...outcome,
            drops,
            count: log.length,
            transactions: grouped.transactions.map((tx) =>
              tx.map((s) => [intern(sql, s.sql), s.values]),
            ),
            outside: Object.entries(grouped.outsideTransactions).map(
              ([text, count]) => [intern(sql, text), count],
            ),
          };
          calls[`${label}/${header}`] = intern(results, JSON.stringify(record));
        }
        return cursor;
      }
      await compare("empty rates list", "/v1/agents?kind=cardano");
      expectCoreLog("error", "A request failed with a server error", 2);
      await compare("empty rates detail", "/v1/agents/catalog-a", 500);
      await scope.networkDb.creditCost.create({
        data: {
          id: "catalog-rate",
          unit: `${chain}/erc20:${asset}`,
          centsPerUnit: 10_000_000_000n,
        },
      });
      createdRate = true;
      const cursor = await compare("page one", "/v1/agents?limit=2");
      expect(cursor).toBe("catalog-c");
      await compare("page two", `/v1/agents?limit=2&cursor=${cursor}`);
      await compare("cardano", "/v1/agents?kind=cardano");
      await compare("category", "/v1/agents?category=catalog-test");
      await compare("x402", "/v1/agents?kind=x402");
      await compare("detail", "/v1/agents/catalog-a");
      await compare("unavailable", "/v1/agents/catalog-hidden", 404);
      const path = new URL("./catalog-mainnet.base.json", import.meta.url);
      const result = {
        sql,
        results: results.map((row) => JSON.parse(row)),
        calls,
      };
      if (scopeNetwork === "preprod") return;
      if (recording) {
        expect(onSplitLayout).toBe(false);
        writeRecordedBaseline(path, result);
      } else {
        const business = (value: unknown) => {
          const captured = value as typeof result;
          return Object.fromEntries(
            Object.entries(captured.calls).map(([name, index]) => [
              name,
              withoutRecordedFields(
                captured.results[index],
                sqlFieldsFor("catalog-mainnet"),
              ),
            ]),
          );
        };
        expectRecordedParity(result, JSON.parse(readFileSync(path, "utf8")), {
          business,
        });
      }
    } finally {
      vi.useRealTimers();
      await scope.netTransaction(async (tx) => {
        if (createdAgents) {
          await tx.agent.deleteMany({ where: { id: { in: ids } } });
          await tx.agentPricing.deleteMany({
            where: { id: { in: ids.map((id) => `${id}-pricing`) } },
          });
          await tx.category.deleteMany({ where: { id: "catalog-category" } });
        }
        if (createdRate)
          await tx.creditCost.deleteMany({ where: { id: "catalog-rate" } });
      }, "Fixture conflict");
      if (previous)
        await shared.syncMetadata.update({ where: { key }, data: previous });
      else await shared.syncMetadata.deleteMany({ where: { key } });
      await shared.apikey.deleteMany({ where: { referenceId: owner.id } });
      await shared.subscription.deleteMany({
        where: { referenceId: owner.id },
      });
      await shared.user.delete({ where: { id: owner.id } });
    }
  },
  60_000,
);

it.skipIf(!enabled)(
  "keeps tied categories in read order and hides hidden ratings from the aggregate",
  async () => {
    state.network = "Mainnet";
    state.preprodEnabled = false;
    const { createNetworkScope } = await import("@/lib/db/network-scope");
    const { listAvailableAgents } = await import("@/lib/agent-catalog/list");
    const { createPasswordUser } = await import("@/test-fixtures/core-session");
    const scope = createNetworkScope("mainnet");
    const hider = await createPasswordUser("Catalog hidden rater");
    const rater = await createPasswordUser("Catalog public rater");
    // Inserted z before a: an id tiebreak would put a first. Prisma sorted by
    // priority and name only, so ties came back in the order Postgres read.
    const ties = ["catalog-z-tie", "catalog-a-tie"];
    try {
      await scope.netTransaction(async (tx) => {
        await tx.agent.create({
          data: {
            id: "catalog-tie",
            name: "catalog-tie",
            blockchainIdentifier: "catalog-tie",
            apiBaseUrl: "https://agent.example.com",
            createdAt,
            updatedAt,
            lastUptimeCheck: createdAt,
            uptimeCount: 1,
            uptimeCheckCount: 1,
            isShown: true,
            pricing: {
              create: { id: "catalog-tie-pricing", pricingType: "FREE" },
            },
          },
        });
        for (const id of ties)
          await tx.category.create({
            data: {
              id,
              name: "Tie",
              slug: id,
              priority: 2,
              agents: { connect: { id: "catalog-tie" } },
            },
          });
        await tx.userAgentRating.create({
          data: {
            agentId: "catalog-tie",
            userId: hider.id,
            rating: 1,
            isHidden: true,
          },
        });
        await tx.userAgentRating.create({
          data: { agentId: "catalog-tie", userId: rater.id, rating: 4 },
        });
      }, "Fixture conflict");

      const { items } = await listAvailableAgents(scope, {
        kinds: ["cardano"],
        take: 20,
      });
      const agent = items.find((item) => item.id === "catalog-tie");
      expect(
        agent && "categories" in agent
          ? agent.categories.map((category) => category.slug)
          : undefined,
      ).toEqual(ties);
      expect(
        agent && "metrics" in agent ? agent.metrics.ratings : undefined,
      ).toEqual({ total: 1, average: 4 });
    } finally {
      await scope.netTransaction(async (tx) => {
        await tx.agent.deleteMany({ where: { id: "catalog-tie" } });
        await tx.agentPricing.deleteMany({
          where: { id: "catalog-tie-pricing" },
        });
        await tx.category.deleteMany({ where: { id: { in: ties } } });
      }, "Fixture conflict");
      await scope.sharedDb.user.deleteMany({
        where: { id: { in: [hider.id, rater.id] } },
      });
    }
  },
  60_000,
);

// Checked by tsc without issuing a query.
export function _availabilityRequiresScope(
  detail: typeof import("@/lib/agent-catalog/detail").getAvailableAgent,
  list: typeof import("@/lib/agent-catalog/list").listAvailableAgents,
) {
  // @ts-expect-error A detail reader must supply its scope.
  detail(undefined, "catalog-a");
  // @ts-expect-error A list reader must supply its scope.
  list(undefined, { kinds: ["cardano"], take: 1 });
}
