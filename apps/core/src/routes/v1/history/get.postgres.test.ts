/**
 * `GET /v1/history` on a real PostgreSQL, on both layouts. On the split
 * layout History lists the rows of the request's Network: the Job rows of
 * that Network (an untagged Job row is Mainnet's), read from it, and the
 * shared rows. A refused Preprod scope lists the shared rows and no Job row.
 * Preprod holds a Job and an Agent with the same ids as Mainnet's. Every row
 * is this file's own, in its own copy of the database.
 *
 *   RUN_DATABASE_INTEGRATION_TESTS=true DATABASE_URL=postgresql://… \
 *     pnpm --filter core test src/routes/v1/history/get.postgres.test.ts
 */
import "@hono/zod-openapi";

import type { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { copyPostgresTestDatabase } from "@/test/postgres-database-copy";
import { onSplitLayout } from "@/test/split-layout";

const pools = vi.hoisted(() => [] as Pool[]);
/** Switches Preprod off for a case; `getEnv` is read once per process. */
const preprod = vi.hoisted(() => ({ on: true }));

// Before any import reads the environment: Preprod is on on the split layout.
await vi.hoisted(async () => {
  const { isSplitLayout } = await import("@/test/split-layout-pending");
  vi.stubEnv(
    "NETWORK_PREPROD_ENABLED",
    isSplitLayout(process.env) ? "true" : "false",
  );
});
vi.mock("@vercel/functions", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@vercel/functions")>();
  return {
    ...actual,
    attachDatabasePool(pool: Pool) {
      pools.push(pool);
      actual.attachDatabasePool(pool);
    },
  };
});
vi.mock("@/lib/network", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/network")>();
  return {
    ...actual,
    isPreprodOn: () => preprod.on && actual.isPreprodOn(),
  };
});
vi.mock("@/helpers/background-email", () => ({
  sendEmailInBackground: vi.fn(),
}));
vi.mock("@/services/webhook.service", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/services/webhook.service")>();
  return {
    ...actual,
    webhookService: {
      ...actual.webhookService,
      callAccountCreated: vi.fn().mockResolvedValue(undefined),
      callUserWebhook: vi.fn().mockResolvedValue(undefined),
    },
  };
});

const onPostgres =
  process.env.RUN_DATABASE_INTEGRATION_TESTS === "true" &&
  Boolean(process.env.DATABASE_URL?.startsWith("postgres"));

/** Module loads and sign-ins, past Vitest's 10 s hook limit on CI's runner. */
const SETUP_TIMEOUT = 120_000;
const CASE_TIMEOUT = 60_000;

const JOB_ID = "history-network-job";
const HIDDEN_JOB_ID = "history-network-hidden-job";
/** Belongs to the private Task on Mainnet only; Preprod's Job of this id has no Task. */
const TWIN_JOB_ID = "history-network-twin-job";
const AGENT_ID = "history-network-agent";
const ORGANIZATION_ID = "history-network-organization";
const ORGANIZATION_SLUG = "history-network";
const ORGANIZATION_WORKSPACE_ID = "0b9f9a52-4c55-4d39-9d2c-6a8a3b1f0c11";
/** Preprod's Jobs are newer: their rows list first. */
const createdAt = {
  mainnet: new Date("2026-03-04T14:15:00Z"),
  preprod: new Date("2026-03-04T14:20:00Z"),
};
const hiddenCreatedAt = {
  mainnet: new Date("2026-03-05T14:15:00Z"),
  preprod: new Date("2026-03-05T14:20:00Z"),
};

interface Caller {
  /** Sends `X-Sokosumi-Network: preprod`. */
  preprod?: boolean;
  /** Reads the Organization's workspace instead of the personal one. */
  organization?: boolean;
  /** The Organization member who owns the private Task, instead of the reader. */
  taskOwner?: boolean;
  /** An Organization member with no role and no Preprod access, instead of the reader. */
  plain?: boolean;
}

interface Item {
  id: string;
  kind: string;
  status: string;
  agentName?: string | null;
}

