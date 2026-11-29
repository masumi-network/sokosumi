/**
 * A result card reads the Network that recorded it, on a real PostgreSQL with
 * equal Job ids on Mainnet and Preprod: the live preview tags a Preprod
 * snapshot, the passive chat routes and both turn-result mounts hydrate each
 * snapshot on its tag (untagged is Mainnet), and a Preprod turn's settlement
 * authorizes its Job inside the settlement transaction.
 * RUN_DATABASE_INTEGRATION_TESTS=true DATABASE_URL=postgresql://… DATABASE_SCHEMA_SHARED=shared DATABASE_SCHEMA_MAINNET=mainnet DATABASE_SCHEMA_PREPROD=preprod pnpm --filter core test src/services/chat-result-network.postgres.test.ts
 */
import "@hono/zod-openapi";

import { writeFileSync } from "node:fs";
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

async function previewTool(turnId: string, jobId: string) {
  const runtimeRoutes = (await import("@/routes/v1/soko-bot-runtime")).default;
  const response = await runtimeRoutes.request(
    `/turns/${turnId}/tools/preview_result`,
    {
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
    },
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

async function getJson(routes: Awaited<ReturnType<typeof app>>, path: string) {
  const response = await routes.request(path, {
    headers: { "x-organization-slug": "result-network" },
  });
  const text = await response.text();
  expect(response.status, text).toBe(200);
  return JSON.parse(text).data;
}

/** A Job card's live part: the summary of the Job's result on its Network. */
function titles(previews: { state: string; summary?: string | null }[]) {
  return previews.map((preview) =>
    preview.state === "available" ? preview.summary : preview.state,
  );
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

    it("records Mainnet's result statements and bodies", async () => {
      const routes = await app();
      const { recordStatements } = await import("@/test/record-statements");
      const { prepareTurnActionResultPreviews } = await import(
        "./turn-action-result-previews.service"
      );
      const observed: Record<string, unknown> = {};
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
      async function raw(path: string) {
        const response = await routes.request(path, {
          headers: { "x-organization-slug": "result-network" },
        });
        return { status: response.status, body: await response.text() };
      }
      await prisma.chatRoomMessage.createMany({
        data: [
          { id: id(211), snapshots: [snapshot(SAME, id(311))] },
          { id: id(212), snapshots: [snapshot(ELSEWHERE, id(312))] },
        ].map((message) => ({
          id: message.id,
          roomId: ROOM,
          senderSokoBotId: BOT,
          content: "Here it is",
          metadata: { [RESULT_SNAPSHOTS_KEY]: message.snapshots },
          createdAt: CLOCK,
        })),
      });
      await observe("batch", () =>
        raw(`/${ROOM}/message-results?messageIds=${id(211)},${id(212)}`),
      );
      await observe("message", () =>
        raw(`/${ROOM}/messages/${id(211)}/results`),
      );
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
      await observe("turn-results", () => raw(`/me/turns/${turnId}/results`));
      await observe("turn-results-by-id", () =>
        raw(`/${BOT}/turns/${turnId}/results`),
      );
      const path = process.env.RESULT_NETWORK_RECORDING;
      if (path)
        writeFileSync(
          path,
          `${JSON.stringify(observed, (_key, value) => (typeof value === "bigint" ? value.toString() : value), 1)}\n`,
        );
      expect(Object.keys(observed)).toHaveLength(5);
      await prisma.sokoBotTurn.delete({ where: { id: turnId } });
      await prisma.chatRoomMessage.deleteMany({
        where: { id: { in: [id(211), id(212)] } },
      });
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
            await prisma.$transaction((tx) =>
              persistSokoBotChatTurn(turnId, tx),
            );
            const { metadata } = await prisma.chatRoomMessage.findUniqueOrThrow(
              {
                where: { id: reply.id },
                select: { metadata: true },
              },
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
        const messages = [
          { id: id(201), snapshots: [snapshot(SAME, id(301))] },
          { id: id(202), snapshots: [snapshot(SAME, id(302), "preprod")] },
          {
            id: id(203),
            snapshots: [
              snapshot(ELSEWHERE, id(303)),
              snapshot(ELSEWHERE, id(304), "preprod"),
            ],
          },
        ];
        await prisma.chatRoomMessage.createMany({
          data: messages.map((message) => ({
            id: message.id,
            roomId: ROOM,
            senderSokoBotId: BOT,
            content: "Here it is",
            metadata: { [RESULT_SNAPSHOTS_KEY]: message.snapshots },
            createdAt: CLOCK,
          })),
        });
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
        const { recordStatements } = await import("@/test/record-statements");
        const readsPreprodJob = async () => {
          const recorded = recordStatements();
          try {
            const results = await getJson(
              routes,
              `/${ROOM}/messages/${id(202)}/results`,
            );
            return {
              results,
              preprodJobRead: recorded.texts.some((sql) =>
                sql.includes('"preprod"."Job"'),
              ),
            };
          } finally {
            recorded.restore();
          }
        };
        const withAccess = await readsPreprodJob();
        expect(titles(withAccess.results)).toEqual(["Preprod Job"]);
        expect(withAccess.preprodJobRead).toBe(true);
        await prisma.organization.update({
          where: { id: ORG },
          data: { preprodEnabled: false },
        });
        const withoutAccess = await readsPreprodJob();
        expect(withoutAccess.results).toMatchObject([
          snapshot(SAME, id(302)).data,
        ]);
        expect(withoutAccess.preprodJobRead).toBe(false);
        expect(
          (
            await getJson(
              routes,
              `/${ROOM}/message-results?messageIds=${id(201)},${id(203)}`,
            )
          ).map((entry: { results: never[] }) => titles(entry.results)),
        ).toEqual([["Mainnet Job"], ["Mainnet elsewhere", null]]);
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
            expect(titles(await getJson(routes, path)), path).toEqual([
              expected,
            ]);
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
