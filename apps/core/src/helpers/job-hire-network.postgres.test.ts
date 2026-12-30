import { inspectParityStatements } from "@/test/network-statement-invariants";
import {
  expectRecordedParity,
  recordingBaseline,
  sqlFieldsFor,
  withoutRecordedFields,
  writeRecordedBaseline,
} from "@/test/parity-baseline";
/**
 * The hire on the request's Network (ticket 25), through the real routes
 * `POST /v1/agents/{id}/jobs` and `POST /v1/tasks/{id}/jobs`, on a private
 * copy of a real PostgreSQL with a fixed clock: the status and body, the
 * seller, low-balance and payment-node calls in their order, every statement
 * Core's pool sent with its bound values, connection and transaction
 * boundaries, and every row the hire left.
 *
 * Today's layout is compared with `job-hire-network.base.json`, which this
 * file wrote while it ran on `origin/main`'s code (`createAgentJobForUser`,
 * `registerJobPurchase`, both routes and the bot caller as on `origin/main`):
 * RECORD_JOB_HIRE_BASE=true RUN_DATABASE_INTEGRATION_TESTS=true DATABASE_URL=postgresql://… pnpm --filter core test src/helpers/job-hire-network.postgres.test.ts
 * Times and bound values are compared as sent: the clock is fixed, so only
 * the run's random ids are named, by first appearance.
 *
 * On the split layout the same cases are compared with that recording
 * without their statements (the Job is written in raw SQL there), and the
 * Preprod hire is proven against the Mainnet one with equal Agent ids.
 *
 * Only what leaves Core is stubbed: the seller, the low-balance notice, and
 * the payment node behind the real Masumi client.
 */
