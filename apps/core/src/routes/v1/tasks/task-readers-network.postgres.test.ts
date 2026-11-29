import "@hono/zod-openapi";

import type { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { copyPostgresTestDatabase } from "@/test/postgres-database-copy";
import { onSplitLayout, testSchemaNames } from "@/test/split-layout";

const { pools, inputs } = vi.hoisted(() => ({
  pools: [] as Pool[],
  inputs: [] as unknown[][],
}));

vi.mock("@vercel/functions", async (load) => ({
  ...(await load<typeof import("@vercel/functions")>()),
  attachDatabasePool(pool: Pool) {
    pools.push(pool);
    pool.on("connect", (client) => {
      const query = client.query.bind(client) as (
        ...args: unknown[]
      ) => unknown;
      (client as { query: unknown }).query = (...args: unknown[]) => {
        const config = args[0] as { values?: unknown[] } | string;
        if (typeof config !== "string" && config.values)
          inputs.push(config.values);
        return query(...args);
      };
    });
  },
}));

const source =
  process.env.POSTGRES_TEST_TEMPLATE_URL ?? process.env.DATABASE_URL;
const enabled =
  process.env.RUN_DATABASE_INTEGRATION_TESTS === "true" &&
  source?.startsWith("postgres");

async function seed() {
  const { default: prisma } = await import("@/lib/db/prisma");
  const { createNetworkScope } = await import("@/lib/db/network-scope");
  const { createPersonalWorkspace } = await import(
    "@/helpers/personal-workspace"
  );
  const { withTaskEventTransactions } = await import(
    "@/helpers/task-event-transactions"
  );
  const { convertCreditsToCents: cents } = await import("@sokosumi/utils");
  const {
    createApiKey,
    createCoreApp,
    createCoworkerKey,
    createPasswordUser,
    createSokoBotKey,
    ORIGIN,
  } = await import("@/test-fixtures/core-session");

  if (onSplitLayout) {
    // Until 29-3b refuses split Preprod payments, only this private fixture
    // database can hold a Task event whose debit exists only on Preprod.
    const { DATABASE_SCHEMA_SHARED: schema } = testSchemaNames();
    await prisma.$executeRawUnsafe(
      `ALTER TABLE "${schema}"."taskEvent" DROP CONSTRAINT "taskEvent_transactionId_fkey"`,
    );
  }
  const owner = await createPasswordUser("Task reader");
  const creator = await createPasswordUser("Task creator");
  const workspace = await createPersonalWorkspace(owner.id);
  await prisma.user.update({
    where: { id: owner.id },
    data: { preprodEnabled: true },
  });
  const userKey = await createApiKey(owner.id);
  const preprodKey = onSplitLayout
    ? await createApiKey(owner.id, "soko_preprod_")
    : null;
  const coworker = await createCoworkerKey();
  const assignee = await prisma.coworker.findFirstOrThrow({
    where: { vendorId: coworker.vendorId },
  });
  await prisma.coworker.update({
    where: { id: assignee.id },
    data: { capabilities: ["tasks"], isWhitelisted: true },
  });
  const botKey = await createSokoBotKey(owner.id);
  const bot = await prisma.sokoBot.findFirstOrThrow({
    where: { userId: owner.id },
  });
  const mainnet = createNetworkScope("mainnet").networkDb;
  const preprod = onSplitLayout
    ? createNetworkScope("preprod").networkDb
    : null;

  for (const [id, assignment] of [
    ["reader-task", { assigneeId: assignee.id }],
    ["reader-bot-task", { assigneeSokoBotId: bot.id }],
    ["reader-private", { visibility: "PRIVATE" }],
    ["reader-archived", { archivedAt: new Date() }],
  ] as const) {
    await prisma.task.create({
      data: {
        id,
        ownerId: owner.id,
        creatorUserId: creator.id,
        workspaceId: workspace.id,
        name: id,
        status: "RUNNING",
        ...assignment,
      },
    });
  }
  await mainnet.transaction.createMany({
    data: [
      { id: "reader-equal", userId: owner.id, amount: -cents(5) },
      { id: "reader-legacy", userId: owner.id, amount: -cents(2) },
      { id: "", userId: owner.id, amount: 0n },
    ],
  });
  await preprod?.transaction.createMany({
    data: [
      { id: "reader-equal", userId: owner.id, amount: -cents(7) },
      { id: "reader-preprod", userId: owner.id, amount: -cents(11) },
    ],
  });
  for (const taskId of ["reader-task", "reader-bot-task"]) {
    await prisma.taskEvent.createMany({
      data: [
        {
          comment: "mainnet",
          network: "mainnet",
          cents: cents(5),
          transactionId: "reader-equal",
        },
        ...(onSplitLayout
          ? [
              {
                comment: "equal on Preprod",
                network: "preprod",
                cents: cents(7),
                transactionId: "reader-equal",
              },
              {
                comment: "Preprod only",
                network: "preprod",
                cents: cents(11),
                transactionId: "reader-preprod",
              },
              {
                comment: "equal without quote",
                network: "preprod",
                transactionId: "reader-equal",
              },
              {
                comment: "missing Mainnet",
                network: "mainnet",
                transactionId: "reader-missing",
              },
              {
                comment: "missing Preprod",
                network: "preprod",
                transactionId: "reader-missing",
              },
            ]
          : []),
        { comment: "legacy", transactionId: "reader-legacy" },
        { comment: "quote", cents: cents(13), transactionId: null },
        { comment: "plain" },
        { comment: "empty ID", transactionId: "" },
      ].map((event, i) => ({
        ...event,
        taskId,
        createdAt: new Date(Date.UTC(2026, 10, 29, 8, i)),
      })),
    });
  }
  for (const [db, id] of [
    [mainnet, "mainnet-job"],
    [preprod, "preprod-job"],
  ] as const) {
    if (!db) continue;
    await db.agent.create({
      data: {
        id,
        name: id,
        blockchainIdentifier: id,
        isShown: true,
        uptimeCount: 0,
        uptimeCheckCount: 0,
        lastUptimeCheck: new Date(),
        pricing: { create: { id, pricingType: "FREE" } },
      },
    });
    await db.job.create({
      data: {
        id,
        agentId: id,
        agentJobId: id,
        name: id,
        jobType: "FREE",
        taskId: "reader-task",
        workspaceId: workspace.id,
        ownerId: owner.id,
        events: { create: { status: "COMPLETED" } },
      },
    });
  }
  await prisma.publicShare.createMany({
    data: [
      { taskId: "reader-task", token: "public-reader" },
      { taskId: "reader-private", token: "private-reader" },
      { taskId: "reader-archived", token: "archived-reader" },
      { jobId: "mainnet-job", token: "public-job" },
    ],
  });
  await prisma.taskFile.createMany({
    data: [
      {
        taskId: "reader-task",
        id: "reader-file",
        name: "report.txt",
        fileUrl: "https://example.com/report.txt",
      },
      {
        taskId: "reader-task",
        id: "unavailable-file",
        name: "missing.txt",
        fileUrl: null,
      },
    ],
  });

  const app = createCoreApp();
  const request = (path: string, token?: string, network?: string) =>
    app.request(`${ORIGIN}/v1${path}`, {
      headers: {
        origin: ORIGIN,
        ...(token && { authorization: `Bearer ${token}` }),
        ...(network && { "X-Sokosumi-Network": network }),
      },
    });
  const detail = (network?: string) =>
    request(
      "/tasks/reader-task",
      network === "preprod" && preprodKey ? preprodKey : userKey,
      network,
    );
  const lists = (network?: string) =>
    Promise.all([
      request("/tasks/reader-task/events", coworker.token, network),
      request("/coworkers/me/events", coworker.token, network),
      request("/soko-bots/me/events", botKey, network),
    ]);
  const share = (network?: string) =>
    request("/share/public-reader", undefined, network);
  return {
    prisma,
    detail,
    lists,
    share,
    request,
    withTaskEventTransactions,
    cents,
  };
}

describe.runIf(enabled)("Task event readers", () => {
  let database: Awaited<ReturnType<typeof copyPostgresTestDatabase>>;
  let world: Awaited<ReturnType<typeof seed>>;
  beforeAll(async () => {
    if (!source)
      throw new Error("Task reader test requires a PostgreSQL template");
    database = await copyPostgresTestDatabase(source, "task_readers_test");
    vi.stubEnv("DATABASE_URL", database.url);
    vi.stubEnv("DATABASE_URL_UNPOOLED", database.url);
    vi.stubEnv("NETWORK_PREPROD_ENABLED", String(onSplitLayout));
    world = await seed();
  }, 60_000);

  afterAll(async () => {
    try {
      await Promise.all(pools.map((pool) => pool.end()));
      await database?.drop();
    } finally {
      vi.unstubAllEnvs();
    }
  }, 60_000);

  it("uses Mainnet's ledger total and the public share's historical fallback", async () => {
    for (const network of [undefined, "mainnet"]) {
      const detail = await world.detail(network);
      expect(detail.status).toBe(200);
      expect(await detail.json()).toMatchObject({
        data: { credits: 7, jobs: [{ id: "mainnet-job" }] },
      });
      inputs.length = 0;
      for (const list of await world.lists(network)) {
        expect(list.status).toBe(200);
        expect(await list.json()).toMatchObject({
          data: expect.arrayContaining([
            expect.objectContaining({ comment: "legacy", credits: null }),
            expect.objectContaining({ comment: "quote", credits: 13 }),
          ]),
        });
      }
      // Today's three batch reads still load the included debit relation.
      expect(
        inputs.filter(
          (binds) =>
            binds.includes("reader-equal") && binds.includes("reader-legacy"),
        ),
      ).toHaveLength(onSplitLayout ? 0 : 3);
    }
    if (onSplitLayout) {
      const detail = await world.detail("preprod");
      expect(detail.status).toBe(200);
      expect(await detail.json()).toMatchObject({
        data: { credits: 7, jobs: [{ id: "preprod-job" }] },
      });
    }
    for (const network of [undefined, "mainnet", "preprod"]) {
      inputs.length = 0;
      const share = await world.share(network);
      expect(share.status).toBe(200);
      const events = [
        { comment: "mainnet", credits: 5 },
        ...(onSplitLayout
          ? [
              { comment: "equal on Preprod", credits: 7 },
              { comment: "Preprod only", credits: 11 },
              { comment: "equal without quote", credits: null },
              { comment: "missing Mainnet", credits: null },
              { comment: "missing Preprod", credits: null },
            ]
          : []),
        { comment: "legacy", credits: 2 },
        { comment: "quote", credits: 13 },
        { comment: "plain", credits: null },
        { comment: "empty ID", credits: null },
      ];
      expect(await share.json()).toMatchObject({
        data: {
          task: {
            events,
            jobs: [
              {
                id: "mainnet-job",
                shareToken: "public-job",
                status: "completed",
              },
            ],
            files: [
              { id: "reader-file", fileUrl: "https://example.com/report.txt" },
            ],
          },
        },
      });
      // The one array bind carries precisely the public reader's fallback IDs.
      expect(inputs.filter((binds) => binds.some(Array.isArray))).toEqual(
        onSplitLayout ? [[["reader-missing", "reader-legacy", ""]]] : [],
      );
    }
    for (const token of [
      "private-reader",
      "archived-reader",
      "unknown-reader",
    ]) {
      expect((await world.request(`/share/${token}`)).status).toBe(404);
    }
  }, 20_000);

  it.runIf(onSplitLayout)(
    "keeps Mainnet readers available under a Preprod ledger lock",
    async () => {
      const { Client } = await import("pg");
      const client = new Client({ connectionString: database.url });
      await client.connect();
      const { DATABASE_SCHEMA_PREPROD: schema } = testSchemaNames();
      await client.query("BEGIN");
      await client.query(
        `LOCK TABLE "${schema}"."Transaction" IN ACCESS EXCLUSIVE MODE`,
      );
      const reads = Promise.all([
        world.detail("mainnet"),
        world.lists("mainnet"),
        world.share("mainnet"),
      ]).then(([detail, lists, share]) => [detail, ...lists, share]);
      const aborted = AbortSignal.timeout(4500);
      const timeout = new Promise<never>((_resolve, reject) => {
        aborted.addEventListener(
          "abort",
          () => reject(new Error("A reader waited for the Preprod ledger")),
          { once: true },
        );
      });
      try {
        expect(
          (await Promise.race([reads, timeout])).map(({ status }) => status),
        ).toEqual([200, 200, 200, 200, 200]);
      } finally {
        await client.end();
        await reads;
      }
    },
    15_000,
  );

  it.runIf(onSplitLayout)(
    "never assigns either Network's debit to a Preprod event",
    async () => {
      const events = await world.prisma.taskEvent.findMany({
        where: { taskId: "reader-task" },
        orderBy: { createdAt: "asc" },
        select: { comment: true, network: true, transactionId: true },
      });
      expect(
        (await world.withTaskEventTransactions(world.prisma, events)).map(
          ({ comment, transaction }) => [comment, transaction?.amount ?? null],
        ),
      ).toEqual([
        ["mainnet", -world.cents(5)],
        ["equal on Preprod", null],
        ["Preprod only", null],
        ["equal without quote", null],
        ["missing Mainnet", null],
        ["missing Preprod", null],
        ["legacy", -world.cents(2)],
        ["quote", null],
        ["plain", null],
        ["empty ID", 0n],
      ]);
    },
  );
});
