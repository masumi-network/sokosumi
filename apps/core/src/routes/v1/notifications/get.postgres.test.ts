/**
 * `GET /v1/notifications` names each row's Network on a real PostgreSQL, with
 * a real session: an old JOB row that ticket 07 tagged answers its Network,
 * and a row without one answers null.
 * RUN_DATABASE_INTEGRATION_TESTS=true DATABASE_URL=postgresql://… pnpm --filter core test src/routes/v1/notifications/get.postgres.test.ts
 */
// First: schemas built before this module loads have no `.openapi`, and the
// `/v1` router needs it on the ones `@sokosumi/utils` exports.
import "@hono/zod-openapi";

import { randomUUID } from "node:crypto";
import {
  AgentJobStatus,
  NotificationKind,
  TaskStatus,
} from "@sokosumi/database";
import {
  CHAT_MENTION_MESSAGE_KEY,
  JOB_INPUT_REQUIRED_MESSAGE_KEY,
  TASK_FOLLOW_UP_MESSAGE_KEY,
  TASK_INPUT_REQUIRED_MESSAGE_KEY,
} from "@sokosumi/utils";
import { Client, type Pool, type PoolClient } from "pg";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import {
  type SendEmailInput,
  sendEmail,
  sendEmails,
} from "@/clients/email.client";
import { getEnv } from "@/config/env";
import { dispatchNotificationEmail } from "@/helpers/notification-email-dispatch";
import { findNeedsActionNotificationIds } from "@/helpers/notification-feed";

import {
  createNotification,
  publishNotificationRow,
} from "@/helpers/notifications";
import { createPersonalWorkspace } from "@/helpers/personal-workspace";
import { ok } from "@/helpers/response";
import { publishNotificationEvent } from "@/lib/ably/publish";
import { createNetworkScope, type NetworkDb } from "@/lib/db/network-scope";
import prisma from "@/lib/db/prisma";
import { OpenAPIHonoWithAuth } from "@/lib/hono";
import { requireUserAuthContext } from "@/middleware/auth";
import { hasPreprodAccess, NETWORK_HEADER } from "@/middleware/network-scope";
import mountFollowUps from "@/routes/sync/notification-follow-ups/get";
import { expectCursorPageSql, recordCursorPage } from "@/test/cursor-page-sql";
import { recorded } from "@/test/recorded-sql";
import { onSplitLayout } from "@/test/split-layout";
import { drainWaitUntil } from "@/test/wait-until";
import {
  createCoreApp,
  createPasswordUser,
  ORIGIN,
  signIn,
} from "@/test-fixtures/core-session";

const {
  hasAppInFrontMock,
  stripeClientCreateUserCustomerMock,
  webhookServiceCallAccountCreatedMock,
  webhookServiceCallUserWebhookMock,
} = vi.hoisted(() => ({
  hasAppInFrontMock: vi.fn(),
  stripeClientCreateUserCustomerMock: vi.fn(),
  webhookServiceCallAccountCreatedMock: vi.fn(),
  webhookServiceCallUserWebhookMock: vi.fn(),
}));

const pushDevice = vi.hoisted(() => ({
  id: "notification-fixture-device",
  clientId: "",
  platform: "browser",
  formFactor: "desktop",
  push: { state: "Active" },
}));
vi.mock("@/lib/ably/client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/ably/client")>()),
  getPushAdminRestClient: () => ({
    request: async () => ({ success: true }),
    push: {
      admin: {
        deviceRegistrations: { get: async () => pushDevice },
        channelSubscriptions: {
          list: async ({ channel }: { channel: string }) => ({
            items: [{ channel, deviceId: pushDevice.id }],
            next: async () => null,
          }),
          save: async () => undefined,
          remove: async () => undefined,
        },
      },
    },
  }),
}));

const database = vi.hoisted(() => ({ pools: [] as Pool[], statements: 0 }));
vi.mock("@vercel/functions", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@vercel/functions")>();
  return {
    ...actual,
    waitUntil: vi.fn(),
    attachDatabasePool: (pool: Pool) => {
      database.pools.push(pool);
      pool.on("connect", (client: PoolClient) => {
        (client as { query: unknown }).query = (...args: unknown[]) => {
          database.statements++;
          return (
            Client.prototype.query as (...args: unknown[]) => unknown
          ).apply(client, args);
        };
      });
      actual.attachDatabasePool(pool);
    },
  };
});
vi.mock("@/lib/ably/publish", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/ably/publish")>()),
  publishNotificationEvent: vi.fn(),
}));