describe.runIf(onPostgres)("GET /v1/history (PostgreSQL)", () => {
  let prisma: typeof import("@/lib/db/prisma").default;
  let tables: typeof import("@sokosumi/database/sql-tables");
  let fixture: typeof import("@/test-fixtures/core-session");
  let app: ReturnType<
    typeof import("@/test-fixtures/core-session").createCoreApp
  >;
  let database: Awaited<ReturnType<typeof copyPostgresTestDatabase>>;
  let cookie: string;
  let taskOwnerCookie: string;
  let plainCookie: string;
  let readerUserId: string;
  let plainUserId: string;

  async function seedNetwork(
    network: "mainnet" | "preprod",
    owner: { userId: string; workspaceId: string },
    other: { userId: string; taskId: string },
    jobStatus: "COMPLETED" | "FAILED",
  ) {
    const { netTable, netType } = tables;
    await prisma.$transaction([
      prisma.$executeRaw`
        INSERT INTO ${netTable(network, "AgentPricing")} ("id", "createdAt", "updatedAt", "pricingType")
        VALUES (${`${AGENT_ID}-pricing`}, NOW(), NOW(), 'FREE'::${netType(network, "PricingType")})`,
      prisma.$executeRaw`
        INSERT INTO ${netTable(network, "Agent")} (
          "id", "createdAt", "updatedAt", "blockchainIdentifier", "name", "apiBaseUrl",
          "lastUptimeCheck", "uptimeCount", "uptimeCheckCount", "pricingId", "isShown"
        ) VALUES (
          ${AGENT_ID}, NOW(), NOW(), ${`${AGENT_ID}-chain`}, ${`${network} agent`},
          'https://agent.example.test', NOW(), 1, 1, ${`${AGENT_ID}-pricing`}, true
        )`,
      prisma.$executeRaw`
        INSERT INTO ${netTable(network, "Job")} (
          "id", "createdAt", "updatedAt", "ownerId", "agentId", "agentJobId",
          "jobType", "workspaceId", "name"
        ) VALUES (
          ${JOB_ID}, ${createdAt[network]}, NOW(), ${owner.userId}, ${AGENT_ID},
          ${`${network}-remote`}, 'FREE'::${netType(network, "JobType")},
          ${owner.workspaceId}::uuid, 'Research competitors'
        )`,
      prisma.$executeRaw`
        INSERT INTO ${netTable(network, "jobEvent")} ("id", "createdAt", "updatedAt", "jobId", "status", "result")
        VALUES (
          ${`${JOB_ID}-${network}-event`}, TIMESTAMP '2026-03-04 14:16:00', NOW(), ${JOB_ID},
          ${jobStatus}::${netType(network, "AgentJobStatus")}, 'quarterly findings'
        )`,
      // A Job of another member's private Task: hidden from the workspace scope.
      prisma.$executeRaw`
        INSERT INTO ${netTable(network, "Job")} (
          "id", "createdAt", "updatedAt", "ownerId", "agentId", "agentJobId",
          "jobType", "workspaceId", "name", "taskId"
        ) VALUES (
          ${HIDDEN_JOB_ID}, ${hiddenCreatedAt[network]}, NOW(), ${other.userId}, ${AGENT_ID},
          ${`${network}-hidden-remote`}, 'FREE'::${netType(network, "JobType")},
          ${ORGANIZATION_WORKSPACE_ID}::uuid, 'Private research', ${other.taskId}
        )`,
      prisma.$executeRaw`
        INSERT INTO ${netTable(network, "Job")} (
          "id", "createdAt", "updatedAt", "ownerId", "agentId", "agentJobId",
          "jobType", "workspaceId", "name", "taskId"
        ) VALUES (
          ${TWIN_JOB_ID}, ${hiddenCreatedAt[network]}, NOW(), ${other.userId}, ${AGENT_ID},
          ${`${network}-twin-remote`}, 'FREE'::${netType(network, "JobType")},
          ${ORGANIZATION_WORKSPACE_ID}::uuid, 'Shared research',
          ${network === "mainnet" ? other.taskId : null}
        )`,
    ]);
  }

  beforeAll(async () => {
    const source =
      process.env.POSTGRES_TEST_TEMPLATE_URL ?? process.env.DATABASE_URL;
    if (!source) throw new Error("The History read needs PostgreSQL");
    database = await copyPostgresTestDatabase(source, "job_reads_test");
    vi.stubEnv("DATABASE_URL", database.url);
    vi.stubEnv("DATABASE_URL_UNPOOLED", database.url);
    ({ default: prisma } = await import("@/lib/db/prisma"));
    expect(await prisma.$queryRaw`SELECT current_database() AS name`).toEqual([
      { name: database.name },
    ]);
    tables = await import("@sokosumi/database/sql-tables");
    fixture = await import("@/test-fixtures/core-session");
    const { createPersonalWorkspace } = await import(
      "@/helpers/personal-workspace"
    );
    app = fixture.createCoreApp();

    // An admin: allowed on Preprod while it is on.
    const user = await fixture.createPasswordUser("History reader", "admin");
    const workspace = await createPersonalWorkspace(user.id);
    cookie = await fixture.signIn(app, user.email);
    const otherUser = await fixture.createPasswordUser("Someone else");
    taskOwnerCookie = await fixture.signIn(app, otherUser.email);
    const plainUser = await fixture.createPasswordUser("Plain reader");
    plainCookie = await fixture.signIn(app, plainUser.email);
    readerUserId = user.id;
    plainUserId = plainUser.id;
    await prisma.organization.create({
      data: {
        id: ORGANIZATION_ID,
        name: "History network",
        slug: ORGANIZATION_SLUG,
        createdAt: new Date(),
        workspace: { create: { id: ORGANIZATION_WORKSPACE_ID } },
        members: {
          create: [user.id, otherUser.id, plainUser.id].map(
            (userId, index) => ({
              id: `${ORGANIZATION_ID}-member-${index}`,
              userId,
              role: index === 0 ? "owner" : "member",
              seatAssignedAt: new Date(),
              createdAt: new Date(),
            }),
          ),
        },
      },
    });
    const { id: otherTaskId } = await prisma.task.create({
      data: {
        ownerId: otherUser.id,
        creatorUserId: otherUser.id,
        organizationId: ORGANIZATION_ID,
        workspaceId: ORGANIZATION_WORKSPACE_ID,
        name: "Someone else's private task",
        status: "RUNNING",
        visibility: "PRIVATE",
      },
      select: { id: true },
    });
    const owner = { userId: user.id, workspaceId: workspace.id };
    const other = { userId: otherUser.id, taskId: otherTaskId };
    await seedNetwork("mainnet", owner, other, "COMPLETED");
    if (onSplitLayout) await seedNetwork("preprod", owner, other, "FAILED");
  }, SETUP_TIMEOUT);

  afterAll(async () => {
    try {
      await Promise.all(pools.map((pool) => pool.end()));
    } finally {
      vi.unstubAllEnvs();
      await database?.drop();
    }
  }, SETUP_TIMEOUT);

  function request(query: string, caller: Caller = {}) {
    return app.request(`${fixture.ORIGIN}/v1/history${query}`, {
      headers: {
        cookie: caller.taskOwner
          ? taskOwnerCookie
          : caller.plain
            ? plainCookie
            : cookie,
        origin: fixture.ORIGIN,
        ...(caller.preprod && { "X-Sokosumi-Network": "preprod" }),
        ...(caller.organization && {
          "X-Organization-Slug": ORGANIZATION_SLUG,
        }),
      },
    });
  }

  async function read(query: string, caller: Caller = {}) {
    const response = await request(query, caller);
    const text = await response.text();
    expect({ status: response.status, text }).toMatchObject({ status: 200 });
    return JSON.parse(text) as {
      data: Item[];
      meta: { pagination: { total: number; nextCursor: string | null } };
    };
  }

  async function history(query: string, caller: Caller = {}) {
    return (await read(query, caller)).data;
  }

  /** One page: its rows (kind and id), the total and the next cursor. */
  async function page(query: string, caller: Caller = {}) {
    const {
      data,
      meta: { pagination },
    } = await read(query, caller);
    return {
      ids: data.map((item) => `${item.kind} ${item.id}`),
      total: pagination.total,
      nextCursor: pagination.nextCursor,
    };
  }

  /** Each Job row listed, as `<id> <Agent> <status>`, with the kinds of the other rows. */
  async function listed(query: string, caller: Caller = {}) {
    return (await history(query, caller)).map((item) =>
      item.kind === "job"
        ? `${item.id} ${item.agentName ?? "no agent"} ${item.status}`
        : item.kind,
    );
  }

  /** The Job rows of one id: status and Agent name per row, newest first. */
  async function jobRows(query: string, caller: Caller = {}, id = JOB_ID) {
    return (await history(query, caller))
      .filter((item) => item.kind === "job" && item.id === id)
      .map(({ status, agentName }) => ({ status, agentName }));
  }

  it(
    "shows a Mainnet Job row with Mainnet's Job status and Agent",
    async () => {
      expect(await jobRows("?types=job")).toEqual([
        { status: "completed", agentName: "mainnet agent" },
      ]);
    },
    CASE_TIMEOUT,
  );

  // The request shapes whose statements the recording compares.
  it.runIf(!onSplitLayout)(
    "answers the search, the workspace scope with a private Task and the status filter",
    async () => {
      expect(await jobRows("?q=quarterly")).toEqual([
        { status: "completed", agentName: "mainnet agent" },
      ]);
      expect(
        await jobRows(
          "?scope=workspace",
          { organization: true },
          HIDDEN_JOB_ID,
        ),
      ).toEqual([]);
      expect(
        await jobRows(
          "?scope=owned",
          { organization: true, taskOwner: true },
          HIDDEN_JOB_ID,
        ),
      ).toEqual([{ status: "started", agentName: "mainnet agent" }]);
      expect(await jobRows("?status=completed")).toEqual([
        { status: "completed", agentName: "mainnet agent" },
      ]);
      expect(await jobRows("?status=failed")).toEqual([]);
      expect(
        await jobRows("?types=job&status=completed&projectId=null"),
      ).toEqual([{ status: "completed", agentName: "mainnet agent" }]);
      expect(await listed("?status=READY,completed")).toEqual([
        `${JOB_ID} mainnet agent completed`,
      ]);
      expect(await listed("?types=job&status=started,completed")).toEqual([
        `${JOB_ID} mainnet agent completed`,
      ]);
      expect(
        (
          await listed("?status=started", {
            organization: true,
            taskOwner: true,
          })
        ).sort(),
      ).toEqual([
        `${HIDDEN_JOB_ID} mainnet agent started`,
        `${TWIN_JOB_ID} mainnet agent started`,
      ]);
      // A member with no role: own, search and workspace scope.
      const plain = { organization: true, plain: true };
      expect(await listed("", plain)).toEqual([]);
      expect(await listed("?q=quarterly", plain)).toEqual([]);
      expect(await listed("?scope=workspace", plain)).toEqual([]);
    },
    CASE_TIMEOUT,
  );

  // Today's layout has one Job table: every row's Job is read from it, whatever
  // its tag, as on origin/main.
  it.runIf(!onSplitLayout)(
    "reads a row's Job and Agent through the one schema on today's layout, whatever the row's tag",
    async () => {
      const tagged = { kind: "JOB" as const, entityId: JOB_ID };
      const [before] = await prisma.history.findMany({
        where: tagged,
        select: { network: true, status: true },
      });
      await prisma.history.updateMany({
        where: tagged,
        data: { network: "preprod", status: "started" },
      });
      try {
        expect(await jobRows("?types=job")).toEqual([
          { status: "completed", agentName: "mainnet agent" },
        ]);
        expect(await jobRows("?types=job&q=quarterly")).toEqual([
          { status: "completed", agentName: "mainnet agent" },
        ]);
        expect(await jobRows("?scope=workspace")).toEqual([
          { status: "completed", agentName: "mainnet agent" },
        ]);
        expect(await jobRows("?status=completed")).toEqual([
          { status: "completed", agentName: "mainnet agent" },
        ]);
        expect(await jobRows("?status=failed")).toEqual([]);
      } finally {
        await prisma.history.updateMany({ where: tagged, data: before });
      }
    },
    CASE_TIMEOUT,
  );

  it(
    "refuses a Coworker key, with and without a Network header",
    async () => {
      // The vendor stays: the database copy is dropped with the file.
      const { token } = await fixture.createCoworkerKey();
      for (const network of [undefined, "mainnet", "preprod"]) {
        const response = await app.request(`${fixture.ORIGIN}/v1/history`, {
          headers: {
            authorization: `Bearer ${token}`,
            ...(network && { "X-Sokosumi-Network": network }),
          },
        });
        expect(response.status).toBe(403);
      }
    },
    CASE_TIMEOUT,
  );

  /**
   * Runs `read` while another connection holds every table of a Network (or
   * of both): a read of any of them waits, and the race ends with "waits on
   * <schema>".
   */
  async function withNetworkHeld<T>(
    network: "mainnet" | "preprod" | "both",
    read: () => Promise<T>,
  ) {
    const { Client } = await import("pg");
    const holder = new Client({ connectionString: database.url });
    await holder.connect();
    let settled = false;
    try {
      const schemas = [
        ...(network !== "preprod"
          ? [process.env.DATABASE_SCHEMA_MAINNET ?? ""]
          : []),
        ...(network !== "mainnet"
          ? [process.env.DATABASE_SCHEMA_PREPROD ?? ""]
          : []),
      ];
      const relations = await holder.query<{ name: string }>(
        "SELECT format('%I.%I', schemaname, tablename) AS name FROM pg_tables WHERE schemaname = ANY($1)",
        [schemas],
      );
      expect(relations.rows.length).toBeGreaterThan(0);
      await holder.query("BEGIN");
      await holder.query(
        `LOCK TABLE ${relations.rows.map((row) => row.name).join(", ")} IN ACCESS EXCLUSIVE MODE`,
      );
      const waitsOnPreprod = async () => {
        while (!settled) {
          // Only a wait on this holder: worker databases are copies, so
          // another database's lock on the same table has the same oid.
          const waiting = await holder.query<{ nspname: string }>(
            `SELECT n.nspname FROM pg_locks l JOIN pg_class c ON c.oid = l.relation
             JOIN pg_namespace n ON n.oid = c.relnamespace
             WHERE NOT l.granted AND n.nspname = ANY($1)
               AND l.database = (SELECT oid FROM pg_database WHERE datname = current_database())
               AND pg_backend_pid() = ANY(pg_blocking_pids(l.pid)) LIMIT 1`,
            [schemas],
          );
          const [waiter] = waiting.rows;
          if (waiter) return `waits on ${waiter.nspname}`;
          await new Promise((resolve) => setTimeout(resolve, 20));
        }
        return "settled";
      };
      const watch = waitsOnPreprod();
      const first = await Promise.race([read(), watch]);
      settled = true;
      await watch;
      await holder.query("ROLLBACK");
      return first;
    } finally {
      settled = true;
      await holder.end();
    }
  }

  describe.runIf(onSplitLayout)(
    "History lists the rows of the request's Network",
    () => {
      /** Gives the reader (or `userId`) the History row of a Job on one Network. */
      async function withJobRowOwnedBy<T>(
        network: "mainnet" | "preprod",
        userId: string,
        run: () => Promise<T>,
      ) {
        const row = { kind: "JOB" as const, entityId: HIDDEN_JOB_ID, network };
        const [before] = await prisma.history.findMany({
          where: row,
          select: { userId: true },
        });
        await prisma.history.updateMany({ where: row, data: { userId } });
        try {
          return await run();
        } finally {
          await prisma.history.updateMany({ where: row, data: before });
        }
      }

      for (const preprodOn of [true, false]) {
        it(
          `lists no Preprod-tagged Job row of a private Task to a request without a Network header (Preprod ${preprodOn ? "on" : "off"})`,
          async () => {
            preprod.on = preprodOn;
            try {
              for (const [caller, userId] of [
                [{ plain: true }, plainUserId],
                [{}, readerUserId],
              ] as const) {
                await withJobRowOwnedBy("preprod", userId, async () => {
                  for (const query of [
                    "",
                    "?scope=owned",
                    "?scope=workspace",
                  ]) {
                    expect(
                      await withNetworkHeld("preprod", () =>
                        jobRows(
                          query,
                          { ...caller, organization: true },
                          HIDDEN_JOB_ID,
                        ),
                      ),
                    ).toEqual([]);
                  }
                });
              }
            } finally {
              preprod.on = true;
            }
          },
          CASE_TIMEOUT,
        );
      }

      it(
        "lists no Mainnet-tagged Job row of a private Task to a Preprod request",
        async () => {
          await withJobRowOwnedBy("mainnet", readerUserId, async () => {
            for (const query of ["", "?scope=owned", "?scope=workspace"]) {
              expect(
                await jobRows(
                  query,
                  { organization: true, preprod: true },
                  HIDDEN_JOB_ID,
                ),
              ).toEqual([]);
            }
          });
        },
        CASE_TIMEOUT,
      );

      it(
        "lists a Mainnet request's Job rows of Mainnet only, read from Mainnet, and never waits on Preprod",
        async () => {
          expect(
            await withNetworkHeld("preprod", () => listed("?types=job")),
          ).toEqual([`${JOB_ID} mainnet agent completed`]);
          expect(
            await withNetworkHeld("preprod", () => listed("?q=quarterly")),
          ).toEqual([`${JOB_ID} mainnet agent completed`]);
          expect(
            await withNetworkHeld("preprod", () =>
              listed("?scope=workspace", { organization: true }),
            ),
          ).toEqual([]);
        },
        CASE_TIMEOUT,
      );

      it(
        "lists a Preprod request's Job rows of Preprod only, read from Preprod, and never waits on Mainnet",
        async () => {
          expect(
            await withNetworkHeld("mainnet", () =>
              listed("?types=job", { preprod: true }),
            ),
          ).toEqual([`${JOB_ID} preprod agent failed`]);
          expect(
            await withNetworkHeld("mainnet", () =>
              listed("?q=quarterly", { preprod: true }),
            ),
          ).toEqual([`${JOB_ID} preprod agent failed`]);
          // Preprod's twin has no Task; Mainnet's belongs to the private Task.
          expect(
            await withNetworkHeld("mainnet", () =>
              listed("?scope=workspace", { organization: true, preprod: true }),
            ),
          ).toEqual([`${TWIN_JOB_ID} preprod agent started`]);
        },
        CASE_TIMEOUT,
      );

      it(
        "filters by the computed Job status of the request's Network",
        async () => {
          // JOB_ID is completed on Mainnet and failed on Preprod.
          expect(
            await withNetworkHeld("preprod", () => listed("?status=completed")),
          ).toEqual([`${JOB_ID} mainnet agent completed`]);
          expect(
            await withNetworkHeld("preprod", () => listed("?status=failed")),
          ).toEqual([]);
          expect(
            await withNetworkHeld("preprod", () =>
              listed("?types=job&status=completed&projectId=null"),
            ),
          ).toEqual([`${JOB_ID} mainnet agent completed`]);
          expect(
            await withNetworkHeld("preprod", () =>
              listed("?types=job&status=started,completed"),
            ),
          ).toEqual([`${JOB_ID} mainnet agent completed`]);
          expect(
            await withNetworkHeld("mainnet", () =>
              listed("?status=failed", { preprod: true }),
            ),
          ).toEqual([`${JOB_ID} preprod agent failed`]);
          expect(
            await withNetworkHeld("mainnet", () =>
              listed("?status=completed", { preprod: true }),
            ),
          ).toEqual([]);
          expect(
            await withNetworkHeld("mainnet", () =>
              listed("?types=job&status=failed&projectId=null", {
                preprod: true,
              }),
            ),
          ).toEqual([`${JOB_ID} preprod agent failed`]);
          expect(
            await withNetworkHeld("mainnet", () =>
              listed("?types=job&status=started,failed", { preprod: true }),
            ),
          ).toEqual([`${JOB_ID} preprod agent failed`]);
          expect(
            await withNetworkHeld("mainnet", () =>
              listed("?scope=workspace&status=started", {
                organization: true,
                preprod: true,
              }),
            ),
          ).toEqual([`${TWIN_JOB_ID} preprod agent started`]);
          expect(
            await withNetworkHeld("preprod", () =>
              listed("?scope=workspace&status=started", { organization: true }),
            ),
          ).toEqual([]);
        },
        CASE_TIMEOUT,
      );

      it(
        "lists an untagged Job row as Mainnet's",
        async () => {
          const untagged = { kind: "JOB" as const, entityId: JOB_ID };
          await prisma.history.updateMany({
            where: { ...untagged, network: "mainnet" },
            data: { network: null },
          });
          try {
            for (const query of [
              "?types=job",
              "?types=job&q=quarterly",
              "?status=completed",
            ]) {
              expect(await listed(query)).toEqual([
                `${JOB_ID} mainnet agent completed`,
              ]);
            }
            expect(await listed("?status=failed")).toEqual([]);
            for (const query of [
              "?types=job",
              "?types=job&q=quarterly",
              "?status=failed",
            ]) {
              expect(await listed(query, { preprod: true })).toEqual([
                `${JOB_ID} preprod agent failed`,
              ]);
            }
            expect(
              await listed("?status=completed", { preprod: true }),
            ).toEqual([]);
          } finally {
            await prisma.history.updateMany({
              where: { ...untagged, network: null },
              data: { network: "mainnet" },
            });
          }
        },
        CASE_TIMEOUT,
      );

      it(
        "lists the shared rows and the Job rows of the Network each request names",
        async () => {
          const caller = { organization: true, taskOwner: true };
          expect((await listed("", caller)).sort()).toEqual([
            `${HIDDEN_JOB_ID} mainnet agent started`,
            `${TWIN_JOB_ID} mainnet agent started`,
            "task",
          ]);
          // The Task owner has no Preprod access: a Preprod request is refused
          // there, and lists the shared rows and no Job row, reading no Network.
          for (const preprodOn of [true, false]) {
            preprod.on = preprodOn;
            try {
              for (const [query, rows] of [
                ["", ["task"]],
                ["?scope=workspace", ["task"]],
                ["?q=quarterly", []],
                ["?status=completed", []],
                ["?status=failed", []],
                ["?status=RUNNING", ["task"]],
              ] as const) {
                expect(
                  await withNetworkHeld("both", () =>
                    listed(query, { ...caller, preprod: true }),
                  ),
                ).toEqual(rows);
              }
            } finally {
              preprod.on = true;
            }
          }
        },
        CASE_TIMEOUT,
      );

      it(
        "lists the same rows for a request without a Network header with Preprod on and off",
        async () => {
          for (const caller of [
            {},
            { organization: true },
            { organization: true, taskOwner: true },
            { organization: true, plain: true },
          ]) {
            for (const query of [
              "",
              "?scope=workspace",
              "?q=quarterly",
              "?status=completed",
              "?status=failed",
            ]) {
              const on = await listed(query, caller);
              preprod.on = false;
              try {
                expect(await listed(query, caller)).toEqual(on);
              } finally {
                preprod.on = true;
              }
            }
          }
        },
        CASE_TIMEOUT,
      );

      it(
        "counts and pages exactly the listed rows",
        async () => {
          for (const caller of [
            {},
            { preprod: true },
            { organization: true, taskOwner: true },
            { organization: true, taskOwner: true, preprod: true },
          ]) {
            for (const scope of ["owned", "workspace"]) {
              const all = await page(`?scope=${scope}`, caller);
              expect(all.total).toBe(all.ids.length);
              const paged: string[] = [];
              let cursor: string | null = null;
              do {
                const next = await page(
                  `?scope=${scope}&limit=1${cursor ? `&cursor=${cursor}` : ""}`,
                  caller,
                );
                expect(next.total).toBe(all.ids.length);
                paged.push(...next.ids);
                cursor = next.nextCursor;
              } while (cursor && paged.length <= all.ids.length);
              expect(paged).toEqual(all.ids);
            }
          }
        },
        CASE_TIMEOUT,
      );
    },
  );
});
