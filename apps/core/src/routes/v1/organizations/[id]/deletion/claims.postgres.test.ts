import "@hono/zod-openapi";

import type { Prisma, TaskPaymentClaimStatus } from "@sokosumi/database";
import { workspaceRepository } from "@sokosumi/database/repositories";
import { v7 as uuidv7 } from "uuid";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { evaluateLockedOrganizationDeletion } from "@/helpers/deletion-evaluate";
import { createPersonalWorkspace } from "@/helpers/personal-workspace";
import { createNetworkScope, type NetworkDb } from "@/lib/db/network-scope";
import prisma from "@/lib/db/prisma";
import type { Network } from "@/lib/network";
import {
  markTaskPaymentClaimPurchased,
  preprodClaimFence,
} from "@/services/task-payment-claim.service";
import { onSplitLayout } from "@/test/split-layout";
import {
  createCoreApp,
  createPasswordUser,
  ORIGIN,
  signIn,
} from "@/test-fixtures/core-session";
import {
  keepControl,
  made,
  setControl,
} from "@/test-fixtures/preprod-task-payment";

await vi.hoisted(async () => {
  const { isSplitLayout } = await import("@/test/split-layout-pending");
  vi.stubEnv("NETWORK_PREPROD_ENABLED", String(isSplitLayout(process.env)));
});

const gates = vi.hoisted(() => ({
  beforePreview: undefined as (() => Promise<void>) | undefined,
  afterPreview: undefined as (() => Promise<void>) | undefined,
  afterCheck: undefined as ((pid: number) => Promise<void>) | undefined,
}));
vi.mock("@/helpers/deletion-evaluate", async (importOriginal) => {
  const rules =
    await importOriginal<typeof import("@/helpers/deletion-evaluate")>();
  return {
    ...rules,
    async evaluateOrganizationDeletion(
      ...args: Parameters<typeof rules.evaluateOrganizationDeletion>
    ) {
      await gates.beforePreview?.();
      const evaluation = await rules.evaluateOrganizationDeletion(...args);
      await gates.afterPreview?.();
      return evaluation;
    },
    async evaluateLockedOrganizationDeletion(
      ...args: Parameters<typeof rules.evaluateLockedOrganizationDeletion>
    ) {
      const evaluation = await rules.evaluateLockedOrganizationDeletion(
        ...args,
      );
      if (gates.afterCheck) {
        const [{ pid }] = await args[2].$queryRaw<
          { pid: number }[]
        >`SELECT pg_backend_pid() AS pid`;
        await gates.afterCheck(pid);
      }
      return evaluation;
    },
  };
});

const pending = "TASK_PAYMENT_CLAIM_PENDING";
const review = "TASK_PAYMENT_CLAIM_REVIEW_REQUIRED";
const networks: Network[] = onSplitLayout
  ? ["mainnet", "preprod"]
  : ["mainnet"];
const enabled = process.env.RUN_DATABASE_INTEGRATION_TESTS === "true";

function gate() {
  const reached = Promise.withResolvers<number>();
  const release = Promise.withResolvers<void>();
  return {
    reached: reached.promise,
    release: release.resolve,
    hold: (pid = 0) => {
      reached.resolve(pid);
      return release.promise;
    },
  };
}

async function waitForLock(holder: number) {
  await vi.waitFor(
    async () => {
      const [{ waiting }] = await prisma.$queryRaw<{ waiting: boolean }[]>`
      SELECT EXISTS (SELECT FROM pg_stat_activity WHERE datname = current_database()
        AND ${holder}::int = ANY(pg_blocking_pids(pid))) AS waiting
    `;
      expect(waiting).toBe(true);
    },
    { timeout: 5_000, interval: 20 },
  );
}

