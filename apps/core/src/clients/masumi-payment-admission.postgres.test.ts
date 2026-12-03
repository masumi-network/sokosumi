import "@hono/zod-openapi";
import { ssrfSafeFetch } from "@sokosumi/net";
import { afterAll, describe, expect, it, vi } from "vitest";
import { createNetworkScope, type NetworkScope } from "@/lib/db/network-scope";
import prisma from "@/lib/db/prisma";
import {
  preprodClaimFence,
  processTaskPaymentClaim,
} from "@/services/task-payment-claim.service";
import { stubMasumiSyncHttp } from "@/test/masumi-sync-http";
import { onSplitLayout } from "@/test/split-layout";
import {
  createApiKey,
  createCoreApp,
  ORIGIN,
} from "@/test-fixtures/core-session";
import { seedDecisionJob } from "@/test-fixtures/decision-job";
import {
  client,
  coworkerOf,
  creditCosts,
  keepControl,
  made,
  owner,
  payment,
  removeMade,
  rows,
  send,
  setControl,
  task,
  world,
} from "@/test-fixtures/preprod-task-payment";

vi.unmock("@/config/masumi-payment-writes");
vi.hoisted(() => {
  vi.stubEnv("NODE_ENV", "development");
  vi.stubEnv("VERCEL_ENV", undefined);
  vi.stubEnv("CI", undefined);
  vi.stubEnv("NETWORK", "Mainnet");
  vi.stubEnv(
    "NETWORK_PREPROD_ENABLED",
    process.env.DATABASE_SCHEMA_PREPROD === "preprod" ? "true" : "false",
  );
});
vi.mock("@sokosumi/net", async (original) => ({
  ...(await original<typeof import("@sokosumi/net")>()),
  ssrfSafeFetch: vi.fn(() => {
    throw new Error("Unexpected seller request");
  }),
}));

function seedPendingClaim(scope: NetworkScope, userId: string) {
  const payload = payment("lovelace");
  return scope.networkDb.taskPaymentClaim.create({
    data: {
      network: scope.network === "mainnet" ? "Mainnet" : "Preprod",
      blockchainIdentifier: payload.blockchainIdentifier,
      purchasePayload: payload,
      transaction: { create: { userId, amount: -1n } },
    },
  });
}

describe.runIf(process.env.RUN_DATABASE_INTEGRATION_TESTS === "true")(
  "Mainnet payment admission in development",
  () => {
    afterAll(async () => {
      vi.unstubAllGlobals();
      vi.unstubAllEnvs();
      await prisma.$disconnect();
    });

    it("holds Mainnet claims until the runtime permits their purchase", async () => {
      const record = made();
      const http = stubMasumiSyncHttp();
      try {
        const payer = await owner(record, 0);
        const scope = createNetworkScope("mainnet");
        const claim = await seedPendingClaim(scope, payer.id);
        const before = await rows("mainnet", payer.id);
        expect(claim).toMatchObject({
          status: "PENDING",
          attemptCount: 0,
          refundTransactionId: null,
        });
        const direct = await processTaskPaymentClaim(scope, claim.id);
        expect(await rows("mainnet", payer.id)).toEqual(before);
        expect(direct.status).toBe("skipped");
        expect(http.requests).toEqual([]);

        vi.stubEnv("NODE_ENV", "production");
        vi.stubEnv("VERCEL_ENV", "production");
        const resumed = await processTaskPaymentClaim(scope, claim.id);
        expect(resumed).toEqual({
          status: "purchased",
          purchaseId: "fixture-purchase",
        });
        const purchased = await rows("mainnet", payer.id);
        expect(purchased.claims).toMatchObject([
          { status: "PURCHASED", attemptCount: 1, refundTransactionId: null },
        ]);
        expect(purchased.transactions).toEqual(before.transactions);
        expect(http.requests.map(({ credential }) => credential)).toEqual([
          "mainnet payment",
        ]);
      } finally {
        vi.stubEnv("NODE_ENV", "development");
        vi.stubEnv("VERCEL_ENV", undefined);
        await removeMade(record);
      }
    }, 60_000);

    it.runIf(onSplitLayout)(
      "purchases pending Preprod claims in development",
      async () => {
        const record = made();
        const http = stubMasumiSyncHttp();
        try {
          await keepControl(record);
          await setControl("open", "1");
          const payer = await owner(record, 0);
          const scope = createNetworkScope("preprod");
          const claim = await seedPendingClaim(scope, payer.id);
          await processTaskPaymentClaim(scope, claim.id, {
            fence: preprodClaimFence(1),
          });
          expect(
            await scope.networkDb.taskPaymentClaim.findUniqueOrThrow({
              where: { id: claim.id },
            }),
          ).toMatchObject({
            status: "PURCHASED",
            attemptCount: 1,
            externalPurchaseId: "fixture-purchase",
          });
          expect(http.requests.map(({ credential }) => credential)).toEqual([
            "preprod payment",
          ]);
        } finally {
          await removeMade(record);
        }
      },
      60_000,
    );

    it("refuses paid Agent and Task hires, bot hire decisions and Task payments before their reservation or debit", async () => {
      const db = await client();
      const record = made();
      const hire = await seedDecisionJob(db);
      try {
        const payer = await owner(record);
        const coworker = await coworkerOf(record);
        const taskId = await task(record, payer, coworker.id);
        const unit = await creditCosts(record, ["mainnet"]);
        const userKey = await createApiKey(payer.id);
        const app = createCoreApp();
        const outbound = vi.fn(() => {
          throw new Error("Unexpected outbound request");
        });
        vi.stubGlobal("fetch", outbound);
        const before = await world(payer.id, taskId);
        const jobs = () =>
          hire.scope.networkDb.job.count({
            where: { agentId: hire.ids.agent },
          });
        const jobCount = await jobs();
        const input = {
          name: "Fixture hire",
          agentId: hire.ids.agent,
          inputData: {},
          inputSchema: { input_data: [] },
        };
        const refusal = {
          message: "Mainnet payment writes require production",
        };
        for (const [path, key] of [
          [`/v1/agents/${hire.ids.agent}/jobs`, userKey],
          [`/v1/tasks/${taskId}/jobs`, coworker.token],
        ]) {
          const response = await app.request(ORIGIN + path, {
            method: "POST",
            headers: {
              authorization: `Bearer ${key}`,
              "content-type": "application/json",
            },
            body: JSON.stringify(input),
          });
          expect(response.status).toBe(422);
          expect(await response.json()).toMatchObject(refusal);
        }
        const decision = await hire.decision("hire_agent");
        const debits = () =>
          hire.scope.networkDb.transaction.count({
            where: { userId: hire.ids.user, amount: { lt: 0n } },
          });
        const previousDebits = await debits();
        await expect(decision.resolve()).rejects.toMatchObject(refusal);
        expect(await decision.reservation()).toBeNull();
        expect(await decision.links()).toEqual([]);
        expect(await debits()).toBe(previousDebits);
        const event = await send(app, coworker.token, taskId, {
          masumiPayment: payment(unit),
        });
        expect(event).toMatchObject({ status: 422, body: refusal });
        expect(await world(payer.id, taskId)).toEqual(before);
        expect(await jobs()).toBe(jobCount);
        expect(vi.mocked(ssrfSafeFetch).mock.calls.length).toBe(0);
        expect(outbound.mock.calls.length).toBe(0);
      } finally {
        await removeMade(record);
        await hire.cleanup();
        await db.end();
      }
    }, 60000);
  },
);
