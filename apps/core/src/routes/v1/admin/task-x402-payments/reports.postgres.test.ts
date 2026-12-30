import { inspectParityStatements } from "@/test/network-statement-invariants";
import {
  baselineValue,
  expectRecordedParity,
  fieldsInEachCase,
  withoutRecordedFields,
} from "@/test/parity-baseline";
import "@hono/zod-openapi";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { Hono } from "hono";
import { Client, type Pool } from "pg";
import { v7 } from "uuid";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { copyPostgresTestDatabase } from "@/test/postgres-database-copy";
import { recordStatements } from "@/test/record-statements";
import { onSplitLayout, testSchemaNames } from "@/test/split-layout";

const state = vi.hoisted(() => ({ pools: [] as Pool[], on: false }));
vi.mock("@vercel/functions", async (load) => ({
  ...(await load<typeof import("@vercel/functions")>()),
  attachDatabasePool: (pool: Pool) => state.pools.push(pool),
}));
vi.mock("@/config/env", async (load) => {
  const actual = await load<typeof import("@/config/env")>();
  return {
    ...actual,
    getEnv: () => ({
      ...actual.getEnv(),
      NETWORK: "Mainnet",
      NETWORK_PREPROD_ENABLED: state.on,
    }),
  };
});

const schemas = testSchemaNames();
const list = "/v1/admin/task-x402-payments";
const aggregate = list + "/aggregate";
const fixed = new Date("2026-09-01T12:00:00.000Z");
const base = new URL("./reports.base.json", import.meta.url);

function id(seq: number) {
  return v7({ msecs: fixed.getTime(), seq, random: new Uint8Array(16) });
}

async function seed(writer: Client, schema: string, preprod: boolean) {
  const chain = preprod ? "eip155:84532" : "eip155:8453";
  const statuses = ["PENDING", "VERIFIED", "FAILED", "REFUNDED", "REFUNDED"];
  if (preprod) statuses.push("PENDING");
  // Only payment, debit and immutable action rows participate in these reads.
  await writer.query("BEGIN");
  try {
    await writer.query("SET LOCAL session_replication_role = replica");
    for (const [i, status] of statuses.entries()) {
      const agent = i === 4 ? "erased" : i % 2 ? "b" : "a";
      await writer.query(
        `INSERT INTO "${schema}"."Transaction" (id,amount,"createdAt","updatedAt") VALUES ($1,$2,$3,$3)`,
        [
          id(100 + i),
          preprod
            ? -90_000_000_000
            : [-30_000_000_000, 20_000_000_000, 0, -10_000_000_000, 0][i],
          fixed,
        ],
      );
      await writer.query(
        `INSERT INTO "${schema}".task_x402_payment
        (id,"createdAt","updatedAt","idempotencyKey",status,"caip2Network",asset,amount,"payTo","taskId","agentId","transactionId")
        VALUES ($1::text,$2,$2,$1::text,$3,$4,'fixture asset',$5,'fixture seller',$6,$7,$8)`,
        [
          id(i),
          fixed,
          status,
          chain,
          preprod ? "50000" : "25000",
          id(200 + i),
          agent,
          id(100 + i),
        ],
      );
      if (i >= 2 && i <= 4) {
        const action =
          i === 2 ? "failure" : (i === 3) === preprod ? "refund" : "resolve";
        await writer.query(
          `INSERT INTO "${schema}".task_x402_payment_action
          (id,"createdAt","paymentId",action,"operatorId",reason,cents,amount,asset,"caip2Network","taskId","agentId","chargedUserId")
          VALUES ($1,$2,$3,$4,'operator','support_adjustment',$5,'25000','fixture asset',$6,$7,$8,'payer')`,
          [id(300 + i), fixed, id(i), action, 300, chain, id(200 + i), agent],
        );
      }
    }
    await writer.query("COMMIT");
  } catch (error) {
    await writer.query("ROLLBACK");
    throw error;
  }
  await writer.query(`DELETE FROM "${schema}".task_x402_payment WHERE id=$1`, [
    id(4),
  ]);
}

