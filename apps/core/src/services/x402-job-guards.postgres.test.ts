/**
 * The x402 Job hire's guards on a real PostgreSQL: what a paid answer may
 * store and return, the status of an interrupted or late hire, https only,
 * the caller and payer checks of the Task route, the Organization key scope,
 * admission before any outbound call, a Soko Bot's daily limit on a Task's
 * charges, and what reaches Sentry. Same stubs as `x402-job.postgres.test.ts`:
 * only the payment node, the resource's HTTP, Sentry, the job-name model and
 * the rate-limit counter. Ably is stubbed too.
 *
 * Run: RUN_DATABASE_INTEGRATION_TESTS=true DATABASE_URL=postgresql://… pnpm --filter core exec vitest run src/services/x402-job-guards.postgres.test.ts
 *
 * Today's layout only, as the main suite.
 */
// First: schemas built before this module loads have no `.openapi`.
import "@hono/zod-openapi";

import { randomUUID } from "node:crypto";
import { err, ok } from "neverthrow";
import { Client, type Pool } from "pg";
import {
  afterAll,
  beforeAll,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";

import { X402_JOB_IN_FLIGHT_PER_PAYER } from "@/services/x402-job.admission";
import { testSchemaNames } from "@/test/split-layout";
import {
  ANSWER,
  CASE_TIMEOUT,
  CREDIT,
  createHarness,
  demandOf,
  type Loaded,
  load,
  ORIGIN,
  RESOURCE,
  SETUP_TIMEOUT,
  serveResource,
  signed,
  type World,
} from "@/test-fixtures/x402-job-world";

const pools = vi.hoisted(() => [] as Pool[]);
const background = vi.hoisted(() => [] as Promise<unknown>[]);
const outside = vi.hoisted(() => ({
  payX402: vi.fn(),
  resource: vi.fn(),
  captureMessage: vi.fn(),
  generateJobName: vi.fn(async () => null as string | null),
  rateLimit: vi.fn(async () => undefined as unknown),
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
  masumiClients: () => ({
    payment: {
      payX402: outside.payX402,
      createPurchaseFromMasumiTaskPayment: async () => ok({ id: "purchase" }),
    },
  }),
}));
vi.mock("@sokosumi/net", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@sokosumi/net")>()),
  ssrfSafeFetch: outside.resource,
}));
vi.mock("@sentry/node", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@sentry/node")>()),
  captureMessage: outside.captureMessage,
}));
vi.mock("@/clients/openrouter.client", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/clients/openrouter.client")>();
  return {
    ...actual,
    openrouterClient: {
      ...actual.openrouterClient,
      generateJobName: outside.generateJobName,
    },
  };
});
vi.mock("@/lib/ably/publish", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/ably/publish")>()),
  publishTaskEventData: vi.fn(),
}));
vi.mock("@/lib/redis-rate-limit", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/redis-rate-limit")>()),
  incrementRedisRateLimit: outside.rateLimit,
}));

const enabled =
  process.env.RUN_DATABASE_INTEGRATION_TESTS === "true" &&
  process.env.DATABASE_URL?.startsWith("postgres");

const STALE_MS = 6 * 60 * 1000;
const JOB_EVENTS = `"${testSchemaNames().DATABASE_SCHEMA_MAINNET}"."jobEvent"`;
const JOBS = `"${testSchemaNames().DATABASE_SCHEMA_MAINNET}"."Job"`;
const HISTORY = `"${testSchemaNames().DATABASE_SCHEMA_SHARED}"."history"`;
/** The result margin, 30 s in production, here 8 s so the waits stay short. */
const RESULT_MARGIN_S = 8;
/** The terminal write bound, 10 s in production, here 3 s. 1 s / 3 s failed. */
const TERMINAL_WRITE_BOUND_MS = 3_000;
vi.mock("@/services/x402-job.terminal-bounds", () => ({
  X402_JOB_RESULT_MARGIN_MS: 8_000,
  X402_JOB_TERMINAL_WRITE_BOUND_MS: 3_000,
}));
/** 5 minutes (the stale time) less the result margin, in seconds. */
const RESULT_DEADLINE_S = 300 - RESULT_MARGIN_S;

afterAll(async () => {
  vi.unstubAllEnvs();
  await Promise.all(pools.map((pool) => pool.end()));
});