import "@hono/zod-openapi";
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import * as Sentry from "@sentry/node";
import { Client, type Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { expectCoreLog } from "@/test/core-log";
import { copyPostgresTestDatabase } from "@/test/postgres-database-copy";
import { observing } from "@/test/spend-comparison";
import { onSplitLayout, testSchemaNames } from "@/test/split-layout";

const outside = vi.hoisted(() => ({
  pools: [] as Pool[],
  calls: [] as Array<{ call: string; with: unknown }>,
  seller: {
    failure: undefined as
      | undefined
      | "unreachable"
      | "ambiguous"
      | "invalid-response",
    /** Runs inside the seller's call, before it answers. */
    during: undefined as undefined | (() => Promise<void>),
  },
  /**
   * Runs once, before Core's pool sends the first statement `when` accepts:
   * an operator's action at an exact point of a hire.
   */
  gate: undefined as
    | undefined
    | {
        when: (sql: string, values: unknown[]) => boolean;
        run: () => Promise<void>;
      },
}));

vi.unmock("@/lib/db/prisma");
vi.mock("@vercel/functions", async (load) => {
  const actual = await load<typeof import("@vercel/functions")>();
  const { observePool } = await import("@/test/spend-comparison");
  return {
    ...actual,
    attachDatabasePool: (pool: Pool) => {
      outside.pools.push(pool);
      observePool(pool);
      // After the observer's, so a gated statement is sent (and logged)
      // after the gate's action.
      pool.on("connect", (client) => {
        const query = client.query.bind(client) as (...a: unknown[]) => unknown;
        (client as { query: unknown }).query = (...args: unknown[]) => {
          const [first, second] = args;
          const { text, values } =
            typeof first === "string"
              ? { text: first, values: second }
              : (first as { text: string; values?: unknown });
          const gate = outside.gate;
          if (!gate?.when(text, Array.isArray(values) ? values : []))
            return query(...args);
          outside.gate = undefined;
          return gate.run().then(() => query(...args));
        };
      });
    },
  };
});
vi.mock("@sokosumi/masumi", async (load) => {
  const actual = await load<typeof import("@sokosumi/masumi")>();
  const { ok, err } = await import("neverthrow");
  const answer = async <T>(value: T) => {
    await outside.seller.during?.();
    const kind = outside.seller.failure;
    return kind ? err({ kind, message: `seller ${kind}` }) : ok(value);
  };
  return {
    ...actual,
    createAgentClient: () => ({
      startPaidAgentJob: async (
        agent: { blockchainIdentifier: string; apiBaseUrl: string },
        identifierFromPurchaser: string,
        inputData: unknown,
      ) => {
        outside.calls.push({
          call: "startPaidAgentJob",
          with: {
            apiBaseUrl: agent.apiBaseUrl,
            identifierFromPurchaser,
            inputData,
          },
        });
        return answer({
          id: `seller-job-${identifierFromPurchaser}`,
          input_hash: "input-hash",
          identifierFromPurchaser,
          blockchainIdentifier: `purchase-${identifierFromPurchaser}`,
          payByTime: 1_775_737_949_000,
          submitResultTime: 1_775_755_949_000,
          unlockTime: 1_775_773_949_000,
          externalDisputeUnlockTime: 1_775_784_749_000,
          agentIdentifier: agent.blockchainIdentifier,
          sellerVKey: "seller-vkey",
        });
      },
      startFreeAgentJob: async (
        agent: { apiBaseUrl: string },
        inputData: unknown,
      ) => {
        outside.calls.push({
          call: "startFreeAgentJob",
          with: { apiBaseUrl: agent.apiBaseUrl, inputData },
        });
        return answer({ id: "free-seller-job" });
      },
    }),
  };
});
vi.mock("@/helpers/billing-notifications", async (load) => ({
  ...(await load<typeof import("@/helpers/billing-notifications")>()),
  notifyLowBalanceAfterCharge: async (
    wallet: unknown,
    scope: { network: string },
  ) => {
    outside.calls.push({
      call: "notifyLowBalanceAfterCharge",
      with: { wallet, network: scope.network },
    });
  },
}));

const enabled = process.env.RUN_DATABASE_INTEGRATION_TESTS === "true";
const recording = recordingBaseline() && !onSplitLayout;
const basePath = new URL("./job-hire-network.base.json", import.meta.url);
/** Each layout's Mainnet base: split compares with today's, statements aside. */
const SETUP_TIMEOUT = 120_000;
const CASE_TIMEOUT = 60_000;

const clock = new Date("2026-11-29T00:00:00.000Z");
const CREDIT = 10n ** 10n;
const CENTS_PER_LOVELACE = 10n ** 4n;
const ADA = 1_000_000n;
const ids = {
  owner: "hire-owner",
  short: "hire-short",
  member: "hire-member",
  seated: "hire-seated",
  seatless: "hire-seatless",
  unopted: "hire-unopted",
  deleted: "hire-deleted",
  organization: "hire-org",
  ownerWorkspace: "25400000-0000-4000-8000-000000000001",
  shortWorkspace: "25400000-0000-4000-8000-000000000002",
  organizationWorkspace: "25400000-0000-4000-8000-000000000003",
  unoptedWorkspace: "25400000-0000-4000-8000-000000000004",
  deletedWorkspace: "25400000-0000-4000-8000-000000000005",
  bot: "25400000-0000-4000-8000-000000000006",
  botTask: "hire-bot-task",
  free: "hire-free",
  paid: "hire-paid",
};
const botToken = "sokoBot_hire_network_personal";
const MAINNET_AGENT = "https://mainnet-agent.example.test";
const PREPROD_AGENT = "https://preprod-agent.example.test";
/** Equal Agent ids, another endpoint and price on Preprod. */
const PRICE = { mainnet: 3n * ADA, preprod: 5n * ADA };

const body = (prompt = "hello") =>
  JSON.stringify({
    inputSchema: {
      input_data: [{ id: "prompt", type: "string", name: "prompt" }],
    },
    inputData: { prompt },
    name: "Hire network fixture",
  });
const bearer = (token: string) => ({ authorization: `Bearer ${token}` });
const PREPROD_KEY = "soko_preprod_";
/** The user's Preprod key, and the header that names Preprod. */
const onPreprod = (userId: string) => ({
  ...bearer(`${PREPROD_KEY}${userId}`),
  "X-Sokosumi-Network": "preprod",
});
const json = { "content-type": "application/json" };

let database: Awaited<ReturnType<typeof copyPostgresTestDatabase>> | undefined;
let app: ReturnType<
  typeof import("@/test-fixtures/core-session").createCoreApp
>;
let node: ReturnType<
  typeof import("@/test/masumi-sync-http").stubMasumiSyncHttp
>;
const names = testSchemaNames();
const mainnetSchema = names.DATABASE_SCHEMA_MAINNET || "public";
const preprodSchema = names.DATABASE_SCHEMA_PREPROD || "public";
const sharedSchema = names.DATABASE_SCHEMA_SHARED || "public";

async function seedNetwork(network: "mainnet" | "preprod") {
  const { createNetworkScope } = await import("@/lib/db/network-scope");
  const { networkDb } = createNetworkScope(network);
  const apiBaseUrl = network === "mainnet" ? MAINNET_AGENT : PREPROD_AGENT;
  await networkDb.creditCost.create({
    data: {
      id: `hire-cost-${network}`,
      unit: "lovelace",
      centsPerUnit: CENTS_PER_LOVELACE,
      createdAt: clock,
      updatedAt: clock,
    },
  });
  for (const kind of ["free", "paid"] as const) {
    await networkDb.agent.create({
      data: {
        id: ids[kind],
        name: `Hire ${kind} Agent on ${network}`,
        blockchainIdentifier: `${kind}-agent-identifier`,
        paymentType: kind === "paid" ? "WEB3_CARDANO_V1" : "NONE",
        isShown: true,
        uptimeCount: 1,
        uptimeCheckCount: 1,
        lastUptimeCheck: clock,
        apiBaseUrl,
        description: "Hire network fixture",
        createdAt: clock,
        updatedAt: clock,
        pricing: {
          create:
            kind === "paid"
              ? {
                  id: `hire-pricing-${network}`,
                  pricingType: "FIXED",
                  fixedPricing: {
                    create: {
                      id: `hire-fixed-${network}`,
                      amounts: {
                        create: {
                          id: `hire-amount-${network}`,
                          unit: "lovelace",
                          amount: PRICE[network],
                        },
                      },
                    },
                  },
                }
              : { id: `hire-free-pricing-${network}`, pricingType: "FREE" },
        },
      },
    });
  }
}

async function seed() {
  const { default: shared } = await import("@/lib/db/prisma");
  const { createNetworkScope } = await import("@/lib/db/network-scope");
  const { hashApiKey } = await import("@/lib/coworker-api-key");
  for (const [id, workspace, preprodEnabled] of [
    [ids.owner, ids.ownerWorkspace, true],
    [ids.short, ids.shortWorkspace, true],
    [ids.member, null, false],
    [ids.seated, null, false],
    [ids.seatless, null, false],
    [ids.unopted, ids.unoptedWorkspace, false],
    [ids.deleted, ids.deletedWorkspace, true],
  ] as const) {
    await shared.user.create({
      data: {
        id,
        name: id,
        email: `${id}@example.test`,
        emailVerified: true,
        termsAccepted: true,
        preprodEnabled,
        createdAt: clock,
        updatedAt: clock,
        ...(workspace && { workspace: { create: { id: workspace } } }),
      },
    });
    await shared.apikey.create({
      data: {
        id,
        referenceId: id,
        key: createHash("sha256").update(id).digest("base64url"),
        enabled: true,
        rateLimitEnabled: false,
        createdAt: clock,
        updatedAt: clock,
      },
    });
    // A Preprod key of the same user: a key names its Network.
    if (onSplitLayout) {
      await shared.apikey.create({
        data: {
          id: `${id}-preprod`,
          referenceId: id,
          prefix: PREPROD_KEY,
          key: createHash("sha256")
            .update(`${PREPROD_KEY}${id}`)
            .digest("base64url"),
          enabled: true,
          rateLimitEnabled: false,
          createdAt: clock,
          updatedAt: clock,
        },
      });
    }
  }
  await shared.organization.create({
    data: {
      id: ids.organization,
      name: "Hire network",
      slug: ids.organization,
      preprodEnabled: true,
      createdAt: clock,
      workspace: { create: { id: ids.organizationWorkspace } },
      members: {
        create: [
          {
            id: "hire-member-membership",
            userId: ids.member,
            role: "owner",
            seatAssignedAt: clock,
          },
          {
            id: "hire-seated-membership",
            userId: ids.seated,
            role: "member",
            seatAssignedAt: clock,
          },
          {
            id: "hire-seatless-membership",
            userId: ids.seatless,
            role: "member",
          },
        ],
      },
    },
  });
  await shared.subscription.create({
    data: {
      id: "hire-subscription",
      plan: "standard",
      referenceId: ids.organization,
      status: "active",
      seats: 3,
      periodStart: new Date(clock.getTime() - 86_400_000),
      periodEnd: new Date(clock.getTime() + 30 * 86_400_000),
    },
  });
  await shared.sokoBot.create({
    data: { id: ids.bot, userId: ids.owner, workspaceId: ids.ownerWorkspace },
  });
  await shared.coworkerApiKey.create({
    data: {
      id: "hire-bot-key",
      sokoBotId: ids.bot,
      keyHash: await hashApiKey(botToken),
      keyStart: botToken.slice(0, 12),
      lastUsedAt: clock,
    },
  });
  await shared.task.create({
    data: {
      id: ids.botTask,
      name: "Hire network Task",
      ownerId: ids.owner,
      workspaceId: ids.ownerWorkspace,
      assigneeSokoBotId: ids.bot,
      status: "READY",
      createdAt: clock,
      updatedAt: clock,
    },
  });
  await seedNetwork("mainnet");
  if (onSplitLayout) await seedNetwork("preprod");
  // Mainnet credits only: the member has none, as on Preprod no one has.
  const { networkDb } = createNetworkScope("mainnet");
  for (const [userId, cents] of [
    [ids.owner, 50n * CREDIT],
    [ids.short, CREDIT],
    [ids.deleted, 50n * CREDIT],
  ] as const) {
    await networkDb.transaction.create({
      data: {
        id: `hire-grant-${userId}`,
        amount: cents,
        userId,
        createdAt: clock,
        updatedAt: clock,
        sourceCreditBucket: {
          create: {
            id: `hire-bucket-${userId}`,
            amount: cents,
            userId,
            createdAt: clock,
            updatedAt: clock,
            expiresAt: new Date(clock.getTime() + 20 * 86_400_000),
          },
        },
      },
    });
  }
}

if (enabled) {
  beforeAll(async () => {
    const source =
      process.env.POSTGRES_TEST_TEMPLATE_URL ?? process.env.DATABASE_URL;
    if (!source) throw new Error("The hire comparison needs PostgreSQL");
    database = await copyPostgresTestDatabase(source, "job_hire_test");
    vi.stubEnv("DATABASE_URL", database.url);
    vi.stubEnv("DATABASE_URL_UNPOOLED", database.url);
    vi.stubEnv("NETWORK", "Mainnet");
    vi.stubEnv("NETWORK_PREPROD_ENABLED", onSplitLayout ? "true" : "false");
    await seed();
    const { createCoreApp } = await import("@/test-fixtures/core-session");
    const { stubMasumiSyncHttp } = await import("@/test/masumi-sync-http");
    app = createCoreApp();
    node = stubMasumiSyncHttp();
    // Distinct purchases get distinct ids, as on a real node; a retry posts
    // the same body and gets the same id.
    node.purchaseId = ({ identifierFromPurchaser }) =>
      `node-purchase-${identifierFromPurchaser}`;
    await recordCatalogReads();
  }, SETUP_TIMEOUT);
  afterAll(async () => {
    try {
      vi.unstubAllGlobals();
      await Promise.all(outside.pools.map((pool) => pool.end()));
    } finally {
      vi.unstubAllEnvs();
      await database?.drop();
    }
  }, SETUP_TIMEOUT);
}

/** A connection of its own, outside Core's pool: adds no statement. */
async function direct<T>(work: (client: Client) => Promise<T>): Promise<T> {
  if (!database) throw new Error("No database copy");
  const client = new Client({ connectionString: database.url });
  await client.connect();
  try {
    return await work(client);
  } finally {
    await client.end();
  }
}

/** Every row a hire can write, on one Network's schema. */
async function networkRows(client: Client, schema: string) {
  const all = async (table: string, order = `"createdAt", id`) =>
    (
      await client.query(
        `SELECT * FROM "${schema}"."${table}" ORDER BY ${order}`,
      )
    ).rows.map(
      // Newer than the recording, and no hire writes it.
      ({ grantedByUserId: _, ...row }) => row,
    );
  return {
    jobs: await all("Job"),
    events: await all("jobEvent"),
    inputs: await all("jobInput"),
    purchases: await all("jobPurchase"),
    transactions: await all("Transaction"),
    consumptions: await all("credit_consumption"),
    buckets: await all("credit_bucket", "id"),
    agents: await all("Agent", "id"),
  };
}

async function rowsLeft() {
  return direct(async (client) => ({
    mainnet: await networkRows(client, mainnetSchema),
    ...(onSplitLayout && {
      preprod: await networkRows(client, preprodSchema),
    }),
    users: (
      await client.query(`SELECT id FROM "${sharedSchema}"."user" ORDER BY id`)
    ).rows,
  }));
}

/** The purchaser identifiers the file's hires drew, in that order. */
const purchasers: string[] = [];

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g;

/**
 * Plain data with the run's random values named: the purchaser identifier
 * the hire drew (from the seller's call), then every UUID by first
 * appearance. Times stay as they were: the clock is fixed.
 */
function named(value: unknown): unknown {
  let text = JSON.stringify(value, (_key, item) =>
    typeof item === "bigint" ? `${item}n` : item,
  );
  for (const call of outside.calls) {
    const identifier = (call.with as { identifierFromPurchaser?: string })
      .identifierFromPurchaser;
    if (identifier && !purchasers.includes(identifier))
      purchasers.push(identifier);
  }
  for (const [index, identifier] of purchasers.entries())
    text = text.replaceAll(identifier, `<purchaser ${index + 1}>`);
  const made = new Map<string, string>();
  text = text.replace(UUID, (id) => {
    if (!made.has(id)) made.set(id, `<id ${made.size + 1}>`);
    return made.get(id) ?? id;
  });
  return JSON.parse(text);
}

type One = { sql: string; values: unknown[] };
/** An autocommit statement, and the earlier ones of its group it awaited. */
type Sent = One & { after: number[] };
type Phase = { transaction: One[] } | { autocommit: Sent[] };

/** A statement's text on one line, as the phases keep it. */
const oneLine = (text: string) => text.replace(/\s+/g, " ").trim();

/**
 * The statements the hire's catalog lookup (`requireAgentForHire`) sends on
 * each Network, as it sends them by itself, for the free and the paid Agent.
 */
const catalogReads = {
  mainnet: new Set<string>(),
  preprod: new Set<string>(),
};
/**
 * Of those, the Agent read's own (the Agent and its relation loads, in one
 * batch): Prisma sends the relation loads in an order of its own, at once or
 * one by one, whatever the code awaits. The reads before the batch are not.
 */
const agentReads = new Set<string>();

async function recordCatalogReads() {
  const { requireAgentForHire } = await import("@/lib/agent-catalog/hire");
  const { getCardanoV2ReadySources, getCreditCostsOrThrow } = await import(
    "@/lib/agent-catalog/availability"
  );
  const { createNetworkScope } = await import("@/lib/db/network-scope");
  const texts = (log: Awaited<ReturnType<typeof observing>>["log"]) =>
    log.map(({ text }) => oneLine(text));
  for (const network of onSplitLayout
    ? (["mainnet", "preprod"] as const)
    : (["mainnet"] as const)) {
    const scope = createNetworkScope(network);
    const before = texts(
      (
        await observing(async () => {
          await getCreditCostsOrThrow(scope.networkDb.creditCost);
          await getCardanoV2ReadySources(scope.sharedDb, network);
        })
      ).log,
    );
    for (const agent of [ids.free, ids.paid]) {
      const { log } = await observing(() =>
        requireAgentForHire(scope, agent, null),
      );
      for (const sql of texts(log)) {
        catalogReads[network].add(sql);
        if (!before.includes(sql)) agentReads.add(sql);
      }
    }
  }
}

/**
 * The Networks whose catalog a request read: those where it sent a statement
 * of that Network's lookup that the other Network's lookup does not send
 * (the shared readiness read is both Networks').
 */
function catalogReadOn(observed: Observed): string[] {
  const all = (observed.statements as Phase[]).flatMap((phase) =>
    "autocommit" in phase ? phase.autocommit : phase.transaction,
  );
  return (["mainnet", "preprod"] as const).filter((network) =>
    all.some(
      ({ sql }) =>
        catalogReads[network].has(sql) &&
        !catalogReads[network === "mainnet" ? "preprod" : "mainnet"].has(sql),
    ),
  );
}

/**
 * The statements in the order sent, in phases: each transaction whole, in
 * its own order from BEGIN to COMMIT or ROLLBACK, and the autocommit
 * statements sent between two transactions as one group, also in the order
 * sent. `after` names the statements of the group that were answered before
 * this one was sent: the order between those is the code's, the order of the
 * others (the catalog's reads, which go out at once on several connections)
 * is the pool's. Text and bound values as sent.
 */
function sent(log: Awaited<ReturnType<typeof observing>>["log"]): Phase[] {
  const phases: Phase[] = [];
  const open = new Map<number, One[]>();
  let group: Array<{ one: Sent; answered: number | null; at: number }> = [];
  const flush = () => {
    if (group.length > 0)
      phases.push({ autocommit: group.map(({ one }) => one) });
    group = [];
  };
  for (const { connection, text, values, sent: at, answered } of log) {
    const one = { sql: oneLine(text), values };
    const transaction = open.get(connection);
    if (/^BEGIN\b/i.test(one.sql)) {
      flush();
      const started = [one];
      open.set(connection, started);
      phases.push({ transaction: started });
    } else if (transaction) {
      transaction.push(one);
      if (/^(COMMIT|ROLLBACK)\b/i.test(one.sql)) open.delete(connection);
    } else {
      const after = group.flatMap((earlier, index) =>
        earlier.answered !== null && earlier.answered < at ? [index] : [],
      );
      group.push({ one: { ...one, after }, answered, at });
    }
  }
  flush();
  return phases;
}

/**
 * `observed`'s phases in `base`'s order where only Prisma's order differs:
 * two autocommit statements may change places when both are the catalog's
 * Agent read's own (`agentReads`). Any other change of order, text or value,
 * a write's included, sent at once or not, is left as observed. Keep the
 * baseline's answer-before-send dependencies for autocommit writes.
 */
function inBaseOrder(observed: Phase[], base: Phase[]) {
  const isWrite = (sql: string) => /^(INSERT|UPDATE|DELETE)\b/i.test(sql);
  const strip = (phases: Phase[]) =>
    phases.map((phase) =>
      "autocommit" in phase
        ? {
            autocommit: phase.autocommit.map(({ sql, values, after }) => ({
              sql,
              values,
              ...(isWrite(sql) && { after }),
            })),
          }
        : phase,
    );
  if (observed.length !== base.length) return [strip(observed), strip(base)];
  const reordered = observed.map((phase, at) => {
    const there = base[at];
    if (!("autocommit" in phase) || !there || !("autocommit" in there))
      return phase;
    const key = ({ sql, values }: One) => JSON.stringify({ sql, values });
    // Each observed statement's place in the base: the nth of equal ones.
    const seen = new Map<string, number>();
    const place = phase.autocommit.map((one) => {
      const k = key(one);
      const nth = seen.get(k) ?? 0;
      seen.set(k, nth + 1);
      return there.autocommit.findIndex(
        (other, index) =>
          key(other) === k &&
          there.autocommit.slice(0, index).filter((o) => key(o) === k)
            .length === nth,
      );
    });
    if (place.includes(-1) || new Set(place).size !== there.autocommit.length)
      return phase;
    for (const [i, x] of phase.autocommit.entries())
      for (let j = 0; j < i; j += 1) {
        const y = phase.autocommit[j];
        if ((place[j] ?? -1) < (place[i] ?? -1)) continue;
        // Swapped: only two of the Agent read's own may.
        if (!y || !agentReads.has(x.sql) || !agentReads.has(y.sql))
          return phase;
      }
    return {
      autocommit: phase.autocommit
        .map((one, i) => {
          const at = place[i] ?? 0;
          const required = there.autocommit[at]?.after ?? [];
          const answered = new Set(one.after.map((index) => place[index]));
          return {
            at,
            one: {
              ...one,
              after: required.filter((index) => answered.has(index)),
            },
          };
        })
        .sort((a, b) => a.at - b.at)
        .map(({ one }) => one),
    };
  });
  return [strip(reordered), strip(base)];
}

interface Observed {
  status: number;
  body: unknown;
  outside: unknown;
  node: unknown;
  rows: unknown;
  statements?: unknown;
  [more: string]: unknown;
}

/** One request, observed: its answer, calls, statements and rows. */
async function observe(
  request: () => Promise<Response> | Response,
  {
    fixedClock = true,
    network = "mainnet",
  }: { fixedClock?: boolean; network?: "mainnet" | "preprod" } = {},
): Promise<Observed> {
  outside.calls = [];
  node.requests.length = 0;
  vi.mocked(Sentry.captureException).mockClear();
  if (fixedClock) {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(clock);
  }
  try {
    const { outcome, log } = await observing(async () => {
      const response = await request();
      // The body as sent: its text, not a parse of it.
      return { status: response.status, body: await response.text() };
    });
    await inspectParityStatements(log, network);
    const sentry = vi
      .mocked(Sentry.captureException)
      .mock.calls.map(([error]) => {
        const { name, message, code } = error as {
          name?: string;
          message?: string;
          code?: string;
        };
        return { name, code, message: message?.split("\n").at(-1) };
      });
    return named({
      ...outcome,
      outside: outside.calls,
      node: node.requests,
      sentry,
      statements: sent(log),
      rows: await rowsLeft(),
    }) as Observed;
  } finally {
    if (fixedClock) vi.useRealTimers();
  }
}

function recorded(): Record<string, Observed> {
  return existsSync(basePath)
    ? (JSON.parse(readFileSync(basePath, "utf8")) as Record<string, Observed>)
    : {};
}

/**
 * Today's layout: equal to `origin/main`'s recording, statement for
 * statement. The split layout: equal to it without the statements.
 */
function expectAsOnMain(
  name: string,
  observed: Observed,
  /** What the split layout reports to Sentry where it differs from today's. */
  split?: { sentry: unknown },
) {
  if (recording) {
    if (onSplitLayout) throw new Error("Record on today's layout only");
    // Reuse the comparison's allowed catalog order and dependency projection when recording.
    const prior = recorded()[name];
    const [canonical] = inBaseOrder(
      observed.statements as Phase[],
      (prior?.statements ?? observed.statements) as Phase[],
    );
    const stable = canonical.map((phase) =>
      "autocommit" in phase
        ? {
            autocommit: phase.autocommit.map((one) => ({
              ...one,
              after: "after" in one ? one.after : [],
            })),
          }
        : phase,
    );
    writeRecordedBaseline(basePath, {
      ...recorded(),
      [name]: { ...observed, statements: stable },
    });
    return;
  }
  const base = recorded()[name];
  if (!base) {
    expectRecordedParity(observed, base, { caseName: name });
    return;
  }
  if (!onSplitLayout) {
    const [here, there] = inBaseOrder(
      observed.statements as Phase[],
      base.statements as Phase[],
    );
    expectRecordedParity(
      { ...observed, statements: here },
      { ...base, statements: there },
      {
        caseName: name,
        business: (value) =>
          withoutRecordedFields(value, sqlFieldsFor("job-hire-network")),
      },
    );
    return;
  }
  const { statements: _here, rows: hereRows, ...here } = observed;
  const { statements: _there, rows: thereRows, ...there } = base;
  if (split) {
    expectRecordedParity(here.sentry, split.sentry, { caseName: name });
    here.sentry = there.sentry;
  }
  expectRecordedParity(renamed(here), renamed(there), { caseName: name });
  const { preprod, ...mainnetRows } = hereRows as Record<string, unknown>;
  expectRecordedParity(renamed(mainnetRows), renamed(thereRows), {
    caseName: name,
  });
  // A Mainnet hire leaves Preprod's tables as the fixture made them.
  expect(preprod).toEqual(preprodAtStart);
}

/** Ids renumbered by first appearance, for a comparison without statements. */
function renamed(value: unknown): unknown {
  const made = new Map<string, string>();
  return JSON.parse(
    JSON.stringify(value).replace(/<id \d+>/g, (id) => {
      if (!made.has(id)) made.set(id, `<id ${made.size + 1}>`);
      return made.get(id) ?? id;
    }),
  );
}

let preprodAtStart: unknown;

const hire = (
  agent: string,
  headers: Record<string, string>,
  prompt?: string,
) =>
  app.request(`https://example.com/v1/agents/${agent}/jobs`, {
    method: "POST",
    headers: { ...json, ...headers },
    body: body(prompt),
  });

type Row = Record<string, unknown>;
type NetworkRows = Record<
  "jobs" | "purchases" | "transactions" | "consumptions",
  Row[]
>;

/**
 * A successful hire's own purchase: a paid Job owns exactly one purchase
 * row, on the Job's Network, with the id the node gave the one purchase it
 * was posted (the Job's purchaser identifier and price), and the Job's debit
 * is the price; the other Network has none of it; nothing went to Sentry. A
 * free Job has no purchase and no post.
 */
function expectOwnPurchase(
  observed: Observed,
  network: "mainnet" | "preprod",
  paid?: { lovelace: bigint; charged: boolean },
) {
  expect(observed.status).toBe(201);
  expect(observed.sentry).toEqual([]);
  expect(
    catalogReadOn(observed),
    "the hire read its Network's catalog",
  ).toEqual([network]);
  const jobId = (JSON.parse(observed.body as string) as { data: Row }).data.id;
  const rows = observed.rows as Record<string, NetworkRows | undefined>;
  const here = rows[network];
  const other = onSplitLayout
    ? rows[network === "mainnet" ? "preprod" : "mainnet"]
    : undefined;
  const job = here?.jobs.find(({ id }) => id === jobId);
  expect(job, "the Job is on its Network").toBeDefined();
  const posted = (observed.node as Array<{ url: string; body: string }>)
    .filter(({ url }) => url.endsWith("/payment/purchase"))
    .map(({ url, body: sentBody }) => ({ url, body: JSON.parse(sentBody) }));
  if (!paid) {
    expect(job?.transactionId).toBeNull();
    expect(posted).toEqual([]);
    expect(here?.purchases.filter((row) => row.jobId === jobId)).toEqual([]);
    expect(other?.purchases.filter((row) => row.jobId === jobId) ?? []).toEqual(
      [],
    );
    return;
  }
  const identifier = job?.identifierFromPurchaser as string;
  expect(posted).toEqual([
    {
      url: `https://${network === "mainnet" ? "" : "preprod."}example.com/payment/purchase`,
      body: expect.objectContaining({
        identifierFromPurchaser: identifier,
        network: network === "mainnet" ? "Mainnet" : "Preprod",
        Amounts: [{ unit: "", amount: String(paid.lovelace) }],
      }),
    },
  ]);
  const externalId = `node-purchase-${identifier}`;
  expect(
    here?.purchases.filter(
      (row) => row.jobId === jobId || row.externalId === externalId,
    ),
  ).toEqual([expect.objectContaining({ jobId, externalId })]);
  expect(
    other?.purchases.filter(
      (row) => row.jobId === jobId || row.externalId === externalId,
    ) ?? [],
  ).toEqual([]);
  // The Job's debit: the price, consumed from credits only where it charges.
  const debit = here?.transactions.find(({ id }) => id === job?.transactionId);
  expect(debit?.amount).toBe(String(-paid.lovelace * CENTS_PER_LOVELACE));
  const consumed = (here?.consumptions ?? [])
    .filter(({ transactionId }) => transactionId === debit?.id)
    .reduce((sum, { amount }) => sum + BigInt(amount as string), 0n);
  expect(consumed).toBe(paid.charged ? paid.lovelace * CENTS_PER_LOVELACE : 0n);
}

describe.skipIf(!enabled)("the hire on the request's Network", () => {
  beforeAll(async () => {
    if (onSplitLayout) preprodAtStart = named((await rowsLeft()).preprod);
  });

  it(
    "hires a free Agent without the Network header",
    async () => {
      const observed = await observe(() => hire(ids.free, bearer(ids.owner)));
      expectOwnPurchase(observed, "mainnet");
      expectAsOnMain("free hire, no header", observed);
    },
    CASE_TIMEOUT,
  );

  it(
    "hires a free Agent with the Mainnet header",
    async () => {
      const observed = await observe(() =>
        hire(ids.free, {
          ...bearer(ids.owner),
          "X-Sokosumi-Network": "mainnet",
        }),
      );
      expectOwnPurchase(observed, "mainnet");
      expectAsOnMain("free hire, Mainnet header", observed);
    },
    CASE_TIMEOUT,
  );

  it(
    "hires a paid Agent without the Network header",
    async () => {
      const observed = await observe(() => hire(ids.paid, bearer(ids.owner)));
      expectOwnPurchase(observed, "mainnet", {
        lovelace: PRICE.mainnet,
        charged: true,
      });
      expectAsOnMain("paid hire, no header", observed);
    },
    CASE_TIMEOUT,
  );

  it(
    "hires a paid Agent with the Mainnet header",
    async () => {
      const observed = await observe(() =>
        hire(ids.paid, {
          ...bearer(ids.owner),
          "X-Sokosumi-Network": "mainnet",
        }),
      );
      expectOwnPurchase(observed, "mainnet", {
        lovelace: PRICE.mainnet,
        charged: true,
      });
      expectAsOnMain("paid hire, Mainnet header", observed);
    },
    CASE_TIMEOUT,
  );

  it(
    "hires for a Task as its Soko Bot",
    async () => {
      const observed = await observe(() =>
        app.request(`https://example.com/v1/tasks/${ids.botTask}/jobs`, {
          method: "POST",
          headers: { ...json, ...bearer(botToken) },
          body: JSON.stringify({
            ...JSON.parse(body()),
            agentId: ids.paid,
          }),
        }),
      );
      expectOwnPurchase(observed, "mainnet", {
        lovelace: PRICE.mainnet,
        charged: true,
      });
      expectAsOnMain("Task hire by its Soko Bot", observed);
    },
    CASE_TIMEOUT,
  );

  it(
    "refuses a Soko Bot's Task hire over its daily credit limit, before the seller",
    async () => {
      const { default: shared } = await import("@/lib/db/prisma");
      const limit = (dailyCreditCap: number | null) =>
        shared.sokoBot.update({
          where: { id: ids.bot },
          data: { dailyCreditCap },
        });
      await limit(0);
      try {
        const observed = await observe(() =>
          app.request(`https://example.com/v1/tasks/${ids.botTask}/jobs`, {
            method: "POST",
            headers: { ...json, ...bearer(botToken) },
            body: JSON.stringify({ ...JSON.parse(body()), agentId: ids.paid }),
          }),
        );
        expect(observed.status).toBe(422);
        expect(observed.body).toContain("daily credit limit is 0 credits");
        expect(observed.outside).toEqual([]);
        expect(observed.node).toEqual([]);
      } finally {
        await limit(null);
      }
    },
    CASE_TIMEOUT,
  );

  it(
    "hires as a Soko Bot decision does, on Mainnet",
    async () => {
      const { createAgentJobForUser } = await import("@/helpers/job");
      const { createNetworkScope } = await import("@/lib/db/network-scope");
      // decision-apply.ts's call, without the decision's own fences: the
      // Mainnet scope, the bot as creator, its Project (none) paying.
      const observed = await observe(async () => {
        const job = await createAgentJobForUser({
          scope: createNetworkScope("mainnet"),
          owner: {
            ownerId: ids.owner,
            organizationId: null,
            workspaceId: ids.ownerWorkspace,
          },
          creator: { kind: "soko_bot", sokoBotId: ids.bot },
          agentInput: {
            agentId: ids.paid,
            inputData: { prompt: "hello" },
            inputSchema: {
              input_data: [{ id: "prompt", type: "string", name: "prompt" }],
            },
            name: "Hire network fixture",
          },
          creditProjectId: undefined,
        });
        return Response.json({ data: { id: job.id } }, { status: 201 });
      });
      expectOwnPurchase(observed, "mainnet", {
        lovelace: PRICE.mainnet,
        charged: true,
      });
      expectAsOnMain("Soko Bot decision hire", observed);
    },
    CASE_TIMEOUT,
  );

  it(
    "refuses a paid hire the credits cannot cover, before the seller",
    async () => {
      expectAsOnMain(
        "too few credits",
        await observe(() => hire(ids.paid, bearer(ids.short))),
      );
    },
    CASE_TIMEOUT,
  );

  it(
    "refuses a paid hire of a paid Organization's member without credits",
    async () => {
      expectAsOnMain(
        "member without credits",
        await observe(() =>
          hire(ids.paid, {
            ...bearer(ids.member),
            "X-Organization-Slug": ids.organization,
          }),
        ),
      );
    },
    CASE_TIMEOUT,
  );

  it(
    "refuses a hire of a paid Organization's member without a Seat, before the seller",
    async () => {
      expectAsOnMain(
        "member without a Seat",
        await observe(() =>
          hire(ids.free, {
            ...bearer(ids.seatless),
            "X-Organization-Slug": ids.organization,
          }),
        ),
      );
    },
    CASE_TIMEOUT,
  );

  it(
    "refuses a hire whose Seat is revoked during the seller's call, at commit",
    async () => {
      outside.seller.during = () =>
        direct(async (client) => {
          await client.query(
            `UPDATE "${sharedSchema}"."member" SET "seatAssignedAt" = NULL WHERE id = $1`,
            ["hire-seated-membership"],
          );
        });
      try {
        expectAsOnMain(
          "Seat revoked during the seller's call",
          await observe(() =>
            hire(ids.free, {
              ...bearer(ids.seated),
              "X-Organization-Slug": ids.organization,
            }),
          ),
        );
      } finally {
        outside.seller.during = undefined;
      }
    },
    CASE_TIMEOUT,
  );

  for (const failure of [
    "unreachable",
    "ambiguous",
    "invalid-response",
  ] as const) {
    it(
      `answers a paid hire whose seller is ${failure}`,
      async () => {
        outside.seller.failure = failure;
        const logged =
          failure === "invalid-response"
            ? expectCoreLog(
                "error",
                "A seller started a job that Sokosumi will not track",
              )
            : expectCoreLog("warn", "A seller's start_job call failed");
        try {
          const observed = await observe(() =>
            hire(ids.paid, bearer(ids.owner)),
          );
          expectAsOnMain(`seller ${failure}`, {
            ...observed,
            logged: logged.map(({ why, fix }) => ({ why, fix })),
          });
        } finally {
          outside.seller.failure = undefined;
        }
      },
      CASE_TIMEOUT,
    );
  }

  it(
    "answers a hire whose hirer is deleted during the seller's call",
    async () => {
      outside.seller.during = () =>
        direct(async (client) => {
          await client.query(
            `DELETE FROM "${sharedSchema}"."user" WHERE id = $1`,
            [ids.deleted],
          );
        });
      try {
        expectAsOnMain(
          "hirer deleted during the seller's call",
          await observe(() => hire(ids.paid, bearer(ids.deleted))),
        );
      } finally {
        outside.seller.during = undefined;
      }
    },
    CASE_TIMEOUT,
  );

  // Opt-in: while the hire's Serializable transaction waits, PostgreSQL keeps
  // the predicate locks of every Serializable transaction the other workers
  // commit (the lock table is the cluster's), and files that write 1,000
  // rows that way beside it run out of shared memory. Run it on its own:
  // RUN_HIRE_LOCK_HOLD=true with the command above.
  it.runIf(process.env.RUN_HIRE_LOCK_HOLD === "true")(
    "waits behind a 6.25 s lock on the Job's Agent, as on origin/main",
    async () => {
      let waited = false;
      let held: Promise<void> | undefined;
      outside.seller.during = async () => {
        // Taken before the seller answers, held 6.25 s, then released.
        let locked!: () => void;
        const lockTaken = new Promise<void>((resolve) => {
          locked = resolve;
        });
        held = direct(async (client) => {
          await client.query("BEGIN");
          await client.query(
            `SELECT id FROM "${mainnetSchema}"."Agent" WHERE id = $1 FOR UPDATE`,
            [ids.paid],
          );
          locked();
          const until = performance.now() + 6_250;
          while (performance.now() < until) {
            const waiting = await client.query(
              `SELECT count(*)::int AS n FROM pg_stat_activity
               WHERE wait_event_type = 'Lock' AND pid <> pg_backend_pid()
                 AND datname = current_database()`,
            );
            if ((waiting.rows[0] as { n: number }).n > 0) waited = true;
            await new Promise((resolve) => setTimeout(resolve, 250));
          }
          await client.query("ROLLBACK");
        });
        await lockTaken;
      };
      // The split layout's raw write meets the expired transaction as P2028,
      // a transient failure kept out of Sentry; origin/main's nested create
      // met it as P2003 on its event insert, which Sentry gets. Same answer
      // and rows.
      const logged = onSplitLayout
        ? expectCoreLog(
            "warn",
            "Kept a transient external failure out of Sentry",
          )
        : [];
      try {
        const started = performance.now();
        const observed = await observe(() => hire(ids.paid, bearer(ids.owner)));
        const elapsed = performance.now() - started;
        await held;
        expectAsOnMain(
          "6.25 s lock on the Agent",
          {
            ...observed,
            // The blocker and its waiter were both seen.
            waited,
            endedBeforeTheRelease: elapsed < 6_250,
          },
          onSplitLayout ? { sentry: [] } : undefined,
        );
        expect(logged).toHaveLength(onSplitLayout ? 1 : 0);
      } finally {
        outside.seller.during = undefined;
      }
    },
    CASE_TIMEOUT,
  );

  for (const [name, request] of [
    ["OPTIONS", { method: "OPTIONS" }],
    ["PUT", { method: "PUT", headers: { ...json, ...bearer(ids.owner) } }],
    [
      "an unknown Network header",
      {
        method: "POST",
        headers: {
          ...json,
          ...bearer(ids.owner),
          "X-Sokosumi-Network": "testnet",
        },
        body: body(),
      },
    ],
  ] as const) {
    it(
      `answers ${name} on the hire route`,
      async () => {
        expectAsOnMain(
          `route answers ${name}`,
          await observe(() =>
            app.request(
              `https://example.com/v1/agents/${ids.paid}/jobs`,
              request as RequestInit,
            ),
          ),
        );
      },
      CASE_TIMEOUT,
    );
  }

  // Ticket 25's one change on today's layout: the route hands the hire the
  // request's scope, which refuses Preprod while Preprod is off (as every Job
  // route since #8598). origin/main hired on Mainnet here (its recording).
  // The Task route refuses the same way; only the shared reads of signing in
  // and of the Task's authorization are sent, no Network's catalog.
  for (const [route, request] of [
    [
      "Agent",
      () =>
        hire(ids.paid, {
          ...bearer(ids.owner),
          "X-Sokosumi-Network": "preprod",
        }),
    ],
    [
      "Task",
      () =>
        app.request(`https://example.com/v1/tasks/${ids.botTask}/jobs`, {
          method: "POST",
          headers: {
            ...json,
            ...bearer(botToken),
            "X-Sokosumi-Network": "preprod",
          },
          body: JSON.stringify({ ...JSON.parse(body()), agentId: ids.paid }),
        }),
    ],
  ] as const) {
    it.skipIf(onSplitLayout)(
      `refuses an explicit Preprod header on the ${route} route while Preprod is off, before any Network read`,
      async () => {
        const before = await rowsLeft();
        const observed = await observe(request);
        if (recording) {
          if (route === "Agent")
            expectAsOnMain(
              "main only: Preprod header while Preprod is off",
              observed,
            );
          return;
        }
        expect(observed.status).toBe(403);
        expect(JSON.parse(observed.body as string)).toEqual(
          expect.objectContaining({ error: "Forbidden", kind: "preprod_off" }),
        );
        expect(observed.outside).toEqual([]);
        expect(observed.node).toEqual([]);
        expect(catalogReadOn(observed)).toEqual([]);
        // Compare this request's rows with its own fixture immediately before it.
        expect(await rowsLeft()).toEqual(before);
      },
      CASE_TIMEOUT,
    );
  }

  it.skipIf(onSplitLayout || recording)(
    "lets only the catalog's reads change places in the comparison",
    () => {
      const base = recorded()["free hire, no header"]?.statements as Phase[];
      const first = base[0];
      if (!first || !("autocommit" in first)) throw new Error("No group");
      const group = first.autocommit;
      /** The base with statements i and i + 1 swapped, sent at once or not. */
      const swapped = (i: number, inFlight: boolean): Phase[] => {
        const [a, b] = [group[i], group[i + 1]];
        if (!a || !b) throw new Error("No pair");
        const changed = structuredClone(group);
        changed.splice(
          i,
          2,
          { ...b, after: b.after.filter((at) => at !== i) },
          { ...a, after: inFlight ? a.after : [...a.after, i] },
        );
        return [{ autocommit: changed }, ...base.slice(1)];
      };
      const same = (observed: Phase[]) => {
        const [here, there] = inBaseOrder(observed, base);
        return JSON.stringify(here) === JSON.stringify(there);
      };
      // The API key's read and its update, awaited in order on main: no
      // catalog read.
      expect(group[1]?.after).toEqual([0]);
      expect(
        [group[0], group[1]].some(
          (one) => one && catalogReads.mainnet.has(one.sql),
        ),
      ).toBe(false);
      expect(same(swapped(0, true)), "a write sent at once").toBe(false);
      expect(same(swapped(0, false)), "a write awaited").toBe(false);
      const overlapping = structuredClone(base);
      const firstOverlap = overlapping[0];
      if (!firstOverlap || !("autocommit" in firstOverlap))
        throw new Error("No group");
      const write = firstOverlap.autocommit[1];
      if (!write) throw new Error("No write");
      write.after = [];
      expect(same(overlapping), "a write sent early in the same order").toBe(
        false,
      );
      // The catalog's two reads before the Agent's, awaited in order.
      const costs = group.findIndex(
        (one, i) =>
          catalogReads.mainnet.has(one.sql) &&
          !agentReads.has(one.sql) &&
          !agentReads.has(group[i + 1]?.sql ?? "") &&
          catalogReads.mainnet.has(group[i + 1]?.sql ?? ""),
      );
      expect(costs).toBeGreaterThan(-1);
      expect(same(swapped(costs, true)), "catalog reads awaited").toBe(false);
      // Two relation loads of the Agent read.
      const pair = group.findIndex(
        (one, i) =>
          agentReads.has(one.sql) &&
          agentReads.has(group[i + 1]?.sql ?? "") &&
          one.sql !== group[i + 1]?.sql,
      );
      expect(pair).toBeGreaterThan(-1);
      expect(same(swapped(pair, true)), "the Agent's reads at once").toBe(true);
      expect(same(swapped(pair, false)), "the Agent's reads one by one").toBe(
        true,
      );
    },
  );
});

/** Both Networks' rows as stored, for a before-and-after comparison. */
const bothNetworks = () =>
  direct(async (client) => ({
    mainnet: await networkRows(client, mainnetSchema),
    preprod: await networkRows(client, preprodSchema),
  }));

/** A CHECK PostgreSQL applies to new rows only, for the length of `work`. */
async function refusing<T>(
  table: string,
  check: string,
  work: () => Promise<T>,
): Promise<T> {
  const name = "hire_refuses_the_row";
  await direct((client) =>
    client.query(
      `ALTER TABLE ${table} ADD CONSTRAINT "${name}" CHECK (${check}) NOT VALID`,
    ),
  );
  try {
    return await work();
  } finally {
    await direct((client) =>
      client.query(`ALTER TABLE ${table} DROP CONSTRAINT "${name}"`),
    );
  }
}

describe.runIf(enabled && onSplitLayout)(
  "a hire on Preprod beside Mainnet's, on the split layout",
  () => {
    const organization = { "X-Organization-Slug": ids.organization };
    const member = { ...bearer(ids.member), ...organization };
    const preprodMember = { ...onPreprod(ids.member), ...organization };

    /** Preprod's pause and generation rows (`helpers/preprod-control.ts`). */
    const control = (key: string, value: string): Promise<void> =>
      direct(async (client) => {
        await client.query(
          `INSERT INTO "${sharedSchema}"."sync_metadata" (id, key, "cursorId", "lastSyncedAt", "updatedAt")
           VALUES (gen_random_uuid()::text, $1, $2, now(), now())
           ON CONFLICT (key) DO UPDATE SET "cursorId" = EXCLUDED."cursorId"`,
          [key, value],
        );
      });
    const setPreprodOpen = (open: boolean) =>
      control("network-pause:preprod", open ? "open" : "paused");
    const raiseGeneration = () =>
      direct(async (client) => {
        const { rows } = await client.query(
          `SELECT "cursorId" FROM "${sharedSchema}"."sync_metadata" WHERE key = $1`,
          ["network-generation:preprod"],
        );
        const now = Number((rows[0] as { cursorId?: string })?.cursorId ?? 0);
        await control("network-generation:preprod", String(now + 1));
      });
    // A missing pause row is paused: the operator opened Preprod.
    beforeAll(() => setPreprodOpen(true));

    it(
      "hires the Preprod Agent of an equal id, at its endpoint and price, for a member without credits",
      async () => {
        const before = await bothNetworks();
        const observed = await observe(() => hire(ids.paid, preprodMember), {
          network: "preprod",
        });
        const after = await bothNetworks();
        expectOwnPurchase(observed, "preprod", {
          lovelace: PRICE.preprod,
          charged: false,
        });
        const job = JSON.parse(observed.body as string).data as Record<
          string,
          unknown
        >;
        // The quoted price of the Preprod Agent, which took no credits.
        expect({ credits: job.credits, ownerId: job.ownerId }).toEqual({
          credits: 5,
          ownerId: ids.member,
        });
        expect(
          (observed.outside as Array<{ call: string; with: unknown }>).map(
            ({ call, with: input }) => [
              call,
              (input as { apiBaseUrl?: string }).apiBaseUrl,
            ],
          ),
        ).toEqual([["startPaidAgentJob", PREPROD_AGENT]]);
        expect(
          (observed.node as Array<{ url: string; credential: string }>).map(
            ({ url, credential }) => [url, credential],
          ),
        ).toEqual([
          ["https://preprod.example.com/payment/purchase", "preprod payment"],
        ]);
        // The hire's and the purchase's transactions: no balance preflight
        // where no credits are charged.
        expect(
          (observed.statements as Array<Record<string, unknown>>).filter(
            (phase) => "transaction" in phase,
          ),
        ).toHaveLength(2);
        expect(after.mainnet).toEqual(before.mainnet);
        const [debit, ...moreDebits] = after.preprod.transactions;
        const [created, ...moreJobs] = after.preprod.jobs;
        expect({ moreDebits, moreJobs }).toEqual({
          moreDebits: before.preprod.transactions,
          moreJobs: before.preprod.jobs,
        });
        expect(debit?.amount).toBe(String(-PRICE.preprod * CENTS_PER_LOVELACE));
        expect(created).toMatchObject({
          transactionId: debit?.id,
          ownerId: ids.member,
          organizationId: ids.organization,
          agentApiBaseUrl: PREPROD_AGENT,
          // One price, so the node is held to it.
          purchaseAmountMatchRequired: true,
        });
        expect(after.preprod.consumptions).toEqual([]);
        expect(after.preprod.buckets).toEqual([]);
        expect(
          after.preprod.purchases.map(({ jobId }) => jobId as string),
        ).toEqual([created?.id]);
        expect(
          after.preprod.events.map(({ jobId, status }) => [jobId, status]),
        ).toEqual([[created?.id, "INITIATED"]]);
        expect(
          after.preprod.agents.map(({ id, jobCount }) => [id, jobCount]),
        ).toEqual([
          [ids.free, 0],
          [ids.paid, 1],
        ]);

        // Read back through Job detail and events on its Network only.
        const read = (path: string, headers: Record<string, string>) =>
          app.request(`https://example.com/v1/jobs/${created?.id}${path}`, {
            headers,
          });
        const detail = await read("", preprodMember);
        expect(detail.status).toBe(200);
        expect((await detail.json()).data.id).toBe(created?.id);
        const events = await read("/events", preprodMember);
        expect(events.status).toBe(200);
        expect((await read("", member)).status).toBe(404);
      },
      CASE_TIMEOUT,
    );

    it(
      "hires a free Preprod Agent with no debit",
      async () => {
        const before = await bothNetworks();
        const observed = await observe(
          () => hire(ids.free, onPreprod(ids.owner)),
          { network: "preprod" },
        );
        const after = await bothNetworks();
        expectOwnPurchase(observed, "preprod");
        expect(observed.outside).toEqual([
          {
            call: "startFreeAgentJob",
            with: { apiBaseUrl: PREPROD_AGENT, inputData: { prompt: "hello" } },
          },
        ]);
        expect(after.mainnet).toEqual(before.mainnet);
        expect(after.preprod.transactions).toEqual(before.preprod.transactions);
        expect(after.preprod.jobs).toHaveLength(before.preprod.jobs.length + 1);
        expect(after.preprod.jobs.at(-1)).toMatchObject({
          jobType: "FREE",
          transactionId: null,
          ownerId: ids.owner,
        });
      },
      CASE_TIMEOUT,
    );

    it(
      "refuses a fresh Preprod hire while Preprod is paused, before the seller",
      async () => {
        await setPreprodOpen(false);
        try {
          const before = await bothNetworks();
          const observed = await observe(
            () => hire(ids.paid, onPreprod(ids.owner)),
            { network: "preprod" },
          );
          expect(observed.status).toBe(503);
          expect(JSON.parse(observed.body as string)).toEqual(
            expect.objectContaining({ kind: "preprod_paused" }),
          );
          expect({ outside: observed.outside, node: observed.node }).toEqual({
            outside: [],
            node: [],
          });
          expect(await bothNetworks()).toEqual(before);
        } finally {
          await setPreprodOpen(true);
        }
      },
      CASE_TIMEOUT,
    );

    for (const [change, during, status, kind] of [
      ["paused", () => setPreprodOpen(false), 503, "preprod_paused"],
      [
        "reset (its generation raised)",
        raiseGeneration,
        409,
        "concurrency_conflict",
      ],
    ] as const) {
      it(
        `writes nothing for a Preprod hire admitted before Preprod was ${change}`,
        async () => {
          const before = await bothNetworks();
          outside.seller.during = during;
          try {
            const observed = await observe(
              () => hire(ids.paid, onPreprod(ids.owner)),
              { network: "preprod" },
            );
            expect(observed.status).toBe(status);
            expect(JSON.parse(observed.body as string)).toEqual(
              expect.objectContaining({ kind }),
            );
            // Admitted: the seller was called, then the write refused.
            expect(
              (observed.outside as Array<{ call: string }>).map(
                ({ call }) => call,
              ),
            ).toEqual(["startPaidAgentJob"]);
            expect(observed.node).toEqual([]);
            expect(await bothNetworks()).toEqual(before);
          } finally {
            outside.seller.during = undefined;
            await setPreprodOpen(true);
          }
        },
        CASE_TIMEOUT,
      );
    }

    /** The real operator actions (`helpers/preprod-control.ts`). */
    const operator = async () => {
      const { setPreprodPaused, raisePreprodGeneration } = await import(
        "@/helpers/preprod-control"
      );
      const switchTo = async (paused: boolean) => {
        await setPreprodPaused({
          paused,
          operatorId: ids.owner,
          reason: "Hire fixture maintenance",
        });
      };
      return {
        pause: () => switchTo(true),
        open: () => switchTo(false),
        raise: async () => {
          await raisePreprodGeneration();
        },
      };
    };
    const PAUSE_KEY = "network-pause:preprod";
    const GENERATION_KEY = "network-generation:preprod";

    it(
      "refuses a Preprod hire whose first read of the generation meets a pause and a reset, before the seller",
      async () => {
        const { pause, open, raise } = await operator();
        const before = await bothNetworks();
        // Paused and reset just before the hire first reads the generation;
        // opened again while the seller works, if the seller is called.
        outside.gate = {
          when: (_sql, values) => values.includes(GENERATION_KEY),
          run: async () => {
            await pause();
            await raise();
          },
        };
        outside.seller.during = open;
        try {
          const observed = await observe(
            () => hire(ids.paid, onPreprod(ids.owner)),
            { network: "preprod" },
          );
          expect(observed.status).toBe(503);
          expect(JSON.parse(observed.body as string)).toEqual(
            expect.objectContaining({ kind: "preprod_paused" }),
          );
          expect({ outside: observed.outside, node: observed.node }).toEqual({
            outside: [],
            node: [],
          });
          expect(await bothNetworks()).toEqual(before);
        } finally {
          outside.gate = undefined;
          outside.seller.during = undefined;
          await setPreprodOpen(true);
        }
      },
      CASE_TIMEOUT,
    );

    it(
      "refuses a Preprod hire whose catalog was read before a reset and a new endpoint, before the seller",
      async () => {
        const { pause, open, raise } = await operator();
        const endpoint = (url: string) =>
          direct(async (client) => {
            await client.query(
              `UPDATE "${preprodSchema}"."Agent" SET "apiBaseUrl" = $1 WHERE id = $2`,
              [url, ids.paid],
            );
          });
        const before = await bothNetworks();
        // After the catalog was read, before the next read of the pause:
        // paused, reset, the Agent moved to a new endpoint, opened again.
        let catalogSent = false;
        outside.gate = {
          when: (sql, values) => {
            catalogSent ||= catalogReads.preprod.has(oneLine(sql));
            return catalogSent && values.includes(PAUSE_KEY);
          },
          run: async () => {
            await pause();
            await raise();
            await endpoint("https://new-preprod-agent.example.test");
            await open();
          },
        };
        try {
          const observed = await observe(
            () => hire(ids.paid, onPreprod(ids.owner)),
            { network: "preprod" },
          );
          await endpoint(PREPROD_AGENT);
          expect(observed.status).toBe(409);
          expect(JSON.parse(observed.body as string)).toEqual(
            expect.objectContaining({ kind: "concurrency_conflict" }),
          );
          expect({ outside: observed.outside, node: observed.node }).toEqual({
            outside: [],
            node: [],
          });
          expect(await bothNetworks()).toEqual(before);
        } finally {
          outside.gate = undefined;
          await endpoint(PREPROD_AGENT);
          await setPreprodOpen(true);
        }
      },
      CASE_TIMEOUT,
    );

    it(
      "hires on Preprod under a generation raised before the hire",
      async () => {
        await raiseGeneration();
        const observed = await observe(
          () => hire(ids.paid, onPreprod(ids.owner)),
          { network: "preprod" },
        );
        expectOwnPurchase(observed, "preprod", {
          lovelace: PRICE.preprod,
          charged: false,
        });
      },
      CASE_TIMEOUT,
    );

    it(
      "hires on Mainnet while Preprod is paused, without reading Preprod's state",
      async () => {
        await setPreprodOpen(false);
        try {
          const observed = await observe(() =>
            hire(ids.free, bearer(ids.owner)),
          );
          expectOwnPurchase(observed, "mainnet");
          // The catalog's rail-readiness row is read as on main; Preprod's
          // pause and generation are not.
          const sentText = JSON.stringify(observed.statements);
          expect(sentText).not.toContain("network-pause:preprod");
          expect(sentText).not.toContain("network-generation:preprod");
          expect(sentText).not.toContain("FOR SHARE");
        } finally {
          await setPreprodOpen(true);
        }
      },
      CASE_TIMEOUT,
    );

    it(
      "refuses a Preprod hire without access before the seller and any Network row",
      async () => {
        const before = await bothNetworks();
        const observed = await observe(
          () => hire(ids.paid, onPreprod(ids.unopted)),
          { network: "preprod" },
        );
        expect(observed.status).toBe(403);
        expect(JSON.parse(observed.body as string)).toEqual(
          expect.objectContaining({ kind: "preprod_access_required" }),
        );
        expect({ outside: observed.outside, node: observed.node }).toEqual({
          outside: [],
          node: [],
        });
        expect(await bothNetworks()).toEqual(before);
      },
      CASE_TIMEOUT,
    );

    for (const [network, failingAt, table, check] of [
      ["mainnet", "the Job, after the debit", "Job", "false"],
      [
        "mainnet",
        "the Agent's counter, after the Job's event and input",
        "Agent",
        `"jobCount" < 0`,
      ],
      ["preprod", "the Job, after the recorded price", "Job", "false"],
      [
        "preprod",
        "the Agent's counter, after the Job's event and input",
        "Agent",
        `"jobCount" < 0`,
      ],
    ] as const) {
      it(
        `rolls a ${network} hire back whole when ${failingAt} fails`,
        async () => {
          const schema = network === "mainnet" ? mainnetSchema : preprodSchema;
          const before = await bothNetworks();
          const observed = await refusing(`"${schema}"."${table}"`, check, () =>
            observe(
              () =>
                hire(
                  ids.paid,
                  network === "preprod"
                    ? onPreprod(ids.owner)
                    : bearer(ids.owner),
                ),
              { network },
            ),
          );
          expect(observed.status).toBe(500);
          // The seller's job is the one side effect that survives: it was
          // started before the local transaction, as on today's layout.
          expect(
            (observed.outside as Array<{ call: string }>).map(
              ({ call }) => call,
            ),
          ).toEqual(["startPaidAgentJob"]);
          expect(observed.node).toEqual([]);
          expect(await bothNetworks()).toEqual(before);
        },
        CASE_TIMEOUT,
      );
    }

    const setMemberSeat = (membershipId: string, assigned: boolean) =>
      direct(async (client) => {
        await client.query(
          `UPDATE "${sharedSchema}"."member" SET "seatAssignedAt" = $1 WHERE id = $2`,
          [assigned ? clock : null, membershipId],
        );
      });

    for (const kind of ["paid", "free"] as const) {
      it(
        `refuses a ${kind} Preprod hire for a paid Organization's member without a Seat before the seller, and succeeds once seated`,
        async () => {
          await setMemberSeat("hire-seatless-membership", false);
          try {
            const mainnetControl = await observe(() =>
              hire(ids[kind], {
                ...bearer(ids.seatless),
                ...organization,
              }),
            );
            const before = await bothNetworks();
            const observed = await observe(
              () =>
                hire(ids[kind], {
                  ...onPreprod(ids.seatless),
                  ...organization,
                }),
              { network: "preprod" },
            );
            expect(observed.status).toBe(403);
            expect(JSON.parse(observed.body as string)).toEqual(
              expect.objectContaining({
                error: "Forbidden",
                kind: "organization_seat_required",
                message:
                  "An assigned seat is required to use this organization",
              }),
            );
            expect({
              status: observed.status,
              body: JSON.parse(observed.body as string),
            }).toEqual({
              status: mainnetControl.status,
              body: JSON.parse(mainnetControl.body as string),
            });
            expect({
              outside: observed.outside,
              node: observed.node,
              sentry: observed.sentry,
              catalog: catalogReadOn(observed),
            }).toEqual({ outside: [], node: [], sentry: [], catalog: [] });
            expect(await bothNetworks()).toEqual(before);

            // Seated with zero wallet: Preprod access and open controls are
            // active, and the missing Seat was the sole reason for the refusal.
            await setMemberSeat("hire-seatless-membership", true);
            const seatedBefore = await bothNetworks();
            const seatedObserved = await observe(
              () =>
                hire(ids[kind], {
                  ...onPreprod(ids.seatless),
                  ...organization,
                }),
              { network: "preprod" },
            );
            const seatedAfter = await bothNetworks();
            if (kind === "paid") {
              expectOwnPurchase(seatedObserved, "preprod", {
                lovelace: PRICE.preprod,
                charged: false,
              });
              expect(seatedObserved.outside).toEqual([
                {
                  call: "startPaidAgentJob",
                  with: expect.objectContaining({ apiBaseUrl: PREPROD_AGENT }),
                },
              ]);
              expect(seatedAfter.mainnet).toEqual(seatedBefore.mainnet);
              expect(seatedAfter.preprod.buckets).toEqual([]);
              expect(seatedAfter.preprod.consumptions).toEqual([]);
            } else {
              expectOwnPurchase(seatedObserved, "preprod");
              expect(seatedObserved.outside).toEqual([
                {
                  call: "startFreeAgentJob",
                  with: {
                    apiBaseUrl: PREPROD_AGENT,
                    inputData: { prompt: "hello" },
                  },
                },
              ]);
              expect(seatedAfter.mainnet).toEqual(seatedBefore.mainnet);
              expect(seatedAfter.preprod.transactions).toEqual(
                seatedBefore.preprod.transactions,
              );
            }
          } finally {
            await setMemberSeat("hire-seatless-membership", false);
          }
        },
        CASE_TIMEOUT,
      );

      it(
        `refuses a ${kind} Preprod hire whose Seat is revoked during the seller's call, at commit`,
        async () => {
          await setMemberSeat("hire-seated-membership", true);
          const before = await bothNetworks();
          let enteredBarrier = false;
          outside.seller.during = async () => {
            enteredBarrier = true;
            await setMemberSeat("hire-seated-membership", false);
          };
          try {
            const observed = await observe(
              () =>
                hire(ids[kind], {
                  ...onPreprod(ids.seated),
                  ...organization,
                }),
              { network: "preprod" },
            );
            expect(enteredBarrier, "seller barrier was entered").toBe(true);
            const mainnetBase = recorded()[
              "Seat revoked during the seller's call"
            ] as Observed;
            const mainnetBody = JSON.parse(
              mainnetBase.body as string,
            ) as Record<string, unknown>;
            const observedBody = JSON.parse(observed.body as string) as Record<
              string,
              unknown
            >;
            expect(observed.status).toBe(mainnetBase.status);
            expect({
              error: observedBody.error,
              kind: observedBody.kind,
              message: observedBody.message,
            }).toEqual({
              error: mainnetBody.error,
              kind: mainnetBody.kind,
              message: mainnetBody.message,
            });
            // The external seller start happened before revocation; no local
            // Job, debit, consumption, notice, or payment purchase committed.
            expect(observed.outside).toEqual([
              {
                call:
                  kind === "paid" ? "startPaidAgentJob" : "startFreeAgentJob",
                with: expect.objectContaining({ apiBaseUrl: PREPROD_AGENT }),
              },
            ]);
            expect(observed.node).toEqual([]);
            expect(observed.sentry).toEqual([]);
            expect(await bothNetworks()).toEqual(before);
          } finally {
            outside.seller.during = undefined;
            await setMemberSeat("hire-seated-membership", false);
          }
        },
        CASE_TIMEOUT,
      );
    }
  },
);

const HIRES = 1_000;

/**
 * What 1,000 hires leave in their ids and times, on both layouts, compared
 * with origin/main's (today's layout): each id's time against its row's
 * creation time, the order of ids against the order of the hires, the Job's,
 * event's and input's ids and times against each other, and a page walk by
 * (createdAt, id) across rows of one millisecond.
 */
async function idsOfHires(fixed: boolean) {
  const { createAgentJobForUser } = await import("@/helpers/job");
  const { createNetworkScope } = await import("@/lib/db/network-scope");
  if (fixed) {
    // Ahead of every id this process took: the uuid package's v7 keeps the
    // latest millisecond it saw, so a clock set back would date ids later.
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(Date.now() + 86_400_000));
  }
  const hired: string[] = [];
  /** What each hire returned of its first event: its status and input. */
  const returned = new Map<string, { status?: string; inputId?: string }>();
  try {
    for (let index = 0; index < HIRES; index += 1) {
      const job = await createAgentJobForUser({
        scope: createNetworkScope("mainnet"),
        owner: {
          ownerId: ids.owner,
          organizationId: null,
          workspaceId: ids.ownerWorkspace,
        },
        creator: { kind: "user", userId: ids.owner },
        agentInput: {
          agentId: ids.free,
          inputData: { prompt: `hire ${index}` },
          inputSchema: {
            input_data: [{ id: "prompt", type: "string", name: "prompt" }],
          },
          name: `Id order ${fixed}`,
        },
      });
      hired.push(job.id);
      returned.set(job.id, {
        status: job.events[0]?.status,
        inputId: job.events[0]?.input?.id,
      });
    }
  } finally {
    if (fixed) vi.useRealTimers();
  }
  const time = (id: string) =>
    Number.parseInt(id.slice(0, 8) + id.slice(9, 13), 16);
  return direct(async (client) => {
    const rows = (
      await client.query(
        `SELECT j.id, j."createdAt" AS "jobAt", j."updatedAt" AS "jobUpdatedAt",
                e.id AS "eventId", e."createdAt" AS "eventAt", e."updatedAt" AS "eventUpdatedAt",
                i.id AS "inputId", i."createdAt" AS "inputAt", i."updatedAt" AS "inputUpdatedAt"
         FROM "${mainnetSchema}"."Job" j
         JOIN "${mainnetSchema}"."jobEvent" e ON e."jobId" = j.id
         JOIN "${mainnetSchema}"."jobInput" i ON i."eventId" = e.id
         WHERE j.id = ANY($1::text[])`,
        [hired],
      )
    ).rows as Array<Record<string, string>>;
    const byId = new Map(rows.map((row) => [row.id, row]));
    const inOrder = hired.map((id) => byId.get(id) ?? { id: "" });
    const pages: string[] = [];
    let cursor: { at: Date; id: string } | undefined;
    for (;;) {
      const page = (
        await client.query(
          `SELECT id, "createdAt" FROM "${mainnetSchema}"."Job"
           WHERE id = ANY($1::text[])
             AND ($2::timestamp IS NULL OR ("createdAt", id) < ($2::timestamp, $3::text))
           ORDER BY "createdAt" DESC, id DESC LIMIT 37`,
          [hired, cursor?.at ?? null, cursor?.id ?? null],
        )
      ).rows as Array<{ id: string; createdAt: Date }>;
      if (page.length === 0) break;
      pages.push(...page.map(({ id }) => id));
      const last = page.at(-1);
      cursor = last && { at: last.createdAt, id: last.id };
    }
    const ms = (value: unknown) => (value as Date).getTime();
    return {
      rows: rows.length,
      // Rows whose id carries a later time than their creation time.
      idTimeAfterCreation: inOrder.filter(
        (row) =>
          time(row.id) > ms(row.jobAt) ||
          time(row.eventId) > ms(row.eventAt) ||
          time(row.inputId) > ms(row.inputAt),
      ).length,
      idsInHireOrder: [...hired].sort().join() === hired.join(),
      jobBeforeEventBeforeInput: inOrder.every(
        (row) => row.id < row.eventId && row.eventId < row.inputId,
      ),
      oneInstantPerHire: inOrder.every((row) =>
        [
          row.jobUpdatedAt,
          row.eventAt,
          row.eventUpdatedAt,
          row.inputAt,
          row.inputUpdatedAt,
        ].every((at) => ms(at) === ms(row.jobAt)),
      ),
      allInOneMillisecond:
        new Set(inOrder.map((row) => ms(row.jobAt))).size === 1,
      pagesWalkTheHiresBackwards: pages.join() === [...hired].reverse().join(),
      // The hire returns the event and input it wrote.
      returnsItsEventAndInput: inOrder.every(
        (row) =>
          returned.get(row.id)?.status === "INITIATED" &&
          returned.get(row.id)?.inputId === row.inputId,
      ),
    };
  });
}

