import "@hono/zod-openapi";
import { err, ok } from "neverthrow";
import { Client, type Pool, type PoolClient } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { expectCoreLog } from "@/test/core-log";
import { copyPostgresTestDatabase } from "@/test/postgres-database-copy";
import { onSplitLayout, testSchemaNames } from "@/test/split-layout";

const state = vi.hoisted(() => ({
  pools: [] as Pool[],
  lookup: vi.fn(),
  beforeStatement: undefined as undefined | ((sql: string) => Promise<void>),
}));
vi.mock("@vercel/functions", async (load) => ({
  ...(await load<typeof import("@vercel/functions")>()),
  attachDatabasePool(pool: Pool) {
    state.pools.push(pool);
    pool.on("connect", (client: PoolClient) => {
      const query = client.query.bind(client) as (
        ...args: unknown[]
      ) => unknown;
      (client as { query: unknown }).query = (...args: unknown[]) => {
        const gate = state.beforeStatement;
        if (!gate || typeof args.at(-1) === "function") return query(...args);
        const first = args[0] as string | { text: string };
        return gate(typeof first === "string" ? first : first.text).then(() =>
          query(...args),
        );
      };
    });
  },
}));
vi.mock("@/clients/masumi", async (load) => ({
  ...(await load<typeof import("@/clients/masumi")>()),
  masumiClients: (network: string) => ({
    payment: {
      resolveMasumiTaskPaymentPurchase: (payload: unknown, options: unknown) =>
        state.lookup(network, payload, options),
    },
  }),
}));

const names = testSchemaNames();
const n = `"${names.DATABASE_SCHEMA_MAINNET}"`;
const s = `"${names.DATABASE_SCHEMA_SHARED}"`;
const twin = `"${names.DATABASE_SCHEMA_PREPROD}"`;
const list = "/v1/admin/task-payment-claims";
const review = new Date("2000-01-01");
const enabled = process.env.RUN_DATABASE_INTEGRATION_TESTS === "true";

