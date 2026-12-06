import "@hono/zod-openapi";

import { Client, type Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { expectCursorPageSql, recordCursorPage } from "@/test/cursor-page-sql";
import { copyHistoricalTaskEventDatabase } from "@/test/historical-task-event-database";
import { onSplitLayout, testSchemaNames } from "@/test/split-layout";

interface Statement {
  pid: number;
  text: string;
  values?: unknown[];
}

const { pools, statements } = vi.hoisted(() => ({
  pools: [] as Pool[],
  statements: [] as Statement[],
}));

vi.mock("@vercel/functions", async (load) => ({
  ...(await load<typeof import("@vercel/functions")>()),
  attachDatabasePool(pool: Pool) {
    pools.push(pool);
    pool.on("connect", (client) => {
      (client as { query: unknown }).query = (...args: unknown[]) => {
        const config = args[0] as Omit<Statement, "pid"> | string;
        statements.push({
          pid: (client as typeof client & { processID: number }).processID,
          ...(typeof config === "string" ? { text: config } : config),
        });
        return (
          Client.prototype.query as (...args: unknown[]) => unknown
        ).apply(client, args);
      };
    });
  },
}));

vi.mock("@/lib/ably/publish", async (load) => ({
  ...(await load<typeof import("@/lib/ably/publish")>()),
  publishCalendarInvalidationToUsers: vi.fn(),
  publishTaskEventData: vi.fn(),
}));

function debitStatements() {
  return statements.filter(
    ({ text }) =>
      text.includes('"Transaction"') && text.includes("ANY($1::text[])"),
  );
}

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
  const { linkFixtureEvents, setHistoricalEventDebit } = await import(
    "@/test/charge-link"
  );
  const mainnet = createNetworkScope("mainnet").networkDb;
  const preprod = onSplitLayout
    ? createNetworkScope("preprod").networkDb
    : null;

  for (const [id, assignment] of [
    ["reader-task", { assigneeId: assignee.id }],
    ["reader-bot-task", { assigneeSokoBotId: bot.id }],
    ["reader-write", { assigneeId: assignee.id, status: "DRAFT" }],
    ["reader-private", { visibility: "PRIVATE" }],
    ["reader-archived", { archivedAt: new Date() }],
    ["reader-count-page", { assigneeId: assignee.id }],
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
      { id: "reader-created", userId: owner.id, amount: 0n },
      { id: "reader-write-debit", userId: owner.id, amount: -cents(11) },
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
    const seeds = [
      { status: "CREATED" as const, transactionId: "reader-created" },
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
    ] as const;
    for (const [i, seed] of seeds.entries()) {
      const { transactionId, network, ...data } = {
        transactionId: null,
        network: null,
        ...seed,
      };
      const tag = network === "preprod" ? "preprod" : "mainnet";
      const linked =
        transactionId !== null && transactionId !== "reader-missing";
      const event = await prisma.taskEvent.create({
        data: {
          ...data,
          taskId,
          network: linked ? tag : network,
          createdAt: new Date(Date.UTC(2026, 10, 29, 8, i)),
        },
      });
      if (linked)
        await linkFixtureEvents(prisma, [[event.id, transactionId]], tag);
      else if (transactionId !== null)
        await setHistoricalEventDebit(prisma, event.id, transactionId);
    }
  }
  const written = await prisma.taskEvent.create({
    data: { taskId: "reader-write", network: "mainnet" },
  });
  await linkFixtureEvents(prisma, [[written.id, "reader-write-debit"]]);
  const tied = new Date(Date.UTC(2026, 10, 29, 9));
  await prisma.taskEvent.createMany({
    data: [
      {
        id: "reader-count-event-a",
        taskId: "reader-count-page",
        createdAt: tied,
        comment: "",
      },
      {
        id: "reader-count-event-b-hidden",
        taskId: "reader-private",
        createdAt: tied,
      },
      {
        id: "reader-count-event-c",
        taskId: "reader-count-page",
        createdAt: tied,
      },
    ],
  });
  const fixtureEvents = await prisma.taskEvent.findMany({
    where: {
      taskId: { in: ["reader-task", "reader-bot-task", "reader-write"] },
    },
    select: { id: true, taskId: true, network: true },
  });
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
  await mainnet.job.create({
    data: {
      id: "reader-count-job",
      agentId: "mainnet-job",
      agentJobId: "reader-count-job",
      name: "Reader count Job",
      jobType: "FREE",
      taskId: "reader-count-page",
      workspaceId: workspace.id,
      ownerId: owner.id,
    },
  });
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
  const request = (
    path: string,
    token?: string,
    network?: string,
    options?: { method: string; body: unknown },
  ) =>
    app.request(`${ORIGIN}/v1${path}`, {
      ...(options && {
        method: options.method,
        body: JSON.stringify(options.body),
      }),
      headers: {
        origin: ORIGIN,
        ...(token && { authorization: `Bearer ${token}` }),
        ...(network && { "X-Sokosumi-Network": network }),
        ...(options && { "content-type": "application/json" }),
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
    assigneeId: assignee.id,
    coworkerToken: coworker.token,
    fixtureEvents,
    prisma,
    userKey,
    preprodKey,
    detail,
    lists,
    share,
    request,
    withTaskEventTransactions,
    cents,
  };
}

describe.runIf(enabled)("Task event readers", () => {
  let database: Awaited<ReturnType<typeof copyHistoricalTaskEventDatabase>>;
  let world: Awaited<ReturnType<typeof seed>>;
  beforeAll(async () => {
    if (!source)
      throw new Error("Task reader test requires a PostgreSQL template");
    database = await copyHistoricalTaskEventDatabase(
      source,
      "task_readers_test",
    );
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

  it("counts non-null Task comments and only Jobs on the selected Network", async () => {
    for (const network of ["mainnet", "preprod"] as const) {
      const response = await world.request(
        "/tasks?q=reader-count-page&limit=1",
        network === "preprod"
          ? (world.preprodKey ?? world.userKey)
          : world.userKey,
        network,
      );
      expect(response.status).toBe(200);
      expect(await response.json()).toMatchObject({
        data: [
          {
            id: "reader-count-page",
            jobsCount: network === "mainnet" ? 1 : 0,
            commentsCount: 1,
          },
        ],
        meta: { pagination: { total: 1, nextCursor: null } },
      });
    }
  });

  it("pages Coworker events before reading their projections", async () => {
    const first = await world.prisma.taskEvent.findFirstOrThrow({
      where: { taskId: "reader-task", status: "CREATED" },
      select: { id: true },
    });
    const lookahead = await world.prisma.taskEvent.findFirstOrThrow({
      where: { taskId: "reader-task", comment: "mainnet" },
      select: { id: true },
    });
    const request = () =>
      world.request("/coworkers/me/events?limit=1", world.coworkerToken);
    await request();
    const { body, statements } = await recordCursorPage(request);
    expect(body).toMatchObject({
      data: [{ id: first.id, taskId: "reader-task", status: "CREATED" }],
      meta: {
        pagination: {
          cursor: null,
          limit: 1,
          total: onSplitLayout ? 13 : 8,
          nextCursor: first.id,
        },
      },
    });
    // By role, not by count: the Coworker key's throttled lastUsedAt write
    // runs after the response and may land in this recording.
    const pageIndex = expectCursorPageSql(statements, "taskEvent", null, {
      retained: first.id,
      lookahead: lookahead.id,
    });
    const texts = statements.map(({ text }) => text);
    const isolation = texts.indexOf(
      "SET TRANSACTION ISOLATION LEVEL REPEATABLE READ",
    );
    const commit = texts.indexOf("COMMIT", isolation);
    // The page and its exact total read one REPEATABLE READ snapshot.
    expect(texts[isolation - 1]).toBe("BEGIN");
    expect(isolation).toBeLessThan(pageIndex);
    expect(commit).toBeGreaterThan(pageIndex);
    const total = texts.findIndex((text) =>
      /^\s*SELECT\s+COUNT\(\*\)/i.test(text),
    );
    expect(total).toBeGreaterThan(isolation);
    expect(total).toBeLessThan(commit);
    // The projections read the retained row only, after the page.
    const projections = statements.filter(({ values }) =>
      values.includes(first.id),
    );
    expect(projections.length).toBeGreaterThan(0);
    for (const projection of projections) {
      expect(statements.indexOf(projection), projection.text).toBeGreaterThan(
        pageIndex,
      );
    }
    // No unbounded read: every other Task event read is bound to that row.
    for (const read of statements) {
      const index = statements.indexOf(read);
      if (index === pageIndex || index === total) continue;
      if (/\bFROM\s+"[^"]+"\."taskEvent"/i.test(read.text)) {
        expect(read.values, read.text).toContain(first.id);
      }
    }

    const poll = await recordCursorPage(() =>
      world.request(
        "/coworkers/me/events?limit=1&includeTotal=false",
        world.coworkerToken,
      ),
    );
    expect(poll.body).toMatchObject({
      data: [{ id: first.id, taskId: "reader-task", status: "CREATED" }],
      meta: {
        pagination: {
          cursor: null,
          limit: 1,
          total: null,
          nextCursor: first.id,
        },
      },
    });
    // Without a total the poll reads no COUNT and opens no transaction.
    const pollTexts = poll.statements.map(({ text }) => text);
    expect(pollTexts).not.toContain("BEGIN");
    expect(
      pollTexts.filter((text) => /^\s*SELECT\s+COUNT\(\*\)/i.test(text)),
    ).toEqual([]);
  });

  it.each([
    undefined,
    "reader-count-event-a",
    "reader-count-event-b-hidden",
    "reader-count-event-c",
    "missing-cursor",
  ])(
    "returns the same rows and cursors with and without totals for %s",
    async (cursor) => {
      const where = {
        task: {
          assigneeId: world.assigneeId,
          status: { not: "DRAFT" as const },
        },
      };
      const [rows, total] = await world.prisma.$transaction([
        world.prisma.taskEvent.findMany({
          where,
          ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
          orderBy: [{ createdAt: "asc" }, { id: "asc" }],
          take: 2,
          select: { id: true },
        }),
        world.prisma.taskEvent.count({ where }),
      ]);
      const params = new URLSearchParams({
        limit: "1",
        ...(cursor ? { cursor } : {}),
      });
      const response = await world.request(
        `/coworkers/me/events?${params}`,
        world.coworkerToken,
      );
      expect(response.status).toBe(200);
      const body = await response.json();
      expect(
        body.data.map((event: { id: string }) => ({ id: event.id })),
      ).toEqual(rows.slice(0, 1));
      expect(body.meta.pagination).toEqual({
        cursor: cursor ?? null,
        limit: 1,
        total,
        nextCursor: rows.length === 2 ? rows[0]?.id : null,
      });

      params.set("includeTotal", "false");
      statements.length = 0;
      const pollResponse = await world.request(
        `/coworkers/me/events?${params}`,
        world.coworkerToken,
      );
      expect(pollResponse.status).toBe(200);
      const pollBody = await pollResponse.json();
      expect(pollBody.data).toEqual(body.data);
      expect(pollBody.meta.pagination).toEqual({
        ...body.meta.pagination,
        total: null,
      });
      expect(
        statements.filter(
          ({ text }) => /count\(/i.test(text) && text.includes('"taskEvent"'),
        ),
      ).toEqual([]);
    },
  );

  it("uses Mainnet's ledger total and the public share's historical fallback", async () => {
    for (const network of [undefined, "mainnet"]) {
      statements.length = 0;
      const detail = await world.detail(network);
      expect(detail.status).toBe(200);
      expect(await detail.json()).toMatchObject({
        data: { credits: 7, jobs: [{ id: "mainnet-job" }] },
      });
      expect(debitStatements()).toHaveLength(onSplitLayout ? 1 : 0);
      statements.length = 0;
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
        statements.filter(
          ({ values }) =>
            values?.includes("reader-equal") &&
            values.includes("reader-legacy"),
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
      statements.length = 0;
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
      const binds = statements.flatMap(
        ({ values }) => values?.filter(Array.isArray) ?? [],
      );
      const publicEvents = world.fixtureEvents.filter(
        (event) => event.taskId === "reader-task",
      );
      const expected = onSplitLayout
        ? ["mainnet", "preprod"].map((network) =>
            publicEvents
              .filter((event) => (event.network ?? "mainnet") === network)
              .map((event) => event.id)
              .sort(),
          )
        : [];
      expect(binds.map((ids) => [...ids].sort())).toEqual(expected);
    }
    for (const token of [
      "private-reader",
      "archived-reader",
      "unknown-reader",
    ]) {
      expect((await world.request(`/share/${token}`)).status).toBe(404);
    }
  }, 20_000);

  it.runIf(!onSplitLayout)(
    "keeps the Preprod-header detail on today's ledger read path",
    async () => {
      statements.length = 0;
      const response = await world.detail("preprod");
      expect(response.status).toBe(200);
      expect(await response.json()).toMatchObject({
        data: { credits: 7, jobs: [] },
      });
      expect(debitStatements()).toEqual([]);
    },
  );

  it.runIf(onSplitLayout).each([
    { method: "PUT", path: "/workspace", body: { organizationId: null } },
    {
      method: "PATCH",
      path: "",
      body: { runAt: new Date(Date.now() + 86_400_000).toISOString() },
    },
  ])(
    "hydrates $method on the Task write transaction's backend",
    async ({ method, path, body }) => {
      statements.length = 0;
      const response = await world.request(
        `/tasks/reader-write${path}`,
        world.userKey,
        undefined,
        { method, body },
      );
      expect(response.status).toBe(200);
      expect(await response.json()).toMatchObject({
        data: {
          credits: 11,
          ...(method === "PATCH" && {
            events: expect.arrayContaining([
              expect.objectContaining({ status: "QUEUED" }),
            ]),
          }),
        },
      });
      const begin = statements.findIndex(({ text }) => text === "BEGIN");
      const commit = statements.findIndex(({ text }) => text === "COMMIT");
      expect(begin).toBeGreaterThanOrEqual(0);
      expect(commit).toBeGreaterThan(begin);
      const write = statements.slice(begin, commit + 1);
      const debits = debitStatements();
      const ids = world.fixtureEvents
        .filter((event) => event.taskId === "reader-write")
        .map((e) => e.id)
        .sort();
      expect(
        debits.map(({ values }) => [...(values?.[0] as string[])].sort()),
      ).toEqual([ids]);
      expect(write).toContain(debits[0]);
      expect(new Set(write.map(({ pid }) => pid))).toEqual(
        new Set([statements[begin]?.pid]),
      );
      expect(statements[begin]?.pid).toBeGreaterThan(0);
    },
  );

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
        select: { id: true, comment: true, network: true },
      });
      expect(
        (await world.withTaskEventTransactions(world.prisma, events)).map(
          ({ comment, transaction }) => [comment, transaction?.amount ?? null],
        ),
      ).toEqual([
        [null, 0n],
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
