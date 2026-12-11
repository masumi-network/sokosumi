/**
 * The X402 Job settlement sync and the replay's settlement hint on a real
 * PostgreSQL. Jobs come from real hires over HTTP (`POST /v1/agents/{id}/x402-jobs`);
 * only the payment node and the resource's HTTP are stubbed, and the sync gets
 * the node's `Failed` list injected.
 *
 * Run: RUN_DATABASE_INTEGRATION_TESTS=true DATABASE_URL=postgresql://… pnpm --filter core exec vitest run src/services/x402-job-settlement.postgres.test.ts
 */
// First: schemas built before this module loads have no `.openapi`.
import "@hono/zod-openapi";

import { randomBytes } from "node:crypto";
import type { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import {
  ANSWER,
  CASE_TIMEOUT,
  CREDIT,
  createHarness,
  demandOf,
  type Loaded,
  load,
  SETUP_TIMEOUT,
  serveResource,
  type World,
} from "@/test-fixtures/x402-job-world";

const pools = vi.hoisted(() => [] as Pool[]);
const background = vi.hoisted(() => [] as Promise<unknown>[]);
const outside = vi.hoisted(() => ({
  payX402: vi.fn(),
  resource: vi.fn(),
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

const enabled =
  process.env.RUN_DATABASE_INTEGRATION_TESTS === "true" &&
  process.env.DATABASE_URL?.startsWith("postgres");

const HOUR = 3_600_000;

afterAll(async () => {
  vi.unstubAllEnvs();
  await Promise.all(pools.map((pool) => pool.end()));
});

/** The node's answer header that names `transaction` as the settlement. */
function paymentResponse(transaction: string) {
  return Buffer.from(
    JSON.stringify({ success: true, transaction, network: "eip155:8453" }),
  ).toString("base64");
}

function nonceOf(header: string): string {
  const payload = JSON.parse(Buffer.from(header, "base64").toString()) as {
    payload: { authorization: { nonce: string } };
  };
  return payload.payload.authorization.nonce;
}

describe.runIf(enabled)("x402 Job settlement (PostgreSQL)", () => {
  let loaded: Loaded;
  let sync: typeof import("@/services/x402-job-settlement.service");
  let scope: () => import("@/lib/db/network-scope").NetworkScope;
  beforeAll(async () => {
    loaded = await load();
    sync = await import("@/services/x402-job-settlement.service");
    const { createNetworkScope } = await import("@/lib/db/network-scope");
    scope = () => createNetworkScope("mainnet");
  }, SETUP_TIMEOUT);

  const { withWorld, post, hire } = createHarness(
    () => loaded,
    outside,
    background,
  );

  /** Hires once and moves the Job out of the minimum age. */
  async function agedHire(world: World, agentId: string, key: string) {
    const body = hire();
    const answer = await post(`/agents/${agentId}/x402-jobs`, key, body);
    expect(answer.status).toBe(201);
    const id = answer.data?.job.id ?? "";
    const job = await loaded.mainnet().job.update({
      where: { id },
      data: { createdAt: new Date(Date.now() - HOUR) },
      select: { x402AttemptId: true },
    });
    expect(job.x402AttemptId).toMatch(/^fixture-attempt-/);
    return { id, body, attemptId: job.x402AttemptId ?? "" };
  }

  async function refunds(world: World, userId: string) {
    const credits = await loaded.mainnet().transaction.findMany({
      where: { userId, amount: { gt: 0n } },
      select: { amount: true },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    });
    // The grant is the first credit; every other one is a refund.
    void world;
    return credits.slice(1).map((credit) => credit.amount);
  }

  it(
    "refunds a Failed payment once, also across overlapping runs, and leaves the others charged",
    () =>
      withWorld(async (world) => {
        const agentId = await world.agent();
        serveResource(outside.resource, () => demandOf());
        const person = await world.person("settlement payer");
        const failed = await agedHire(world, agentId, person.key);
        const settled = await agedHire(world, agentId, person.key);

        const listFailedAttempts = vi.fn(async () => ({
          ok: true as const,
          attempts: [
            {
              id: "someone-elses-attempt",
              createdAt: new Date(),
              status: "Failed" as const,
            },
            {
              id: failed.attemptId,
              createdAt: new Date(),
              status: "Failed" as const,
            },
            // Never refunded, even if the node's filter let it through.
            {
              id: settled.attemptId,
              createdAt: new Date(),
              status: "Settled" as const,
            },
          ],
        }));
        const run = () =>
          sync.syncX402JobSettlements({
            scope: scope(),
            shouldContinue: () => true,
            listFailedAttempts,
          });

        const [a, b] = await Promise.all([run(), run()]);
        expect(a.refunded + b.refunded).toBe(1);
        expect(a.failed + b.failed).toBe(0);
        expect(await refunds(world, person.userId)).toEqual([2n * CREDIT]);

        const again = await run();
        expect(again).toMatchObject({ open: 1, refunded: 0, failed: 0 });
        expect(await refunds(world, person.userId)).toEqual([2n * CREDIT]);

        const jobs = await world.jobs();
        const byId = new Map(jobs.map((job) => [job.id, job]));
        expect(byId.get(failed.id)?.x402UnsettledAt).not.toBeNull();
        expect(byId.get(failed.id)?.refundedTransactionId).not.toBeNull();
        expect(byId.get(settled.id)?.x402UnsettledAt).toBeNull();
        expect(byId.get(settled.id)?.refundedTransactionId).toBeNull();

        // A repeat of the refunded hire reports no charge.
        const repeat = await post(
          `/agents/${agentId}/x402-jobs`,
          person.key,
          failed.body,
        );
        expect(repeat.status).toBe(200);
        expect(repeat.data).toMatchObject({
          quotedCredits: 2,
          chargedCredits: 0,
        });
      }),
    CASE_TIMEOUT,
  );

  it(
    "skips a run without open Jobs, and stops on a node error without a refund",
    () =>
      withWorld(async (world) => {
        const agentId = await world.agent();
        serveResource(outside.resource, () => demandOf());
        const person = await world.person("node error payer");
        const listFailedAttempts = vi.fn(async () => ({
          ok: false as const,
          error: "x402 payments 503",
        }));
        const run = () =>
          sync.syncX402JobSettlements({
            scope: scope(),
            shouldContinue: () => true,
            listFailedAttempts,
          });

        // A Job inside its minimum age is not open yet.
        const young = await post(
          `/agents/${agentId}/x402-jobs`,
          person.key,
          hire(),
        );
        expect(young.status).toBe(201);
        const quiet = await run();
        expect(quiet.stopped).toBeNull();
        expect(quiet.refunded).toBe(0);

        await agedHire(world, agentId, person.key);
        const broken = await run();
        expect(broken).toMatchObject({ refunded: 0, stopped: "node_error" });
        expect(listFailedAttempts).toHaveBeenCalledTimes(1);
        expect(await refunds(world, person.userId)).toEqual([]);
      }),
    CASE_TIMEOUT,
  );

  it(
    "retries a 502 replay once, and stores a seller tx hash but never the nonce",
    () =>
      withWorld(async (world) => {
        const agentId = await world.agent();
        const person = await world.person("replay payer");
        const txHash = `0x${randomBytes(32).toString("hex")}`;

        let calls = 0;
        const paidHeaders = serveResource(
          outside.resource,
          () => demandOf(),
          () => {
            calls += 1;
            return calls === 1
              ? new Response("bad gateway", { status: 502 })
              : new Response(ANSWER, {
                  status: 200,
                  headers: { "payment-response": paymentResponse(txHash) },
                });
          },
        );
        const retried = await post(
          `/agents/${agentId}/x402-jobs`,
          person.key,
          hire(),
        );
        expect(retried.status).toBe(201);
        expect(retried.data?.job.status).toBe("completed");
        expect(paidHeaders).toHaveLength(2);
        expect(outside.payX402).toHaveBeenCalledTimes(1);

        const echoes = serveResource(
          outside.resource,
          () => demandOf(),
          (header) =>
            new Response(ANSWER, {
              status: 200,
              headers: { "payment-response": paymentResponse(nonceOf(header)) },
            }),
        );
        const echoed = await post(
          `/agents/${agentId}/x402-jobs`,
          person.key,
          hire(),
        );
        expect(echoed.status).toBe(201);
        expect(echoes).toHaveLength(1);

        const jobs = await world.jobs();
        const hint = (id: string | undefined) =>
          jobs.find((job) => job.id === id)?.x402SettlementTxHash;
        expect(hint(retried.data?.job.id)).toBe(txHash);
        expect(hint(echoed.data?.job.id)).toBeNull();
        expect(JSON.stringify(jobs)).not.toContain(nonceOf(echoes[0] ?? ""));
      }),
    CASE_TIMEOUT,
  );
});
