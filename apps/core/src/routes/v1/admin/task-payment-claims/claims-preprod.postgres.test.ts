/**
 * The operator's list, retry, resolve and refund, and the seller receipt, for
 * Preprod's Task payment claims (ticket 29, slice 4, the Preprod half), on a
 * real PostgreSQL with all three schemas and Preprod switched on.
 *
 * - Each write of an operator's action takes the claim fence first, in its
 *   own transaction, at the generation read at the start of the request: a
 *   pause passes, a raised generation or an unreadable control writes
 *   nothing and answers its own refusal. The retry's reset and its action row
 *   share one transaction.
 * - A Preprod close keeps its quote and reason and restores no credit:
 *   `compensated: false`, no refund row, no bucket, no consumption.
 * - Resolve and the receipt ask Preprod's node only, with the stored terms.
 * - The list and the receipt read the request's Network only; a Coworker
 *   reads its Preprod receipt by the rule its payment was admitted by.
 *
 * Every Preprod claim has a Mainnet claim of the same id (and a debit of the
 * same id) with another payer, amount, terms and node answer, which stays as
 * it was. Split layout only: on today's layout Preprod's schema is Mainnet's.
 * RUN_DATABASE_INTEGRATION_TESTS=true DATABASE_URL=… DATABASE_SCHEMA_*=… SPLIT_LAYOUT_RUN=must-pass pnpm --filter core test src/routes/v1/admin/task-payment-claims/claims-preprod.postgres.test.ts
 */
// First: schemas built before this module loads have no `.openapi`, and the
// `/v1` router needs it on the ones `@sokosumi/utils` exports.
import "@hono/zod-openapi";

import { err, ok } from "neverthrow";
import { Client } from "pg";
import { v7 as uuidv7 } from "uuid";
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

import { onSplitLayout } from "@/test/split-layout";

// Before any import reads the environment: Preprod is on in the split run
// only, on a deployment whose `NETWORK` is Mainnet, as the unified one.
await vi.hoisted(async () => {
  const { isSplitLayout } = await import("@/test/split-layout-pending");
  vi.stubEnv(
    "NETWORK_PREPROD_ENABLED",
    isSplitLayout(process.env) ? "true" : "false",
  );
  vi.stubEnv("NETWORK", "Mainnet");
});

type Lookup =
  | { kind: "ok"; id?: string; purchase?: Record<string, unknown> }
  | { kind: "not_found" | "mismatch" | "ambiguous" };
type Held = { reached: (pid: number) => void; release: Promise<void> };
const outside = vi.hoisted(() => ({
  /** Each node call: the payment client's Network, what was asked, with which reference. */
  node: [] as {
    network: string;
    call: "create" | "resolve";
    reference: unknown;
  }[],
  lookup: {} as Record<string, Lookup>,
  /** Runs inside the next lookup, before its answer. */
  atNode: null as null | (() => Promise<void>),
  /** Every claim fence's stamp of this file, counted from 1 per request. */
  stamps: 0,
  /** Runs before the `nth` stamp, in its transaction before its first statement. */
  beforeStamp: null as null | { nth: number; run: () => Promise<unknown> },
  /** Holds after the `nth` stamp, its locks taken, before the write. */
  afterStamp: null as null | ({ nth: number } & Held),
  /** Runs before every stamp. */
  eachStamp: null as null | (() => Promise<void>),
  /** Runs once right after the request's own read of Preprod's control. */
  afterControlRead: null as null | (() => Promise<unknown>),
}));
vi.mock("@/clients/masumi", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/clients/masumi")>();
  return {
    ...actual,
    masumiClients: (network: string) => ({
      payment: {
        createPurchaseFromMasumiTaskPayment: async (payload: {
          blockchainIdentifier: string;
        }) => {
          outside.node.push({
            network,
            call: "create",
            reference: payload.blockchainIdentifier,
          });
          return ok({ id: `created-${network}` });
        },
        resolveMasumiTaskPaymentPurchase: async (payload: {
          blockchainIdentifier: string;
        }) => {
          outside.node.push({
            network,
            call: "resolve",
            reference: payload.blockchainIdentifier,
          });
          const at = outside.atNode;
          if (at) {
            outside.atNode = null;
            await at();
          }
          const answer = outside.lookup[network] ?? { kind: "ambiguous" };
          if (answer.kind === "ok")
            return ok({
              id: answer.id ?? `purchase-${network}`,
              ...answer.purchase,
            });
          return err({
            kind: answer.kind,
            message: `${network} node says ${answer.kind}`,
          });
        },
      },
    }),
  };
});
vi.mock("@/helpers/preprod-control", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/helpers/preprod-control")>();
  return {
    ...actual,
    readPreprodControl: (async (...args) => {
      const control = await actual.readPreprodControl(...args);
      const after = outside.afterControlRead;
      if (after) {
        outside.afterControlRead = null;
        await after();
      }
      return control;
    }) satisfies typeof actual.readPreprodControl,
    networkStamp: (async (input, tx) => {
      if (typeof input === "string" || !input.admittedClaim)
        return actual.networkStamp(input, tx);
      outside.stamps += 1;
      await outside.eachStamp?.();
      const before = outside.beforeStamp;
      if (before?.nth === outside.stamps) {
        outside.beforeStamp = null;
        await before.run();
      }
      const stamped = await actual.networkStamp(input, tx);
      const held = outside.afterStamp;
      if (held?.nth === outside.stamps) {
        outside.afterStamp = null;
        const [{ pid }] = await tx.$queryRaw<
          [{ pid: number }]
        >`SELECT pg_backend_pid() AS pid`;
        held.reached(pid);
        await held.release;
      }
      return stamped;
    }) satisfies typeof actual.networkStamp,
  };
});

import {
  PREPROD_GENERATION_KEY,
  PREPROD_PAUSE_KEY,
  raisePreprodGeneration,
} from "@/helpers/preprod-control";
import { createNetworkScope } from "@/lib/db/network-scope";
import prisma from "@/lib/db/prisma";
import type { Network } from "@/lib/network";
import { NETWORK_HEADER } from "@/middleware/network-scope";
import * as claims from "@/services/task-payment-claim.service";
import { expectCoreLog } from "@/test/core-log";
import { recordStatements } from "@/test/record-statements";
import { testSchemaNames } from "@/test/split-layout";
import {
  createApiKey,
  createCoreApp,
  createOAuthToken,
  createPasswordUser,
  ORIGIN,
} from "@/test-fixtures/core-session";
import {
  client,
  coworkerOf,
  credits,
  gate,
  keepControl,
  made,
  networkDb,
  owner,
  removeMade,
  setControl,
  task,
  waiterOn,
} from "@/test-fixtures/preprod-task-payment";

const enabled =
  process.env.RUN_DATABASE_INTEGRATION_TESTS === "true" &&
  Boolean(process.env.DATABASE_URL?.startsWith("postgres")) &&
  onSplitLayout;

const SETUP_TIMEOUT = 60_000;
const CASE_TIMEOUT = 60_000;
const LEASE_MS = 2 * 60 * 1_000;
const LIST = "/v1/admin/task-payment-claims";
const NOT_AVAILABLE = "Task payment claim is not available for review";
const LOST =
  "Task payment claim was changed by another action; this request did not close it";
const UNREADABLE = "Could not read the Preprod pause and generation";
const TOOLS = ["retry", "resolve", "refund"] as const;
type Tool = (typeof TOOLS)[number];

const record = made();
let app: ReturnType<typeof createCoreApp>;
let operator: { id: string; token: string };
/** Payer of every Preprod claim, and of every Mainnet twin. */
let payer: { id: string; workspaceId: string };
let twinPayer: { id: string; workspaceId: string };
/** A second Preprod payer. */
let otherPayer: { id: string; workspaceId: string };
let coworker: { id: string; token: string };

/** The stored terms of a claim. */
function terms(reference: string, amount = "1") {
  return {
    blockchainIdentifier: reference,
    agentIdentifier: "agent",
    sellerVkey: "seller",
    submitResultTime: "1",
    payByTime: "2",
    unlockTime: "3",
    externalDisputeUnlockTime: "4",
    inputHash: "input",
    Amounts: [{ amount, unit: "lovelace" }],
    identifierFromPurchaser: "buyer",
  };
}

