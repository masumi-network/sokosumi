import "@hono/zod-openapi";
import { ssrfSafeFetch } from "@sokosumi/net";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import * as config from "@/config/env";
import * as notifications from "@/helpers/billing-notifications";
import * as control from "@/helpers/preprod-control";
import { createRefusedNetworkScope } from "@/lib/db/network-scope";
import prisma from "@/lib/db/prisma";
import { sokoBotRuntimeService } from "@/services/soko-bot-runtime.service";
import { stubMasumiSyncHttp } from "@/test/masumi-sync-http";
import { networkStatementInspector } from "@/test/network-statement-invariants";
import { recordStatements } from "@/test/record-statements";
import { onSplitLayout } from "@/test/split-layout";
import {
  decisionSellerResponse,
  seedDecisionJob,
} from "@/test-fixtures/decision-job";

await vi.hoisted(async () => {
  await (
    await import("@/test-fixtures/delegation-job-history")
  ).useDelegationTestCopy();
});

vi.mock("@sokosumi/net", async (original) => ({
  ...(await original<typeof import("@sokosumi/net")>()),
  ssrfSafeFetch: vi.fn(),
}));

const inspect = networkStatementInspector();
describe.runIf(process.env.RUN_DATABASE_INTEGRATION_TESTS === "true")(
  "seller decisions on a Mainnet turn",
  () => {
    let connection: Client;
    beforeAll(async () => {
      connection = new Client({ connectionString: process.env.DATABASE_URL });
      await connection.connect();
    });
    afterAll(async () => {
      await connection?.end();
      await prisma.$disconnect();
      vi.unstubAllEnvs();
    });
    it.each(onSplitLayout ? [false, true] : [false])(
      "applies hire and input on Mainnet with Preprod enabled %s",
      async (enabled) => {
        const world = await seedDecisionJob(connection);
        const env = config.getEnv();
        const settings = vi
          .spyOn(config, "getEnv")
          .mockReturnValue({ ...env, NETWORK_PREPROD_ENABLED: enabled });
        const notice = vi
          .spyOn(notifications, "notifyLowBalanceAfterCharge")
          .mockResolvedValue(undefined);
        const access = vi.spyOn(control, "requirePreprodTurnMayProceed");
        const node = stubMasumiSyncHttp();
        node.purchaseId = (input) =>
          `purchase-${input.identifierFromPurchaser}`;
        vi.mocked(ssrfSafeFetch)
          .mockReset()
          .mockImplementation(async (url, init) =>
            decisionSellerResponse(world.ids.agent, url, init.body),
          );
        try {
          for (const tool of ["hire_agent", "provide_job_input"] as const) {
            const decision = await world.decision(tool);
            const trace = recordStatements();
            const result = await decision.resolve().finally(trace.restore);
            await inspect(trace, "mainnet");
            expect(result.status).toBe("ACCEPTED");
            const id = result.resultingEntityId!;
            const isHire = tool === "hire_agent";
            expect(await decision.links()).toEqual([
              expect.objectContaining({
                network: "mainnet",
                jobId: isHire ? id : world.ids.job,
              }),
            ]);
            expect(
              await prisma.sokoBotToolCall.findUnique({
                where: { turnId_toolCallId: decision.key },
              }),
            ).toMatchObject({ disposition: "APPLIED", targetId: id });
            const request = createRefusedNetworkScope(
              new Error("Preprod request scope"),
            );
            await prisma.sokoBotPendingDecision.update({
              where: { id: decision.id },
              data: { status: "PROCESSING", resultingEntityId: null },
            });
            const recovery = recordStatements();
            const recovered = await sokoBotRuntimeService
              .resolveDecision(
                world.ids.user,
                decision.id,
                true,
                true,
                undefined,
                request,
              )
              .finally(recovery.restore);
            await inspect(recovery, "mainnet");
            expect(recovered).toMatchObject({
              status: "ACCEPTED",
              resultingEntityId: id,
            });
            const pending = await world.decision(tool);
            const rejection = recordStatements();
            const rejected = await sokoBotRuntimeService
              .resolveDecision(
                world.ids.user,
                pending.id,
                false,
                true,
                undefined,
                request,
              )
              .finally(rejection.restore);
            await inspect(rejection, "mainnet");
            expect(rejected).toMatchObject({
              status: "REJECTED",
              resultingEntityId: null,
            });
            if (isHire) {
              expect(
                await world.scope.networkDb.job.findUnique({
                  where: { id },
                  include: {
                    transaction: { include: { creditConsumptions: true } },
                  },
                }),
              ).toMatchObject({
                ownerId: world.ids.user,
                transaction: {
                  amount: -30000000000n,
                  creditConsumptions: [{ amount: 30000000000n }],
                },
              });
            } else {
              expect(
                await world.scope.networkDb.jobInput.findUnique({
                  where: { eventId: world.eventId },
                }),
              ).toMatchObject({ id });
            }
          }
          expect(
            vi
              .mocked(ssrfSafeFetch)
              .mock.calls.map(([url]) => new URL(url).pathname),
          ).toEqual([
            `/${world.ids.agent}/start_job`,
            `/${world.ids.agent}/provide_input`,
          ]);
          expect(
            vi
              .mocked(ssrfSafeFetch)
              .mock.calls.map(([, init]) => JSON.parse(String(init.body))),
          ).toEqual([
            { identifier_from_purchaser: expect.any(String), input_data: {} },
            {
              job_id: world.ids.job,
              input_schema_hash: expect.any(String),
              input_data: {},
            },
          ]);
          expect(
            notice.mock.calls.map(([wallet, scope]) => [wallet, scope.network]),
          ).toEqual([
            [{ userId: world.ids.user, organizationId: null }, "mainnet"],
          ]);
          expect(node.requests.map(({ url }) => url)).toEqual([
            "https://example.com/payment/purchase",
          ]);
          expect(access).not.toHaveBeenCalled();
        } finally {
          access.mockRestore();
          notice.mockRestore();
          settings.mockRestore();
          vi.unstubAllGlobals();
          await world.cleanup();
        }
      },
    );

    it("keeps hires under the bot's daily limit, one at a time and together", async () => {
      const world = await seedDecisionJob(connection);
      const limit = (dailyCreditCap: number) =>
        prisma.sokoBot.update({
          where: { id: world.ids.bot },
          data: { dailyCreditCap },
        });
      const debits = () =>
        world.scope.networkDb.transaction.findMany({
          where: { userId: world.ids.user, amount: { lt: 0n } },
          select: { amount: true },
        });
      const notice = vi
        .spyOn(notifications, "notifyLowBalanceAfterCharge")
        .mockResolvedValue(undefined);
      const node = stubMasumiSyncHttp();
      node.purchaseId = (input) => `purchase-${input.identifierFromPurchaser}`;
      const seller = vi.mocked(ssrfSafeFetch).mockReset();
      try {
        // The hire costs 3 credits: refused before the seller starts.
        await limit(2);
        const first = await world.decision("hire_agent");
        await expect(first.resolve()).rejects.toMatchObject({
          status: 422,
          message: expect.stringContaining("daily credit limit is 2 credits"),
        });
        expect(seller).not.toHaveBeenCalled();
        expect(await first.reservation()).toBeNull();
        expect(await first.read()).toMatchObject({ status: "PENDING" });
        expect(await debits()).toEqual([]);

        // Both sellers start before either hire is charged.
        await limit(5);
        const second = await world.decision("hire_agent");
        const bothStarted = Promise.withResolvers<void>();
        seller.mockImplementation(async (url, init) => {
          if (seller.mock.calls.length === 2) bothStarted.resolve();
          await bothStarted.promise;
          return decisionSellerResponse(world.ids.agent, url, init.body);
        });
        const results = await Promise.allSettled([
          first.resolve(),
          second.resolve(),
        ]);

        expect(results.map(({ status }) => status).sort()).toEqual([
          "fulfilled",
          "rejected",
        ]);
        expect(await debits()).toEqual([{ amount: -30000000000n }]);
        expect(
          await world.scope.networkDb.job.count({
            where: { creatorSokoBotId: world.ids.bot },
          }),
        ).toBe(1);
      } finally {
        notice.mockRestore();
        vi.unstubAllGlobals();
        await world.cleanup();
      }
    });
  },
);
