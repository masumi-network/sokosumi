import { ssrfSafeFetch } from "@sokosumi/net";
import { Client } from "pg";
import { v7 as uuidv7 } from "uuid";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import { errorHandler } from "@/helpers/error-handler";
import prisma from "@/lib/db/prisma";
import { createNestedOpenAPIHono } from "@/lib/hono";
import {
  NETWORK_HEADER,
  networkScopeMiddleware,
} from "@/middleware/network-scope";
import mount, {
  mountById,
} from "@/routes/v1/soko-bots/me/decisions/[decisionId]/post";
import { onSplitLayout } from "@/test/split-layout";
import {
  decisionSellerResponse,
  seedDecisionJob,
} from "@/test-fixtures/decision-job";
import { net } from "@/test-fixtures/delegation-job";

vi.hoisted(() =>
  vi.stubEnv(
    "NETWORK_PREPROD_ENABLED",
    process.env.DATABASE_SCHEMA_PREPROD === "preprod" ? "true" : "false",
  ),
);

vi.mock("@sokosumi/net", async (original) => ({
  ...(await original<typeof import("@sokosumi/net")>()),
  ssrfSafeFetch: vi.fn(),
}));

describe.runIf(process.env.RUN_DATABASE_INTEGRATION_TESTS === "true")(
  "Mainnet input decisions",
  () => {
    let db: Client;
    let world: Awaited<ReturnType<typeof seedDecisionJob>>;
    let other: Awaited<ReturnType<typeof seedDecisionJob>>;
    let decision: Awaited<ReturnType<typeof world.decision>>;
    let eventId: string;

    beforeAll(async () => {
      db = new Client({ connectionString: process.env.DATABASE_URL });
      await db.connect();
      other = await seedDecisionJob(db);
    }, 60000);
    afterAll(async () => {
      await other?.cleanup();
      await db?.end();
      await prisma.$disconnect();
      vi.unstubAllEnvs();
    });
    beforeEach(async () => {
      world = await seedDecisionJob(db);
      decision = await world.decision("provide_job_input");
      eventId = world.eventId;
      if (onSplitLayout) {
        await db.query(
          `UPDATE ${net("preprod", "Job")} SET "agentApiBaseUrl"=$1, "ownerId"=$3 WHERE id=$2`,
          ["https://other.example.invalid/", world.ids.job, other.ids.user],
        );
        await db.query(
          `INSERT INTO ${net("preprod", "jobEvent")}(id,"jobId","updatedAt") VALUES ($1,$2,now())`,
          [eventId, world.ids.job],
        );
        const otherInput = uuidv7();
        await db.query(
          `INSERT INTO ${net("preprod", "jobInput")}(id,"eventId","updatedAt",input) VALUES ($1,$2,now(),'other')`,
          [otherInput, eventId],
        );
      }
      vi.mocked(ssrfSafeFetch)
        .mockReset()
        .mockImplementation(async (url, init) =>
          decisionSellerResponse(world.ids.agent, url, init.body),
        );
      return world.cleanup;
    }, 60000);

    function approve(byId = false) {
      const { user: userId, workspace: workspaceId, bot } = world.ids;
      const app = createNestedOpenAPIHono().onError(errorHandler);
      app.use("*", async (c, next) => {
        c.set("authContext", {
          actor: "user",
          authenticationMethod: "session",
          userId,
          organizationId: null,
          role: "user",
        });
        c.set("workspaceContext", {
          workspaceId,
          userId,
          organizationId: null,
        });
        await next();
      });
      app.use("*", networkScopeMiddleware);
      mount(app);
      mountById(app);
      return app.request(`/${byId ? bot : "me"}/decisions/${decision.id}`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...(byId ? { [NETWORK_HEADER]: "mainnet" } : {}),
        },
        body: JSON.stringify({ resolution: "ACCEPT" }),
      });
    }

    const stored = () =>
      world.scope.networkDb.jobInput.findUniqueOrThrow({ where: { eventId } });
    const receipt = () =>
      prisma.sokoBotToolCall.findUniqueOrThrow({
        where: { turnId_toolCallId: decision.key },
      });
    const balance = () =>
      world.scope.networkDb.transaction.aggregate({
        where: { userId: world.ids.user },
        _sum: { amount: true },
        _count: true,
      });
    async function saveInput() {
      return world.scope.networkDb.jobInput.create({
        data: {
          eventId,
          input: "{}",
          inputHash: "saved",
          signature: "durable",
        },
      });
    }

    it.each([false, true])(
      "acknowledges the stored input through the decision route (by ID %s)",
      async (byId) => {
        const sellerJobId = `seller-${world.ids.job}`;
        const snapshot = `https://seller.example.invalid/snapshot/${world.ids.agent}/`;
        await world.scope.networkDb.job.update({
          where: { id: world.ids.job },
          data: { agentApiBaseUrl: snapshot, agentJobId: sellerJobId },
        });
        const before = await balance();
        vi.mocked(ssrfSafeFetch).mockImplementationOnce(async (url, init) => {
          expect(String(url)).toBe(`${snapshot}provide_input`);
          expect(JSON.parse(String(init.body))).toMatchObject({
            job_id: sellerJobId,
            input_data: {},
          });

          expect(await decision.reservation()).toMatchObject({
            outcome: "processing",
            network: "mainnet",
          });
          expect(await decision.links()).toMatchObject([
            { jobId: world.ids.job },
          ]);
          return decisionSellerResponse(world.ids.agent, url, init.body);
        });
        const response = await approve(byId);
        expect(response.status).toBe(200);
        const input = await stored();
        expect(input).toMatchObject({
          eventId,
          input: "{}",
          inputHash: "input",
          signature: "fixture",
        });
        expect(input.id).not.toBe(world.ids.job);
        expect(await response.json()).toMatchObject({
          data: { status: "ACCEPTED", resultingEntityId: input.id },
        });
        expect(await receipt()).toMatchObject({
          targetId: input.id,
          disposition: "APPLIED",
        });
        expect(await balance()).toEqual(before);
        expect(ssrfSafeFetch).toHaveBeenCalledOnce();
      },
    );

    it.each(["PENDING", "PROCESSING"] as const)(
      "returns the local durable input from %s",
      async (status) => {
        const saved = await saveInput();
        await prisma.sokoBotPendingDecision.update({
          where: { id: decision.id },
          data: { status },
        });
        const response = await approve();
        expect(response.status).toBe(200);
        expect(await response.json()).toMatchObject({
          data: { resultingEntityId: saved.id },
        });
        expect(await receipt()).toMatchObject({ targetId: saved.id });
        expect(ssrfSafeFetch).not.toHaveBeenCalled();
      },
    );

    it.runIf(onSplitLayout)(
      "submits a Mainnet-only Job while Preprod is unavailable",
      async () => {
        await db.query(`DELETE FROM ${net("preprod", "Job")} WHERE id=$1`, [
          world.ids.job,
        ]);
        await db.query("BEGIN");
        let approval: Promise<Response> | undefined;
        let timer: ReturnType<typeof setTimeout> | undefined;
        try {
          await db.query(
            `LOCK TABLE ${net("preprod", "jobEvent")}, ${net("preprod", "jobInput")} IN ACCESS EXCLUSIVE MODE`,
          );
          approval = Promise.resolve(approve());
          const deadline = new Promise<never>((_, reject) => {
            timer = setTimeout(
              () => reject(new Error("Mainnet input waited on Preprod")),
              3000,
            );
          });
          expect((await Promise.race([approval, deadline])).status).toBe(200);
          expect(await receipt()).toMatchObject({
            targetId: (await stored()).id,
          });
        } finally {
          clearTimeout(timer);
          await db.query("ROLLBACK");
          await approval;
        }
      },
    );

    it("uses the durable input when another writer stored it during dispatch", async () => {
      let savedId: string | undefined;
      vi.mocked(ssrfSafeFetch).mockImplementationOnce(async (url, init) => {
        savedId = (await saveInput()).id;
        return decisionSellerResponse(world.ids.agent, url, init.body);
      });
      const response = await approve();
      expect(response.status).toBe(200);
      expect((await stored()).id).toBe(savedId);
      expect(await receipt()).toMatchObject({ targetId: savedId });
      expect(ssrfSafeFetch).toHaveBeenCalledOnce();
    });

    it("keeps a second approval fenced during dispatch and after an uncertain response", async () => {
      let concurrentStatus: number | undefined;
      vi.mocked(ssrfSafeFetch).mockImplementationOnce(async () => {
        concurrentStatus = (await approve(true)).status;
        return new Response(null, { status: 503 });
      });
      expect((await approve()).status).toBe(422);
      expect(concurrentStatus).toBe(409);
      expect((await approve()).status).toBe(409);
      expect((await decision.read()).status).toBe("PROCESSING");
      expect(await decision.reservation()).toMatchObject({
        outcome: "ambiguous",
      });
      expect(ssrfSafeFetch).toHaveBeenCalledOnce();
    });

    it("retries an explicit seller rejection exactly once", async () => {
      vi.mocked(ssrfSafeFetch).mockResolvedValueOnce(
        new Response(null, { status: 400 }),
      );
      expect((await approve()).status).toBe(422);
      expect((await decision.read()).status).toBe("PENDING");
      const links = await decision.links();
      expect((await approve()).status).toBe(200);
      expect(await decision.links()).toEqual(links);
      expect(await receipt()).toMatchObject({ targetId: (await stored()).id });
      expect(ssrfSafeFetch).toHaveBeenCalledTimes(2);
    });
    it.each(["owner", "workspace", "missing event", "missing schema"] as const)(
      "refuses input when the current event fails the %s check",
      async (variant) => {
        const mainnet = world.scope.networkDb;
        if (variant === "owner" || variant === "workspace") {
          await mainnet.job.update({
            where: { id: world.ids.job },
            data:
              variant === "owner"
                ? { ownerId: other.ids.user }
                : { workspaceId: other.ids.workspace },
          });
        } else if (variant === "missing event") {
          await mainnet.jobEvent.delete({ where: { id: eventId } });
        } else {
          await mainnet.jobEvent.update({
            where: { id: eventId },
            data: { inputSchema: null },
          });
        }
        try {
          expect((await approve()).status).toBe(409);
        } finally {
          if (variant === "workspace") {
            await mainnet.job.update({
              where: { id: world.ids.job },
              data: { workspaceId: world.ids.workspace },
            });
          }
        }
        expect(await decision.reservation()).toBeNull();
        expect(ssrfSafeFetch).not.toHaveBeenCalled();
      },
    );
  },
);