interface Seed {
  id?: string;
  status?: "PENDING" | "PURCHASED" | "REFUNDED";
  reviewRequiredAt?: Date | null;
  processingStartedAt?: Date | null;
  purchasePayload?: unknown;
  taskEventId?: string | null;
  createdAt?: Date;
  /** The Preprod debit's payer; null for a debit of nobody. */
  userId?: string | null;
}

const seeded = {
  claims: [] as string[],
  events: [] as string[],
};

/**
 * A Preprod claim and its debit, and a Mainnet claim of the same id with a
 * debit of the same id: another payer, amount and terms.
 */
async function pair(seed: Seed = {}) {
  const id = seed.id ?? uuidv7();
  const reference = `preprod-${id}`;
  seeded.claims.push(id);
  const at = seed.createdAt ?? new Date();
  for (const network of ["preprod", "mainnet"] as const) {
    const db = networkDb(network);
    const own = network === "preprod";
    await db.transaction.create({
      data: {
        id,
        createdAt: at,
        amount: own ? -credits(3) : -credits(12),
        userId: own
          ? seed.userId === undefined
            ? payer.id
            : seed.userId
          : twinPayer.id,
      },
    });
    await db.taskPaymentClaim.create({
      data: {
        id,
        createdAt: at,
        network: own ? "Preprod" : "Mainnet",
        blockchainIdentifier: own ? reference : `mainnet-${id}`,
        purchasePayload: (own
          ? (seed.purchasePayload ?? terms(reference))
          : terms(`mainnet-${id}`, "12")) as object,
        status: own ? (seed.status ?? "PENDING") : "PENDING",
        reviewRequiredAt:
          seed.reviewRequiredAt === undefined
            ? new Date("2001-01-01T00:00:00Z")
            : seed.reviewRequiredAt,
        processingStartedAt: own ? (seed.processingStartedAt ?? null) : null,
        attemptCount: 8,
        failureReason: "held for review",
        transactionId: id,
        taskEventId: seed.taskEventId ?? null,
      },
    });
  }
  return { id, reference };
}

/** A Task event; with a Coworker, the one that recorded it. */
async function event(taskId: string, coworkerId?: string) {
  const created = await prisma.taskEvent.create({
    data: { taskId, ...(coworkerId && { coworkerId }) },
  });
  seeded.events.push(created.id);
  return created.id;
}

const claimOf = (network: Network, id: string) =>
  networkDb(network).taskPaymentClaim.findUnique({ where: { id } });

const actionsOf = (network: Network, id: string) =>
  networkDb(network).taskPaymentClaimAction.findMany({
    where: { claimId: id },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    select: { claimId: true, action: true, operatorId: true, reason: true },
  });

/** How many money rows each Network holds. */
async function ledgers() {
  const counts: Record<string, number> = {};
  for (const network of ["mainnet", "preprod"] as const) {
    const db = networkDb(network);
    counts[`${network}.Transaction`] = await db.transaction.count();
    counts[`${network}.credit_bucket`] = await db.creditBucket.count();
    counts[`${network}.credit_consumption`] =
      await db.creditConsumption.count();
  }
  return counts;
}

async function request(
  path: string,
  options: {
    method?: "GET" | "POST";
    token?: string;
    network?: Network | null;
    reason?: string;
    signal?: AbortSignal;
    headers?: Record<string, string>;
  } = {},
) {
  const { method = "POST", network = "preprod" } = options;
  const response = await app.request(ORIGIN + path, {
    method,
    signal: options.signal,
    headers: {
      origin: ORIGIN,
      authorization: `Bearer ${options.token ?? operator.token}`,
      ...(network && { [NETWORK_HEADER]: network }),
      ...(method === "POST" && { "content-type": "application/json" }),
      ...options.headers,
    },
    ...(method === "POST" && {
      body: JSON.stringify({ reason: options.reason ?? "checked the node" }),
    }),
  });
  const text = await response.text();
  return {
    status: response.status,
    body: (text ? JSON.parse(text) : {}) as {
      data?: Record<string, unknown>;
      kind?: string;
      message?: string;
      meta?: { pagination: Record<string, unknown> };
    },
  };
}

const tool = (name: Tool, id: string, network: Network | null = "preprod") =>
  request(`${LIST}/${id}/${name}`, { network });

/** A lease taken this long ago is still the holder's. */
const fresh = () => new Date(Date.now() - 1_000);

/** Another Coworker of a vendor, with the capability to read Tasks. */
async function coworkerKey(vendorId: string) {
  const { generateCoworkerApiKeyToken, hashApiKey } = await import(
    "@/lib/coworker-api-key"
  );
  const row = await prisma.coworker.create({
    data: {
      name: "Sibling fixture",
      slug: `sibling-${uuidv7()}`,
      vendorId,
      capabilities: ["tasks"],
      isWhitelisted: true,
    },
  });
  const token = generateCoworkerApiKeyToken();
  await prisma.coworkerApiKey.create({
    data: {
      coworkerId: row.id,
      keyHash: await hashApiKey(token),
      keyStart: token.slice(0, 12),
    },
  });
  return { id: row.id, token };
}

/** The claim's lease, if taken, ran out. */
const expireLease = (id: string) =>
  networkDb("preprod").taskPaymentClaim.updateMany({
    where: { id, processingStartedAt: { not: null } },
    data: { processingStartedAt: new Date(Date.now() - LEASE_MS - 1_000) },
  });

/** Transaction control, which PostgreSQL does not plan. */
const isControl = (text: string) =>
  /^(BEGIN|COMMIT|ROLLBACK)\b/i.test(text.trim());

/** The tables PostgreSQL plans a statement to write, as `schema.table`. */
async function plannedWrites(text: string) {
  const planner = await client();
  try {
    const { rows } = await planner.query(
      `EXPLAIN (GENERIC_PLAN, VERBOSE, FORMAT JSON) ${text}`,
    );
    const writes: string[] = [];
    const walk = (plan: Record<string, unknown>) => {
      if (plan["Node Type"] === "ModifyTable")
        writes.push(`${String(plan.Schema)}.${String(plan["Relation Name"])}`);
      for (const child of (plan.Plans as Record<string, unknown>[]) ?? [])
        walk(child);
    };
    for (const entry of rows[0]["QUERY PLAN"] as { Plan: object }[])
      walk(entry.Plan as Record<string, unknown>);
    return writes;
  } finally {
    await planner.end();
  }
}

/**
 * Each statement of the request that PostgreSQL plans to write a table of
 * Preprod's schema, and whether it ran inside an open transaction of its own
 * connection (from its BEGIN to its COMMIT or ROLLBACK) whose first two
 * statements bind the pause key and then the generation key.
 */
async function fencedWrites(recorded: ReturnType<typeof recordStatements>) {
  const { statements, texts, clients } = recorded;
  const schema = testSchemaNames().DATABASE_SCHEMA_PREPROD;
  const open = new Map<unknown, number[]>();
  const plans = new Map<string, string[]>();
  const found: { tables: string[]; fenced: boolean }[] = [];
  for (const [at, text] of texts.entries()) {
    const connection = clients[at];
    if (/^BEGIN\b/i.test(text.trim())) {
      open.set(connection, []);
      continue;
    }
    if (isControl(text)) {
      open.delete(connection);
      continue;
    }
    const inside = open.get(connection);
    inside?.push(at);
    if (!plans.has(text)) plans.set(text, await plannedWrites(text));
    const tables = (plans.get(text) ?? []).filter((table) =>
      table.startsWith(`${schema}.`),
    );
    if (tables.length === 0) continue;
    const [pauseAt, generationAt] = inside ?? [];
    found.push({
      tables,
      fenced:
        pauseAt !== undefined &&
        generationAt !== undefined &&
        statements[pauseAt]?.includes(PREPROD_PAUSE_KEY) === true &&
        statements[generationAt]?.includes(PREPROD_GENERATION_KEY) === true,
    });
  }
  return found;
}

/**
 * Runs `change` once on another connection right after the COMMIT of the
 * action row's transaction (the second fence) returns from PostgreSQL, before
 * the service receives it.
 */
