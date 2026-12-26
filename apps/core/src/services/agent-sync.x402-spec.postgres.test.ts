/**
 * `syncX402Specs` on a real PostgreSQL: a validated spec is copied, a
 * registry error keeps the last good copy, and a missing spec clears it.
 *
 * Run: RUN_DATABASE_INTEGRATION_TESTS=true DATABASE_URL=postgresql://… pnpm --filter core exec vitest run src/services/agent-sync.x402-spec.postgres.test.ts
 */
// First: schemas built before this module loads have no `.openapi`.
import { netTable } from "@sokosumi/database/sql-tables";
import "@hono/zod-openapi";

import { err, ok } from "neverthrow";
import type { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { storedColumn } from "@/test/stored-column";
import {
  CASE_TIMEOUT,
  createWorld,
  type Loaded,
  load,
  SETUP_TIMEOUT,
} from "@/test-fixtures/x402-job-world";

const pools = vi.hoisted(() => [] as Pool[]);
vi.mock("@vercel/functions", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@vercel/functions")>();
  return {
    ...actual,
    attachDatabasePool: (pool: Pool) => {
      pools.push(pool);
      actual.attachDatabasePool(pool);
    },
  };
});
vi.unmock("@/lib/db/prisma");

const enabled =
  process.env.RUN_DATABASE_INTEGRATION_TESTS === "true" &&
  process.env.DATABASE_URL?.startsWith("postgres");

const SPEC = { resources: [{ resource: "https://agent.example.com/a" }] };
const HOUR = 60 * 60 * 1000;

afterAll(async () => {
  vi.unstubAllEnvs();
  await Promise.all(pools.map((pool) => pool.end()));
});

describe.runIf(enabled)("syncX402Specs (PostgreSQL)", () => {
  let loaded: Loaded;
  let sync: typeof import("./agent-sync.x402-spec");
  let scopes: typeof import("@/lib/db/network-scope");
  beforeAll(async () => {
    loaded = await load();
    sync = await import("./agent-sync.x402-spec");
    scopes = await import("@/lib/db/network-scope");
  }, SETUP_TIMEOUT);

  it(
    "stores a validated spec, keeps it on a registry error, clears it when gone",
    async () => {
      const world = createWorld(loaded);
      try {
        const agentId = await world.agent();
        const db = loaded.mainnet();
        const { blockchainIdentifier } = await db.agent.findUniqueOrThrow({
          where: { id: agentId },
        });
        const scope = scopes.createNetworkScope("mainnet");
        const answers = new Map<string, unknown>();
        const registry = {
          getEntrySpec: async (id: string) => {
            if (!answers.has(id)) return ok(null);
            const answer = answers.get(id);
            return answer instanceof Error ? err(answer.message) : ok(answer);
          },
        };
        const stored = () =>
          db.agentRegistrySpec.findUniqueOrThrow({ where: { agentId } });

        const validatedAt = new Date("2026-12-01T00:00:00Z");
        answers.set(blockchainIdentifier, {
          agentIdentifier: blockchainIdentifier,
          spec: SPEC,
          specFormat: "X402Manifest",
          specValidatedAt: validatedAt.toISOString(),
        });
        const t0 = new Date();
        await sync.syncX402Specs(scope, registry as never, { now: t0 });
        expect(await stored()).toMatchObject({
          spec: SPEC,
          specFormat: "X402Manifest",
          syncedAt: t0,
        });

        // Fresh for an hour: not read again.
        answers.set(blockchainIdentifier, new Error("registry down"));
        await sync.syncX402Specs(scope, registry as never, {
          now: new Date(t0.getTime() + HOUR / 2),
        });
        expect((await stored()).syncedAt).toEqual(t0);

        // Stale and the registry fails: the copy stays, syncedAt moves.
        const t1 = new Date(t0.getTime() + 2 * HOUR);
        await sync.syncX402Specs(scope, registry as never, { now: t1 });
        expect(await stored()).toMatchObject({ spec: SPEC, syncedAt: t1 });

        // Stale and the registry has no spec: the copy is cleared.
        answers.delete(blockchainIdentifier);
        const t2 = new Date(t1.getTime() + 2 * HOUR);
        await sync.syncX402Specs(scope, registry as never, { now: t2 });
        expect(await stored()).toMatchObject({
          spec: null,
          specFormat: null,
          specValidatedAt: null,
          syncedAt: t2,
        });
        // Cleared means SQL NULL, not a JSON null.
        expect(
          await storedColumn(
            netTable("mainnet", "AgentRegistrySpec"),
            "spec",
            agentId,
            "agentId",
          ),
        ).toBe("SQL NULL");
      } finally {
        await world.remove();
      }
    },
    CASE_TIMEOUT,
  );
});
