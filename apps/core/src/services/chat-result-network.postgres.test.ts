/**
 * A result card reads the Network that recorded it, on a real PostgreSQL with
 * equal Job ids on Mainnet and Preprod: the live preview tags a Preprod
 * snapshot, and a Preprod turn's settlement authorizes its Job inside the
 * settlement transaction. The persisted turn's Network decides a card, never
 * the tag alone: both turn-result mounts answer a request on the other Network
 * as for a turn they cannot see, and the room routes trust a tag only when the
 * message's turn is Preprod's. Only the exact Preprod marker is special.
 * RUN_DATABASE_INTEGRATION_TESTS=true DATABASE_URL=postgresql://… DATABASE_SCHEMA_SHARED=shared DATABASE_SCHEMA_MAINNET=mainnet DATABASE_SCHEMA_PREPROD=preprod pnpm --filter core test src/services/chat-result-network.postgres.test.ts
 *
 * Mainnet's statements and bodies are compared with
 * `chat-result-network.base.json`, which the first test wrote on each layout
 * while it ran on `origin/main`'s code (`RECORD_RESULT_NETWORK_BASE=true`,
 * then `pnpm exec biome format --write` on the file).
 */
import "@hono/zod-openapi";

import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { sharedTable } from "@sokosumi/database/sql-tables";
import { SOKO_BOT_TURN_TOKEN_HEADER } from "@sokosumi/soko-bot";
import type { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { RESULT_SNAPSHOTS_KEY } from "@/helpers/chat-result-metadata";
import {
  PREPROD_GENERATION_KEY,
  PREPROD_PAUSE_KEY,
} from "@/helpers/preprod-control";
import { createNetworkScope, type NetworkScope } from "@/lib/db/network-scope";
import prisma from "@/lib/db/prisma";
import type { Network } from "@/lib/network";
import { issueTurnToken } from "@/lib/soko-bot/sandbox/turn-token";
import { NETWORK_HEADER } from "@/middleware/network-scope";
import type { ChatResultSnapshot } from "@/schemas/chat-result-preview.schema";
import { onSplitLayout } from "@/test/split-layout";

const privateDatabase = await vi.hoisted(async () => {
  const source =
    process.env.POSTGRES_TEST_TEMPLATE_URL ?? process.env.DATABASE_URL;
  if (
    process.env.RUN_DATABASE_INTEGRATION_TESTS !== "true" ||
    !source?.startsWith("postgres")
  )
    return undefined;
  const { copyPostgresTestDatabase } = await import(
    "@/test/postgres-database-copy"
  );
  const copy = await copyPostgresTestDatabase(source, "job_reads_test");
  vi.stubEnv("DATABASE_URL", copy.url);
  vi.stubEnv("DATABASE_URL_UNPOOLED", copy.url);
  vi.stubEnv(
    "NETWORK_PREPROD_ENABLED",
    process.env.DATABASE_SCHEMA_PREPROD === "preprod" ? "true" : "false",
  );
  return copy;
});

const fixture = vi.hoisted(() => ({
  pools: [] as Pool[],
  caller: undefined as unknown,
}));
vi.mock("@vercel/functions", async (load) => {
  const actual = await load<typeof import("@vercel/functions")>();
  return {
    ...actual,
    attachDatabasePool: (pool: Pool) => {
      fixture.pools.push(pool);
      actual.attachDatabasePool(pool);
    },
    waitUntil: vi.fn(),
  };
});
vi.mock("@/middleware/auth", async (load) => ({
  ...(await load<typeof import("@/middleware/auth")>()),
  authMiddleware: async (
    c: { set: (key: string, value: unknown) => void },
    next: () => Promise<unknown>,
  ) => {
    c.set("isAuthenticated", true);
    c.set("authContext", fixture.caller);
    return next();
  },
}));
vi.mock("@/lib/ably/client", async () =>
  (await import("@/test/ably-client")).fakeAblyClientModule(),
);
vi.mock("@vercel/sandbox", () => ({
  Sandbox: { get: async () => ({ stop: async () => undefined }) },
  Drive: {},
}));

const OWNER = "fixture:result-network:owner";
const OTHER = "fixture:result-network:other";
const ORG = "fixture:result-network";
/** On both Networks, with a different name and creator on Preprod. */
const SAME = "fixture-result-job-on-both";
/** On Mainnet in the owner's Workspace, on Preprod in another one. */
const ELSEWHERE = "fixture-result-job-elsewhere";
/** A Preprod-only Job a case deletes, as a Preprod reset would. */
const GONE = "fixture-result-job-gone";
const END = new Date("2099-01-01T00:00:00.000Z");
const CLOCK = new Date("2026-11-29T12:00:00.000Z");
const PREFIX = "01960001-0001-7001-8001-00000003";
const id = (n: number) => `${PREFIX}${String(n).padStart(4, "0")}`;
const BOT = id(11);
const ROOM = id(41);
const OUTSIDE = id(1);

let workspaceId: string;

const ref = (jobId: string) => ({ kind: "job" as const, id: jobId });

function snapshot(jobId: string, previewId: string, network?: "preprod") {
  return {
    workspaceId,
    ...(network ? { network } : {}),
    reference: ref(jobId),
    data: {
      id: previewId,
      state: "available" as const,
      capturedAt: CLOCK.toISOString(),
      kind: "job" as const,
      title: "Recorded title",
      status: "running",
      summary: null,
      details: [],
      sourceHref: `/agents/a/jobs/${jobId}`,
      outputs: [],
    },
  };
}

async function seedShared() {
  await prisma.user.createMany({
    data: [OWNER, OTHER].map((userId, index) => ({
      id: userId,
      name: index === 0 ? "Owner" : "Other",
      email: `result-network-${index}@example.test`,
      emailVerified: true,
      createdAt: CLOCK,
      updatedAt: CLOCK,
    })),
  });
  await prisma.organization.create({
    data: { id: ORG, slug: "result-network", name: "Result Network" },
  });
  await prisma.member.createMany({
    data: [OWNER, OTHER].map((userId) => ({
      userId,
      organizationId: ORG,
      role: userId === OWNER ? "owner" : "member",
    })),
  });
  workspaceId = id(2);
  await prisma.$executeRaw`
    INSERT INTO ${sharedTable("workspace")} (id, "organizationId", "updatedAt")
    VALUES (${workspaceId}::uuid, ${ORG}, ${CLOCK})
  `;
  await prisma.$executeRaw`
    INSERT INTO ${sharedTable("workspace")} (id, "userId", "updatedAt")
    VALUES (${OUTSIDE}::uuid, ${OTHER}, ${CLOCK})
  `;
  await prisma.chatRoom.create({
    data: {
      id: ROOM,
      kind: "channel",
      slug: "result-network-room",
      name: "Result room",
      organizationId: ORG,
      createdByUserId: OWNER,
      userMembers: { create: { userId: OWNER } },
    },
  });
  await prisma.sokoBot.create({
    data: {
      id: BOT,
      workspaceId,
      name: "Result reader",
      userId: OWNER,
      versionId: "v21",
      createdByUserId: OWNER,
    },
  });
  if (onSplitLayout) {
    // A private copy: control rows another file left in its template go.
    await prisma.syncMetadata.deleteMany({
      where: { key: { in: [PREPROD_PAUSE_KEY, PREPROD_GENERATION_KEY] } },
    });
    await prisma.syncMetadata.createMany({
      data: [
        { key: PREPROD_PAUSE_KEY, cursorId: "open", lastSyncedAt: CLOCK },
        { key: PREPROD_GENERATION_KEY, cursorId: "7", lastSyncedAt: CLOCK },
      ],
    });
  }
}

async function seedNetwork(scope: NetworkScope, label: string) {
  const agentId = `fixture-result-agent-${scope.network}`;
  await scope.networkDb.agent.create({
    data: {
      id: agentId,
      name: `${label} Agent`,
      blockchainIdentifier: agentId,
      isShown: true,
      lastUptimeCheck: CLOCK,
      uptimeCount: 1,
      uptimeCheckCount: 1,
      pricing: { create: { pricingType: "FREE" } },
    },
  });
  await scope.networkDb.job.createMany({
    data: [
      {
        id: SAME,
        name: `${label} Job`,
        ownerId: scope.network === "mainnet" ? OWNER : OTHER,
        workspaceId,
      },
      {
        id: ELSEWHERE,
        name: `${label} elsewhere`,
        ownerId: OWNER,
        workspaceId: scope.network === "mainnet" ? workspaceId : OUTSIDE,
      },
    ].map((job) => ({
      organizationId: scope.network === "mainnet" ? ORG : null,
      agentId,
      agentJobId: job.id,
      jobType: "FREE" as const,
      createdAt: CLOCK,
      updatedAt: CLOCK,
      ...job,
    })),
  });
  await scope.networkDb.jobEvent.createMany({
    data: [
      { id: `${SAME}-done`, jobId: SAME, result: `${label} Job` },
      {
        id: `${ELSEWHERE}-done`,
        jobId: ELSEWHERE,
        result: `${label} elsewhere`,
      },
    ].map((event) => ({
      status: "COMPLETED" as const,
      createdAt: CLOCK,
      updatedAt: CLOCK,
      ...event,
    })),
  });
}

async function turn(turnId: string, network: Network, status = "RUNNING") {
  return prisma.sokoBotTurn.create({
    data: {
      id: turnId,
      network,
      ...(network === "preprod" ? { preprodGeneration: 7 } : {}),
      workspaceId,
      sokoBotId: BOT,
      requestedByUserId: OWNER,
      source: "CHAT",
      clientTurnId: `result-${turnId}`,
      userMessage: "Show the Job",
      versionId: "v21",
      eveSessionId: `session-${turnId}`,
      status: status as "RUNNING" | "COMPLETED",
      deadlineAt: END,
      leaseExpiresAt: END,
      capabilityNames: ["preview_result"],
      contextSnapshot: {
        create: {
          generatedAt: CLOCK,
          schemaVersion: 1,
          hash: "test-snapshot",
          packet: {
            memory: { version: 0 },
            trigger: { askedBy: { kind: "OWNER" } },
          },
          byteSize: 0,
          tokenEstimate: 0,
          counts: {},
          omissions: {},
        },
      },
    },
  });
}

/**
 * The Organization may use Preprod while `work` runs, as a Preprod turn's
 * tool call and settlement require of its asker (30-3); a viewer's access is
 * set by each case.
 */
async function withTurnAccess<T>(work: () => Promise<T>): Promise<T> {
  const { preprodEnabled } = await prisma.organization.findUniqueOrThrow({
    where: { id: ORG },
    select: { preprodEnabled: true },
  });
  await prisma.organization.update({
    where: { id: ORG },
    data: { preprodEnabled: true },
  });
  try {
    return await work();
  } finally {
    await prisma.organization.update({
      where: { id: ORG },
      data: { preprodEnabled },
    });
  }
}

async function previewTool(turnId: string, jobId: string) {
  const runtimeRoutes = (await import("@/routes/v1/soko-bot-runtime")).default;
  const response = await withTurnAccess(async () =>
    runtimeRoutes.request(`/turns/${turnId}/tools/preview_result`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        [SOKO_BOT_TURN_TOKEN_HEADER]: issueTurnToken({
          turnId,
          sessionId: `session-${turnId}`,
          expiresAt: END.getTime(),
        }),
      },
      body: JSON.stringify({
        input: { reference: ref(jobId) },
        toolCallId: `preview-${jobId}`,
      }),
    }),
  );
  const text = await response.text();
  expect(response.status, text).toBe(200);
  return JSON.parse(text).result.result;
}