function afterActionCommit(change: () => Promise<void>) {
  let actionPid: number | undefined;
  outside.afterStamp = {
    nth: 2,
    reached: (pid) => {
      actionPid = pid;
    },
    release: Promise.resolve(),
  };
  const query = Client.prototype.query;
  return vi.spyOn(Client.prototype, "query").mockImplementation(function (
    this: Client,
    ...args: unknown[]
  ) {
    const sent = (query as (...a: unknown[]) => unknown).apply(this, args);
    const first = args[0] as string | { text?: string };
    const text = typeof first === "string" ? first : (first?.text ?? "");
    if (
      typeof args.at(-1) === "function" ||
      text.trim() !== "COMMIT" ||
      actionPid === undefined ||
      (this as unknown as { processID: number }).processID !== actionPid
    )
      return sent;
    actionPid = undefined;
    return (sent as Promise<unknown>).then(async (result) => {
      await change();
      return result;
    });
  } as never);
}

beforeAll(async () => {
  if (!enabled) return;
  app = createCoreApp();
  const admin = await createPasswordUser("Claim operator", "admin");
  record.userIds.push(admin.id);
  const { createPersonalWorkspace } = await import(
    "@/helpers/personal-workspace"
  );
  await createPersonalWorkspace(admin.id);
  const oauth = await createOAuthToken(admin.id);
  record.removals.push(() =>
    prisma.oauthClient.deleteMany({ where: { clientId: oauth.clientId } }),
  );
  operator = { id: admin.id, token: oauth.token };
  payer = await owner(record, 0);
  twinPayer = await owner(record, 0);
  otherPayer = await owner(record, 0);
  coworker = await coworkerOf(record);
  await keepControl(record);
}, SETUP_TIMEOUT);

afterAll(async () => {
  if (!enabled) return;
  await removeMade(record);
}, SETUP_TIMEOUT);

beforeEach(async () => {
  outside.node.length = 0;
  outside.lookup = {
    preprod: { kind: "ok" },
    mainnet: { kind: "ok", id: "purchase-of-the-twin" },
  };
  outside.atNode = null;
  outside.stamps = 0;
  outside.beforeStamp = null;
  outside.afterStamp = null;
  outside.eachStamp = null;
  outside.afterControlRead = null;
  if (enabled) await setControl("open", "10");
});

afterEach(async () => {
  if (!enabled) return;
  for (const network of ["preprod", "mainnet"] as const) {
    const db = networkDb(network);
    await db.taskPaymentClaimAction.deleteMany({
      where: { claimId: { in: seeded.claims } },
    });
    await db.taskPaymentClaim.deleteMany({
      where: { id: { in: seeded.claims } },
    });
    await db.transaction.deleteMany({ where: { id: { in: seeded.claims } } });
  }
  await prisma.taskEvent.deleteMany({ where: { id: { in: seeded.events } } });
  seeded.claims.length = 0;
  seeded.events.length = 0;
});