describe.runIf(enabled)("x402 Job hire guards (PostgreSQL)", () => {
  let loaded: Loaded;
  beforeAll(async () => {
    loaded = await load();
  }, SETUP_TIMEOUT);

  const { withWorld, post, hire } = createHarness(
    () => loaded,
    outside,
    background,
  );
  const agentsRoute = (agentId: string) => `/agents/${agentId}/x402-jobs`;

  it(
    "keeps the debit and fails the Job when the paid answer holds a NUL",
    () =>
      withWorld(async (world) => {
        const agentId = await world.agent();
        serveResource(
          outside.resource,
          () => demandOf(),
          () => new Response('{"a":"x\u0000y"}', { status: 200 }),
        );
        const person = await world.person("nul payer");
        const answer = await post(agentsRoute(agentId), person.key, hire());
        expect(answer.status).toBe(201);
        expect(answer.data?.job.status).toBe("failed");
        expect(answer.data?.result).toBe(
          JSON.stringify({ kind: "unsupported_result", httpStatus: 200 }),
        );
        expect(await world.debits()).toHaveLength(1);
      }),
    CASE_TIMEOUT,
  );

  it(
    // Redaction replaces exact text copies only (with or without 0x, any
    // case, JSON-escaped slashes); an encoded or split copy passes through.
    "replaces exact copies of the signed header, its signature and its nonce",
    () =>
      withWorld(async (world) => {
        const agentId = await world.agent();
        const paidHeaders = serveResource(
          outside.resource,
          () => demandOf(),
          (header) => {
            const { payload } = JSON.parse(
              Buffer.from(header, "base64").toString(),
            ) as {
              payload: {
                signature: string;
                authorization: { nonce: string };
              };
            };
            const { signature } = payload;
            const { nonce } = payload.authorization;
            return new Response(
              JSON.stringify({
                header,
                escaped: header.replaceAll("/", "\\/"),
                signature,
                bareUpper: signature.slice(2).toUpperCase(),
                nonce,
                bareNonce: nonce.slice(2),
              }),
              { status: 200, headers: { "content-type": "application/json" } },
            );
          },
        );
        const person = await world.person("echo payer");
        const answer = await post(agentsRoute(agentId), person.key, hire());
        expect(answer.status).toBe(201);
        expect(answer.data?.job.status).toBe("completed");
        expect(answer.data?.contentType).toBe("application/json");

        const [header] = paidHeaders;
        if (!header) throw new Error("No paid call");
        const { payload } = JSON.parse(
          Buffer.from(header, "base64").toString(),
        ) as {
          payload: { signature: string; authorization: { nonce: string } };
        };
        const secrets = [
          header,
          payload.signature.slice(2),
          payload.authorization.nonce.slice(2),
        ];
        const stored = JSON.stringify(await world.jobs());
        const returned = JSON.stringify(answer);
        for (const secret of secrets) {
          expect(stored.toLowerCase()).not.toContain(secret.toLowerCase());
          expect(returned.toLowerCase()).not.toContain(secret.toLowerCase());
        }
        expect(answer.data?.result).toContain("[redacted]");
      }),
    CASE_TIMEOUT,
  );

  it(
    "reads an interrupted hire as failed after 5 minutes, and keeps the debit",
    () =>
      withWorld(async (world) => {
        const agentId = await world.agent();
        serveResource(outside.resource, () => demandOf());
        const person = await world.person("stale payer");
        const body = hire();
        const first = await post(agentsRoute(agentId), person.key, body);
        expect(first.status).toBe(201);
        const jobId = first.data?.job.id;
        if (!jobId) throw new Error("No Job");

        // As if the process died after the debit: no terminal event yet.
        const db = loaded.mainnet();
        await db.jobEvent.deleteMany({
          where: { jobId, status: { not: "INITIATED" } },
        });
        const fresh = await post(agentsRoute(agentId), person.key, body);
        expect(fresh.data?.job.status).toBe("processing");

        const old = new Date(Date.now() - STALE_MS);
        await db.job.update({ where: { id: jobId }, data: { createdAt: old } });
        await db.jobEvent.updateMany({
          where: { jobId },
          data: { createdAt: old },
        });

        const retry = await post(agentsRoute(agentId), person.key, body);
        expect(retry.status).toBe(200);
        expect(retry.data?.job.status).toBe("failed");

        const read = await loaded.app.request(`${ORIGIN}/v1/jobs/${jobId}`, {
          headers: { origin: ORIGIN, authorization: `Bearer ${person.key}` },
        });
        const readBody = (await read.json()) as { data?: { status: string } };
        expect(read.status).toBe(200);
        expect(readBody.data?.status).toBe("failed");

        const { netFunction } = await import("@sokosumi/database/sql-tables");
        const [history] = await loaded.prisma.$queryRaw<{ status: string }[]>`
          SELECT ${netFunction("mainnet", "compute_history_job_status")}(${jobId}) AS status
        `;
        expect(history?.status).toBe("failed");
        expect(await world.debits()).toHaveLength(1);
        expect(outside.payX402).toHaveBeenCalledTimes(1);
      }),
    CASE_TIMEOUT,
  );

  it(
    "refuses a plain http resource before any call",
    () =>
      withWorld(async (world) => {
        const agentId = await world.agent();
        serveResource(outside.resource, () => demandOf());
        const person = await world.person("http payer");
        const answer = await post(
          agentsRoute(agentId),
          person.key,
          hire({ resource: RESOURCE.replace("https:", "http:") }),
        );
        expect(answer.status).toBe(422);
        expect(answer.message).toContain("https");
        expect(outside.resource).not.toHaveBeenCalled();
        expect(await world.debits()).toEqual([]);
      }),
    CASE_TIMEOUT,
  );

  /** A Task of the person, assigned to their new Soko Bot, and its key. */
  async function withBotTask(
    world: World,
    run: (bot: {
      id: string;
      key: string;
      taskId: string;
      userId: string;
    }) => Promise<void>,
  ) {
    const person = await world.person("bot owner");
    const key = await loaded.fixture.createSokoBotKey(person.userId);
    const { id } = await loaded.prisma.sokoBot.findFirstOrThrow({
      where: { userId: person.userId },
    });
    const task = await loaded.prisma.task.create({
      data: {
        ownerId: person.userId,
        creatorUserId: person.userId,
        workspaceId: person.workspaceId,
        assigneeSokoBotId: id,
        name: "x402 job bot fixture",
        status: "RUNNING",
      },
    });
    world.made.taskIds.push(task.id);
    try {
      await run({ id, key, taskId: task.id, userId: person.userId });
    } finally {
      await loaded
        .mainnet()
        .job.deleteMany({ where: { creatorSokoBotId: id } });
      await loaded
        .mainnet()
        .taskX402Payment.deleteMany({ where: { taskId: task.id } });
      await loaded.mainnet().taskPaymentClaim.deleteMany({
        where: { transaction: { userId: person.userId } },
      });
      await loaded.prisma.task.deleteMany({ where: { id: task.id } });
      await loaded.prisma.coworkerApiKey.deleteMany({
        where: { sokoBotId: id },
      });
      await loaded.prisma.sokoBot.deleteMany({ where: { id } });
    }
  }

  it(
    "refuses a Soko Bot with an X-Context header on its own Task",
    () =>
      withWorld(async (world) => {
        const agentId = await world.agent();
        serveResource(outside.resource, () => demandOf());
        await withBotTask(world, async (bot) => {
          const answer = await post(
            `/tasks/${bot.taskId}/x402-jobs`,
            bot.key,
            { ...hire(), agentId },
            { "X-Context-User-Id": bot.userId },
          );
          expect(answer.status).toBe(403);
          expect(answer.message).toContain("X-Context");
          expect(outside.resource).not.toHaveBeenCalled();
          expect(await world.debits()).toEqual([]);
        });
      }),
    CASE_TIMEOUT,
  );

  it(
    "hires for a Soko Bot up to its daily credit limit, and charges nothing over it",
    () =>
      withWorld(async (world) => {
        const agentId = await world.agent();
        const paid = serveResource(outside.resource, () => demandOf());
        await withBotTask(world, async (bot) => {
          const limit = (dailyCreditCap: number) =>
            loaded.prisma.sokoBot.update({
              where: { id: bot.id },
              data: { dailyCreditCap },
            });
          const ask = () =>
            post(`/tasks/${bot.taskId}/x402-jobs`, bot.key, {
              ...hire(),
              agentId,
            });
          await limit(1);
          const refused = await ask();
          expect(refused.status).toBe(422);
          expect(refused.message).toContain("daily credit limit is 1 credits");
          expect(await world.debits()).toEqual([]);
          expect(await world.jobs()).toEqual([]);
          expect(paid).toEqual([]);

          await limit(2);
          expect((await ask()).status).toBe(201);
          expect((await ask()).message).toContain("it spent 2 in");
          expect(await world.debits()).toHaveLength(1);
          expect(paid).toHaveLength(1);
        });
      }),
    CASE_TIMEOUT,
  );

  it.each([
    ["credits", "events", 201, () => ({ comment: "Paid work", credits: 2 })],
    [
      "a Masumi payment",
      "events",
      201,
      (_agentId: string, unit: string) => ({
        masumiPayment: {
          blockchainIdentifier: randomUUID(),
          identifierFromPurchaser: "aabbccddeeff00112233",
          agentIdentifier: `${"ab".repeat(28)}01`,
          sellerVkey: "ab".repeat(28),
          submitResultTime: "1775681853000",
          payByTime: "1775737949000",
          unlockTime: "1775763149000",
          externalDisputeUnlockTime: "1775784749000",
          inputHash: "ab".repeat(32),
          Amounts: [{ amount: "2", unit }],
        },
      }),
    ],
    [
      "an x402 payment",
      "x402-payments",
      200,
      (agentId: string) => ({
        idempotencyKey: randomUUID(),
        agentId,
        paymentRequired: demandOf(),
      }),
    ],
  ] as const)(
    "charges %s to a Soko Bot's Task up to its daily credit limit",
    (_kind, path, charged, body) =>
      withWorld(async (world) => {
        const agentId = await world.agent();
        const unit = randomUUID().replaceAll("-", "");
        const { id } = await loaded.mainnet().creditCost.create({
          data: { unit, centsPerUnit: CREDIT },
        });
        onTestFinished(async () => {
          await loaded.mainnet().creditCost.delete({ where: { id } });
        });
        await withBotTask(world, async (bot) => {
          const limit = (dailyCreditCap: number) =>
            loaded.prisma.sokoBot.update({
              where: { id: bot.id },
              data: { dailyCreditCap },
            });
          const ask = () =>
            post(`/tasks/${bot.taskId}/${path}`, bot.key, body(agentId, unit));
          await limit(1);
          const refused = await ask();
          expect(refused.status).toBe(422);
          expect(refused.message).toContain("daily credit limit is 1 credits");
          expect(await world.debits()).toEqual([]);

          await limit(2);
          expect((await ask()).status).toBe(charged);
          expect((await ask()).message).toContain("it spent 2 in");
          expect(await world.debits()).toHaveLength(1);
          // Over the limit is not out of credits: the Task keeps running.
          expect(
            await loaded.prisma.task.findUniqueOrThrow({
              where: { id: bot.taskId },
              select: { status: true },
            }),
          ).toEqual({ status: "RUNNING" });
        });
      }),
    CASE_TIMEOUT,
  );

  it(
    "answers 409 and charges nothing when the Task's payer changes mid-hire",
    () =>
      withWorld(async (world) => {
        const agentId = await world.agent();
        const paidHeaders = serveResource(outside.resource, () => demandOf());
        const first = await world.person("first payer");
        const second = await world.person("second payer");
        const task = await world.task(first);
        outside.payX402.mockImplementationOnce(async (request: unknown) => {
          await loaded.prisma.task.update({
            where: { id: task.taskId },
            data: { ownerId: second.userId, workspaceId: second.workspaceId },
          });
          return signed(request);
        });
        const answer = await post(
          `/tasks/${task.taskId}/x402-jobs`,
          task.token,
          {
            ...hire(),
            agentId,
          },
        );
        expect(answer.status).toBe(409);
        expect(answer.kind).toBe("concurrency_conflict");
        expect(await world.debits()).toEqual([]);
        expect(await world.jobs()).toEqual([]);
        expect(paidHeaders).toEqual([]);
      }),
    CASE_TIMEOUT,
  );

  it(
    "refuses before any call an empty balance or a payer over its hire budget",
    () =>
      withWorld(async (world) => {
        const agentId = await world.agent();
        serveResource(outside.resource, () => demandOf());
        const person = await world.person("budget payer");

        outside.rateLimit.mockResolvedValueOnce(31);
        const limited = await post(agentsRoute(agentId), person.key, hire());
        expect(limited.status).toBe(429);

        const db = loaded.mainnet();
        await db.creditBucket.deleteMany({ where: { userId: person.userId } });
        await db.transaction.deleteMany({ where: { userId: person.userId } });
        const empty = await post(agentsRoute(agentId), person.key, hire());
        expect(empty.status).toBe(400);
        expect(empty.message).toContain("Insufficient balance");

        expect(outside.resource).not.toHaveBeenCalled();
        expect(outside.payX402).not.toHaveBeenCalled();
      }),
    CASE_TIMEOUT,
  );

  it(
    "names the Job and files it under the Project the caller sent",
    () =>
      withWorld(async (world) => {
        const agentId = await world.agent();
        serveResource(outside.resource, () => demandOf());
        const person = await world.person("project payer");
        const stranger = await world.person("other workspace");
        const project = await loaded.prisma.project.create({
          data: { name: "x402 project", workspaceId: person.workspaceId },
        });
        const foreign = await loaded.prisma.project.create({
          data: { name: "x402 foreign", workspaceId: stranger.workspaceId },
        });
        outside.generateJobName.mockResolvedValueOnce("Generated x402 name");

        const answer = await post(
          agentsRoute(agentId),
          person.key,
          hire({ projectId: project.id }),
        );
        expect(answer.status).toBe(201);
        expect(answer.data?.job).toMatchObject({
          name: "Generated x402 name",
          projectId: project.id,
          result: ANSWER,
        });

        const refused = await post(
          agentsRoute(agentId),
          person.key,
          hire({ projectId: foreign.id }),
        );
        expect(refused.status).toBe(404);
        expect(await world.debits()).toHaveLength(1);
      }),
    CASE_TIMEOUT,
  );

  it(
    "sends Sentry a fixed kind and status, never the node's text",
    () =>
      withWorld(async (world) => {
        const agentId = await world.agent();
        serveResource(outside.resource, () => demandOf());
        const person = await world.person("sentry payer");
        const nodeText = `node-said-${randomUUID()}`;
        outside.captureMessage.mockClear();
        outside.payX402.mockResolvedValueOnce(
          err({
            kind: "refused",
            status: 400,
            message: `x402 pay refused (status 400): ${nodeText}`,
            nodeMessage: nodeText,
          }),
        );
        const answer = await post(agentsRoute(agentId), person.key, hire());
        expect(answer.status).toBe(502);
        expect(outside.captureMessage).toHaveBeenCalledWith(
          "x402 job hire refused by the payment node",
          expect.objectContaining({
            extra: expect.objectContaining({ kind: "refused", status: 400 }),
          }),
        );
        expect(JSON.stringify(outside.captureMessage.mock.calls)).not.toContain(
          nodeText,
        );
      }),
    CASE_TIMEOUT,
  );

  it(
    "returns only type/subtype as the Content-Type, never a payment secret",
    () =>
      withWorld(async (world) => {
        const agentId = await world.agent();
        const contentTypes = [
          (header: string, nonce: string) =>
            `Text/Plain; charset=utf-8; echo=${header}; n=${nonce}`,
          (_header: string, nonce: string) => `application/${nonce}`,
        ];
        let paidCalls = 0;
        const paidHeaders = serveResource(
          outside.resource,
          () => demandOf(),
          (header) => {
            const { nonce } = JSON.parse(
              Buffer.from(header, "base64").toString(),
            ).payload.authorization as { nonce: string };
            const contentType = contentTypes[paidCalls++]?.(header, nonce);
            return new Response(ANSWER, {
              status: 200,
              headers: { "content-type": contentType ?? "" },
            });
          },
        );
        const person = await world.person("content type payer");
        const withParameters = await post(
          agentsRoute(agentId),
          person.key,
          hire(),
        );
        expect(withParameters.status).toBe(201);
        expect(withParameters.data?.contentType).toBe("text/plain");
        const secretSubtype = await post(
          agentsRoute(agentId),
          person.key,
          hire(),
        );
        expect(secretSubtype.status).toBe(201);
        expect(secretSubtype.data?.contentType).toBeNull();

        expect(paidHeaders).toHaveLength(2);
        const returned = JSON.stringify([withParameters, secretSubtype]);
        const stored = JSON.stringify(await world.jobs());
        for (const header of paidHeaders) {
          const { nonce } = JSON.parse(Buffer.from(header, "base64").toString())
            .payload.authorization as { nonce: string };
          for (const secret of [header, nonce.slice(2)]) {
            expect(returned.toLowerCase()).not.toContain(secret.toLowerCase());
            expect(stored.toLowerCase()).not.toContain(secret.toLowerCase());
          }
        }
      }),
    CASE_TIMEOUT,
  );

  it(
    "records an answer that arrives at the deadline as a failed timeout, and keeps the debit",
    () =>
      withWorld(async (world) => {
        const agentId = await world.agent();
        serveResource(outside.resource, () => demandOf());
        const paid = outside.resource.getMockImplementation();
        if (!paid) throw new Error("No resource stub");
        outside.resource.mockImplementation(
          async (url: string, init: { headers?: Record<string, string> }) => {
            if (init.headers?.["PAYMENT-SIGNATURE"]) {
              // The paid call returns as the 5-minute deadline passes.
              await loaded.mainnet().job.updateMany({
                where: { agentId },
                data: { createdAt: new Date(Date.now() - STALE_MS) },
              });
            }
            return paid(url, init);
          },
        );
        const person = await world.person("late payer");
        const answer = await post(agentsRoute(agentId), person.key, hire());
        expect(answer.status).toBe(201);
        expect(answer.data?.job.status).toBe("failed");
        expect(answer.data?.result).toBe(
          JSON.stringify({ kind: "timeout", httpStatus: 200 }),
        );
        const [job] = await world.jobs();
        expect(job?.events.map((event) => event.status)).toEqual([
          "INITIATED",
          "FAILED",
        ]);
        expect(await world.debits()).toHaveLength(1);
      }),
    CASE_TIMEOUT,
  );

  it(
    "debits an Organization once when two members send the same key",
    () =>
      withWorld(async (world) => {
        const agentId = await world.agent();
        serveResource(outside.resource, () => demandOf());
        const org = await world.organization("shared key org");
        const second = await world.member(org.organizationId, "second member");
        const body = hire();
        const headers = { "X-Organization-Slug": org.slug };
        const first = await post(agentsRoute(agentId), org.key, body, headers);
        expect(first.status).toBe(201);
        const repeat = await post(
          agentsRoute(agentId),
          second.key,
          body,
          headers,
        );
        expect(repeat.status).toBe(200);
        expect(repeat.data?.job.id).toBe(first.data?.job.id);
        expect(await world.debits()).toEqual([
          {
            amount: -2n * CREDIT,
            userId: expect.any(String),
            organizationId: org.organizationId,
          },
        ]);
        expect(outside.payX402).toHaveBeenCalledTimes(1);
      }),
    CASE_TIMEOUT,
  );

  it(
    "answers 429 before any call when a payer already runs its in-flight hires",
    () =>
      withWorld(async (world) => {
        const agentId = await world.agent();
        serveResource(outside.resource, () => demandOf());
        const person = await world.person("busy payer");
        // Each hire debits 2 credits: room for every hire below.
        await world.grant({ userId: person.userId }, 6n);
        const held: (() => void)[] = [];
        outside.payX402.mockImplementation(
          (request: unknown) =>
            new Promise((resolve) => {
              held.push(() => resolve(signed(request)));
            }),
        );
        const running = Array.from(
          { length: X402_JOB_IN_FLIGHT_PER_PAYER },
          () => post(agentsRoute(agentId), person.key, hire()),
        );
        await vi.waitFor(
          () => expect(held).toHaveLength(X402_JOB_IN_FLIGHT_PER_PAYER),
          { timeout: 20_000 },
        );
        const unpaidCalls = outside.resource.mock.calls.length;
        const refused = await post(agentsRoute(agentId), person.key, hire());
        expect(refused.status).toBe(429);
        expect(outside.resource.mock.calls.length).toBe(unpaidCalls);

        for (const release of held) release();
        const answers = await Promise.all(running);
        expect(answers.map((answer) => answer.status)).toEqual(
          Array(X402_JOB_IN_FLIGHT_PER_PAYER).fill(201),
        );
        outside.payX402.mockImplementation(signed);
        const after = await post(agentsRoute(agentId), person.key, hire());
        expect(after.status).toBe(201);
      }),
    CASE_TIMEOUT,
  );

  it(
    "lists an interrupted hire under status=FAILED only, after 5 minutes",
    () =>
      withWorld(async (world) => {
        const agentId = await world.agent();
        serveResource(outside.resource, () => demandOf());
        const person = await world.person("failed filter payer");
        const first = await post(agentsRoute(agentId), person.key, hire());
        const jobId = first.data?.job.id;
        if (!jobId) throw new Error("No Job");
        const db = loaded.mainnet();
        await db.jobEvent.deleteMany({
          where: { jobId, status: { not: "INITIATED" } },
        });
        await db.job.update({
          where: { id: jobId },
          data: { createdAt: new Date(Date.now() - STALE_MS) },
        });

        const listed = async (status: string) => {
          const response = await loaded.app.request(
            `${ORIGIN}/v1/jobs?status=${status}`,
            {
              headers: {
                origin: ORIGIN,
                authorization: `Bearer ${person.key}`,
              },
            },
          );
          const body = (await response.json()) as {
            data?: { id: string; status: string }[];
          };
          expect(response.status).toBe(200);
          return body.data?.map((job) => [job.id, job.status]);
        };
        expect(await listed("FAILED")).toEqual([[jobId, "failed"]]);
        expect(await listed("INITIATED")).toEqual([]);
      }),
    CASE_TIMEOUT,
  );

  it(
    "records FAILED timeout when the terminal write stalls past the deadline",
    () =>
      withWorld(async (world) => {
        const agentId = await world.agent();
        const person = await world.person("stalled terminal payer");
        const holder = new Client({
          connectionString: process.env.DATABASE_URL,
        });
        await holder.connect();
        try {
          let holderPid = 0;
          serveResource(
            outside.resource,
            () => demandOf(),
            () => new Response(ANSWER, { status: 200 }),
          );
          const paid = outside.resource.getMockImplementation();
          if (!paid) throw new Error("No resource stub");
          outside.resource.mockImplementation(
            async (url: string, init: { headers?: Record<string, string> }) => {
              if (init.headers?.["PAYMENT-SIGNATURE"]) {
                // Holds the terminal write until the test releases it.
                await holder.query("BEGIN");
                await holder.query(`LOCK TABLE ${JOB_EVENTS} IN SHARE MODE`);
                holderPid =
                  (
                    await holder.query<{ pid: number }>(
                      "SELECT pg_backend_pid() AS pid",
                    )
                  ).rows[0]?.pid ?? 0;
              }
              return paid(url, init);
            },
          );
          const hiring = post(agentsRoute(agentId), person.key, hire());
          await vi.waitFor(
            async () => {
              expect(holderPid).toBeGreaterThan(0);
              const [waiter] = await loaded.prisma.$queryRaw<
                { pid: number }[]
              >`SELECT pid FROM pg_stat_activity WHERE ${holderPid}::integer = ANY(pg_blocking_pids(pid))`;
              expect(waiter).toBeDefined();
            },
            { timeout: 20_000 },
          );
          // The stall outlasts the deadline: age the Job, as the clock would.
          await loaded.mainnet().job.updateMany({
            where: { agentId },
            data: { createdAt: new Date(Date.now() - STALE_MS) },
          });
          const [job] = await world.jobs();
          if (!job) throw new Error("No Job");
          const headers = {
            origin: ORIGIN,
            authorization: `Bearer ${person.key}`,
          };
          const before = await loaded.app.request(
            `${ORIGIN}/v1/jobs/${job.id}`,
            { headers },
          );
          expect(
            ((await before.json()) as { data?: { status: string } }).data
              ?.status,
          ).toBe("failed");
          await holder.query("COMMIT");

          const answer = await hiring;
          expect(answer.status).toBe(201);
          expect(answer.data?.job.status).toBe("failed");
          expect(answer.data?.result).toBe(
            JSON.stringify({ kind: "timeout", httpStatus: 200 }),
          );
          const [stored] = await world.jobs();
          expect(stored?.events.map((event) => event.status)).toEqual([
            "INITIATED",
            "FAILED",
          ]);
          expect(await world.debits()).toHaveLength(1);
        } finally {
          await holder.query("ROLLBACK");
          await holder.end();
        }
      }),
    CASE_TIMEOUT,
  );

  it(
    "reads the clock after the Job's row lock, when the lock outlasts the deadline",
    () =>
      withWorld(async (world) => {
        const agentId = await world.agent();
        const person = await world.person("row-locked terminal payer");
        const holder = new Client({
          connectionString: process.env.DATABASE_URL,
        });
        await holder.connect();
        try {
          let holderPid = 0;
          serveResource(
            outside.resource,
            () => demandOf(),
            () => new Response(ANSWER, { status: 200 }),
          );
          const paid = outside.resource.getMockImplementation();
          if (!paid) throw new Error("No resource stub");
          outside.resource.mockImplementation(
            async (url: string, init: { headers?: Record<string, string> }) => {
              if (init.headers?.["PAYMENT-SIGNATURE"]) {
                // Holds the Job's row lock with the deadline 2 s away, so
                // the terminal write starts before the deadline and gets
                // the lock after it.
                await holder.query("BEGIN");
                await holder.query(
                  `UPDATE ${JOBS} SET "createdAt" = (clock_timestamp() AT TIME ZONE 'UTC') - make_interval(secs => $2)
                   WHERE "agentId" = $1`,
                  [agentId, RESULT_DEADLINE_S - 2],
                );
                holderPid =
                  (
                    await holder.query<{ pid: number }>(
                      "SELECT pg_backend_pid() AS pid",
                    )
                  ).rows[0]?.pid ?? 0;
              }
              return paid(url, init);
            },
          );
          const hiring = post(agentsRoute(agentId), person.key, hire());
          await vi.waitFor(
            async () => {
              expect(holderPid).toBeGreaterThan(0);
              const [waiter] = await loaded.prisma.$queryRaw<
                { pid: number }[]
              >`SELECT pid FROM pg_stat_activity WHERE ${holderPid}::integer = ANY(pg_blocking_pids(pid))`;
              expect(waiter).toBeDefined();
            },
            { timeout: 20_000 },
          );
          // The writer waits on the row lock; release it once the database
          // clock has passed the deadline of the Job's new creation time.
          await vi.waitFor(
            async () => {
              const { rows } = await holder.query<{ past: boolean }>(
                `SELECT bool_and((clock_timestamp() AT TIME ZONE 'UTC') >= "createdAt" + make_interval(secs => $2)) AS past
                 FROM ${JOBS} WHERE "agentId" = $1`,
                [agentId, RESULT_DEADLINE_S],
              );
              expect(rows[0]?.past).toBe(true);
            },
            { timeout: 10_000, interval: 200 },
          );
          await holder.query("COMMIT");

          const answer = await hiring;
          expect(answer.status).toBe(201);
          expect(answer.data?.job.status).toBe("failed");
          expect(answer.data?.result).toBe(
            JSON.stringify({ kind: "timeout", httpStatus: 200 }),
          );
          const [stored] = await world.jobs();
          expect(stored?.events.map((event) => event.status)).toEqual([
            "INITIATED",
            "FAILED",
          ]);
          expect(await world.debits()).toHaveLength(1);
        } finally {
          await holder.query("ROLLBACK");
          await holder.end();
        }
      }),
    CASE_TIMEOUT,
  );

  it(
    "records FAILED timeout when the History trigger holds the terminal write past the stale time",
    () =>
      withWorld(async (world) => {
        const agentId = await world.agent();
        const person = await world.person("history-locked terminal payer");
        const holder = new Client({
          connectionString: process.env.DATABASE_URL,
        });
        await holder.connect();
        try {
          let holderPid = 0;
          serveResource(
            outside.resource,
            () => demandOf(),
            () => new Response(ANSWER, { status: 200 }),
          );
          const paid = outside.resource.getMockImplementation();
          if (!paid) throw new Error("No resource stub");
          outside.resource.mockImplementation(
            async (url: string, init: { headers?: Record<string, string> }) => {
              if (init.headers?.["PAYMENT-SIGNATURE"]) {
                // The deadline is 4 s away. The terminal write reads the
                // clock before it, then waits on the Job's History row in
                // its trigger until the Job is stale.
                await holder.query(
                  `UPDATE ${JOBS} SET "createdAt" = (clock_timestamp() AT TIME ZONE 'UTC') - make_interval(secs => $2)
                   WHERE "agentId" = $1`,
                  [agentId, RESULT_DEADLINE_S - 4],
                );
                await holder.query("BEGIN");
                const locked = await holder.query(
                  `SELECT h.id FROM ${HISTORY} h JOIN ${JOBS} j ON h."entityId" = j.id
                   WHERE h.kind = 'JOB' AND j."agentId" = $1 FOR UPDATE OF h`,
                  [agentId],
                );
                expect(locked.rowCount).toBe(1);
                holderPid =
                  (
                    await holder.query<{ pid: number }>(
                      "SELECT pg_backend_pid() AS pid",
                    )
                  ).rows[0]?.pid ?? 0;
              }
              return paid(url, init);
            },
          );
          const hiring = post(agentsRoute(agentId), person.key, hire());
          await vi.waitFor(
            async () => {
              expect(holderPid).toBeGreaterThan(0);
              const [waiter] = await loaded.prisma.$queryRaw<
                { pid: number }[]
              >`SELECT pid FROM pg_stat_activity WHERE ${holderPid}::integer = ANY(pg_blocking_pids(pid))`;
              expect(waiter).toBeDefined();
            },
            { timeout: 20_000 },
          );
          await vi.waitFor(
            async () => {
              const { rows } = await holder.query<{ stale: boolean }>(
                `SELECT bool_and((clock_timestamp() AT TIME ZONE 'UTC') >= "createdAt" + make_interval(secs => $2)) AS stale
                 FROM ${JOBS} WHERE "agentId" = $1`,
                [agentId, RESULT_DEADLINE_S + RESULT_MARGIN_S],
              );
              expect(rows[0]?.stale).toBe(true);
            },
            { timeout: 45_000, interval: 250 },
          );
          const [job] = await world.jobs();
          if (!job) throw new Error("No Job");
          const before = await loaded.app.request(
            `${ORIGIN}/v1/jobs/${job.id}`,
            {
              headers: {
                origin: ORIGIN,
                authorization: `Bearer ${person.key}`,
              },
            },
          );
          expect(
            ((await before.json()) as { data?: { status: string } }).data
              ?.status,
          ).toBe("failed");
          await holder.query("COMMIT");

          const answer = await hiring;
          expect(answer.status).toBe(201);
          expect(answer.data?.job.status).toBe("failed");
          expect(answer.data?.result).toBe(
            JSON.stringify({ kind: "timeout", httpStatus: 200 }),
          );
          // Both bounded writes ran out while History stayed locked: no
          // COMPLETED, and the stale rule keeps the Job FAILED.
          const [stored] = await world.jobs();
          expect(stored?.events.map((event) => event.status)).toEqual([
            "INITIATED",
          ]);
          expect(await world.debits()).toHaveLength(1);
        } finally {
          await holder.query("ROLLBACK");
          await holder.end();
        }
      }),
    CASE_TIMEOUT + 30_000,
  );

  it(
    "records FAILED timeout when the COMPLETED write runs past its bound before the deadline",
    () =>
      withWorld(async (world) => {
        const agentId = await world.agent();
        const person = await world.person("bounded terminal payer");
        const holder = new Client({
          connectionString: process.env.DATABASE_URL,
        });
        await holder.connect();
        try {
          let holderPid = 0;
          serveResource(
            outside.resource,
            () => demandOf(),
            () => new Response(ANSWER, { status: 200 }),
          );
          const paid = outside.resource.getMockImplementation();
          if (!paid) throw new Error("No resource stub");
          outside.resource.mockImplementation(
            async (url: string, init: { headers?: Record<string, string> }) => {
              if (init.headers?.["PAYMENT-SIGNATURE"]) {
                // A fresh Job: only the write's own bound can end the wait.
                await holder.query("BEGIN");
                await holder.query(
                  `SELECT h.id FROM ${HISTORY} h JOIN ${JOBS} j ON h."entityId" = j.id
                   WHERE h.kind = 'JOB' AND j."agentId" = $1 FOR UPDATE OF h`,
                  [agentId],
                );
                holderPid =
                  (
                    await holder.query<{ pid: number }>(
                      "SELECT pg_backend_pid() AS pid",
                    )
                  ).rows[0]?.pid ?? 0;
              }
              return paid(url, init);
            },
          );
          const hiring = post(agentsRoute(agentId), person.key, hire());
          await vi.waitFor(
            async () => {
              expect(holderPid).toBeGreaterThan(0);
              const [waiter] = await loaded.prisma.$queryRaw<
                { pid: number }[]
              >`SELECT pid FROM pg_stat_activity WHERE ${holderPid}::integer = ANY(pg_blocking_pids(pid))`;
              expect(waiter).toBeDefined();
            },
            { timeout: 20_000 },
          );
          // Past the bound, the FAILED write waits on the same row.
          await new Promise((resolve) =>
            setTimeout(resolve, TERMINAL_WRITE_BOUND_MS + 1_000),
          );
          await holder.query("COMMIT");

          const answer = await hiring;
          expect(answer.status).toBe(201);
          expect(answer.data?.job.status).toBe("failed");
          expect(answer.data?.result).toBe(
            JSON.stringify({ kind: "timeout", httpStatus: 200 }),
          );
          const [stored] = await world.jobs();
          expect(stored?.events.map((event) => event.status)).toEqual([
            "INITIATED",
            "FAILED",
          ]);
          expect(await world.debits()).toHaveLength(1);
        } finally {
          await holder.query("ROLLBACK");
          await holder.end();
        }
      }),
    CASE_TIMEOUT,
  );

  it(
    "answers FAILED timeout within two bounds when both terminal writes stay blocked",
    () =>
      withWorld(async (world) => {
        const agentId = await world.agent();
        const person = await world.person("double blocked terminal payer");
        const holder = new Client({
          connectionString: process.env.DATABASE_URL,
        });
        await holder.connect();
        try {
          let holderPid = 0;
          serveResource(
            outside.resource,
            () => demandOf(),
            () => new Response(ANSWER, { status: 200 }),
          );
          const paid = outside.resource.getMockImplementation();
          if (!paid) throw new Error("No resource stub");
          outside.resource.mockImplementation(
            async (url: string, init: { headers?: Record<string, string> }) => {
              if (init.headers?.["PAYMENT-SIGNATURE"]) {
                // Held until the request answers: both writes run past the bound.
                await holder.query("BEGIN");
                await holder.query(
                  `SELECT h.id FROM ${HISTORY} h JOIN ${JOBS} j ON h."entityId" = j.id
                   WHERE h.kind = 'JOB' AND j."agentId" = $1 FOR UPDATE OF h`,
                  [agentId],
                );
                holderPid =
                  (
                    await holder.query<{ pid: number }>(
                      "SELECT pg_backend_pid() AS pid",
                    )
                  ).rows[0]?.pid ?? 0;
              }
              return paid(url, init);
            },
          );
          const hiring = post(agentsRoute(agentId), person.key, hire());
          await vi.waitFor(
            async () => {
              expect(holderPid).toBeGreaterThan(0);
              const [waiter] = await loaded.prisma.$queryRaw<
                { pid: number }[]
              >`SELECT pid FROM pg_stat_activity WHERE ${holderPid}::integer = ANY(pg_blocking_pids(pid))`;
              expect(waiter).toBeDefined();
            },
            { timeout: 20_000, interval: 25 },
          );
          const blockedAt = Date.now();
          const answer = await hiring;
          expect(Date.now() - blockedAt).toBeLessThan(
            // Less than a third bound: 2.5 bounds in production, 2.67 here.
            2 * TERMINAL_WRITE_BOUND_MS + 2_000,
          );
          expect(answer.status).toBe(201);
          expect(answer.data?.job.status).toBe("failed");
          expect(answer.data?.result).toBe(
            JSON.stringify({ kind: "timeout", httpStatus: 200 }),
          );
          await holder.query("ROLLBACK");

          const [job] = await world.jobs();
          if (!job) throw new Error("No Job");
          expect(job.events.map((event) => event.status)).toEqual([
            "INITIATED",
          ]);
          expect(await world.debits()).toHaveLength(1);
          // Once stale, readers show the same FAILED the hire answered.
          await loaded.prisma.$executeRawUnsafe(
            `UPDATE ${JOBS} SET "createdAt" = (clock_timestamp() AT TIME ZONE 'UTC') - interval '301 seconds' WHERE id = $1`,
            job.id,
          );
          const read = await loaded.app.request(`${ORIGIN}/v1/jobs/${job.id}`, {
            headers: { origin: ORIGIN, authorization: `Bearer ${person.key}` },
          });
          expect(
            ((await read.json()) as { data?: { status: string } }).data?.status,
          ).toBe("failed");
        } finally {
          await holder.query("ROLLBACK");
          await holder.end();
        }
      }),
    CASE_TIMEOUT + 30_000,
  );

  it(
    "keeps one terminal event when a second writer queues behind the first",
    () =>
      withWorld(async (world) => {
        const agentId = await world.agent();
        const person = await world.person("overlapping terminal payer");
        const holder = new Client({
          connectionString: process.env.DATABASE_URL,
        });
        await holder.connect();
        const waiterOf = async (pid: number) => {
          let waiter = 0;
          await vi.waitFor(
            async () => {
              const [row] = await loaded.prisma.$queryRaw<{ pid: number }[]>`
                SELECT pid FROM pg_stat_activity WHERE ${pid}::integer = ANY(pg_blocking_pids(pid))`;
              expect(row).toBeDefined();
              waiter = row?.pid ?? 0;
            },
            { timeout: 5_000, interval: 25 },
          );
          return waiter;
        };
        let hiring: ReturnType<typeof post> | undefined;
        let racing: Promise<{ result: string | null } | null> | undefined;
        try {
          let holderPid = 0;
          serveResource(
            outside.resource,
            () => demandOf(),
            () => new Response(ANSWER, { status: 200 }),
          );
          const paid = outside.resource.getMockImplementation();
          if (!paid) throw new Error("No resource stub");
          outside.resource.mockImplementation(
            async (url: string, init: { headers?: Record<string, string> }) => {
              if (init.headers?.["PAYMENT-SIGNATURE"]) {
                // The first writer holds the Job row and waits on History.
                await holder.query("BEGIN");
                await holder.query(
                  `SELECT h.id FROM ${HISTORY} h JOIN ${JOBS} j ON h."entityId" = j.id
                   WHERE h.kind = 'JOB' AND j."agentId" = $1 FOR UPDATE OF h`,
                  [agentId],
                );
                holderPid =
                  (
                    await holder.query<{ pid: number }>(
                      "SELECT pg_backend_pid() AS pid",
                    )
                  ).rows[0]?.pid ?? 0;
              }
              return paid(url, init);
            },
          );
          hiring = post(agentsRoute(agentId), person.key, hire());
          await vi.waitFor(() => expect(holderPid).toBeGreaterThan(0), {
            timeout: 20_000,
          });
          const first = await waiterOf(holderPid);
          const [job] = await world.jobs();
          if (!job) throw new Error("No Job");
          const { createNetworkScope } = await import("@/lib/db/network-scope");
          const { recordReplay } = await import("@/services/x402-job.terminal");
          // The second writer queues on the Job row the first one holds.
          racing = recordReplay(
            createNetworkScope("mainnet"),
            job.id,
            agentId,
            {
              ok: true,
              httpStatus: 200,
              contentType: "application/json",
              body: '{"summary":"second writer"}',
              settlementTxHash: null,
            },
          );
          await waiterOf(first);
          await holder.query("COMMIT");

          const [answer, rival] = await Promise.all([hiring, racing]);
          expect(answer.data?.job.status).toBe("completed");
          expect(rival?.result).toBe(ANSWER);
          const [stored] = await world.jobs();
          expect(stored?.events.map((event) => event.status)).toEqual([
            "INITIATED",
            "COMPLETED",
          ]);
          expect(await world.debits()).toHaveLength(1);
        } finally {
          await holder.query("ROLLBACK");
          await holder.end();
          await Promise.allSettled([hiring, racing]);
        }
      }),
    CASE_TIMEOUT,
  );
});