describe.skipIf(!enabled)("the ids and times of 1,000 hires", () => {
  for (const fixed of [false, true]) {
    it(
      `are as on origin/main with a ${fixed ? "fixed" : "running"} clock`,
      async () => {
        const seen = await idsOfHires(fixed);
        if (recording) {
          if (onSplitLayout) throw new Error("Record on today's layout only");
          writeRecordedBaseline(basePath, {
            ...recorded(),
            [`ids, ${fixed ? "fixed" : "running"} clock`]: {
              ...seen,
              allInOneMillisecond: fixed,
              idTimeAfterCreation: 0,
            },
          });
          return;
        }
        const base = recorded()[`ids, ${fixed ? "fixed" : "running"} clock`];
        // A running clock puts the hires in several milliseconds, or one.
        // origin/main's Prisma ids can carry a later time than the row
        // (`idTimeAfterCreation` in the base, a count that varies by run);
        // the split layout's ids are taken before the row time: none.
        const {
          allInOneMillisecond: _here,
          idTimeAfterCreation,
          ...here
        } = seen;
        const {
          allInOneMillisecond: _there,
          idTimeAfterCreation: _onMain,
          ...there
        } = base as unknown as typeof seen;
        expectRecordedParity(here, there, {
          caseName: `ids, ${fixed ? "fixed" : "running"} clock`,
        });
        if (fixed) expect(seen.allInOneMillisecond).toBe(true);
        if (onSplitLayout) expect(idTimeAfterCreation).toBe(0);
      },
      HIRES * 200,
    );
  }
});
