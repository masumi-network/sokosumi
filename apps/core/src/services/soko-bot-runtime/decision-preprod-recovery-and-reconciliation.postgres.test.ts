import { ssrfSafeFetch } from "@sokosumi/net";
import { waitUntil } from "@vercel/functions";
import { Hono } from "hono";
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
import { createNetworkScope } from "@/lib/db/network-scope";
import prisma from "@/lib/db/prisma";
import { createNestedOpenAPIHono } from "@/lib/hono";
import {
  actionInputHash,
  actionOperationKey,
} from "@/lib/soko-bot/action-receipts";
import {
  NETWORK_HEADER,
  networkScopeMiddleware,
  requestNetworkMiddleware,
} from "@/middleware/network-scope";
import mountSyncTurns from "@/routes/sync/soko-bot-turns/get";
import mountDecision, {
  mountById as mountDecisionById,
} from "@/routes/v1/soko-bots/me/decisions/[decisionId]/post";
import {
  PREPROD_FOREIGN_DECISIONS_CURSOR_KEY,
  reconcileForeignPreprodDecisions,
} from "@/services/soko-bot-foreign-decision-sync.service";
import { expectCoreLog } from "@/test/core-log";
import { networkStatementInspector } from "@/test/network-statement-invariants";
import { recordStatements } from "@/test/record-statements";
import { onSplitLayout } from "@/test/split-layout";
import {
  decisionSellerResponse,
  seedDecisionJob,
} from "@/test-fixtures/decision-job";
import { delegation, link, net, shared } from "@/test-fixtures/delegation-job";
import { ownerTurnSnapshot } from "@/test-fixtures/soko-bot-owner-snapshot";

await vi.hoisted(async () => {
  if (process.env.DATABASE_SCHEMA_PREPROD !== "preprod") {
    // Collecting a skipped suite must not seed OAuth resources on the worker.
    vi.doMock("@/lib/auth", () => ({ auth: {} }));
    return;
  }
  await (
    await import("@/test-fixtures/delegation-job-history")
  ).useDelegationTestCopy();
});

vi.mock("@vercel/functions", async (original) => ({
  ...(await original<typeof import("@vercel/functions")>()),
  waitUntil: vi.fn(),
}));
vi.mock("@sokosumi/net", async (original) => ({
  ...(await original<typeof import("@sokosumi/net")>()),
  ssrfSafeFetch: vi.fn(),
}));
vi.mock("@/helpers/job-purchase-registration", () => ({
  registerJobPurchase: async () => {},
}));
vi.mock("@/helpers/billing-notifications", async (original) => ({
  ...(await original<typeof import("@/helpers/billing-notifications")>()),
  notifyLowBalanceAfterCharge: async () => {},
}));

const flag = vi.hoisted(() => ({
  on: process.env.DATABASE_SCHEMA_PREPROD === "preprod",
}));

vi.mock("@/lib/network", async (original) => {
  const network = await original<typeof import("@/lib/network")>();
  return {
    ...network,
    isPreprodOn: () => flag.on,
    canUsePreprodInWorkspace: (
      ...args: Parameters<typeof network.canUsePreprodInWorkspace>
    ) => (flag.on ? network.canUsePreprodInWorkspace(...args) : false),
    networksThatAreOn: () => (flag.on ? network.NETWORKS : ["mainnet"]),
    requireNetworkOn: (value: unknown) =>
      flag.on ? network.requireNetwork(value) : network.requireNetworkOn(value),
  };
});

vi.hoisted(() => {
  if (process.env.DATABASE_SCHEMA_PREPROD === "preprod")
    vi.stubEnv("NETWORK_PREPROD_ENABLED", "true");
});

