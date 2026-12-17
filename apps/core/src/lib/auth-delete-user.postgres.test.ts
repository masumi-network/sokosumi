/**
 * A user deletes their own account through Better Auth's `/auth/delete-user`:
 * Core's preflight, then its deletion flow. On the split layout the preflight
 * must read Jobs and payments from a Network's schema.
 * RUN_DATABASE_INTEGRATION_TESTS=true DATABASE_URL=postgresql://… pnpm --filter core test src/lib/auth-delete-user.postgres.test.ts
 */
// First: schemas built before this module loads have no `.openapi`, and the
// `/v1` router needs it on the ones `@sokosumi/utils` exports.
import "@hono/zod-openapi";

import { randomUUID } from "node:crypto";
import { TaskPaymentClaimStatus } from "@sokosumi/database";
import {
  createSqlTables,
  netTable,
  sharedTable,
} from "@sokosumi/database/sql-tables";
import { expectConsole } from "@sokosumi/utils/test-console";
import { v7 } from "uuid";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import { getEnv } from "@/config/env";
import { cleanupCalendarErasureResources } from "@/helpers/calendar-erasure";
import { deleteStripeCustomerBestEffort } from "@/helpers/stripe-customer-delete";
import prisma from "@/lib/db/prisma";
import type { Network } from "@/lib/network";
import { expectCoreLog } from "@/test/core-log";
import { onSplitLayout, testSchemaNames } from "@/test/split-layout";
import {
  createCoreApp,
  createPasswordUser,
  ORIGIN,
  signIn,
} from "@/test-fixtures/core-session";
import {
  insertRow,
  seedAgent,
  seedJob,
} from "@/test-fixtures/user-deletion-world";

const {
  stripeClientCreateUserCustomerMock,
  webhookServiceCallAccountCreatedMock,
  webhookServiceCallUserWebhookMock,
  deleteStripeCustomerBestEffortMock,
} = vi.hoisted(() => ({
  stripeClientCreateUserCustomerMock: vi.fn(),
  webhookServiceCallAccountCreatedMock: vi.fn(),
  webhookServiceCallUserWebhookMock: vi.fn(),
  deleteStripeCustomerBestEffortMock: vi.fn(),
}));

vi.mock("@/helpers/background-email", () => ({
  sendEmailInBackground: vi.fn(),
}));
vi.mock("@/clients/stripe.client", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/clients/stripe.client")>();
  return {
    ...actual,
    stripeClient: {
      ...actual.stripeClient,
      createUserCustomer: stripeClientCreateUserCustomerMock,
    },
  };
});
vi.mock("@/services/webhook.service", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/services/webhook.service")>();
  return {
    ...actual,
    webhookService: {
      ...actual.webhookService,
      callAccountCreated: webhookServiceCallAccountCreatedMock,
      callUserWebhook: webhookServiceCallUserWebhookMock,
    },
  };
});

const race = vi.hoisted(() => ({
  afterSweep: undefined as (() => Promise<void>) | undefined,
}));
vi.mock("@/helpers/user-deletion-network", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/helpers/user-deletion-network")>();
  return {
    ...actual,
    deleteTerminalClaims: async (
      ...args: Parameters<typeof actual.deleteTerminalClaims>
    ) => {
      await actual.deleteTerminalClaims(...args);
      const afterSweep = race.afterSweep;
      race.afterSweep = undefined;
      await afterSweep?.();
    },
  };
});
vi.mock("@/helpers/calendar-erasure", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/helpers/calendar-erasure")>();
  return {
    ...actual,
    cleanupCalendarErasureResources: vi.fn(
      actual.cleanupCalendarErasureResources,
    ),
  };
});
vi.mock("@/helpers/stripe-customer-delete", () => ({
  deleteStripeCustomerBestEffort: deleteStripeCustomerBestEffortMock,
}));

const enabled =
  process.env.RUN_DATABASE_INTEGRATION_TESTS === "true" &&
  process.env.DATABASE_URL?.startsWith("postgres");

