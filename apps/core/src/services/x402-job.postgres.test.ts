/**
 * The x402 Job hire (`POST /v1/agents/{id}/x402-jobs` and
 * `POST /v1/tasks/{id}/x402-jobs`) on a real PostgreSQL, over HTTP with real
 * keys. Only the payment node (`payX402`) and the resource's HTTP
 * (`ssrfSafeFetch`) are stubbed; the node's answer carries a real EIP-3009
 * signature, which Core verifies.
 *
 * Run: RUN_DATABASE_INTEGRATION_TESTS=true DATABASE_URL=postgresql://… pnpm --filter core exec vitest run src/services/x402-job.postgres.test.ts
 *
 * Today's layout only: like the Task x402 payment, the hire reads the Agent
 * through the shared client until ticket 29, so the split layout refuses it.
 */
// First: schemas built before this module loads have no `.openapi`.
import "@hono/zod-openapi";

import { randomUUID } from "node:crypto";
import {
  CoworkerGrantStatus,
  CoworkerSpendPolicy,
  TaskSpendApprovalStatus,
  TaskStatus,
  VendorTrustTier,
} from "@sokosumi/database";
import { err } from "neverthrow";
import type { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import {
  ANSWER,
  accepted,
  CASE_TIMEOUT,
  CREDIT,
  createHarness,
  demandOf,
  type Loaded,
  load,
  OTHER_PAY_TO,
  SETUP_TIMEOUT,
  serveResource,
  signed,
} from "@/test-fixtures/x402-job-world";

const pools = vi.hoisted(() => [] as Pool[]);
const background = vi.hoisted(() => [] as Promise<unknown>[]);
const outside = vi.hoisted(() => ({
  payX402: vi.fn(),
  resource: vi.fn(),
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
vi.mock("@/helpers/notification-publish-queue", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/helpers/notification-publish-queue")
  >()),
  scheduleNotificationPublish: vi.fn(),
}));
vi.mock("@/helpers/notification-email-dispatch", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/helpers/notification-email-dispatch")
  >()),
  dispatchNotificationEmail: vi.fn(async () => undefined),
}));
vi.mock("@/clients/masumi", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/clients/masumi")>()),
  masumiClients: () => ({ payment: { payX402: outside.payX402 } }),
}));
vi.mock("@sokosumi/net", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@sokosumi/net")>()),
  ssrfSafeFetch: outside.resource,
}));

const enabled =
  process.env.RUN_DATABASE_INTEGRATION_TESTS === "true" &&
  process.env.DATABASE_URL?.startsWith("postgres");

afterAll(async () => {
  vi.unstubAllEnvs();
  await Promise.all(pools.map((pool) => pool.end()));
});