vi.mock("@/clients/email.client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/clients/email.client")>()),
  sendEmail: vi.fn(async () => ({ id: "fixture-event-email" })),
  sendEmails: vi.fn(async (inputs: SendEmailInput[]) =>
    inputs.map((_, index) => ({ id: `fixture-follow-up-${index}` })),
  ),
}));
vi.mock("@/lib/ably/channel-occupancy", () => ({
  hasAppInFront: hasAppInFrontMock,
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

const enabled =
  process.env.RUN_DATABASE_INTEGRATION_TESTS === "true" &&
  process.env.DATABASE_URL?.startsWith("postgres");

/** The setup signs in through Core's whole app, past CI's 10 s hook limit. */
const SETUP_TIMEOUT = 60_000;

beforeEach(() => {
  hasAppInFrontMock.mockResolvedValue(true);
  stripeClientCreateUserCustomerMock.mockResolvedValue({});
  webhookServiceCallAccountCreatedMock.mockResolvedValue(undefined);
  webhookServiceCallUserWebhookMock.mockResolvedValue(undefined);
});

describe.skipIf(!enabled)("GET /v1/notifications network", () => {
  let app: ReturnType<typeof createCoreApp>;
  let user: Awaited<ReturnType<typeof createPasswordUser>>;
  let cookie: string;
  let workspaceId: string;
  const jobId = randomUUID();
  const agentId = randomUUID();
  const pricingId = randomUUID();
  const mainnet = createNetworkScope("mainnet");
  let preprodDb: NetworkDb | undefined;
  let ownsSyncLock = false;
  const syncLockKey = "notification-follow-ups-sync";
  const at = new Date("2026-11-27T11:00:00.000Z");
  const jobRowId = randomUUID();
  const taskRowId = randomUUID();

  beforeAll(async () => {
    app = createCoreApp();
    mountFollowUps(app);
    user = await createPasswordUser("Notification network");
    workspaceId = (await createPersonalWorkspace(user.id)).id;
    cookie = await signIn(app, user.email);
    await seedJob(mainnet.networkDb);
  }, SETUP_TIMEOUT);

  beforeEach(async () => {
    getEnv().NETWORK_PREPROD_ENABLED = false;
    await prisma.user.update({
      where: { id: user.id },
      data: { preprodEnabled: false },
    });
    await prisma.notification.deleteMany({ where: { userId: user.id } });
    vi.clearAllMocks();
  });

  afterAll(async () => {
    for (const db of [mainnet.networkDb, preprodDb]) {
      if (!db) continue;
      await db.job.deleteMany({ where: { id: jobId } });
      await db.agent.deleteMany({ where: { id: agentId } });
      await db.agentPricing.deleteMany({ where: { id: pricingId } });
    }
    if (user?.id) {
      if (workspaceId) await prisma.task.deleteMany({ where: { workspaceId } });
      await prisma.subscription.deleteMany({ where: { referenceId: user.id } });
      await prisma.user.deleteMany({ where: { id: user.id } });
    }
    if (ownsSyncLock) {
      await prisma.lock.deleteMany({
        where: { key: syncLockKey, isLocked: false },
      });
    }
    await prisma.$disconnect();
    await Promise.all(database.pools.map((pool) => pool.end()));
  }, SETUP_TIMEOUT);

  async function seedJob(db: NetworkDb) {
    await db.agent.create({
      data: {
        id: agentId,
        blockchainIdentifier: agentId,
        name: "Notification fixture agent",
        lastUptimeCheck: at,
        uptimeCount: 0,
        uptimeCheckCount: 0,
        isShown: false,
        pricing: { create: { id: pricingId, pricingType: "FREE" } },
      },
    });
    await db.job.create({
      data: {
        id: jobId,
        ownerId: user.id,
        workspaceId,
        agentId,
        agentJobId: jobId,
        jobType: "FREE",
        events: { create: { status: AgentJobStatus.AWAITING_INPUT } },
      },
    });
  }

  function request(
    path: string,
    method = "GET",
    input?: object,
    network?: "mainnet" | "preprod",
    extraHeaders?: Record<string, string>,
  ) {
    return app.request(`${ORIGIN}/v1/notifications${path}`, {
      method,
      headers: {
        origin: ORIGIN,
        cookie,
        "content-type": "application/json",
        ...(network && { [NETWORK_HEADER]: network }),
        ...extraHeaders,
      },
      ...(input && { body: JSON.stringify(input) }),
    });
  }

  async function data<T>(response: Response): Promise<T> {
    expect(response.status).toBe(200);
    return ((await response.json()) as { data: T }).data;
  }

  it("answers the Network of a tagged JOB row and null for a row without", async () => {
    await prisma.notification.createMany({
      data: [
        {
          id: jobRowId,
          userId: user.id,
          kind: NotificationKind.JOB,
          referenceId: randomUUID(),
          eventId: "event-job",
          messageKey: "Notifications.Job.completed",
          messageParams: "{}",
          network: "mainnet",
        },
        {
          id: taskRowId,
          userId: user.id,
          kind: NotificationKind.TASK,
          referenceId: randomUUID(),
          eventId: "event-task",
          messageKey: "Notifications.Task.completed",
          messageParams: "{}",
        },
      ],
    });
    const response = await app.request(`${ORIGIN}/v1/notifications`, {
      headers: { origin: ORIGIN, cookie },
    });

    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      data: { id: string; network: unknown }[];
    };
    expect(
      Object.fromEntries(body.data.map((item) => [item.id, item.network])),
    ).toEqual({ [jobRowId]: "mainnet", [taskRowId]: null });
  });

  it("filters Needs Action before limiting the page", async () => {
    await prisma.notification.createMany({
      data: [
        {
          id: jobRowId,
          userId: user.id,
          kind: NotificationKind.JOB,
          referenceId: jobId,
          eventId: "job-action",
          messageKey: JOB_INPUT_REQUIRED_MESSAGE_KEY,
          messageParams: "{}",
          createdAt: at,
        },
        {
          id: taskRowId,
          userId: user.id,
          kind: NotificationKind.TASK,
          referenceId: "inactive-task",
          eventId: "task-update",
          messageKey: "Notifications.Task.completed",
          messageParams: "{}",
          createdAt: new Date(at.getTime() + 1),
        },
      ],
    });
    await request("?needsAction=true&limit=1");
    const { body, statements } = await recordCursorPage(() =>
      request("?needsAction=true&limit=1"),
    );
    expect(body).toMatchObject({
      data: [{ id: jobRowId, network: null }],
      meta: {
        pagination: { cursor: null, limit: 1, total: 1, nextCursor: null },
      },
    });
    expectCursorPageSql(statements, "notification", 14);
    expect(statements.map(({ text }) => text)).toContain(
      "SET TRANSACTION ISOLATION LEVEL REPEATABLE READ",
    );
  });

  it("keeps the untagged create and duplicate on the same row and statement budget", async () => {
    const input = {
      userId: user.id,
      kind: NotificationKind.TASK,
      referenceId: randomUUID(),
      eventId: "dedupe-event",
      messageKey: "Notifications.Task.completed",
      messageParams: { taskName: "Original" },
    };
    const delivery = { inApp: false, osBanner: false, email: false };
    const before = database.statements;
    const original = await createNotification(input, prisma, delivery);
    const afterCreate = database.statements;
    const duplicate = await createNotification(
      { ...input, messageParams: { taskName: "Changed" } },
      prisma,
      delivery,
    );
    expect(original.created).toBe(true);
    expect(duplicate).toEqual({
      notification: original.notification,
      created: false,
    });
    expect({
      create: afterCreate - before,
      duplicate: database.statements - afterCreate,
    }).toMatchSnapshot();
    await prisma.notification.delete({
      where: { id: original.notification.id },
    });
  });

  it("keeps the caller's transaction usable after a duplicate", async () => {
    const input = {
      userId: user.id,
      kind: NotificationKind.TASK,
      referenceId: randomUUID(),
      eventId: "dedupe-in-transaction",
      messageKey: "Notifications.Task.completed",
      messageParams: {},
    };
    const delivery = { inApp: false, osBanner: false, email: false };
    const original = await createNotification(input, prisma, delivery);
    const later = await prisma.$transaction(async (tx) => {
      expect(await createNotification(input, tx, delivery)).toEqual({
        notification: original.notification,
        created: false,
      });
      return createNotification(
        { ...input, eventId: "after-duplicate" },
        tx,
        delivery,
      );
    });
    expect(later.created).toBe(true);
    await prisma.notification.deleteMany({
      where: { id: { in: [original.notification.id, later.notification.id] } },
    });
  });

  // Snapshot recorded on origin/main at 9a7b4787f. Both runs use the same
  // requests, fixture data and counter attached to Core's pg pool.
  it(
    "preserves Mainnet bodies and statement counts for untagged rows",
    async () => {
      const job = {
        id: jobRowId,
        userId: user.id,
        kind: NotificationKind.JOB,
        referenceId: jobId,
        eventId: "job-event",
        messageKey: JOB_INPUT_REQUIRED_MESSAGE_KEY,
        messageParams: "{}",
        createdAt: at,
      };
      const taskReferenceId = "untagged-task";
      const task = {
        ...job,
        id: taskRowId,
        kind: NotificationKind.TASK,
        referenceId: taskReferenceId,
        eventId: "task-event",
        messageKey: "Notifications.Task.completed",
        createdAt: new Date(at.getTime() + 1),
      };
      await prisma.notification.createMany({ data: [job, task] });

      async function call(path: string, method = "GET", input?: object) {
        const before = database.statements;
        const response = await request(path, method, input);
        expect(await drainWaitUntil()).toEqual([]);
        expect(response.status).toBe(200);
        const statements = database.statements - before;
        const body = (await response.json()) as {
          meta: Record<string, unknown>;
        };
        delete body.meta.timestamp;
        delete body.meta.requestId;
        const normalized = JSON.stringify(body)
          .replaceAll(user.id, "fixture-user")
          .replaceAll(jobRowId, "job-notification")
          .replaceAll(taskRowId, "task-notification")
          .replaceAll(jobId, "fixture-job")
          .replace(/"readAt":"[^"]+"/g, '"readAt":"set"');
        return { statements, body: JSON.parse(normalized) as unknown };
      }

      await call(""); // Warm the session reader before counting.
      expect((await call("?limit=1")).body).toMatchObject({
        data: [{ id: "task-notification" }],
        meta: {
          pagination: {
            cursor: null,
            limit: 1,
            total: 2,
            nextCursor: "task-notification",
          },
        },
      });
      expect({
        list: await call(""),
        paged: await call(`?limit=1&cursor=${taskRowId}`),
        needsAction: await call("?needsAction=true"),
        counts: await call("/counts"),
        readJob: await call("/read", "PATCH", {
          kind: "JOB",
          referenceId: jobId,
        }),
        readTask: await call("/read", "PATCH", {
          kind: "TASK",
          referenceId: taskReferenceId,
        }),
        unreadById: await call(`/${jobRowId}/unread`, "PATCH"),
        readById: await call(`/${jobRowId}/read`, "PATCH"),
        unreadAgain: await call(`/${jobRowId}/unread`, "PATCH"),
        readByIds: await call("/read", "PATCH", { ids: [jobRowId] }),
        unreadForReadAll: await call(`/${taskRowId}/unread`, "PATCH"),
        readAll: await call("/read-all", "PATCH"),
      }).toMatchSnapshot();
    },
    SETUP_TIMEOUT,
  );

  it("preserves Mainnet push-device bodies and statement counts", async () => {
    pushDevice.clientId = `${user.id}:browser`;

    async function call(path: string, method = "GET", input?: object) {
      const before = database.statements;
      const response = await request(path, method, input);
      expect(await drainWaitUntil()).toEqual([]);
      const body = (await response.json()) as {
        data: { id?: string; revision?: number };
        meta: Record<string, unknown>;
      };
      expect(response.status).toBe(200);
      delete body.meta.timestamp;
      delete body.meta.requestId;
      return { statements: database.statements - before, body };
    }

    const devicePath = `/push-devices/${pushDevice.id}`;
    const list = await call("/push-devices");
    const activation = await call("/push-devices/activations", "POST", {
      deviceId: pushDevice.id,
      readerInitiated: true,
    });
    const { id: consentId, revision } = activation.body.data;
    const subscription = await call(`${devicePath}/subscription`, "PUT", {
      consentId,
      revision,
    });
    const browser = await call(`${devicePath}/browser`, "PATCH", {
      browser: "Chrome",
      operatingSystem: "macOS",
    });
    const revoke = await call(devicePath, "DELETE");
    expect({
      list,
      activation: {
        ...activation,
        body: {
          ...activation.body,
          data: { ...activation.body.data, id: "fixture-consent" },
        },
      },
      subscription,
      browser,
      revoke,
    }).toMatchSnapshot();
  });

  it("dedupes tagged writes only within their Network", async () => {
    const input = {
      userId: user.id,
      kind: NotificationKind.JOB,
      referenceId: jobId,
      eventId: "tagged-dedupe",
      messageKey: JOB_INPUT_REQUIRED_MESSAGE_KEY,
      messageParams: {},
    };
    const delivery = { inApp: false, osBanner: false, email: false };
    const first = await createNotification(
      { ...input, network: "mainnet" },
      prisma,
      delivery,
    );
    expect(first.created).toBe(true);
    expect(first.notification.network).toBe("mainnet");
    const duplicate = await createNotification(
      { ...input, network: "mainnet" },
      prisma,
      delivery,
    );
    expect(duplicate).toEqual({
      notification: first.notification,
      created: false,
    });

    const other = () =>
      createNotification({ ...input, network: "preprod" }, prisma, delivery);
    if (onSplitLayout) {
      const preprod = await other();
      expect(preprod.created).toBe(true);
      expect(preprod.notification.network).toBe("preprod");
      expect(await other()).toEqual({
        notification: preprod.notification,
        created: false,
      });
      expect(preprod.notification.id).not.toBe(first.notification.id);
      const untagged = await createNotification(input, prisma, delivery);
      expect(untagged.created).toBe(true);
      expect(await createNotification(input, prisma, delivery)).toEqual({
        notification: untagged.notification,
        created: false,
      });
      expect(
        await createNotification(
          { ...input, network: "mainnet" },
          prisma,
          delivery,
        ),
      ).toEqual({
        notification: first.notification,
        created: false,
      });
    } else {
      await expect(other()).rejects.toMatchObject({ code: "P2002" });
      expect(
        await prisma.notification.count({ where: { userId: user.id } }),
      ).toBe(1);
    }
  });

  it("reads JOB references by header and keeps TASK reads shared", async () => {
    const mainnetId = randomUUID();
    const untaggedId = randomUUID();
    const preprodId = randomUUID();
    const taskId = randomUUID();
    await prisma.notification.createMany({
      data: [
        { id: mainnetId, network: "mainnet", kind: NotificationKind.JOB },
        { id: untaggedId, network: null, kind: NotificationKind.JOB },
        { id: preprodId, network: "preprod", kind: NotificationKind.JOB },
        { id: taskId, network: null, kind: NotificationKind.TASK },
      ].map((row) => ({
        ...row,
        userId: user.id,
        referenceId: jobId,
        eventId: row.id,
        messageKey: "Notification fixture",
        messageParams: "{}",
      })),
    });

    // On the split layout the reader still has no Preprod access. The header
    // works for the shared write even when the request's Network scope refuses.
    getEnv().NETWORK_PREPROD_ENABLED = onSplitLayout;
    const job = { kind: "JOB", referenceId: jobId };
    const readIds = async () =>
      (
        await prisma.notification.findMany({
          where: { userId: user.id, isRead: true },
          select: { id: true },
        })
      )
        .map((row) => row.id)
        .sort();

    expect(await data(await request("/read", "PATCH", job))).toEqual({
      count: 2,
    });
    expect(await readIds()).toEqual([mainnetId, untaggedId].sort());

    await prisma.notification.updateMany({
      where: { userId: user.id },
      data: { isRead: false, readAt: null },
    });
    expect(await data(await request("/read", "PATCH", job, "preprod"))).toEqual(
      {
        count: 0,
      },
    );
    expect(await readIds()).toEqual([]);
    expect(
      await data(
        await request("/read", "PATCH", { ...job, kind: "TASK" }, "preprod"),
      ),
    ).toEqual({ count: 1 });
    expect(await readIds()).toEqual([taskId]);

    await prisma.user.update({
      where: { id: user.id },
      data: { preprodEnabled: true },
    });
    expect(await data(await request("/read", "PATCH", job, "preprod"))).toEqual(
      {
        count: onSplitLayout ? 1 : 0,
      },
    );
    expect(await readIds()).toEqual(
      (onSplitLayout ? [taskId, preprodId] : [taskId]).sort(),
    );
  });

  async function ensurePreprodJob(): Promise<NetworkDb> {
    if (!preprodDb) {
      preprodDb = createNetworkScope("preprod").networkDb;
      await seedJob(preprodDb);
    } else {
      await preprodDb.jobEvent.updateMany({
        where: { jobId },
        data: { status: AgentJobStatus.AWAITING_INPUT },
      });
    }
    return preprodDb;
  }

  it.runIf(onSplitLayout)(
    "looks up the same Job id in both Networks independently",
    async () => {
      getEnv().NETWORK_PREPROD_ENABLED = true;
      const activePreprodDb = await ensurePreprodJob();
      const mainnetId = randomUUID();
      const preprodId = randomUUID();
      await prisma.notification.createMany({
        data: [
          { id: mainnetId, network: "mainnet" },
          { id: preprodId, network: "preprod" },
        ].map((row) => ({
          ...row,
          kind: NotificationKind.JOB,
          userId: user.id,
          referenceId: jobId,
          eventId: "same-event",
          messageKey: JOB_INPUT_REQUIRED_MESSAGE_KEY,
          messageParams: "{}",
        })),
      });

      async function assertNeedsAction(ids: string[]) {
        const rows = await data<{ id: string }[]>(
          await request("?needsAction=true"),
        );
        expect(rows.map((row) => row.id).sort()).toEqual(ids.sort());
        const counts = await data<{ needsAction: number }>(
          await request("/counts"),
        );
        expect(counts.needsAction).toBe(ids.length);
      }

      await assertNeedsAction([mainnetId]);
      await prisma.user.update({
        where: { id: user.id },
        data: { preprodEnabled: true },
      });
      await assertNeedsAction([mainnetId, preprodId]);
      await activePreprodDb.jobEvent.updateMany({
        where: { jobId },
        data: { status: AgentJobStatus.COMPLETED },
      });
      await assertNeedsAction([mainnetId]);
    },
  );

  it("hides a tagged row with Preprod off and never delivers its email", async () => {
    const task = await prisma.task.create({
      data: {
        ownerId: user.id,
        creatorUserId: user.id,
        workspaceId,
        name: "Notification fixture task",
        status: TaskStatus.INPUT_REQUIRED,
      },
    });
    const createdAt = new Date(Date.now() - 25 * 60 * 60 * 1000);
    const row = await prisma.notification.create({
      data: {
        userId: user.id,
        kind: NotificationKind.TASK,
        network: "preprod",
        referenceId: task.id,
        eventId: "preprod-ask",
        messageKey: TASK_INPUT_REQUIRED_MESSAGE_KEY,
        messageParams: JSON.stringify({
          coworkerName: "Ada",
          taskName: task.name,
        }),
        createdAt,
      },
    });

    expect(await data(await request(""))).toEqual([]);
    expect(await data(await request("?needsAction=true"))).toEqual([]);
    expect(await data(await request("/counts"))).toEqual({
      unread: 0,
      needsAction: 0,
      mentions: 0,
    });
    // The counts and list also apply the feed filter. Call the lookup itself
    // to prove it did not return a candidate that the feed would hide anyway.
    await expect(findNeedsActionNotificationIds(user.id)).resolves.toEqual([]);
    await expect(
      publishNotificationRow(row, { inApp: true, osBanner: true, email: true }),
    ).resolves.toBe(false);
    expect(publishNotificationEvent).not.toHaveBeenCalled();
    await dispatchNotificationEmail(row);
    expect(sendEmail).not.toHaveBeenCalled();

    // The exact same source sends a reminder when tagged Mainnet, so the
    // Preprod assertion exercises an eligible source and the real sync route.
    ownsSyncLock = !(await prisma.lock.findUnique({
      where: { key: syncLockKey },
      select: { id: true },
    }));
    async function runSync() {
      const response = await app.request(`${ORIGIN}/notification-follow-ups`, {
        headers: { authorization: `Bearer ${getEnv().CRON_SECRET}` },
      });
      expect(response.status).toBe(200);
      expect(await drainWaitUntil()).toEqual([]);
    }
    await runSync();
    expect(sendEmails).not.toHaveBeenCalled();
    if (onSplitLayout) {
      getEnv().NETWORK_PREPROD_ENABLED = true;
      await dispatchNotificationEmail(row);
      await runSync();
      expect(sendEmail).not.toHaveBeenCalled();
      expect(sendEmails).not.toHaveBeenCalled();
    }
    expect(
      await prisma.notification.count({
        where: { userId: user.id, messageKey: TASK_FOLLOW_UP_MESSAGE_KEY },
      }),
    ).toBe(0);

    await prisma.notification.update({
      where: { id: row.id },
      data: { network: "mainnet" },
    });
    await runSync();
    expect(sendEmails).toHaveBeenCalledOnce();
    expect(
      await prisma.notification.count({
        where: { userId: user.id, messageKey: TASK_FOLLOW_UP_MESSAGE_KEY },
      }),
    ).toBe(1);
  });

  it("suppresses event emails only for an earlier unread email on the same Network", async () => {
    const base = {
      userId: user.id,
      kind: NotificationKind.TASK,
      referenceId: randomUUID(),
      messageKey: "Notifications.Task.completed",
      messageParams: JSON.stringify({
        coworkerName: "Ada",
        taskName: "Fixture task",
      }),
    };
    await prisma.notification.create({
      data: {
        ...base,
        eventId: "previous",
        network: "preprod",
        emailId: "previous-preprod-email",
      },
    });
    const main = await prisma.notification.create({
      data: { ...base, eventId: "main", network: "mainnet" },
    });
    await dispatchNotificationEmail(main);
    expect(sendEmail).toHaveBeenCalledOnce();
    expect(sendEmail).toHaveBeenCalledWith(
      expect.objectContaining({
        scheduledAt: expect.any(String),
        to: user.email,
      }),
    );
    const duplicate = await prisma.notification.create({
      data: { ...base, eventId: "next", network: "mainnet" },
    });
    await dispatchNotificationEmail(duplicate);
    expect(sendEmail).toHaveBeenCalledOnce();
  });

  it("returns Mainnet rows only and leaves Preprod rows untouched while Preprod is off", async () => {
    await prisma.user.update({
      where: { id: user.id },
      data: { preprodEnabled: true },
    });
    const mainnetJobRowId = randomUUID();
    const mainnetMentionId = randomUUID();
    const preprodUnreadId = randomUUID();
    const preprodReadId = randomUUID();
    await prisma.notification.createMany({
      data: [
        {
          id: mainnetJobRowId,
          userId: user.id,
          kind: NotificationKind.JOB,
          network: "mainnet",
          referenceId: jobId,
          eventId: "off-main-job",
          messageKey: JOB_INPUT_REQUIRED_MESSAGE_KEY,
          messageParams: "{}",
          createdAt: at,
        },
        {
          id: mainnetMentionId,
          userId: user.id,
          kind: NotificationKind.CHAT,
          network: null,
          referenceId: randomUUID(),
          eventId: "off-main-mention",
          messageKey: CHAT_MENTION_MESSAGE_KEY,
          messageParams: "{}",
          createdAt: new Date(at.getTime() + 1),
        },
        {
          id: preprodUnreadId,
          userId: user.id,
          kind: NotificationKind.JOB,
          network: "preprod",
          referenceId: jobId,
          eventId: "off-preprod-unread",
          messageKey: JOB_INPUT_REQUIRED_MESSAGE_KEY,
          messageParams: "{}",
          createdAt: new Date(at.getTime() + 2),
        },
        {
          id: preprodReadId,
          userId: user.id,
          kind: NotificationKind.JOB,
          network: "preprod",
          referenceId: jobId,
          eventId: "off-preprod-read",
          messageKey: "Notifications.Job.completed",
          messageParams: "{}",
          isRead: true,
          readAt: at,
          createdAt: new Date(at.getTime() + 3),
        },
      ],
    });

    const listResponse = await request("");
    expect(listResponse.status).toBe(200);
    expect(listResponse.headers.get("set-cookie")).toBeNull();
    expect(listResponse.headers.get(NETWORK_HEADER)).toBeNull();
    const body = (await listResponse.json()) as {
      data: { id: string }[];
      meta: { pagination: { total: number } };
    };
    expect(body.data.map((item) => item.id).sort()).toEqual(
      [mainnetJobRowId, mainnetMentionId].sort(),
    );
    expect(body.meta.pagination.total).toBe(2);

    expect(await data(await request("/counts"))).toEqual({
      unread: 2,
      needsAction: 1,
      mentions: 1,
    });
    expect((await request(`/${preprodUnreadId}/read`, "PATCH")).status).toBe(
      404,
    );
    expect((await request(`/${preprodReadId}/unread`, "PATCH")).status).toBe(
      404,
    );
    expect(
      await data(await request("/read", "PATCH", { ids: [preprodUnreadId] })),
    ).toEqual({ count: 0 });
    expect(await data(await request("/read-all", "PATCH"))).toEqual({
      count: 2,
    });
    const preprodStates = await prisma.notification.findMany({
      where: { id: { in: [preprodUnreadId, preprodReadId] } },
      select: { id: true, isRead: true },
    });
    expect(
      Object.fromEntries(preprodStates.map((row) => [row.id, row.isRead])),
    ).toEqual({
      [preprodUnreadId]: false,
      [preprodReadId]: true,
    });
  });

  describe.runIf(onSplitLayout)("active Workspace Preprod visibility", () => {
    let entitledOrg: { id: string; slug: string };
    let plainOrg: { id: string; slug: string };
    let otherUser: Awaited<ReturnType<typeof createPasswordUser>>;

    beforeAll(async () => {
      const previousPreprod = getEnv().NETWORK_PREPROD_ENABLED;
      getEnv().NETWORK_PREPROD_ENABLED = true;
      try {
        await ensurePreprodJob();
      } finally {
        getEnv().NETWORK_PREPROD_ENABLED = previousPreprod;
      }
      const suffix = randomUUID();
      [entitledOrg, plainOrg] = await Promise.all([
        prisma.organization.create({
          data: {
            name: "Entitled Notification Org",
            slug: `notif-entitled-${suffix}`,
            preprodEnabled: true,
            members: { create: { userId: user.id, role: "member" } },
          },
          select: { id: true, slug: true },
        }),
        prisma.organization.create({
          data: {
            name: "Plain Notification Org",
            slug: `notif-plain-${suffix}`,
            preprodEnabled: false,
            members: { create: { userId: user.id, role: "member" } },
          },
          select: { id: true, slug: true },
        }),
      ]);
      otherUser = await createPasswordUser("Notification peer");
    }, SETUP_TIMEOUT);

    beforeEach(async () => {
      await ensurePreprodJob();
      await prisma.notification.deleteMany({ where: { userId: otherUser.id } });
    });

    afterAll(async () => {
      if (otherUser?.id) {
        await prisma.notification.deleteMany({
          where: { userId: otherUser.id },
        });
        await prisma.subscription.deleteMany({
          where: { referenceId: otherUser.id },
        });
        await prisma.user.deleteMany({ where: { id: otherUser.id } });
      }
      await prisma.organization.deleteMany({
        where: {
          id: {
            in: [entitledOrg?.id, plainOrg?.id].filter((id): id is string =>
              Boolean(id),
            ),
          },
        },
      });
    }, SETUP_TIMEOUT);

    async function seedMixedNotifications() {
      const ids = {
        mainnetJob: randomUUID(),
        mainnetMention: randomUUID(),
        preprodJob: randomUUID(),
        preprodMention: randomUUID(),
        preprodRead: randomUUID(),
      };
      await prisma.notification.createMany({
        data: [
          {
            id: ids.mainnetJob,
            userId: user.id,
            kind: NotificationKind.JOB,
            network: "mainnet",
            referenceId: jobId,
            eventId: "mix-main-job",
            messageKey: JOB_INPUT_REQUIRED_MESSAGE_KEY,
            messageParams: "{}",
            createdAt: at,
          },
          {
            id: ids.mainnetMention,
            userId: user.id,
            kind: NotificationKind.CHAT,
            network: null,
            referenceId: randomUUID(),
            eventId: "mix-main-mention",
            messageKey: CHAT_MENTION_MESSAGE_KEY,
            messageParams: "{}",
            createdAt: new Date(at.getTime() + 1),
          },
          {
            id: ids.preprodJob,
            userId: user.id,
            kind: NotificationKind.JOB,
            network: "preprod",
            referenceId: jobId,
            eventId: "mix-preprod-job",
            messageKey: JOB_INPUT_REQUIRED_MESSAGE_KEY,
            messageParams: "{}",
            createdAt: new Date(at.getTime() + 2),
          },
          {
            id: ids.preprodMention,
            userId: user.id,
            kind: NotificationKind.CHAT,
            network: "preprod",
            referenceId: randomUUID(),
            eventId: "mix-preprod-mention",
            messageKey: CHAT_MENTION_MESSAGE_KEY,
            messageParams: "{}",
            createdAt: new Date(at.getTime() + 3),
          },
          {
            id: ids.preprodRead,
            userId: user.id,
            kind: NotificationKind.JOB,
            network: "preprod",
            referenceId: jobId,
            eventId: "mix-preprod-read",
            messageKey: "Notifications.Job.completed",
            messageParams: "{}",
            isRead: true,
            readAt: at,
            createdAt: new Date(at.getTime() + 4),
          },
        ],
      });
      return ids;
    }

    async function assertVisibleSurface(
      headers: Record<string, string> | undefined,
      expected: {
        list: string[];
        needsAction: string[];
        mentions: string[];
        counts: { unread: number; needsAction: number; mentions: number };
      },
    ) {
      const listResponse = await request(
        "",
        "GET",
        undefined,
        undefined,
        headers,
      );
      expect(listResponse.status).toBe(200);
      expect(listResponse.headers.get("set-cookie")).toBeNull();
      expect(listResponse.headers.get(NETWORK_HEADER)).toBeNull();
      const listBody = (await listResponse.json()) as {
        data: { id: string }[];
        meta: { pagination: { total: number } };
      };
      expect(listBody.data.map((row) => row.id).sort()).toEqual(
        [...expected.list].sort(),
      );
      expect(listBody.meta.pagination.total).toBe(expected.list.length);

      const needsActionRows = await data<{ id: string }[]>(
        await request(
          "?needsAction=true",
          "GET",
          undefined,
          undefined,
          headers,
        ),
      );
      expect(needsActionRows.map((row) => row.id).sort()).toEqual(
        [...expected.needsAction].sort(),
      );

      const mentionRows = await data<{ id: string }[]>(
        await request("?mentions=true", "GET", undefined, undefined, headers),
      );
      expect(mentionRows.map((row) => row.id).sort()).toEqual(
        [...expected.mentions].sort(),
      );

      const counts = await data<{
        unread: number;
        needsAction: number;
        mentions: number;
      }>(await request("/counts", "GET", undefined, undefined, headers));
      expect(counts).toEqual(expected.counts);
    }

    it("includes Mainnet and Preprod rows in the feed and counts when the caller has Preprod access in the active Workspace", async () => {
      getEnv().NETWORK_PREPROD_ENABLED = true;
      const ids = await seedMixedNotifications();
      const allVisible = {
        list: [
          ids.mainnetJob,
          ids.mainnetMention,
          ids.preprodJob,
          ids.preprodMention,
          ids.preprodRead,
        ],
        needsAction: [ids.mainnetJob, ids.preprodJob],
        mentions: [ids.mainnetMention, ids.preprodMention],
        counts: { unread: 4, needsAction: 2, mentions: 2 },
      };

      await prisma.user.update({
        where: { id: user.id },
        data: { preprodEnabled: true },
      });
      await assertVisibleSurface(undefined, allVisible);

      await prisma.user.update({
        where: { id: user.id },
        data: { preprodEnabled: false },
      });
      await assertVisibleSurface(
        { "x-organization-slug": entitledOrg.slug },
        allVisible,
      );

      const orgHeaders = { "x-organization-slug": entitledOrg.slug };
      expect(
        (
          await request(
            `/${ids.preprodJob}/read`,
            "PATCH",
            undefined,
            undefined,
            orgHeaders,
          )
        ).status,
      ).toBe(200);
      expect(
        (
          await request(
            `/${ids.preprodJob}/unread`,
            "PATCH",
            undefined,
            undefined,
            orgHeaders,
          )
        ).status,
      ).toBe(200);
    });

    it("returns Mainnet rows only when the caller lacks Preprod access in the active Workspace or while Preprod is off", async () => {
      getEnv().NETWORK_PREPROD_ENABLED = true;
      const ids = await seedMixedNotifications();
      const mainnetOnly = {
        list: [ids.mainnetJob, ids.mainnetMention],
        needsAction: [ids.mainnetJob],
        mentions: [ids.mainnetMention],
        counts: { unread: 2, needsAction: 1, mentions: 1 },
      };

      await assertVisibleSurface(undefined, mainnetOnly);
      expect((await request(`?cursor=${ids.preprodJob}`)).status).toBe(400);

      await prisma.user.update({
        where: { id: user.id },
        data: { preprodEnabled: true },
      });
      await assertVisibleSurface(
        { "x-organization-slug": plainOrg.slug },
        mainnetOnly,
      );
      expect(
        (
          await request(
            `?cursor=${ids.preprodJob}`,
            "GET",
            undefined,
            undefined,
            { "x-organization-slug": plainOrg.slug },
          )
        ).status,
      ).toBe(400);

      getEnv().NETWORK_PREPROD_ENABLED = false;
      await assertVisibleSurface(
        { "x-organization-slug": entitledOrg.slug },
        mainnetOnly,
      );
    });

    it("marks read and unread only for rows visible to the caller in the active Workspace", async () => {
      getEnv().NETWORK_PREPROD_ENABLED = true;
      const ids = await seedMixedNotifications();
      await prisma.user.update({
        where: { id: user.id },
        data: { preprodEnabled: true },
      });
      const unentitledOrgHeaders = { "x-organization-slug": plainOrg.slug };

      expect(
        (
          await request(
            `/${ids.preprodJob}/read`,
            "PATCH",
            undefined,
            undefined,
            unentitledOrgHeaders,
          )
        ).status,
      ).toBe(404);
      expect(
        (
          await request(
            `/${ids.preprodRead}/unread`,
            "PATCH",
            undefined,
            undefined,
            unentitledOrgHeaders,
          )
        ).status,
      ).toBe(404);
      expect(
        await data(
          await request(
            "/read",
            "PATCH",
            { ids: [ids.preprodJob, ids.preprodMention] },
            undefined,
            unentitledOrgHeaders,
          ),
        ),
      ).toEqual({ count: 0 });
      expect(
        await data(
          await request(
            "/read",
            "PATCH",
            { kind: "JOB", referenceId: jobId },
            "preprod",
            unentitledOrgHeaders,
          ),
        ),
      ).toEqual({ count: 0 });
      expect(
        await data(
          await request(
            "/read-all",
            "PATCH",
            undefined,
            undefined,
            unentitledOrgHeaders,
          ),
        ),
      ).toEqual({ count: 2 });

      const stored = await prisma.notification.findMany({
        where: {
          id: {
            in: [
              ids.mainnetJob,
              ids.mainnetMention,
              ids.preprodJob,
              ids.preprodMention,
              ids.preprodRead,
            ],
          },
        },
        select: { id: true, isRead: true },
      });
      expect(
        Object.fromEntries(stored.map((row) => [row.id, row.isRead])),
      ).toEqual({
        [ids.mainnetJob]: true,
        [ids.mainnetMention]: true,
        [ids.preprodJob]: false,
        [ids.preprodMention]: false,
        [ids.preprodRead]: true,
      });

      const peerPreprodUnreadId = randomUUID();
      const peerPreprodReadId = randomUUID();
      const peerMainnetId = randomUUID();
      await prisma.notification.createMany({
        data: [
          {
            id: peerPreprodUnreadId,
            userId: otherUser.id,
            kind: NotificationKind.JOB,
            network: "preprod",
            referenceId: jobId,
            eventId: "peer-single-preprod-unread",
            messageKey: JOB_INPUT_REQUIRED_MESSAGE_KEY,
            messageParams: "{}",
          },
          {
            id: peerPreprodReadId,
            userId: otherUser.id,
            kind: NotificationKind.JOB,
            network: "preprod",
            referenceId: jobId,
            eventId: "peer-single-preprod-read",
            messageKey: "Notifications.Job.completed",
            messageParams: "{}",
            isRead: true,
            readAt: at,
          },
          {
            id: peerMainnetId,
            userId: otherUser.id,
            kind: NotificationKind.JOB,
            network: "mainnet",
            referenceId: jobId,
            eventId: "peer-single-mainnet",
            messageKey: "Notifications.Job.completed",
            messageParams: "{}",
            isRead: true,
            readAt: at,
          },
        ],
      });
      const entitledOrgHeaders = { "x-organization-slug": entitledOrg.slug };
      expect(
        (
          await request(
            `/${peerPreprodUnreadId}/read`,
            "PATCH",
            undefined,
            undefined,
            entitledOrgHeaders,
          )
        ).status,
      ).toBe(404);
      expect(
        (
          await request(
            `/${peerPreprodReadId}/unread`,
            "PATCH",
            undefined,
            undefined,
            entitledOrgHeaders,
          )
        ).status,
      ).toBe(404);
      expect(
        (
          await request(
            `/${peerMainnetId}/read`,
            "PATCH",
            undefined,
            undefined,
            entitledOrgHeaders,
          )
        ).status,
      ).toBe(403);
      expect(
        (
          await request(
            `/${peerMainnetId}/unread`,
            "PATCH",
            undefined,
            undefined,
            entitledOrgHeaders,
          )
        ).status,
      ).toBe(403);
    });

    it("executes the same number of SQL statements for Mainnet notification requests with Preprod on as with Preprod off", async () => {
      const unreadJobRowId = randomUUID();
      const unreadTaskRowId = randomUUID();
      const readJobRowId = randomUUID();
      const taskReferenceId = `mainnet-parity-task-${randomUUID()}`;

      async function measurePass(
        preprodOn: boolean,
        headers?: Record<string, string>,
      ) {
        getEnv().NETWORK_PREPROD_ENABLED = false;
        await prisma.notification.deleteMany({ where: { userId: user.id } });
        await prisma.notification.createMany({
          data: [
            {
              id: unreadJobRowId,
              userId: user.id,
              kind: NotificationKind.JOB,
              network: "mainnet",
              referenceId: jobId,
              eventId: "stmt-unread-job",
              messageKey: JOB_INPUT_REQUIRED_MESSAGE_KEY,
              messageParams: "{}",
              createdAt: at,
            },
            {
              id: unreadTaskRowId,
              userId: user.id,
              kind: NotificationKind.TASK,
              network: null,
              referenceId: taskReferenceId,
              eventId: "stmt-unread-task",
              messageKey: "Notifications.Task.completed",
              messageParams: "{}",
              createdAt: new Date(at.getTime() + 1),
            },
            {
              id: readJobRowId,
              userId: user.id,
              kind: NotificationKind.JOB,
              network: "mainnet",
              referenceId: jobId,
              eventId: "stmt-read-job",
              messageKey: "Notifications.Job.completed",
              messageParams: "{}",
              isRead: true,
              readAt: at,
              createdAt: new Date(at.getTime() + 2),
            },
          ],
        });
        getEnv().NETWORK_PREPROD_ENABLED = preprodOn;

        async function countStatements(
          path: string,
          method = "GET",
          input?: object,
        ) {
          const recording = await recorded(async () => {
            const response = await request(
              path,
              method,
              input,
              undefined,
              headers,
            );
            expect(await drainWaitUntil()).toEqual([]);
            expect(response.status).toBe(200);
          });
          expect(recording.error).toBeUndefined();
          expect(recording.statements.length).toBeGreaterThan(0);
          return recording.statements.length;
        }

        return {
          list: await countStatements(""),
          needsAction: await countStatements("?needsAction=true"),
          counts: await countStatements("/counts"),
          unread: await countStatements(`/${readJobRowId}/unread`, "PATCH"),
          readByIds: await countStatements("/read", "PATCH", {
            ids: [unreadJobRowId],
          }),
          readTask: await countStatements("/read", "PATCH", {
            kind: "TASK",
            referenceId: taskReferenceId,
          }),
          readAll: await countStatements("/read-all", "PATCH"),
        };
      }

      expect((await request("")).status).toBe(200);

      for (const [userEnabled, headers] of [
        [false, undefined],
        [true, undefined],
        [true, { "x-organization-slug": plainOrg.slug }],
        [false, { "x-organization-slug": entitledOrg.slug }],
      ] as const) {
        await prisma.user.update({
          where: { id: user.id },
          data: { preprodEnabled: userEnabled },
        });
        const withPreprodOff = await measurePass(false, headers);
        const withPreprodOn = await measurePass(true, headers);
        expect(withPreprodOn).toEqual(withPreprodOff);
      }

      getEnv().NETWORK_PREPROD_ENABLED = true;
      const baseline = await recorded(async () => {
        expect((await request("")).status).toBe(200);
      });
      const withPersonalAccessRead = await recorded(async () => {
        await hasPreprodAccess({
          actor: "user",
          userId: user.id,
          organizationId: null,
          role: "user",
          authenticationMethod: "session",
        });
        expect((await request("")).status).toBe(200);
      });
      const withOrgAccessRead = await recorded(async () => {
        await hasPreprodAccess({
          actor: "user",
          userId: user.id,
          organizationId: plainOrg.id,
          role: "user",
          authenticationMethod: "session",
        });
        expect((await request("")).status).toBe(200);
      });
      expect(baseline.error).toBeUndefined();
      expect(withPersonalAccessRead.error).toBeUndefined();
      expect(withOrgAccessRead.error).toBeUndefined();
      expect(withPersonalAccessRead.statements.length).toBeGreaterThan(
        baseline.statements.length,
      );
      expect(withOrgAccessRead.statements.length).toBeGreaterThan(
        baseline.statements.length,
      );
    });

    it("reuses a request's Preprod scope only for that request's own authentication context", async () => {
      getEnv().NETWORK_PREPROD_ENABLED = true;
      await prisma.user.update({
        where: { id: user.id },
        data: { preprodEnabled: true },
      });

      const probe = new OpenAPIHonoWithAuth();
      probe.get("/probe", async (c) => {
        const ownWithContext = await recorded(() =>
          hasPreprodAccess(c.var.authContext, c),
        );
        const ownWithoutContext = await recorded(() =>
          hasPreprodAccess(c.var.authContext),
        );
        const foreignPeer = await hasPreprodAccess(
          {
            actor: "user",
            userId: otherUser.id,
            organizationId: null,
            role: "user",
            authenticationMethod: "session",
          },
          c,
        );
        const foreignWorkspace = await hasPreprodAccess(
          {
            ...requireUserAuthContext(c.var.authContext),
            organizationId: plainOrg.id,
          },
          c,
        );
        return ok(c, {
          shortcutSkipsRead:
            ownWithContext.error === undefined &&
            ownWithoutContext.error === undefined &&
            ownWithContext.statements.length <
              ownWithoutContext.statements.length,
          ownAccess: await hasPreprodAccess(c.var.authContext, c),
          foreignPeer,
          foreignWorkspace,
        });
      });

      const probeApp = createCoreApp();
      probeApp.route("/v1/preprod-context-probe", probe);
      const response = await probeApp.request(
        `${ORIGIN}/v1/preprod-context-probe/probe`,
        {
          headers: {
            origin: ORIGIN,
            cookie,
            [NETWORK_HEADER]: "preprod",
          },
        },
      );
      expect(await data(response)).toEqual({
        shortcutSkipsRead: true,
        ownAccess: true,
        foreignPeer: false,
        foreignWorkspace: false,
      });
    });

    it("selects Needs Action candidates for shared records from rows visible in the active Workspace", async () => {
      getEnv().NETWORK_PREPROD_ENABLED = true;
      await prisma.user.update({
        where: { id: user.id },
        data: { preprodEnabled: true },
      });

      const sharedTask = await prisma.task.create({
        data: {
          ownerId: user.id,
          creatorUserId: user.id,
          workspaceId,
          name: "Shared Needs Action fixture task",
          status: TaskStatus.INPUT_REQUIRED,
        },
      });
      try {
        const mainnetAskId = randomUUID();
        const preprodAskId = randomUUID();
        await prisma.notification.createMany({
          data: [
            {
              id: mainnetAskId,
              userId: user.id,
              kind: NotificationKind.TASK,
              network: "mainnet",
              referenceId: sharedTask.id,
              eventId: "shared-task-main-ask",
              messageKey: TASK_INPUT_REQUIRED_MESSAGE_KEY,
              messageParams: "{}",
              createdAt: at,
            },
            {
              id: preprodAskId,
              userId: user.id,
              kind: NotificationKind.TASK,
              network: "preprod",
              referenceId: sharedTask.id,
              eventId: "shared-task-preprod-ask",
              messageKey: TASK_INPUT_REQUIRED_MESSAGE_KEY,
              messageParams: "{}",
              createdAt: new Date(at.getTime() + 1),
            },
          ],
        });

        const plainOrgHeaders = { "x-organization-slug": plainOrg.slug };
        const plainNeedsAction = await data<{ id: string }[]>(
          await request(
            "?needsAction=true",
            "GET",
            undefined,
            undefined,
            plainOrgHeaders,
          ),
        );
        expect(plainNeedsAction.map((row) => row.id)).toEqual([mainnetAskId]);
        await expect(
          findNeedsActionNotificationIds(user.id, undefined, {
            authContext: {
              actor: "user",
              userId: user.id,
              organizationId: plainOrg.id,
              role: "user",
              authenticationMethod: "session",
            },
          }),
        ).resolves.toEqual([mainnetAskId]);

        const entitledOrgHeaders = { "x-organization-slug": entitledOrg.slug };
        const entitledNeedsAction = await data<{ id: string }[]>(
          await request(
            "?needsAction=true",
            "GET",
            undefined,
            undefined,
            entitledOrgHeaders,
          ),
        );
        expect(entitledNeedsAction.map((row) => row.id)).toEqual([
          preprodAskId,
        ]);
        await expect(
          findNeedsActionNotificationIds(user.id, undefined, {
            authContext: {
              actor: "user",
              userId: user.id,
              organizationId: entitledOrg.id,
              role: "user",
              authenticationMethod: "session",
            },
          }),
        ).resolves.toEqual([preprodAskId]);
      } finally {
        await prisma.task.deleteMany({ where: { id: sharedTask.id } });
      }
    });

    it("answers a Mainnet-only user identically with and without other users' Preprod rows present", async () => {
      getEnv().NETWORK_PREPROD_ENABLED = true;
      const mainnetJobRowId = randomUUID();
      const mainnetMentionId = randomUUID();
      await prisma.notification.createMany({
        data: [
          {
            id: mainnetJobRowId,
            userId: user.id,
            kind: NotificationKind.JOB,
            network: "mainnet",
            referenceId: jobId,
            eventId: "peer-main-job",
            messageKey: JOB_INPUT_REQUIRED_MESSAGE_KEY,
            messageParams: "{}",
            createdAt: at,
          },
          {
            id: mainnetMentionId,
            userId: user.id,
            kind: NotificationKind.CHAT,
            network: null,
            referenceId: randomUUID(),
            eventId: "peer-main-mention",
            messageKey: CHAT_MENTION_MESSAGE_KEY,
            messageParams: "{}",
            createdAt: new Date(at.getTime() + 1),
          },
        ],
      });

      async function captureSurface() {
        const paths = ["", "?needsAction=true", "?mentions=true", "/counts"];
        const results = [];
        for (const path of paths) {
          const response = await request(path);
          const body = (await response.json()) as {
            data: unknown;
            meta: Record<string, unknown>;
          };
          delete body.meta.timestamp;
          delete body.meta.requestId;
          const headerNames = [...response.headers.keys()]
            .filter((name) => name !== "date" && name !== "x-request-id")
            .sort();
          results.push({ status: response.status, headerNames, body });
        }
        return results;
      }

      const withoutPeerPreprod = await captureSurface();

      await prisma.notification.createMany({
        data: [
          {
            userId: otherUser.id,
            kind: NotificationKind.JOB,
            network: "preprod",
            referenceId: jobId,
            eventId: "peer-preprod-job",
            messageKey: JOB_INPUT_REQUIRED_MESSAGE_KEY,
            messageParams: "{}",
            createdAt: new Date(at.getTime() + 2),
          },
          {
            userId: otherUser.id,
            kind: NotificationKind.CHAT,
            network: "preprod",
            referenceId: randomUUID(),
            eventId: "peer-preprod-mention",
            messageKey: CHAT_MENTION_MESSAGE_KEY,
            messageParams: "{}",
            createdAt: new Date(at.getTime() + 3),
          },
        ],
      });

      const withPeerPreprod = await captureSurface();
      expect(withPeerPreprod).toEqual(withoutPeerPreprod);
    });
  });
});
