/**
 * `idempotencyKey` on a Coworker's Task event, through Core's `/v1` with real
 * Coworker keys on a real PostgreSQL: a repeat answers with the first event and
 * debits nothing, also at the same time as the first.
 * RUN_DATABASE_INTEGRATION_TESTS=true DATABASE_URL=… [DATABASE_SCHEMA_*=… SPLIT_LAYOUT_RUN=must-pass] pnpm --filter core test src/routes/v1/tasks/[id]/events/post-idempotency.postgres.test.ts
 */
// First: schemas built before this module loads have no `.openapi`, and the
// `/v1` router needs it on the ones `@sokosumi/utils` exports.
import "@hono/zod-openapi";

import type { TaskStatus } from "@sokosumi/database";
import { convertCreditsToCents } from "@sokosumi/utils";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

// Before any import reads the environment: a Mainnet deployment.
vi.hoisted(() => vi.stubEnv("NETWORK", "Mainnet"));
const lookups = vi.hoisted(() => ({
  /** How many of the next key lookups miss an event that is there. */
  missed: 0,
}));
vi.mock("@/services/task-event-idempotency.service", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("@/services/task-event-idempotency.service")
    >();
  return {
    ...actual,
    findRepeatedTaskEvent: (async (...args) =>
      lookups.missed > 0 && lookups.missed--
        ? null
        : actual.findRepeatedTaskEvent(
            ...args,
          )) satisfies typeof actual.findRepeatedTaskEvent,
  };
});
// The flow publishes over Ably; the test env has no real key.
vi.mock("@/lib/ably/client", async () =>
  (await import("@/test/ably-client")).fakeAblyClientModule(),
);
vi.mock("@/helpers/calendar-invalidation", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/helpers/calendar-invalidation")>()),
  deliverCalendarInvalidationsNow: vi.fn(),
}));
vi.mock("@/helpers/task-notifications", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/helpers/task-notifications")>()),
  notifyTaskParticipantsAdded: vi.fn(),
  notifyTaskStatusEvent: vi.fn(),
}));

import { createPersonalWorkspace } from "@/helpers/personal-workspace";
import { notifyTaskStatusEvent } from "@/helpers/task-notifications";
import { createNetworkScope } from "@/lib/db/network-scope";
import prisma from "@/lib/db/prisma";
import {
  createApiKey,
  createCoreApp,
  createCoworkerKey,
  createPasswordUser,
  ORIGIN,
} from "@/test-fixtures/core-session";

const enabled =
  process.env.RUN_DATABASE_INTEGRATION_TESTS === "true" &&
  Boolean(process.env.DATABASE_URL?.startsWith("postgres"));
const TIMEOUT = 60_000;
const KEY = "step-1";
const cents = convertCreditsToCents;
const mainnet = () => createNetworkScope("mainnet").networkDb;

const userIds: string[] = [];
const workspaceIds: string[] = [];
const vendorIds: string[] = [];
let app: ReturnType<typeof createCoreApp>;
let coworker: Worker;
let other: Worker;

interface Worker {
  id: string;
  token: string;
}

async function worker(): Promise<Worker> {
  const key = await createCoworkerKey();
  vendorIds.push(key.vendorId);
  const { id } = await prisma.coworker.findFirstOrThrow({
    where: { vendorId: key.vendorId },
  });
  await prisma.coworker.update({
    where: { id },
    data: { capabilities: ["tasks"], isWhitelisted: true },
  });
  return { id, token: key.token };
}

/** An owner with `balance` credits. */
async function owner(balance = 100) {
  const user = await createPasswordUser("Event key fixture");
  userIds.push(user.id);
  const workspace = await createPersonalWorkspace(user.id);
  workspaceIds.push(workspace.id);
  await mainnet().creditBucket.deleteMany({ where: { userId: user.id } });
  await mainnet().transaction.deleteMany({ where: { userId: user.id } });
  await grant(user.id, balance);
  return { userId: user.id, workspaceId: workspace.id };
}
type Owner = Awaited<ReturnType<typeof owner>>;

const grant = (userId: string, credits: number) =>
  mainnet().transaction.create({
    data: {
      amount: cents(credits),
      userId,
      sourceCreditBucket: { create: { amount: cents(credits), userId } },
    },
  });

async function task(payer: Owner, status: TaskStatus = "RUNNING") {
  const { id } = await prisma.task.create({
    data: {
      ownerId: payer.userId,
      creatorUserId: payer.userId,
      workspaceId: payer.workspaceId,
      assigneeId: coworker.id,
      name: "Event key fixture",
      status,
    },
  });
  return id;
}