describe.runIf(enabled)(
  "Organization deletion waits for open Task payment claims",
  () => {
    let app: ReturnType<typeof createCoreApp>;
    let userId: string;
    let cookie: string;
    const orgs: string[] = [];
    const claimIds: string[] = [];

    beforeAll(async () => {
      app = createCoreApp();
      const user = await createPasswordUser("Organization owner");
      userId = user.id;
      await createPersonalWorkspace(userId);
      cookie = await signIn(app, user.email);
    }, 60_000);

    afterAll(async () => {
      if (!userId) return;
      for (const network of networks) {
        const { networkDb } = createNetworkScope(network);
        await networkDb.taskPaymentClaim.deleteMany({
          where: { id: { in: claimIds } },
        });
        await networkDb.transaction.deleteMany({
          where: { id: { in: claimIds } },
        });
      }
      await prisma.task.deleteMany({ where: { organizationId: { in: orgs } } });
      await prisma.organization.deleteMany({ where: { id: { in: orgs } } });
      await prisma.user.delete({ where: { id: userId } });
      vi.unstubAllEnvs();
    }, 60_000);

    async function organization() {
      const id = uuidv7();
      await prisma.organization.create({
        data: {
          id,
          slug: id,
          name: "Organization",
          members: { create: { userId, role: "owner" } },
        },
      });
      await workspaceRepository.upsertOrganizationWorkspace({
        organizationId: id,
        tx: prisma,
      });
      orgs.push(id);
      return id;
    }

    async function writeClaim(
      db: NetworkDb,
      network: Network,
      organizationId: string | null,
      status: TaskPaymentClaimStatus,
      requiresReview: boolean,
      id: string,
      actor: string | null = userId,
    ) {
      const charge = await db.transaction.create({
        data: { id, userId: actor, organizationId, amount: -1n },
      });
      return db.taskPaymentClaim.create({
        data: {
          id,
          transactionId: charge.id,
          network,
          blockchainIdentifier: id,
          purchasePayload: {},
          status,
          reviewRequiredAt: requiresReview ? new Date() : null,
        },
      });
    }

    function claim(
      org: string | null,
      status: TaskPaymentClaimStatus,
      requiresReview = false,
      network: Network = "mainnet",
      id = uuidv7(),
    ) {
      claimIds.push(id);
      return createNetworkScope(network).netTransactionOnce(
        (tx) => writeClaim(tx, network, org, status, requiresReview, id),
        { timeout: 15_000 },
      );
    }

    function remove(id: string) {
      return app.request(`${ORIGIN}/auth/organization/delete`, {
        method: "POST",
        headers: { origin: ORIGIN, cookie, "content-type": "application/json" },
        body: JSON.stringify({ organizationId: id }),
      });
    }

    async function preview(id: string) {
      const response = await app.request(
        `${ORIGIN}/v1/organizations/${id}/deletion`,
        { headers: { cookie } },
      );
      expect(response.status).toBe(200);
      return (await response.json()).data.blockers;
    }

    async function refused(response: Response, code: string) {
      expect(response.status).toBe(400);
      expect(await response.json()).toMatchObject({ code });
    }

    async function deleted(id: string) {
      expect((await remove(id)).status).toBe(200);
      expect(await prisma.organization.count({ where: { id } })).toBe(0);
    }

    it.each([
      [false, [pending]],
      [true, [review]],
    ] as const)(
      "reports an open claim with review required %s",
      async (needsReview, codes) => {
        const org = await organization();
        const open = await claim(org, "PENDING", needsReview);
        const workspace = await prisma.workspace.findUniqueOrThrow({
          where: { organizationId: org },
        });
        const event = await prisma.taskEvent.create({
          data: {
            status: "COMPLETED",
            task: {
              create: {
                name: "Completed Task",
                status: "COMPLETED",
                ownerId: userId,
                organizationId: org,
                workspaceId: workspace.id,
              },
            },
          },
        });
        await createNetworkScope("mainnet").networkDb.taskPaymentClaim.update({
          where: { id: open.id },
          data: { taskEventId: event.id },
        });
        expect(await preview(org)).toEqual(codes);
        await refused(await remove(org), codes[0]);
        await markTaskPaymentClaimPurchased(
          createNetworkScope("mainnet"),
          open.id,
          uuidv7(),
        );
        await deleted(org);
      },
    );

    it("reports review before pending when both claims are open", async () => {
      const org = await organization();
      await claim(org, "PENDING");
      await claim(org, "PENDING", true);
      expect(await preview(org)).toEqual([review, pending]);
      await refused(await remove(org), review);
    });

    it("allows deletion with purchased and refunded claims, and open claims of other payers", async () => {
      const org = await organization();
      const other = await organization();
      const bought = await claim(org, "PURCHASED");
      const refunded = await claim(org, "REFUNDED", true);
      const foreign = await claim(other, "PENDING");
      const personal = await claim(null, "PENDING", true);
      expect(await preview(org)).toEqual([]);
      await deleted(org);
      const db = createNetworkScope("mainnet").networkDb;
      for (const [row, owner] of [
        [bought, null],
        [refunded, null],
        [foreign, other],
        [personal, null],
      ] as const) {
        expect(
          await db.taskPaymentClaim.findUnique({
            where: { id: row.id },
            select: {
              status: true,
              transaction: { select: { organizationId: true, userId: true } },
            },
          }),
        ).toEqual({
          status: row.status,
          transaction: { organizationId: owner, userId },
        });
      }
    });

    it.runIf(onSplitLayout)(
      "rechecks each Network's claims in sequence on the deletion transaction",
      async () => {
        const org = await organization();
        await claim(org, "PENDING", false, "mainnet");
        await claim(org, "PENDING", true, "preprod");

        const completedReads: unknown[] = [];
        let reading = false;
        const db = prisma.$extends({
          query: {
            async $queryRaw({ args, query }) {
              expect(reading).toBe(false);
              reading = true;
              const rows = await query(args);
              reading = false;
              completedReads.push(rows);
              return rows;
            },
          },
        });
        const evaluation = await db.$transaction((tx) =>
          evaluateLockedOrganizationDeletion(
            org,
            userId,
            tx as unknown as Prisma.TransactionClient,
          ),
        );
        expect(completedReads).toEqual(
          expect.arrayContaining([[{ review: false }], [{ review: true }]]),
        );
        expect(evaluation.blockers).toEqual([review, pending]);
      },
    );

    it.runIf(onSplitLayout)(
      "uses the debit on each claim's own Network",
      async () => {
        const org = await organization();
        const other = await organization();
        const twin = await claim(other, "PENDING", true);
        await claim(org, "PENDING", false, "preprod", twin.id);
        expect(await preview(org)).toEqual([pending]);
        await refused(await remove(org), pending);
        // A Preprod claim settles under its fence, as the route's worker does:
        // Preprod open at the generation the claim was admitted at.
        const control = made();
        await keepControl(control);
        try {
          await setControl("open", "10");
          await markTaskPaymentClaimPurchased(
            createNetworkScope("preprod"),
            twin.id,
            uuidv7(),
            undefined,
            preprodClaimFence(10),
          );
        } finally {
          for (const restore of control.removals) await restore();
        }
        await deleted(org);
        expect(
          await createNetworkScope(
            "mainnet",
          ).networkDb.taskPaymentClaim.findUniqueOrThrow({
            where: { id: twin.id },
            select: { status: true },
          }),
        ).toEqual({ status: "PENDING" });
      },
    );

    it.each(
      networks.flatMap((network) =>
        (["payment", "deletion"] as const).map((first) => ({ network, first })),
      ),
    )(
      "orders a new $network payment and deletion when $first goes first",
      async ({ network, first }) => {
        const org = await organization();
        const id = uuidv7();
        claimIds.push(id);
        const held = gate();
        const scope = createNetworkScope(network);
        if (first === "deletion") gates.afterCheck = held.hold;
        const payment = () =>
          scope.netTransactionOnce(
            async (tx) => {
              await writeClaim(tx, network, org, "PENDING", false, id, null);
              if (first === "payment") {
                const [{ pid }] = await tx.$queryRaw<
                  { pid: number }[]
                >`SELECT pg_backend_pid() AS pid`;
                await held.hold(pid);
              }
            },
            { timeout: 15_000 },
          );
        try {
          const writing = first === "payment" ? payment() : undefined;
          const deleting = first === "deletion" ? remove(org) : undefined;
          const pid = await held.reached;
          const paymentResult = Promise.allSettled([writing ?? payment()]);
          const response = deleting ?? remove(org);
          try {
            await waitForLock(pid);
          } finally {
            held.release();
          }
          const [result] = await paymentResult;
          if (first === "payment") {
            expect(result.status).toBe("fulfilled");
            await refused(await response, pending);
          } else {
            expect((await response).status).toBe(200);
            expect(result).toMatchObject({
              status: "rejected",
              reason: { code: "P2003" },
            });
          }
          expect(
            await scope.networkDb.taskPaymentClaim.count({ where: { id } }),
          ).toBe(first === "payment" ? 1 : 0);
        } finally {
          held.release();
          gates.afterCheck = undefined;
        }
      },
      30_000,
    );

    it.each(["review required", "purchased"] as const)(
      "rechecks a new claim that is %s before deletion takes its locks",
      async (state) => {
        const org = await organization();
        const held = gate();
        gates.afterPreview = held.hold;
        const removing = remove(org);
        try {
          await held.reached;
          const open = await claim(org, "PENDING", state === "review required");
          if (state === "purchased") {
            await markTaskPaymentClaimPurchased(
              createNetworkScope("mainnet"),
              open.id,
              uuidv7(),
            );
          }
        } finally {
          held.release();
          gates.afterPreview = undefined;
        }
        if (state === "purchased") expect((await removing).status).toBe(200);
        else await refused(await removing, review);
      },
      30_000,
    );

    it.each(["settlement", "deletion"] as const)(
      "orders a claim settlement and deletion when %s is observed first",
      async (first) => {
        const org = await organization();
        const open = await claim(org, "PENDING");
        const held = gate();
        if (first === "settlement") gates.beforePreview = held.hold;
        else gates.afterPreview = held.hold;
        const removing = remove(org);
        try {
          await held.reached;
          await markTaskPaymentClaimPurchased(
            createNetworkScope("mainnet"),
            open.id,
            uuidv7(),
          );
        } finally {
          held.release();
          gates.beforePreview = undefined;
          gates.afterPreview = undefined;
        }
        if (first === "settlement") expect((await removing).status).toBe(200);
        else {
          await refused(await removing, pending);
          await deleted(org);
        }
      },
      30_000,
    );
  },
);