describe.runIf(enabled)(
  "operator recovery and seller receipts on Mainnet",
  () => {
    let copy: Awaited<ReturnType<typeof copyPostgresTestDatabase>>;
    let writer: Client;
    let app: ReturnType<
      typeof import("@/test-fixtures/core-session").createCoreApp
    >;
    let token: string;
    let credentialHeaders: typeof import("@/test-fixtures/core-session").credentialHeaders;
    let otherToken: string;
    let operator: string;
    let payer: string;
    let other: string;
    let task: string;
    let unrelated: string;
    let empty: string;
    const terms = (id: string) => ({
      blockchainIdentifier: id,
      agentIdentifier: "agent",
      sellerVkey: "seller",
      submitResultTime: "1",
      payByTime: "2",
      unlockTime: "3",
      externalDisputeUnlockTime: "4",
      inputHash: "input",
      Amounts: [{ amount: "12", unit: "lovelace" }],
      identifierFromPurchaser: "buyer",
    });
    async function seed(
      id: string,
      linkedTask: string | null,
      created: number,
      reviewed = true,
      status = "PENDING",
    ) {
      const date = new Date(Date.UTC(2000, 0, created));
      const event = linkedTask === null ? null : "event-" + id;
      if (event !== null)
        await writer.query(
          `INSERT INTO ${s}."taskEvent" (id,"taskId","updatedAt") VALUES ($1,$2,$3)`,
          [event, linkedTask, date],
        );
      for (const schema of onSplitLayout ? [n, twin] : [n]) {
        const local = schema === n;
        const payload = local
          ? terms(id)
          : {
              ...terms(id),
              sellerVkey: "other seller",
              Amounts: [{ amount: "33", unit: "lovelace" }],
            };
        await writer.query(
          `INSERT INTO ${schema}."Transaction"(id,"updatedAt",amount,"userId") VALUES ($1,$2,$3,$4)`,
          ["debit-" + id, date, local ? -12 : -33, local ? payer : other],
        );
        await writer.query(
          `INSERT INTO ${schema}.task_payment_claim
        (id,"createdAt","updatedAt",network,"blockchainIdentifier","purchasePayload","reviewRequiredAt","transactionId","taskEventId",status)
        VALUES ($1,$2,$2,$3,$4,$5,$6,$7,$8,$9)`,
          [
            id,
            date,
            local ? "Mainnet" : "Preprod",
            local ? id : "other-" + id,
            payload,
            reviewed ? review : null,
            "debit-" + id,
            event,
            status,
          ],
        );
      }
    }
    async function request(
      path: string,
      options: {
        network?: string;
        as?: string;
        method?: string;
        reason?: string;
        signal?: AbortSignal;
      } = {},
    ) {
      const {
        network,
        as = token,
        method = "GET",
        reason = "verify seller",
      } = options;
      return app.request("https://example.com" + path, {
        method,
        signal: options.signal,
        headers: {
          ...(as ? credentialHeaders(as) : {}),
          ...(network === undefined ? {} : { "X-Sokosumi-Network": network }),
          ...(method === "POST" ? { "content-type": "application/json" } : {}),
        },
        ...(method === "POST" ? { body: JSON.stringify({ reason }) } : {}),
      });
    }
    async function reviewState(id: string) {
      const result = await writer.query(
        `SELECT status, "reviewRequiredAt","refundTransactionId" FROM ${n}.task_payment_claim WHERE id=$1`,
        [id],
      );
      return result.rows[0];
    }
    async function actions(schema: string, id: string) {
      const result = await writer.query(
        `SELECT action,"operatorId",reason FROM ${schema}.task_payment_claim_action WHERE "claimId"=$1 ORDER BY "createdAt",id`,
        [id],
      );
      return result.rows;
    }
    async function waiter(client: Client) {
      for (let i = 0; i < 200; i++) {
        await client.query("SELECT pg_stat_clear_snapshot()");
        const found = await client.query(
          "SELECT 1 FROM pg_stat_activity WHERE datname=current_database() AND pg_backend_pid()=ANY(pg_blocking_pids(pid))",
        );
        if (found.rowCount) return;
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      throw new Error("No PostgreSQL waiter on the fixture lock");
    }

    beforeAll(async () => {
      const given =
        process.env.POSTGRES_TEST_TEMPLATE_URL ?? process.env.DATABASE_URL;
      if (!given)
        throw new Error(
          "PostgreSQL must be configured for the claim routes test",
        );
      copy = await copyPostgresTestDatabase(given, "task_readers_test");
      vi.stubEnv("DATABASE_URL", copy.url);
      vi.stubEnv("DATABASE_URL_UNPOOLED", copy.url);
      vi.stubEnv("NETWORK", "Mainnet");
      vi.stubEnv("NETWORK_PREPROD_ENABLED", "false");
      writer = new Client({ connectionString: copy.url });
      await writer.connect();
      const fixtures = await import("@/test-fixtures/core-session");
      const { createPersonalWorkspace } = await import(
        "@/helpers/personal-workspace"
      );
      const { default: prisma } = await import("@/lib/db/prisma");
      app = fixtures.createCoreApp();
      credentialHeaders = fixtures.credentialHeaders;
      const admin = await fixtures.createPasswordUser("Operator", "admin");
      operator = admin.id;
      payer = (await fixtures.createPasswordUser("Payer")).id;
      other = (await fixtures.createPasswordUser("Other")).id;
      const workspace = await createPersonalWorkspace(operator);
      await createPersonalWorkspace(other);
      token = await fixtures.signIn(app, admin.email);
      otherToken = (await fixtures.createOAuthToken(other)).token;
      const makeTask = (name: string) =>
        prisma.task.create({
          data: {
            name,
            ownerId: operator,
            creatorUserId: other,
            workspaceId: workspace.id,
          },
        });
      task = (await makeTask("Paid")).id;
      unrelated = (await makeTask("Unrelated")).id;
      empty = (await makeTask("Empty")).id;
      // Insert the review-date tie in reverse ID order.
      await seed("c", null, 6);
      await seed("b", task, 3);
      await seed("a", task, 2);
      await seed("", task, 1);
      await writer.query(
        `UPDATE ${n}."Transaction" SET "userId"=$1 WHERE id='debit-b'`,
        [other],
      );
      await seed("d", task, 4, false);
      await seed("e", unrelated, 7, true, "PURCHASED");
      await seed("other-network", task, 8);
      await writer.query(
        `UPDATE ${n}.task_payment_claim SET network='Preprod' WHERE id='other-network'`,
      );
    }, 60_000);
    afterAll(async () => {
      state.beforeStatement = undefined;
      await writer?.end();
      await Promise.all(state.pools.map((pool) => pool.end()));
      vi.unstubAllEnvs();
      await copy?.drop();
    }, 60_000);

    it("lists every reviewed Mainnet claim in ID order within a tie with its own debit payer", async () => {
      const response = await request(list + "?limit=10");
      expect(response.status).toBe(200);
      const page = await response.json();
      const firstPayer = {
        id: payer,
        name: "Payer",
        email: payer + "@example.test",
      };
      const secondPayer = {
        id: other,
        name: "Other",
        email: other + "@example.test",
      };
      expect(page.data).toMatchObject([
        { id: "", user: firstPayer },
        { id: "a", user: firstPayer },
        { id: "b", user: secondPayer },
        { id: "c", user: firstPayer },
      ]);
      expect(page.meta.pagination).toEqual({
        limit: 10,
        total: 4,
        cursor: null,
        nextCursor: null,
      });
    });

    it("pages across a tie using the debit's user, retaining empty, missing and ineligible cursor behavior", async () => {
      for (const network of [undefined, "mainnet"]) {
        const first = await request(list + "?limit=2", { network });
        expect(first.status).toBe(200);
        const page = await first.json();
        expect(page.data.map((r: { id: string }) => r.id)).toEqual(["", "a"]);
        expect(page.data[0].user).toMatchObject({
          id: payer,
          name: "Payer",
          email: payer + "@example.test",
        });
        expect(page.meta.pagination).toEqual({
          limit: 2,
          total: 4,
          cursor: null,
          nextCursor: "a",
        });
        const after = await (
          await request(list + "?limit=2&cursor=a", { network })
        ).json();
        expect(after.data.map((r: { id: string }) => r.id)).toEqual(["b", "c"]);
        for (const cursor of ["absent", "d", "e", "c"]) {
          const tail = await (
            await request(list + "?cursor=" + cursor, { network })
          ).json();
          expect(tail.data).toEqual([]);
          expect(tail.meta.pagination.total).toBe(4);
        }
        const blank = await (
          await request(list + "?limit=1&cursor=", { network })
        ).json();
        expect(blank.data[0].id).toBe("");
        expect(blank.meta.pagination.nextCursor).toBe("");
      }
      expect((await request(list, { as: otherToken })).status).toBe(403);
    });

    it("keeps the explicit Preprod header at the deployment's existing outcomes with the switch off, and refuses it on split", async () => {
      const options = { network: "preprod" };
      // Split: the refused scope's own answer, as the three tools give.
      for (const path of [list, "/v1/tasks/" + empty + "/receipt"]) {
        const res = await request(path, options);
        expect(res.status).toBe(onSplitLayout ? 403 : 200);
        if (onSplitLayout)
          expect(await res.json()).toMatchObject({ kind: "preprod_off" });
      }
      for (const action of ["retry", "resolve", "refund"]) {
        const res = await request(list + "/missing/" + action, {
          ...options,
          method: "POST",
        });
        expect(res.status).toBe(onSplitLayout ? 403 : 409);
        if (onSplitLayout)
          expect(await res.json()).toMatchObject({ kind: "preprod_off" });
      }
    });

    it("selects the newest linked Mainnet claim and resolves its stored terms for the seller receipt", async () => {
      const path = "/v1/tasks/" + task + "/receipt";
      for (const [onChainState, withdrawals, hash, settled] of [
        ["FundsLocked", [], "lock", false],
        ["Withdrawn", [], "seller", true],
        ["Withdrawn", [], null, true],
        ["DisputedWithdrawn", [], "dispute", false],
        ["DisputedWithdrawn", [{ amount: "1", unit: "ada" }], "seller", true],
        ["RefundWithdrawn", [], "refund", false],
      ] as const) {
        state.lookup.mockReset().mockResolvedValue(
          ok({
            onChainState,
            WithdrawnForSeller: withdrawals,
            CurrentTransaction: { txHash: hash },
          }),
        );
        const res = await request(path);
        expect(res.status).toBe(200);
        expect((await res.json()).data).toEqual({
          blockchainIdentifier: "d",
          claimStatus: "PENDING",
          onChainState,
          settled,
          txHash: settled ? hash : null,
          withdrawnForSeller: withdrawals,
        });
        expect(state.lookup).toHaveBeenCalledExactlyOnceWith(
          "mainnet",
          terms("d"),
          { signal: expect.any(AbortSignal) },
        );
      }
      state.lookup.mockClear();
      expect((await request(path, { as: otherToken })).status).toBe(404);
      expect(
        (await (await request("/v1/tasks/" + empty + "/receipt")).json()).data
          .blockchainIdentifier,
      ).toBe(null);
      expect(state.lookup).not.toHaveBeenCalled();
    });

    it("keeps receipt faults, refunded mismatches and caller cancellations distinct", async () => {
      const path = "/v1/tasks/" + task + "/receipt";
      try {
        for (const [status, kind, expected] of [
          ["PENDING", "not_found", 200],
          ["PURCHASED", "not_found", 502],
          ["REFUNDED", "mismatch", 200],
          ["PURCHASED", "mismatch", 502],
          ["PENDING", "ambiguous", 502],
        ] as const) {
          await writer.query(
            `UPDATE ${n}.task_payment_claim SET status=$1 WHERE id='d'`,
            [status],
          );
          state.lookup
            .mockReset()
            .mockResolvedValue(err({ kind, message: kind }));
          const res = await request(path);
          expect(res.status).toBe(expected);
          if (expected === 200)
            expect((await res.json()).data).toMatchObject({
              settled: false,
              txHash: null,
            });
        }
        const aborted = await request(path, { signal: AbortSignal.abort() });
        expect(aborted.status).toBe(200);
        expect((await aborted.json()).data.txHash).toBeNull();
        expect(state.lookup.mock.lastCall?.[2].signal.aborted).toBe(true);
        await writer.query(
          `UPDATE ${n}.task_payment_claim SET "purchasePayload"='{}'::jsonb WHERE id='d'`,
        );
        state.lookup.mockClear();
        const bad = await request(path);
        expect(bad.status).toBe(500);
        expect(await bad.json()).toMatchObject({
          message: "Stored task payment cannot be read",
        });
        expect(state.lookup).not.toHaveBeenCalled();
      } finally {
        await writer.query(
          `UPDATE ${n}.task_payment_claim SET status='PENDING',"purchasePayload"=$1 WHERE id='d'`,
          [terms("d")],
        );
      }
    });
    it.each(["retry", "resolve", "refund"] as const)(
      "requires an eligible reviewed claim and an operator reason for %s",
      async (action) => {
        const id = "recover-" + action;
        await seed(id, null, 1);
        const path = list + "/" + id + "/" + action;
        const requestAction = (reason: string, as = token) =>
          request(path, { method: "POST", reason, as });
        state.lookup
          .mockReset()
          .mockImplementation(async (network, payload) => {
            expect(network).toBe("mainnet");
            expect(payload).toEqual(terms(id));
            expect(await actions(n, id)).toEqual([
              { action, operatorId: operator, reason: "verify seller" },
            ]);
            return ok({ id: "found" });
          });
        expect((await requestAction(" ", "")).status).toBe(401);
        expect((await requestAction("verify seller", otherToken)).status).toBe(
          403,
        );
        expect((await requestAction("  ")).status).toBe(422);
        expect(await actions(n, id)).toEqual([]);
        const response = await requestAction("verify seller");
        expect(response.status).toBe(200);
        expect((await response.json()).data.status).toBe(
          {
            retry: "retry_scheduled",
            resolve: "purchased",
            refund: "refunded",
          }[action],
        );
        expect((await requestAction("duplicate")).status).toBe(409);
        expect(await actions(n, id)).toEqual([
          { action, operatorId: operator, reason: "verify seller" },
        ]);
        expect(state.lookup).toHaveBeenCalledTimes(
          action === "resolve" ? 1 : 0,
        );
        const row = await reviewState(id);
        if (action === "retry") expect(row.reviewRequiredAt).toBe(null);
        if (onSplitLayout) {
          expect(await actions(twin, id)).toEqual([]);
          const twins = await writer.query(
            `SELECT status,"refundTransactionId","reviewRequiredAt" FROM ${twin}.task_payment_claim WHERE id=$1`,
            [id],
          );
          expect(twins.rows).toEqual([
            {
              status: "PENDING",
              refundTransactionId: null,
              reviewRequiredAt: review,
            },
          ]);
        }
      },
    );

    it.each(["personal", "Organization"] as const)(
      "refunds the %s debit exactly once to its wallet",
      async (kind) => {
        const { createNetworkScope } = await import("@/lib/db/network-scope");
        const { getBalance } = await import("@/lib/credits/balance");
        const scope = createNetworkScope("mainnet");
        const id = "wallet-" + kind;
        await seed(id, null, 1);
        // Its own payer: a slow refund of an earlier case lands on the shared one.
        const { createPasswordUser } = await import(
          "@/test-fixtures/core-session"
        );
        const ownPayer = (await createPasswordUser("Wallet payer")).id;
        await writer.query(
          `UPDATE ${n}."Transaction" SET "userId"=$1 WHERE id=$2`,
          [ownPayer, "debit-" + id],
        );
        const organizationId = kind === "Organization" ? "refund-org" : null;
        if (organizationId) {
          await scope.sharedDb.organization.create({
            data: {
              id: organizationId,
              name: "Refund org",
              slug: organizationId,
            },
          });
          await scope.networkDb.transaction.update({
            where: { id: "debit-" + id },
            data: { organizationId },
          });
        }
        const owner = {
          organizationId,
          userId: organizationId ? null : ownPayer,
        };
        const where = organizationId ? { organizationId } : owner;
        const wallet = async () => ({
          balance: await getBalance(
            scope,
            owner.userId,
            organizationId,
            scope.sharedDb,
          ),
          transactions: await scope.networkDb.transaction.findMany({
            where,
            orderBy: [{ createdAt: "asc" }, { id: "asc" }],
            select: {
              id: true,
              amount: true,
              userId: true,
              organizationId: true,
            },
          }),
          buckets: await scope.networkDb.creditBucket.findMany({
            where,
            orderBy: [{ createdAt: "asc" }, { id: "asc" }],
            select: {
              id: true,
              amount: true,
              userId: true,
              organizationId: true,
              sourceTransactionId: true,
              referenceId: true,
              referenceType: true,
            },
          }),
        });
        const refund = () =>
          request(list + "/" + id + "/refund", { method: "POST" });
        const before = await wallet();
        expect((await refund()).status).toBe(200);
        const claim = await reviewState(id);
        expect(claim).toMatchObject({
          status: "REFUNDED",
          refundTransactionId: expect.any(String),
        });
        const after = await wallet();
        expect(after).toEqual({
          balance: before.balance + 12n,
          transactions: [
            ...before.transactions,
            { ...owner, id: claim.refundTransactionId, amount: 12n },
          ],
          buckets: [
            ...before.buckets,
            {
              ...owner,
              id: expect.any(String),
              amount: 12n,
              sourceTransactionId: claim.refundTransactionId,
              referenceId: "task-payment:" + id,
              referenceType: "REFUND",
            },
          ],
        });
        expect((await refund()).status).toBe(409);
        expect(await wallet()).toEqual(after);
        expect(await reviewState(id)).toEqual(claim);
      },
    );

    it("preserves the replacement lease when an earlier operator lookup returns a purchase", async () => {
      const id = "replaced-lease";
      await seed(id, null, 1);
      const replacementStart = new Date();
      state.lookup.mockReset().mockImplementation(async () => {
        const replaced = await writer.query(
          `UPDATE ${n}.task_payment_claim SET "processingToken"='replacement-owner', "processingStartedAt"=$2
           WHERE id=$1 AND "processingToken" IS NOT NULL`,
          [id, replacementStart],
        );
        expect(replaced.rowCount).toBe(1);
        return ok({ id: "earlier-purchase" });
      });
      const res = await request(list + "/" + id + "/resolve", {
        method: "POST",
      });
      const durable = await writer.query(
        `SELECT status, "processingToken", "processingStartedAt", "externalPurchaseId", "refundTransactionId"
         FROM ${n}.task_payment_claim WHERE id=$1`,
        [id],
      );
      expect(durable.rows).toEqual([
        {
          status: "PENDING",
          processingToken: "replacement-owner",
          processingStartedAt: replacementStart,
          externalPurchaseId: null,
          refundTransactionId: null,
        },
      ]);
      expect(res.status).toBe(500);
      expect(state.lookup).toHaveBeenCalledOnce();
      expect(await actions(n, id)).toEqual([
        { action: "resolve", operatorId: operator, reason: "verify seller" },
      ]);
    });

    it.each(["ambiguous", "not_found", "mismatch"])(
      "keeps the node's %s resolution outcome",
      async (kind) => {
        const id = "resolve-" + kind;
        await seed(id, null, 1);
        state.lookup
          .mockReset()
          .mockResolvedValue(err({ kind, message: kind }));
        const res = await request(list + "/" + id + "/resolve", {
          method: "POST",
        });
        expect(res.status).toBe(200);
        expect((await res.json()).data.status).toBe(
          kind === "ambiguous" ? "review_required" : "refunded",
        );
        const row = await reviewState(id);
        expect(row.status).toBe(kind === "ambiguous" ? "PENDING" : "REFUNDED");
        expect(row.refundTransactionId === null).toBe(kind === "ambiguous");
        expect(state.lookup).toHaveBeenCalledOnce();
      },
    );

    it.each(["resolve", "refund"] as const)(
      "gives exactly one operator a terminal outcome when %s acquires first",
      async (first) => {
        const id = "race-" + first;
        await seed(id, null, 9);
        const second = first === "resolve" ? "refund" : "resolve";
        const entered = Promise.withResolvers<void>();
        const release = Promise.withResolvers<void>();
        state.lookup.mockReset().mockImplementation(async () => {
          entered.resolve();
          await release.promise;
          return ok({ id: "found" });
        });
        let winner: Promise<Response> | undefined;
        try {
          if (first === "resolve") {
            winner = request(list + "/" + id + "/resolve", { method: "POST" });
            await entered.promise;
          } else {
            // Hold the winner after its lease and durable audit, before the refund transaction.
            state.beforeStatement = async (sql) => {
              if (sql === "BEGIN") {
                entered.resolve();
                await release.promise;
              }
            };
            winner = request(list + "/" + id + "/refund", { method: "POST" });
            await entered.promise;
            state.beforeStatement = undefined;
          }
          expect(
            (await request(list + "/" + id + "/" + second, { method: "POST" }))
              .status,
          ).toBe(409);
          release.resolve();
          expect((await winner).status).toBe(200);
          expect(await actions(n, id)).toEqual([
            { action: first, operatorId: operator, reason: "verify seller" },
          ]);
          expect((await reviewState(id)).status).toBe(
            first === "resolve" ? "PURCHASED" : "REFUNDED",
          );
        } finally {
          state.beforeStatement = undefined;
          release.resolve();
          await winner;
        }
      },
    );
    it.each(["worker", "operator"])(
      "respects the review flag while the worker and retry overlap, %s first",
      async (first) => {
        const { processTaskPaymentClaim } = await import(
          "@/services/task-payment-claim.service"
        );
        const { createNetworkScope } = await import("@/lib/db/network-scope");
        const id = "worker-" + first;
        await seed(id, null, 9);
        const worker = () =>
          processTaskPaymentClaim(createNetworkScope("mainnet"), id);
        const retry = () =>
          request(list + "/" + id + "/retry", { method: "POST" });
        state.lookup.mockReset().mockResolvedValue(ok({ id: "from worker" }));
        await writer.query("BEGIN");
        let pending: Promise<Response> | undefined;
        try {
          if (first === "worker")
            await writer.query(
              `SELECT id FROM ${n}.task_payment_claim WHERE id=$1 FOR UPDATE`,
              [id],
            );
          else
            await writer.query(
              `LOCK TABLE ${n}.task_payment_claim_action IN ACCESS EXCLUSIVE MODE`,
            );
          pending = retry();
          await waiter(writer);
          if (first === "worker")
            expect(await worker()).toMatchObject({ status: "skipped" });
          else {
            expect((await reviewState(id)).reviewRequiredAt).toBe(null);
            expect(await worker()).toMatchObject({ status: "purchased" });
          }
        } finally {
          await writer.query("COMMIT");
        }
        expect((await pending)?.status).toBe(200);
        if (first === "worker")
          expect(await worker()).toMatchObject({ status: "purchased" });
        expect(state.lookup).toHaveBeenCalledOnce();
        expect((await retry()).status).toBe(409);
        expect(await actions(n, id)).toEqual([
          { action: "retry", operatorId: operator, reason: "verify seller" },
        ]);
      },
    );
    it.each([0, 1, 2, 3, 4])(
      "reads the claim, debit, user and total at the original cuts when the writer commits after %i reads",
      async (cut) => {
        const original = Number(
          (
            await writer.query(
              `SELECT COUNT(*) AS n FROM ${n}.task_payment_claim WHERE network='Mainnet' AND status='PENDING' AND "reviewRequiredAt" IS NOT NULL`,
            )
          ).rows[0].n,
        );
        let reads: number | undefined;
        let committed = false;
        state.beforeStatement = async (text) => {
          if (text.trim() === "BEGIN") {
            reads = 0;
            return;
          }
          if (reads === undefined) return;
          if (reads++ !== cut || committed) return;
          await writer.query("BEGIN");
          try {
            await writer.query(
              `UPDATE ${n}.task_payment_claim SET "reviewRequiredAt"=NULL WHERE id=''`,
            );
            await writer.query(
              `UPDATE ${s}."user" SET name='Renamed payer' WHERE id=$1`,
              [payer],
            );
            await writer.query("COMMIT");
            committed = true;
          } catch (error) {
            await writer.query("ROLLBACK");
            throw error;
          }
        };
        try {
          const res = await request(list + "?limit=1");
          expect(res.status).toBe(200);
          const body = await res.json();
          expect(committed).toBe(true);
          expect(body.data[0]).toMatchObject({
            id: cut === 0 ? "a" : "",
            user: { name: cut <= 2 ? "Renamed payer" : "Payer" },
          });
          expect(body.meta.pagination.total).toBe(
            original - (cut <= 3 ? 1 : 0),
          );
        } finally {
          state.beforeStatement = undefined;
          await writer.query(
            `UPDATE ${n}.task_payment_claim SET "reviewRequiredAt"=$1 WHERE id=''`,
            [review],
          );
          await writer.query(
            `UPDATE ${s}."user" SET name='Payer' WHERE id=$1`,
            [payer],
          );
        }
      },
    );
    it.each([true, false])(
      "keeps a concurrent debit deletion's original response when the deleted row is displayed: %s",
      async (displayed) => {
        const id = displayed ? "" : "a";
        // Change only the debit link's target after the claim page was selected.
        // Roll the fixture forward again before the next lock test.
        const backup = await writer.query(
          `SELECT to_jsonb(c) AS claim, to_jsonb(t) AS debit FROM ${n}.task_payment_claim c JOIN ${n}."Transaction" t ON t.id=c."transactionId" WHERE c.id=$1`,
          [id],
        );
        let reads: number | undefined;
        state.beforeStatement = async (sql) => {
          if (sql.trim() === "BEGIN") {
            reads = 0;
            return;
          }
          if (reads === undefined || reads++ !== 1) return;
          await writer.query("BEGIN");
          try {
            await writer.query(
              `DELETE FROM ${n}.task_payment_claim WHERE id=$1`,
              [id],
            );
            await writer.query(`DELETE FROM ${n}."Transaction" WHERE id=$1`, [
              "debit-" + id,
            ]);
            await writer.query("COMMIT");
          } catch (error) {
            await writer.query("ROLLBACK");
            throw error;
          }
        };
        try {
          const response = await request(list + "?limit=1");
          expect(response.status).toBe(displayed ? 500 : 200);
          const body = await response.json();
          if (displayed)
            expect(body).toEqual({
              error: "InternalServerError",
              message: "An unexpected error occurred",
              meta: {
                timestamp: expect.any(String),
                path: list,
                method: "GET",
              },
            });
          else expect(body.data[0].id).toBe("");
        } finally {
          state.beforeStatement = undefined;
          // The gated reader may have failed before the writer ran.
          await writer.query(
            `INSERT INTO ${n}."Transaction" SELECT * FROM jsonb_populate_record(NULL::${n}."Transaction",$1) ON CONFLICT DO NOTHING`,
            [backup.rows[0].debit],
          );
          await writer.query(
            `INSERT INTO ${n}.task_payment_claim SELECT * FROM jsonb_populate_record(NULL::${n}.task_payment_claim,$1) ON CONFLICT DO NOTHING`,
            [backup.rows[0].claim],
          );
        }
      },
    );
    it.runIf(process.env.RUN_HIRE_LOCK_HOLD === "true")(
      "returns the full timeout error after a 6.25 s blocked debit, with no partial page",
      async () => {
        const userLock = new Client({ connectionString: copy.url });
        await userLock.connect();
        let reader: Promise<Response> | undefined;
        try {
          await writer.query("BEGIN");
          await writer.query(
            `LOCK TABLE ${n}."Transaction" IN ACCESS EXCLUSIVE MODE`,
          );
          reader = request(list + "?limit=1");
          await waiter(writer);
          await userLock.query("BEGIN");
          await userLock.query(
            `LOCK TABLE ${s}."user" IN ACCESS EXCLUSIVE MODE`,
          );
          await new Promise((resolve) => setTimeout(resolve, 6250));
          await writer.query("COMMIT");
          if (!onSplitLayout) {
            // Prisma's public batch also queues a user read after its rollback.
            await waiter(userLock);
            await userLock.query("COMMIT");
          }
          expectCoreLog(
            "warn",
            "Kept a transient external failure out of Sentry",
          );
          const res = await reader;
          expect(res.status).toBe(500);
          expect(await res.json()).toEqual({
            error: "InternalServerError",
            message: "An unexpected error occurred",
            meta: { timestamp: expect.any(String), path: list, method: "GET" },
          });
        } finally {
          await writer.query("ROLLBACK");
          await userLock.query("ROLLBACK");
          await userLock.end();
          await reader;
        }
      },
      30_000,
    );
  },
);
