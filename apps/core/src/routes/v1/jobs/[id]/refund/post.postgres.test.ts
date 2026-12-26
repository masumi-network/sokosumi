/**
 * Who may request a Job refund, and what a refused one leaves behind, on a
 * real PostgreSQL. Only the payment node is stubbed. The refund's transactions
 * and Network isolation are in `routes/v1/jobs/writes.postgres.test.ts`.
 *
 * Run: RUN_DATABASE_INTEGRATION_TESTS=true DATABASE_URL=postgresql://… pnpm --filter core exec vitest run "src/routes/v1/jobs/[id]/refund/post.postgres.test.ts"
 */
// First: schemas built before this module loads have no `.openapi`.
import "@hono/zod-openapi";

import { randomUUID } from "node:crypto";
import { err, ok } from "neverthrow";
import type { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import {
  CASE_TIMEOUT,
  createHarness,
  type Loaded,
  load,
  SETUP_TIMEOUT,
  type World,
} from "@/test-fixtures/x402-job-world";

const pools = vi.hoisted(() => [] as Pool[]);
const requestRefund = vi.hoisted(() => vi.fn());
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
vi.mock("@/clients/masumi", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/clients/masumi")>()),
  masumiClients: () => ({ payment: { requestRefund } }),
}));

const enabled =
  process.env.RUN_DATABASE_INTEGRATION_TESTS === "true" &&
  process.env.DATABASE_URL?.startsWith("postgres");

afterAll(async () => {
  vi.unstubAllEnvs();
  await Promise.all(pools.map((pool) => pool.end()));
});

describe.runIf(enabled)("Job refund request (PostgreSQL)", () => {
  let loaded: Loaded;
  beforeAll(async () => {
    loaded = await load();
  }, SETUP_TIMEOUT);

  const { withWorld, post } = createHarness(
    () => loaded,
    { payX402: vi.fn(), resource: vi.fn() },
    [],
  );

  /** An Organization with an admin, two members and one paid Job. */
  async function paidJob(world: World, owned: boolean) {
    requestRefund.mockReset();
    requestRefund.mockResolvedValue(ok({}));
    const org = await world.organization("refund org");
    const { organizationId } = org;
    const [owner, other, admin] = await Promise.all(
      ["refund owner", "refund member", "refund admin"].map((name) =>
        world.member(organizationId, name),
      ),
    );
    if (!owner || !other || !admin) throw new Error("Members missing");
    await loaded.prisma.member.updateMany({
      where: { organizationId, userId: admin.userId },
      data: { role: "admin" },
    });
    const workspace = await loaded.prisma.workspace.findUniqueOrThrow({
      where: { organizationId },
    });
    const id = randomUUID();
    const now = new Date();
    const charge = await loaded.mainnet().transaction.create({
      data: { amount: -1n, organizationId },
    });
    await loaded.mainnet().job.create({
      data: {
        id,
        name: "Refund fixture",
        jobType: "PAID",
        agentId: await world.agent(),
        agentJobId: `agent-${id}`,
        ownerId: owned ? owner.userId : null,
        creatorUserId: owner.userId,
        organizationId,
        workspaceId: workspace.id,
        transactionId: charge.id,
        identifierFromPurchaser: "fixture-purchaser",
        blockchainIdentifier: `chain-${id}`,
        payByTime: now,
        submitResultTime: now,
        unlockTime: now,
        externalDisputeUnlockTime: now,
        sellerVkey: "fixture-vkey",
        purchase: {
          create: {
            externalId: `purchase-${id}`,
            onChainStatus: "FUNDS_LOCKED",
          },
        },
      },
    });
    return {
      owner,
      other,
      admin,
      blockchainIdentifier: `chain-${id}`,
      refund: (key: string) => post(`/jobs/${id}/refund`, key, {}),
      purchase: () =>
        loaded.mainnet().jobPurchase.findUniqueOrThrow({
          where: { jobId: id },
        }),
    };
  }

  it(
    "lets only the Job's owner request it, not a member or an admin",
    () =>
      withWorld(async (world) => {
        const job = await paidJob(world, true);
        const before = await job.purchase();
        for (const { key } of [job.other, job.admin]) {
          expect((await job.refund(key)).status).toBe(403);
        }
        expect(requestRefund).not.toHaveBeenCalled();
        expect(await job.purchase()).toEqual(before);

        expect((await job.refund(job.owner.key)).status).toBe(200);
        expect(requestRefund.mock.calls).toEqual([[job.blockchainIdentifier]]);
        expect((await job.purchase()).nextAction).toBe(
          "SET_REFUND_REQUESTED_REQUESTED",
        );
      }),
    CASE_TIMEOUT,
  );

  it(
    "lets only an Organization admin request it for a Job without an owner",
    () =>
      withWorld(async (world) => {
        const job = await paidJob(world, false);
        const before = await job.purchase();
        expect((await job.refund(job.other.key)).status).toBe(403);
        expect(requestRefund).not.toHaveBeenCalled();
        expect(await job.purchase()).toEqual(before);

        expect((await job.refund(job.admin.key)).status).toBe(200);
        expect(requestRefund).toHaveBeenCalledOnce();
      }),
    CASE_TIMEOUT,
  );

  it(
    "leaves the purchase unchanged when the payment node refuses",
    () =>
      withWorld(async (world) => {
        const job = await paidJob(world, true);
        const before = await job.purchase();
        requestRefund.mockResolvedValue(err("fixture refusal"));
        expect((await job.refund(job.owner.key)).status).toBe(422);
        expect(requestRefund).toHaveBeenCalledOnce();
        expect(await job.purchase()).toEqual(before);
      }),
    CASE_TIMEOUT,
  );
});