async function app() {
  const { OpenAPIHonoWithAuth } = await import("@/lib/hono");
  const routes = new OpenAPIHonoWithAuth({ includeWorkspaceContext: true });
  (await import("@/routes/v1/chats/rooms/[id]/message-results/get")).default(
    routes,
  );
  (
    await import(
      "@/routes/v1/chats/rooms/[id]/messages/[messageId]/results/get"
    )
  ).default(routes);
  const results = await import(
    "@/routes/v1/soko-bots/me/turns/[turnId]/results/get"
  );
  results.default(routes);
  results.mountById(routes);
  routes.onError((await import("@/helpers/error-handler")).errorHandler);
  return routes;
}

type Routes = Awaited<ReturnType<typeof app>>;

/** A GET as the fixture caller, naming `network` in the header when given. */
async function get(routes: Routes, path: string, network?: Network) {
  const response = await routes.request(path, {
    headers: {
      "x-organization-slug": "result-network",
      ...(network ? { [NETWORK_HEADER]: network } : {}),
    },
  });
  return { status: response.status, body: await response.text() };
}

async function getJson(routes: Routes, path: string, network?: Network) {
  const { status, body } = await get(routes, path, network);
  expect(status, body).toBe(200);
  return JSON.parse(body).data;
}

/** A recorded `preview_result` call of a turn, with `result` as stored. */
async function recordPreview(turnId: string, result: unknown, n: number) {
  await prisma.sokoBotToolCall.create({
    data: {
      turnId,
      toolCallId: `preview-${n}`,
      capability: "preview_result",
      inputHash: `fixture-preview-${n}`,
      input: {},
      result: result as object,
      status: "COMPLETED",
      verification: "LOCAL_TRANSACTION",
      disposition: "APPLIED",
      createdAt: CLOCK,
      committedAt: CLOCK,
    },
  });
}

/** Room messages of the bot, each with its snapshots and the turn that posted it. */
async function postMessages(
  messages: { id: string; snapshots: unknown[]; turnId?: string }[],
) {
  await prisma.chatRoomMessage.createMany({
    data: messages.map((message) => ({
      id: message.id,
      roomId: ROOM,
      senderSokoBotId: BOT,
      content: "Here it is",
      metadata: {
        [RESULT_SNAPSHOTS_KEY]: message.snapshots,
        ...(message.turnId ? { soko_bot: { turn_id: message.turnId } } : {}),
      } as object,
      createdAt: CLOCK,
    })),
  });
}

interface PlanNode {
  "Relation Name"?: string;
  Schema?: string;
  Output?: string[];
  Plans?: PlanNode[];
}
const planNodes = (node: PlanNode): PlanNode[] => [
  node,
  ...(node.Plans ?? []).flatMap(planNodes),
];

/**
 * The tables the recorded statements read or write, as PostgreSQL plans them
 * (`schema.table`), not as their text spells them, and what each statement on
 * a Preprod table returns (its plan's output columns).
 */
async function plannedStatements(recorded: {
  texts: string[];
  statements: unknown[][];
}) {
  const { Client } = await import("pg");
  const client = new Client({ connectionString: process.env.DATABASE_URL });
  await client.connect();
  try {
    const tables = new Set<string>();
    const preprodReads: { tables: string[]; output: string[] }[] = [];
    for (const [index, sql] of recorded.texts.entries()) {
      if (!/^\s*(SELECT|WITH|UPDATE|INSERT|DELETE)\b/i.test(sql)) continue;
      // Planned only, never run: a write here would change the fixture.
      const { rows } = await client.query(
        `EXPLAIN (VERBOSE, FORMAT JSON) ${sql}`,
        recorded.statements[index],
      );
      const plan: PlanNode = rows[0]["QUERY PLAN"][0].Plan;
      const own = planNodes(plan).flatMap((node) =>
        node["Relation Name"]
          ? [`${node.Schema}.${node["Relation Name"]}`]
          : [],
      );
      for (const table of own) tables.add(table);
      const preprod = own.filter((table) => table.startsWith("preprod."));
      if (preprod.length > 0)
        preprodReads.push({ tables: preprod, output: plan.Output ?? [] });
    }
    return { tables, preprodReads };
  } finally {
    await client.end();
  }
}