async function post(
  taskId: string,
  body: object,
  token = coworker.token,
  headers: Record<string, string> = {},
) {
  const response = await app.request(`${ORIGIN}/v1/tasks/${taskId}/events`, {
    method: "POST",
    headers: {
      origin: ORIGIN,
      "content-type": "application/json",
      authorization: `Bearer ${token}`,
      ...headers,
    },
    body: JSON.stringify(body),
  });
  const json = (await response.json()) as {
    message?: string;
    kind?: string;
    data?: { id: string; transactionId: string | null; credits: number | null };
  };
  // `meta` holds the time of the answer.
  return { status: response.status, ...json, meta: undefined };
}

const events = (taskId: string) =>
  prisma.taskEvent.findMany({
    where: { taskId },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
  });

async function debits(payer: Owner) {
  const rows = await mainnet().transaction.findMany({
    where: { userId: payer.userId, amount: { lt: 0 } },
    select: { amount: true },
  });
  return rows.map(({ amount }) => -amount);
}

describe.skipIf(!enabled)("Task event idempotencyKey (PostgreSQL)", () => {
  beforeAll(async () => {
    app = createCoreApp();
    coworker = await worker();
    other = await worker();
  }, TIMEOUT);

  afterAll(async () => {
    const billed = { userId: { in: userIds } };
    await prisma.task.deleteMany({
      where: { workspaceId: { in: workspaceIds } },
    });
    await mainnet().creditConsumption.deleteMany({
      where: { transaction: billed },
    });
    await mainnet().creditBucket.deleteMany({ where: billed });
    await mainnet().transaction.deleteMany({ where: billed });
    await prisma.workspace.deleteMany({ where: { id: { in: workspaceIds } } });
    await prisma.subscription.deleteMany({
      where: { referenceId: { in: userIds } },
    });
    await prisma.user.deleteMany({ where: { id: { in: userIds } } });
    await prisma.coworker.deleteMany({
      where: { vendorId: { in: vendorIds } },
    });
    await prisma.vendor.deleteMany({ where: { id: { in: vendorIds } } });
  }, TIMEOUT);

  it(
    "debits a repeated charge once and answers with the first event",
    async () => {
      const payer = await owner();
      const id = await task(payer);
      const body = { credits: 6, comment: "Step 1", idempotencyKey: KEY };

      const first = await post(id, body);
      const repeat = await post(id, body);

      expect(first.status).toBe(201);
      expect(first.data?.transactionId).toEqual(expect.any(String));
      expect(repeat).toEqual(first);
      expect(await debits(payer)).toEqual([cents(6)]);
      expect(await events(id)).toHaveLength(1);
    },
    TIMEOUT,
  );

  it(
    "debits once when the same request arrives several times at once",
    async () => {
      // Enough for one charge only: a repeat that lost the race must neither
      // debit nor pause the Task for a short balance.
      const payer = await owner(6);
      const id = await task(payer);
      const body = { credits: 6, idempotencyKey: KEY };

      const answers = await Promise.all(
        Array.from({ length: 4 }, () => post(id, body)),
      );

      expect(answers.map(({ status }) => status)).toEqual([201, 201, 201, 201]);
      expect(new Set(answers.map(({ data }) => data?.id)).size).toBe(1);
      expect(await debits(payer)).toEqual([cents(6)]);
      expect(await events(id)).toHaveLength(1);
      expect(
        (await prisma.task.findUniqueOrThrow({ where: { id } })).status,
      ).toBe("RUNNING");
    },
    TIMEOUT,
  );

  // Which error a concurrent repeat gets depends on the indexes its reads used:
  // a serialization failure, which is retried, or the key's unique violation.
  it.each([
    { sent: "the same request", change: {}, status: 201 },
    { sent: "a changed request", change: { credits: 7 }, status: 409 },
  ])(
    "answers $sent with $status when only the unique index stops it",
    async ({ change, status }) => {
      const payer = await owner();
      const id = await task(payer);
      const body = { credits: 6, idempotencyKey: KEY };
      const first = await post(id, body);

      // The one before the transaction and the one inside it.
      lookups.missed = 2;
      const repeat = await post(id, { ...body, ...change });

      expect(repeat.status).toBe(status);
      if (status === 201) expect(repeat).toEqual(first);
      expect(await debits(payer)).toEqual([cents(6)]);
      expect(await events(id)).toHaveLength(1);
    },
    TIMEOUT,
  );

  it(
    "writes one event for concurrent repeats that charge nothing",
    async () => {
      const id = await task(await owner());
      const body = { comment: "Working on it", idempotencyKey: KEY };
      const answers = await Promise.all(
        Array.from({ length: 4 }, () => post(id, body)),
      );
      expect(answers.map(({ status }) => status)).toEqual([201, 201, 201, 201]);
      expect(await events(id)).toHaveLength(1);
    },
    TIMEOUT,
  );

  it(
    "debits every charge without a key and with different keys",
    async () => {
      const payer = await owner();
      const id = await task(payer);
      for (const key of [
        {},
        {},
        { idempotencyKey: "a" },
        { idempotencyKey: "b" },
      ])
        expect((await post(id, { credits: 6, ...key })).status).toBe(201);
      expect(await debits(payer)).toEqual(Array(4).fill(cents(6)));
    },
    TIMEOUT,
  );

  it(
    "keeps a key to its Task and its Coworker",
    async () => {
      const payer = await owner();
      const tasks = [await task(payer), await task(payer)];
      const body = { credits: 6, idempotencyKey: KEY };
      for (const id of tasks) expect((await post(id, body)).status).toBe(201);
      await prisma.task.update({
        where: { id: tasks[0] },
        data: { assigneeId: other.id },
      });
      expect((await post(tasks[0], body, other.token)).status).toBe(201);
      expect(await debits(payer)).toEqual(Array(3).fill(cents(6)));
      expect((await events(tasks[0])).map((e) => e.coworkerId)).toEqual([
        coworker.id,
        other.id,
      ]);

      // The first Coworker lost the Task, and still learns that it charged.
      expect((await post(tasks[0], body)).status).toBe(201);
      expect((await post(tasks[0], { credits: 6 })).status).toBe(403);
      expect(await debits(payer)).toHaveLength(3);
    },
    TIMEOUT,
  );

  it(
    "refuses a key that was used for another request",
    async () => {
      const payer = await owner();
      const id = await task(payer);
      const body = { credits: 6, comment: "Step 1", idempotencyKey: KEY };
      expect((await post(id, body)).status).toBe(201);

      for (const change of [
        { credits: 7 },
        { comment: "Step 2" },
        { status: "COMPLETED" },
      ])
        expect(await post(id, { ...body, ...change })).toMatchObject({
          status: 409,
          message: "Idempotency key already used with different parameters",
        });
      expect(
        (
          await post(id, body, coworker.token, {
            "X-Sokosumi-Network": "preprod",
          })
        ).status,
      ).toBe(409);
      expect(await debits(payer)).toEqual([cents(6)]);
      expect(await events(id)).toHaveLength(1);
    },
    TIMEOUT,
  );

  it(
    "answers a repeated completion with the first event and notifies once",
    async () => {
      const payer = await owner();
      const id = await task(payer);
      const body = { status: "COMPLETED", credits: 6, idempotencyKey: KEY };
      const first = await post(id, body);
      expect(await post(id, body)).toEqual(first);
      expect(first.status).toBe(201);
      expect(await debits(payer)).toEqual([cents(6)]);
      expect(
        vi
          .mocked(notifyTaskStatusEvent)
          .mock.calls.filter(([taskId]) => taskId === id),
      ).toHaveLength(1);
    },
    TIMEOUT,
  );

  it(
    "leaves the key free when a short balance refused the charge",
    async () => {
      const payer = await owner(1);
      const id = await task(payer);
      const body = { credits: 6, idempotencyKey: KEY };
      for (let attempt = 0; attempt < 2; attempt += 1)
        expect(await post(id, body)).toMatchObject({ status: 422 });
      expect(await debits(payer)).toEqual([]);

      await grant(payer.userId, 10);
      const paid = await post(id, body);
      expect(paid.status).toBe(201);
      expect(await post(id, body)).toEqual(paid);
      expect((await debits(payer)).reduce((a, b) => a + b, 0n)).toBe(cents(6));
    },
    TIMEOUT,
  );

  it(
    "refuses a key from a person, who has no key scope",
    async () => {
      const payer = await owner();
      const id = await task(payer);
      const token = await createApiKey(payer.userId);
      expect(
        await post(id, { comment: "Hi", idempotencyKey: KEY }, token),
      ).toMatchObject({ status: 422 });
      expect(await events(id)).toEqual([]);
    },
    TIMEOUT,
  );

  it("refuses a padded key", async () => {
    const id = await task(await owner());
    expect(
      (await post(id, { comment: "Hi", idempotencyKey: `${KEY} ` })).status,
    ).toBe(422);
  });
});
