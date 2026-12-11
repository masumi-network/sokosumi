import { inspectParityStatements } from "@/test/network-statement-invariants";
import {
  expectRecordedParity,
  recordingBaseline,
  sqlFieldsFor,
  withoutRecordedFields,
  writeRecordedBaseline,
} from "@/test/parity-baseline";
/**
 * `GET /sync/task-payment-claims` and `GET /sync/preprod/task-payment-claims`
 * on a real PostgreSQL: the real route, the real handler and lease, the real
 * claim service, and a double of each Network's payment node.
 *
 * - Mainnet: every statement of a tick as the driver sent its text, its
 *   binds and its transactions, and how the queue's reads went out together
 *   (how many, on how many connections, each before any was answered), as
 *   `origin/main` sent them (`claims-mainnet.base.json`, recorded on
 *   `origin/main` with RECORD_CLAIMS_MAINNET_BASE=true), on both layouts.
 * - Preprod, before it runs: switched off (both layouts) or forced off by
 *   Core's own environment parser, nothing is sent; an unreadable control or
 *   a pause takes one read and no lock; a change before the run's start ends
 *   it skipped.
 * - Preprod at work (split layout): a tick admitted while open finishes its
 *   claims through a pause; a raise, an unreadable control or a lost lease
 *   refuses every claim write, the claim left as it was. Every write of a
 *   tick takes the pause row and then its Lock row in its own transaction,
 *   decided by PostgreSQL's plans. Ticket 41's contract (a claim of an old
 *   generation after a reopen without a wipe) is pinned as it behaves.
 * - Mainnet's tick is not held up by a Preprod tick whose node never
 *   answers, and sends no statement to Preprod. Opt-in
 *   (`RUN_HIRE_LOCK_HOLD=true`): nor by Preprod's claim table locked 6.25 s.
 * - A deletion while the switch is off, with a PENDING Preprod claim, and
 *   the tick after the switch is on again.
 *
 * RUN_DATABASE_INTEGRATION_TESTS=true DATABASE_URL=postgresql://… pnpm --filter core test src/routes/sync/task-payment-claims/get.postgres.test.ts
 */
// First: the deletion cases load Core's `/v1` router, whose schemas need
// `.openapi` on the ones `@sokosumi/utils` exports.
import "@hono/zod-openapi";

import { readFileSync } from "node:fs";
import { createPrismaClient } from "@sokosumi/database/client";
import { err, ok } from "neverthrow";
import { Client, type Pool } from "pg";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import type { Network } from "@/lib/network";
import { coreLogEvents, expectCoreLog } from "@/test/core-log";
import { copyPostgresTestDatabase } from "@/test/postgres-database-copy";
import {
  holdCommit,
  inFlow,
  observePool,
  observing,
} from "@/test/spend-comparison";
import { onSplitLayout, testSchemaNames } from "@/test/split-layout";
import {
  fanOutsOf,
  inSendOrder,
  isControl,
  planOf as planOfOn,
  type Sent,
} from "@/test/statement-log";

type Deployment = "Mainnet" | "Preprod";
type CreateAnswer = "ok" | "permanent" | "transient" | "throw";
type ResolveAnswer = "ok" | "ambiguous" | "mismatch" | "not_found";

const state = vi.hoisted(() => ({
  pools: [] as Pool[],
  on: false,
  /** The environment as Core's own parser read it, when a case sets one. */
  parsed: undefined as undefined | Record<string, unknown>,
  validateEnv: undefined as undefined | (() => Record<string, unknown>),
  deployment: "Mainnet" as "Mainnet" | "Preprod",
  checkIn: vi.fn((..._args: unknown[]) => "test-check-in"),
  captureMessage: vi.fn(),
  captureException: vi.fn(),
}));
vi.mock("@/config/env", async (load) => {
  const actual = await load<typeof import("@/config/env")>();
  state.validateEnv = actual.validateEnv as () => Record<string, unknown>;
  return {
    ...actual,
    getEnv: () =>
      state.parsed ?? {
        ...actual.getEnv(),
        DATABASE_URL: process.env.DATABASE_URL!,
        NETWORK: state.deployment,
        NETWORK_PREPROD_ENABLED: state.on,
      },
  };
});
vi.mock("@sentry/node", async (load) => ({
  ...(await load<typeof import("@sentry/node")>()),
  captureCheckIn: state.checkIn,
  captureMessage: state.captureMessage,
  captureException: state.captureException,
}));

/** The work each request deferred, kept apart when requests overlap. */
const deferred = await vi.hoisted(async () => {
  const { AsyncLocalStorage } = await import("node:async_hooks");
  return new AsyncLocalStorage<Promise<unknown>[]>();
});
// Partial: `prisma.ts` also imports `attachDatabasePool` from here.
vi.mock("@vercel/functions", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@vercel/functions")>()),
  attachDatabasePool(pool: Pool) {
    state.pools.push(pool);
    observePool(pool);
  },
  waitUntil: vi.fn((work: Promise<unknown>) => {
    deferred.getStore()?.push(work);
  }),
}));

