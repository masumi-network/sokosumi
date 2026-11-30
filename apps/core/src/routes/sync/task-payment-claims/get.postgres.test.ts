/**
 * `GET /sync/task-payment-claims` and `GET /sync/preprod/task-payment-claims`
 * on a real PostgreSQL: the real route, the real handler and lease, the real
 * claim service, and a double of each Network's payment node.
 *
 * - Mainnet: every statement of a tick, its binds and its transactions, as
 *   `origin/main` sent them (`claims-mainnet.base.json`, recorded on
 *   `origin/main` with RECORD_CLAIMS_MAINNET_BASE=true), on both layouts.
 *
 * RUN_DATABASE_INTEGRATION_TESTS=true DATABASE_URL=postgresql://… pnpm --filter core test src/routes/sync/task-payment-claims/get.postgres.test.ts
 */
import { readFileSync, writeFileSync } from "node:fs";
import { createPrismaClient } from "@sokosumi/database/client";
import { err, ok } from "neverthrow";
import type { Pool } from "pg";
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
import { copyPostgresTestDatabase } from "@/test/postgres-database-copy";
import { observePool, observing } from "@/test/spend-comparison";
import { onSplitLayout, testSchemaNames } from "@/test/split-layout";

type Deployment = "Mainnet" | "Preprod";
type CreateAnswer = "ok" | "permanent" | "transient" | "throw";
type ResolveAnswer = "ok" | "ambiguous" | "mismatch";

const state = vi.hoisted(() => ({
  pools: [] as Pool[],
  on: false,
  deployment: "Mainnet" as "Mainnet" | "Preprod",
  checkIn: vi.fn((..._args: unknown[]) => "test-check-in"),
  captureMessage: vi.fn(),
  captureException: vi.fn(),
}));
vi.mock("@/config/env", async (load) => {
  const actual = await load<typeof import("@/config/env")>();
  return {
    ...actual,
    getEnv: () => ({
      ...actual.getEnv(),
      DATABASE_URL: process.env.DATABASE_URL!,
      NETWORK: state.deployment,
      NETWORK_PREPROD_ENABLED: state.on,
    }),
  };
});
vi.mock("@sentry/node", async (load) => ({
  ...(await load<typeof import("@sentry/node")>()),
  captureCheckIn: state.checkIn,
  captureMessage: state.captureMessage,
  captureException: state.captureException,
}));

const pending = vi.hoisted(() => [] as Promise<unknown>[]);
// Partial: `prisma.ts` also imports `attachDatabasePool` from here.
vi.mock("@vercel/functions", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@vercel/functions")>()),
  attachDatabasePool(pool: Pool) {
    state.pools.push(pool);
    observePool(pool);
  },
  waitUntil: vi.fn((work: Promise<unknown>) => {
    pending.push(work);
  }),
}));

/** Each Network's payment node: what it answers and what it was asked. */
const node = vi.hoisted(() => ({
  calls: [] as {
    network: string;
    call: "create" | "resolve";
    reference: string;
  }[],
  create: {} as Record<string, CreateAnswer>,
  resolve: {} as Record<string, ResolveAnswer>,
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
          const answer = node.create[network] ?? "ok";
          if (answer === "throw") throw new Error("node client crashed");
          await replied();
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
          const answer = node.resolve[network] ?? "ambiguous";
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
const recording = process.env.RECORD_CLAIMS_MAINNET_BASE === "true";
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
  debit: (n: number) => `01970000-0000-7000-8000-0000000001${n}0`,
  consumption: (n: number) => `01970000-0000-7000-8000-0000000002${n}0`,
  claim: (n: number) => `01970000-0000-7000-8000-0000000003${n}0`,
};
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
  for (const network of networksInRun()) {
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

/** Runs the cron as Vercel calls it and waits for its deferred work. */
async function tick(network: Network = "mainnet") {
  const response = await app.request(
    `/sync${network === "preprod" ? "/preprod" : ""}/task-payment-claims`,
    auth,
  );
  while (pending.length > 0) await Promise.allSettled(pending.splice(0));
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

type Sent = Awaited<ReturnType<typeof observing>>["log"][number];

/**
 * The statements in the order sent, each with the transaction it ran in
 * (numbered by its BEGIN) or `null` outside one. Reads outside a transaction
 * that follow each other have no order a caller depends on (the tick sends
 * three at once): each such run is sorted.
 */
function inSendOrder(log: readonly Sent[]) {
  const open = new Map<number, number>();
  let begun = 0;
  const entries = log.map((entry) => {
    const text = entry.text.replace(/\s+/g, " ").trim();
    let transaction = open.get(entry.connection) ?? null;
    if (/^BEGIN\b/i.test(text)) {
      transaction = begun++;
      open.set(entry.connection, transaction);
    } else if (/^(COMMIT|ROLLBACK)\b/i.test(text)) {
      open.delete(entry.connection);
    }
    return { text, values: entry.values, transaction };
  });
  const isLooseRead = (entry: (typeof entries)[number]) =>
    entry.transaction === null && /^SELECT\b/i.test(entry.text);
  const runs: (typeof entries)[] = [];
  for (const entry of entries) {
    const run = runs.at(-1);
    if (run && isLooseRead(entry) && run.every(isLooseRead)) run.push(entry);
    else runs.push([entry]);
  }
  const key = (entry: (typeof entries)[number]) => JSON.stringify(entry);
  return runs.flatMap((run) =>
    run.sort((a, b) => (key(a) < key(b) ? -1 : key(a) > key(b) ? 1 : 0)),
  );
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
  const { log, outcome } = await observing(async () => {
    const response = await tick("mainnet");
    return [response.status, await response.json()];
  });
  return stable({
    outcome,
    sql: inSendOrder(log),
    locks: await prisma.lock.findMany({ orderBy: { key: "asc" } }),
    rows: await rowsOf("mainnet"),
    node: node.calls,
    monitor: state.checkIn.mock.calls,
    sentry: state.captureMessage.mock.calls,
  });
}

function expectAsRecorded(key: string, observed: unknown) {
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
  if (recording) {
    writeFileSync(
      BASE_FILE,
      `${JSON.stringify({ ...recorded(), [key]: observed }, null, 2)}\n`,
    );
    return;
  }
  const base = recorded()[key];
  if (base === undefined) throw new Error(`The base file has no case "${key}"`);
  expect(observed).toEqual(base);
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
  state.checkIn.mockClear();
  state.captureMessage.mockClear();
  state.captureException.mockClear();
  await emptyTables();
});

afterEach(() => {
  vi.useRealTimers();
});

describe.runIf(enabled)("the Task payment claim cron", () => {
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
          expectAsRecorded(
            `${LAYOUT}, NETWORK=${deployment}, Preprod ${on ? "on" : "off"}: ${name}`,
            await observedMainnetTick(),
          );
        },
      );
    },
  );
});
