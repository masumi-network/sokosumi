import { inspectParityStatements } from "@/test/network-statement-invariants";
import {
  comparingRecordedSql,
  expectRecordedParity,
  recordingBaseline,
  sqlFieldsFor,
  withoutRecordedFields,
  writeRecordedBaseline,
} from "@/test/parity-baseline";
/**
 * A result card reads the Network that recorded it, on a real PostgreSQL with
 * equal Job ids on Mainnet and Preprod: the live preview tags a Preprod Job
 * card with its parent Task at capture, and a Preprod turn's settlement
 * authorizes its Job inside the settlement transaction. A Preprod card reads
 * live only on a Preprod request the Network middleware let through; any other
 * request reads no Preprod table and gets the saved card under checks on
 * shared rows only. The turn-result mounts read every card of a turn on the
 * stored turn's Network. Only the exact Preprod marker is special.
 * RUN_DATABASE_INTEGRATION_TESTS=true DATABASE_URL=postgresql://… DATABASE_SCHEMA_SHARED=shared DATABASE_SCHEMA_MAINNET=mainnet DATABASE_SCHEMA_PREPROD=preprod pnpm --filter core test src/services/chat-result-network.postgres.test.ts
 *
 * Mainnet's statements and bodies are compared with
 * `chat-result-network.base.json`, which the first test wrote on each layout
 * while it ran on `origin/main`'s code (`RECORD_RESULT_NETWORK_BASE=true`,
 * then `pnpm exec biome format --write` on the file).
 */
import "@hono/zod-openapi";

import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { sharedTable } from "@sokosumi/database/sql-tables";
import { SOKO_BOT_TURN_TOKEN_HEADER } from "@sokosumi/soko-bot";
import type { Pool } from "pg";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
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

/** Parse and read order of the room GETs (`ordering.enabled` while observed). */
const ordering = vi.hoisted(() => ({ enabled: false, events: [] as string[] }));
vi.mock("@/helpers/chat-result-metadata", async (load) => {
  const actual = await load<typeof import("@/helpers/chat-result-metadata")>();
  return {
    ...actual,
    readMessageResultSnapshots: (
      ...args: Parameters<typeof actual.readMessageResultSnapshots>
    ) => {
      if (ordering.enabled) {
        ordering.events.push("parse");
        queueMicrotask(() => ordering.events.push("microtask"));
      }
      return actual.readMessageResultSnapshots(...args);
    },
  };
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
  Sandbox: {
    get: async () => ({
      status: "running",
      stop: async () => ({ status: "stopped" }),
    }),
  },
  Drive: {},
}));

const OWNER = "fixture:result-network:owner";
const OTHER = "fixture:result-network:other";
const ORG = "fixture:result-network";
/** On both Networks, with a different name and creator on Preprod. */
const SAME = "fixture-result-job-on-both";
/** On Mainnet in the owner's Workspace, on Preprod in another one. */
const ELSEWHERE = "fixture-result-job-elsewhere";
const END = new Date("2099-01-01T00:00:00.000Z");
const CLOCK = new Date("2026-11-29T12:00:00.000Z");
const PREFIX = "01960001-0001-7001-8001-00000003";
const id = (n: number) => `${PREFIX}${String(n).padStart(4, "0")}`;
const BOT = id(11);
const ROOM = id(41);
const OUTSIDE = id(1);

let workspaceId: string;

const ref = (jobId: string) => ({ kind: "job" as const, id: jobId });

/**
 * A recorded Job card; a Preprod one records its parent Task at capture
 * (`parentTaskId`, null for none; `"omit"` leaves the field out).
 */