describe.runIf(
  process.env.RUN_DATABASE_INTEGRATION_TESTS === "true" && onSplitLayout,
)(
  "Preprod deleted-hire expiry, snapshot recovery, and foreign reconciliation",
  () => {
    let db: Client;
    let blocker: Client;
    let world: Awaited<ReturnType<typeof seedDecisionJob>>;
    let other: Awaited<ReturnType<typeof seedDecisionJob>>;

    beforeAll(async () => {
      db = new Client({ connectionString: process.env.DATABASE_URL });
      blocker = new Client({ connectionString: process.env.DATABASE_URL });
      await db.connect();
      await blocker.connect();
      other = await seedDecisionJob(db);
    });

    beforeEach(async () => {
      flag.on = true;
      vi.stubEnv("NETWORK_PREPROD_ENABLED", "true");
      vi.stubEnv("CRON_SECRET", "test-cron-secret");
      vi.mocked(ssrfSafeFetch).mockReset();
      world = await seedDecisionJob(db);
      await prisma.user.update({
        where: { id: world.ids.user },
        data: { preprodEnabled: true },
      });
      await db.query(
        `DELETE FROM ${shared("sync_metadata")} WHERE key IN ('network-pause:preprod', 'network-generation:preprod', 'preprod:soko-bot-foreign-decisions-sync')`,
      );
      await prisma.lock.deleteMany({
        where: {
          key: {
            in: [
              "soko-bot-turns-sync",
              "preprod:soko-bot-foreign-decisions-sync",
            ],
          },
        },
      });
      await db.query(
        `INSERT INTO ${shared("sync_metadata")} (id, key, "cursorId", "lastSyncedAt", "updatedAt")
       VALUES ($1, 'network-pause:preprod', 'open', now(), now()),
              ($2, 'network-generation:preprod', '1', now(), now())`,
        [uuidv7(), uuidv7()],
      );
      return () => world.cleanup();
    });

    afterAll(async () => {
      vi.unstubAllEnvs();
      try {
        await db?.query(
          `DELETE FROM ${shared("sync_metadata")} WHERE key IN ('network-pause:preprod', 'network-generation:preprod', 'preprod:soko-bot-foreign-decisions-sync')`,
        );
        await other?.cleanup();
      } finally {
        await blocker?.end();
        await db?.end();
        await prisma.$disconnect();
      }
    });

    function postDecision(
      decisionId: string,
      opts: {
        userId?: string;
        workspaceId?: string;
        organizationId?: string | null;
        byId?: string;
        networkHeader?: string;
      } = {},
    ) {
      const userId = opts.userId ?? world.ids.user;
      const workspaceId = opts.workspaceId ?? world.ids.workspace;
      const app = createNestedOpenAPIHono().onError(errorHandler);
      app.use("*", requestNetworkMiddleware);
      app.use("*", async (c, next) => {
        c.set("requestId", "019af099-0000-7000-8000-000000000099");
        c.set("isAuthenticated", true);
        c.set("authContext", {
          actor: "user",
          userId,
          organizationId: opts.organizationId ?? null,
          role: "user",
          authenticationMethod: "session",
        });
        c.set("workspaceContext", {
          workspaceId,
          userId,
          organizationId: opts.organizationId ?? null,
        });
        await next();
      });
      app.use("*", networkScopeMiddleware);
      mountDecision(app);
      mountDecisionById(app);
      const path = opts.byId
        ? `/${opts.byId}/decisions/${decisionId}`
        : `/me/decisions/${decisionId}`;
      return app.request(path, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          ...(opts.networkHeader
            ? { [NETWORK_HEADER]: opts.networkHeader }
            : {}),
        },
        body: JSON.stringify({ resolution: "ACCEPT" }),
      });
    }

    async function runTurnsSyncCron() {
      const syncApp = new Hono();
      mountSyncTurns(syncApp);
      const seen = vi.mocked(waitUntil).mock.calls.length;
      const res = await syncApp.request("/soko-bot-turns", {
        headers: { authorization: "Bearer test-cron-secret" },
      });
      let idx = seen;
      while (idx < vi.mocked(waitUntil).mock.calls.length) {
        const batch = vi
          .mocked(waitUntil)
          .mock.calls.slice(idx)
          .map(([p]) => p);
        idx = vi.mocked(waitUntil).mock.calls.length;
        await Promise.all(batch);
      }
      return res;
    }

    async function seedW1Receipt(
      hireId: string,
      targetId: string | null,
      overrides: Partial<{
        toolCallId: string;
        capability: string;
        actorBotId: string;
        operationKey: string;
        inputHash: string;
        status: "PENDING" | "COMPLETED" | "FAILED";
        disposition: "APPLIED" | "UNKNOWN" | "REJECTED";
        verification: "PROVIDER_ACK" | "NONE";
        committedAt: Date | null;
      }> = {},
    ) {
      const row = await prisma.sokoBotPendingDecision.findUniqueOrThrow({
        where: { id: hireId },
      });
      const toolCallId = overrides.toolCallId ?? `decision:${hireId}`;
      const inputHash = overrides.inputHash ?? actionInputHash(row.proposal);
      const operationKey =
        overrides.operationKey ??
        actionOperationKey({
          workspaceId: row.workspaceId,
          principalId: world.ids.user,
          intentRevision: `decision:${hireId}`,
          capability: "hire_agent",
          inputHash,
        });
      return prisma.sokoBotToolCall.create({
        data: {
          turnId: row.turnId,
          toolCallId,
          actorBotId: overrides.actorBotId ?? row.sokoBotId,
          capability: overrides.capability ?? "hire_agent",
          operationKey,
          inputHash,
          input: row.proposal as object,
          status: overrides.status ?? "COMPLETED",
          disposition: overrides.disposition ?? "APPLIED",
          verification: overrides.verification ?? "PROVIDER_ACK",
          targetId,
          committedAt:
            overrides.committedAt === undefined
              ? new Date()
              : overrides.committedAt,
        },
      });
    }

    it("expires a matching-generation Preprod PROCESSING hire ONLY with complete W1 APPLIED receipt and unfiltered Job absence, keeping Mainnet and incomplete cases ambiguous", async () => {
      const preprodDb = createNetworkScope("preprod").networkDb;
      const mainnetDb = createNetworkScope("mainnet").networkDb;

      // Switch world's turn to Preprod gen 1
      await prisma.sokoBotTurn.update({
        where: { id: world.ids.turn },
        data: { network: "preprod", preprodGeneration: 1 },
      });
      const ledgerBefore = await mainnetDb.transaction.count({
        where: { userId: world.ids.user },
      });

      // 1. Never-attached / unknown deletion (no W1 receipt) -> stays PROCESSING ambiguous!
      const noReceiptHire = await world.decision("hire_agent", "PROCESSING");
      await prisma.sokoBotPendingDecision.update({
        where: { id: noReceiptHire.id },
        data: { resolvedByUserId: world.ids.user },
      });
      await prisma.sokoBotDelegation.create({
        data: {
          ...noReceiptHire.key,
          kind: "JOB",
          action: "hire_agent",
          network: "preprod",
          preprodGeneration: 1,
          outcome: "ambiguous",
        },
      });
      const rNoReceipt = await postDecision(noReceiptHire.id, {
        networkHeader: "preprod",
      });
      expect(rNoReceipt.status).toBe(409);
      expect(await rNoReceipt.json()).toMatchObject({
        message: "Pending decision processing outcome is ambiguous",
      });
      expect((await noReceiptHire.read()).status).toBe("PROCESSING");

      // 2. Surviving hidden Job in preprod."Job" (owned by other user, link detached) + W1 receipt -> NOT deleted! Stays PROCESSING ambiguous!
      const hiddenJob = await preprodDb.job.create({
        data: {
          agentId: world.ids.agent,
          agentJobId: `hidden-${uuidv7()}`,
          jobType: "FREE",
          workspaceId: other.ids.workspace,
          ownerId: other.ids.user,
        },
      });
      const hiddenHire = await world.decision("hire_agent", "PROCESSING");
      await prisma.sokoBotPendingDecision.update({
        where: { id: hiddenHire.id },
        data: { resolvedByUserId: world.ids.user },
      });
      await prisma.sokoBotDelegation.create({
        data: {
          ...hiddenHire.key,
          kind: "JOB",
          action: "hire_agent",
          network: "preprod",
          preprodGeneration: 1,
          outcome: "accepted",
        },
      });
      await seedW1Receipt(hiddenHire.id, hiddenJob.id);
      const rHidden = await postDecision(hiddenHire.id, {
        networkHeader: "preprod",
      });
      expect(rHidden.status).toBe(409);
      expect(await rHidden.json()).toMatchObject({
        message: "Pending decision processing outcome is ambiguous",
      });
      expect((await hiddenHire.read()).status).toBe("PROCESSING");
      await preprodDb.job.delete({ where: { id: hiddenJob.id } });

      // 3. Mismatched receipts (disposition UNKNOWN, wrong inputHash, wrong operationKey, wrong capability, null targetId) -> stays PROCESSING ambiguous!
      for (const bad of [
        { disposition: "UNKNOWN" as const },
        { inputHash: "wrong-hash" },
        { operationKey: "wrong-op-key" },
        { capability: "provide_job_input" },
        { targetId: null },
      ]) {
        const badHire = await world.decision("hire_agent", "PROCESSING");
        await prisma.sokoBotPendingDecision.update({
          where: { id: badHire.id },
          data: { resolvedByUserId: world.ids.user },
        });
        await prisma.sokoBotDelegation.create({
          data: {
            ...badHire.key,
            kind: "JOB",
            action: "hire_agent",
            network: "preprod",
            preprodGeneration: 1,
            outcome: "accepted",
          },
        });
        const target = "targetId" in bad ? bad.targetId! : uuidv7();
        await seedW1Receipt(badHire.id, target, bad);
        const rBad = await postDecision(badHire.id, {
          networkHeader: "preprod",
        });
        expect(rBad.status).toBe(409);
        expect(await rBad.json()).toMatchObject({
          message: "Pending decision processing outcome is ambiguous",
        });
        expect((await badHire.read()).status).toBe("PROCESSING");
      }

      // 4. Complete W1 APPLIED receipt + genuinely deleted preprod."Job" -> expires (EXPIRED) and returns 409 soko_bot_network_stale!
      const deletedJobId = uuidv7();
      const provenDeletedHire = await world.decision(
        "hire_agent",
        "PROCESSING",
      );
      await prisma.sokoBotPendingDecision.update({
        where: { id: provenDeletedHire.id },
        data: { resolvedByUserId: world.ids.user },
      });
      await prisma.sokoBotDelegation.create({
        data: {
          ...provenDeletedHire.key,
          kind: "JOB",
          action: "hire_agent",
          network: "preprod",
          preprodGeneration: 1,
          outcome: "accepted",
        },
      });
      await seedW1Receipt(provenDeletedHire.id, deletedJobId);
      const receiptsBefore = await prisma.sokoBotToolCall.count({
        where: { turnId: world.ids.turn },
      });
      const rProven = await postDecision(provenDeletedHire.id, {
        networkHeader: "preprod",
      });
      expect(rProven.status).toBe(409);
      expect(await rProven.json()).toMatchObject({
        kind: "soko_bot_network_stale",
      });
      expect((await provenDeletedHire.read()).status).toBe("EXPIRED");
      expect(
        await prisma.sokoBotToolCall.count({
          where: { turnId: world.ids.turn },
        }),
      ).toBe(receiptsBefore);
      expect(ssrfSafeFetch).not.toHaveBeenCalled();

      // 5. Admitted recovery during pause (network-pause:preprod = 'paused') with valid linked Preprod Job -> ACCEPTED (200) + 1 receipt!
      await db.query(
        `UPDATE ${shared("sync_metadata")} SET "cursorId" = 'paused' WHERE key = 'network-pause:preprod'`,
      );
      const validPreprodJob = await preprodDb.job.create({
        data: {
          agentId: world.ids.agent,
          agentJobId: `paused-ok-${uuidv7()}`,
          jobType: "FREE",
          workspaceId: world.ids.workspace,
          ownerId: world.ids.user,
        },
      });
      const pausedHire = await world.decision("hire_agent", "PROCESSING");
      await prisma.sokoBotPendingDecision.update({
        where: { id: pausedHire.id },
        data: { resolvedByUserId: world.ids.user },
      });
      const pausedDel = await prisma.sokoBotDelegation.create({
        data: {
          ...pausedHire.key,
          kind: "JOB",
          action: "hire_agent",
          network: "preprod",
          preprodGeneration: 1,
          outcome: "processing",
        },
      });
      await db.query(
        `INSERT INTO ${link("preprod")} ("delegationId", network, "jobId") VALUES ($1, 'preprod', $2)`,
        [pausedDel.id, validPreprodJob.id],
      );
      const rPaused = await postDecision(pausedHire.id, {
        networkHeader: "preprod",
      });
      expect(rPaused.status).toBe(200);
      expect(await rPaused.json()).toMatchObject({
        data: { status: "ACCEPTED", resultingEntityId: validPreprodJob.id },
      });
      expect(
        await prisma.sokoBotToolCall.findUnique({
          where: { turnId_toolCallId: pausedHire.key },
        }),
      ).toMatchObject({
        disposition: "APPLIED",
        targetId: validPreprodJob.id,
      });
      await preprodDb.job.delete({ where: { id: validPreprodJob.id } });

      // 5b. Linked Preprod reservation with outcome = 'failed' checks Job owner and workspace before accepting.
      await db.query(
        `UPDATE ${shared("sync_metadata")} SET "cursorId" = 'open' WHERE key = 'network-pause:preprod'`,
      );
      for (const badKind of ["wrong_owner", "wrong_workspace"] as const) {
        const badJob = await preprodDb.job.create({
          data: {
            agentId: world.ids.agent,
            agentJobId: `failed-link-${badKind}-${uuidv7()}`,
            jobType: "FREE",
            workspaceId:
              badKind === "wrong_workspace"
                ? other.ids.workspace
                : world.ids.workspace,
            ownerId:
              badKind === "wrong_owner" ? other.ids.user : world.ids.user,
          },
        });
        const failedLinkHire = await world.decision("hire_agent", "PROCESSING");
        await prisma.sokoBotPendingDecision.update({
          where: { id: failedLinkHire.id },
          data: { resolvedByUserId: world.ids.user },
        });
        const failedLinkDel = await prisma.sokoBotDelegation.create({
          data: {
            ...failedLinkHire.key,
            kind: "JOB",
            action: "hire_agent",
            network: "preprod",
            preprodGeneration: 1,
            outcome: "failed",
          },
        });
        await db.query(
          `INSERT INTO ${link("preprod")} ("delegationId", network, "jobId") VALUES ($1, 'preprod', $2)`,
          [failedLinkDel.id, badJob.id],
        );
        const rFailedBad = await postDecision(failedLinkHire.id, {
          networkHeader: "preprod",
        });
        expect(rFailedBad.status).toBe(409);
        expect(await rFailedBad.json()).toMatchObject({
          kind: "soko_bot_network_stale",
        });
        expect((await failedLinkHire.read()).status).toBe("EXPIRED");
        expect(ssrfSafeFetch).not.toHaveBeenCalled();
        await preprodDb.job.deleteMany({ where: { id: badJob.id } });
      }

      const validFailedLinkJob = await preprodDb.job.create({
        data: {
          agentId: world.ids.agent,
          agentJobId: `failed-link-valid-${uuidv7()}`,
          jobType: "FREE",
          workspaceId: world.ids.workspace,
          ownerId: world.ids.user,
        },
      });
      const validFailedLinkHire = await world.decision(
        "hire_agent",
        "PROCESSING",
      );
      await prisma.sokoBotPendingDecision.update({
        where: { id: validFailedLinkHire.id },
        data: { resolvedByUserId: world.ids.user },
      });
      const validFailedLinkDel = await prisma.sokoBotDelegation.create({
        data: {
          ...validFailedLinkHire.key,
          kind: "JOB",
          action: "hire_agent",
          network: "preprod",
          preprodGeneration: 1,
          outcome: "failed",
        },
      });
      await db.query(
        `INSERT INTO ${link("preprod")} ("delegationId", network, "jobId") VALUES ($1, 'preprod', $2)`,
        [validFailedLinkDel.id, validFailedLinkJob.id],
      );
      const rFailedValid = await postDecision(validFailedLinkHire.id, {
        networkHeader: "preprod",
      });
      expect(rFailedValid.status).toBe(200);
      expect(await rFailedValid.json()).toMatchObject({
        data: {
          status: "ACCEPTED",
          resultingEntityId: validFailedLinkJob.id,
        },
      });
      expect(ssrfSafeFetch).not.toHaveBeenCalled();
      await preprodDb.job.deleteMany({ where: { id: validFailedLinkJob.id } });

      // 6. Unavailable Preprod control -> 503 preprod_control_unavailable; Raised generation -> 409 soko_bot_network_stale + EXPIRED!
      const controlHire = await world.decision("hire_agent", "PROCESSING");
      await prisma.sokoBotPendingDecision.update({
        where: { id: controlHire.id },
        data: { resolvedByUserId: world.ids.user },
      });
      await prisma.sokoBotDelegation.create({
        data: {
          ...controlHire.key,
          kind: "JOB",
          action: "hire_agent",
          network: "preprod",
          preprodGeneration: 1,
          outcome: "ambiguous",
        },
      });
      await db.query(
        `UPDATE ${shared("sync_metadata")} SET "cursorId" = 'not a count' WHERE key = 'network-generation:preprod'`,
      );
      expectCoreLog("error", "Could not read the Preprod pause and generation");
      const rUnavail = await postDecision(controlHire.id, {
        networkHeader: "preprod",
      });
      expect(rUnavail.status).toBe(503);
      expect((await controlHire.read()).status).toBe("PROCESSING");

      await db.query(
        `UPDATE ${shared("sync_metadata")} SET "cursorId" = 'open' WHERE key = 'network-pause:preprod'`,
      );
      await db.query(
        `UPDATE ${shared("sync_metadata")} SET "cursorId" = '2' WHERE key = 'network-generation:preprod'`,
      );
      const rRaised = await postDecision(controlHire.id, {
        networkHeader: "preprod",
      });
      expect(rRaised.status).toBe(409);
      expect(await rRaised.json()).toMatchObject({
        kind: "soko_bot_network_stale",
      });
      expect((await controlHire.read()).status).toBe("EXPIRED");

      // 7. Mainnet unchanged 2 days later (#8862): even with W1 APPLIED receipt and deleted Mainnet Job, Mainnet stays PROCESSING ambiguous!
      const mainTurn = await prisma.sokoBotTurn.create({
        data: {
          sokoBotId: world.ids.bot,
          workspaceId: world.ids.workspace,
          requestedByUserId: world.ids.user,
          source: "CHAT",
          status: "COMPLETED",
          network: "mainnet",
          clientTurnId: "mainnet-8862",
          userMessage: "Mainnet hire",
          capabilityNames: ["hire_agent"],
          deadlineAt: new Date(Date.now() + 86_400_000),
        },
      });
      const mainHire = await prisma.sokoBotPendingDecision.create({
        data: {
          turnId: mainTurn.id,
          sokoBotId: world.ids.bot,
          workspaceId: world.ids.workspace,
          requestedByUserId: world.ids.user,
          resolvedByUserId: world.ids.user,
          toolName: "hire_agent",
          status: "PROCESSING",
          reason: "Mainnet deleted job",
          expiresAt: new Date(Date.now() - 2 * 86_400_000),
          proposal: {
            agentId: world.ids.agent,
            name: "Mainnet hire",
            inputSchema: { input_data: [] },
            inputData: {},
            maxCredits: 5,
          },
        },
      });
      await prisma.sokoBotDelegation.create({
        data: {
          turnId: mainTurn.id,
          toolCallId: `decision:${mainHire.id}`,
          kind: "JOB",
          action: "hire_agent",
          network: "mainnet",
          outcome: "accepted",
        },
      });
      await seedW1Receipt(mainHire.id, uuidv7());
      const rMainnet = await postDecision(mainHire.id);
      expect(rMainnet.status).toBe(409);
      expect(await rMainnet.json()).toMatchObject({
        message: "Pending decision processing outcome is ambiguous",
      });
      expect(
        (
          await prisma.sokoBotPendingDecision.findUniqueOrThrow({
            where: { id: mainHire.id },
          })
        ).status,
      ).toBe("PROCESSING");
      expect(
        await mainnetDb.transaction.count({
          where: { userId: world.ids.user },
        }),
      ).toBe(ledgerBefore);
    });

    it.each([
      ["delete_with_receipt", "after"],
      ["delete_with_receipt", "before"],
      ["delete_without_receipt", "after"],
      ["delete_without_receipt", "before"],
      ["owner_change", "after"],
      ["owner_change", "before"],
      ["workspace_change", "after"],
      ["workspace_change", "before"],
      ["serialization_retry_owner_change", "before"],
    ] as const)(
      "uses the serializableTransaction snapshot for Preprod recovery (%s %s first transactional read)",
      async (mutation, timing) => {
        const preprodDb = createNetworkScope("preprod").networkDb;
        await prisma.sokoBotTurn.update({
          where: { id: world.ids.turn },
          data: { network: "preprod", preprodGeneration: 1 },
        });

        const job = await preprodDb.job.create({
          data: {
            agentId: world.ids.agent,
            agentJobId: `snap-${mutation}-${timing}-${uuidv7()}`,
            jobType: "FREE",
            workspaceId: world.ids.workspace,
            ownerId: world.ids.user,
          },
        });
        const hire = await world.decision("hire_agent", "PROCESSING");
        await prisma.sokoBotPendingDecision.update({
          where: { id: hire.id },
          data: { resolvedByUserId: world.ids.user },
        });
        const del = await prisma.sokoBotDelegation.create({
          data: {
            ...hire.key,
            kind: "JOB",
            action: "hire_agent",
            network: "preprod",
            preprodGeneration: 1,
            outcome:
              mutation === "delete_without_receipt" ? "processing" : "accepted",
          },
        });
        await db.query(
          `INSERT INTO ${link("preprod")} ("delegationId", network, "jobId") VALUES ($1, 'preprod', $2)`,
          [del.id, job.id],
        );
        if (mutation === "delete_with_receipt") {
          await seedW1Receipt(hire.id, job.id);
        }

        const applyChange = async () => {
          if (
            mutation === "delete_with_receipt" ||
            mutation === "delete_without_receipt"
          ) {
            await db.query(
              `DELETE FROM ${net("preprod", "Job")} WHERE id = $1`,
              [job.id],
            );
          } else if (mutation === "workspace_change") {
            await db.query(
              `UPDATE ${net("preprod", "Job")} SET "workspaceId" = $2 WHERE id = $1`,
              [job.id, other.ids.workspace],
            );
          } else {
            await db.query(
              `UPDATE ${net("preprod", "Job")} SET "ownerId" = $2 WHERE id = $1`,
              [job.id, other.ids.user],
            );
          }
        };

        const originalQuery = Client.prototype.query;
        let txAttempts = 0;
        let mutated = false;
        const spy = vi
          .spyOn(Client.prototype, "query")
          .mockImplementation(function (this: Client, ...args: unknown[]) {
            const text =
              typeof args[0] === "string"
                ? args[0]
                : ((args[0] as { text?: string } | undefined)?.text ?? "");
            const values =
              typeof args[0] === "object" &&
              args[0] !== null &&
              "values" in args[0]
                ? ((args[0] as { values?: unknown[] }).values ?? [])
                : Array.isArray(args[1])
                  ? args[1]
                  : [];
            if (text.includes("SET TRANSACTION ISOLATION LEVEL SERIALIZABLE")) {
              txAttempts++;
            }
            if (
              txAttempts > 0 &&
              !mutated &&
              text.includes("FOR SHARE") &&
              values.includes("network-pause:preprod")
            ) {
              if (
                mutation === "serialization_retry_owner_change" &&
                txAttempts === 1
              ) {
                const firstAttempt = (
                  originalQuery as (...a: unknown[]) => Promise<unknown>
                ).apply(this, args);
                return firstAttempt.then(async () => {
                  await applyChange();
                  mutated = true;
                  const conflict = Object.assign(
                    new Error(
                      "could not serialize access due to concurrent update",
                    ),
                    { code: "40001" },
                  );
                  throw conflict;
                });
              }
              mutated = true;
              if (timing === "before") {
                return applyChange().then(() =>
                  (originalQuery as (...a: unknown[]) => unknown).apply(
                    this,
                    args,
                  ),
                );
              }
              const firstRead = (
                originalQuery as (...a: unknown[]) => Promise<unknown>
              ).apply(this, args);
              return firstRead.then(async (res) => {
                await applyChange();
                return res;
              });
            }
            return (originalQuery as (...a: unknown[]) => unknown).apply(
              this,
              args,
            );
          } as never);

        try {
          const res = await postDecision(hire.id, { networkHeader: "preprod" });
          expect(mutated).toBe(true);
          if (mutation === "serialization_retry_owner_change") {
            expect(txAttempts).toBeGreaterThanOrEqual(2);
          }
          if (timing === "after") {
            expect(res.status).toBe(200);
            expect(await res.json()).toMatchObject({
              data: { status: "ACCEPTED", resultingEntityId: job.id },
            });
            expect((await hire.read()).status).toBe("ACCEPTED");
            // Replay after ACCEPTED returns 422 Pending decision not found
            const replayRes = await postDecision(hire.id, {
              networkHeader: "preprod",
            });
            expect(replayRes.status).toBe(422);
          } else if (mutation === "delete_without_receipt") {
            expect(res.status).toBe(409);
            expect(await res.json()).toMatchObject({
              message: "Soko Bot reservation changed during recovery",
            });
            expect((await hire.read()).status).toBe("PROCESSING");
          } else {
            expect(res.status).toBe(409);
            expect(await res.json()).toMatchObject({
              kind: "soko_bot_network_stale",
            });
            expect((await hire.read()).status).toBe("EXPIRED");
          }
        } finally {
          spy.mockRestore();
          await preprodDb.job.deleteMany({ where: { id: job.id } });
        }
      },
    );

    it("drives all three stages of foreign Preprod-reservation reconciliation, enforces resolver and generation controls, and enforces the request Network for a fresh hire", async () => {
      expectCoreLog("warn", "A seller's start_job call failed", 1);
      const preprodDb = createNetworkScope("preprod").networkDb;

      // Seed two Mainnet turns (Clone B on a COMPLETED/finished turn!) with identical shared state:
      // PROCESSING hire_agent decision + soko_bot_delegation tagged network = 'preprod', preprodGeneration = 1, outcome = 'ambiguous'.
      await prisma.sokoBotTurn.update({
        where: { id: world.ids.turn },
        data: {
          status: "COMPLETED",
          completedAt: new Date(),
          network: "mainnet",
        },
      });

      const unlinkedHire = await world.decision("hire_agent", "PROCESSING");
      const linkedHire = await world.decision("hire_agent", "PROCESSING");
      const wrongGenHire = await world.decision("hire_agent", "PROCESSING");
      for (const h of [unlinkedHire, linkedHire, wrongGenHire]) {
        await prisma.sokoBotPendingDecision.update({
          where: { id: h.id },
          data: { resolvedByUserId: world.ids.user },
        });
      }

      await prisma.sokoBotDelegation.create({
        data: {
          ...unlinkedHire.key,
          kind: "JOB",
          action: "hire_agent",
          network: "preprod",
          preprodGeneration: 1,
          outcome: "ambiguous",
        },
      });
      const linkedDel = await prisma.sokoBotDelegation.create({
        data: {
          ...linkedHire.key,
          kind: "JOB",
          action: "hire_agent",
          network: "preprod",
          preprodGeneration: 1,
          outcome: "ambiguous",
        },
      });
      const wrongGenDel = await prisma.sokoBotDelegation.create({
        data: {
          ...wrongGenHire.key,
          kind: "JOB",
          action: "hire_agent",
          network: "preprod",
          preprodGeneration: 99,
          outcome: "ambiguous",
        },
      });

      const sameIdJobUuid = uuidv7();
      const mainnetDb = createNetworkScope("mainnet").networkDb;
      // Identical Job ID on BOTH Mainnet and Preprod (Mainnet has no link to linkedDel, Preprod does):
      await mainnetDb.job.create({
        data: {
          id: sameIdJobUuid,
          agentId: world.ids.agent,
          agentJobId: `mainnet-twin-${sameIdJobUuid}`,
          jobType: "FREE",
          workspaceId: world.ids.workspace,
          ownerId: world.ids.user,
        },
      });
      const foreignJob = await preprodDb.job.create({
        data: {
          id: sameIdJobUuid,
          agentId: world.ids.agent,
          agentJobId: `foreign-${sameIdJobUuid}`,
          jobType: "FREE",
          workspaceId: world.ids.workspace,
          ownerId: world.ids.user,
        },
      });
      const wrongGenJob = await preprodDb.job.create({
        data: {
          agentId: world.ids.agent,
          agentJobId: `wrong-gen-${uuidv7()}`,
          jobType: "FREE",
          workspaceId: world.ids.workspace,
          ownerId: world.ids.user,
        },
      });
      await db.query(
        `INSERT INTO ${link("preprod")} ("delegationId", network, "jobId")
       VALUES ($1, 'preprod', $2), ($3, 'preprod', $4)`,
        [linkedDel.id, foreignJob.id, wrongGenDel.id, wrongGenJob.id],
      );

      try {
        // STAGE 1: Hold ACCESS EXCLUSIVE on Preprod tables! First Mainnet request on BOTH clones returns identical 409 ambiguous without touching Preprod!
        await blocker.query("BEGIN");
        let stage1UnlinkedRec: ReturnType<typeof recordStatements> | undefined;
        let stage1LinkedRec: ReturnType<typeof recordStatements> | undefined;
        try {
          await blocker.query(
            `LOCK TABLE ${net("preprod", "Job")}, ${link("preprod")} IN ACCESS EXCLUSIVE MODE`,
          );
          const probe = new Client({
            connectionString: process.env.DATABASE_URL,
          });
          await probe.connect();
          const blockedRead = probe
            .query(`SELECT count(*) FROM ${link("preprod")}`)
            .catch(() => null);
          let blocking: number[] = [];
          for (let i = 0; i < 50 && blocking.length === 0; i++) {
            const r = await db.query<{ pids: number[] }>(
              `SELECT pg_blocking_pids(pid) AS pids FROM pg_stat_activity WHERE query LIKE '%soko_bot_delegation_job%' AND pid <> pg_backend_pid()`,
            );
            blocking = r.rows.flatMap((row) => row.pids);
            if (blocking.length === 0)
              await new Promise((resolve) => setTimeout(resolve, 10));
          }
          expect(blocking.length).toBeGreaterThan(0);

          const t1 = recordStatements();
          const r1a = await postDecision(unlinkedHire.id);
          stage1UnlinkedRec = t1;
          t1.restore();

          const t2 = recordStatements();
          const r1b = await postDecision(linkedHire.id, {
            byId: world.ids.bot,
          });
          stage1LinkedRec = t2;
          t2.restore();

          expect(r1a.status).toBe(409);
          expect(r1b.status).toBe(409);
          const j1a = await r1a.json();
          const j1b = await r1b.json();
          expect(j1a).toMatchObject({
            message: "Pending decision processing outcome is ambiguous",
          });
          expect(j1b).toMatchObject({
            message: "Pending decision processing outcome is ambiguous",
          });
          const inspectStatements = networkStatementInspector();
          await inspectStatements(stage1UnlinkedRec, "mainnet");
          await inspectStatements(stage1LinkedRec, "mainnet");
          expect((await unlinkedHire.read()).status).toBe("PROCESSING");
          expect((await linkedHire.read()).status).toBe("PROCESSING");

          // Also verify GET /sync/soko-bot-turns Mainnet lock releases without failing even while Preprod is locked!
          const cronWhileLocked = await runTurnsSyncCron();
          expect(cronWhileLocked.status).toBe(200);
          await blocker.query("ROLLBACK");
          await blockedRead;
          await probe.end();
        } finally {
          await blocker.query("ROLLBACK").catch(() => {});
        }

        // STAGE 2: Run GET /sync/soko-bot-turns now that Preprod is open & unlocked!
        // Only linkedHire (matching gen 1) transitions PROCESSING -> EXPIRED; unlinkedHire and wrongGenHire stay PROCESSING!
        // Preprod-off control: GET /sync/soko-bot-turns with Preprod off issues zero Preprod SQL and leaves linkedHire PROCESSING!
        flag.on = false;
        const offCronRec = recordStatements();
        try {
          const offCronRes = await runTurnsSyncCron();
          expect(offCronRes.status).toBe(200);
          offCronRec.restore();
          const inspectStatements = networkStatementInspector();
          await inspectStatements(offCronRec, "mainnet");
          expect((await linkedHire.read()).status).toBe("PROCESSING");
        } finally {
          offCronRec.restore();
          flag.on = true;
        }

        const cronRes = await runTurnsSyncCron();
        expect(cronRes.status).toBe(200);
        expect((await linkedHire.read()).status).toBe("EXPIRED");
        expect((await unlinkedHire.read()).status).toBe("PROCESSING");
        expect((await wrongGenHire.read()).status).toBe("PROCESSING");

        // Idempotent second pass changes nothing!
        const resolvedAtFirst = (await linkedHire.read()).resolvedAt;
        await runTurnsSyncCron();
        expect((await linkedHire.read()).resolvedAt?.toISOString()).toBe(
          resolvedAtFirst?.toISOString(),
        );

        // STAGE 3: Authorized Mainnet retry on linkedHire returns 409 soko_bot_network_stale on BOTH mounts!
        for (const byId of [undefined, world.ids.bot]) {
          const retryLinked = await postDecision(linkedHire.id, { byId });
          expect(retryLinked.status).toBe(409);
          expect(await retryLinked.json()).toMatchObject({
            kind: "soko_bot_network_stale",
          });
        }

        // Wrong resolver (another user) gets concealed 422 "Pending decision not found"!
        const wrongUserRes = await postDecision(linkedHire.id, {
          userId: other.ids.user,
          workspaceId: other.ids.workspace,
        });
        expect(wrongUserRes.status).toBe(422);
        expect(await wrongUserRes.json()).toMatchObject({
          message: "Pending decision not found",
        });

        // Unlinked clone STILL returns 409 "Pending decision processing outcome is ambiguous"!
        const retryUnlinked = await postDecision(unlinkedHire.id);
        expect(retryUnlinked.status).toBe(409);
        expect(await retryUnlinked.json()).toMatchObject({
          message: "Pending decision processing outcome is ambiguous",
        });

        // Ordinary EXPIRED Mainnet decision (including a Mainnet reservation carrying a non-null preprodGeneration) returns 422 "Pending decision not found"!
        const ordinaryExpired = await world.decision("hire_agent", "PENDING");
        await prisma.sokoBotPendingDecision.update({
          where: { id: ordinaryExpired.id },
          data: { status: "EXPIRED", resolvedAt: new Date() },
        });
        const rOrdinary = await postDecision(ordinaryExpired.id);
        expect(rOrdinary.status).toBe(422);
        expect(await rOrdinary.json()).toMatchObject({
          message: "Pending decision not found",
        });

        const mainnetTaggedExpired = await world.decision(
          "hire_agent",
          "PENDING",
        );
        await prisma.sokoBotPendingDecision.update({
          where: { id: mainnetTaggedExpired.id },
          data: {
            status: "EXPIRED",
            resolvedAt: new Date(),
            resolvedByUserId: world.ids.user,
          },
        });
        await prisma.sokoBotDelegation.create({
          data: {
            ...mainnetTaggedExpired.key,
            kind: "JOB",
            action: "hire_agent",
            network: "mainnet",
            preprodGeneration: 1,
            outcome: "ambiguous",
          },
        });
        const rMainnetTagged = await postDecision(mainnetTaggedExpired.id);
        expect(rMainnetTagged.status).toBe(422);
        expect(await rMainnetTagged.json()).toMatchObject({
          message: "Pending decision not found",
        });

        // Header/turn mismatch control: X-Sokosumi-Network: preprod on Mainnet turn uses stored Mainnet turn!
        const mismatchRes = await postDecision(unlinkedHire.id, {
          networkHeader: "preprod",
        });
        expect(mismatchRes.status).toBe(409);
        expect(await mismatchRes.json()).toMatchObject({
          message: "Pending decision processing outcome is ambiguous",
        });

        // Distinct controls (30-4b-brief.md:85):
        // (a) Seller retag during a real Mainnet seller attempt:
        const liveTurn = await prisma.sokoBotTurn.create({
          data: {
            sokoBotId: world.ids.bot,
            workspaceId: world.ids.workspace,
            requestedByUserId: world.ids.user,
            askedByUserId: world.ids.user,
            contextSnapshot: ownerTurnSnapshot(),
            source: "CHAT",
            status: "RUNNING",
            network: "mainnet",
            clientTurnId: `live-retag:${uuidv7()}`,
            userMessage: "Hire live",
            capabilityNames: ["hire_agent"],
            deadlineAt: new Date(Date.now() + 86_400_000),
          },
        });
        const retagHire = await prisma.sokoBotPendingDecision.create({
          data: {
            turnId: liveTurn.id,
            sokoBotId: world.ids.bot,
            workspaceId: world.ids.workspace,
            requestedByUserId: world.ids.user,
            toolName: "hire_agent",
            status: "PENDING",
            reason: "Live retag",
            expiresAt: new Date(Date.now() + 86_400_000),
            proposal: {
              agentId: world.ids.agent,
              name: "Retagged hire",
              inputSchema: { input_data: [] },
              inputData: {},
              maxCredits: 5,
            },
          },
        });
        vi.mocked(ssrfSafeFetch).mockImplementationOnce(async () => {
          await db.query(
            `UPDATE ${delegation} SET network = 'preprod', "preprodGeneration" = 1 WHERE "turnId" = $1 AND "toolCallId" = $2`,
            [liveTurn.id, `decision:${retagHire.id}`],
          );
          return new Response("gateway timeout", { status: 503 });
        });
        const retagFirst = await postDecision(retagHire.id);
        expect(retagFirst.status).toBe(422);
        expect(
          (
            await prisma.sokoBotPendingDecision.findUniqueOrThrow({
              where: { id: retagHire.id },
            })
          ).status,
        ).toBe("PROCESSING");
        // Without a Preprod link, turns-sync keeps it PROCESSING and Mainnet retry stays ambiguous:
        await runTurnsSyncCron();
        const retagRetry = await postDecision(retagHire.id);
        expect(retagRetry.status).toBe(409);
        expect(await retagRetry.json()).toMatchObject({
          message: "Pending decision processing outcome is ambiguous",
        });

        // (b) PENDING decision with foreign Preprod failed reservation:
        const pendingPreprodHire = await prisma.sokoBotPendingDecision.create({
          data: {
            turnId: liveTurn.id,
            sokoBotId: world.ids.bot,
            workspaceId: world.ids.workspace,
            requestedByUserId: world.ids.user,
            toolName: "hire_agent",
            status: "PENDING",
            reason: "Pending foreign",
            expiresAt: new Date(Date.now() + 86_400_000),
            proposal: {
              agentId: world.ids.agent,
              name: "Pending foreign",
              inputSchema: { input_data: [] },
              inputData: {},
              maxCredits: 5,
            },
          },
        });
        await prisma.sokoBotDelegation.create({
          data: {
            turnId: liveTurn.id,
            toolCallId: `decision:${pendingPreprodHire.id}`,
            kind: "JOB",
            action: "hire_agent",
            network: "preprod",
            preprodGeneration: 1,
            outcome: "failed",
          },
        });
        const rPendingForeign = await postDecision(pendingPreprodHire.id);
        expect(rPendingForeign.status).toBe(409);
        expect(await rPendingForeign.json()).toMatchObject({
          kind: "soko_bot_network_stale",
        });
        // Replay of PENDING-expired terminal decision stays 422 Pending decision not found:
        expect((await postDecision(pendingPreprodHire.id)).status).toBe(422);

        // (c) Missing reservation on PROCESSING Mainnet hire -> safely retries fresh Mainnet hire!
        const missingResHire = await prisma.sokoBotPendingDecision.create({
          data: {
            turnId: liveTurn.id,
            sokoBotId: world.ids.bot,
            workspaceId: world.ids.workspace,
            requestedByUserId: world.ids.user,
            resolvedByUserId: world.ids.user,
            toolName: "hire_agent",
            status: "PROCESSING",
            reason: "Missing reservation",
            expiresAt: new Date(Date.now() + 86_400_000),
            proposal: {
              agentId: world.ids.agent,
              name: "Missing res",
              inputSchema: { input_data: [] },
              inputData: {},
              maxCredits: 5,
            },
          },
        });
        vi.mocked(ssrfSafeFetch).mockImplementationOnce(async (url, init) =>
          decisionSellerResponse(world.ids.agent, url, init?.body),
        );
        const rMissingRes = await postDecision(missingResHire.id);
        expect(rMissingRes.status).toBe(200);

        // (d) Failed attempt (`outcome = 'failed'`) on PROCESSING Mainnet hire -> safely retries fresh Mainnet hire!
        const failedAttemptHire = await prisma.sokoBotPendingDecision.create({
          data: {
            turnId: liveTurn.id,
            sokoBotId: world.ids.bot,
            workspaceId: world.ids.workspace,
            requestedByUserId: world.ids.user,
            resolvedByUserId: world.ids.user,
            toolName: "hire_agent",
            status: "PROCESSING",
            reason: "Failed attempt",
            expiresAt: new Date(Date.now() + 86_400_000),
            proposal: {
              agentId: world.ids.agent,
              name: "Failed attempt",
              inputSchema: { input_data: [] },
              inputData: {},
              maxCredits: 5,
            },
          },
        });
        await prisma.sokoBotDelegation.create({
          data: {
            turnId: liveTurn.id,
            toolCallId: `decision:${failedAttemptHire.id}`,
            kind: "JOB",
            action: "hire_agent",
            network: "mainnet",
            outcome: "failed",
          },
        });
        vi.mocked(ssrfSafeFetch).mockImplementationOnce(async (url, init) =>
          decisionSellerResponse(world.ids.agent, url, init?.body),
        );
        const rFailedAttempt = await postDecision(failedAttemptHire.id);
        expect(rFailedAttempt.status).toBe(200);

        // Interrupted batch & generation-reset controls on reconcileForeignPreprodDecisions:
        // Seed two linked foreign decisions (item1 < item2 in delegationId order), stop after item1 commits -> cursor stops at item1!
        const intHire1 = await world.decision("hire_agent", "PROCESSING");
        const intHire2 = await world.decision("hire_agent", "PROCESSING");
        const intId1 = "01900001-0000-7000-8000-000000000001";
        const intId2 = "01900001-0000-7000-8000-000000000002";
        const intJob1 = await preprodDb.job.create({
          data: {
            agentId: world.ids.agent,
            agentJobId: `int1-${uuidv7()}`,
            jobType: "FREE",
            workspaceId: world.ids.workspace,
            ownerId: world.ids.user,
          },
        });
        const intJob2 = await preprodDb.job.create({
          data: {
            agentId: world.ids.agent,
            agentJobId: `int2-${uuidv7()}`,
            jobType: "FREE",
            workspaceId: world.ids.workspace,
            ownerId: world.ids.user,
          },
        });
        await db.query(
          `INSERT INTO ${delegation} (id, "updatedAt", "turnId", "toolCallId", kind, action, network, "preprodGeneration", outcome)
         VALUES ($1, now(), $3, $4, 'JOB', 'hire_agent', 'preprod', 1, 'ambiguous'),
                ($2, now(), $3, $5, 'JOB', 'hire_agent', 'preprod', 1, 'ambiguous')`,
          [
            intId1,
            intId2,
            world.ids.turn,
            intHire1.key.toolCallId,
            intHire2.key.toolCallId,
          ],
        );
        await db.query(
          `INSERT INTO ${link("preprod")} ("delegationId", network, "jobId")
         VALUES ($1, 'preprod', $2), ($3, 'preprod', $4)`,
          [intId1, intJob1.id, intId2, intJob2.id],
        );
        await prisma.syncMetadata.deleteMany({
          where: { key: PREPROD_FOREIGN_DECISIONS_CURSOR_KEY },
        });
        let continueChecks = 0;
        const partial = await reconcileForeignPreprodDecisions({
          generation: 1,
          abortSignal: new AbortController().signal,
          // Check 1 = entry check (true), Check 2 = item1 (true), Check 3 = item2 (false -> stop before item2!)
          shouldContinue: () => ++continueChecks <= 2,
        });
        expect(partial).toMatchObject({ expired: 1, interrupted: true });
        expect((await intHire1.read()).status).toBe("EXPIRED");
        expect((await intHire2.read()).status).toBe("PROCESSING");
        const savedCursor = await prisma.syncMetadata.findUnique({
          where: { key: PREPROD_FOREIGN_DECISIONS_CURSOR_KEY },
        });
        expect(savedCursor?.cursorId).toBe(intId1);

        // Generation reset before resuming item2 -> networkStamp refuses stale, item2 stays PROCESSING, cursor stays at intId1!
        await db.query(
          `UPDATE ${shared("sync_metadata")} SET "cursorId" = '2' WHERE key = 'network-generation:preprod'`,
        );
        const resetAttempt = await reconcileForeignPreprodDecisions({
          generation: 1,
          abortSignal: new AbortController().signal,
          shouldContinue: () => true,
        });
        expect(resetAttempt).toMatchObject({ expired: 0, interrupted: true });
        expect((await intHire2.read()).status).toBe("PROCESSING");
        await db.query(
          `UPDATE ${shared("sync_metadata")} SET "cursorId" = '1' WHERE key = 'network-generation:preprod'`,
        );

        // Resume with two concurrent workers at gen 1 -> exactly one settles item2, idempotent!
        const [w1, w2] = await Promise.all([
          reconcileForeignPreprodDecisions({
            generation: 1,
            abortSignal: new AbortController().signal,
            shouldContinue: () => true,
          }),
          reconcileForeignPreprodDecisions({
            generation: 1,
            abortSignal: new AbortController().signal,
            shouldContinue: () => true,
          }),
        ]);
        expect(w1.expired + w2.expired).toBe(1);
        expect((await intHire2.read()).status).toBe("EXPIRED");
        await preprodDb.job.deleteMany({
          where: { id: { in: [intJob1.id, intJob2.id] } },
        });
        await db.query(`DELETE FROM ${delegation} WHERE id IN ($1, $2)`, [
          intId1,
          intId2,
        ]);

        // Reverse control: Preprod turn + Mainnet reservation refuses stale immediately on provenance check!
        const revTurn = await prisma.sokoBotTurn.create({
          data: {
            sokoBotId: world.ids.bot,
            workspaceId: world.ids.workspace,
            requestedByUserId: world.ids.user,
            askedByUserId: world.ids.user,
            source: "CHAT",
            status: "RUNNING",
            network: "preprod",
            preprodGeneration: 1,
            clientTurnId: "reverse-control",
            userMessage: "Reverse provenance",
            capabilityNames: ["hire_agent"],
            deadlineAt: new Date(Date.now() + 86_400_000),
          },
        });
        const revHire = await prisma.sokoBotPendingDecision.create({
          data: {
            turnId: revTurn.id,
            sokoBotId: world.ids.bot,
            workspaceId: world.ids.workspace,
            requestedByUserId: world.ids.user,
            resolvedByUserId: world.ids.user,
            toolName: "hire_agent",
            status: "PROCESSING",
            reason: "Reverse control",
            expiresAt: new Date(Date.now() + 86_400_000),
            proposal: {
              agentId: world.ids.agent,
              name: "Reverse",
              inputSchema: { input_data: [] },
              inputData: {},
              maxCredits: 5,
            },
          },
        });
        await prisma.sokoBotDelegation.create({
          data: {
            turnId: revTurn.id,
            toolCallId: `decision:${revHire.id}`,
            kind: "JOB",
            action: "hire_agent",
            network: "mainnet",
            outcome: "ambiguous",
          },
        });
        const revRes = await postDecision(revHire.id, {
          networkHeader: "preprod",
        });
        expect(revRes.status).toBe(409);
        expect(await revRes.json()).toMatchObject({
          kind: "soko_bot_network_stale",
        });
        expect(
          (
            await prisma.sokoBotPendingDecision.findUniqueOrThrow({
              where: { id: revHire.id },
            })
          ).status,
        ).toBe("EXPIRED");

        // A fresh hire needs the matching request Network. Fresh input remains unavailable.
        const preprodTurn = await prisma.sokoBotTurn.create({
          data: {
            sokoBotId: world.ids.bot,
            workspaceId: world.ids.workspace,
            requestedByUserId: world.ids.user,
            askedByUserId: world.ids.user,
            source: "CHAT",
            status: "RUNNING",
            network: "preprod",
            preprodGeneration: 1,
            clientTurnId: "preprod-seller-confirmation",
            userMessage: "Fresh preprod guard",
            capabilityNames: ["hire_agent", "provide_job_input"],
            deadlineAt: new Date(Date.now() + 86_400_000),
          },
        });
        for (const toolName of ["hire_agent", "provide_job_input"] as const) {
          const freshPreprod = await prisma.sokoBotPendingDecision.create({
            data: {
              turnId: preprodTurn.id,
              sokoBotId: world.ids.bot,
              workspaceId: world.ids.workspace,
              requestedByUserId: world.ids.user,
              toolName,
              status: "PENDING",
              reason: "Confirm the selected Network",
              expiresAt: new Date(Date.now() + 86_400_000),
              proposal:
                toolName === "hire_agent"
                  ? {
                      agentId: world.ids.agent,
                      name: "Blocked Preprod hire",
                      inputSchema: { input_data: [] },
                      inputData: {},
                      maxCredits: 5,
                    }
                  : {
                      eventId: world.eventId,
                      jobId: world.ids.job,
                      inputData: {},
                    },
            },
          });
          const response = await postDecision(freshPreprod.id, {
            networkHeader: "mainnet",
          });
          expect(response.status).toBe(403);
          expect(await response.json()).toMatchObject({
            kind: "network_mismatch",
          });
          expect(
            (
              await prisma.sokoBotPendingDecision.findUniqueOrThrow({
                where: { id: freshPreprod.id },
              })
            ).status,
          ).toBe("PENDING");
        }
      } finally {
        await mainnetDb.job.deleteMany({ where: { id: sameIdJobUuid } });
        await preprodDb.job.deleteMany({
          where: { id: { in: [foreignJob.id, wrongGenJob.id] } },
        });
      }
    });
  },
);
