/**
 * The x402 Job hire's payer locks on a real PostgreSQL. The debit
 * transaction holds the Task and the payer's membership FOR SHARE. A Task
 * move or a membership removal that commits first makes the hire answer
 * 409 or 403 and charge nothing. One that starts after the hire took its
 * locks waits until the debit commits, so the old payer is debited once.
 * Same stubs as `x402-job.postgres.test.ts`.
 *
 * Run: RUN_DATABASE_INTEGRATION_TESTS=true DATABASE_URL=postgresql://… pnpm --filter core exec vitest run src/services/x402-job-payer.postgres.test.ts
 *
 * Today's layout only, as the main suite.
 */
// First: schemas built before this module loads have no `.openapi`.
import "@hono/zod-openapi";

import { setTimeout as sleep } from "node:timers/promises";
import { Client, type Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { onSplitLayout, testSchemaNames } from "@/test/split-layout";
import {
  CASE_TIMEOUT,
  CREDIT,
  createHarness,
  demandOf,
  type Loaded,
  load,
  SETUP_TIMEOUT,
  serveResource,
} from "@/test-fixtures/x402-job-world";

const pools = vi.hoisted(() => [] as Pool[]);
const background = vi.hoisted(() => [] as Promise<unknown>[]);
const outside = vi.hoisted(() => ({
  payX402: vi.fn(),
  resource: vi.fn(),
  generateJobName: vi.fn(async () => null as string | null),
  rateLimit: vi.fn(async () => undefined as unknown),
}));
vi.mock("@vercel/functions", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@vercel/functions")>();
  return {
    ...actual,
    waitUntil: vi.fn((work: Promise<unknown>) => {
      background.push(work);
    }),
    attachDatabasePool: (pool: Pool) => {
      pools.push(pool);
      actual.attachDatabasePool(pool);
    },
  };
});
vi.unmock("@/lib/db/prisma");
vi.mock("@/helpers/billing-notifications", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/helpers/billing-notifications")>()),
  notifyLowBalanceAfterCharge: vi.fn(async () => undefined),
}));
vi.mock("@/clients/masumi", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/clients/masumi")>()),
  masumiClients: () => ({ payment: { payX402: outside.payX402 } }),
}));
vi.mock("@sokosumi/net", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@sokosumi/net")>()),
  ssrfSafeFetch: outside.resource,
}));
vi.mock("@/clients/openrouter.client", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/clients/openrouter.client")>();
  return {
    ...actual,
    openrouterClient: {
      ...actual.openrouterClient,
      generateJobName: outside.generateJobName,
    },
  };
});
vi.mock("@/lib/redis-rate-limit", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/redis-rate-limit")>()),
  incrementRedisRateLimit: outside.rateLimit,
}));

const enabled =
  process.env.RUN_DATABASE_INTEGRATION_TESTS === "true" &&
  process.env.DATABASE_URL?.startsWith("postgres") &&
  !onSplitLayout;

const names = testSchemaNames();
const shared = (table: string) =>
  `"${names.DATABASE_SCHEMA_SHARED}"."${table}"`;
const mainnetAgent = `"${names.DATABASE_SCHEMA_MAINNET}"."Agent"`;
/** Polls for a lock wait: 20 s at most. */
const POLLS = 2_000;
const POLL_MS = 10;

afterAll(async () => {
  vi.unstubAllEnvs();
  await Promise.all(pools.map((pool) => pool.end()));
});