describe.runIf(process.env.RUN_DATABASE_INTEGRATION_TESTS === "true")(
  "admin x402 reports",
  () => {
    let copy: Awaited<ReturnType<typeof copyPostgresTestDatabase>>;
    let writer: Client;
    let app: Hono;
    let session: string;
    let mainKey: string;
    let preprodKey: string;
    let memberKey: string;
    let credentialHeaders: typeof import("@/test-fixtures/core-session").credentialHeaders;
    const role = "x402_reports_" + randomUUID().replaceAll("-", "");
    let roleCreated = false;
    let trace: ReturnType<typeof recordStatements> | undefined;
    let watch = false;

    beforeAll(async () => {
      copy = await copyPostgresTestDatabase(
        process.env.POSTGRES_TEST_TEMPLATE_URL ?? process.env.DATABASE_URL!,
        "first_rule_test",
      );
      writer = new Client({ connectionString: copy.url });
      await writer.connect();
      await writer.query(`CREATE ROLE "${role}"`);
      roleCreated = true;
      const shared = schemas.DATABASE_SCHEMA_SHARED;
      await writer.query(`GRANT USAGE ON SCHEMA "${shared}" TO "${role}"`);
      await writer.query(
        `GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA "${shared}" TO "${role}"`,
      );
      for (const [s, preprod] of [
        [schemas.DATABASE_SCHEMA_MAINNET, false],
        [schemas.DATABASE_SCHEMA_PREPROD, true],
      ] as const) {
        if (preprod && !onSplitLayout) continue;
        await seed(writer, s, preprod);
        await writer.query(`GRANT USAGE ON SCHEMA "${s}" TO "${role}"`);
        await writer.query(
          `REVOKE ALL ON "${s}".task_x402_payment, "${s}".task_x402_payment_action, "${s}"."Transaction" FROM "${role}"`,
        );
        await writer.query(
          `GRANT SELECT ON "${s}".task_x402_payment_action, "${s}"."Transaction" TO "${role}"`,
        );
        await writer.query(
          `GRANT SELECT (id,"createdAt","updatedAt",status,"caip2Network",asset,amount,"payTo","taskId","agentId","transactionId","taskEventId","failureReason","attemptId","signAttemptCount","signRiskExpiresAt","validBefore","refundTransactionId","refundKind") ON "${s}".task_x402_payment TO "${role}"`,
        );
      }
      const selected = new URL(copy.url);
      selected.searchParams.set(
        "options",
        "-c role=" + role + " -c lock_timeout=4000ms",
      );
      vi.stubEnv("DATABASE_URL", selected.href);
      vi.stubEnv("DATABASE_URL_UNPOOLED", selected.href);
      const fixtures = await import("@/test-fixtures/core-session");
      const { createPersonalWorkspace } = await import(
        "@/helpers/personal-workspace"
      );
      const { default: prisma } = await import("@/lib/db/prisma");
      const [{ current_user: user }] = await prisma.$queryRaw<
        { current_user: string }[]
      >`SELECT current_user`;
      expect(user).toBe(role);
      const admin = await fixtures.createPasswordUser("Report admin", "admin");
      const member = await fixtures.createPasswordUser("Report member");
      await createPersonalWorkspace(admin.id);
      await createPersonalWorkspace(member.id);
      mainKey = await fixtures.createApiKey(admin.id, "soko_mainnet_");
      preprodKey = await fixtures.createApiKey(admin.id, "soko_preprod_");
      memberKey = await fixtures.createApiKey(member.id, "soko_mainnet_");
      await prisma.apikey.updateMany({
        where: { referenceId: admin.id },
        data: { rateLimitEnabled: false },
      });
      session = await fixtures.signIn(fixtures.createCoreApp(), admin.email);
      credentialHeaders = fixtures.credentialHeaders;
      const { OpenAPIHonoWithAuth } = await import("@/lib/hono");
      const { errorHandler } = await import("@/helpers/error-handler");
      const router = new OpenAPIHonoWithAuth();
      router.use("*", async (_c, next) => {
        if (watch) trace = recordStatements();
        await next();
      });
      const nested = (await import("./index")).default;
      router.route("/record", nested);
      app = new Hono();
      app.use(async (c, next) => {
        c.set("requestId", "x402-report");
        await next();
      });
      app.onError(errorHandler);
      app.route("/", fixtures.createCoreApp());
      app.route("/", router);
    }, 60_000);

    afterAll(async () => {
      trace?.restore();
      await Promise.all(state.pools.map((pool) => pool.end()));
      if (roleCreated) {
        await writer.query(`DROP OWNED BY "${role}"`);
        await writer.query(`DROP ROLE "${role}"`);
      }
      await writer?.end();
      vi.unstubAllEnvs();
      await copy?.drop();
    }, 60_000);

    function request(
      path: string,
      network?: string,
      credential = session,
      method = "GET",
    ) {
      return app.request("https://example.com" + path, {
        method,
        headers: {
          ...credentialHeaders(credential),
          ...(network ? { "X-Sokosumi-Network": network } : {}),
        },
      });
    }

    it("preserves Mainnet report bytes, SQL, typed values and read boundaries", async () => {
      vi.useFakeTimers({ toFake: ["Date"] });
      // The response timestamp is part of the recording.
      vi.setSystemTime(fixed);
      try {
        for (const on of onSplitLayout ? [false, true] : [false]) {
          state.on = on;
          for (const header of [undefined, "mainnet"]) {
            const result: Record<string, unknown> = {};
            for (const suffix of [
              "?limit=2",
              "?limit=2&cursor=" + id(2),
              "?limit=2&cursor=missing",
              "?status=FAILED&agentId=a&caip2Network=eip155:8453",
              "/aggregate",
              "/aggregate?status=VERIFIED",
              "/aggregate?status=FAILED&agentId=a&caip2Network=eip155:8453",
              "/aggregate?status=REFUNDED",
            ]) {
              watch = true;
              const response = await request("/record" + suffix, header);
              watch = false;
              const observed = trace!;
              observed.restore();
              trace = undefined;
              await inspectParityStatements(observed.texts);
              const bytes = await response.text();
              const mounted = await request(list + suffix, header);
              const mountedBytes = await mounted.text();
              const log = observed.texts.map((sql, i) => ({
                sql,
                values: observed.statements[i],
                backend: observed.clients.indexOf(observed.clients[i]),
              }));
              result[suffix] = { status: response.status, bytes, log };
              if (response.ok) expect(mountedBytes).toBe(bytes);
              expect(mounted.status).toBe(response.status);
            }
            const canonical = Object.fromEntries(
              Object.entries(result).map(([name, value]) => {
                const entry = value as {
                  status: number;
                  bytes: string;
                  log: { sql: string; values: unknown[]; backend: number }[];
                };
                return [
                  name,
                  {
                    ...entry,
                    log: entry.log.map((statement) => ({
                      ...statement,
                      sql: statement.sql.replaceAll(
                        `"${schemas.DATABASE_SCHEMA_MAINNET}".`,
                        '"public".',
                      ),
                    })),
                  },
                ];
              }),
            );
            const expected = baselineValue(base, canonical) as Record<
              string,
              { log: { sql: string }[] }
            >;
            for (const observation of Object.values(expected)) {
              for (const statement of observation.log) {
                statement.sql = statement.sql.replaceAll(
                  '"public".',
                  `"${schemas.DATABASE_SCHEMA_MAINNET}".`,
                );
              }
            }
            expectRecordedParity(result, expected, {
              business: (value) =>
                withoutRecordedFields(value, fieldsInEachCase("reports")),
            });
          }
        }
      } finally {
        state.on = false;
        watch = false;
        vi.useRealTimers();
      }
    }, 60_000);
    it("uses the registered report GETs and interactive operator POSTs", async () => {
      const { default: nested } = await import("./index");
      const { paths } = nested.getOpenAPIDocument({
        openapi: "3.0.0",
        info: { title: "Reports", version: "1" },
      });
      expect(
        Object.entries(paths).flatMap(([path, methods]) =>
          Object.entries(methods).map(([method, op]) => [
            method,
            path,
            op.operationId,
          ]),
        ),
      ).toEqual([
        ["get", "/", "listAdminTaskX402Payments"],
        ["get", "/aggregate", "aggregateAdminTaskX402PaymentsByAgent"],
        ["post", "/{id}/refund", "refundAdminTaskX402Payment"],
        ["post", "/{id}/resolve", "resolveAdminTaskX402Payment"],
      ]);
      for (const path of [list, aggregate]) {
        const head = await request(path, undefined, session, "HEAD");
        expect([head.status, await head.text()]).toEqual([200, ""]);
        expect(
          (await request(path, undefined, session, "OPTIONS")).status,
        ).toBe(204);
        expect((await request(path, undefined, session, "PATCH")).status).toBe(
          404,
        );
      }
    });

    it.each(["list", "status groups", "action groups"])(
      "keeps the observed Read Committed boundary for %s",
      async (held) => {
        const s = schemas.DATABASE_SCHEMA_MAINNET;
        const recording = JSON.parse(readFileSync(base, "utf8")) as Record<
          string,
          { log: { sql: string }[] }
        >;
        const statements = recording[
          held === "list" ? "?limit=2" : "/aggregate"
        ].log.map(({ sql }) => sql.replaceAll('"public".', `"${s}".`));
        const at = held === "list" ? 3 : held === "status groups" ? 0 : 1;
        const original = Client.prototype.query;
        const spy = vi
          .spyOn(Client.prototype, "query")
          .mockImplementation(function (this: Client, ...args: unknown[]) {
            const first = args[0] as string | { text: string };
            const sql = typeof first === "string" ? first : first.text;
            const send = original as (...args: unknown[]) => Promise<unknown>;
            if (held === "list" && sql === statements[at]) {
              return send
                .call(this, "SELECT pg_advisory_xact_lock(295,5)")
                .then(() => send.apply(this, args));
            }
            return send.apply(this, args);
          } as never);
        let response: Promise<Response> | undefined;
        try {
          await writer.query("BEGIN");
          if (held === "list")
            await writer.query("SELECT pg_advisory_xact_lock(295,5)");
          else
            await writer.query(
              `LOCK TABLE "${s}".${held === "action groups" ? "task_x402_payment_action" : "task_x402_payment"} IN ACCESS EXCLUSIVE MODE`,
            );
          response = Promise.resolve(
            request(held === "list" ? list + "?limit=2" : aggregate),
          );
          await expect
            .poll(
              async () => {
                await writer.query("SELECT pg_stat_clear_snapshot()");
                return (
                  await writer.query(
                    "SELECT pid FROM pg_stat_activity WHERE datname=current_database() AND pg_backend_pid()=ANY(pg_blocking_pids(pid))",
                  )
                ).rowCount;
              },
              { timeout: 5000 },
            )
            .toBe(1);
          if (held !== "list") {
            await expect
              .poll(
                async () => {
                  await writer.query("SELECT pg_stat_clear_snapshot()");
                  return (
                    await writer.query(
                      "SELECT pid FROM pg_stat_activity WHERE datname=current_database() AND query=$1 AND query_start>=transaction_timestamp() AND state='idle'",
                      [statements[1 - at]],
                    )
                  ).rowCount;
                },
                { timeout: 5000 },
              )
              .toBe(1);
          }
          // The unblocked group (or list page) has read the old state. Commit a
          // payment erasure and its action before the held read takes its snapshot.
          await writer.query(
            `DELETE FROM "${s}".task_x402_payment WHERE id=$1`,
            [id(3)],
          );
          await writer.query(
            `INSERT INTO "${s}".task_x402_payment_action (id,"createdAt","paymentId",action,"operatorId",reason,cents,amount,asset,"caip2Network","taskId","agentId","chargedUserId","chargeTransactionId","refundTransactionId")
        VALUES ($1,$2,$3,'refund','operator','support_adjustment',1,'25000','fixture asset','eip155:8453',$4,'b','payer',$5,$6)`,
            [id(403), fixed, id(3), id(203), id(103), id(503)],
          );
          await writer.query("COMMIT");
          const reply = await response;
          expect(reply.status).toBe(200);
          const body = await reply.json();
          if (held === "list") {
            expect(body.data.map((p: { id: string }) => p.id)).toEqual([
              id(3),
              id(2),
            ]);
            expect(body.meta.pagination.total).toBe(3);
          } else {
            expect(
              body.data.find((r: { agentId: string }) => r.agentId === "b"),
            ).toMatchObject({
              total: held === "status groups" ? 1 : 2,
              goodwillRefundCount: held === "action groups" ? 1 : 0,
            });
          }
        } finally {
          spy.mockRestore();
          await writer.query("ROLLBACK");
          await response;
          await writer.query(
            `DELETE FROM "${s}".task_x402_payment_action WHERE id=$1`,
            [id(403)],
          );
          // Restore only the erased row. The report fixture's source parents are synthetic.
          await writer.query("BEGIN");
          try {
            await writer.query("SET LOCAL session_replication_role = replica");
            await writer.query(
              `INSERT INTO "${s}".task_x402_payment (id,"createdAt","updatedAt","idempotencyKey",status,"caip2Network",asset,amount,"payTo","taskId","agentId","transactionId")
          VALUES ($1::text,$2,$2,$1::text,'REFUNDED','eip155:8453','fixture asset','25000','fixture seller',$3,'b',$4) ON CONFLICT DO NOTHING`,
              [id(3), fixed, id(203), id(103)],
            );
            await writer.query("COMMIT");
          } catch (error) {
            await writer.query("ROLLBACK");
            throw error;
          }
        }
      },
      15000,
    );
    it("allows only the report projection on the serving connection", async () => {
      const reader = new Client({ connectionString: copy.url });
      await reader.connect();
      try {
        await reader.query(`SET ROLE "${role}"`);
        for (const column of [
          "xPaymentHeader",
          "paymentPayloadHash",
          "payloadNonce",
          "payerAddress",
        ]) {
          await expect(
            reader.query(
              `SELECT "${column}" FROM "${schemas.DATABASE_SCHEMA_MAINNET}".task_x402_payment`,
            ),
          ).rejects.toThrow();
        }
        expect((await request(list)).status).toBe(200);
      } finally {
        await reader.end();
      }
    });

    it("refuses an unavailable scope, invalid filters and non-admin credentials before report reads", async () => {
      state.on = false;
      await writer.query("BEGIN");
      try {
        await writer.query(
          `LOCK TABLE "${schemas.DATABASE_SCHEMA_MAINNET}".task_x402_payment, "${schemas.DATABASE_SCHEMA_MAINNET}".task_x402_payment_action IN ACCESS EXCLUSIVE MODE`,
        );
        for (const path of [list, aggregate]) {
          for (const [url, header, key, status, kind] of [
            [path, "preprod", session, 403, "preprod_off"],
            [path, "invalid", session, 400, "network_unknown"],
            [path, undefined, memberKey, 403, undefined],
            [path + "?agentId=", undefined, session, 422, undefined],
          ] as const) {
            const response = await request(url, header, key);
            expect(response.status).toBe(status);
            if (kind) expect((await response.json()).kind).toBe(kind);
          }
        }
      } finally {
        await writer.query("ROLLBACK");
      }
    });

    it.runIf(onSplitLayout)(
      "selects only the requested Network's amounts, totals, action history and chain",
      async () => {
        state.on = true;
        try {
          for (const path of [list, aggregate]) {
            // An API key is refused before its Network matters, also when the
            // header names the other one.
            for (const [header, key] of [
              ["mainnet", preprodKey],
              ["preprod", mainKey],
              ["mainnet", mainKey],
              ["preprod", preprodKey],
              [undefined, preprodKey],
            ] as const) {
              const denied = await request(path, header, key);
              expect(denied.status).toBe(403);
              const body = await denied.json();
              expect(body.message).toBe(
                "Interactive admin session required for this action",
              );
              expect(body.kind).toBeUndefined();
            }
            const empty = await request(
              path + "?caip2Network=eip155:8453",
              "preprod",
            );
            expect(await empty.json()).toMatchObject({ data: [] });
          }
          {
            const response = await request(list, "preprod");
            expect(response.status).toBe(200);
            const page = await response.json();
            expect(page.meta.pagination.total).toBe(5);
            expect(
              page.data.map((p: { amount: string; creditsCharged: number }) => [
                p.amount,
                p.creditsCharged,
              ]),
            ).toEqual(Array(5).fill(["50000", 0]));
            const rollups = await (await request(aggregate, "preprod")).json();
            expect(rollups.data).toMatchObject([
              {
                agentId: "b",
                goodwillRefundCount: 1,
                operatorResolveCount: 0,
                total: 3,
              },
              { agentId: "a", failureCount: 1, total: 2 },
              {
                agentId: "erased",
                total: 0,
                operatorResolveCount: 1,
                goodwillRefundCount: 0,
              },
            ]);
          }
          const preprodSchema = schemas.DATABASE_SCHEMA_PREPROD;
          const usage = async (grantee: string) =>
            (
              await writer.query<{ usage: boolean }>(
                "SELECT has_schema_privilege($1, $2, 'USAGE') AS usage",
                [grantee, preprodSchema],
              )
            ).rows[0]?.usage;
          // The baselines grant USAGE to PUBLIC, so the role loses it only when PUBLIC does too.
          const publicUsage = await usage("public");
          await writer.query(
            `REVOKE USAGE ON SCHEMA "${preprodSchema}" FROM "${role}"`,
          );
          await writer.query(
            `REVOKE USAGE ON SCHEMA "${preprodSchema}" FROM PUBLIC`,
          );
          try {
            expect(await usage(role)).toBe(false);
            for (const path of [list, aggregate]) {
              expect((await request(path, "preprod")).status).toBe(500);
              expect((await request(path, "mainnet")).status).toBe(200);
            }
          } finally {
            await writer.query(
              `GRANT USAGE ON SCHEMA "${preprodSchema}" TO "${role}"`,
            );
            if (publicUsage) {
              await writer.query(
                `GRANT USAGE ON SCHEMA "${preprodSchema}" TO PUBLIC`,
              );
            }
          }
        } finally {
          state.on = false;
        }
      },
    );
  },
);