describe.runIf(enabled)("x402 Job hire (PostgreSQL)", () => {
  let loaded: Loaded;
  beforeAll(async () => {
    loaded = await load();
  }, SETUP_TIMEOUT);

  const { withWorld, post, hire } = createHarness(
    () => loaded,
    outside,
    background,
  );

  it(
    "hires for each payer, stores the answer, debits once, and repeats without a second debit",
    () =>
      withWorld(async (world) => {
        const agentId = await world.agent();
        const paidHeaders = serveResource(outside.resource, () => demandOf());
        const person = await world.person("personal payer");
        const org = await world.organization("organization payer");
        const taskOwner = await world.person("task owner");
        const task = await world.task(taskOwner);

        const personal = hire();
        const first = await post(
          `/agents/${agentId}/x402-jobs`,
          person.key,
          personal,
        );
        expect(first.status).toBe(201);
        expect(first.data).toMatchObject({
          job: { status: "completed", result: ANSWER },
          quotedCredits: 2,
          chargedCredits: 2,
          httpStatus: 200,
          result: ANSWER,
        });

        const again = await post(
          `/agents/${agentId}/x402-jobs`,
          person.key,
          personal,
        );
        expect(again.status).toBe(200);
        expect(again.data).toMatchObject({
          job: { id: first.data?.job.id },
          quotedCredits: 2,
          chargedCredits: 2,
          httpStatus: null,
          result: ANSWER,
        });

        const byOrg = await post(
          `/agents/${agentId}/x402-jobs`,
          org.key,
          hire(),
          { "X-Organization-Slug": org.slug },
        );
        expect(byOrg.status).toBe(201);
        expect(byOrg.data?.job.status).toBe("completed");

        const byTask = await post(
          `/tasks/${task.taskId}/x402-jobs`,
          task.token,
          {
            ...hire(),
            agentId,
          },
        );
        expect(byTask.status).toBe(201);
        expect(byTask.data?.job.status).toBe("completed");

        expect(outside.payX402).toHaveBeenCalledTimes(3);
        expect(paidHeaders).toHaveLength(3);
        const debits = await world.debits();
        expect(debits).toEqual([
          { amount: -2n * CREDIT, userId: person.userId, organizationId: null },
          {
            amount: -2n * CREDIT,
            userId: expect.any(String),
            organizationId: org.organizationId,
          },
          {
            amount: -2n * CREDIT,
            userId: taskOwner.userId,
            organizationId: null,
          },
        ]);
        const jobs = await world.jobs();
        expect(jobs.map((job) => job.jobType)).toEqual([
          "X402",
          "X402",
          "X402",
        ]);
        const stored = JSON.stringify(jobs);
        // The signed header is never stored.
        for (const header of paidHeaders) {
          expect(stored).not.toContain(header);
          expect(JSON.stringify([first, again, byOrg, byTask])).not.toContain(
            header,
          );
        }
        const initiated = jobs
          .find((job) => job.id === first.data?.job.id)
          ?.events.find((event) => event.status === "INITIATED");
        expect(initiated).toBeDefined();
      }),
    CASE_TIMEOUT,
  );

  it(
    "refuses a 402 that drifts from the registered source: no debit, no sign",
    () =>
      withWorld(async (world) => {
        const agentId = await world.agent();
        serveResource(outside.resource, () => demandOf(accepted(OTHER_PAY_TO)));
        const person = await world.person("drift payer");
        const answer = await post(
          `/agents/${agentId}/x402-jobs`,
          person.key,
          hire(),
        );
        expect(answer.status).toBe(422);
        expect(outside.payX402).not.toHaveBeenCalled();
        expect(await world.debits()).toEqual([]);
        expect(await world.jobs()).toEqual([]);
      }),
    CASE_TIMEOUT,
  );

  it(
    "pays the registered entry of a 402 that offers other recipients on the same pair, and forwards it alone",
    () =>
      withWorld(async (world) => {
        // Shaped like Exa's live 402: Base USDC to two payTos, the unregistered
        // one first.
        const agentId = await world.agent();
        serveResource(outside.resource, () => ({
          ...demandOf(),
          accepts: [accepted(OTHER_PAY_TO, 1_000_000_000n), accepted()],
        }));
        const person = await world.person("multi-entry payer");
        const answer = await post(
          `/agents/${agentId}/x402-jobs`,
          person.key,
          hire(),
        );
        expect(answer.status).toBe(201);
        expect(outside.payX402).toHaveBeenCalledTimes(1);
        expect(
          outside.payX402.mock.calls[0]?.[0].paymentRequired.accepts,
        ).toEqual([accepted()]);
        expect(await world.debits()).toEqual([
          { amount: -2n * CREDIT, userId: person.userId, organizationId: null },
        ]);
      }),
    CASE_TIMEOUT,
  );

  it(
    "pays an agent-wide source for a resource on its discovery origin, nowhere else",
    () =>
      withWorld(async (world) => {
        const agentWide = await world.agent("FIXED", null);
        const pinned = await world.agent("FIXED");
        // The listing gate trims the stored URL; the hire must parse it alike.
        const padded = await world.agent(
          "FIXED",
          null,
          "\u00a0https://agent.example.com/.well-known/x402",
        );
        // No `resource` in the 402: only the source match can refuse below.
        serveResource(outside.resource, () => ({
          ...demandOf(),
          resource: undefined,
        }));
        const person = await world.person("discovery payer");

        const paid = await post(
          `/agents/${agentWide}/x402-jobs`,
          person.key,
          hire(),
        );
        expect(paid.status).toBe(201);
        expect(paid.data).toMatchObject({ chargedCredits: 2 });
        const paddedPaid = await post(
          `/agents/${padded}/x402-jobs`,
          person.key,
          hire(),
        );
        expect(paddedPaid.status).toBe(201);

        // Another origin, and an unpinned path on a pinned agent's origin.
        for (const [agentId, resource] of [
          [agentWide, "https://elsewhere.example.com/api/research"],
          [pinned, "https://agent.example.com/api/other"],
          [agentWide, "https://user:pass@agent.example.com/api/research"],
        ]) {
          const refused = await post(
            `/agents/${agentId}/x402-jobs`,
            person.key,
            hire({ resource }),
          );
          expect(refused.status).toBe(422);
        }
        expect(outside.resource).toHaveBeenCalledTimes(4);
        expect(await world.debits()).toHaveLength(2);
      }),
    CASE_TIMEOUT,
  );

  it(
    "charges nothing and creates no Job when the node refuses or its outcome is unknown",
    () =>
      withWorld(async (world) => {
        const agentId = await world.agent();
        serveResource(outside.resource, () => demandOf());
        const person = await world.person("node payer");
        outside.payX402.mockResolvedValueOnce(
          err({
            kind: "refused",
            status: 400,
            message: "fixture refusal",
            nodeMessage: "fixture refusal",
          }),
        );
        const refused = await post(
          `/agents/${agentId}/x402-jobs`,
          person.key,
          hire(),
        );
        expect(refused.status).toBe(502);
        expect(refused.kind).toBe("x402_pay_refused");

        outside.payX402.mockResolvedValueOnce(
          err({ kind: "ambiguous", message: "fixture lost answer" }),
        );
        const unknown = await post(
          `/agents/${agentId}/x402-jobs`,
          person.key,
          hire(),
        );
        expect(unknown.status).toBe(502);
        expect(unknown.kind).toBe("x402_pay_outcome_unknown");

        expect(await world.debits()).toEqual([]);
        expect(await world.jobs()).toEqual([]);
      }),
    CASE_TIMEOUT,
  );

  it(
    "keeps the debit and marks the Job FAILED when the paid call fails",
    () =>
      withWorld(async (world) => {
        const agentId = await world.agent();
        serveResource(
          outside.resource,
          () => demandOf(),
          () => new Response("upstream broke", { status: 500 }),
        );
        const person = await world.person("replay payer");
        const answer = await post(
          `/agents/${agentId}/x402-jobs`,
          person.key,
          hire(),
        );
        expect(answer.status).toBe(201);
        expect(answer.data?.job.status).toBe("failed");
        expect(await world.debits()).toHaveLength(1);
        const [job] = await world.jobs();
        expect(job?.events.at(-1)?.result).toBe(
          JSON.stringify({ kind: "replay_failed", httpStatus: 500 }),
        );
      }),
    CASE_TIMEOUT,
  );

  it(
    "debits once for the same key sent twice at the same time",
    () =>
      withWorld(async (world) => {
        const agentId = await world.agent();
        const paidHeaders = serveResource(outside.resource, () => demandOf());
        const person = await world.person("race payer");
        const body = hire();
        const answers = await Promise.all([
          post(`/agents/${agentId}/x402-jobs`, person.key, body),
          post(`/agents/${agentId}/x402-jobs`, person.key, body),
        ]);
        expect(answers.map((answer) => answer.status).sort()).toEqual([
          200, 201,
        ]);
        expect(answers[0]?.data?.job.id).toBe(answers[1]?.data?.job.id);
        expect(await world.debits()).toHaveLength(1);
        expect(await world.jobs()).toHaveLength(1);
        // Both requests can pass the key lookup and sign before either
        // debits, so the node may sign twice. Only the debit's winner
        // replays: the loser's signature never reaches the resource.
        expect(outside.payX402.mock.calls.length).toBeGreaterThanOrEqual(1);
        expect(outside.payX402.mock.calls.length).toBeLessThanOrEqual(2);
        expect(paidHeaders).toHaveLength(1);
      }),
    CASE_TIMEOUT,
  );

  it(
    "refuses a key that hired another agent, without a second debit",
    () =>
      withWorld(async (world) => {
        const first = await world.agent();
        const second = await world.agent();
        serveResource(outside.resource, () => demandOf());
        const person = await world.person("reused key payer");
        const body = hire();
        const hired = await post(
          `/agents/${first}/x402-jobs`,
          person.key,
          body,
        );
        expect(hired.status).toBe(201);
        const reused = await post(
          `/agents/${second}/x402-jobs`,
          person.key,
          body,
        );
        expect(reused.status).toBe(409);
        expect(reused.kind).toBe("x402_job_key_reused");
        expect(reused.data).toBeUndefined();
        expect(outside.payX402).toHaveBeenCalledOnce();
        expect(await world.debits()).toHaveLength(1);
        expect(await world.jobs()).toHaveLength(1);
      }),
    CASE_TIMEOUT,
  );

  it(
    "rolls the debit back when the Job cannot be stored",
    () =>
      withWorld(async (world) => {
        const agentId = await world.agent();
        const paidHeaders = serveResource(outside.resource, () => demandOf());
        const person = await world.person("rollback payer");
        // `x402AttemptId` is unique: the second hire's Job insert fails after
        // its debit, in the same transaction.
        const attemptId = `fixture-attempt-${randomUUID()}`;
        outside.payX402.mockImplementation(async (request: unknown) =>
          (await signed(request)).map((answer) => ({ ...answer, attemptId })),
        );
        const route = `/agents/${agentId}/x402-jobs`;
        expect((await post(route, person.key, hire())).status).toBe(201);
        const failed = await post(route, person.key, hire());
        expect(failed.status).toBe(500);
        expect(outside.payX402).toHaveBeenCalledTimes(2);
        expect(await world.debits()).toHaveLength(1);
        expect(await world.jobs()).toHaveLength(1);
        // The unpaid hire's signature never reaches the resource.
        expect(paidHeaders).toHaveLength(1);
      }),
    CASE_TIMEOUT,
  );

  it(
    "answers 400 with nothing charged for dynamic pricing without maxCredits or above it",
    () =>
      withWorld(async (world) => {
        const agentId = await world.agent("DYNAMIC");
        serveResource(outside.resource, () => demandOf());
        const person = await world.person("dynamic payer");
        const missing = await post(
          `/agents/${agentId}/x402-jobs`,
          person.key,
          hire(),
        );
        expect(missing.status).toBe(400);
        expect(missing.message).toContain("maxCredits is required");
        // Priced first: the 400 names the price, and still charges nothing.
        expect(missing.kind).toBe("x402_max_credits_required");
        expect(missing.quotedCredits).toBe(2);

        const above = await post(
          `/agents/${agentId}/x402-jobs`,
          person.key,
          hire({ maxCredits: 1 }),
        );
        expect(above.status).toBe(400);
        expect(above.message).toContain("above the maxCredits of 1");

        expect(outside.payX402).not.toHaveBeenCalled();
        expect(await world.debits()).toEqual([]);
        expect(await world.jobs()).toEqual([]);
      }),
    CASE_TIMEOUT,
  );

  it(
    "refuses a coworker key on the agents route",
    () =>
      withWorld(async (world) => {
        const agentId = await world.agent();
        serveResource(outside.resource, () => demandOf());
        const owner = await world.person("coworker owner");
        const task = await world.task(owner);
        const answer = await post(
          `/agents/${agentId}/x402-jobs`,
          task.token,
          hire(),
        );
        expect(answer.status).toBe(403);
        expect(outside.resource).not.toHaveBeenCalled();
      }),
    CASE_TIMEOUT,
  );

  it(
    "enforces third-party Coworker Spend Guard before signing or fetching on the tasks route",
    () =>
      withWorld(async (world) => {
        const agentId = await world.agent();
        serveResource(outside.resource, () => demandOf());
        const owner = await world.person("third-party x402 owner");
        const task = await world.task(owner, {
          trustTier: VendorTrustTier.THIRD_PARTY,
        });

        // 1. Default APPROVE_EACH parks a PENDING approval BEFORE payX402 signs.
        const key1 = hire({ agentId });
        const unapproved = await post(
          `/tasks/${task.taskId}/x402-jobs`,
          task.token,
          key1,
        );
        expect(unapproved.status).toBe(403);
        expect(unapproved.kind).toBe("spend_approval_required");
        expect(outside.payX402).not.toHaveBeenCalled();
        expect(await world.debits()).toEqual([]);

        const parkedTask = await loaded.prisma.task.findUniqueOrThrow({
          where: { id: task.taskId },
          select: { status: true },
        });
        expect(parkedTask.status).toBe(TaskStatus.APPROVAL_REQUIRED);

        const approval = await loaded.prisma.taskSpendApproval.findFirstOrThrow(
          {
            where: { taskId: task.taskId },
          },
        );
        expect(approval.status).toBe(TaskSpendApprovalStatus.PENDING);

        // 2. Pausing the grant blocks BEFORE calling ssrfSafeFetch (0 outbound probes).
        outside.resource.mockClear();
        const grant = await loaded.prisma.coworkerGrant.create({
          data: {
            coworkerId: task.coworkerId,
            workspaceId: owner.workspaceId,
            status: CoworkerGrantStatus.GRANTED,
            scopes: ["tasks.collaborate", "credits.spend_agents"],
            spendPolicy: CoworkerSpendPolicy.APPROVE_EACH,
            pausedAt: new Date(),
            resolvedById: owner.userId,
            resolvedAt: new Date(),
          },
        });
        await loaded.prisma.task.update({
          where: { id: task.taskId },
          data: { status: TaskStatus.RUNNING },
        });
        const whilePaused = await post(
          `/tasks/${task.taskId}/x402-jobs`,
          task.token,
          hire({ agentId }),
        );
        expect(whilePaused.status).toBe(403);
        expect(whilePaused.kind).toBe("coworker_grant_paused");
        expect(outside.resource).not.toHaveBeenCalled();
        expect(outside.payX402).not.toHaveBeenCalled();

        // 3. Unpausing + approving the voucher allows the retry and stamps attribution.
        await loaded.prisma.coworkerGrant.update({
          where: { id: grant.id },
          data: { pausedAt: null },
        });
        await loaded.prisma.taskSpendApproval.update({
          where: { id: approval.id },
          data: {
            status: TaskSpendApprovalStatus.APPROVED,
            approvedById: owner.userId,
            approvedAt: new Date(),
            expiresAt: new Date(Date.now() + 3_600_000),
          },
        });
        const approved = await post(
          `/tasks/${task.taskId}/x402-jobs`,
          task.token,
          { ...key1, approvalId: approval.id },
        );
        expect(approved.status).toBe(201);
        expect(approved.data?.job.status).toBe("completed");
        expect(outside.payX402).toHaveBeenCalledTimes(1);

        const consumed =
          await loaded.prisma.taskSpendApproval.findUniqueOrThrow({
            where: { id: approval.id },
          });
        expect(consumed.status).toBe(TaskSpendApprovalStatus.CONSUMED);

        const debit = await loaded.mainnet().transaction.findFirstOrThrow({
          where: { userId: owner.userId, amount: { lt: 0n } },
          select: { coworkerId: true, workspaceId: true, taskId: true },
        });
        expect(debit).toEqual({
          coworkerId: task.coworkerId,
          workspaceId: owner.workspaceId,
          taskId: task.taskId,
        });
      }),
    CASE_TIMEOUT,
  );
});