describe.runIf(enabled)("x402 Job hire payer locks (PostgreSQL)", () => {
  let loaded: Loaded;
  let observer: Client;
  let holder: Client;
  let rival: Client;
  let holderPid: number;
  let rivalPid: number;
  beforeAll(async () => {
    loaded = await load();
    [observer, holder, rival] = await Promise.all(
      Array.from({ length: 3 }, async () => {
        const db = new Client({ connectionString: process.env.DATABASE_URL });
        await db.connect();
        await db.query("SET statement_timeout='30s'");
        return db;
      }),
    );
    const pid = async (db: Client) =>
      (await db.query<{ pid: number }>("SELECT pg_backend_pid() AS pid"))
        .rows[0]?.pid ?? 0;
    holderPid = await pid(holder);
    rivalPid = await pid(rival);
  }, SETUP_TIMEOUT);
  afterAll(async () => {
    for (const db of [observer, holder, rival]) await db?.end();
  });

  const { withWorld, post, hire } = createHarness(
    () => loaded,
    outside,
    background,
  );

  /** The backend that waits for `blocker`'s lock; throws after 20 s. */
  async function waiterOf(blocker: number): Promise<number> {
    for (let i = 0; i < POLLS; i++) {
      const { rows } = await observer.query<{ pid: number }>(
        "SELECT pid FROM pg_stat_activity WHERE $1 = ANY(pg_blocking_pids(pid))",
        [blocker],
      );
      if (rows[0]) return rows[0].pid;
      await sleep(POLL_MS);
    }
    throw new Error(`No backend waited for ${blocker}`);
  }

  /** Runs `race` with the holder and rival sessions, then ends both. */
  async function withSessions(race: () => Promise<void>) {
    try {
      await race();
    } finally {
      await holder.query("ROLLBACK");
      await rival.query("ROLLBACK");
    }
  }

  /** Holds the hire inside its debit transaction, after its payer locks. */
  async function holdDebit(agentId: string) {
    await holder.query("BEGIN");
    await holder.query(
      `SELECT 1 FROM ${mainnetAgent} WHERE id = $1 FOR UPDATE`,
      [agentId],
    );
  }

  async function orgMember(organizationId: string) {
    const member = await loaded.prisma.member.findFirstOrThrow({
      where: { organizationId },
    });
    return member.userId;
  }

  it(
    "answers 409 and charges nothing when a Task move commits before the debit",
    () =>
      withWorld((world) =>
        withSessions(async () => {
          const agentId = await world.agent();
          serveResource(outside.resource, () => demandOf());
          const first = await world.person("task payer");
          const second = await world.person("new task payer");
          const task = await world.task(first);
          await holder.query("BEGIN");
          await holder.query(
            `UPDATE ${shared("task")} SET "ownerId" = $2, "workspaceId" = $3 WHERE id = $1`,
            [task.taskId, second.userId, second.workspaceId],
          );
          const hiring = post(`/tasks/${task.taskId}/x402-jobs`, task.token, {
            ...hire(),
            agentId,
          });
          await waiterOf(holderPid);
          await holder.query("COMMIT");

          const answer = await hiring;
          expect(answer.status).toBe(409);
          expect(answer.kind).toBe("concurrency_conflict");
          expect(await world.debits()).toEqual([]);
          expect(await world.jobs()).toEqual([]);
        }),
      ),
    CASE_TIMEOUT,
  );

  it(
    "debits the old payer once and makes a later Task move wait",
    () =>
      withWorld((world) =>
        withSessions(async () => {
          const agentId = await world.agent();
          serveResource(outside.resource, () => demandOf());
          const first = await world.person("task payer");
          const second = await world.person("new task payer");
          const task = await world.task(first);
          await holdDebit(agentId);
          const hiring = post(`/tasks/${task.taskId}/x402-jobs`, task.token, {
            ...hire(),
            agentId,
          });
          const hirePid = await waiterOf(holderPid);

          await rival.query("BEGIN");
          const moving = rival.query(
            `UPDATE ${shared("task")} SET "ownerId" = $2, "workspaceId" = $3 WHERE id = $1`,
            [task.taskId, second.userId, second.workspaceId],
          );
          expect(await waiterOf(hirePid)).toBe(rivalPid);
          await holder.query("ROLLBACK");

          const answer = await hiring;
          expect(answer.status).toBe(201);
          await moving;
          await rival.query("COMMIT");
          expect(await world.debits()).toEqual([
            {
              amount: -2n * CREDIT,
              userId: first.userId,
              organizationId: null,
            },
          ]);
        }),
      ),
    CASE_TIMEOUT,
  );

  it(
    "answers 403 and charges nothing when a membership removal commits before the debit",
    () =>
      withWorld((world) =>
        withSessions(async () => {
          const agentId = await world.agent();
          serveResource(outside.resource, () => demandOf());
          const org = await world.organization("removed member org");
          const userId = await orgMember(org.organizationId);
          await holder.query("BEGIN");
          await holder.query(
            `DELETE FROM ${shared("member")} WHERE "organizationId" = $1 AND "userId" = $2`,
            [org.organizationId, userId],
          );
          const hiring = post(`/agents/${agentId}/x402-jobs`, org.key, hire(), {
            "X-Organization-Slug": org.slug,
          });
          await waiterOf(holderPid);
          await holder.query("COMMIT");

          const answer = await hiring;
          expect(answer.status).toBe(403);
          expect(answer.message).toContain("no longer a member");
          expect(await world.debits()).toEqual([]);
          expect(await world.jobs()).toEqual([]);
        }),
      ),
    CASE_TIMEOUT,
  );

  it(
    "debits the Organization once and makes a later membership removal wait",
    () =>
      withWorld((world) =>
        withSessions(async () => {
          const agentId = await world.agent();
          serveResource(outside.resource, () => demandOf());
          const org = await world.organization("member org");
          const userId = await orgMember(org.organizationId);
          await holdDebit(agentId);
          const hiring = post(`/agents/${agentId}/x402-jobs`, org.key, hire(), {
            "X-Organization-Slug": org.slug,
          });
          const hirePid = await waiterOf(holderPid);

          await rival.query("BEGIN");
          const removing = rival.query(
            `DELETE FROM ${shared("member")} WHERE "organizationId" = $1 AND "userId" = $2`,
            [org.organizationId, userId],
          );
          expect(await waiterOf(hirePid)).toBe(rivalPid);
          await holder.query("ROLLBACK");

          const answer = await hiring;
          expect(answer.status).toBe(201);
          await removing;
          await rival.query("COMMIT");
          expect(await world.debits()).toEqual([
            {
              amount: -2n * CREDIT,
              userId,
              organizationId: org.organizationId,
            },
          ]);
        }),
      ),
    CASE_TIMEOUT,
  );
});