beforeEach(() => {
  stripeClientCreateUserCustomerMock.mockResolvedValue({});
  webhookServiceCallAccountCreatedMock.mockResolvedValue(undefined);
  webhookServiceCallUserWebhookMock.mockResolvedValue(undefined);
  deleteStripeCustomerBestEffortMock.mockResolvedValue(undefined);
});

describe.skipIf(!enabled)("a user deletes their own account", () => {
  let app: ReturnType<typeof createCoreApp>;
  const userIds: string[] = [];
  const agentId = randomUUID();
  const jobId = randomUUID();

  async function signedIn(name: string) {
    const user = await createPasswordUser(name);
    userIds.push(user.id);
    const cookie = await signIn(app, user.email);
    const request = (path: string, method: "GET" | "POST") =>
      app.request(`${ORIGIN}${path}`, {
        method,
        headers: { origin: ORIGIN, cookie, "content-type": "application/json" },
        ...(method === "POST" ? { body: "{}" } : {}),
      });
    return { user, request };
  }

  beforeAll(async () => {
    app = createCoreApp();
    await seedAgent(prisma, "mainnet", agentId);
  }, 60_000);

  afterAll(async () => {
    await prisma.$executeRaw`DELETE FROM ${netTable("mainnet", "Job")} WHERE "id" = ${jobId}`;
    await prisma.$executeRaw`DELETE FROM ${netTable("mainnet", "Agent")} WHERE "id" = ${agentId}`;
    await prisma.$executeRaw`DELETE FROM ${netTable("mainnet", "AgentPricing")} WHERE "id" = ${agentId}`;
    await prisma.user.deleteMany({ where: { id: { in: userIds } } });
    await prisma.$disconnect();
  }, 60_000);

  it("previews no blocker, then deletes the account", async () => {
    const { user, request } = await signedIn("Deletes herself");
    // Sign in with Claude stores only the subject, on this row (ADR 0097).
    const claudeSubject = `claude-${randomUUID()}`;
    await prisma.account.create({
      data: {
        id: randomUUID(),
        userId: user.id,
        providerId: "claude",
        accountId: claudeSubject,
      },
    });

    const preview = await request("/v1/users/me/deletion", "GET");
    expect(preview.status).toBe(200);
    expect((await preview.json()).data).toEqual({ blockers: [] });

    const response = await request("/auth/delete-user", "POST");
    expect(response.status).toBe(200);
    expect(await prisma.user.findUnique({ where: { id: user.id } })).toBeNull();
    expect(
      await prisma.account.findFirst({
        where: { providerId: "claude", accountId: claudeSubject },
      }),
    ).toBeNull();
  });

  it("refuses while the user owns a Job that has not finished, and keeps the account", async () => {
    const { user, request } = await signedIn("Has a running Job");
    // A bare personal workspace, removed with the user: the route that
    // creates one also grants credits, which this test does not need.
    const { workspace } = await prisma.user.update({
      where: { id: user.id },
      data: { workspace: { create: {} } },
      select: { workspace: { select: { id: true } } },
    });
    if (!workspace) throw new Error("The workspace was not created");
    await seedJob(prisma, "mainnet", {
      id: jobId,
      agentId,
      workspaceId: workspace.id,
      ownerId: user.id,
    });

    const response = await request("/auth/delete-user", "POST");
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ code: "IN_FLIGHT_JOB" });
    expect(
      await prisma.user.findUnique({ where: { id: user.id } }),
    ).not.toBeNull();
  });
  describe("a claim that survives the sweep", () => {
    let fixture: Awaited<ReturnType<typeof signedIn>>;
    let debit: string;
    let claim: string;
    let refund: string;
    let workspaceId: string;
    let taskId: string;
    let tables: ReturnType<typeof createSqlTables>;
    let wasOn: boolean;
    const message =
      "A task payment still depends on this account, so it was not deleted. Try again later or contact support.";

    beforeEach(async () => {
      wasOn = getEnv().NETWORK_PREPROD_ENABLED;
      getEnv().NETWORK_PREPROD_ENABLED = false;
      const schemas = testSchemaNames();
      tables = createSqlTables({
        shared: schemas.DATABASE_SCHEMA_SHARED,
        mainnet: schemas.DATABASE_SCHEMA_MAINNET,
        preprod: schemas.DATABASE_SCHEMA_PREPROD,
        preprodOn: onSplitLayout,
      });
      fixture = await signedIn("Surviving payment");
      debit = v7();
      refund = v7();
      claim = v7();
      workspaceId = v7();
      taskId = v7();
      await prisma.user.update({
        where: { id: fixture.user.id },
        data: {
          preprodEnabled: true,
          workspace: { create: { id: workspaceId } },
        },
      });
      await insertRow(prisma, sharedTable("task"), {
        id: taskId,
        updatedAt: new Date(),
        name: "Private work",
        status: "COMPLETED",
        workspaceId,
        ownerId: fixture.user.id,
        visibility: "PRIVATE",
      });
      for (const network of onSplitLayout
        ? (["mainnet", "preprod"] as const)
        : (["mainnet"] as const)) {
        await insertRow(prisma, tables.netTable(network, "Transaction"), {
          id: debit,
          userId: fixture.user.id,
          amount: -1,
          updatedAt: new Date(),
        });
      }
      vi.mocked(cleanupCalendarErasureResources).mockClear();
      vi.mocked(deleteStripeCustomerBestEffort).mockClear();
    });

    afterEach(async () => {
      race.afterSweep = undefined;
      await prisma.task.deleteMany({ where: { id: taskId } });
      getEnv().NETWORK_PREPROD_ENABLED = wasOn;
      for (const network of onSplitLayout
        ? (["mainnet", "preprod"] as const)
        : (["mainnet"] as const)) {
        await prisma.$executeRaw`DELETE FROM ${tables.netTable(network, "task_payment_claim")} WHERE id = ${claim}`;
        await prisma.$executeRaw`DELETE FROM ${tables.netTable(network, "Transaction")} WHERE id IN (${debit}, ${refund})`;
      }
    });

    async function addClaim(
      network: Network,
      status: TaskPaymentClaimStatus = TaskPaymentClaimStatus.PURCHASED,
    ) {
      if (status === TaskPaymentClaimStatus.REFUNDED) {
        await insertRow(prisma, tables.netTable(network, "Transaction"), {
          id: refund,
          userId: fixture.user.id,
          amount: 1,
          updatedAt: new Date(),
        });
      }
      await insertRow(prisma, tables.netTable(network, "task_payment_claim"), {
        id: claim,
        transactionId: debit,
        refundTransactionId:
          status === TaskPaymentClaimStatus.REFUNDED ? refund : null,
        network,
        blockchainIdentifier: claim,
        purchasePayload: {},
        status,
        updatedAt: new Date(),
      });
    }

    async function snapshot() {
      const account = await prisma.user.findUnique({
        where: { id: fixture.user.id },
        include: { sessions: true, accounts: true, workspace: true },
      });
      const task = await prisma.task.findUnique({ where: { id: taskId } });
      const money = [];
      for (const network of onSplitLayout
        ? (["mainnet", "preprod"] as const)
        : (["mainnet"] as const)) {
        money.push(
          await prisma.$queryRaw`SELECT * FROM ${tables.netTable(network, "Transaction")} WHERE id IN (${debit}, ${refund}) ORDER BY id`,
        );
        money.push(
          await prisma.$queryRaw`SELECT * FROM ${tables.netTable(network, "task_payment_claim")} WHERE id = ${claim}`,
        );
      }
      return { account, task, money };
    }

    describe.runIf(onSplitLayout).each(Object.values(TaskPaymentClaimStatus))(
      "off-Preprod %s claim",
      (status) => {
        beforeEach(() => addClaim("preprod", status));
        it("refuses deletion and rolls back earlier cleanup", async () => {
          const before = await snapshot();
          const preview = await fixture.request("/v1/users/me/deletion", "GET");
          expect((await preview.json()).data).toEqual({ blockers: [] });
          expectCoreLog(
            "warn",
            "Account deletion refused by a task payment claim",
          );
          const response = await fixture.request("/auth/delete-user", "POST");
          expect(response.status).toBe(400);
          expect(await response.json()).toEqual({
            code: "ACCOUNT_DELETION_TASK_PAYMENT_CLAIM",
            message,
          });
          expect(await snapshot()).toEqual(before);
          expect(cleanupCalendarErasureResources).not.toHaveBeenCalled();
          expect(deleteStripeCustomerBestEffort).not.toHaveBeenCalled();
          const next = await fixture.request("/v1/users/me/deletion", "GET");
          expect(next.status).toBe(200);
        });
        it("allows an unrelated signed-in account to delete", async () => {
          const other = await signedIn("Unrelated account");
          expect(
            (await other.request("/auth/delete-user", "POST")).status,
          ).toBe(200);
          expect(
            await prisma.user.findUnique({ where: { id: fixture.user.id } }),
          ).not.toBeNull();
        });
      },
    );

    // Both the debit and the refund restrict the deletion. Which violation
    // PostgreSQL reports follows the heap order of the two rows (the order the
    // cascade scans them), not the order they were inserted: a slot freed by
    // VACUUM can put the later row first. So the case accepts either key.
    it.runIf(onSplitLayout)(
      "refuses a real refunded claim on one of its transaction keys and preserves every row",
      async () => {
        await addClaim("preprod", TaskPaymentClaimStatus.REFUNDED);
        const claimKey =
          /^task_payment_claim_(transactionId|refundTransactionId)_fkey$/;
        const before = await snapshot();
        const error = await prisma
          .$transaction(async (tx) => {
            await tx.task.deleteMany({ where: { id: taskId } });
            return tx.user.deleteMany({ where: { id: fixture.user.id } });
          })
          .catch((error: unknown) => error);
        expect(error).toMatchObject({
          code: "P2003",
          meta: {
            modelName: "User",
            driverAdapterError: {
              cause: {
                kind: "ForeignKeyConstraintViolation",
                constraint: { index: expect.stringMatching(claimKey) },
              },
            },
          },
        });
        expect(await snapshot()).toEqual(before);
        const warnings = expectCoreLog(
          "warn",
          "Account deletion refused by a task payment claim",
        );
        const response = await fixture.request("/auth/delete-user", "POST");
        expect(response.status).toBe(400);
        expect(await response.json()).toEqual({
          code: "ACCOUNT_DELETION_TASK_PAYMENT_CLAIM",
          message,
        });
        expect(warnings).toHaveLength(1);
        expect(warnings[0].event.warnings).toEqual([
          {
            message: "Account deletion refused by a task payment claim",
            why: "A task payment claim still references an account transaction.",
            details: {
              operation: "prepare_user_deletion",
              constraint: expect.stringMatching(claimKey),
            },
            requestLogIndex: expect.any(Number),
          },
        ]);
        expect(await snapshot()).toEqual(before);
        expect(cleanupCalendarErasureResources).not.toHaveBeenCalled();
        expect(deleteStripeCustomerBestEffort).not.toHaveBeenCalled();
      },
    );

    it("keeps the late Mainnet-claim contract for this layout and permits a terminal retry", async () => {
      race.afterSweep = () => addClaim("mainnet");
      if (onSplitLayout) {
        expectCoreLog(
          "warn",
          "Account deletion refused by a task payment claim",
        );
      } else {
        expectCoreLog("error", "", 1);
        expectConsole("error", "# SERVER_ERROR:", 1);
      }
      const response = await fixture.request("/auth/delete-user", "POST");
      expect(response.status).toBe(onSplitLayout ? 400 : 500);
      if (onSplitLayout) {
        expect(await response.json()).toEqual({
          code: "ACCOUNT_DELETION_TASK_PAYMENT_CLAIM",
          message,
        });
      } else {
        expect(await response.text()).toBe("");
      }
      expect(
        await prisma.user.findUnique({ where: { id: fixture.user.id } }),
      ).not.toBeNull();
      expect(
        await prisma.task.findUnique({ where: { id: taskId } }),
      ).not.toBeNull();
      expect(cleanupCalendarErasureResources).not.toHaveBeenCalled();
      expect(deleteStripeCustomerBestEffort).not.toHaveBeenCalled();
      const retried = await fixture.request("/auth/delete-user", "POST");
      expect(retried.status).toBe(200);
      expect(
        await prisma.user.findUnique({ where: { id: fixture.user.id } }),
      ).toBeNull();
    });
  });
});