describe.runIf(enabled)("Preprod claims for the operator", () => {
  it(
    "refuses every route when the key and the header name different Networks, before any read of a claim",
    async () => {
      const { id } = await pair();
      const taskId = await task(record, payer, coworker.id);
      const keys = {
        mainnet: await createApiKey(payer.id, "soko_mainnet_"),
        preprod: await createApiKey(payer.id, "soko_preprod_"),
      };
      const operatorKeys = {
        mainnet: await createApiKey(operator.id, "soko_mainnet_"),
        preprod: await createApiKey(operator.id, "soko_preprod_"),
      };
      const before = await ledgers();
      const claim = await claimOf("preprod", id);
      for (const [key, header] of [
        ["mainnet", "preprod"],
        ["preprod", "mainnet"],
      ] as const) {
        for (const [path, method, token] of [
          [LIST, "GET", operatorKeys[key]],
          [`/v1/tasks/${taskId}/receipt`, "GET", keys[key]],
          ...TOOLS.map(
            (name) =>
              [`${LIST}/${id}/${name}`, "POST", operatorKeys[key]] as const,
          ),
        ] as const) {
          const answer = await request(path, {
            method,
            token,
            network: header,
          });
          expect([path, answer.status, answer.body.kind]).toEqual([
            path,
            403,
            "api_key_network_mismatch",
          ]);
        }
      }
      expect(outside.node).toEqual([]);
      expect(await claimOf("preprod", id)).toEqual(claim);
      expect(await actionsOf("preprod", id)).toEqual([]);
      expect(await ledgers()).toEqual(before);
      // Without the header an admin's Preprod key is a Preprod request.
      const listed = await request(`${LIST}?limit=100`, {
        method: "GET",
        token: operatorKeys.preprod,
        network: null,
      });
      expect(listed.status).toBe(200);
      expect(listed.body.data).toContainEqual(
        expect.objectContaining({ id, network: "Preprod" }),
      );
      const retried = await request(`${LIST}/${id}/retry`, {
        token: operatorKeys.preprod,
        network: null,
      });
      expect(retried.status).toBe(200);
      expect((await claimOf("preprod", id))?.reviewRequiredAt).toBeNull();
      expect((await claimOf("mainnet", id))?.reviewRequiredAt).not.toBeNull();
    },
    CASE_TIMEOUT,
  );

  it.each([
    ["the generation is not a count", "open", "x", false],
    ["the pause row holds no stored value", "maybe", "10", false],
    ["the pause row is missing", null, "10", false],
    [
      "the generation is not a count, repaired before the first write",
      "open",
      "x",
      true,
    ],
    [
      "the pause row holds no stored value, repaired before the first write",
      "maybe",
      "10",
      true,
    ],
  ] as const)(
    "answers each tool 503 while Preprod's state cannot be read at the start (%s), and writes nothing",
    async (_label, pause, generation, repaired) => {
      const { id } = await pair();
      const claim = await claimOf("preprod", id);
      const twin = await claimOf("mainnet", id);
      const before = await ledgers();
      expectCoreLog("error", UNREADABLE, TOOLS.length);
      for (const name of TOOLS) {
        await setControl(pause, generation);
        // Repaired to open at the same generation right after the start's
        // read: the start's answer stands.
        if (repaired) outside.afterControlRead = () => setControl("open", "10");
        outside.stamps = 0;
        const answer = await tool(name, id);
        expect([name, answer.status, answer.body.kind]).toEqual([
          name,
          503,
          "preprod_control_unavailable",
        ]);
        // Refused at the start, before any fence.
        expect(outside.stamps).toBe(0);
      }
      expect(outside.node).toEqual([]);
      expect(await claimOf("preprod", id)).toEqual(claim);
      expect(await claimOf("mainnet", id)).toEqual(twin);
      expect(await actionsOf("preprod", id)).toEqual([]);
      expect(await ledgers()).toEqual(before);
    },
    CASE_TIMEOUT,
  );

  it(
    "lists Preprod's reviewed claims only, with Preprod's payer and count, and leaves Mainnet's list as it was",
    async () => {
      const mainnetBefore = await request(`${LIST}?limit=100`, {
        method: "GET",
        network: "mainnet",
      });
      const preprodBefore = await request(`${LIST}?limit=1`, {
        method: "GET",
      });
      expect(preprodBefore.status).toBe(200);
      const totalBefore = preprodBefore.body.meta?.pagination.total as number;
      const early = new Date("1990-01-01T00:00:00Z");
      // A tie at the earliest review date, inserted in reverse id order.
      const tie = [uuidv7(), uuidv7()];
      for (const id of [...tie].reverse())
        await pair({ id, reviewRequiredAt: early });
      const second = await pair({
        reviewRequiredAt: new Date("1990-01-02T00:00:00Z"),
        userId: otherPayer.id,
      });
      const unreviewed = await pair({ reviewRequiredAt: null });
      const purchased = await pair({
        status: "PURCHASED",
        reviewRequiredAt: new Date("1989-01-01T00:00:00Z"),
      });
      const page = await request(`${LIST}?limit=3`, { method: "GET" });
      expect(page.status).toBe(200);
      const userOf = (userId: string) =>
        prisma.user.findUniqueOrThrow({
          where: { id: userId },
          select: { id: true, name: true, email: true },
        });
      // The payer is the Preprod debit's, never the Mainnet twin's.
      expect(page.body.data).toEqual([
        expect.objectContaining({
          id: tie[0],
          network: "Preprod",
          user: await userOf(payer.id),
        }),
        expect.objectContaining({
          id: tie[1],
          network: "Preprod",
          user: await userOf(payer.id),
        }),
        expect.objectContaining({
          id: second.id,
          network: "Preprod",
          user: await userOf(otherPayer.id),
        }),
      ]);
      expect(page.body.meta?.pagination).toMatchObject({
        total: totalBefore + 3,
      });
      // Page size 1, then onward from its cursor.
      const first = await request(`${LIST}?limit=1`, { method: "GET" });
      const [firstRow] = first.body.data as unknown as { id: string }[];
      expect(firstRow?.id).toBe(tie[0]);
      const next = await request(
        `${LIST}?limit=2&cursor=${first.body.meta?.pagination.nextCursor}`,
        { method: "GET" },
      );
      expect(
        (next.body.data as unknown as { id: string }[]).map((row) => row.id),
      ).toEqual([tie[1], second.id]);
      // An anchor outside Preprod's review set gives an empty page: a Mainnet
      // claim only, a purchased one with an earlier review date, an
      // unreviewed one.
      const mainnetOnly = uuidv7();
      seeded.claims.push(mainnetOnly);
      await networkDb("mainnet").transaction.create({
        data: { id: mainnetOnly, amount: -credits(1), userId: twinPayer.id },
      });
      await networkDb("mainnet").taskPaymentClaim.create({
        data: {
          id: mainnetOnly,
          network: "Mainnet",
          blockchainIdentifier: `mainnet-${mainnetOnly}`,
          purchasePayload: terms(`mainnet-${mainnetOnly}`),
          reviewRequiredAt: new Date("1980-01-01T00:00:00Z"),
          transactionId: mainnetOnly,
        },
      });
      for (const cursor of [mainnetOnly, purchased.id, unreviewed.id]) {
        const tail = await request(`${LIST}?cursor=${cursor}`, {
          method: "GET",
        });
        expect([cursor, tail.status, tail.body.data]).toEqual([
          cursor,
          200,
          [],
        ]);
        expect(tail.body.meta?.pagination.total).toBe(totalBefore + 3);
      }
      // Mainnet's list: Preprod's rows change nothing but the twins.
      const mainnetAfter = await request(`${LIST}?limit=100`, {
        method: "GET",
        network: "mainnet",
      });
      const twins = new Set(seeded.claims);
      const withoutTwins = (rows: unknown) =>
        (rows as { id: string }[]).filter((row) => !twins.has(row.id));
      expect(withoutTwins(mainnetAfter.body.data)).toEqual(
        withoutTwins(mainnetBefore.body.data),
      );
      for (const row of (
        mainnetAfter.body.data as unknown as {
          id: string;
          network: string;
          user: { id: string };
        }[]
      ).filter((candidate) => twins.has(candidate.id)))
        expect([row.network, row.user.id]).toEqual(["Mainnet", twinPayer.id]);
      // A debit of nobody is `origin/main`'s 500, as on Mainnet.
      await pair({ reviewRequiredAt: early, userId: null });
      expect((await request(LIST, { method: "GET" })).status).toBe(500);
      expect(outside.node).toEqual([]);
    },
    CASE_TIMEOUT,
  );

  const endings = [
    {
      name: "retry",
      tool: "retry",
      seed: {},
      answer: (reason: string) => ({ status: "retry_scheduled", reason }),
      claim: {
        status: "PENDING",
        attemptCount: 1,
        failureReason: null,
        reviewRequiredAt: null,
        processingToken: null,
        processingStartedAt: null,
      },
      node: [],
    },
    {
      name: "resolve, the purchase found",
      tool: "resolve",
      seed: {},
      lookup: { kind: "ok", id: "found-on-preprod" },
      answer: () => ({ status: "purchased", purchaseId: "found-on-preprod" }),
      claim: {
        status: "PURCHASED",
        externalPurchaseId: "found-on-preprod",
        failureReason: null,
        processingToken: null,
      },
      node: ["resolve"],
    },
    ...(["not_found", "mismatch"] as const).map((kind) => ({
      name: `resolve, the node answers ${kind}`,
      tool: "resolve" as const,
      seed: {},
      lookup: { kind },
      answer: () => ({
        status: "refunded",
        reason: `Operator resolve confirmed ${kind}: preprod node says ${kind}`,
        compensated: false,
      }),
      claim: {
        status: "REFUNDED",
        refundTransactionId: null,
        failureReason: `Operator resolve confirmed ${kind}: preprod node says ${kind}`,
        processingToken: null,
      },
      node: ["resolve"],
    })),
    {
      name: "resolve, the lookup is uncertain",
      tool: "resolve",
      seed: {},
      lookup: { kind: "ambiguous" },
      answer: () => ({
        status: "review_required",
        reason: "preprod node says ambiguous",
      }),
      claim: {
        status: "PENDING",
        failureReason: "preprod node says ambiguous",
        reviewRequiredAt: expect.any(Date),
        processingToken: null,
      },
      node: ["resolve"],
    },
    {
      name: "resolve, the stored payload does not parse",
      tool: "resolve",
      seed: { purchasePayload: { not: "terms" } },
      answer: () => ({ status: "review_required", reason: expect.any(String) }),
      claim: {
        status: "PENDING",
        reviewRequiredAt: expect.any(Date),
        processingToken: null,
      },
      node: [],
    },
    {
      name: "refund",
      tool: "refund",
      seed: {},
      answer: (reason: string) => ({
        status: "refunded",
        reason: expect.stringContaining(reason),
        compensated: false,
      }),
      claim: {
        status: "REFUNDED",
        refundTransactionId: null,
        failureReason: expect.stringContaining("refunded claim"),
        processingToken: null,
      },
      node: [],
    },
  ] as const;

  it.each(
    endings.flatMap((ending) =>
      (["open", "paused"] as const).map(
        (pause) => [ending.name, pause, ending] as const,
      ),
    ),
  )(
    "%s, Preprod %s: every write fenced, one action row, no credit, Preprod's node only, the Mainnet twin unchanged",
    async (_name, pause, ending) => {
      const { id, reference } = await pair(ending.seed as Seed);
      if ("lookup" in ending) outside.lookup.preprod = ending.lookup as Lookup;
      await setControl(pause, "10");
      const twin = await claimOf("mainnet", id);
      const before = await ledgers();
      const reason = `operator checked ${ending.name}`;
      const recorded = recordStatements();
      let answer: Awaited<ReturnType<typeof request>>;
      try {
        answer = await request(`${LIST}/${id}/${ending.tool}`, { reason });
      } finally {
        recorded.restore();
      }
      expect(answer.status).toBe(200);
      expect(answer.body.data).toEqual(ending.answer(reason));
      expect(await claimOf("preprod", id)).toMatchObject(ending.claim);
      expect(await actionsOf("preprod", id)).toEqual([
        { claimId: id, action: ending.tool, operatorId: operator.id, reason },
      ]);
      expect(await actionsOf("mainnet", id)).toEqual([]);
      expect(await claimOf("mainnet", id)).toEqual(twin);
      expect(await ledgers()).toEqual(before);
      expect(outside.node).toEqual(
        ending.node.map((call) => ({ network: "preprod", call, reference })),
      );
      const writes = await fencedWrites(recorded);
      // One fenced transaction for the retry (its reset and its action row);
      // three for refund and for a resolve that asks nobody: the lease, the
      // action row, the close; a resolve that looks up checks once more
      // before the lookup.
      expect(outside.stamps).toBe(
        ending.tool === "retry" ? 1 : ending.node.length > 0 ? 4 : 3,
      );
      expect(writes.length).toBeGreaterThan(0);
      expect(writes.filter((write) => !write.fenced)).toEqual([]);

      // Row 10: the same action again, by the same operator with the same
      // reason, writes nothing and asks nobody.
      const after = await claimOf("preprod", id);
      outside.node.length = 0;
      const again = await request(`${LIST}/${id}/${ending.tool}`, { reason });
      expect([again.status, again.body.message]).toEqual([409, NOT_AVAILABLE]);
      expect(await claimOf("preprod", id)).toEqual(after);
      expect(await actionsOf("preprod", id)).toHaveLength(1);
      expect(outside.node).toEqual([]);
      // Held for review: another reason is a new review decision, recorded
      // and acted on once; repeated, it is refused again.
      const held = ending.claim.status === "PENDING" && ending.tool !== "retry";
      const otherReason = "operator checked again";
      const decided = await request(`${LIST}/${id}/${ending.tool}`, {
        reason: otherReason,
      });
      expect(decided.status).toBe(held ? 200 : 409);
      expect(await actionsOf("preprod", id)).toHaveLength(held ? 2 : 1);
      expect(outside.node).toEqual(
        held
          ? ending.node.map((call) => ({ network: "preprod", call, reference }))
          : [],
      );
      outside.node.length = 0;
      const replayed = await request(`${LIST}/${id}/${ending.tool}`, {
        reason: otherReason,
      });
      expect([replayed.status, replayed.body.message]).toEqual([
        409,
        NOT_AVAILABLE,
      ]);
      expect(await actionsOf("preprod", id)).toHaveLength(held ? 2 : 1);
      expect(outside.node).toEqual([]);
    },
    CASE_TIMEOUT,
  );

  it(
    "after a retry, Preprod's claim cron under its fence looks the purchase up before it buys",
    async () => {
      const { id, reference } = await pair();
      expect((await tool("retry", id)).status).toBe(200);
      outside.lookup.preprod = { kind: "ok", id: "found-after-retry" };
      await claims.syncPendingTaskPaymentClaims(createNetworkScope("preprod"), {
        fence: claims.preprodClaimFence(10),
      });
      expect(outside.node).toEqual([
        { network: "preprod", call: "resolve", reference },
      ]);
      expect(await claimOf("preprod", id)).toMatchObject({
        status: "PURCHASED",
        externalPurchaseId: "found-after-retry",
      });
      expect((await claimOf("mainnet", id))?.status).toBe("PENDING");
    },
    CASE_TIMEOUT,
  );

  it.each([
    ["not reviewed", { reviewRequiredAt: null }],
    ["purchased", { status: "PURCHASED" }],
    ["refunded", { status: "REFUNDED" }],
    ["leased under two minutes ago", { processingStartedAt: "fresh" }],
    ["missing on Preprod", "missing"],
    ["a Mainnet claim only", "mainnet"],
  ] as const)(
    "refuses each tool with 409 for a claim %s, and writes no action row",
    async (_label, shape) => {
      let id: string;
      if (shape === "missing") id = uuidv7();
      else if (shape === "mainnet") {
        id = (await pair()).id;
        await networkDb("preprod").taskPaymentClaim.delete({ where: { id } });
      } else {
        id = (
          await pair({
            ...shape,
            ...("processingStartedAt" in shape && {
              processingStartedAt: fresh(),
            }),
          } as Seed)
        ).id;
      }
      const claim = await claimOf("preprod", id);
      const twin = await claimOf("mainnet", id);
      const before = await ledgers();
      for (const name of TOOLS) {
        const answer = await tool(name, id);
        expect([name, answer.status, answer.body.message]).toEqual([
          name,
          409,
          NOT_AVAILABLE,
        ]);
      }
      expect(await claimOf("preprod", id)).toEqual(claim);
      expect(await claimOf("mainnet", id)).toEqual(twin);
      expect(await actionsOf("preprod", id)).toEqual([]);
      expect(await actionsOf("mainnet", id)).toEqual([]);
      expect(await ledgers()).toEqual(before);
      expect(outside.node).toEqual([]);
    },
    CASE_TIMEOUT,
  );

  // Row 8: each write of each tool, with the change committed just before its
  // fence: the write is not made, and the request says why. Each fence with
  // the node calls made before it: resolve's third is its check before the
  // lookup, after the action row committed, so no lookup follows.
  const writesOf: Record<Tool, [string, number][]> = {
    retry: [["reset and action row", 0]],
    resolve: [
      ["lease", 0],
      ["action row", 0],
      ["check before the lookup", 0],
      ["close after the node", 1],
    ],
    refund: [
      ["lease", 0],
      ["action row", 0],
      ["close", 0],
    ],
  };
  const changes = [
    ["the generation raised", 409, "soko_bot_network_stale"],
    ["the pause row deleted", 503, "preprod_control_unavailable"],
    ["the generation text `x`", 503, "preprod_control_unavailable"],
  ] as const;
  it.each(
    TOOLS.flatMap((name) =>
      writesOf[name].flatMap(([write, calls], index) =>
        changes.map(
          ([change, status, kind]) =>
            [name, write, change, index + 1, calls, status, kind] as const,
        ),
      ),
    ),
  )(
    "%s, %s with %s first: nothing written by it, no further node call, and a later resolve at the same generation recovers",
    async (name, _write, change, nth, calls, status, kind) => {
      const { id, reference } = await pair();
      const twin = await claimOf("mainnet", id);
      const before = await ledgers();
      let atWrite: unknown;
      let actionsAtWrite: unknown;
      let nodeAtWrite = -1;
      outside.beforeStamp = {
        nth,
        run: async () => {
          atWrite = await claimOf("preprod", id);
          actionsAtWrite = await actionsOf("preprod", id);
          nodeAtWrite = outside.node.length;
          if (change === "the generation raised")
            await raisePreprodGeneration();
          else if (change === "the pause row deleted")
            await setControl(null, "10");
          else await setControl("open", "x");
        },
      };
      if (status === 503) expectCoreLog("error", UNREADABLE);
      const answer = await tool(name, id);
      expect([answer.status, answer.body.kind]).toEqual([status, kind]);
      expect(outside.beforeStamp).toBeNull();
      expect(await claimOf("preprod", id)).toEqual(atWrite);
      expect(await actionsOf("preprod", id)).toEqual(actionsAtWrite);
      expect([nodeAtWrite, outside.node.length]).toEqual([calls, calls]);
      expect(await claimOf("mainnet", id)).toEqual(twin);
      expect(await ledgers()).toEqual(before);

      // Readable again at the same generation; a lease taken has run out.
      await setControl("open", "10");
      await networkDb("preprod").taskPaymentClaim.updateMany({
        where: { id, processingStartedAt: { not: null } },
        data: { processingStartedAt: new Date(Date.now() - LEASE_MS - 1_000) },
      });
      outside.node.length = 0;
      outside.lookup.preprod = { kind: "ok", id: "found-later" };
      const later = await tool("resolve", id);
      expect(later.status).toBe(200);
      expect(later.body.data).toEqual({
        status: "purchased",
        purchaseId: "found-later",
      });
      expect(outside.node).toEqual([
        { network: "preprod", call: "resolve", reference },
      ]);
      expect(await claimOf("mainnet", id)).toEqual(twin);
    },
    CASE_TIMEOUT,
  );

  // A change committed after the request read Preprod's control, before
  // the write: the write still checks the generation read at the start.
  it.each(
    [
      ...TOOLS.map(
        (name) => [name, "after the start, before the lease"] as const,
      ),
      ["resolve", "after the action row's COMMIT, before the lookup"] as const,
      ["resolve", "at the node, after the action row"] as const,
    ].flatMap(([name, at]) =>
      changes.map(
        ([change, status, kind]) => [name, at, change, status, kind] as const,
      ),
    ),
  )(
    "%s, %s: %s refuses the next write against the generation read at the start",
    async (name, at, change, status, kind) => {
      const { id } = await pair();
      const twin = await claimOf("mainnet", id);
      let before: unknown;
      let actionsBefore: unknown;
      const apply = async () => {
        before = await claimOf("preprod", id);
        actionsBefore = await actionsOf("preprod", id);
        if (change === "the generation raised") await raisePreprodGeneration();
        else if (change === "the pause row deleted")
          await setControl(null, "10");
        else await setControl("open", "x");
      };
      const spy =
        at === "after the action row's COMMIT, before the lookup"
          ? afterActionCommit(apply)
          : undefined;
      if (at === "at the node, after the action row") outside.atNode = apply;
      else if (!spy) outside.afterControlRead = apply;
      if (status === 503) expectCoreLog("error", UNREADABLE);
      let answer: Awaited<ReturnType<typeof request>>;
      try {
        answer = await tool(name, id);
      } finally {
        spy?.mockRestore();
      }
      expect([answer.status, answer.body.kind]).toEqual([status, kind]);
      expect(await claimOf("preprod", id)).toEqual(before);
      expect(await actionsOf("preprod", id)).toEqual(actionsBefore);
      expect(outside.node).toHaveLength(
        at === "at the node, after the action row" ? 1 : 0,
      );
      if (spy) expect(actionsBefore).toHaveLength(1);
      expect(await claimOf("mainnet", id)).toEqual(twin);
    },
    CASE_TIMEOUT,
  );

  it(
    "two operators on one claim: the second gets 409 while the first holds its lease, in each pair of tools",
    async () => {
      for (const [first, second] of [
        ["resolve", "retry"],
        ["resolve", "refund"],
        ["resolve", "resolve"],
        ["refund", "retry"],
        ["refund", "resolve"],
        ["refund", "refund"],
      ] as const) {
        const { id } = await pair();
        const reached = gate<number>();
        const release = gate();
        // Held after its action row's fence: the lease is committed.
        outside.stamps = 0;
        outside.afterStamp = {
          nth: 2,
          reached: reached.open,
          release: release.passed,
        };
        const running = tool(first, id);
        await reached.passed;
        const refused = await tool(second, id);
        expect([first, second, refused.status, refused.body.message]).toEqual([
          first,
          second,
          409,
          NOT_AVAILABLE,
        ]);
        release.open();
        expect((await running).status).toBe(200);
        expect(
          (await actionsOf("preprod", id)).map((row) => row.action),
        ).toEqual([first]);
      }
      // A retry held after its fence, before its reset: the other tool
      // leases the claim first, so the retry's reset finds it leased.
      for (const second of ["resolve", "refund"] as const) {
        const { id } = await pair();
        const reached = gate<number>();
        const release = gate();
        outside.stamps = 0;
        outside.afterStamp = {
          nth: 1,
          reached: reached.open,
          release: release.passed,
        };
        const retry = tool("retry", id);
        await reached.passed;
        expect((await tool(second, id)).status).toBe(200);
        release.open();
        const refused = await retry;
        expect([second, refused.status, refused.body.message]).toEqual([
          second,
          409,
          NOT_AVAILABLE,
        ]);
        expect(
          (await actionsOf("preprod", id)).map((row) => row.action),
        ).toEqual([second]);
      }
    },
    CASE_TIMEOUT,
  );

  it.each(["resolve", "refund"] as const)(
    "%s whose lease ran out and was taken over before its action row: 409, no action row of its own, no lookup",
    async (first) => {
      const { id } = await pair();
      let second: Awaited<ReturnType<typeof request>> | undefined;
      // Just before the action row's fence: the lease runs out, and another
      // operator's refund takes it and closes the claim.
      outside.beforeStamp = {
        nth: 2,
        run: async () => {
          await expireLease(id);
          second = await tool("refund", id);
        },
      };
      const answer = await tool(first, id);
      expect(second?.status).toBe(200);
      expect([answer.status, answer.body.message]).toEqual([
        409,
        NOT_AVAILABLE,
      ]);
      expect((await actionsOf("preprod", id)).map((row) => row.action)).toEqual(
        ["refund"],
      );
      expect(outside.node).toEqual([]);
      expect((await claimOf("preprod", id))?.status).toBe("REFUNDED");
    },
    CASE_TIMEOUT,
  );

  it.each([
    ["resolve", "at the node"],
    ["refund", "just before its close"],
  ] as const)(
    "%s whose lease ran out and was taken over %s: 409, the claim closed by the other action, not by this one",
    async (first, at) => {
      const { id, reference } = await pair();
      let second: Awaited<ReturnType<typeof request>> | undefined;
      const takeOver = async () => {
        await expireLease(id);
        second = await tool("refund", id);
      };
      if (first === "resolve") outside.atNode = takeOver;
      else outside.beforeStamp = { nth: 3, run: takeOver };
      const answer = await tool(first, id);
      expect(second?.body.data).toMatchObject({ status: "refunded" });
      expect([answer.status, answer.body.message]).toEqual([409, LOST]);
      expect((await actionsOf("preprod", id)).map((row) => row.action)).toEqual(
        [first, "refund"],
      );
      expect(outside.node).toEqual(
        first === "resolve"
          ? [{ network: "preprod", call: "resolve", reference }]
          : [],
      );
      expect(await claimOf("preprod", id)).toMatchObject({
        status: "REFUNDED",
        failureReason: expect.stringContaining("refunded claim"),
      });
    },
    CASE_TIMEOUT,
  );

  it(
    "the fence check counts a claim write after its transaction's COMMIT as unfenced",
    async () => {
      const names = testSchemaNames();
      const connection = await client();
      const recorded = recordStatements();
      const stamp = async () => {
        await connection.query(
          `SELECT "key" FROM "${names.DATABASE_SCHEMA_SHARED}"."sync_metadata" WHERE "key" = $1 FOR SHARE`,
          [PREPROD_PAUSE_KEY],
        );
        await connection.query(
          `SELECT "key" FROM "${names.DATABASE_SCHEMA_SHARED}"."sync_metadata" WHERE "key" = $1`,
          [PREPROD_GENERATION_KEY],
        );
      };
      const write = () =>
        connection.query(
          `UPDATE "${names.DATABASE_SCHEMA_PREPROD}"."task_payment_claim" SET "updatedAt" = "updatedAt" WHERE id = $1`,
          [uuidv7()],
        );
      try {
        await connection.query("BEGIN");
        await stamp();
        await write();
        await connection.query("COMMIT");
        await write();
        await connection.query("BEGIN");
        await stamp();
        await connection.query("ROLLBACK");
        await write();
      } finally {
        recorded.restore();
        await connection.end();
      }
      const table = `${names.DATABASE_SCHEMA_PREPROD}.task_payment_claim`;
      expect(await fencedWrites(recorded)).toEqual([
        { tables: [table], fenced: true },
        { tables: [table], fenced: false },
        { tables: [table], fenced: false },
      ]);
    },
    CASE_TIMEOUT,
  );

  it(
    "keeps the text and binds of Mainnet's page statement on split, with and without a cursor",
    async () => {
      const { id } = await pair();
      const pages: { text: string; values: unknown[] }[] = [];
      for (const path of [`${LIST}?limit=2`, `${LIST}?limit=2&cursor=${id}`]) {
        const recorded = recordStatements();
        try {
          expect(
            (await request(path, { method: "GET", network: "mainnet" })).status,
          ).toBe(200);
        } finally {
          recorded.restore();
        }
        // The page is the first statement of the list's transaction.
        const begin = recorded.texts.findIndex((text) =>
          /^BEGIN\b/i.test(text.trim()),
        );
        const page = recorded.texts.findIndex(
          (_text, at) =>
            at > begin && recorded.clients[at] === recorded.clients[begin],
        );
        pages.push({
          text: recorded.texts[page] ?? "",
          values: recorded.statements[page] ?? [],
        });
      }
      // `origin/main`'s statements: the stored network a literal, never a
      // bind, so the cursor is $1 and the limit follows it.
      const table = `"${testSchemaNames().DATABASE_SCHEMA_MAINNET}"."task_payment_claim"`;
      const head = `
        SELECT c.id, c."createdAt", c."updatedAt", c.network, c."blockchainIdentifier",
               c."failureReason", c."attemptCount", c."lastAttemptAt", c."nextAttemptAt",
               c."reviewRequiredAt", c."taskEventId", c."transactionId"
        FROM ${table} AS c
        WHERE c.network = 'Mainnet' AND c.status = 'PENDING' AND c."reviewRequiredAt" IS NOT NULL
        `;
      expect(pages).toEqual([
        {
          text: `${head}
        ORDER BY c."reviewRequiredAt", c.id LIMIT $1
      `,
          values: [3],
        },
        {
          text: `${head}AND (c."reviewRequiredAt", c.id) > (
            SELECT anchor."reviewRequiredAt", anchor.id
            FROM ${table} AS anchor
            WHERE anchor.id = $1 AND anchor.network = 'Mainnet'
              AND anchor.status = 'PENDING' AND anchor."reviewRequiredAt" IS NOT NULL
          )
        ORDER BY c."reviewRequiredAt", c.id LIMIT $2
      `,
          values: [id, 3],
        },
      ]);
    },
    CASE_TIMEOUT,
  );

  it(
    "an operator and the worker: each finds the other's claim unavailable, in both orders",
    async () => {
      const scope = createNetworkScope("preprod");
      // The operator holds the lease at the node: the cron's claims are the
      // unreviewed ones, so it takes nothing.
      {
        const { id } = await pair();
        const reached = gate();
        const release = gate();
        outside.atNode = async () => {
          reached.open();
          await release.passed;
        };
        const resolving = tool("resolve", id);
        await reached.passed;
        await claims.syncPendingTaskPaymentClaims(scope, {
          fence: claims.preprodClaimFence(10),
        });
        release.open();
        expect((await resolving).status).toBe(200);
        expect(
          outside.node.filter((call) => call.reference === `preprod-${id}`),
        ).toHaveLength(1);
      }
      // After a retry the worker holds the lease at the node: an operator's
      // resolve finds the claim no longer reviewed.
      {
        const { id, reference } = await pair();
        expect((await tool("retry", id)).status).toBe(200);
        const reached = gate();
        const release = gate();
        outside.atNode = async () => {
          reached.open();
          await release.passed;
        };
        const syncing = claims.syncPendingTaskPaymentClaims(scope, {
          fence: claims.preprodClaimFence(10),
        });
        await reached.passed;
        const refused = await tool("resolve", id);
        expect([refused.status, refused.body.message]).toEqual([
          409,
          NOT_AVAILABLE,
        ]);
        release.open();
        await syncing;
        expect((await claimOf("preprod", id))?.status).toBe("PURCHASED");
        expect(
          outside.node.filter((call) => call.reference === reference),
        ).toEqual([{ network: "preprod", call: "resolve", reference }]);
      }
    },
    CASE_TIMEOUT,
  );

  it.each(["at the lease", "at the close"] as const)(
    "an operator's refund and the real pause %s, in both orders: both complete, the claim closes",
    async (at) => {
      const nth = at === "at the lease" ? 1 : 3;
      const { setPreprodPaused } = await import("@/helpers/preprod-control");
      const pause = (paused: boolean) =>
        setPreprodPaused({
          paused,
          operatorId: operator.id,
          reason: "fixture pause",
        });
      // The refund holds the pause row FOR SHARE: the pause waits for it.
      {
        const { id } = await pair();
        const watch = await client();
        try {
          const reached = gate<number>();
          const release = gate();
          outside.stamps = 0;
          outside.afterStamp = {
            nth,
            reached: reached.open,
            release: release.passed,
          };
          const refunding = tool("refund", id);
          const holder = await reached.passed;
          const pausing = pause(true);
          await waiterOn(watch, holder);
          release.open();
          expect((await refunding).body.data).toMatchObject({
            status: "refunded",
            compensated: false,
          });
          expect((await pausing).paused).toBe(true);
          expect((await claimOf("preprod", id))?.status).toBe("REFUNDED");
        } finally {
          await watch.end();
        }
      }
      // The pause holds its row: the refund's fence waits, then passes it.
      {
        const { id } = await pair();
        await setControl("open", "10");
        const holder = await client();
        const watch = await client();
        try {
          const {
            rows: [self],
          } = await holder.query("SELECT pg_backend_pid() AS pid");
          await holder.query("BEGIN");
          await holder.query(
            `UPDATE "${testSchemaNames().DATABASE_SCHEMA_SHARED}"."sync_metadata" SET "cursorId" = 'paused' WHERE "key" = $1`,
            [PREPROD_PAUSE_KEY],
          );
          outside.stamps = 0;
          const refunding = tool("refund", id);
          await waiterOn(watch, (self as { pid: number }).pid);
          await holder.query("COMMIT");
          expect((await refunding).status).toBe(200);
          expect((await claimOf("preprod", id))?.status).toBe("REFUNDED");
        } finally {
          await holder.end();
          await watch.end();
        }
      }
      await pause(false);
    },
    CASE_TIMEOUT,
  );

  describe("the seller receipt on Preprod", () => {
    const receipt = (
      taskId: string,
      token: string,
      network: Network | null = "preprod",
      signal?: AbortSignal,
    ) =>
      request(`/v1/tasks/${taskId}/receipt`, {
        method: "GET",
        token,
        network,
        signal,
      });

    it(
      "reads the newest Preprod claim linked to the Task, on Preprod's node, with a hash only when settled; Mainnet reads its own",
      async () => {
        const taskId = await task(record, payer, coworker.id);
        const key = await createApiKey(payer.id, "soko_preprod_");
        const mainnetKey = await createApiKey(payer.id, "soko_mainnet_");
        const empty = await receipt(taskId, key);
        expect([empty.status, empty.body.data]).toEqual([
          200,
          {
            blockchainIdentifier: null,
            claimStatus: null,
            onChainState: null,
            settled: false,
            txHash: null,
            withdrawnForSeller: [],
          },
        ]);
        await pair({
          taskEventId: await event(taskId),
          createdAt: new Date("2020-01-01T00:00:00Z"),
        });
        const newest = await pair({ taskEventId: await event(taskId) });
        // A claim whose event link was cleared is not the Task's.
        await pair({ createdAt: new Date("2030-01-01T00:00:00Z") });
        for (const [onChainState, withdrawn, hash, settled] of [
          ["FundsLocked", [], "lock", false],
          ["Withdrawn", [], "seller", true],
          ["Withdrawn", [], null, true],
          ["DisputedWithdrawn", [], "dispute", false],
          ["DisputedWithdrawn", [{ amount: "1", unit: "ada" }], "seller", true],
          ["RefundWithdrawn", [], "refund", false],
        ] as const) {
          outside.node.length = 0;
          outside.lookup.preprod = {
            kind: "ok",
            purchase: {
              onChainState,
              WithdrawnForSeller: withdrawn,
              CurrentTransaction: { txHash: hash },
            },
          };
          const answer = await receipt(taskId, key);
          expect([answer.status, answer.body.data]).toEqual([
            200,
            {
              blockchainIdentifier: newest.reference,
              claimStatus: "PENDING",
              onChainState,
              settled,
              txHash: settled ? hash : null,
              withdrawnForSeller: withdrawn,
            },
          ]);
          expect(outside.node).toEqual([
            {
              network: "preprod",
              call: "resolve",
              reference: newest.reference,
            },
          ]);
        }
        // The same Task on Mainnet: Mainnet's claim of the same id, its node.
        outside.node.length = 0;
        const mainnet = await receipt(taskId, mainnetKey, "mainnet");
        expect(mainnet.body.data?.blockchainIdentifier).toBe(
          `mainnet-${newest.id}`,
        );
        expect(outside.node).toEqual([
          {
            network: "mainnet",
            call: "resolve",
            reference: `mainnet-${newest.id}`,
          },
        ]);
      },
      CASE_TIMEOUT,
    );

    it(
      "keeps faults, refunded mismatches and cancellations apart on Preprod as on Mainnet",
      async () => {
        const taskId = await task(record, payer, coworker.id);
        const key = await createApiKey(payer.id, "soko_preprod_");
        const { id } = await pair({ taskEventId: await event(taskId) });
        for (const [status, kind, expected] of [
          ["PENDING", "not_found", 200],
          ["PURCHASED", "not_found", 502],
          ["REFUNDED", "mismatch", 200],
          ["PURCHASED", "mismatch", 502],
          ["PENDING", "ambiguous", 502],
          ["REFUNDED", "not_found", 200],
        ] as const) {
          await networkDb("preprod").taskPaymentClaim.update({
            where: { id },
            data: { status },
          });
          outside.lookup.preprod = { kind };
          const answer = await receipt(taskId, key);
          expect([status, kind, answer.status]).toEqual([
            status,
            kind,
            expected,
          ]);
          if (expected === 200)
            expect(answer.body.data).toMatchObject({
              claimStatus: status,
              settled: false,
              txHash: null,
            });
        }
        outside.node.length = 0;
        const aborted = await receipt(
          taskId,
          key,
          "preprod",
          AbortSignal.abort(),
        );
        expect(aborted.status).toBe(200);
        expect(aborted.body.data?.txHash).toBeNull();
        await networkDb("preprod").taskPaymentClaim.update({
          where: { id },
          data: { purchasePayload: {} },
        });
        outside.node.length = 0;
        const unreadable = await receipt(taskId, key);
        expect([unreadable.status, unreadable.body.message]).toEqual([
          500,
          "Stored task payment cannot be read",
        ]);
        expect(outside.node).toEqual([]);
      },
      CASE_TIMEOUT,
    );

    it(
      "serves a Coworker's Preprod receipt when the Task's billed party has Preprod, and refuses it otherwise; a user needs Preprod access",
      async () => {
        const taskId = await task(record, payer, coworker.id);
        const { id, reference } = await pair({
          taskEventId: await event(taskId, coworker.id),
        });
        outside.lookup.preprod = {
          kind: "ok",
          purchase: {
            onChainState: "Withdrawn",
            CurrentTransaction: { txHash: "settled" },
          },
        };
        const served = await receipt(taskId, coworker.token);
        expect([served.status, served.body.data?.blockchainIdentifier]).toEqual(
          [200, reference],
        );
        expect(served.body.data?.txHash).toBe("settled");
        // Mainnet for the same Coworker: Mainnet's claim, no Preprod read.
        expect(
          (await receipt(taskId, coworker.token, "mainnet")).body.data
            ?.blockchainIdentifier,
        ).toBe(`mainnet-${id}`);

        // A billed party without Preprod: the payment's own refusal.
        const without = await owner(record, 0);
        await prisma.user.update({
          where: { id: without.id },
          data: { preprodEnabled: false },
        });
        const otherTask = await task(record, without, coworker.id);
        outside.node.length = 0;
        const refused = await receipt(otherTask, coworker.token);
        expect([refused.status, refused.body.kind]).toEqual([
          403,
          "preprod_access_required",
        ]);
        // A user without Preprod access on their own Task.
        const key = await createApiKey(without.id, "soko_preprod_");
        const user = await receipt(otherTask, key);
        expect([user.status, user.body.kind]).toEqual([
          403,
          "preprod_access_required",
        ]);
        expect(outside.node).toEqual([]);
      },
      CASE_TIMEOUT,
    );

    it(
      "serves a Coworker's Preprod receipt only to the Coworker recorded on the event of the Task's newest claim",
      async () => {
        const taskId = await task(record, payer, coworker.id);
        const { vendorId } = await prisma.coworker.findUniqueOrThrow({
          where: { id: coworker.id },
          select: { vendorId: true },
        });
        const sibling = await coworkerKey(vendorId);
        // Another vendor's Coworker that reads the Task through a grant of
        // the payer's Workspace, in the payer's context.
        const granted = await coworkerOf(record);
        await prisma.vendorGrant.create({
          data: {
            vendorId: (
              await prisma.coworker.findUniqueOrThrow({
                where: { id: granted.id },
                select: { vendorId: true },
              })
            ).vendorId,
            workspaceId: payer.workspaceId,
            permission: "workspace",
            status: "GRANTED",
          },
        });
        const read = (token: string, headers?: Record<string, string>) =>
          request(`/v1/tasks/${taskId}/receipt`, {
            method: "GET",
            token,
            headers,
          });
        const readers = {
          coworker: () => read(coworker.token),
          sibling: () => read(sibling.token),
          granted: () => read(granted.token, { "x-context-user-id": payer.id }),
        };
        /** Who of the three is served, and the reference each is served. */
        const served = async () => {
          const answers: Record<string, unknown> = {};
          for (const [name, ask] of Object.entries(readers)) {
            const answer = await ask();
            answers[name] =
              answer.status === 200
                ? answer.body.data?.blockchainIdentifier
                : [answer.status, answer.body.message];
          }
          return answers;
        };
        const refused = [404, "Task payment receipt not found"];

        // An event without a Coworker: nobody is served, nobody asks the node.
        await pair({
          taskEventId: await event(taskId),
          createdAt: new Date("2020-01-01T00:00:00Z"),
        });
        expect(await served()).toEqual({
          coworker: refused,
          sibling: refused,
          granted: refused,
        });
        expect(outside.node).toEqual([]);

        // The newest claim recorded by the Coworker: that Coworker only.
        const recorded = await pair({
          taskEventId: await event(taskId, coworker.id),
          createdAt: new Date("2021-01-01T00:00:00Z"),
        });
        expect(await served()).toEqual({
          coworker: recorded.reference,
          sibling: refused,
          granted: refused,
        });
        expect(outside.node).toEqual([
          {
            network: "preprod",
            call: "resolve",
            reference: recorded.reference,
          },
        ]);

        // A newer claim of another payment, recorded by the sibling: the
        // Coworker is not served its own older one.
        outside.node.length = 0;
        const newer = await pair({
          taskEventId: await event(taskId, sibling.id),
          createdAt: new Date("2022-01-01T00:00:00Z"),
        });
        expect(await served()).toEqual({
          coworker: refused,
          sibling: newer.reference,
          granted: refused,
        });
        expect(outside.node).toEqual([
          { network: "preprod", call: "resolve", reference: newer.reference },
        ]);
      },
      CASE_TIMEOUT,
    );
  });

  // A real failing statement after each statement of each tool's Preprod
  // transactions: its transaction writes nothing, and no node call follows.
  it.each([
    ["retry", {}],
    ["resolve", { kind: "ok", id: "found" }],
    ["resolve", { kind: "not_found" }],
    ["refund", {}],
  ] as const)(
    "%s (%o): a statement failing after any statement of its transactions leaves the claim as that transaction found it",
    async (name, lookup) => {
      const answerWith = () => {
        if ("kind" in lookup) outside.lookup.preprod = lookup as Lookup;
      };
      // A dry run counts the statements inside transactions. Each Preprod
      // transaction of a tool starts with its fence: the rows and node calls
      // are kept there, before its first statement.
      const query = Client.prototype.query;
      const run = async (failAfter: number | null) => {
        const { id } = await pair();
        answerWith();
        outside.node.length = 0;
        outside.stamps = 0;
        const snapshot = async () => ({
          claim: await claimOf("preprod", id),
          actions: await actionsOf("preprod", id),
          node: outside.node.length,
        });
        const open = new Set<Client>();
        let counted = 0;
        let transactions = 0;
        let failedIn = -1;
        const atStart: Awaited<ReturnType<typeof snapshot>>[] = [];
        outside.eachStamp = async () => {
          atStart.push(await snapshot());
        };
        const spy = vi
          .spyOn(Client.prototype, "query")
          .mockImplementation(function (this: Client, ...args: unknown[]) {
            const first = args[0] as string | { text?: string };
            const text = (
              typeof first === "string" ? first : (first?.text ?? "")
            )
              .trim()
              .toUpperCase();
            const sent = (query as (...a: unknown[]) => unknown).apply(
              this,
              args,
            );
            if (typeof args.at(-1) === "function") return sent;
            if (text === "BEGIN") {
              open.add(this);
              transactions += 1;
              return sent;
            }
            if (text === "COMMIT" || text === "ROLLBACK") {
              open.delete(this);
              return sent;
            }
            if (!open.has(this)) return sent;
            counted += 1;
            if (counted !== failAfter) return sent;
            failedIn = outside.stamps;
            // The statement ran; a real failing one follows on its
            // connection, and the caller gets that failure as its answer.
            return (sent as Promise<unknown>).then(() =>
              (query as (...a: unknown[]) => Promise<unknown>).call(
                this,
                "SELECT 1/0",
              ),
            );
          } as never);
        let answer: Awaited<ReturnType<typeof request>>;
        try {
          answer = await tool(name, id);
        } finally {
          spy.mockRestore();
          outside.eachStamp = null;
        }
        return {
          answer,
          counted,
          transactions,
          failedIn,
          atStart,
          final: await snapshot(),
        };
      };
      const dry = await run(null);
      expect(dry.answer.status).toBe(200);
      expect(dry.counted).toBeGreaterThan(0);
      // Every transaction of the request is a fenced Preprod write.
      expect(dry.transactions).toBe(dry.atStart.length);
      // A failure inside the fence's own reads is an unreadable control.
      let unreadable = 0;
      for (let failAfter = 1; failAfter <= dry.counted; failAfter += 1) {
        const faulted = await run(failAfter);
        if (faulted.answer.status === 503) unreadable += 1;
        // Refused: 500, or 503 when the fence's own read is what failed.
        expect([failAfter, [500, 503]]).toEqual([
          failAfter,
          expect.arrayContaining([faulted.answer.status]),
        ]);
        expect([failAfter, faulted.final]).toEqual([
          failAfter,
          faulted.atStart[faulted.failedIn - 1],
        ]);
      }
      expectCoreLog("error", UNREADABLE, unreadable);
    },
    CASE_TIMEOUT * 4,
  );
});
