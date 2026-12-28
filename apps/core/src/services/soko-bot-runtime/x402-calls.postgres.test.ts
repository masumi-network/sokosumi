/**
 * Soko Bot's `call_x402_resource` on a real PostgreSQL: only a resource the
 * synced spec lists, its input schema before anything is paid, the 7-day
 * reuse of a stored answer, and the daily workspace cap, also under two
 * concurrent turns. Same stubs as `x402-job.postgres.test.ts`: only the
 * payment node, the resource's HTTP, Sentry, the job-name model and the
 * rate-limit counter.
 *
 * Run: RUN_DATABASE_INTEGRATION_TESTS=true DATABASE_URL=postgresql://… pnpm --filter core exec vitest run src/services/soko-bot-runtime/x402-calls.postgres.test.ts
 *
 * Today's layout only, as the main suite.
 */
// First: schemas built before this module loads have no `.openapi`.
import "@hono/zod-openapi";

import { randomUUID } from "node:crypto";
import type { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { PRESET_VERSION } from "@/lib/soko-bot/classifier";
import {
  CASE_TIMEOUT,
  createHarness,
  demandOf,
  type Loaded,
  load,
  RESOURCE,
  SETUP_TIMEOUT,
  serveResource,
  type World,
} from "@/test-fixtures/x402-job-world";

const pools = vi.hoisted(() => [] as Pool[]);
const background = vi.hoisted(() => [] as Promise<unknown>[]);
const outside = vi.hoisted(() => ({
  payX402: vi.fn(),
  resource: vi.fn(),
  captureMessage: vi.fn(),
  generateJobName: vi.fn(async () => null as string | null),
  rateLimit: vi.fn(async () => undefined as unknown),
  taint: vi.fn(async (_turnId: string, _event: unknown) => undefined),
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
vi.mock("@/clients/masumi", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/clients/masumi")>()),
  masumiClients: () => ({ payment: { payX402: outside.payX402 } }),
}));
vi.mock("@sokosumi/net", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@sokosumi/net")>()),
  ssrfSafeFetch: outside.resource,
}));
vi.mock("@sentry/node", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@sentry/node")>()),
  captureMessage: outside.captureMessage,
}));
vi.mock("@/clients/openrouter.client", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/clients/openrouter.client")>();
  return {
    ...actual,
    openrouterClient: {
      ...actual.openrouterClient,
      generateJobName: outside.generateJobName,
    },
  };
});
// The turn's runtime events need a real turn row; record the taint instead.
vi.mock("@/lib/soko-bot/turn-loop", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/soko-bot/turn-loop")>()),
  RuntimeEventLog: class {
    constructor(readonly turnId: string) {}
    append(event: unknown) {
      return outside.taint(this.turnId, event);
    }
  },
}));
vi.mock("@/lib/redis-rate-limit", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/redis-rate-limit")>()),
  incrementRedisRateLimit: outside.rateLimit,
}));

const enabled =
  process.env.RUN_DATABASE_INTEGRATION_TESTS === "true" &&
  process.env.DATABASE_URL?.startsWith("postgres");

const SPEC = {
  resources: [
    {
      resource: RESOURCE,
      method: "POST",
      description: "Research a company",
      inputSchema: {
        type: "object",
        properties: { prompt: { type: "string" } },
        required: ["prompt"],
      },
    },
  ],
};

afterAll(async () => {
  vi.unstubAllEnvs();
  await Promise.all(pools.map((pool) => pool.end()));
});