function snapshot(
  jobId: string,
  previewId: string,
  network?: "preprod",
  parentTaskId: string | null | "omit" = null,
) {
  return {
    workspaceId,
    ...(network
      ? { network, ...(parentTaskId !== "omit" ? { parentTaskId } : {}) }
      : {}),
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
      // Call n is n ms after CLOCK: readers order a turn's calls by time only.
      createdAt: new Date(CLOCK.getTime() + n),
      committedAt: new Date(CLOCK.getTime() + n),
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
  Plans?: PlanNode[];
}
const planNodes = (node: PlanNode): PlanNode[] => [
  node,
  ...(node.Plans ?? []).flatMap(planNodes),
];

/**
 * The tables the recorded statements read or write, as PostgreSQL plans them
 * (`schema.table`), not as their text spells them.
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
    }
    return tables;
  } finally {
    await client.end();
  }
}

/** The statements `run` sends and the tables they target. */
async function recordedRun<T>(
  run: () => Promise<T>,
  network?: "mainnet" | "preprod",
) {
  const { recordStatements } = await import("@/test/record-statements");
  const recorded = recordStatements();
  let outcome: T;
  try {
    outcome = await run();
  } finally {
    recorded.restore();
  }
  if (network) await inspectParityStatements(recorded.texts, network);
  return { outcome, tables: await plannedStatements(recorded) };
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

    /** Settles once the parity case's body, cleanup included, has finished. */
    let parityDone: Promise<void> | undefined;

    // Every case starts from the seeded Jobs' live names and outputs, so a
    // case that stopped early (a timeout) leaves no summary to the next one.
    // A timed-out parity case's body keeps running (Codex, round 5: a write
    // in flight landed after this reset), so the reset waits for it first.
    beforeEach(async () => {
      await parityDone;
      for (const [scope, label] of [
        [mainnet, "Mainnet"],
        ...(onSplitLayout ? [[preprod, "Preprod"] as const] : []),
      ] as const) {
        await changeJob(scope, SAME, {
          name: `${label} Job`,
          result: `${label} Job`,
        });
        await changeJob(scope, ELSEWHERE, {
          name: `${label} elsewhere`,
          result: `${label} elsewhere`,
        });
      }
    }, 60_000);

    // Measured alone, 20 runs at one-minute load 14 to 21: 1.2 to 3.3 s. In
    // CI's full command beside three other workers the 5 s default timed out
    // once (Codex, round 4), and its body, still running, then renamed the
    // Jobs under the next case: it stops at its abort signal instead.
    it("answers Mainnet's result reads as origin/main does, saved and live parts apart", {
      timeout: 30_000,
    }, async ({ signal }) => {
      const routes = await app();
      const turnId = id(131);
      const done = Promise.withResolvers<void>();
      parityDone = done.promise;
      try {
        const { recordStatements } = await import("@/test/record-statements");
        const { prepareTurnActionResultPreviews } = await import(
          "./turn-action-result-previews.service"
        );
        const observed: Record<string, Observation> = {};
        /** The same reads with Preprod switched on (split layout only). */
        const enabled: Record<string, Observation> = {};
        async function observe(
          name: string,
          run: () => Promise<unknown>,
          into = observed,
        ) {
          signal.throwIfAborted();
          const recorded = recordStatements();
          try {
            const outcome = await run();
            into[name] = {
              outcome,
              statements: recorded.texts.map((text, index) => ({
                text,
                binds: recorded.statements[index],
              })),
            };
          } finally {
            recorded.restore();
          }
          await inspectParityStatements(recorded.texts);
        }
        await postMessages([
          { id: id(211), snapshots: [snapshot(SAME, id(311))] },
          { id: id(212), snapshots: [snapshot(ELSEWHERE, id(312))] },
        ]);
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
        signal.throwIfAborted();
        for (const jobId of [SAME, ELSEWHERE])
          await changeJob(mainnet, jobId, {
            name: `Renamed ${jobId}`,
            result: `Updated ${jobId}`,
          });
        // Production's state: Preprod off, so every route sends origin/main's
        // exact statements (the turn lookup's projection included).
        const env = (await import("@/config/env")).getEnv();
        const preprodWasOn = env.NETWORK_PREPROD_ENABLED;
        env.NETWORK_PREPROD_ENABLED = false;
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
          // Codex, round 4: the same reads with Preprod on.
          if (onSplitLayout) {
            env.NETWORK_PREPROD_ENABLED = true;
            for (const [name, path, network] of [
              [
                "batch",
                `/${ROOM}/message-results?messageIds=${id(211)},${id(212)}`,
              ],
              ["message", `/${ROOM}/messages/${id(211)}/results`],
              ["turn-results", `/me/turns/${turnId}/results`],
              ["turn-results-by-id", `/${BOT}/turns/${turnId}/results`],
              [
                "turn-results-mainnet",
                `/me/turns/${turnId}/results`,
                "mainnet",
              ],
            ] as const)
              await observe(name, () => get(routes, path, network), enabled);
          }
        } finally {
          env.NETWORK_PREPROD_ENABLED = preprodWasOn;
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
        if (recordingBaseline()) {
          const bases = existsSync(basePath)
            ? JSON.parse(readFileSync(basePath, "utf8"))
            : {};
          bases[layout] = recording;
          writeRecordedBaseline(basePath, bases);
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
        // The outcomes and the statements are origin/main's, unrewritten.
        expectRecordedParity(Object.keys(recording), Object.keys(base), {
          caseName: "result fixture cases",
        });
        for (const [name, expected] of Object.entries(base)) {
          const actual = recording[name];
          expectRecordedParity(
            actual,
            { ...expected, digest: digest(expected.statements) },
            {
              caseName: name,
              business: (value) =>
                withoutRecordedFields(
                  value,
                  sqlFieldsFor("chat-result-network"),
                ),
            },
          );
          expect(actual.outcome, name).toEqual(expected.outcome);
        }
        // With Preprod on, each turn mount's lookup alone also selects the
        // stored turn's Network: origin/main's statement plus that one column.
        // Every other statement, every bind and each body are origin/main's.
        if (onSplitLayout) {
          const on = comparable(enabled);
          const turnColumn = '"shared"."soko_bot_turn"."id"';
          for (const [name, expected] of Object.entries(base)) {
            if (name === "settlement") continue;
            const actual = on[name];
            expectRecordedParity(actual.outcome, expected.outcome, {
              caseName: `${name} on`,
            });
            // The room reads' first pass created their vendor grant, so only
            // the turn mounts' statements compare here.
            if (!name.startsWith("turn-results") || !comparingRecordedSql())
              continue;
            const key = (statement: unknown) => JSON.stringify(statement);
            const onlyOnMain = expected.statements.filter(
              (statement) =>
                !actual.statements.map(key).includes(key(statement)),
            );
            const onlyOn = actual.statements.filter(
              (statement) =>
                !expected.statements.map(key).includes(key(statement)),
            );
            expectRecordedParity(
              {
                outcome: actual.outcome,
                statements: [actual.statements.length, onlyOnMain.length],
              },
              {
                outcome: expected.outcome,
                statements: [expected.statements.length, 1],
              },
              {
                caseName: `${name} on statement inventory`,
                business: (value) =>
                  withoutRecordedFields(
                    value,
                    sqlFieldsFor("chat-result-network"),
                  ),
              },
            );
            const projected = onlyOnMain[0].text.replace(
              `SELECT ${turnColumn} FROM`,
              `SELECT ${turnColumn}, "shared"."soko_bot_turn"."network" FROM`,
            );
            expect(projected, `${name} on`).not.toBe(onlyOnMain[0].text);
            expectRecordedParity(
              { outcome: actual.outcome, statements: onlyOn },
              {
                outcome: expected.outcome,
                statements: [{ text: projected, binds: onlyOnMain[0].binds }],
              },
              {
                caseName: `${name} on turn Network column`,
                business: (value) =>
                  withoutRecordedFields(
                    value,
                    sqlFieldsFor("chat-result-network"),
                  ),
              },
            );
          }
        }
      } finally {
        try {
          await prisma.sokoBotTurn.deleteMany({ where: { id: turnId } });
          await prisma.chatRoomMessage.deleteMany({
            where: { id: { in: [id(211), id(212)] } },
          });
        } finally {
          done.resolve();
        }
      }
    });

    // Carbon and Codex, round 2: every credential, every header, the four
    // result mounts. A Mainnet card answers as on origin/main
    // (`chat-result-credentials.base.json`, written by this case on
    // origin/main's sources with RECORD_RESULT_CREDENTIALS_BASE=true); a
    // Preprod card reads live only where the Network middleware grants the
    // request a Preprod scope. A request whose scope the middleware refuses
    // gets that refusal: those cells of the file hold the 403 and its body.
    it("answers each credential and header on the four result mounts as origin/main does", async () => {
      const routes = await app();
      const user = (fields: object) => ({
        actor: "user",
        userId: OWNER,
        role: "user",
        ...fields,
      });
      const credentials = {
        session: user({ authenticationMethod: "session", organizationId: ORG }),
        "api key (Mainnet)": user({
          authenticationMethod: "api_key",
          apiKeyNetwork: "mainnet",
          organizationId: null,
        }),
        "api key (Preprod)": user({
          authenticationMethod: "api_key",
          apiKeyNetwork: "preprod",
          organizationId: null,
        }),
        "MCP OAuth token": user({
          authenticationMethod: "oauth",
          organizationId: null,
        }),
        "coworker key": {
          actor: "coworker",
          coworkerId: "fixture-result-coworker",
          vendorId: "fixture-result-vendor",
          trustTier: "FIRST_PARTY",
        },
        "bot key": {
          actor: "sokoBot",
          scope: "personal",
          sokoBotId: BOT,
          workspaceId,
          userId: OWNER,
          organizationId: ORG,
        },
      };
      const headers = [undefined, "mainnet", "preprod"] as const;
      // Mainnet's card, and a message whose source turn id is no UUID.
      const turnId = id(281);
      await turn(turnId, "mainnet");
      await recordPreview(turnId, snapshot(SAME, id(481)), 1);
      await prisma.sokoBotTurn.update({
        where: { id: turnId },
        data: { status: "COMPLETED", completedAt: CLOCK },
      });
      await postMessages([
        { id: id(282), snapshots: [snapshot(SAME, id(482))] },
        {
          id: id(283),
          snapshots: [snapshot(ELSEWHERE, id(483))],
          turnId: "not-a-uuid",
        },
      ]);
      const mounts = {
        batch: `/${ROOM}/message-results?messageIds=${id(282)},${id(283)}`,
        message: `/${ROOM}/messages/${id(282)}/results`,
        "turn-results": `/me/turns/${turnId}/results`,
        "turn-results-by-id": `/${BOT}/turns/${turnId}/results`,
      };
      const uuid =
        /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g;
      const cells: Record<string, { status: number; body: unknown }> = {};
      try {
        // With Preprod access wherever a credential could be granted it,
        // and without any (Carbon, round 3: a Preprod-bound key that has
        // no entitlement, or that the header contradicts).
        for (const access of ["access", "no access"] as const) {
          await prisma.user.update({
            where: { id: OWNER },
            data: { preprodEnabled: access === "access" },
          });
          await prisma.organization.update({
            where: { id: ORG },
            data: { preprodEnabled: access === "access" },
          });
          for (const [name, credential] of Object.entries(credentials))
            for (const header of headers)
              for (const [mount, path] of Object.entries(mounts)) {
                fixture.caller = credential;
                const { status, body } = await get(routes, path, header);
                cells[
                  `${name} / ${header ?? "no header"} / ${access} / ${mount}`
                ] = {
                  status,
                  // Request ids and other generated ids are not the fixture's.
                  body: JSON.parse(
                    body.replace(uuid, (found) =>
                      found.startsWith(PREFIX) ? found : "<id>",
                    ),
                  ),
                };
              }
        }
      } finally {
        fixture.caller = credentials.session;
        await prisma.user.update({
          where: { id: OWNER },
          data: { preprodEnabled: false },
        });
        await prisma.organization.update({
          where: { id: ORG },
          data: { preprodEnabled: false },
        });
      }
      const credentialsPath = new URL(
        "./chat-result-credentials.base.json",
        import.meta.url,
      );
      const layout = onSplitLayout ? "split" : "today";
      if (recordingBaseline()) {
        const bases = existsSync(credentialsPath)
          ? JSON.parse(readFileSync(credentialsPath, "utf8"))
          : {};
        bases[layout] = cells;
        writeRecordedBaseline(credentialsPath, bases);
      }
      const base: typeof cells = JSON.parse(
        readFileSync(credentialsPath, "utf8"),
      )[layout];
      // A Preprod request the middleware grants a Preprod scope is on the
      // other Network than this Mainnet turn: origin/main's answer for a
      // turn the caller cannot see (round 1). Every other cell is main's.
      const granted = (
        name: string,
        header: string | undefined,
        access: string | undefined,
      ) =>
        onSplitLayout &&
        access === "access" &&
        ((name === "session" && header === "preprod") ||
          (name === "api key (Preprod)" && header !== "mainnet"));
      fixture.caller = credentials.session;
      const unseen = (await get(routes, `/me/turns/${id(289)}/results`)).body;
      for (const [cell, expected] of Object.entries(base)) {
        const [name, header, access, mount] = cell.split(" / ");
        if (
          mount?.startsWith("turn-results") &&
          granted(
            name ?? "",
            header === "no header" ? undefined : header,
            access,
          )
        ) {
          // The same answer as for a turn id that does not exist.
          expect(cells[cell]?.status, cell).toBe(404);
          expect(
            JSON.parse(
              JSON.stringify(cells[cell]?.body)
                .replace(`/${BOT}/turns/`, "/me/turns/")
                .replace(turnId, id(289)),
            ),
            cell,
          ).toEqual(JSON.parse(unseen));
        } else
          expectRecordedParity(cells[cell], expected, {
            caseName: cell,
            business: (value) =>
              withoutRecordedFields(
                value,
                sqlFieldsFor("chat-result-credentials"),
              ),
          });
      }
      expectRecordedParity(Object.keys(cells), Object.keys(base), {
        caseName: "credential fixture cases",
      });
      // The message whose turn id is no UUID is answered, as on main.
      expect(cells["session / no header / access / batch"]?.status).toBe(200);
      // Carbon, round 3: a Preprod-bound key the header contradicts, or
      // without any entitlement, gets the middleware's refusal, not a
      // Mainnet turn's cards.
      for (const [cell, kind] of [
        [
          "api key (Preprod) / mainnet / access / turn-results",
          "api_key_network_mismatch",
        ],
        [
          "api key (Preprod) / no header / no access / turn-results",
          onSplitLayout ? "preprod_access_required" : "preprod_off",
        ],
        [
          "api key (Preprod) / preprod / no access / turn-results-by-id",
          onSplitLayout ? "preprod_access_required" : "preprod_off",
        ],
        [
          "api key (Mainnet) / preprod / no access / message",
          "api_key_network_mismatch",
        ],
      ] as const) {
        expect(cells[cell]?.status, cell).toBe(403);
        expect(cells[cell]?.body, cell).toMatchObject({ kind });
      }
      await prisma.chatRoomMessage.deleteMany({
        where: { id: { in: [id(282), id(283)] } },
      });
      await prisma.sokoBotTurn.delete({ where: { id: turnId } });
    });

    it.runIf(onSplitLayout)(
      "reads a Preprod card live on the four result mounts only where the middleware grants a Preprod scope",
      async () => {
        const routes = await app();
        const user = (fields: object) => ({
          actor: "user",
          userId: OWNER,
          role: "user",
          ...fields,
        });
        const credentials = {
          session: user({
            authenticationMethod: "session",
            organizationId: ORG,
          }),
          "api key (Mainnet)": user({
            authenticationMethod: "api_key",
            apiKeyNetwork: "mainnet",
            organizationId: null,
          }),
          "api key (Preprod)": user({
            authenticationMethod: "api_key",
            apiKeyNetwork: "preprod",
            organizationId: null,
          }),
          "MCP OAuth token": user({
            authenticationMethod: "oauth",
            organizationId: null,
          }),
        };
        const turnId = id(291);
        await turn(turnId, "preprod");
        await previewTool(turnId, SAME);
        await prisma.sokoBotTurn.update({
          where: { id: turnId },
          data: { status: "COMPLETED", completedAt: CLOCK },
        });
        await postMessages([
          {
            id: id(292),
            // As the writers record it, with a non-UUID turn id beside it.
            snapshots: [snapshot(SAME, id(492), "preprod")],
            turnId: "not-a-uuid",
          },
        ]);
        await prisma.user.update({
          where: { id: OWNER },
          data: { preprodEnabled: true },
        });
        await prisma.organization.update({
          where: { id: ORG },
          data: { preprodEnabled: true },
        });
        try {
          for (const [name, credential] of Object.entries(credentials))
            for (const header of [undefined, "mainnet", "preprod"] as const) {
              fixture.caller = credential;
              const granted =
                (name === "session" && header === "preprod") ||
                (name === "api key (Preprod)" && header !== "mainnet");
              // Refused by the middleware: a contradicted key, or no Preprod
              // scope for this credential on a Preprod request.
              const refused =
                !granted &&
                (header === "preprod" ||
                  (name === "api key (Preprod)" && header === "mainnet"));
              const cell = `${name} / ${header ?? "no header"}`;
              for (const path of [
                `/${ROOM}/messages/${id(292)}/results`,
                `/${ROOM}/message-results?messageIds=${id(292)}`,
              ]) {
                const run = await recordedRun(
                  () => get(routes, path, header),
                  granted ? "preprod" : "mainnet",
                );
                expect(run.outcome.status, `${cell} ${path}`).toBe(
                  refused ? 403 : 200,
                );
                if (refused) {
                  // Only the Organization and Workspace middleware's reads:
                  // no message, turn or card row.
                  expect([...run.tables].sort(), `${cell} ${path}`).toEqual([
                    "shared.member",
                    "shared.organization",
                    "shared.workspace",
                  ]);
                  continue;
                }
                const data = JSON.parse(run.outcome.body).data;
                const cards = path.includes("message-results")
                  ? data[0].results
                  : data;
                // Live: the Preprod Job's result; saved: what was recorded.
                expect(
                  cards.map((card: { summary: string | null }) => card.summary),
                  `${cell} ${path}`,
                ).toEqual([granted ? "Preprod Job" : null]);
                expect(
                  [...run.tables].some((table) => table.startsWith("preprod.")),
                  `${cell} ${path}`,
                ).toBe(granted);
              }
              for (const mount of ["/me", `/${BOT}`]) {
                const run = await recordedRun(
                  () => get(routes, `${mount}/turns/${turnId}/results`, header),
                  granted ? "preprod" : "mainnet",
                );
                // Refused: a contradicted key (403) or no Preprod scope for
                // this credential on a Preprod request; else main's 404.
                expect(run.outcome.status, `${cell} ${mount}`).toBe(
                  granted ? 200 : refused ? 403 : 404,
                );
                if (refused) {
                  // Only the Organization and Workspace middleware's reads:
                  // the refusal comes before any turn or card lookup.
                  expect([...run.tables].sort(), `${cell} ${mount}`).toEqual([
                    "shared.member",
                    "shared.organization",
                    "shared.workspace",
                  ]);
                  continue;
                }
                if (granted)
                  expect(
                    JSON.parse(run.outcome.body).data.map(
                      (card: { summary: string }) => card.summary,
                    ),
                  ).toEqual(["Preprod Job"]);
                expect(
                  [...run.tables].some((table) => table.startsWith("preprod.")),
                  `${cell} ${mount}`,
                ).toBe(granted);
              }
            }
        } finally {
          fixture.caller = credentials.session;
          await prisma.user.update({
            where: { id: OWNER },
            data: { preprodEnabled: false },
          });
          await prisma.organization.update({
            where: { id: ORG },
            data: { preprodEnabled: false },
          });
          await prisma.chatRoomMessage.deleteMany({ where: { id: id(292) } });
          await prisma.sokoBotTurn.delete({ where: { id: turnId } });
        }
      },
    );

    it("collects a turn's cards recorded at the same instant in UUIDv7 order", async () => {
      const { collectTurnResultSnapshots } = await import(
        "./chat-result-preview.service"
      );
      await turn(id(192), "mainnet", "COMPLETED");
      const preview = {
        turnId: id(192),
        capability: "preview_result",
        input: {},
        status: "COMPLETED" as const,
        createdAt: CLOCK,
      };
      // Inserted in reverse UUIDv7 order so a timestamp sort alone can swap them.
      await prisma.sokoBotToolCall.createMany({
        data: [
          {
            ...preview,
            id: id(902),
            toolCallId: "second",
            inputHash: "second",
            result: snapshot(ELSEWHERE, id(392)),
          },
          {
            ...preview,
            id: id(901),
            toolCallId: "first",
            inputHash: "first",
            result: snapshot(SAME, id(391)),
          },
        ],
      });
      expect(
        (await collectTurnResultSnapshots(id(192))).map((card) => card.data.id),
      ).toEqual([id(391), id(392)]);
      await prisma.sokoBotTurn.delete({ where: { id: id(192) } });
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

    // Codex, round 2: a room GET on an all-Mainnet page awaits nothing more
    // than origin/main does, so its Workspace read starts before a microtask
    // queued while it parses the message.
    it("starts a Mainnet page's Workspace read before a microtask queued at parse, as origin/main does", async () => {
      const routes = await app();
      await postMessages([
        { id: id(271), snapshots: [snapshot(SAME, id(381))] },
      ]);
      const read = prisma.workspace.findMany.bind(prisma.workspace);
      const watch = vi.spyOn(prisma.workspace, "findMany").mockImplementation(((
        ...args: Parameters<typeof read>
      ) => {
        if (ordering.enabled) ordering.events.push("workspace-read");
        return read(...args);
      }) as never);
      try {
        for (const path of [
          `/${ROOM}/messages/${id(271)}/results`,
          `/${ROOM}/message-results?messageIds=${id(271)}`,
        ])
          for (const network of [undefined, "mainnet"] as const) {
            ordering.events.length = 0;
            ordering.enabled = true;
            await getJson(routes, path, network);
            ordering.enabled = false;
            const events = ordering.events.slice(
              ordering.events.indexOf("parse"),
            );
            expect(events.slice(0, 3), `${path} ${network}`).toEqual([
              "parse",
              "workspace-read",
              "microtask",
            ]);
          }
      } finally {
        ordering.enabled = false;
        watch.mockRestore();
        await prisma.chatRoomMessage.delete({ where: { id: id(271) } });
      }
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
        expect(stored.result).toMatchObject({
          network: "preprod",
          parentTaskId: null,
        });
        // What a reply or delivery copies into the message keeps both.
        const { collectTurnResultSnapshots } = await import(
          "./chat-result-preview.service"
        );
        expect(await collectTurnResultSnapshots(id(102))).toEqual([
          expect.objectContaining({ network: "preprod", parentTaskId: null }),
        ]);
        await prisma.sokoBotTurn.delete({ where: { id: id(102) } });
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
          // A Preprod request passes the Network middleware with access.
          await prisma.organization.update({
            where: { id: ORG },
            data: { preprodEnabled: network === "preprod" },
          });
          for (const path of [
            `/me/turns/${turnId}/results`,
            `/${BOT}/turns/${turnId}/results`,
          ])
            expect(titles(await getJson(routes, path, network)), path).toEqual([
              expected,
            ]);
        }
        await prisma.organization.update({
          where: { id: ORG },
          data: { preprodEnabled: false },
        });
      },
    );

    it.runIf(onSplitLayout)(
      "reads no Preprod table for a card unless the request is a Preprod one the middleware let through",
      async () => {
        const routes = await app();
        // A Preprod turn's message and results, as its writers record them.
        const turnId = id(161);
        await turn(turnId, "preprod");
        await previewTool(turnId, SAME);
        await prisma.sokoBotTurn.update({
          where: { id: turnId },
          data: { status: "COMPLETED", completedAt: CLOCK },
        });
        await postMessages([
          {
            id: id(251),
            snapshots: [
              snapshot(SAME, id(351), "preprod"),
              snapshot(SAME, id(352)),
            ],
            turnId,
          },
        ]);
        const saved = snapshot(SAME, id(351)).data;
        const passive = [
          `/${ROOM}/messages/${id(251)}/results`,
          `/${ROOM}/message-results?messageIds=${id(251)}`,
        ];
        const cards = (path: string, data: unknown) =>
          path.includes("message-results")
            ? (data as { results: unknown[] }[])[0]?.results
            : data;
        try {
          // No header, Mainnet named, Preprod named without access (the
          // middleware's refusing scope): the saved card, nothing on Preprod.
          // The refusing scope answers its refusal.
          for (const network of [undefined, "mainnet", "preprod"] as const) {
            for (const path of passive) {
              if (network === "preprod") {
                const run = await recordedRun(() => get(routes, path, network));
                expect(run.outcome.status, path).toBe(403);
                expect(JSON.parse(run.outcome.body).kind, path).toBe(
                  "preprod_access_required",
                );
                expect(
                  [...run.tables].filter((table) =>
                    table.startsWith("preprod."),
                  ),
                  path,
                ).toEqual([]);
                continue;
              }
              const run = await recordedRun(() =>
                getJson(routes, path, network),
              );
              const shown = cards(path, run.outcome) as unknown[];
              expect(shown, `${path} ${network}`).toEqual([
                expect.objectContaining(saved),
                expect.objectContaining({ title: "Recorded title" }),
              ]);
              expect(titles(shown as never)).toEqual([null, "Mainnet Job"]);
              await expectDocumented(shown);
              expect(
                [...run.tables].filter((table) => table.startsWith("preprod.")),
                `${path} ${network}`,
              ).toEqual([]);
            }
            for (const mount of ["/me", `/${BOT}`]) {
              const run = await recordedRun(() =>
                get(routes, `${mount}/turns/${turnId}/results`, network),
              );
              // The other Network's turn is one it cannot see; a Preprod
              // request the middleware refused answers that refusal.
              expect(run.outcome.status, `${mount} ${network}`).toBe(
                network === "preprod" ? 403 : 404,
              );
              expect(
                [...run.tables].filter((table) => table.startsWith("preprod.")),
              ).toEqual([]);
            }
          }
          // With Preprod access, a Preprod request reads the Preprod card live
          // on its own scope; the untagged card stays Mainnet's.
          await prisma.organization.update({
            where: { id: ORG },
            data: { preprodEnabled: true },
          });
          for (const path of passive) {
            const run = await recordedRun(() =>
              getJson(routes, path, "preprod"),
            );
            expect(titles(cards(path, run.outcome) as never)).toEqual([
              "Preprod Job",
              "Mainnet Job",
            ]);
            expect(run.tables.has("preprod.Job")).toBe(true);
          }
        } finally {
          await prisma.organization.update({
            where: { id: ORG },
            data: { preprodEnabled: false },
          });
          await prisma.chatRoomMessage.deleteMany({ where: { id: id(251) } });
          await prisma.sokoBotTurn.delete({ where: { id: turnId } });
        }
      },
    );

    // Codex, round 3: a card captured under a parent Task shows saved only
    // while that Task is visible to the viewer where it is now; one parent
    // read per page, none on an all-Mainnet page or a live read.
    it.runIf(onSplitLayout)(
      "keeps a saved card only while its recorded parent Task stays where the viewer can read it",
      async () => {
        const routes = await app();
        const { default: mountMove } = await import(
          "@/routes/v1/tasks/[id]/workspace/put"
        );
        mountMove(routes);
        const parent = await prisma.task.create({
          data: {
            name: "Moving parent",
            status: "DRAFT",
            ownerId: OTHER,
            creatorUserId: OTHER,
            organizationId: ORG,
            workspaceId,
          },
          select: { id: true },
        });
        await preprod.networkDb.job.update({
          where: { id: SAME },
          data: { taskId: parent.id },
        });
        // The capture records the Job's parent: a real non-null one.
        const turnId = id(301);
        await turn(turnId, "preprod");
        const captured = await previewTool(turnId, SAME);
        expect(captured).toMatchObject({
          network: "preprod",
          parentTaskId: parent.id,
        });
        await prisma.sokoBotTurn.update({
          where: { id: turnId },
          data: { status: "COMPLETED", completedAt: CLOCK },
        });
        // Codex, round 4: more distinct saved parents on the same page, one
        // visible to the viewer and one another person's private Task.
        const [visible, hidden] = await Promise.all(
          (["PUBLIC", "PRIVATE"] as const).map((visibility) =>
            prisma.task.create({
              data: {
                name: `${visibility} parent`,
                status: "DRAFT",
                visibility,
                ownerId: OTHER,
                creatorUserId: OTHER,
                organizationId: ORG,
                workspaceId,
              },
              select: { id: true },
            }),
          ),
        );
        await postMessages([
          { id: id(302), snapshots: [captured], turnId },
          { id: id(303), snapshots: [snapshot(SAME, id(403))] },
          {
            id: id(304),
            snapshots: [snapshot(SAME, id(404), "preprod", visible.id)],
          },
          {
            id: id(305),
            snapshots: [snapshot(SAME, id(405), "preprod", hidden.id)],
          },
        ]);
        const parentIds = [parent.id, visible.id, hidden.id];
        const findMany = vi.spyOn(prisma.task, "findMany");
        /** Saved-card parent reads `run` sent. */
        const parentReads = async (run: () => Promise<unknown>) => {
          findMany.mockClear();
          await run();
          return findMany.mock.calls.filter(([args]) => {
            const where = JSON.stringify(args?.where ?? null);
            return parentIds.some((parentId) => where.includes(parentId));
          }).length;
        };
        const savedTitle = async () =>
          (await getJson(routes, `/${ROOM}/messages/${id(302)}/results`)).map(
            (card: { state: string; title?: string }) =>
              card.state === "available" ? card.title : card.state,
          );
        try {
          expect(await savedTitle()).toEqual(["Preprod Job"]);
          expect(
            await parentReads(() =>
              getJson(
                routes,
                `/${ROOM}/message-results?messageIds=${id(302)},${id(303)}`,
              ),
            ),
          ).toBe(1);
          // Three distinct saved parents on one page: still one Task read,
          // and each card judged by its own parent.
          let page: { messageId: string; results: never[] }[] = [];
          expect(
            await parentReads(async () => {
              page = await getJson(
                routes,
                `/${ROOM}/message-results?messageIds=${[302, 303, 304, 305].map(id).join(",")}`,
              );
            }),
          ).toBe(1);
          expect(
            page.map((entry) =>
              entry.results.map((card: { state: string; title?: string }) =>
                card.state === "available" ? card.title : card.state,
              ),
            ),
          ).toEqual([
            ["Preprod Job"],
            ["Recorded title"],
            ["Recorded title"],
            ["unavailable"],
          ]);
          expect(
            await parentReads(() =>
              getJson(routes, `/${ROOM}/messages/${id(303)}/results`),
            ),
          ).toBe(0);
          // A live read on a granted Preprod scope reads no saved parent.
          await prisma.organization.update({
            where: { id: ORG },
            data: { preprodEnabled: true },
          });
          for (const path of [
            `/me/turns/${turnId}/results`,
            `/${BOT}/turns/${turnId}/results`,
            `/${ROOM}/messages/${id(302)}/results`,
          ])
            expect(
              await parentReads(() => getJson(routes, path, "preprod")),
              path,
            ).toBe(0);
          await prisma.organization.update({
            where: { id: ORG },
            data: { preprodEnabled: false },
          });
          // Its owner moves the public parent, and its Jobs, into their
          // personal Workspace through the Task Workspace API.
          fixture.caller = {
            actor: "user",
            authenticationMethod: "session",
            role: "user",
            userId: OTHER,
            organizationId: ORG,
          };
          const moved = await routes.request(`/${parent.id}/workspace`, {
            method: "PUT",
            headers: {
              "content-type": "application/json",
              "x-organization-slug": "result-network",
            },
            body: JSON.stringify({ organizationId: null }),
          });
          expect(moved.status, await moved.text()).toBe(200);
          // The owner reads it there; the room member who cannot read that
          // Workspace no longer sees the saved card.
          await prisma.chatRoomUserMember.create({
            data: { roomId: ROOM, userId: OTHER },
          });
          expect(await savedTitle()).toEqual(["Preprod Job"]);
          fixture.caller = {
            actor: "user",
            authenticationMethod: "session",
            role: "user",
            userId: OWNER,
            organizationId: ORG,
          };
          expect(await savedTitle()).toEqual(["unavailable"]);
        } finally {
          findMany.mockRestore();
          fixture.caller = {
            actor: "user",
            authenticationMethod: "session",
            role: "user",
            userId: OWNER,
            organizationId: ORG,
          };
          await prisma.organization.update({
            where: { id: ORG },
            data: { preprodEnabled: false },
          });
          await prisma.chatRoomUserMember.deleteMany({
            where: { roomId: ROOM, userId: OTHER },
          });
          await preprod.networkDb.job.update({
            where: { id: SAME },
            data: { workspaceId, taskId: null },
          });
          await prisma.chatRoomMessage.deleteMany({
            where: { id: { in: [302, 303, 304, 305].map(id) } },
          });
          await prisma.sokoBotTurn.delete({ where: { id: turnId } });
          await prisma.task.deleteMany({ where: { id: { in: parentIds } } });
        }
      },
    );

    // Codex, round 3: the stored turn decides a turn-results card, also for
    // a Mainnet turn whose card carries a Preprod tag (a row no writer makes).
    // Codex, round 4: a legacy turn (SQL NULL Network) is Mainnet's too.
    it.runIf(onSplitLayout).each(["mainnet", null] as const)(
      "reads a %s turn's cards live on Mainnet whatever their tag says",
      async (stored) => {
        const routes = await app();
        const turnId = id(311);
        await turn(turnId, "mainnet", "COMPLETED");
        if (stored === null)
          await prisma.sokoBotTurn.update({
            where: { id: turnId },
            data: { network: null },
          });
        expect(
          (
            await prisma.sokoBotTurn.findUniqueOrThrow({
              where: { id: turnId },
              select: { network: true },
            })
          ).network,
        ).toBe(stored);
        await recordPreview(turnId, snapshot(SAME, id(411), "preprod"), 1);
        await recordPreview(turnId, snapshot(ELSEWHERE, id(412)), 2);
        const env = (await import("@/config/env")).getEnv();
        try {
          for (const mount of ["/me", `/${BOT}`])
            for (const network of [undefined, "mainnet"] as const) {
              const run = await recordedRun(() =>
                getJson(routes, `${mount}/turns/${turnId}/results`, network),
              );
              expect(titles(run.outcome), `${mount} ${network}`).toEqual([
                "Mainnet Job",
                "Mainnet elsewhere",
              ]);
              expect(
                [...run.tables].filter((table) => table.startsWith("preprod.")),
              ).toEqual([]);
            }
          // Accepted difference with Preprod off: origin/main's lookup reads
          // no Network, so the tagged card (a row no writer makes) shows its
          // saved copy where origin/main showed the live Mainnet Job.
          env.NETWORK_PREPROD_ENABLED = false;
          for (const mount of ["/me", `/${BOT}`])
            expect(
              titles(await getJson(routes, `${mount}/turns/${turnId}/results`)),
              `${mount} off`,
            ).toEqual([null, "Mainnet elsewhere"]);
        } finally {
          env.NETWORK_PREPROD_ENABLED = true;
          await prisma.sokoBotTurn.delete({ where: { id: turnId } });
        }
      },
    );

    it.runIf(onSplitLayout)(
      "shows a saved Preprod Job card to a member while its recorded parent Task exists and is visible",
      async () => {
        const routes = await app();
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
        const messages = [
          // No parent at capture.
          { id: id(261), snapshots: [snapshot(SAME, id(361), "preprod")] },
          // A parent Task at capture.
          {
            id: id(262),
            snapshots: [snapshot(SAME, id(362), "preprod", parent.id)],
          },
          // A Workspace the viewer is not a member of.
          {
            id: id(263),
            snapshots: [
              {
                ...snapshot(ELSEWHERE, id(363), "preprod"),
                workspaceId: OUTSIDE,
              },
            ],
          },
          // A card recorded without its parent: it cannot be checked.
          {
            id: id(264),
            snapshots: [snapshot(SAME, id(364), "preprod", "omit")],
          },
          // A removed record saved as such, its parent saved at capture.
          {
            id: id(265),
            snapshots: [
              {
                ...snapshot(SAME, id(365), "preprod", parent.id),
                data: {
                  id: id(365),
                  state: "unavailable",
                  capturedAt: CLOCK.toISOString(),
                  kind: "job",
                },
              },
            ],
          },
        ];
        await postMessages(messages);
        const read = async (messageId: string) => {
          const run = await recordedRun(() =>
            getJson(routes, `/${ROOM}/messages/${messageId}/results`),
          );
          await expectDocumented(run.outcome);
          expect(
            [...run.tables].filter((table) => table.startsWith("preprod.")),
          ).toEqual([]);
          return run.outcome.map((card: { state: string; title?: string }) =>
            card.state === "available" ? card.title : card.state,
          );
        };
        const env = (await import("@/config/env")).getEnv();
        try {
          expect(await read(id(261))).toEqual(["Recorded title"]);
          expect(await read(id(262))).toEqual(["Recorded title"]);
          expect(await read(id(263))).toEqual(["unavailable"]);
          expect(await read(id(264))).toEqual(["unavailable"]);
          // The documented unavailable card, never the saved record.
          expect(await read(id(265))).toEqual(["unavailable"]);
          // A saved card does not depend on Preprod's state or its Job row.
          await prisma.syncMetadata.update({
            where: { key: PREPROD_PAUSE_KEY },
            data: { cursorId: "paused" },
          });
          await preprod.networkDb.job.update({
            where: { id: SAME },
            data: { workspaceId: OUTSIDE },
          });
          env.NETWORK_PREPROD_ENABLED = false;
          try {
            expect(await read(id(261))).toEqual(["Recorded title"]);
          } finally {
            env.NETWORK_PREPROD_ENABLED = true;
          }
          // The parent made another person's private Task, then deleted.
          await prisma.task.update({
            where: { id: parent.id },
            data: { visibility: "PRIVATE" },
          });
          expect(await read(id(262))).toEqual(["unavailable"]);
          await prisma.task.update({
            where: { id: parent.id },
            data: { visibility: "PUBLIC" },
          });
          expect(await read(id(262))).toEqual(["Recorded title"]);
          await prisma.task.delete({ where: { id: parent.id } });
          expect(await read(id(262))).toEqual(["unavailable"]);
        } finally {
          await prisma.syncMetadata.update({
            where: { key: PREPROD_PAUSE_KEY },
            data: { cursorId: "open" },
          });
          await preprod.networkDb.job.update({
            where: { id: SAME },
            data: { workspaceId },
          });
          await prisma.task.deleteMany({ where: { id: parent.id } });
          await prisma.chatRoomMessage.deleteMany({
            where: { id: { in: messages.map((message) => message.id) } },
          });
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