async function targetTables(recorded: {
  texts: string[];
  statements: unknown[][];
}) {
  return (await plannedStatements(recorded)).tables;
}

/** The statements `run` sends and the tables they target. */
async function recordedRun<T>(run: () => Promise<T>) {
  const { recordStatements } = await import("@/test/record-statements");
  const recorded = recordStatements();
  let outcome: T;
  try {
    outcome = await run();
  } finally {
    recorded.restore();
  }
  const { tables, preprodReads } = await plannedStatements(recorded);
  return { outcome, count: recorded.texts.length, tables, preprodReads };
}

/**
 * No Preprod Job data was read: at most the Job read check (`requireJobRead`'s
 * shape), which returns only each Job's id and Workspace.
 */
function readsNoPreprodJobData(run: {
  preprodReads: { tables: string[]; output: string[] }[];
}) {
  for (const read of run.preprodReads) {
    expect(read.tables).toEqual(["preprod.Job"]);
    expect(read.output).toEqual(["j.id", 'j."workspaceId"']);
  }
  expect(run.preprodReads.length).toBeLessThanOrEqual(1);
}

/** Each card exactly as the documented response schema returns it. */
async function expectDocumented(cards: unknown[]) {
  const { chatResultPreviewSchema } = await import(
    "@/schemas/chat-result-preview.schema"
  );
  expect(cards).toEqual(
    cards.map((card) => chatResultPreviewSchema.parse(card)),
  );
}

/** Changes a Job's live name and output after its card was recorded. */
async function changeJob(
  scope: NetworkScope,
  jobId: string,
  change: { name: string; result: string },
) {
  await scope.networkDb.job.update({
    where: { id: jobId },
    data: { name: change.name },
  });
  await scope.networkDb.jobEvent.update({
    where: { id: `${jobId}-done` },
    data: { result: change.result },
  });
}

/** A Job card's live part: the summary of the Job's result on its Network. */
function titles(previews: { state: string; summary?: string | null }[]) {
  return previews.map((preview) =>
    preview.state === "available" ? preview.summary : preview.state,
  );
}

const basePath = new URL("./chat-result-network.base.json", import.meta.url);

interface Observation {
  outcome: unknown;
  statements: { text: string; binds: unknown[] }[];
}
interface ComparableObservation extends Observation {
  digest: string;
}

/**
 * Two runs' observations side by side: ids the fixture did not choose become
 * `<id n>`, Dates and BigInts their JSON text. A read's cards hydrate at once,
 * so its statements are compared as a multiset (sorted); the settlement's one
 * transaction keeps its order.
 */
function comparable(observed: Record<string, Observation>) {
  const uuid = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g;
  const json = (value: unknown, text: (value: string) => string): unknown =>
    JSON.parse(
      JSON.stringify(value, (_key, inner) =>
        typeof inner === "bigint"
          ? inner.toString()
          : typeof inner === "string"
            ? text(inner)
            : inner,
      ),
    );
  const unnamed = (value: string) =>
    value.replace(uuid, (found) => (found.startsWith(PREFIX) ? found : "<id>"));
  const ids = new Map<string, string>();
  const numbered = (value: string) =>
    value.replace(uuid, (found) => {
      if (found.startsWith(PREFIX)) return found;
      if (!ids.has(found)) ids.set(found, `<id ${ids.size + 1}>`);
      return ids.get(found) ?? found;
    });
  return Object.fromEntries(
    Object.entries(observed).map(([name, { outcome, statements }]) => {
      const keyed = statements.map((statement) => ({
        statement,
        key: JSON.stringify(json(statement, unnamed)),
      }));
      if (name !== "settlement") keyed.sort(byKey);
      const sent = keyed.map(({ statement }) => ({
        text: statement.text,
        binds: json(statement.binds, numbered) as unknown[],
      }));
      return [
        name,
        {
          outcome: json(outcome, numbered),
          statements: sent,
          digest: digest(sent),
        },
      ];
    }),
  ) as Record<string, ComparableObservation>;
}

const byKey = (a: { key: string }, b: { key: string }) =>
  a.key < b.key ? -1 : a.key > b.key ? 1 : 0;

const digest = (statements: Observation["statements"]) =>
  createHash("sha256").update(JSON.stringify(statements)).digest("hex");

/** origin/main's turn lookup with the turn's Network read beside its id. */
function withTurnNetworkRead(statements: Observation["statements"]) {
  let changed = 0;
  const read = statements.map((statement) => {
    const text = statement.text.replace(
      /^SELECT ("\w+"\."soko_bot_turn")\."id" FROM /,
      (_match, table) => {
        changed += 1;
        return `SELECT ${table}."id", ${table}."network" FROM `;
      },
    );
    return { ...statement, text };
  });
  expect(changed).toBe(1);
  // In the order `comparable` sorts a read in (these carry no generated id).
  return read
    .map((statement) => ({ statement, key: JSON.stringify(statement) }))
    .sort(byKey)
    .map(({ statement }) => statement);
}

