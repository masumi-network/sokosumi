/**
 * `GET /v1/history` on a real PostgreSQL, on both layouts. A Job row's status
 * and Agent come from the Network the History row is tagged with (an untagged
 * row is Mainnet's). A Preprod-tagged row is read only in a working Preprod
 * scope; otherwise it shows the values stored on the row. On the split layout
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
    await prisma.organization.create({
      data: {
        id: ORGANIZATION_ID,
        name: "History network",
        slug: ORGANIZATION_SLUG,
        createdAt: new Date(),
        workspace: { create: { id: ORGANIZATION_WORKSPACE_ID } },
        members: {
          create: [user.id, otherUser.id].map((userId, index) => ({
            id: `${ORGANIZATION_ID}-member-${index}`,
            userId,
            role: index === 0 ? "owner" : "member",
            seatAssignedAt: new Date(),
            createdAt: new Date(),
          })),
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

  async function history(query: string, caller: Caller = {}) {
    const response = await app.request(`${fixture.ORIGIN}/v1/history${query}`, {
      headers: {
        cookie: caller.taskOwner ? taskOwnerCookie : cookie,
        origin: fixture.ORIGIN,
        ...(caller.preprod && { "X-Sokosumi-Network": "preprod" }),
        ...(caller.organization && {
          "X-Organization-Slug": ORGANIZATION_SLUG,
        }),
      },
    });
    const text = await response.text();
    expect({ status: response.status, text }).toMatchObject({ status: 200 });
    return (JSON.parse(text) as { data: Item[] }).data;
  }

  /** The Job rows of one id: status and Agent name per row, newest first. */
  async function jobRows(query: string, caller: Caller = {}, id = JOB_ID) {
    return (await history(query, caller))
      .filter((item) => item.kind === "job" && item.id === id)
      .map(({ status, agentName }) => ({ status, agentName }));
  }

  /** The status the History row of the Job stores, per Network tag. */
  async function storedStatus(network: "mainnet" | "preprod") {
    const rows = await prisma.history.findMany({
      where: { kind: "JOB", entityId: JOB_ID, network },
      select: { status: true },
    });
    return rows.map((row) => row.status);
  }

  it(
    "shows a Mainnet Job row with Mainnet's Job status and Agent",
    async () => {
      const rows = await jobRows("?types=job");
      expect(rows).toContainEqual({
        status: "completed",
        agentName: "mainnet agent",
      });
      expect(rows).toHaveLength(onSplitLayout ? 2 : 1);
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
      } finally {
        await prisma.history.updateMany({ where: tagged, data: before });
      }
    },
    CASE_TIMEOUT,
  );

  /**
   * Runs `read` while another connection holds every Preprod table: a read of
   * any of them waits, and the race ends with "waits on Preprod".
   */
  async function withPreprodHeld<T>(read: () => Promise<T>) {
    const { Client } = await import("pg");
    const holder = new Client({ connectionString: database.url });
    await holder.connect();
    let settled = false;
    try {
      const preprodSchema = process.env.DATABASE_SCHEMA_PREPROD ?? "";
      const relations = await holder.query<{ name: string }>(
        "SELECT format('%I.%I', schemaname, tablename) AS name FROM pg_tables WHERE schemaname = $1",
        [preprodSchema],
      );
      expect(relations.rows.length).toBeGreaterThan(0);
      await holder.query("BEGIN");
      await holder.query(
        `LOCK TABLE ${relations.rows.map((row) => row.name).join(", ")} IN ACCESS EXCLUSIVE MODE`,
      );
      const waitsOnPreprod = async () => {
        while (!settled) {
          const waiting = await holder.query<{ count: string }>(
            `SELECT count(*) FROM pg_locks l JOIN pg_class c ON c.oid = l.relation
             JOIN pg_namespace n ON n.oid = c.relnamespace
             WHERE NOT l.granted AND n.nspname = $1`,
            [preprodSchema],
          );
          if (waiting.rows[0]?.count !== "0") return "waits on Preprod";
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

  describe.runIf(onSplitLayout)("same-id Job and Agent on Preprod", () => {
    it(
      "reads a Mainnet request's rows from the Network each row is tagged with, and never Preprod's schema",
      async () => {
        const stored = await storedStatus("preprod");
        expect(stored).toHaveLength(1);
        expect(await withPreprodHeld(() => jobRows("?types=job"))).toEqual([
          { status: stored[0], agentName: null },
          { status: "completed", agentName: "mainnet agent" },
        ]);
      },
      CASE_TIMEOUT,
    );

    it(
      "reads a Preprod-tagged row from Preprod in a Preprod request, and a Mainnet-tagged row still from Mainnet",
      async () => {
        expect(await jobRows("?types=job", { preprod: true })).toEqual([
          { status: "failed", agentName: "preprod agent" },
          { status: "completed", agentName: "mainnet agent" },
        ]);
      },
      CASE_TIMEOUT,
    );

    it(
      "reads an untagged row as Mainnet's",
      async () => {
        const untagged = { kind: "JOB" as const, entityId: JOB_ID };
        await prisma.history.updateMany({
          where: { ...untagged, network: "mainnet" },
          data: { network: null },
        });
        try {
          for (const query of ["?types=job", "?types=job&q=quarterly"]) {
            expect(await jobRows(query)).toContainEqual({
              status: "completed",
              agentName: "mainnet agent",
            });
          }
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
      "lists no Job row of another member's private Task in the workspace scope, on either Network",
      async () => {
        for (const preprod of [false, true]) {
          expect(
            await jobRows(
              "?scope=workspace",
              { organization: true, preprod },
              HIDDEN_JOB_ID,
            ),
          ).toEqual([]);
        }
      },
      CASE_TIMEOUT,
    );

    it(
      "hides a private Task's Job by the Job of the row's own Network, not by a same-id Job on the other",
      async () => {
        expect(
          await jobRows(
            "?scope=workspace",
            { organization: true, preprod: true },
            TWIN_JOB_ID,
          ),
        ).toEqual([{ status: "started", agentName: "preprod agent" }]);
      },
      CASE_TIMEOUT,
    );

    it(
      "keeps the private Task owner's own list of its Job rows",
      async () => {
        expect(
          await jobRows(
            "?scope=owned",
            { organization: true, taskOwner: true },
            HIDDEN_JOB_ID,
          ),
        ).toEqual([
          { status: "started", agentName: null },
          { status: "started", agentName: "mainnet agent" },
        ]);
      },
      CASE_TIMEOUT,
    );

    it(
      "lists in a Mainnet request's workspace scope no Preprod-tagged Job row, and in a Preprod request's both",
      async () => {
        expect(
          await withPreprodHeld(() => jobRows("?scope=workspace")),
        ).toEqual([{ status: "completed", agentName: "mainnet agent" }]);
        expect(await jobRows("?scope=workspace", { preprod: true })).toEqual([
          { status: "failed", agentName: "preprod agent" },
          { status: "completed", agentName: "mainnet agent" },
        ]);
      },
      CASE_TIMEOUT,
    );

    // Both Jobs' results hold the term; neither row's title or description does.
    it(
      "finds a Mainnet request's search hits in Mainnet's Job results only, and never in Preprod's schema",
      async () => {
        expect(
          await withPreprodHeld(() => jobRows("?types=job&q=quarterly")),
        ).toEqual([{ status: "completed", agentName: "mainnet agent" }]);
      },
      CASE_TIMEOUT,
    );

    it(
      "finds a Preprod request's search hits in each tagged row's own Network",
      async () => {
        expect(
          await jobRows("?types=job&q=quarterly", { preprod: true }),
        ).toEqual([
          { status: "failed", agentName: "preprod agent" },
          { status: "completed", agentName: "mainnet agent" },
        ]);
      },
      CASE_TIMEOUT,
    );
  });
});