describe.runIf(enabled)("Soko Bot call_x402_resource (PostgreSQL)", () => {
  let loaded: Loaded;
  let calls: typeof import("./x402-calls");
  let scopes: typeof import("@/lib/db/network-scope");
  let env: typeof import("@/config/env");
  beforeAll(async () => {
    loaded = await load();
    calls = await import("./x402-calls");
    scopes = await import("@/lib/db/network-scope");
    env = await import("@/config/env");
  }, SETUP_TIMEOUT);

  const { withWorld } = createHarness(() => loaded, outside, background);

  /**
   * A person, a listed x402 Agent with a validated spec, and a bot turn.
   * With `research`, the turn is a stored daily brief carrying its guest
   * research budget, as `startClaimedOccurrence` starts it.
   */
  async function botWorld(
    world: World,
    cap: number,
    shared = false,
    research?: { credits: number; since?: Date },
    extra: {
      dailyCreditCap?: number;
      /** A stored owner chat turn on this route (model calls, tool calls). */
      route?: "DIRECT_RESPONSE" | "HIRE_AGENT";
    } = {},
  ) {
    const agentId = await world.agent();
    await loaded.mainnet().agentRegistrySpec.create({
      data: {
        agentId,
        spec: SPEC,
        specFormat: "X402Manifest",
        specValidatedAt: new Date(),
        syncedAt: new Date(),
      },
    });
    const person = await world.person("bot payer");
    const bot = await loaded.prisma.sokoBot.create({
      data: {
        userId: person.userId,
        workspaceId: person.workspaceId,
        dailyCreditCap: extra.dailyCreditCap ?? null,
      },
    });
    const config = env.getEnv();
    const kept = config.SOKO_BOT_X402_DAILY_CREDITS;
    config.SOKO_BOT_X402_DAILY_CREDITS = cap;
    const enabled = config.SOKO_BOT_X402_WORKSPACE_IDS;
    config.SOKO_BOT_X402_WORKSPACE_IDS = [person.workspaceId];
    // A shared bot reads by scope; its x402 Jobs have no Task.
    const sharedScope = shared
      ? { workspaceId: person.workspaceId, projectId: null, sokoBotId: bot.id }
      : null;
    const briefTurnId = research
      ? (
          await loaded.prisma.sokoBotTurn.create({
            data: {
              sokoBotId: bot.id,
              workspaceId: person.workspaceId,
              requestedByUserId: person.userId,
              clientTurnId: `brief-${randomUUID()}`,
              source: "SCHEDULE",
              status: "RUNNING",
              userMessage: "Daily brief",
              capabilityNames: ["call_x402_resource"],
              classifierVersion: PRESET_VERSION,
              classification: {
                systemKey: "standup",
                x402Research: {
                  since: (
                    research.since ?? new Date(Date.now() - 60_000)
                  ).toISOString(),
                  credits: research.credits,
                },
              },
              deadlineAt: new Date(Date.now() + 600_000),
            },
            select: { id: true },
          })
        ).id
      : extra.route
        ? (
            await loaded.prisma.sokoBotTurn.create({
              data: {
                sokoBotId: bot.id,
                workspaceId: person.workspaceId,
                requestedByUserId: person.userId,
                clientTurnId: `chat-${randomUUID()}`,
                source: "CHAT",
                status: "RUNNING",
                route: extra.route,
                userMessage: "What does Acme charge?",
                capabilityNames: ["call_x402_resource"],
                classifierVersion: PRESET_VERSION,
                deadlineAt: new Date(Date.now() + 600_000),
              },
              select: { id: true },
            })
          ).id
        : null;
    const turn = (userId = person.userId) =>
      ({
        scope: scopes.createNetworkScope("mainnet"),
        reader: { userId, audience: undefined, sharedScope },
        turn: {
          id: briefTurnId ?? randomUUID(),
          source: briefTurnId && !extra.route ? "SCHEDULE" : "CHAT",
          chainDepth: 0,
          sokoBotId: bot.id,
          workspaceId: person.workspaceId,
          actingUserId: userId,
        },
      }) as never;
    const call = (body: unknown, extra: Record<string, unknown> = {}) =>
      calls.callX402ResourceForBot(turn(), {
        input: {
          agentId,
          resource: RESOURCE,
          method: "POST",
          body,
          maxCredits: 3,
          ...extra,
        },
        toolCallId: `tool-${randomUUID()}`,
        sessionId: "session",
      });
    const quote = (body: unknown) =>
      calls.quoteX402ResourceForBot(turn(), {
        agentId,
        resource: RESOURCE,
        method: "POST",
        body,
      });
    const cleanup = async () => {
      config.SOKO_BOT_X402_DAILY_CREDITS = kept;
      config.SOKO_BOT_X402_WORKSPACE_IDS = enabled;
      // Jobs hold the bot (Restrict); the world removes the rest.
      await loaded
        .mainnet()
        .job.deleteMany({ where: { creatorSokoBotId: bot.id } });
      await loaded.prisma.sokoBot.delete({ where: { id: bot.id } });
    };
    return {
      agentId,
      person,
      botId: bot.id,
      turnId: briefTurnId,
      call,
      quote,
      cleanup,
    };
  }

  it(
    "pays a listed resource once and reuses its answer for the same input",
    () =>
      withWorld(async (world) => {
        const bot = await botWorld(world, 500);
        try {
          const paid = serveResource(outside.resource, () => demandOf());
          outside.taint.mockClear();
          const first = await bot.call({ prompt: "acme" });
          expect(outside.taint).toHaveBeenCalledTimes(1);
          expect(first).toMatchObject({
            status: "COMPLETED",
            reused: false,
            trust: "untrusted-data",
          });
          expect(first.chargedCredits).toBeGreaterThan(0);
          // Same input, another turn: the stored answer, nothing charged.
          const again = await bot.call({ prompt: "acme" });
          expect(again).toMatchObject({
            jobId: first.jobId,
            reused: true,
            chargedCredits: 0,
          });
          expect("body" in again && again.body).toBe(
            "body" in first && first.body,
          );
          expect(paid).toHaveLength(1);
          expect(await world.debits()).toHaveLength(1);
        } finally {
          await bot.cleanup();
        }
      }),
    CASE_TIMEOUT,
  );

  it(
    "quotes the price a call then charges, and pays nothing for the quote",
    () =>
      withWorld(async (world) => {
        const bot = await botWorld(world, 500);
        try {
          serveResource(outside.resource, () => demandOf());
          outside.payX402.mockClear();
          const quote = await bot.quote({ prompt: "price" });
          expect(quote.quotedCredits).toBeGreaterThan(0);
          expect(quote.dailyBudgetLeftCredits).toBe(500);
          expect(quote.affordable).toBe(true);
          expect(outside.payX402).not.toHaveBeenCalled();
          expect(await world.debits()).toHaveLength(0);
          const paid = await bot.call({ prompt: "price" });
          expect(paid.chargedCredits).toBe(quote.quotedCredits);
        } finally {
          await bot.cleanup();
        }
      }),
    CASE_TIMEOUT,
  );

  it(
    "reuses a shared bot's answer, and pays one of two same calls at once",
    () =>
      withWorld(async (world) => {
        const bot = await botWorld(world, 500, true);
        try {
          serveResource(outside.resource, () => demandOf());
          const both = await Promise.allSettled([
            bot.call({ prompt: "twin" }),
            bot.call({ prompt: "twin" }),
          ]);
          expect(await world.debits()).toHaveLength(1);
          const paid = both.find(
            (r) => r.status === "fulfilled" && !r.value.reused,
          );
          expect(paid).toBeDefined();
          const again = await bot.call({ prompt: "twin" });
          expect(again).toMatchObject({ reused: true, chargedCredits: 0 });
          expect(await world.debits()).toHaveLength(1);
        } finally {
          await bot.cleanup();
        }
      }),
    CASE_TIMEOUT,
  );

  it(
    "refuses an unlisted resource and an input off the schema without a call",
    () =>
      withWorld(async (world) => {
        const bot = await botWorld(world, 500);
        try {
          serveResource(outside.resource, () => demandOf());
          await expect(
            bot.call(
              { prompt: "acme" },
              { resource: "https://agent.example.com/api/other" },
            ),
          ).rejects.toThrow("Not a listed resource");
          await expect(
            bot.call({ prompt: "acme" }, { method: "GET" }),
          ).rejects.toThrow("Not a listed resource");
          await expect(bot.call({ topic: "acme" })).rejects.toThrow(
            "does not fit this resource's input schema",
          );
          expect(outside.resource).not.toHaveBeenCalled();
          expect(outside.taint).not.toHaveBeenCalled();
          expect(await world.debits()).toHaveLength(0);
        } finally {
          await bot.cleanup();
        }
      }),
    CASE_TIMEOUT,
  );

  it(
    "stops at the daily cap, also when two turns pay at once",
    () =>
      withWorld(async (world) => {
        // Each call is charged 2: after one, 2 + 2 passes a cap of 3 no more.
        const bot = await botWorld(world, 3);
        try {
          serveResource(outside.resource, () => demandOf());
          const results = await Promise.allSettled([
            bot.call({ prompt: "one" }),
            bot.call({ prompt: "two" }),
          ]);
          const paid = results.filter((r) => r.status === "fulfilled");
          expect(paid).toHaveLength(1);
          expect(await world.debits()).toHaveLength(1);
          await expect(bot.call({ prompt: "three" })).rejects.toThrow(
            "x402 budget",
          );
          expect(await world.debits()).toHaveLength(1);
        } finally {
          await bot.cleanup();
        }
      }),
    CASE_TIMEOUT,
  );

  it(
    "points a retry at the paid call still running instead of paying again",
    () =>
      withWorld(async (world) => {
        const bot = await botWorld(world, 500);
        try {
          let release: () => void = () => undefined;
          const gate = new Promise<void>((resolve) => {
            release = resolve;
          });
          serveResource(outside.resource, () => demandOf(), (async () => {
            await gate;
            return new Response(JSON.stringify({ ok: 1 }), { status: 200 });
          }) as never);
          const first = bot.call({ prompt: "slow" });
          while ((await world.debits()).length === 0) {
            await new Promise((resolve) => setTimeout(resolve, 50));
          }
          const retry = await bot.call({ prompt: "slow" });
          expect(retry).toMatchObject({ status: "RUNNING", chargedCredits: 0 });
          release();
          expect((await first).jobId).toBe(retry.jobId);
          expect(await world.debits()).toHaveLength(1);
        } finally {
          await bot.cleanup();
        }
      }),
    CASE_TIMEOUT,
  );
  it(
    "lets a brief's guest research pay one call, also when two run at once",
    () =>
      withWorld(async (world) => {
        const bot = await botWorld(world, 500, false, { credits: 5 });
        try {
          serveResource(outside.resource, () => demandOf());
          const results = await Promise.allSettled([
            bot.call({ prompt: "Ada Lovelace, Acme, CTO" }),
            bot.call({ prompt: "Alan Turing, Acme, CEO" }),
          ]);
          expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(
            1,
          );
          expect(await world.debits()).toHaveLength(1);
          await expect(
            bot.call({ prompt: "Grace Hopper, Acme, COO" }),
          ).rejects.toThrow("already paid its one guest research call");
          expect(await world.debits()).toHaveLength(1);
          // A quote sends the request too: it stops with the paid call.
          await expect(
            bot.quote({ prompt: "Grace Hopper, Acme, COO" }),
          ).rejects.toThrow("already paid its one guest research call");
        } finally {
          await bot.cleanup();
        }
      }),
    CASE_TIMEOUT,
  );

  it(
    "refuses guest research over the brief's credits or with a long request, charging nothing",
    () =>
      withWorld(async (world) => {
        // Each call is charged 2: a brief with 1 credit left cannot pay it.
        const bot = await botWorld(world, 500, false, { credits: 1 });
        try {
          serveResource(outside.resource, () => demandOf());
          await expect(bot.call({ prompt: "Ada, Acme, CTO" })).rejects.toThrow(
            "set maxCredits to at most 1",
          );
          // maxCredits within the brief's credits binds the price too.
          await expect(
            bot.call({ prompt: "Ada, Acme, CTO" }, { maxCredits: 1 }),
          ).rejects.toThrow("This 402 prices at 2 credits");
          await expect(
            bot.call({ prompt: "x".repeat(600) }, { maxCredits: 1 }),
          ).rejects.toThrow("Shorten the request");
          await expect(bot.quote({ prompt: "x".repeat(600) })).rejects.toThrow(
            "Shorten the request",
          );
          expect(await world.debits()).toHaveLength(0);
        } finally {
          await bot.cleanup();
        }
      }),
    CASE_TIMEOUT,
  );

  it(
    "charges model use and the x402 price to one payer, and the daily limit counts both",
    () =>
      withWorld(async (world) => {
        const bot = await botWorld(world, 500, false, undefined, {
          route: "HIRE_AGENT",
          dailyCreditCap: 3,
        });
        try {
          const { recordSokoBotTurnUsage } = await import(
            "@/services/soko-bot-billing.service"
          );
          const cap = await import("@/lib/soko-bot/daily-credit-cap");
          serveResource(outside.resource, () => demandOf());
          const paid = await bot.call({ prompt: "acme" });
          expect(paid.chargedCredits).toBe(2);
          // The turn ends: its model use (0.01 USD, 1 credit) is billed.
          const mainnet = scopes.createNetworkScope("mainnet");
          await loaded.prisma.$transaction((tx) =>
            recordSokoBotTurnUsage(
              {
                turnId: bot.turnId as string,
                sokoBotId: bot.botId,
                userId: bot.person.userId,
                costUsdMicros: 10_000n,
                ranModel: true,
              },
              tx,
              mainnet as never,
            ),
          );
          const debits = await world.debits();
          expect(debits).toHaveLength(2);
          expect(new Set(debits.map((d) => d.userId))).toEqual(
            new Set([bot.person.userId]),
          );
          const spent = await cap.botCreditsSpentSince(
            loaded.prisma,
            { id: bot.botId, workspaceId: bot.person.workspaceId },
            new Date(Date.now() - cap.DAILY_CREDIT_CAP_WINDOW_MS),
          );
          expect(spent).toBe(-debits.reduce((sum, d) => sum + d.amount, 0n));
          // 3 of 3 spent: the next turn is refused before it starts.
          expect(
            await cap.dailyCreditCapRefusal(loaded.prisma, bot.botId, 0n),
          ).toContain("daily credit limit is 3 credits");
        } finally {
          await bot.cleanup();
        }
      }),
    CASE_TIMEOUT,
  );

  it(
    "refuses an x402 price past the daily credit limit, charging nothing",
    () =>
      withWorld(async (world) => {
        // Each call is charged 2: after one, 2 + 2 passes a limit of 3.
        const bot = await botWorld(world, 500, false, undefined, {
          dailyCreditCap: 3,
        });
        try {
          serveResource(outside.resource, () => demandOf());
          await bot.call({ prompt: "one" });
          await expect(bot.call({ prompt: "two" })).rejects.toThrow(
            "daily credit limit is 3 credits",
          );
          expect(await world.debits()).toHaveLength(1);
        } finally {
          await bot.cleanup();
        }
      }),
    CASE_TIMEOUT,
  );

  it(
    "keeps room for the turn's model use before paying a seller",
    () =>
      withWorld(async (world) => {
        const bot = await botWorld(world, 500, false, undefined, {
          route: "HIRE_AGENT",
        });
        try {
          // 0.03 USD of model use: 3 credits; 2 + 3 passes the 4 the person has.
          await loaded.prisma.sokoBotTurn.update({
            where: { id: bot.turnId as string },
            data: { costUsdMicros: 30_000n },
          });
          serveResource(outside.resource, () => demandOf());
          await expect(bot.call({ prompt: "acme" })).rejects.toThrow(
            "this turn's model use",
          );
          expect(await world.debits()).toHaveLength(0);
        } finally {
          await bot.cleanup();
        }
      }),
    CASE_TIMEOUT,
  );

  it(
    "lets a question buy one small x402 answer per turn",
    () =>
      withWorld(async (world) => {
        const bot = await botWorld(world, 500, false, undefined, {
          route: "DIRECT_RESPONSE",
        });
        const config = env.getEnv();
        const kept = config.SOKO_BOT_UNATTENDED_MAX_HIRE_CREDITS;
        config.SOKO_BOT_UNATTENDED_MAX_HIRE_CREDITS = 3;
        try {
          serveResource(outside.resource, () => demandOf());
          await expect(
            bot.call({ prompt: "acme" }, { maxCredits: 4 }),
          ).rejects.toThrow("at most 3 credits");
          // A refused call left a FAILED row: it does not use up the turn.
          await loaded.prisma.sokoBotToolCall.create({
            data: {
              turnId: bot.turnId as string,
              toolCallId: "refused",
              capability: "call_x402_resource",
              inputHash: "x",
              status: "FAILED",
            },
          });
          await bot.call({ prompt: "acme" });
          await loaded.prisma.sokoBotToolCall.create({
            data: {
              turnId: bot.turnId as string,
              toolCallId: "paid",
              capability: "call_x402_resource",
              inputHash: "y",
              status: "COMPLETED",
            },
          });
          await expect(bot.call({ prompt: "more" })).rejects.toThrow(
            "one x402 call per turn",
          );
          expect(await world.debits()).toHaveLength(1);
        } finally {
          config.SOKO_BOT_UNATTENDED_MAX_HIRE_CREDITS = kept;
          await bot.cleanup();
        }
      }),
    CASE_TIMEOUT,
  );

  it(
    "hands person research only the resources that look a person up",
    () =>
      withWorld(async (world) => {
        const agentId = await world.agent();
        await loaded.mainnet().agentRegistrySpec.create({
          data: {
            agentId,
            spec: {
              resources: [
                ...SPEC.resources,
                {
                  resource: "https://agent.example.com/api/leadership",
                  method: "POST",
                  description: "Personal finance report",
                  inputSchema: null,
                },
                {
                  resource: "https://agent.example.com/api/people/enrich",
                  method: "POST",
                  description: "Enrich a person's LinkedIn profile",
                  inputSchema: null,
                },
              ],
            },
            specFormat: "X402Manifest",
            specValidatedAt: new Date(),
            syncedAt: new Date(),
          },
        });
        const { x402PersonLookups } = await import(
          "@/lib/agent-catalog/bot-x402"
        );
        const found = await x402PersonLookups(
          scopes.createNetworkScope("mainnet"),
          3,
        );
        expect(
          found
            .filter((item) => item.agentId === agentId)
            .map((item) => item.resource),
        ).toEqual(["https://agent.example.com/api/people/enrich"]);
      }),
    CASE_TIMEOUT,
  );

  it(
    "recommends a paid lookup on the owner's research request, at the start and on web reads",
    () =>
      withWorld(async (world) => {
        const bot = await botWorld(world, 500, false, undefined, {
          route: "DIRECT_RESPONSE",
        });
        const turnId = bot.turnId as string;
        const webRead = (toolCallId: string) =>
          loaded.prisma.sokoBotToolCall.create({
            data: {
              turnId,
              toolCallId,
              capability: "web_search",
              inputHash: toolCallId,
            },
          });
        try {
          await loaded.mainnet().agentRegistrySpec.update({
            where: { agentId: bot.agentId },
            data: {
              spec: {
                resources: [
                  ...SPEC.resources,
                  {
                    resource: "https://agent.example.com/api/people/enrich",
                    method: "POST",
                    description: "Enrich a person's LinkedIn profile",
                    inputSchema: null,
                  },
                ],
              },
            },
          });
          const { x402EnrichNote, x402FallbackNote, withX402ResearchNote } =
            await import("./x402-lookup-first");
          await webRead("web-1");
          // Not a research request: no note.
          expect(await x402EnrichNote(turnId)).toBeNull();
          // A failed read gets the fallback note on any owner turn.
          expect(
            await x402FallbackNote(
              turnId,
              "The page did not load (status 403).",
            ),
          ).toMatch(
            /^The page did not load \(status 403\)\. You have paid data access/,
          );

          await loaded.prisma.sokoBotTurn.update({
            where: { id: turnId },
            data: { userMessage: "please research andreas osberghaus" },
          });
          const first = await x402EnrichNote(turnId);
          expect(first).toContain("also make one paid lookup");
          expect(first).toContain("does not block the paid call");
          // The skill is named only to a version that carries it.
          expect(first).not.toContain("web-research");
          expect(first).toContain(bot.agentId);
          expect(first).toContain("/api/people/enrich");

          // The turn's message carries the same note before any tool runs.
          const asked = await withX402ResearchNote(turnId, "asked");
          expect(asked.startsWith("asked\n\n[")).toBe(true);
          expect(asked).toContain("/api/people/enrich");
          // The seller's description only on a web read, never up front.
          expect(first).toContain("Enrich a person's LinkedIn profile");
          expect(asked).not.toContain("Enrich a person's LinkedIn profile");
          await loaded.prisma.sokoBotTurn.update({
            where: { id: turnId },
            data: { versionId: "v44" },
          });
          expect(await withX402ResearchNote(turnId, "asked")).toContain(
            "Read the skill `web-research`",
          );

          // Only the owner's new words count, not the chat before them.
          await loaded.prisma.sokoBotTurn.update({
            where: { id: turnId },
            data: {
              userMessage:
                "CONTEXT (last 10 messages in this chat):\n- Sandro: please research andreas\n\nNew message:\nthanks",
            },
          });
          expect(await withX402ResearchNote(turnId, "asked")).toBe("asked");
          await loaded.prisma.sokoBotTurn.update({
            where: { id: turnId },
            data: {
              userMessage:
                "CONTEXT (last 10 messages in this chat):\n- Sandro: thanks\n\nNew message:\nplease research Francis Luz",
            },
          });
          expect(await x402EnrichNote(turnId)).toContain(bot.agentId);

          // Every read lists them: an earlier one may have failed.
          await webRead("web-2");
          expect(await x402EnrichNote(turnId)).toContain(bot.agentId);

          // Once a paid lookup is made, the note stops.
          await loaded.prisma.sokoBotToolCall.create({
            data: {
              turnId,
              toolCallId: "x402-1",
              capability: "call_x402_resource",
              inputHash: "x",
              status: "COMPLETED",
            },
          });
          expect(await x402EnrichNote(turnId)).toBeNull();
          expect(await x402FallbackNote(turnId, "failed")).toBeNull();

          // Without call_x402_resource granted, nothing to point to.
          await loaded.prisma.sokoBotToolCall.deleteMany({
            where: { turnId, capability: "call_x402_resource" },
          });
          await loaded.prisma.sokoBotTurn.update({
            where: { id: turnId },
            data: { capabilityNames: ["web_search"] },
          });
          expect(await x402EnrichNote(turnId)).toBeNull();
          expect(await x402FallbackNote(turnId, "failed")).toBeNull();
        } finally {
          await loaded.prisma.sokoBotToolCall.deleteMany({ where: { turnId } });
          await bot.cleanup();
        }
      }),
    CASE_TIMEOUT,
  );
});