/** Runs once the tick has started its claim sync, before any claim write. */
const hooks = vi.hoisted(() => ({
  beforeSync: undefined as undefined | (() => Promise<void>),
  /**
   * Runs in the tick's `nth` Preprod fence stamp, in its transaction before
   * its first statement (1: the first claim's lease).
   */
  beforeStamp: undefined as
    | undefined
    | { nth: number; run: () => Promise<unknown> },
}));
vi.mock("@/services/task-payment-claim.service", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("@/services/task-payment-claim.service")
    >();
  return {
    ...actual,
    syncPendingTaskPaymentClaims: (async (scope, options) => {
      const before = hooks.beforeSync;
      hooks.beforeSync = undefined;
      await before?.();
      const fence = options?.fence;
      // Mainnet has no fence: its call goes through as it came.
      if (!fence) return actual.syncPendingTaskPaymentClaims(scope, options);
      let stamps = 0;
      return actual.syncPendingTaskPaymentClaims(scope, {
        ...options,
        fence: {
          ...fence,
          stamp: async (tx) => {
            stamps += 1;
            const hook = hooks.beforeStamp;
            if (hook?.nth === stamps) {
              hooks.beforeStamp = undefined;
              await hook.run();
            }
            return fence.stamp(tx);
          },
        },
      });
    }) satisfies typeof actual.syncPendingTaskPaymentClaims,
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

/** Each Network's payment node: what it answers and what it was asked. */
const node = vi.hoisted(() => ({
  calls: [] as {
    network: string;
    call: "create" | "resolve";
    reference: string;
  }[],
  create: {} as Record<string, CreateAnswer>,
  resolve: {} as Record<string, ResolveAnswer>,
  /** Answers of one claim, by its reference, before its Network's. */
  byReference: {} as Record<
    string,
    { create?: CreateAnswer; resolve?: ResolveAnswer }
  >,
  /** While set for a Network, its node answers nothing until this settles. */
  silent: {} as Record<string, Promise<void>>,
  /** Runs once the node has answered, before the claim's write. */
  afterReply: undefined as undefined | (() => Promise<void>),
}));
vi.mock("@/clients/masumi", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/clients/masumi")>();
  const replied = async () => {
    const after = node.afterReply;
    node.afterReply = undefined;
    await after?.();
  };
  return {
    ...actual,
    masumiClients: (network: string) => ({
      payment: {
        createPurchaseFromMasumiTaskPayment: async (payload: {
          blockchainIdentifier: string;
        }) => {
          node.calls.push({
            network,
            call: "create",
            reference: payload.blockchainIdentifier,
          });
          await node.silent[network];
          const answer =
            node.byReference[payload.blockchainIdentifier]?.create ??
            node.create[network] ??
            "ok";
          await replied();
          if (answer === "throw") throw new Error("node client crashed");
          if (answer === "ok")
            return ok({ id: `purchase-${payload.blockchainIdentifier}` });
          return err({ kind: answer, message: `node says ${answer}` });
        },
        resolveMasumiTaskPaymentPurchase: async (payload: {
          blockchainIdentifier: string;
        }) => {
          node.calls.push({
            network,
            call: "resolve",
            reference: payload.blockchainIdentifier,
          });
          await node.silent[network];
          const answer =
            node.byReference[payload.blockchainIdentifier]?.resolve ??
            node.resolve[network] ??
            "ambiguous";
          await replied();
          if (answer === "ok")
            return ok({ id: `purchase-${payload.blockchainIdentifier}` });
          return err({ kind: answer, message: `node says ${answer}` });
        },
      },
    }),
  };
});

const url = process.env.DATABASE_URL;
const enabled =
  process.env.RUN_DATABASE_INTEGRATION_TESTS === "true" &&
  url?.startsWith("postgres");
const recording = recordingBaseline();
const LAYOUT = onSplitLayout ? "split layout" : "today's layout";
const BASE_FILE = new URL("./claims-mainnet.base.json", import.meta.url);

const auth = { headers: { Authorization: "Bearer test-cron-secret" } };
const NOW = new Date("2026-11-30T12:00:00Z");
const MINUTE = 60_000;

/** Fixed ids: a recorded statement binds them as they are. */
const ids = {
  user: "01970000-0000-7000-8000-0000000000a1",
  grant: "01970000-0000-7000-8000-0000000000b1",
  bucket: "01970000-0000-7000-8000-0000000000c1",
  debit: (n: number) => idOf("1", n),
  consumption: (n: number) => idOf("2", n),
  claim: (n: number) => idOf("3", n),
};
/** The n-th fixed id of a kind; below 10 as the recordings bind them. */
function idOf(kind: string, n: number) {
  return n < 10
    ? `01970000-0000-7000-8000-000000000${kind}${n}0`
    : `01970000-0000-7000-8000-${kind}${String(n).padStart(11, "0")}`;
}
const reference = (n: number) => `${"ab".repeat(19)}${n}${n}`;

/** A stored V1 purchase payload the claim service parses. */
function purchasePayload(blockchainIdentifier: string) {
  return {
    blockchainIdentifier,
    identifierFromPurchaser: "aabbccddeeff00112233",
    agentIdentifier: "agent-fixture",
    sellerVkey: "seller-fixture",
    submitResultTime: "1775681853000",
    payByTime: "1775737949000",
    unlockTime: "1775763149000",
    externalDisputeUnlockTime: "1775784749000",
    inputHash: "input-hash-fixture",
    Amounts: [{ amount: "1", unit: "lovelace" }],
  };
}

let app: import("hono").Hono;
let prisma: typeof import("@/lib/db/prisma").default;
let control: typeof import("@/helpers/preprod-control");
let database: Awaited<ReturnType<typeof copyPostgresTestDatabase>>;
/** Past Core's clients and the switch: each names its schema itself. */
let fixtures: Record<Network, ReturnType<typeof createPrismaClient>>;

const db = (network: Network) => fixtures[network];

/** The tag a claim of the Network carries, as the tick selects it. */
function tagOf(network: Network): Deployment {
  if (onSplitLayout) return network === "mainnet" ? "Mainnet" : "Preprod";
  return state.deployment;
}

/** The payer, its grant of 10 credits and the bucket it came in. */
async function seedPayer() {
  await prisma.user.create({
    data: {
      id: ids.user,
      name: "Claim cron fixture",
      email: `${ids.user}@example.test`,
      emailVerified: true,
      termsAccepted: true,
      createdAt: NOW,
      updatedAt: NOW,
    },
  });
  // Preprod takes no credits: the payer has none there.
  for (const network of ["mainnet"] as const) {
    await db(network).transaction.create({
      data: {
        id: ids.grant,
        createdAt: NOW,
        amount: 10_000_000n,
        userId: ids.user,
        sourceCreditBucket: {
          create: {
            id: ids.bucket,
            createdAt: NOW,
            amount: 10_000_000n,
            userId: ids.user,
            expiresAt: new Date(NOW.getTime() + 10 * 24 * 60 * MINUTE),
          },
        },
      },
    });
  }
}

function networksInRun(): Network[] {
  return onSplitLayout ? ["mainnet", "preprod"] : ["mainnet"];
}

interface ClaimSeed {
  n: number;
  network?: Network;
  attemptCount?: number;
  nextAttemptAt?: Date;
  processingStartedAt?: Date | null;
  reviewRequiredAt?: Date | null;
  status?: "PENDING" | "PURCHASED" | "REFUNDED";
  payload?: unknown;
}

/** A PENDING claim with its debit of 1 credit from the payer's bucket. */
async function seedClaim({
  n,
  network = "mainnet",
  attemptCount = 0,
  nextAttemptAt = new Date(NOW.getTime() - MINUTE),
  processingStartedAt = null,
  reviewRequiredAt = null,
  status = "PENDING",
  payload,
}: ClaimSeed) {
  const client = db(network);
  // Preprod takes no credits: its debit is a price marker without buckets.
  await client.transaction.create({
    data: {
      id: ids.debit(n),
      createdAt: NOW,
      amount: -1_000_000n,
      userId: ids.user,
    },
  });
  if (network === "mainnet") {
    await client.creditConsumption.create({
      data: {
        id: ids.consumption(n),
        createdAt: NOW,
        amount: 1_000_000n,
        bucketId: ids.bucket,
        transactionId: ids.debit(n),
      },
    });
  }
  return client.taskPaymentClaim.create({
    data: {
      id: ids.claim(n),
      createdAt: NOW,
      updatedAt: NOW,
      network: tagOf(network),
      blockchainIdentifier: reference(n),
      purchasePayload: (payload ?? purchasePayload(reference(n))) as object,
      status,
      attemptCount,
      nextAttemptAt,
      processingStartedAt,
      reviewRequiredAt,
      transactionId: ids.debit(n),
    },
  });
}

async function emptyTables() {
  for (const network of networksInRun()) {
    const client = db(network);
    await client.taskPaymentClaim.deleteMany();
    await client.creditConsumption.deleteMany();
    await client.creditBucket.deleteMany();
    await client.transaction.deleteMany();
  }
  await prisma.user.deleteMany({ where: { id: ids.user } });
  await prisma.lock.deleteMany();
  await prisma.syncMetadata.deleteMany();
}

/** Calls the cron as Vercel does; `done` waits for the run it started. */
async function start(network: Network = "mainnet") {
  const work: Promise<unknown>[] = [];
  const response = await deferred.run(work, () =>
    app.request(
      `/sync${network === "preprod" ? "/preprod" : ""}/task-payment-claims`,
      auth,
    ),
  );
  return {
    response,
    done: async () => {
      while (work.length > 0) await Promise.allSettled(work.splice(0));
    },
  };
}

/** Runs the cron as Vercel calls it and waits for its deferred work. */
async function tick(network: Network = "mainnet") {
  const { response, done } = await start(network);
  await done();
  return response;
}

/** Every money row of the payer and every claim, on one Network. */
async function rowsOf(network: Network) {
  const client = db(network);
  return {
    claims: await client.taskPaymentClaim.findMany({ orderBy: { id: "asc" } }),
    transactions: await client.transaction.findMany({
      orderBy: [{ amount: "asc" }, { id: "asc" }],
    }),
    buckets: await client.creditBucket.findMany({
      orderBy: [{ amount: "asc" }, { id: "asc" }],
    }),
    consumptions: await client.creditConsumption.findMany({
      orderBy: { id: "asc" },
    }),
  };
}

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g;
const FIXED = new Set<string>([
  ids.user,
  ids.grant,
  ids.bucket,
  ...[1, 2, 3, 4].flatMap((n) => [
    ids.debit(n),
    ids.consumption(n),
    ids.claim(n),
  ]),
]);

/** Plain data; an id the run made is `<id n>`, numbered as first seen. */
function stable(value: unknown) {
  const made = new Map<string, string>();
  const text = JSON.stringify(value, (_key, item) =>
    typeof item === "bigint" ? `${item}n` : item,
  ).replace(UUID, (id) => {
    if (FIXED.has(id)) return id;
    if (!made.has(id)) made.set(id, `<id ${made.size + 1}>`);
    return made.get(id) ?? id;
  });
  return JSON.parse(text) as unknown;
}

/** One Mainnet tick at the fixed time: what Core sent and what it left. */
async function observedMainnetTick() {
  node.calls.length = 0;
  state.checkIn.mockClear();
  state.captureMessage.mockClear();
  // Unobserved: three connections of the queue's pool open first. A pool
  // still opening one answers an earlier read before it sends a later one,
  // which says nothing of how the tick sends them.
  const queue = onSplitLayout
    ? (await import("@/lib/db/prisma")).networkPrisma("mainnet")
    : prisma;
  await Promise.all([1, 2, 3].map(() => queue.$queryRaw`SELECT 1`));
  const { log, outcome } = await observing(
    async () => {
      const response = await tick("mainnet");
      return [response.status, await response.json()];
    },
    { trackResponses: true },
  );
  await inspectParityStatements(log);
  return stable({
    outcome,
    sql: inSendOrder(log),
    fanOut: fanOutsOf(log),
    locks: await prisma.lock.findMany({ orderBy: { key: "asc" } }),
    rows: await rowsOf("mainnet"),
    node: node.calls,
    monitor: state.checkIn.mock.calls,
    sentry: state.captureMessage.mock.calls,
  });
}

function expectAsRecorded(
  key: string,
  observed: unknown,
  seededRows?: unknown,
) {
  const recorded = (): Record<string, unknown> => {
    try {
      return JSON.parse(readFileSync(BASE_FILE, "utf8")) as Record<
        string,
        unknown
      >;
    } catch {
      return {};
    }
  };
  if (recording && seededRows === undefined) {
    writeRecordedBaseline(BASE_FILE, { ...recorded(), [key]: observed });
    return;
  }
  const base = recorded()[key];
  if (base === undefined) {
    expectRecordedParity(observed, base, { caseName: key });
    return;
  }
  expectRecordedParity(
    observed,
    seededRows === undefined ? base : { ...(base as object), rows: seededRows },
    {
      caseName: key,
      business: (value) =>
        withoutRecordedFields(value, sqlFieldsFor("claims-mainnet")),
    },
  );
}

beforeAll(async () => {
  if (!enabled) return;
  database = await copyPostgresTestDatabase(
    process.env.POSTGRES_TEST_TEMPLATE_URL ?? url!,
    "cron_test",
  );
  vi.stubEnv("DATABASE_URL", database.url);
  vi.stubEnv("DATABASE_URL_UNPOOLED", database.url);
  prisma = (await import("@/lib/db/prisma")).default;
  control = await import("@/helpers/preprod-control");
  const schemas = testSchemaNames();
  fixtures = {
    mainnet: createPrismaClient(database.url, {
      schema: schemas.DATABASE_SCHEMA_MAINNET,
    }),
    preprod: createPrismaClient(database.url, {
      schema: schemas.DATABASE_SCHEMA_PREPROD,
    }),
  };
  const [connected] = await prisma.$queryRaw<
    { db: string }[]
  >`SELECT current_database() AS db`;
  expect(connected.db).toBe(database.name);
  const { Hono } = await import("hono");
  const router = new Hono();
  (await import("./get")).default(router);
  app = new Hono().route("/sync", router);
}, 60_000);

afterAll(async () => {
  if (!enabled) return;
  await fixtures.mainnet.$disconnect();
  await fixtures.preprod.$disconnect();
  await Promise.all(state.pools.map((pool) => pool.end()));
  vi.unstubAllEnvs();
  await database.drop();
}, 60_000);

beforeEach(async () => {
  if (!enabled) return;
  state.on = onSplitLayout;
  state.deployment = "Mainnet";
  node.calls.length = 0;
  node.create = {};
  node.resolve = {};
  node.afterReply = undefined;
  node.byReference = {};
  node.silent = {};
  hooks.beforeSync = undefined;
  hooks.beforeStamp = undefined;
  state.parsed = undefined;
  state.checkIn.mockClear();
  state.captureMessage.mockClear();
  state.captureException.mockClear();
  await emptyTables();
});

afterEach(() => {
  vi.useRealTimers();
});

describe.runIf(enabled)("the Task payment claim cron", () => {
  it("keeps the claim pending and the ledger intact when the refund bucket cannot be written", async () => {
    const { createNetworkScope } = await import("@/lib/db/network-scope");
    const { refundFailedTaskPaymentClaim } = await import(
      "@/services/task-payment-claim.service"
    );
    await seedPayer();
    const claim = await seedClaim({ n: 1 });
    // Reserve the refund's unique bucket reference so its ledger write fails.
    await db("mainnet").creditBucket.update({
      where: { id: ids.bucket },
      data: {
        referenceId: `task-payment:${claim.id}`,
        referenceType: "REFUND",
      },
    });
    const before = await rowsOf("mainnet");
    await expect(
      refundFailedTaskPaymentClaim(
        createNetworkScope("mainnet"),
        claim.id,
        "node refused",
      ),
    ).rejects.toMatchObject({ code: "P2002" });
    expect(await rowsOf("mainnet")).toEqual(before);
  });

  it.each([
    { runtime: "CI", platform: "production", ci: "1", errorCount: 1 },
    {
      runtime: "standalone Core",
      platform: undefined,
      ci: undefined,
      errorCount: 0,
    },
  ])(
    "holds pending Mainnet claims in $runtime",
    async ({ platform, ci, errorCount }) => {
      const policy = await import("@/config/masumi-payment-writes");
      const actual = await vi.importActual<typeof policy>(
        "@/config/masumi-payment-writes",
      );
      const runtime = vi
        .spyOn(policy, "isProductionPaymentRuntime")
        .mockImplementation(actual.isProductionPaymentRuntime);
      const previous = {
        node: process.env.NODE_ENV,
        platform: process.env.VERCEL_ENV,
        ci: process.env.CI,
      };
      try {
        await seedPayer();
        await seedClaim({ n: 1 });
        await seedClaim({ n: 2, attemptCount: 1 });
        const before = await rowsOf("mainnet");
        vi.stubEnv("NODE_ENV", "production");
        expect(before.claims.map(({ status }) => status)).toEqual([
          "PENDING",
          "PENDING",
        ]);
        vi.stubEnv("VERCEL_ENV", platform);
        vi.stubEnv("CI", ci);
        const errors = expectCoreLog(
          "error",
          "Mainnet payment writes require production",
          errorCount,
        );
        expect((await tick()).status).toBe(200);
        expect(errors).toHaveLength(errorCount);
        expect(node.calls).toEqual([]);
        expect(await rowsOf("mainnet")).toEqual(before);
      } finally {
        vi.stubEnv("NODE_ENV", previous.node);
        vi.stubEnv("VERCEL_ENV", previous.platform);
        vi.stubEnv("CI", previous.ci);
        runtime.mockRestore();
      }
    },
  );

  /** The switch states each layout runs Mainnet's tick under. */
  const variants: { deployment: Deployment; on: boolean }[] = onSplitLayout
    ? [
        { deployment: "Mainnet", on: false },
        { deployment: "Mainnet", on: true },
      ]
    : [
        { deployment: "Mainnet", on: false },
        { deployment: "Preprod", on: false },
      ];

  const cases: {
    name: string;
    seed: () => Promise<unknown>;
    create?: CreateAnswer;
    resolve?: ResolveAnswer;
  }[] = [
    { name: "an empty queue", seed: async () => undefined },
    {
      name: "one purchase",
      seed: () => seedClaim({ n: 1 }),
      create: "ok",
    },
    {
      name: "one refusal with its refund",
      seed: () => seedClaim({ n: 2 }),
      create: "permanent",
    },
    {
      name: "one uncertain answer",
      seed: () => seedClaim({ n: 3 }),
      create: "transient",
      resolve: "ambiguous",
    },
  ];

  describe.each(variants)(
    "Mainnet's tick on a $deployment deployment, Preprod switch on: $on",
    ({ deployment, on }) => {
      it.each(cases)(
        "sends origin/main's statements for $name",
        async ({ name, seed, create, resolve }) => {
          state.deployment = deployment;
          state.on = on;
          vi.useFakeTimers({ toFake: ["Date"] });
          vi.setSystemTime(NOW);
          await seedPayer();
          await seed();
          if (create) node.create.mainnet = create;
          if (resolve) node.resolve.mainnet = resolve;
          // A legacy-tagged fixture is invisible to Mainnet's tick. Only the
          // rows seeded before the tick differ from its recorded empty queue.
          if (!onSplitLayout && deployment === "Preprod") {
            const before = stable(await rowsOf("mainnet"));
            expectAsRecorded(
              `${LAYOUT}, NETWORK=Mainnet, Preprod off: an empty queue`,
              await observedMainnetTick(),
              before,
            );
          } else {
            expectAsRecorded(
              `${LAYOUT}, NETWORK=${deployment}, Preprod ${on ? "on" : "off"}: ${name}`,
              await observedMainnetTick(),
            );
          }
        },
      );
    },
  );
});

const PREPROD_LOCK_KEY = "preprod:task-payment-claims-sync";
const REFUSAL_LOG = "Left a Preprod Task payment claim unchanged";
const UNREADABLE_LOG = "Could not read the Preprod pause and generation";
const NOT_RELEASED_LOG = "A scheduled sync's lock was not released";
const PROCESS_FAILED_LOG = "Could not process a task payment claim";
const LEASE_MS = 2 * MINUTE;

/** Preprod's pause and generation rows as given; `null` removes a row. */
async function setControl(pause: string | null, generation: string | null) {
  for (const [key, value] of [
    [control.PREPROD_PAUSE_KEY, pause],
    [control.PREPROD_GENERATION_KEY, generation],
  ] as const) {
    if (value === null) {
      await prisma.syncMetadata.deleteMany({ where: { key } });
      continue;
    }
    await prisma.syncMetadata.upsert({
      where: { key },
      create: { key, cursorId: value, lastSyncedAt: new Date() },
      update: { cursorId: value },
    });
  }
}

/** The existing pause row's value as given, past the operator's switch. */
function setPauseValue(cursorId: string | null) {
  return prisma.syncMetadata.update({
    where: { key: control.PREPROD_PAUSE_KEY },
    data: { cursorId },
  });
}

/** The operator's real pause. */
function pause() {
  return control.setPreprodPaused({
    paused: true,
    operatorId: ids.user,
    reason: "claim cron test",
  });
}

const claimOf = (network: Network, n: number) =>
  db(network).taskPaymentClaim.findUniqueOrThrow({
    where: { id: ids.claim(n) },
  });

/** The run events the ticks of this test emitted. */
function runs() {
  return coreLogEvents().filter(
    (event) =>
      event.operation === "cron_sync" &&
      typeof (event.sync as { outcome?: unknown } | undefined)?.outcome ===
        "string",
  );
}

/** What PostgreSQL plans for a statement of this test's database. */
const planOf = (text: string) => planOfOn(database.url, text);

/** A PENDING Preprod claim that is due, its lease free. */
const preprodClaim = (n: number, seed: Omit<ClaimSeed, "n" | "network"> = {}) =>
  seedClaim({ n, network: "preprod", ...seed });

describe.runIf(enabled)("Preprod's tick before it runs", () => {
  // The switch is the deployment's, read once per invocation and cached
  // (`getEnv()`): each row holds for a whole invocation.
  it("does nothing in an invocation whose switch is off: no statement, no Lock row, no node call (row 1)", async () => {
    state.on = false;
    await seedPayer();
    await seedClaim({ n: 1 });
    const { log, outcome } = await observing(async () => {
      const response = await tick("preprod");
      return [response.status, await response.json()];
    });
    expect(outcome).toEqual([200, { message: "Sync skipped", reason: "off" }]);
    expect(log).toEqual([]);
    expect(await prisma.lock.count()).toBe(0);
    expect(node.calls).toEqual([]);
    expect(state.checkIn.mock.calls).toEqual([
      [{ monitorSlug: "preprod-task-payment-claims-sync", status: "ok" }],
    ]);
  });

  it("does nothing in an invocation whose environment has the switch on and a Preprod payment variable missing (row 2)", async () => {
    const production = {
      NODE_ENV: "production",
      VERCEL_ENV: "production",
      NETWORK_PREPROD_ENABLED: "true",
      DATABASE_SCHEMA_SHARED: "shared",
      DATABASE_SCHEMA_MAINNET: "mainnet",
      DATABASE_SCHEMA_PREPROD: "preprod",
      TURNSTILE_SECRET_KEY: "turnstile-fixture",
      SOKO_BOT_ENABLED: "false",
      MAINNET_PAYMENT_API_URL: "https://payment.mainnet.example",
      MAINNET_PAYMENT_API_KEY: "mainnet-payment-key",
      MAINNET_REGISTRY_API_URL: "https://registry.mainnet.example",
      MAINNET_REGISTRY_API_KEY: "mainnet-registry-key",
      PREPROD_PAYMENT_API_URL: "https://payment.preprod.example",
      PREPROD_PAYMENT_API_KEY: "",
      PREPROD_REGISTRY_API_URL: "https://registry.preprod.example",
      PREPROD_REGISTRY_API_KEY: "preprod-registry-key",
    };
    const kept = Object.fromEntries(
      Object.keys(production).map((name) => [name, process.env[name]]),
    );
    for (const [name, value] of Object.entries(production))
      vi.stubEnv(name, value);
    expectCoreLog(
      "warn",
      "Preprod is disabled because its Masumi configuration is incomplete",
    );
    let parsed: Record<string, unknown>;
    try {
      parsed = state.validateEnv!();
    } finally {
      for (const [name, value] of Object.entries(kept)) vi.stubEnv(name, value);
    }
    expect(parsed).toMatchObject({
      NETWORK_PREPROD_ENABLED: false,
      missingPreprodMasumiVariables: ["PREPROD_PAYMENT_API_KEY"],
    });
    state.parsed = parsed;
    const { log, outcome } = await observing(async () => {
      const response = await tick("preprod");
      return [response.status, await response.json()];
    });
    expect(outcome).toEqual([200, { message: "Sync skipped", reason: "off" }]);
    expect(log).toEqual([]);
    expect(node.calls).toEqual([]);
  });

  describe.runIf(onSplitLayout)("on the split layout", () => {
    /** One tick with its statements; every Lock row after it. */
    async function observedTick() {
      const { log, outcome } = await observing(async () => {
        const response = await tick("preprod");
        return [response.status, await response.json()];
      });
      return { log, outcome, locks: await prisma.lock.count() };
    }

    it("reads the control once and stops when it cannot be read (row 3)", async () => {
      await seedPayer();
      await preprodClaim(1);
      await setControl("open", "x");
      expectCoreLog("error", UNREADABLE_LOG);
      const { log, outcome, locks } = await observedTick();
      expect(outcome).toEqual([
        200,
        { message: "Sync skipped", reason: "unavailable" },
      ]);
      expect(log).toHaveLength(1);
      expect(locks).toBe(0);
      expect(node.calls).toEqual([]);
    });

    it.each([
      ["with no pause row", null, null],
      ["at generation 1", "paused", "1"],
      ["after the wipe's raise", "paused", "2"],
    ] as const)(
      "reads the control once and starts no tick while paused %s (row 4)",
      async (_name, paused, generation) => {
        await seedPayer();
        await preprodClaim(1);
        await setControl(paused, generation);
        const before = await claimOf("preprod", 1);
        const { log, outcome, locks } = await observedTick();
        expect(outcome).toEqual([
          200,
          { message: "Sync skipped", reason: "paused" },
        ]);
        // The one statement reads both control rows and nothing of Preprod's.
        expect(log).toHaveLength(1);
        expect(log[0]?.values).toEqual(
          expect.arrayContaining([
            control.PREPROD_PAUSE_KEY,
            control.PREPROD_GENERATION_KEY,
          ]),
        );
        expect((await planOf(log[0]!.text)).reads).toEqual([
          `${testSchemaNames().DATABASE_SCHEMA_SHARED}.sync_metadata`,
        ]);
        expect(locks).toBe(0);
        expect(await claimOf("preprod", 1)).toEqual(before);
        expect(node.calls).toEqual([]);
      },
    );

    it("takes its own Lock row while open, and answers 409 while that row is held (row 5)", async () => {
      await setControl("open", "1");
      expect((await tick("preprod")).status).toBe(200);
      expect(state.checkIn).toHaveBeenCalledWith(
        {
          monitorSlug: "preprod-task-payment-claims-sync",
          status: "in_progress",
        },
        expect.objectContaining({
          schedule: { type: "crontab", value: "* * * * *" },
        }),
      );
      expect(
        await prisma.lock.findMany({ select: { key: true, isLocked: true } }),
      ).toEqual([{ key: PREPROD_LOCK_KEY, isLocked: false }]);
      await prisma.lock.update({
        where: { key: PREPROD_LOCK_KEY },
        data: { isLocked: true, lockedAt: new Date(), lockedBy: "another" },
      });
      const response = await tick("preprod");
      expect(response.status).toBe(409);
      expect(await response.json()).toEqual({
        message: "Syncing already in progress",
      });
    });

    it.each(["pause", "raise"] as const)(
      "ends the run skipped when a %s commits after the tick's admission, while it takes its Lock row (row 6)",
      async (action) => {
        await seedPayer();
        await preprodClaim(1);
        await setControl("open", "1");
        const before = await claimOf("preprod", 1);
        const held = holdCommit("lease");
        const run = inFlow("lease", () => tick("preprod"));
        try {
          await held.reached;
          if (action === "pause") await pause();
          else await control.raisePreprodGeneration();
        } finally {
          held.release();
          await run;
        }
        expect(await claimOf("preprod", 1)).toEqual(before);
        expect(node.calls).toEqual([]);
        expect(
          await prisma.lock.findUniqueOrThrow({
            where: { key: PREPROD_LOCK_KEY },
          }),
        ).toMatchObject({ isLocked: false });
        expect(runs().at(-1)).toMatchObject({
          sync: { outcome: "skipped", lock: "released" },
        });
      },
    );
  });
});

describe.runIf(enabled && onSplitLayout)("Preprod's tick at work", () => {
  beforeEach(async () => {
    await seedPayer();
    await setControl("open", "1");
  });

  /** Where a change lands in the tick: before the lease, or after the reply. */
  type Point = "at the lease" | "after the node's reply";
  function at(point: Point, change: () => Promise<unknown>) {
    if (point === "at the lease")
      hooks.beforeSync = async () => {
        await change();
      };
    else
      node.afterReply = async () => {
        await change();
      };
  }

  const workers: {
    name: string;
    seed?: Omit<ClaimSeed, "n" | "network">;
    create?: CreateAnswer;
    resolve?: ResolveAnswer;
    calls: ("create" | "resolve")[];
    expected: Record<string, unknown>;
    log?: string;
    points?: Point[];
  }[] = [
    {
      name: "a purchase (row 8)",
      create: "ok",
      calls: ["create"],
      expected: {
        status: "PURCHASED",
        externalPurchaseId: `purchase-${reference(1)}`,
        attemptCount: 1,
      },
    },
    {
      name: "a purchase the lookup finds (row 8)",
      seed: { attemptCount: 1 },
      resolve: "ok",
      calls: ["resolve"],
      expected: {
        status: "PURCHASED",
        externalPurchaseId: `purchase-${reference(1)}`,
        attemptCount: 2,
      },
    },
    {
      name: "a refusal for good (row 9)",
      create: "permanent",
      calls: ["create"],
      expected: {
        status: "REFUNDED",
        failureReason: "node says permanent",
        refundTransactionId: null,
        attemptCount: 1,
      },
    },
    {
      name: "a mismatch on lookup (row 9)",
      seed: { attemptCount: 1 },
      resolve: "mismatch",
      calls: ["resolve"],
      expected: {
        status: "REFUNDED",
        failureReason: "node says mismatch",
        refundTransactionId: null,
        attemptCount: 2,
      },
    },
    {
      name: "an uncertain answer (row 10)",
      create: "transient",
      resolve: "ambiguous",
      calls: ["create", "resolve"],
      expected: {
        status: "PENDING",
        failureReason:
          "node says transient; reconciliation: node says ambiguous",
        reviewRequiredAt: null,
        attemptCount: 1,
      },
    },
    {
      name: "an uncertain answer at attempt 8 (row 10)",
      seed: { attemptCount: 7 },
      resolve: "ambiguous",
      calls: ["resolve"],
      expected: {
        status: "PENDING",
        failureReason: "node says ambiguous",
        reviewRequiredAt: expect.any(Date),
        attemptCount: 8,
      },
    },
    {
      name: "a stored payload that does not parse (row 10)",
      seed: { payload: { blockchainIdentifier: reference(1) } },
      calls: [],
      expected: {
        status: "PENDING",
        reviewRequiredAt: expect.any(Date),
        attemptCount: 1,
      },
      points: ["at the lease"],
    },
    {
      name: "a worker that throws (row 11)",
      create: "throw",
      calls: ["create"],
      expected: {
        status: "PENDING",
        failureReason: "node client crashed",
        reviewRequiredAt: expect.any(Date),
        attemptCount: 1,
      },
      log: PROCESS_FAILED_LOG,
    },
  ];
  const workerCases = workers.flatMap((worker) =>
    (
      worker.points ?? (["at the lease", "after the node's reply"] as Point[])
    ).map((point) => ({ ...worker, point })),
  );

  it.each(workerCases)(
    "writes $name when a pause lands $point (rows 7 to 11)",
    async ({ seed, create, resolve, calls, expected, log, point }) => {
      await preprodClaim(1, seed);
      if (create) node.create.preprod = create;
      if (resolve) node.resolve.preprod = resolve;
      if (log) expectCoreLog("error", log);
      at(point, pause);
      const started = Date.now();
      expect((await tick("preprod")).status).toBe(200);
      const claim = await claimOf("preprod", 1);
      expect(await control.readPreprodControl()).toMatchObject({
        state: "paused",
      });
      // The lease is cleared and its attempt recorded (row 7).
      expect(claim).toMatchObject({
        ...expected,
        processingToken: null,
        processingStartedAt: null,
        lastAttemptAt: expect.any(Date),
      });
      expect(claim.lastAttemptAt!.getTime()).toBeGreaterThanOrEqual(
        started - 1_000,
      );
      if (claim.status === "PENDING") {
        expect(claim.nextAttemptAt.getTime()).toBeGreaterThan(started);
      }
      if (log) {
        // Parked for review, its next attempt 30 minutes out.
        expect(claim.nextAttemptAt.getTime()).toBeGreaterThanOrEqual(
          started + 30 * MINUTE - 1_000,
        );
      }
      expect(node.calls.map(({ call }) => call)).toEqual(calls);
      expect(node.calls.every(({ network }) => network === "preprod")).toBe(
        true,
      );
      // Preprod restores nothing: no bucket, no refund row.
      expect((await rowsOf("preprod")).buckets).toEqual([]);
      expect(
        (await rowsOf("preprod")).transactions.map(({ id }) => id),
      ).toEqual([ids.debit(1)]);
    },
  );

  it("attaches by lookup, once the control reads again at its generation, the purchase a write could not record (the claim that crossed a pause)", async () => {
    await preprodClaim(1);
    node.create.preprod = "ok";
    node.resolve.preprod = "ok";
    at("after the node's reply", () => setControl("open", "x"));
    expectCoreLog("error", UNREADABLE_LOG);
    expectCoreLog("warn", REFUSAL_LOG);
    await tick("preprod");
    const stranded = await claimOf("preprod", 1);
    expect(stranded).toMatchObject({
      status: "PENDING",
      attemptCount: 1,
      processingToken: expect.any(String),
    });
    await setControl("open", "1");
    // Within its lease no tick takes it.
    await tick("preprod");
    expect(await claimOf("preprod", 1)).toEqual(stranded);
    await db("preprod").taskPaymentClaim.update({
      where: { id: ids.claim(1) },
      data: {
        processingStartedAt: new Date(Date.now() - LEASE_MS - 1_000),
      },
    });
    await tick("preprod");
    expect(await claimOf("preprod", 1)).toMatchObject({
      status: "PURCHASED",
      externalPurchaseId: `purchase-${reference(1)}`,
      attemptCount: 2,
    });
    expect(node.calls.map(({ call }) => call)).toEqual(["create", "resolve"]);
  });

  /** Each change that ends what an admitted tick may write. */
  const refusals: {
    cause: string;
    change: () => Promise<unknown>;
    logs: [level: "warn" | "error", message: string][];
  }[] = [
    {
      cause: "a raised generation",
      change: () => control.raisePreprodGeneration(),
      logs: [],
    },
    {
      cause: "the pause row deleted",
      change: () => setControl(null, "1"),
      logs: [["error", UNREADABLE_LOG]],
    },
    {
      cause: "the generation text x",
      change: () => setControl("open", "x"),
      logs: [["error", UNREADABLE_LOG]],
    },
    // An admitted claim passes a pause, so only "open" and "paused" are
    // readable for it: any other stored value is an unreadable control.
    {
      cause: "the pause text not a stored value",
      change: () => setPauseValue("unrecognised"),
      logs: [["error", UNREADABLE_LOG]],
    },
    {
      cause: "the pause value NULL",
      change: () => setPauseValue(null),
      logs: [["error", UNREADABLE_LOG]],
    },
    {
      cause: "the Lock row taken over",
      change: () =>
        prisma.lock.update({
          where: { key: PREPROD_LOCK_KEY },
          data: { lockedBy: "successor", lockedAt: new Date() },
        }),
      logs: [["warn", NOT_RELEASED_LOG]],
    },
    {
      cause: "the Lock row expired, its owner unchanged",
      change: () =>
        prisma.lock.update({
          where: { key: PREPROD_LOCK_KEY },
          data: { lockedAt: new Date(0) },
        }),
      logs: [],
    },
  ];

  it.each(
    refusals.flatMap((refusal) =>
      (["at the lease", "after the node's reply"] as Point[]).map((point) => ({
        ...refusal,
        point,
      })),
    ),
  )(
    "writes nothing after $cause $point (rows 12 and 13)",
    async ({ change, logs, point }) => {
      await preprodClaim(1);
      node.create.preprod = "ok";
      let before = await claimOf("preprod", 1);
      at(point, async () => {
        if (point === "after the node's reply")
          before = await claimOf("preprod", 1);
        await change();
      });
      for (const [level, message] of logs) expectCoreLog(level, message);
      const refused = expectCoreLog("warn", REFUSAL_LOG);
      expect((await tick("preprod")).status).toBe(200);
      expect(await claimOf("preprod", 1)).toEqual(before);
      if (point === "at the lease") {
        expect(before.attemptCount).toBe(0);
        expect(node.calls).toEqual([]);
      } else {
        // Leased once, the node asked once; the row stays as leased.
        expect(before).toMatchObject({
          attemptCount: 1,
          processingToken: expect.any(String),
        });
        expect(node.calls.map(({ call }) => call)).toEqual(["create"]);
      }
      expect(refused[0]?.event).toMatchObject({
        operation: "task_payment_claim_fence",
        claimId: ids.claim(1),
      });
      expect(JSON.stringify(refused[0]?.event)).toContain(
        point === "at the lease" ? ids.claim(1) : `purchase-${reference(1)}`,
      );
      expect((await rowsOf("preprod")).transactions).toHaveLength(1);
    },
  );

  // The create is what buys: its fence is read once more just before it, in
  // its own transaction. A lookup instructs nothing and is not checked.
  it.each([
    ["a raise", "sends no create", () => control.raisePreprodGeneration()],
    ["a pause", "still buys", () => pause()],
  ] as const)(
    "%s committed between the lease and the first attempt's create: %s",
    async (name, _outcome, change) => {
      await preprodClaim(1);
      node.create.preprod = "ok";
      let leased: Awaited<ReturnType<typeof claimOf>> | undefined;
      // Stamp 1 is the lease's; stamp 2 comes before the create.
      hooks.beforeStamp = {
        nth: 2,
        run: async () => {
          leased = await claimOf("preprod", 1);
          await change();
        },
      };
      const refused =
        name === "a pause" ? [] : expectCoreLog("warn", REFUSAL_LOG);
      expect((await tick("preprod")).status).toBe(200);
      expect(leased).toMatchObject({
        attemptCount: 1,
        processingToken: expect.any(String),
      });
      if (refused.length === 0) {
        expect(await claimOf("preprod", 1)).toMatchObject({
          status: "PURCHASED",
          externalPurchaseId: `purchase-${reference(1)}`,
        });
        expect(node.calls.map(({ call }) => call)).toEqual(["create"]);
        return;
      }
      expect(await claimOf("preprod", 1)).toEqual(leased);
      expect(node.calls).toEqual([]);
      expect(refused[0]?.event).toMatchObject({
        operation: "task_payment_claim_fence",
        claimId: ids.claim(1),
        warnings: [
          {
            details: {
              preprodGeneration: 1,
              reason: "soko_bot_network_stale",
            },
          },
        ],
      });
    },
  );

  it("sends no create when a raise commits between a lookup's answer of not found and the next create", async () => {
    await preprodClaim(1, { attemptCount: 1 });
    node.resolve.preprod = "not_found";
    node.create.preprod = "ok";
    let leased = await claimOf("preprod", 1);
    at("after the node's reply", async () => {
      leased = await claimOf("preprod", 1);
      await control.raisePreprodGeneration();
    });
    const refused = expectCoreLog("warn", REFUSAL_LOG);
    expect((await tick("preprod")).status).toBe(200);
    expect(node.calls.map(({ call }) => call)).toEqual(["resolve"]);
    expect(leased).toMatchObject({
      attemptCount: 2,
      processingToken: expect.any(String),
    });
    expect(await claimOf("preprod", 1)).toEqual(leased);
    expect(refused[0]?.event).toMatchObject({ claimId: ids.claim(1) });
  });

  it.each(["not_found", "ok"] as const)(
    "sends no further create after an uncertain create and a raise, its lookup answering %s",
    async (resolve) => {
      await preprodClaim(1);
      node.create.preprod = "transient";
      node.resolve.preprod = resolve;
      let leased = await claimOf("preprod", 1);
      at("after the node's reply", async () => {
        leased = await claimOf("preprod", 1);
        await control.raisePreprodGeneration();
      });
      const refused = expectCoreLog("warn", REFUSAL_LOG);
      expect((await tick("preprod")).status).toBe(200);
      // The lookup still goes out: it instructs nothing. Its answer's write
      // is refused, so the claim stays as leased and nothing buys again.
      expect(node.calls.map(({ call }) => call)).toEqual(["create", "resolve"]);
      expect(await claimOf("preprod", 1)).toEqual(leased);
      expect(refused[0]?.event).toMatchObject({ claimId: ids.claim(1) });
    },
  );

  it("writes nothing when its Lock row runs out while the write waits for that row", async () => {
    const { getEnv } = await import("@/config/env");
    await preprodClaim(1);
    const before = await claimOf("preprod", 1);
    const holder = new Client({ connectionString: database.url });
    // Its own session, autocommit: a transaction's view of pg_stat_activity
    // is fixed at its first read, so the holder could never see the waiter.
    const observer = new Client({ connectionString: database.url });
    await holder.connect();
    await observer.connect();
    let released: Promise<void> | undefined;
    hooks.beforeSync = async () => {
      // The lease has 1.5 s left; another session holds its row for longer.
      await prisma.lock.update({
        where: { key: PREPROD_LOCK_KEY },
        data: {
          lockedAt: new Date(Date.now() - getEnv().LOCK_TIMEOUT + 1_500),
        },
      });
      const {
        rows: [self],
      } = await holder.query("SELECT pg_backend_pid() AS pid");
      await holder.query("BEGIN");
      await holder.query(
        `SELECT 1 FROM "${testSchemaNames().DATABASE_SCHEMA_SHARED}"."Lock" WHERE "key" = $1 FOR UPDATE`,
        [PREPROD_LOCK_KEY],
      );
      released = (async () => {
        try {
          await vi.waitFor(
            async () => {
              const { rows } = await observer.query(
                "SELECT count(*)::int AS n FROM pg_stat_activity WHERE $1::int = ANY(pg_blocking_pids(pid))",
                [self.pid],
              );
              expect(rows[0].n).toBe(1);
            },
            { timeout: 10_000, interval: 25 },
          );
          await new Promise((resolve) => setTimeout(resolve, 2_500));
        } finally {
          // Unconditional: the tick waits on this row until it is released.
          await holder.query("ROLLBACK");
        }
      })();
    };
    expectCoreLog("warn", REFUSAL_LOG);
    try {
      await tick("preprod");
    } finally {
      try {
        await released;
      } finally {
        await holder.end();
        await observer.end();
      }
    }
    expect(await claimOf("preprod", 1)).toEqual(before);
    expect(node.calls).toEqual([]);
  }, 30_000);

  it("refuses each claim of a batch once, at most ten, after a raise at the lease", async () => {
    for (let n = 1; n <= 11; n += 1)
      await preprodClaim(n, {
        nextAttemptAt: new Date(NOW.getTime() - (20 - n) * MINUTE),
      });
    const before = await rowsOf("preprod");
    at("at the lease", () => control.raisePreprodGeneration());
    const refused = expectCoreLog("warn", REFUSAL_LOG, 10);
    await tick("preprod");
    expect(await rowsOf("preprod")).toEqual(before);
    expect(node.calls).toEqual([]);
    expect(refused.map(({ event }) => event.claimId)).toEqual(
      Array.from({ length: 10 }, (_unused, index) => ids.claim(index + 1)),
    );
  });

  it("parks an uncertain answer with its lease held as row 10, not as a refusal", async () => {
    await preprodClaim(1);
    node.create.preprod = "transient";
    node.resolve.preprod = "ambiguous";
    await tick("preprod");
    expect(await claimOf("preprod", 1)).toMatchObject({
      status: "PENDING",
      failureReason: "node says transient; reconciliation: node says ambiguous",
      processingToken: null,
      attemptCount: 1,
    });
  });

  it("buys at generation 0: open, its generation row never written", async () => {
    await setControl("open", null);
    await preprodClaim(1);
    node.create.preprod = "ok";
    expect((await tick("preprod")).status).toBe(200);
    expect(await claimOf("preprod", 1)).toMatchObject({
      status: "PURCHASED",
      externalPurchaseId: `purchase-${reference(1)}`,
      attemptCount: 1,
      processingToken: null,
    });
    expect(node.calls.map(({ call }) => call)).toEqual(["create"]);
  });

  it("selects no claim that is parked, closed, leased or not yet due (row 14)", async () => {
    const now = Date.now();
    await preprodClaim(1, { reviewRequiredAt: new Date(now - MINUTE) });
    await preprodClaim(2, { status: "PURCHASED" });
    await preprodClaim(3, { status: "REFUNDED" });
    await preprodClaim(4, {
      attemptCount: 1,
      processingStartedAt: new Date(now - LEASE_MS + MINUTE),
    });
    await preprodClaim(5, { nextAttemptAt: new Date(now + MINUTE) });
    const before = await rowsOf("preprod");
    const { log } = await observing(() => tick("preprod"));
    expect(await rowsOf("preprod")).toEqual(before);
    expect(node.calls).toEqual([]);
    // Nothing of Preprod's claim table was written, decided by its plans.
    const claimTable = `${testSchemaNames().DATABASE_SCHEMA_PREPROD}.task_payment_claim`;
    for (const { text } of log) {
      if (!isControl(text))
        expect((await planOf(text)).writes).not.toContain(claimTable);
    }
  });

  it("ticket 41's contract: reopened after a raise without a wipe, the tick takes the old claim and looks it up first (row 15)", async () => {
    // Admitted at generation 1 and sent to the node once.
    await preprodClaim(1, { attemptCount: 1 });
    await pause();
    expect(await control.raisePreprodGeneration()).toBe(2);
    await control.setPreprodPaused({
      paused: false,
      operatorId: ids.user,
      reason: "claim cron test",
    });
    node.resolve.preprod = "ok";
    await tick("preprod");
    expect(await claimOf("preprod", 1)).toMatchObject({
      status: "PURCHASED",
      externalPurchaseId: `purchase-${reference(1)}`,
      attemptCount: 2,
    });
    expect(node.calls.map(({ call }) => call)).toEqual(["resolve"]);
  });

  it("fences every write of a tick with the pause row and then its Lock row, in the write's own transaction", async () => {
    const answers: [CreateAnswer | undefined, ResolveAnswer | undefined][] = [
      ["ok", undefined],
      ["permanent", undefined],
      ["transient", "ambiguous"],
      [undefined, "ok"],
      ["throw", undefined],
    ];
    for (const [index, [create, resolve]] of answers.entries()) {
      const n = index + 1;
      await preprodClaim(n, {
        nextAttemptAt: new Date(NOW.getTime() - (20 - n) * MINUTE),
        attemptCount: resolve === "ok" ? 1 : 0,
      });
      node.byReference[reference(n)] = { create, resolve };
    }
    await preprodClaim(6, {
      nextAttemptAt: new Date(NOW.getTime() - 14 * MINUTE),
      payload: {},
    });
    expectCoreLog("error", PROCESS_FAILED_LOG);
    const { log } = await observing(() => tick("preprod"));
    expect(
      (await rowsOf("preprod")).claims.map(({ status }) => status),
    ).toEqual([
      "PURCHASED",
      "REFUNDED",
      "PENDING",
      "PURCHASED",
      "PENDING",
      "PENDING",
    ]);

    // Each statement with its transaction: the statements of one
    // connection from its BEGIN to its COMMIT or ROLLBACK.
    const open = new Map<number, Sent[]>();
    const transactions: Sent[][] = [];
    const outside: Sent[] = [];
    for (const entry of log) {
      const current = open.get(entry.connection);
      if (/^BEGIN\b/i.test(entry.text.trim())) {
        const started = [entry];
        open.set(entry.connection, started);
        transactions.push(started);
      } else if (current) {
        current.push(entry);
        if (isControl(entry.text)) open.delete(entry.connection);
      } else outside.push(entry);
    }
    const plans = new Map<string, Awaited<ReturnType<typeof planOf>>>();
    for (const { text } of log) {
      if (!isControl(text) && !plans.has(text))
        plans.set(text, await planOf(text));
    }
    const writes = (entry: Sent) => plans.get(entry.text)?.writes ?? [];
    const binds = (entry: Sent, value: string) => entry.values.includes(value);

    /** Each write without the fence: where it ran, what it did, on what. */
    const unfenced: {
      at: string;
      operation: string;
      table: string;
      lockKey: boolean;
    }[] = [];
    const unfencedIn = (at: string, entry: Sent) =>
      unfenced.push(
        ...(plans.get(entry.text)?.modifies ?? []).map((write) => ({
          at,
          ...write,
          lockKey: binds(entry, PREPROD_LOCK_KEY),
        })),
      );
    let fenced = 0;
    for (const [index, transaction] of transactions.entries()) {
      const first = transaction.findIndex((entry) => writes(entry).length > 0);
      if (first === -1) continue;
      const pauseAt = transaction.findIndex((entry) =>
        binds(entry, control.PREPROD_PAUSE_KEY),
      );
      const leaseAt = transaction.findIndex((entry) =>
        binds(entry, PREPROD_LOCK_KEY),
      );
      if (pauseAt === 1 && leaseAt > pauseAt && leaseAt < first) fenced += 1;
      else
        for (const entry of transaction)
          unfencedIn(`transaction ${index + 1}`, entry);
    }
    for (const entry of outside)
      unfencedIn(
        entry === log.at(-1)
          ? "the last statement"
          : `statement ${log.indexOf(entry) + 1}`,
        entry,
      );
    // The only writes without the fence, on the shared Lock table under the
    // cron's key: the handler takes the lock in the tick's first transaction,
    // before any claim is read, and releases it in the tick's last statement.
    // Neither writes Preprod's rows.
    const lockTable = `${testSchemaNames().DATABASE_SCHEMA_SHARED}.Lock`;
    // `acquireLock`: the row's upsert, then the update that takes it.
    const ACQUISITION_WRITES = ["Insert", "Update"];
    expect(unfenced).toEqual([
      ...ACQUISITION_WRITES.map((operation) => ({
        at: "transaction 1",
        operation,
        table: lockTable,
        lockKey: true,
      })),
      {
        at: "the last statement",
        operation: "Update",
        table: lockTable,
        lockKey: true,
      },
    ]);
    const claimTable = `${testSchemaNames().DATABASE_SCHEMA_PREPROD}.task_payment_claim`;
    const acquired = log.indexOf(transactions[0]!.at(-1)!);
    expect(acquired).toBeLessThan(
      log.findIndex(({ text }) => plans.get(text)?.reads.includes(claimTable)),
    );
    // Leases of six claims, five writes after the node, the refund, the
    // escalation of the throw and the parked payload.
    expect(fenced).toBeGreaterThanOrEqual(12);
  });
});

describe.runIf(enabled && onSplitLayout)(
  "Mainnet's tick beside a Preprod tick whose node never answers",
  () => {
    const MAINNET_CLAIMS = Array.from({ length: 40 }, (_unused, i) => i + 10);

    beforeEach(async () => {
      await seedPayer();
      await setControl("open", "1");
      for (const n of MAINNET_CLAIMS)
        await seedClaim({
          n,
          nextAttemptAt: new Date(NOW.getTime() - (100 - n) * MINUTE),
        });
    });

    it.each([0, 1, 10])(
      "buys ten Mainnet claims a tick beside %i due Preprod claims, and sends nothing to Preprod",
      async (due) => {
        for (let n = 10; n < 10 + due; n += 1) await preprodClaim(n);
        const silence = Promise.withResolvers<void>();
        node.silent.preprod = silence.promise;
        node.create.preprod = "transient";
        const preprodRuns: Promise<unknown>[] = [];
        const statuses: number[][] = [];
        const sent: Sent[] = [];
        try {
          for (let round = 0; round < 4; round += 1) {
            node.calls.length = 0;
            const { log } = await observing(async () => {
              const [mainnet, preprod] = await Promise.all([
                inFlow("mainnet", () => start("mainnet")),
                inFlow("preprod", () => start("preprod")),
              ]);
              preprodRuns.push(preprod.done());
              statuses.push([mainnet.response.status, preprod.response.status]);
              await mainnet.done();
            });
            sent.push(...log.filter(({ flow }) => flow === "mainnet"));
            expect(
              node.calls.filter(({ network }) => network === "mainnet"),
            ).toEqual(
              MAINNET_CLAIMS.slice(round * 10, round * 10 + 10).map((n) => ({
                network: "mainnet",
                call: "create",
                reference: reference(n),
              })),
            );
          }
          // A Preprod tick holding its lock answers 409 to the next; Mainnet
          // takes its own lock every time.
          expect(statuses.map(([mainnet]) => mainnet)).toEqual([
            200, 200, 200, 200,
          ]);
          if (due > 0)
            expect(statuses.map(([, preprod]) => preprod)).toEqual([
              200, 409, 409, 409,
            ]);
          expect(
            (await rowsOf("mainnet")).claims.map(({ status }) => status),
          ).toEqual(MAINNET_CLAIMS.map(() => "PURCHASED"));
        } finally {
          silence.resolve();
          await Promise.allSettled(preprodRuns);
        }
        const texts = [...new Set(sent.map(({ text }) => text))].filter(
          (text) => !isControl(text),
        );
        const names = testSchemaNames();
        const mainnetSchemas = [
          names.DATABASE_SCHEMA_SHARED,
          names.DATABASE_SCHEMA_MAINNET,
        ];
        for (const text of texts) {
          const { reads, writes } = await planOf(text);
          for (const table of [...reads, ...writes])
            expect(mainnetSchemas).toContain(table.split(".")[0]);
        }
        for (const { values } of sent) {
          expect(values).not.toContain(control.PREPROD_PAUSE_KEY);
          expect(values).not.toContain(control.PREPROD_GENERATION_KEY);
          expect(values).not.toContain(PREPROD_LOCK_KEY);
        }
        expect(
          (await prisma.lock.findMany({ orderBy: { key: "asc" } })).map(
            ({ key }) => key,
          ),
        ).toEqual([PREPROD_LOCK_KEY, "task-payment-claims-sync"]);
      },
      60_000,
    );

    it.each([0, 1, 10])(
      "buys ten Mainnet claims a round for four rounds beside %i older due Preprod claims that each Preprod tick refuses after a raise at its admission",
      async (due) => {
        // Every Preprod claim is due before every Mainnet claim.
        for (let n = 10; n < 10 + due; n += 1)
          await preprodClaim(n, {
            nextAttemptAt: new Date(NOW.getTime() - (200 - n) * MINUTE),
          });
        const mainnetDue = (await rowsOf("mainnet")).claims.map(
          ({ nextAttemptAt }) => nextAttemptAt.getTime(),
        );
        for (const { nextAttemptAt } of (await rowsOf("preprod")).claims)
          expect(nextAttemptAt.getTime()).toBeLessThan(Math.min(...mainnetDue));
        const preprodBefore = await rowsOf("preprod");
        if (due > 0) expectCoreLog("warn", REFUSAL_LOG, 4 * due);
        for (let round = 0; round < 4; round += 1) {
          node.calls.length = 0;
          // Preprod's tick starts first, so the hook is its own: Mainnet's
          // starts once Preprod's is admitted, then the raise commits.
          const entered = Promise.withResolvers<void>();
          const go = Promise.withResolvers<void>();
          hooks.beforeSync = async () => {
            entered.resolve();
            await go.promise;
            await control.raisePreprodGeneration();
          };
          const preprod = inFlow("preprod", () => start("preprod"));
          await entered.promise;
          const mainnet = inFlow("mainnet", () => start("mainnet"));
          go.resolve();
          const [p, m] = await Promise.all([preprod, mainnet]);
          await Promise.all([p.done(), m.done()]);
          expect([m.response.status, p.response.status]).toEqual([200, 200]);
          expect(node.calls).toEqual(
            MAINNET_CLAIMS.slice(round * 10, round * 10 + 10).map((n) => ({
              network: "mainnet",
              call: "create",
              reference: reference(n),
            })),
          );
          expect(
            (await rowsOf("mainnet")).claims.filter(
              ({ status }) => status === "PURCHASED",
            ),
          ).toHaveLength(10 * (round + 1));
          // Refused at the lease every round: no attempt, nothing written.
          expect(await rowsOf("preprod")).toEqual(preprodBefore);
        }
        expect(await control.readPreprodControl()).toEqual({
          state: "open",
          generation: 5,
        });
      },
      60_000,
    );

    it.runIf(process.env.RUN_HIRE_LOCK_HOLD === "true")(
      "does not wait while Preprod's claim table is locked exclusively for 6.25 s",
      async () => {
        await preprodClaim(1);
        const holder = new Client({ connectionString: database.url });
        await holder.connect();
        const held = Date.now();
        try {
          await holder.query("BEGIN");
          await holder.query(
            `LOCK TABLE "${testSchemaNames().DATABASE_SCHEMA_PREPROD}"."task_payment_claim" IN ACCESS EXCLUSIVE MODE`,
          );
          const preprod = inFlow("preprod", () => start("preprod"));
          await tick("mainnet");
          expect(Date.now() - held).toBeLessThan(6_250);
          expect(
            node.calls.filter(({ network }) => network === "mainnet"),
          ).toHaveLength(10);
          await new Promise((resolve) =>
            setTimeout(resolve, 6_250 - (Date.now() - held)),
          );
          await holder.query("ROLLBACK");
          await (await preprod).done();
        } finally {
          await holder.end();
        }
      },
      30_000,
    );
  },
);

describe.runIf(enabled && onSplitLayout)(
  "a deletion while the switch is off, then Preprod's tick",
  () => {
    it.each(["Organization", "account"] as const)(
      "records what the %s deletion does with a PENDING Preprod claim, and the tick then buys it",
      async (kind) => {
        const { createCoreApp, createPasswordUser, ORIGIN, signIn } =
          await import("@/test-fixtures/core-session");
        const { createPersonalWorkspace } = await import(
          "@/helpers/personal-workspace"
        );
        const { workspaceRepository } = await import(
          "@sokosumi/database/repositories"
        );
        const core = createCoreApp();
        const owner = await createPasswordUser("Claim cron deletion");
        await createPersonalWorkspace(owner.id);
        const cookie = await signIn(core, owner.email);
        let organizationId: string | null = null;
        if (kind === "Organization") {
          const created = await prisma.organization.create({
            data: {
              slug: `claim-cron-${owner.id}`,
              name: "Claim cron Organization",
              members: { create: { userId: owner.id, role: "owner" } },
            },
          });
          organizationId = created.id;
          await workspaceRepository.upsertOrganizationWorkspace({
            organizationId,
            tx: prisma,
          });
        }
        // Admitted while the switch was on: Preprod's debit and its claim.
        await db("preprod").transaction.create({
          data: {
            id: ids.debit(1),
            amount: -1_000_000n,
            userId: owner.id,
            organizationId,
          },
        });
        await db("preprod").taskPaymentClaim.create({
          data: {
            id: ids.claim(1),
            network: "Preprod",
            blockchainIdentifier: reference(1),
            purchasePayload: purchasePayload(reference(1)),
            transactionId: ids.debit(1),
            nextAttemptAt: new Date(Date.now() - MINUTE),
          },
        });
        await seedPayer();
        await seedClaim({ n: 2, status: "PURCHASED" });
        await setControl("open", "1");

        state.on = false;
        if (kind === "account") {
          expectCoreLog(
            "warn",
            "Account deletion refused by a task payment claim",
          );
        }
        const response = await core.request(
          kind === "Organization"
            ? `${ORIGIN}/auth/organization/delete`
            : `${ORIGIN}/auth/delete-user`,
          {
            method: "POST",
            headers: {
              origin: ORIGIN,
              cookie,
              "content-type": "application/json",
            },
            body: JSON.stringify(
              kind === "Organization" ? { organizationId } : {},
            ),
          },
        );
        if (kind === "account") {
          // The account's Preprod debit cannot go while its claim holds it:
          // the deletion fails, and nothing of it is kept.
          expect(await response.json()).toEqual({
            code: "ACCOUNT_DELETION_TASK_PAYMENT_CLAIM",
            message:
              "A task payment still depends on this account, so it was not deleted. Try again later or contact support.",
          });
        }
        const left = {
          status: response.status,
          owner: await prisma.user.count({ where: { id: owner.id } }),
          organization: organizationId
            ? await prisma.organization.count({
                where: { id: organizationId },
              })
            : null,
          claim: await db("preprod").taskPaymentClaim.findUnique({
            where: { id: ids.claim(1) },
            select: { status: true, reviewRequiredAt: true },
          }),
          debit: await db("preprod").transaction.findUnique({
            where: { id: ids.debit(1) },
            select: { userId: true, organizationId: true },
          }),
        };
        expect(left).toEqual(
          kind === "Organization"
            ? {
                status: 200,
                owner: 1,
                organization: 0,
                claim: { status: "PENDING", reviewRequiredAt: null },
                debit: { userId: owner.id, organizationId: null },
              }
            : {
                status: 400,
                owner: 1,
                organization: null,
                claim: { status: "PENDING", reviewRequiredAt: null },
                debit: { userId: owner.id, organizationId: null },
              },
        );

        state.on = true;
        const mainnet = await rowsOf("mainnet");
        node.create.preprod = "ok";
        await tick("preprod");
        expect(await claimOf("preprod", 1)).toMatchObject({
          status: "PURCHASED",
          externalPurchaseId: `purchase-${reference(1)}`,
        });
        expect((await rowsOf("preprod")).buckets).toEqual([]);
        expect(await rowsOf("mainnet")).toEqual(mainnet);
      },
      60_000,
    );
  },
);