describe.runIf(Boolean(privateDatabase))(
  "Result cards on the Network that recorded them",
  () => {
    const mainnet = createNetworkScope("mainnet");
    let preprod: NetworkScope;

    beforeAll(async () => {
      vi.setSystemTime(CLOCK);
      await seedShared();
      await seedNetwork(mainnet, "Mainnet");
      if (onSplitLayout) {
        preprod = createNetworkScope("preprod");
        await seedNetwork(preprod, "Preprod");
      }
      fixture.caller = {
        actor: "user",
        authenticationMethod: "session",
        role: "user",
        userId: OWNER,
        organizationId: ORG,
      };
    }, 90_000);

    afterAll(async () => {
      try {
        vi.useRealTimers();
        await Promise.all(fixture.pools.map((pool) => pool.end()));
      } finally {
        vi.unstubAllEnvs();
        await privateDatabase?.drop();
      }
    });

    it("answers Mainnet's result reads as origin/main does, saved and live parts apart", async () => {
      const routes = await app();
      const { recordStatements } = await import("@/test/record-statements");
      const { prepareTurnActionResultPreviews } = await import(
        "./turn-action-result-previews.service"
      );
      const observed: Record<string, Observation> = {};
      async function observe(name: string, run: () => Promise<unknown>) {
        const recorded = recordStatements();
        try {
          const outcome = await run();
          observed[name] = {
            outcome,
            statements: recorded.texts.map((text, index) => ({
              text,
              binds: recorded.statements[index],
            })),
          };
        } finally {
          recorded.restore();
        }
      }
      await postMessages([
        { id: id(211), snapshots: [snapshot(SAME, id(311))] },
        { id: id(212), snapshots: [snapshot(ELSEWHERE, id(312))] },
      ]);
      const turnId = id(131);
      await turn(turnId, "mainnet");
      for (const [toolCallId, capability, targetId, result] of [
        ["hire", "hire_agent", ELSEWHERE, {}],
        // A recorded preview of the same Job keeps the settlement's card id.
        ["preview", "preview_result", null, snapshot(ELSEWHERE, id(313))],
      ] as const)
        await prisma.sokoBotToolCall.create({
          data: {
            turnId,
            toolCallId,
            capability,
            inputHash: `fixture-${toolCallId}`,
            input: {},
            targetId,
            result,
            status: "COMPLETED",
            verification: "LOCAL_TRANSACTION",
            disposition: "APPLIED",
            createdAt: CLOCK,
            committedAt: CLOCK,
          },
        });
      const settled = await prisma.sokoBotTurn.findUniqueOrThrow({
        where: { id: turnId },
        include: { sokoBot: { select: { userId: true } } },
      });
      await observe("settlement", () =>
        prisma.$transaction(async (tx) => {
          await prepareTurnActionResultPreviews(turnId, settled, mainnet, tx);
          return tx.sokoBotToolCall.findMany({
            where: { turnId, capability: "preview_result" },
            select: { toolCallId: true, result: true },
          });
        }),
      );
      await prisma.sokoBotTurn.update({
        where: { id: turnId },
        data: { status: "COMPLETED", completedAt: CLOCK },
      });
      // After every card was saved: a card shows its saved title and the
      // Job's live output, so the two parts tell apart on each mount.
      for (const jobId of [SAME, ELSEWHERE])
        await changeJob(mainnet, jobId, {
          name: `Renamed ${jobId}`,
          result: `Updated ${jobId}`,
        });
      try {
        await observe("batch", () =>
          get(
            routes,
            `/${ROOM}/message-results?messageIds=${id(211)},${id(212)}`,
          ),
        );
        await observe("message", () =>
          get(routes, `/${ROOM}/messages/${id(211)}/results`),
        );
        await observe("turn-results", () =>
          get(routes, `/me/turns/${turnId}/results`),
        );
        await observe("turn-results-by-id", () =>
          get(routes, `/${BOT}/turns/${turnId}/results`),
        );
        await observe("turn-results-mainnet", () =>
          get(routes, `/me/turns/${turnId}/results`, "mainnet"),
        );
      } finally {
        await changeJob(mainnet, SAME, {
          name: "Mainnet Job",
          result: "Mainnet Job",
        });
        await changeJob(mainnet, ELSEWHERE, {
          name: "Mainnet elsewhere",
          result: "Mainnet elsewhere",
        });
      }
      const recording = comparable(observed);
      const layout = onSplitLayout ? "split" : "today";
      if (process.env.RECORD_RESULT_NETWORK_BASE === "true") {
        const bases = existsSync(basePath)
          ? JSON.parse(readFileSync(basePath, "utf8"))
          : {};
        bases[layout] = recording;
        writeFileSync(basePath, `${JSON.stringify(bases, null, 2)}\n`);
      }
      const base: Record<string, ComparableObservation> = JSON.parse(
        readFileSync(basePath, "utf8"),
      )[layout];
      // Each mount shows the saved title beside the Job's updated output.
      const cards = (name: string) => {
        const body = JSON.parse(
          (recording[name].outcome as { body: string }).body,
        ).data;
        return (
          name === "batch" ? body.flatMap((m: never) => m["results"]) : body
        ).map(({ title, summary }: { title: string; summary: string }) => ({
          title,
          summary,
        }));
      };
      expect(cards("batch")).toEqual([
        { title: "Recorded title", summary: `Updated ${SAME}` },
        { title: "Recorded title", summary: `Updated ${ELSEWHERE}` },
      ]);
      expect(cards("message")).toEqual([
        { title: "Recorded title", summary: `Updated ${SAME}` },
      ]);
      for (const name of [
        "turn-results",
        "turn-results-by-id",
        "turn-results-mainnet",
      ])
        expect(cards(name), name).toEqual([
          { title: "Mainnet elsewhere", summary: `Updated ${ELSEWHERE}` },
        ]);
      // The outcomes are origin/main's. So are the statements, except that a
      // turn-results mount also reads its turn's Network.
      expect(Object.keys(recording)).toEqual(Object.keys(base));
      for (const [name, expected] of Object.entries(base)) {
        const actual = recording[name];
        expect(actual.outcome, name).toEqual(expected.outcome);
        const statements = name.startsWith("turn-results")
          ? withTurnNetworkRead(expected.statements)
          : expected.statements;
        expect(actual.statements, name).toEqual(statements);
        expect(actual.digest, name).toBe(digest(statements));
      }
      await prisma.sokoBotTurn.delete({ where: { id: turnId } });
      await prisma.chatRoomMessage.deleteMany({
        where: { id: { in: [id(211), id(212)] } },
      });
    });

    it("reads a card whose Network field is anything but the Preprod marker as origin/main does", async () => {
      const routes = await app();
      const { collectTurnResultSnapshots } = await import(
        "./chat-result-preview.service"
      );
      // origin/main ignored the field: each of these is a live Mainnet card.
      const values = ["mainnet", null, "Preprod", 7, {}, ""];
      await turn(id(191), "mainnet", "COMPLETED");
      await postMessages([
        {
          id: id(231),
          snapshots: values.map((network, n) => ({
            ...snapshot(SAME, id(331 + n)),
            network,
          })),
          turnId: id(191),
        },
      ]);
      const expected = values.map(() => "Mainnet Job");
      expect(
        titles(await getJson(routes, `/${ROOM}/messages/${id(231)}/results`)),
      ).toEqual(expected);
      expect(
        (
          await getJson(
            routes,
            `/${ROOM}/message-results?messageIds=${id(231)}`,
          )
        ).map((entry: { results: never[] }) => titles(entry.results)),
      ).toEqual([expected]);
      await recordPreview(
        id(191),
        { ...snapshot(SAME, id(337)), network: "mainnet" },
        1,
      );
      await recordPreview(
        id(191),
        { ...snapshot(ELSEWHERE, id(338)), network: null },
        2,
      );
      for (const mount of ["/me", `/${BOT}`])
        expect(
          titles(await getJson(routes, `${mount}/turns/${id(191)}/results`)),
        ).toEqual(["Mainnet Job", "Mainnet elsewhere"]);
      // Collected for a message as origin/main collected them: no field kept.
      for (const collected of await collectTurnResultSnapshots(id(191)))
        expect(collected).not.toHaveProperty("network");
      await prisma.chatRoomMessage.delete({ where: { id: id(231) } });
      await prisma.sokoBotTurn.delete({ where: { id: id(191) } });
    });

    it("touches a Mainnet card before hydration returns, as origin/main does", async () => {
      const { hydrateChatResultSnapshots, preloadChatResultHydration } =
        await import("./chat-result-preview.service");
      const card = snapshot(SAME, id(341)) as never as ChatResultSnapshot;
      const scope = await preloadChatResultHydration([card], OWNER);
      const order: string[] = [];
      const watched = {
        ...card,
        get data() {
          order.push("touch");
          return card.data;
        },
      };
      const pending = hydrateChatResultSnapshots([watched], OWNER, scope);
      order.push("promise");
      expect(titles(await pending)).toEqual(["Mainnet Job"]);
      expect(order.indexOf("touch")).toBeLessThan(order.indexOf("promise"));
    });

    it.runIf(onSplitLayout)(
      "tags a Preprod turn's reply whether it answers, fails or is cancelled, and never a Mainnet one",
      async () => {
        const { persistSokoBotChatTurn } = await import(
          "./soko-bot-chat.service"
        );
        let n = 0;
        for (const network of ["mainnet", "preprod"] as const)
          for (const status of ["COMPLETED", "FAILED", "CANCELLED"] as const) {
            n += 1;
            const asked = await prisma.chatRoomMessage.create({
              data: {
                id: id(600 + n),
                roomId: ROOM,
                senderUserId: OWNER,
                content: "@Result reader how is it going?",
                createdAt: CLOCK,
              },
            });
            const reply = await prisma.chatRoomMessage.create({
              data: {
                id: id(700 + n),
                roomId: ROOM,
                senderSokoBotId: BOT,
                content: "",
                createdAt: CLOCK,
              },
            });
            const mention = await prisma.chatRoomMention.create({
              data: {
                messageId: asked.id,
                sokoBotId: BOT,
                status: "sent",
                responseMessageId: reply.id,
                network,
                ...(network === "preprod" ? { preprodGeneration: 7 } : {}),
              },
            });
            const turnId = id(800 + n);
            await turn(turnId, network);
            await prisma.sokoBotTurn.update({
              where: { id: turnId },
              data: {
                status,
                finalAnswer: status === "COMPLETED" ? "All good." : null,
                chatMentionId: mention.id,
                chatResponseMessageId: reply.id,
                completedAt: CLOCK,
              },
            });
            // The asker keeps access, so a Preprod answer is published.
            await withTurnAccess(() =>
              prisma.$transaction((tx) => persistSokoBotChatTurn(turnId, tx)),
            );
            const { metadata, content } =
              await prisma.chatRoomMessage.findUniqueOrThrow({
                where: { id: reply.id },
                select: { metadata: true, content: true },
              });
            expect(content, `${network} ${status}`).toBe(
              status === "COMPLETED" ? "All good." : "",
            );
            const tag = (metadata as { soko_bot?: Record<string, unknown> })
              .soko_bot;
            expect(tag, `${network} ${status}`).toMatchObject({
              turn_id: turnId,
            });
            if (network === "preprod")
              expect(tag, status).toMatchObject({ network: "preprod" });
            else expect(tag, status).not.toHaveProperty("network");
          }
      },
    );

    it.runIf(onSplitLayout)(
      "tags a Preprod turn's live preview and leaves a Mainnet one untagged",
      async () => {
        await turn(id(101), "mainnet");
        const onMainnet = await previewTool(id(101), SAME);
        expect(onMainnet).not.toHaveProperty("network");
        expect(onMainnet.data).toMatchObject({ title: "Mainnet Job" });
        await prisma.sokoBotTurn.delete({ where: { id: id(101) } });

        await turn(id(102), "preprod");
        const onPreprod = await previewTool(id(102), SAME);
        expect(onPreprod).toMatchObject({
          network: "preprod",
          data: { title: "Preprod Job" },
        });
        const stored = await prisma.sokoBotToolCall.findFirstOrThrow({
          where: { turnId: id(102), capability: "preview_result" },
          select: { result: true },
        });
        expect(stored.result).toMatchObject({ network: "preprod" });
        await prisma.sokoBotTurn.delete({ where: { id: id(102) } });
      },
    );

    it.runIf(onSplitLayout)(
      "hydrates each passive message snapshot on its recorded Network",
      async () => {
        const routes = await app();
        // The Organization may use Preprod; the last step takes that away.
        await prisma.organization.update({
          where: { id: ORG },
          data: { preprodEnabled: true },
        });
        // The Preprod cards were posted by a Preprod turn.
        await turn(id(171), "preprod", "COMPLETED");
        const messages = [
          { id: id(201), snapshots: [snapshot(SAME, id(301))] },
          {
            id: id(202),
            snapshots: [snapshot(SAME, id(302), "preprod")],
            turnId: id(171),
          },
          {
            id: id(203),
            snapshots: [
              snapshot(ELSEWHERE, id(303)),
              snapshot(ELSEWHERE, id(304), "preprod"),
            ],
            turnId: id(171),
          },
        ];
        await postMessages(messages);
        const batch = await getJson(
          routes,
          `/${ROOM}/message-results?messageIds=${messages.map((m) => m.id).join(",")}`,
        );
        expect(
          Object.fromEntries(
            batch.map((entry: { messageId: string; results: never[] }) => [
              entry.messageId,
              titles(entry.results),
            ]),
          ),
        ).toEqual({
          [id(201)]: ["Mainnet Job"],
          [id(202)]: ["Preprod Job"],
          // Preprod's equal id is in another Workspace: no Mainnet fallback.
          [id(203)]: ["Mainnet elsewhere", "unavailable"],
        });
        for (const [messageId, expected] of [
          [id(201), ["Mainnet Job"]],
          [id(202), ["Preprod Job"]],
          [id(203), ["Mainnet elsewhere", "unavailable"]],
        ] as const)
          expect(
            titles(
              await getJson(routes, `/${ROOM}/messages/${messageId}/results`),
            ),
          ).toEqual(expected);

        // Core read the flag once; switch Preprod off where it keeps it.
        const env = (await import("@/config/env")).getEnv();
        env.NETWORK_PREPROD_ENABLED = false;
        try {
          expect(
            titles(
              await getJson(routes, `/${ROOM}/messages/${id(202)}/results`),
            ),
          ).toEqual(["unavailable"]);
          expect(
            titles(
              await getJson(routes, `/${ROOM}/messages/${id(201)}/results`),
            ),
          ).toEqual(["Mainnet Job"]);
        } finally {
          env.NETWORK_PREPROD_ENABLED = true;
        }

        // The room member reads the Preprod message: with Preprod access the
        // live card from the Preprod Job; without it only the saved snapshot,
        // and no statement reads a Preprod Job. Mainnet's cards stay live.
        const readsPreprodJob = () =>
          recordedRun(() =>
            getJson(routes, `/${ROOM}/messages/${id(202)}/results`),
          );
        const withAccess = await readsPreprodJob();
        expect(titles(withAccess.outcome)).toEqual(["Preprod Job"]);
        expect(withAccess.tables.has("preprod.jobEvent")).toBe(true);
        await prisma.organization.update({
          where: { id: ORG },
          data: { preprodEnabled: false },
        });
        const withoutAccess = await readsPreprodJob();
        expect(withoutAccess.outcome).toMatchObject([
          snapshot(SAME, id(302)).data,
        ]);
        await expectDocumented(withoutAccess.outcome);
        readsNoPreprodJobData(withoutAccess);
        expect(
          (
            await getJson(
              routes,
              `/${ROOM}/message-results?messageIds=${id(201)},${id(203)}`,
            )
          ).map((entry: { results: never[] }) => titles(entry.results)),
          // Preprod's Job of that id is in another Workspace: main's read
          // check fails, so not even the saved card shows.
        ).toEqual([["Mainnet Job"], ["Mainnet elsewhere", "unavailable"]]);
        await prisma.chatRoomMessage.deleteMany({
          where: { id: { in: messages.map((message) => message.id) } },
        });
        await prisma.sokoBotTurn.delete({ where: { id: id(171) } });
      },
    );

    it.runIf(onSplitLayout)(
      "hydrates a completed turn's results on that turn's Network on both mounts",
      async () => {
        const routes = await app();
        for (const [turnId, network, expected] of [
          [id(111), "mainnet", "Mainnet Job"],
          [id(112), "preprod", "Preprod Job"],
        ] as const) {
          await turn(turnId, network);
          await previewTool(turnId, SAME);
          await prisma.sokoBotTurn.update({
            where: { id: turnId },
            data: { status: "COMPLETED", completedAt: CLOCK },
          });
          for (const path of [
            `/me/turns/${turnId}/results`,
            `/${BOT}/turns/${turnId}/results`,
          ])
            expect(titles(await getJson(routes, path, network)), path).toEqual([
              expected,
            ]);
        }
      },
    );

    it.runIf(onSplitLayout)(
      "answers a turn-results request on the other Network as for a turn it cannot see",
      async () => {
        const routes = await app();
        await prisma.organization.update({
          where: { id: ORG },
          data: { preprodEnabled: true },
        });
        const turnId = id(141);
        await turn(turnId, "preprod");
        await previewTool(turnId, SAME);
        await prisma.sokoBotTurn.update({
          where: { id: turnId },
          data: { status: "COMPLETED", completedAt: CLOCK },
        });
        // Recorded as "Preprod Job"; the Job's live name and output move on.
        await changeJob(preprod, SAME, {
          name: "Renamed Preprod Job",
          result: "Updated Preprod result",
        });
        try {
          for (const mount of ["/me", `/${BOT}`]) {
            // What a mount answers for a turn it cannot see: no such turn.
            const unseen = await get(
              routes,
              `${mount}/turns/${id(149)}/results`,
            );
            expect(unseen.status).toBe(404);
            for (const network of ["mainnet", undefined] as const) {
              const { outcome, tables } = await recordedRun(() =>
                get(routes, `${mount}/turns/${turnId}/results`, network),
              );
              // The same answer but for the path it names.
              expect(
                {
                  ...outcome,
                  body: outcome.body.replace(turnId, id(149)),
                },
                `${mount} ${network}`,
              ).toEqual(unseen);
              expect(tables.has("preprod.Job")).toBe(false);
              expect(tables.has("mainnet.Job")).toBe(false);
            }
            // Its own Network: the saved title, the live output.
            expect(
              await getJson(
                routes,
                `${mount}/turns/${turnId}/results`,
                "preprod",
              ),
            ).toMatchObject([
              { title: "Preprod Job", summary: "Updated Preprod result" },
            ]);
          }
          // Not the owner's turn: the owner check answers first, on any Network.
          fixture.caller = { ...(fixture.caller as object), userId: OTHER };
          for (const network of ["preprod", "mainnet"] as const)
            expect(
              (await get(routes, `/me/turns/${turnId}/results`, network))
                .status,
            ).toBe(404);
        } finally {
          fixture.caller = { ...(fixture.caller as object), userId: OWNER };
          await changeJob(preprod, SAME, {
            name: "Preprod Job",
            result: "Preprod Job",
          });
          await prisma.sokoBotTurn.delete({ where: { id: turnId } });
        }
        // A Mainnet turn is not Preprod's either.
        await turn(id(142), "mainnet");
        await previewTool(id(142), SAME);
        await prisma.sokoBotTurn.update({
          where: { id: id(142) },
          data: { status: "COMPLETED", completedAt: CLOCK },
        });
        expect(
          (await get(routes, `/me/turns/${id(142)}/results`, "preprod")).status,
        ).toBe(404);
        expect(
          titles(
            await getJson(routes, `/me/turns/${id(142)}/results`, "mainnet"),
          ),
        ).toEqual(["Mainnet Job"]);
        await prisma.sokoBotTurn.delete({ where: { id: id(142) } });
        await prisma.organization.update({
          where: { id: ORG },
          data: { preprodEnabled: false },
        });
      },
    );

    it.runIf(onSplitLayout)(
      "reads a turn's cards on the turn's Network whatever their tag says",
      async () => {
        const routes = await app();
        await prisma.organization.update({
          where: { id: ORG },
          data: { preprodEnabled: true },
        });
        // A Mainnet turn's card tagged Preprod, a Preprod turn's card untagged.
        await turn(id(151), "mainnet", "COMPLETED");
        await recordPreview(id(151), snapshot(SAME, id(351), "preprod"), 1);
        await turn(id(152), "preprod", "COMPLETED");
        await recordPreview(id(152), snapshot(SAME, id(352)), 1);
        for (const mount of ["/me", `/${BOT}`]) {
          const mainnetTurn = await recordedRun(() =>
            getJson(routes, `${mount}/turns/${id(151)}/results`),
          );
          expect(titles(mainnetTurn.outcome)).toEqual(["Mainnet Job"]);
          expect(mainnetTurn.tables.has("preprod.Job")).toBe(false);
          expect(
            (await get(routes, `${mount}/turns/${id(151)}/results`, "preprod"))
              .status,
          ).toBe(404);
          const preprodTurn = await recordedRun(() =>
            getJson(routes, `${mount}/turns/${id(152)}/results`, "preprod"),
          );
          expect(titles(preprodTurn.outcome)).toEqual(["Preprod Job"]);
          expect(preprodTurn.tables.has("mainnet.Job")).toBe(false);
          expect(
            (await get(routes, `${mount}/turns/${id(152)}/results`, "mainnet"))
              .status,
          ).toBe(404);
        }
        await prisma.sokoBotTurn.deleteMany({
          where: { id: { in: [id(151), id(152)] } },
        });
        await prisma.organization.update({
          where: { id: ORG },
          data: { preprodEnabled: false },
        });
      },
    );

    it.runIf(onSplitLayout)(
      "shows a room's Preprod card live only to Preprod access on a request that does not name Mainnet",
      async () => {
        const routes = await app();
        await prisma.organization.update({
          where: { id: ORG },
          data: { preprodEnabled: true },
        });
        await turn(id(161), "preprod", "COMPLETED");
        await turn(id(162), "mainnet", "COMPLETED");
        await postMessages([
          // A Preprod turn's card.
          {
            id: id(221),
            snapshots: [snapshot(SAME, id(321), "preprod")],
            turnId: id(161),
          },
          // A Mainnet turn's card with a Preprod tag: the turn decides.
          {
            id: id(222),
            snapshots: [snapshot(SAME, id(322), "preprod")],
            turnId: id(162),
          },
          // A tag no turn backs: no check can pass, so unavailable.
          { id: id(223), snapshots: [snapshot(SAME, id(323), "preprod")] },
        ]);
        await changeJob(preprod, SAME, {
          name: "Renamed Preprod Job",
          result: "Updated Preprod result",
        });
        const saved = (previewId: string) =>
          snapshot(SAME, previewId, "preprod").data;
        const batch = `/${ROOM}/message-results?messageIds=${id(221)},${id(222)},${id(223)}`;
        try {
          for (const network of [undefined, "preprod"] as const) {
            const live = await recordedRun(() =>
              getJson(routes, batch, network),
            );
            expect(
              live.outcome.map((entry: { results: never[] }) => entry.results),
              network,
            ).toMatchObject([
              [{ title: "Recorded title", summary: "Updated Preprod result" }],
              [{ title: "Recorded title", summary: "Mainnet Job" }],
              [{ id: id(323), state: "unavailable" }],
            ]);
            expect(live.tables.has("preprod.Job")).toBe(true);
          }
          // A request that names Mainnet is a viewer without Preprod access.
          const named = await recordedRun(() =>
            getJson(routes, batch, "mainnet"),
          );
          expect(
            named.outcome.map((entry: { results: never[] }) => entry.results),
          ).toMatchObject([
            [saved(id(321))],
            [
              expect.objectContaining({
                title: "Recorded title",
                summary: "Mainnet Job",
              }),
            ],
            [{ id: id(323), state: "unavailable" }],
          ]);
          readsNoPreprodJobData(named);
          const single = await recordedRun(() =>
            getJson(routes, `/${ROOM}/messages/${id(221)}/results`, "mainnet"),
          );
          expect(single.outcome).toMatchObject([saved(id(321))]);
          await expectDocumented(single.outcome);
          readsNoPreprodJobData(single);
          expect(
            await getJson(routes, `/${ROOM}/messages/${id(221)}/results`),
          ).toMatchObject([{ summary: "Updated Preprod result" }]);
        } finally {
          await changeJob(preprod, SAME, {
            name: "Preprod Job",
            result: "Preprod Job",
          });
          await prisma.chatRoomMessage.deleteMany({
            where: { id: { in: [id(221), id(222), id(223)] } },
          });
          await prisma.sokoBotTurn.deleteMany({
            where: { id: { in: [id(161), id(162)] } },
          });
          await prisma.organization.update({
            where: { id: ORG },
            data: { preprodEnabled: false },
          });
        }
      },
    );

    it.runIf(onSplitLayout)(
      "asks a page's Preprod access once, whatever the number of its tagged cards",
      async () => {
        const routes = await app();
        await turn(id(181), "preprod", "COMPLETED");
        const sizes = [1, 20, 50];
        const pages = sizes.map((size, page) =>
          Array.from({ length: size }, (_, n) => ({
            id: id(1000 + page * 100 + n),
            snapshots: [snapshot(SAME, id(2000 + page * 100 + n), "preprod")],
            turnId: id(181),
          })),
        );
        await postMessages(pages.flat());
        const counts = async () => {
          const result: number[] = [];
          for (const page of pages) {
            const run = await recordedRun(() =>
              getJson(
                routes,
                `/${ROOM}/message-results?messageIds=${page.map((m) => m.id).join(",")}`,
              ),
            );
            expect(run.outcome).toHaveLength(page.length);
            result.push(run.count);
            readsNoPreprodJobData(run);
          }
          return result;
        };
        // Without Preprod access every card is saved: the page costs the same.
        const denied = await counts();
        expect(new Set(denied).size, String(denied)).toBe(1);
        // With it, only each card's own Preprod Job reads grow with the page.
        await prisma.organization.update({
          where: { id: ORG },
          data: { preprodEnabled: true },
        });
        const { recordStatements } = await import("@/test/record-statements");
        const accessStatements: number[] = [];
        for (const page of pages) {
          const recorded = recordStatements();
          try {
            await getJson(
              routes,
              `/${ROOM}/message-results?messageIds=${page.map((m) => m.id).join(",")}`,
            );
          } finally {
            recorded.restore();
          }
          let access = 0;
          for (const [index, text] of recorded.texts.entries()) {
            const tables = await targetTables({
              texts: [text],
              statements: [recorded.statements[index]],
            });
            if (tables.has("shared.user") || tables.has("shared.organization"))
              access += 1;
          }
          accessStatements.push(access);
        }
        expect(new Set(accessStatements).size, String(accessStatements)).toBe(
          1,
        );
        await prisma.organization.update({
          where: { id: ORG },
          data: { preprodEnabled: false },
        });
        await prisma.chatRoomMessage.deleteMany({
          where: { id: { in: pages.flat().map((message) => message.id) } },
        });
        await prisma.sokoBotTurn.delete({ where: { id: id(181) } });
      },
    );

    it.runIf(onSplitLayout)(
      "shows a Preprod Job card's saved snapshot only where origin/main's checks pass, and fails closed",
      async () => {
        const routes = await app();
        // The viewer has no Preprod access: at most the saved card.
        await turn(id(185), "preprod", "COMPLETED");
        const parent = await prisma.task.create({
          data: {
            name: "Parent",
            status: "DRAFT",
            ownerId: OTHER,
            creatorUserId: OTHER,
            organizationId: ORG,
            workspaceId,
          },
          select: { id: true },
        });
        await preprod.networkDb.job.create({
          data: {
            id: GONE,
            name: "Preprod only",
            ownerId: OWNER,
            workspaceId,
            agentId: "fixture-result-agent-preprod",
            agentJobId: GONE,
            jobType: "FREE",
            createdAt: CLOCK,
            updatedAt: CLOCK,
          },
        });
        const outside = {
          ...snapshot(ELSEWHERE, id(372), "preprod"),
          workspaceId: OUTSIDE,
        };
        await postMessages([
          {
            id: id(241),
            snapshots: [snapshot(SAME, id(371), "preprod")],
            turnId: id(185),
          },
          // A Workspace the viewer is not a member of (Preprod's Job is there).
          { id: id(242), snapshots: [outside], turnId: id(185) },
          {
            id: id(243),
            snapshots: [snapshot(GONE, id(373), "preprod")],
            turnId: id(185),
          },
        ]);
        const read = async (messageId: string) => {
          const run = await recordedRun(() =>
            getJson(routes, `/${ROOM}/messages/${messageId}/results`),
          );
          await expectDocumented(run.outcome);
          readsNoPreprodJobData(run);
          return run.outcome.map((card: { state: string; title?: string }) =>
            card.state === "available" ? card.title : card.state,
          );
        };
        const env = (await import("@/config/env")).getEnv();
        const control = (key: string, cursorId: string) =>
          prisma.syncMetadata.update({ where: { key }, data: { cursorId } });
        try {
          expect(await read(id(241))).toEqual(["Recorded title"]);
          expect(await read(id(242))).toEqual(["unavailable"]);
          expect(await read(id(243))).toEqual(["Recorded title"]);
          // With Preprod access the non-member gets no more.
          await prisma.organization.update({
            where: { id: ORG },
            data: { preprodEnabled: true },
          });
          expect(await read(id(242))).toEqual(["unavailable"]);
          await prisma.organization.update({
            where: { id: ORG },
            data: { preprodEnabled: false },
          });
          // Moved to another Workspace after the card was saved.
          await preprod.networkDb.job.update({
            where: { id: SAME },
            data: { workspaceId: OUTSIDE },
          });
          expect(await read(id(241))).toEqual(["unavailable"]);
          await preprod.networkDb.job.update({
            where: { id: SAME },
            data: { workspaceId, taskId: parent.id },
          });
          // Under a parent Task: shown while the Task is public, not once it
          // is another person's private one.
          expect(await read(id(241))).toEqual(["Recorded title"]);
          await prisma.task.update({
            where: { id: parent.id },
            data: { visibility: "PRIVATE" },
          });
          expect(await read(id(241))).toEqual(["unavailable"]);
          // Deleting the Task leaves the Job without a parent (its key sets
          // `taskId` null), so main's check passes, as it does for a live read.
          await prisma.task.delete({ where: { id: parent.id } });
          await expect(
            preprod.networkDb.job.findUniqueOrThrow({
              where: { id: SAME },
              select: { taskId: true },
            }),
          ).resolves.toEqual({ taskId: null });
          expect(await read(id(241))).toEqual(["Recorded title"]);
          // Paused, a new generation, Preprod off: no check is made.
          await control(PREPROD_PAUSE_KEY, "paused");
          expect(await read(id(241))).toEqual(["unavailable"]);
          await control(PREPROD_PAUSE_KEY, "open");
          await control(PREPROD_GENERATION_KEY, "8");
          expect(await read(id(241))).toEqual(["unavailable"]);
          await control(PREPROD_GENERATION_KEY, "7");
          env.NETWORK_PREPROD_ENABLED = false;
          try {
            expect(await read(id(241))).toEqual(["unavailable"]);
          } finally {
            env.NETWORK_PREPROD_ENABLED = true;
          }
          // The Job row is gone (a Preprod reset).
          await preprod.networkDb.job.delete({ where: { id: GONE } });
          expect(await read(id(243))).toEqual(["unavailable"]);
        } finally {
          await control(PREPROD_PAUSE_KEY, "open");
          await control(PREPROD_GENERATION_KEY, "7");
          await preprod.networkDb.job.update({
            where: { id: SAME },
            data: { workspaceId, taskId: null },
          });
          await preprod.networkDb.job.deleteMany({ where: { id: GONE } });
          await prisma.task.deleteMany({ where: { id: parent.id } });
          await prisma.chatRoomMessage.deleteMany({
            where: { id: { in: [id(241), id(242), id(243)] } },
          });
          await prisma.sokoBotTurn.delete({ where: { id: id(185) } });
        }
      },
    );

    it.runIf(onSplitLayout)(
      "reads a Preprod turn's shared-row cards untagged, under origin/main's checks",
      async () => {
        const routes = await app();
        const [mine, secret] = await Promise.all(
          [
            { name: "Owner's Task", ownerId: OWNER, visibility: "PUBLIC" },
            { name: "Other's secret", ownerId: OTHER, visibility: "PRIVATE" },
          ].map((task) =>
            prisma.task.create({
              data: {
                ...task,
                visibility: task.visibility as "PUBLIC" | "PRIVATE",
                status: "DRAFT",
                creatorUserId: task.ownerId,
                organizationId: ORG,
                workspaceId,
              },
              select: { id: true },
            }),
          ),
        );
        // The live preview of a Preprod turn tags only a Job card.
        await turn(id(186), "preprod");
        const runtimeRoutes = (await import("@/routes/v1/soko-bot-runtime"))
          .default;
        const response = await withTurnAccess(async () =>
          runtimeRoutes.request(`/turns/${id(186)}/tools/preview_result`, {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              [SOKO_BOT_TURN_TOKEN_HEADER]: issueTurnToken({
                turnId: id(186),
                sessionId: `session-${id(186)}`,
                expiresAt: END.getTime(),
              }),
            },
            body: JSON.stringify({
              input: { reference: { kind: "task", id: mine.id } },
              toolCallId: "preview-task",
            }),
          }),
        );
        expect(response.status).toBe(200);
        expect((await response.json()).result.result).not.toHaveProperty(
          "network",
        );
        // A stored Preprod tag on another person's private Task changes
        // nothing: the viewer gets main's answer, unavailable.
        const tagged = {
          ...snapshot(SAME, id(381), "preprod"),
          reference: { kind: "task", id: secret.id },
          data: { ...snapshot(SAME, id(381)).data, kind: "task" },
        };
        await prisma.sokoBotTurn.update({
          where: { id: id(186) },
          data: { status: "COMPLETED", completedAt: CLOCK },
        });
        await postMessages([
          { id: id(251), snapshots: [tagged], turnId: id(186) },
        ]);
        try {
          for (const access of [false, true]) {
            await prisma.organization.update({
              where: { id: ORG },
              data: { preprodEnabled: access },
            });
            const cards = await getJson(
              routes,
              `/${ROOM}/messages/${id(251)}/results`,
            );
            expect(cards, String(access)).toEqual([
              { id: id(381), state: "unavailable" },
            ]);
          }
        } finally {
          await prisma.organization.update({
            where: { id: ORG },
            data: { preprodEnabled: false },
          });
          await prisma.chatRoomMessage.delete({ where: { id: id(251) } });
          await prisma.sokoBotTurn.delete({ where: { id: id(186) } });
          await prisma.task.deleteMany({
            where: { id: { in: [mine.id, secret.id] } },
          });
        }
      },
    );

    it.runIf(onSplitLayout)(
      "settles a turn while Preprod is paused: Mainnet unaffected, a Preprod turn once",
      async () => {
        const { SokoBotControlPlane } = await import(
          "./soko-bot-control-plane.service"
        );
        const settle = (turnId: string) =>
          new SokoBotControlPlane()["settleTurn"]({
            turnId,
            status: "COMPLETED",
            leaseToken: `lease-${turnId}`,
          });
        const task = await prisma.task.create({
          data: {
            name: "Settled Task",
            status: "DRAFT",
            ownerId: OWNER,
            creatorUserId: OWNER,
            organizationId: ORG,
            workspaceId,
          },
          select: { id: true },
        });
        const usage = () =>
          mainnet.networkDb.sokoBotUsage.count({ where: { sokoBotId: BOT } });
        // The Organization's Mainnet wallet pays for either Network's turn.
        const wallet = { organizationId: ORG, userId: null };
        await mainnet.networkDb.transaction.create({
          data: {
            ...wallet,
            amount: 1_000_000_000_000_000n,
            sourceCreditBucket: {
              create: { ...wallet, amount: 1_000_000_000_000_000n },
            },
          },
        });
        await prisma.syncMetadata.update({
          where: { key: PREPROD_PAUSE_KEY },
          data: { cursorId: "paused" },
        });
        try {
          for (const [turnId, network] of [
            [id(195), "mainnet"],
            [id(196), "preprod"],
          ] as const) {
            await turn(turnId, network);
            await prisma.sokoBotTurn.update({
              where: { id: turnId },
              // The model ran: settlement charges what it cost.
              data: {
                leaseToken: `lease-${turnId}`,
                finalAnswer: "Done.",
                costUsdMicros: 10_000n,
              },
            });
            await prisma.sokoBotToolCall.create({
              data: {
                turnId,
                toolCallId: "create",
                capability: "create_task",
                inputHash: "fixture-create",
                input: {},
                targetId: task.id,
                result: {},
                status: "COMPLETED",
                verification: "LOCAL_TRANSACTION",
                disposition: "APPLIED",
                createdAt: CLOCK,
                committedAt: CLOCK,
              },
            });
            await recordPreview(
              turnId,
              snapshot(
                SAME,
                id(390),
                network === "preprod" ? "preprod" : undefined,
              ),
              1,
            );
          }
          // A Mainnet turn's settlement reads no Preprod control: a pause
          // cannot fail it.
          const before = await usage();
          const onMainnet = await recordedRun(() => settle(id(195)));
          expect(onMainnet.outcome).toBe(true);
          expect(onMainnet.tables.has("shared.sync_metadata")).toBe(false);
          const charged = await usage();
          expect(charged).toBe(before + 1);
          // A Preprod turn whose model answered settles once while paused
          // (30-3, coordinator's correction of decision e): its answer is
          // kept and charged on Mainnet exactly as a Mainnet turn's, shared
          // cards are prepared and its Job card keeps what it recorded.
          expect(await withTurnAccess(() => settle(id(196)))).toBe(true);
          expect(await usage()).toBe(charged + 1);
          const settled = await prisma.sokoBotTurn.findUniqueOrThrow({
            where: { id: id(196) },
            select: { status: true },
          });
          expect(settled.status).toBe("COMPLETED");
          const cards = await prisma.sokoBotToolCall.findMany({
            where: { turnId: id(196), capability: "preview_result" },
            select: { result: true },
            orderBy: { toolCallId: "asc" },
          });
          expect(cards.map(({ result }) => result)).toEqual([
            expect.not.objectContaining({ network: expect.anything() }),
            snapshot(SAME, id(390), "preprod"),
          ]);
          expect(
            (cards[0]?.result as { reference: unknown }).reference,
          ).toEqual({ kind: "task", id: task.id });
          // After the pause, a retry changes nothing and charges nothing.
          await prisma.syncMetadata.update({
            where: { key: PREPROD_PAUSE_KEY },
            data: { cursorId: "open" },
          });
          expect(await withTurnAccess(() => settle(id(196)))).toBe(false);
          expect(await usage()).toBe(charged + 1);
        } finally {
          await prisma.syncMetadata.update({
            where: { key: PREPROD_PAUSE_KEY },
            data: { cursorId: "open" },
          });
          await prisma.sokoBotTurn.deleteMany({
            where: { id: { in: [id(195), id(196)] } },
          });
          await prisma.task.delete({ where: { id: task.id } });
        }
      },
    );

    it.runIf(onSplitLayout)(
      "authorizes a Preprod turn's settled Job inside the settlement transaction",
      async () => {
        const { prepareTurnActionResultPreviews } = await import(
          "./turn-action-result-previews.service"
        );
        for (const [turnId, network, scope, expected] of [
          [id(121), "mainnet", mainnet, "Mainnet elsewhere"],
          [id(122), "preprod", preprod, "Moved inside the settlement"],
        ] as const) {
          await turn(turnId, network);
          await prisma.sokoBotToolCall.create({
            data: {
              turnId,
              toolCallId: "hire",
              capability: "hire_agent",
              inputHash: "fixture-hire",
              input: {},
              targetId: ELSEWHERE,
              status: "COMPLETED",
              verification: "LOCAL_TRANSACTION",
              disposition: "APPLIED",
              createdAt: CLOCK,
              committedAt: CLOCK,
            },
          });
          const settled = await prisma.sokoBotTurn.findUniqueOrThrow({
            where: { id: turnId },
            include: { sokoBot: { select: { userId: true } } },
          });
          const recorded = await prisma
            .$transaction(async (tx) => {
              // Uncommitted: only a read on this transaction's connection finds
              // Preprod's Job in the owner's Workspace.
              if (network === "preprod")
                await tx.$executeRaw`
              UPDATE ${scope.networkTable("Job")}
              SET name = 'Moved inside the settlement',
                  "workspaceId" = ${workspaceId}::uuid
              WHERE id = ${ELSEWHERE}
            `;
              await prepareTurnActionResultPreviews(turnId, settled, scope, tx);
              const call = await tx.sokoBotToolCall.findFirstOrThrow({
                where: { turnId, capability: "preview_result" },
                select: { result: true },
              });
              throw new RolledBack(call.result);
            })
            .catch((error: unknown) => {
              if (!(error instanceof RolledBack)) throw error;
              return error.value as Record<string, unknown>;
            });
          expect(recorded).toMatchObject({
            ...(network === "preprod" ? { network: "preprod" } : {}),
            data: { title: expected },
          });
          if (network === "mainnet")
            expect(recorded).not.toHaveProperty("network");
        }
        await expect(
          preprod.networkDb.job.findUniqueOrThrow({
            where: { id: ELSEWHERE },
            select: { name: true, workspaceId: true },
          }),
        ).resolves.toEqual({ name: "Preprod elsewhere", workspaceId: OUTSIDE });
      },
    );
  },
);

class RolledBack extends Error {
  constructor(readonly value?: unknown) {
    super("rolled back");
  }
}
