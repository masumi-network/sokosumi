/**
 * The first rule, as a test: a client that knows nothing about Networks (it
 * sends no `X-Sokosumi-Network`) gets the same answers, and leaves the same
 * rows, in each state of one commit:
 *
 * | State | Layout                                    | NETWORK_PREPROD_ENABLED |
 * | A     | today's (three schema names `public`)     | false |
 * | B     | split (`shared`, `mainnet`, `preprod`)    | false |
 * | C     | split                                     | true  |
 * | D     | split, production, Preprod's Masumi       | true, switched off by Core's startup check |
 * |       | variables missing                         | |
 *
 * One process loads Core once per state (`loadState`), seeds the same world
 * (`test-fixtures/first-rule-world.ts`) into its own copy of a migrated
 * database, and records every answer. The comparison runs in memory.
 *
 * An answer is the HTTP status, the response body and every response header
 * (name and value) with only the run-specific values replaced (see
 * `makeNormalizer`: a timestamp the run generated, a generated secret, a
 * generated id by its first position in the answer, a cookie's value). The
 * rows are `count(*)` per table name after the whole run.
 *
 * Not the same person: a platform admin (`canUsePreprodInWorkspace`). Its one
 * differing field is pinned in its own test.
 */
import "@hono/zod-openapi";

import { readdirSync, readFileSync } from "node:fs";
import net from "node:net";
import { Client, type Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { coreLogEvents, takeCoreLogFailures } from "@/test/core-log";
import { stubMasumiSyncHttp } from "@/test/masumi-sync-http";
import { copyPostgresTestDatabase } from "@/test/postgres-database-copy";
import { onSplitLayout } from "@/test/split-layout";
import { CLOCK, CREDENTIALS, WORLD } from "@/test-fixtures/first-rule-world";

const outside = vi.hoisted(() => ({
  pools: [] as Pool[],
  background: [] as Promise<unknown>[],
  /** Hosts a request reached that have no double: the test fails on one. */
  unexpectedHosts: [] as string[],
  /** Every call that reached a double, `host path`. */
  calls: [] as string[],
  sellerJobs: 0,
  /** The request in flight, for the report of an unexpected host. */
  current: "",
}));

vi.unmock("@/lib/db/prisma");
vi.mock("@vercel/functions", async (load) => {
  const actual = await load<typeof import("@vercel/functions")>();
  return {
    ...actual,
    waitUntil: (work: Promise<unknown>) => {
      outside.background.push(work);
    },
    attachDatabasePool: (pool: Pool) => {
      outside.pools.push(pool);
    },
  };
});
vi.mock("@/helpers/background-email", () => ({
  sendEmailInBackground: vi.fn(),
}));
vi.mock("@/services/webhook.service", async (load) => {
  const actual = await load<typeof import("@/services/webhook.service")>();
  return {
    ...actual,
    webhookService: {
      ...actual.webhookService,
      callAccountCreated: vi.fn().mockResolvedValue(undefined),
      callUserWebhook: vi.fn().mockResolvedValue(undefined),
    },
  };
});
vi.mock("@/lib/ably/client", () => ({
  getRestClient: () => ({
    channels: {
      get: () => ({ publish: vi.fn().mockResolvedValue(undefined) }),
    },
  }),
}));
vi.mock("@/clients/stripe.client", async (load) => {
  const actual = await load<typeof import("@/clients/stripe.client")>();
  const product = (
    id: string,
    slug: string,
    credits: string,
    amount: number,
  ) => ({
    id,
    object: "product",
    name: slug,
    metadata: { slug, credits },
    default_price: {
      id: `price_${slug}`,
      object: "price",
      currency: "eur",
      type: "recurring",
      recurring: { interval: "month", interval_count: 1 },
      unit_amount: amount,
    },
  });
  return {
    ...actual,
    // Stripe's answers are fixed per call; a call without a double fails the test.
    stripeClient: new Proxy(
      {
        listCreditTopUpPrices: async () => [
          {
            id: "price_tier_1",
            amountPerCredit: 120,
            currency: "eur",
            nickname: "Standard",
          },
        ],
        retrieveProductWithDefaultPrice: async (id: string) => {
          if (id.includes("starter"))
            return product(id, "starter", "100", 2900);
          if (id.includes("standard"))
            return product(id, "standard", "500", 9900);
          return product(id, "pro", "2000", 29900);
        },
        createUserCustomer: async () => ({ id: "cus_user_first_rule" }),
        createOrganizationCustomer: async () => ({ id: "cus_org_first_rule" }),
        getCheckoutSession: async (id: string) => ({
          id,
          status: "open",
          payment_status: "unpaid",
          currency: "eur",
          amount_total: 12000,
          metadata: { userId: "first-rule-user" },
          line_items: { data: [] },
        }),
        retrieveCustomerBillingDetails: async (customerId: string) => ({
          stripeCustomerId: customerId,
          email: "billing@example.test",
          address: null,
          taxIds: [],
        }),
        getCouponById: async () => null,
        getPromotionCode: async () => null,
        getPricesByLookupKeys: async (keys: string[]) =>
          new Map(
            keys.map((key, index) => [
              key,
              {
                id: `price_k_${index}`,
                amountPerCredit: 120 - index * 5,
                currency: "eur",
              },
            ]),
          ),
        getBaseCreditTopUpPrice: async () => ({
          id: "price_tier_1",
          amountPerCredit: 120,
          currency: "eur",
        }),
        getCreditTopUpPriceByCredits: async () => ({
          id: "price_tier_1",
          amountPerCredit: 120,
          currency: "eur",
        }),
        getCreditTopUpPriceById: async () => ({
          id: "price_tier_1",
          amountPerCredit: 120,
          currency: "eur",
        }),
      } as Record<string, unknown>,
      {
        get(target, name: string) {
          if (name in target) {
            return async (...args: unknown[]) => {
              outside.calls.push(`api.stripe.com ${name}`);
              return (target[name] as (...a: unknown[]) => unknown)(...args);
            };
          }
          return async () => {
            outside.unexpectedHosts.push(
              `api.stripe.com ${name} during ${outside.current}`,
            );
            throw new Error(`First-rule suite: no double for stripe ${name}`);
          };
        },
      },
    ),
  };
});
vi.mock("@sokosumi/masumi", async (load) => {
  const actual = await load<typeof import("@sokosumi/masumi")>();
  const { ok } = await import("neverthrow");
  return {
    ...actual,
    // The seller of a free Agent: a double that answers a fixed job id.
    createAgentClient: () => ({
      ...actual.createAgentClient(),
      fetchAgentInputSchema: async () => {
        outside.calls.push("agent.example.com /input_schema");
        return ok({
          input_data: [{ id: "topic", type: "string", name: "Topic" }],
        });
      },
      startFreeAgentJob: async () => {
        outside.calls.push("agent.example.com /start_job");
        outside.sellerJobs += 1;
        return ok({ id: `seller-job-${outside.sellerJobs}` });
      },
    }),
  };
});

const TODAY_URL = process.env.FIRST_RULE_TODAY_DATABASE_URL;
// Read once: each state stubs `DATABASE_URL` with its own copy.
const OWN_TEMPLATE =
  process.env.POSTGRES_TEST_TEMPLATE_URL ?? process.env.DATABASE_URL;
const ORIGIN = "https://app.sokosumi.com";
const BASE = "https://example.com";
const MINIMUM_BUILD = 100;

/** Fields that hold a timestamp. A seeded one keeps its value; one the run generated is compared by its offset from the state's start. */
const TIMESTAMP_FIELDS = new Set([
  "createdAt",
  "updatedAt",
  "expiresAt",
  "lastRequest",
  "lastUsedAt",
  "readAt",
  "timestamp",
  "consumedAt",
  "starredAt",
  "resolvedAt",
  "lastSeenAt",
  "since",
  "archivedAt",
  "hiddenAt",
  "statusSince",
  "generatedAt",
]);
/** Fields that hold a secret Core generated; compared by length (and a key's prefix). */
const SECRET_FIELDS = new Set(["token", "key", "start"]);
const ISO_TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$/;
const HOUR = 3_600_000;
/** What the world seeds: these timestamps are compared as they are. */
const SEEDED_TIMES = new Set([
  CLOCK.getTime(),
  CLOCK.getTime() - 60_000,
  Date.parse("2099-01-01T00:00:00.000Z"),
]);
/**
 * A timestamp the run generated lies after the state's start (`now()`, `now + 7d`, up to 400 days ahead). Anything earlier
 * is stored data (a migrated row, the seeded world, an example in the OpenAPI document) and keeps its value; the
 * template is one database, so it is the same in every state. `since` is computed from the clock: now minus a lookback.
 */
const GENERATED_WINDOW = 400 * 24 * HOUR;
const CLOCK_RELATIVE_FIELDS = new Set(["since"]);
const LOOKBACK = 60 * 24 * HOUR;
/** A uuid the run generated: the world's own ids start with `WORLD.idPrefix`. */
const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g;
/** Better Auth names its cookies by environment; a production state's name is the other states' name. */
const PRODUCTION_COOKIE_NAME = [
  "__Secure-sokosumi.",
  "__Secure-sokosumi-localhost-mainnet.",
];

interface Answer {
  status: number;
  headers: [string, string][];
  body: unknown;
}

/** The body as received, for a journey step that reads an id from it. */
const rawBodies = new WeakMap<Answer, unknown>();
/** The response headers as received. */
const rawHeaders = new WeakMap<Answer, Headers>();
/** The path each answer was asked for. */
const sentPaths = new WeakMap<Answer, string>();
/** Answers whose server log names Prisma's P2021: a table the client's schema does not have. */
const missingTableAnswers = new WeakSet<Answer>();

/**
 * The replacements for one answer of one state, and only for what the run
 * generated:
 * - a timestamp in a timestamp field that lies near the state's start, as its
 *   offset in hours; a seeded timestamp keeps its value;
 * - a generated secret (`token`, `key`, `start`) as its length, a key with its
 *   `soko_<network>_` prefix; a value the world seeded keeps its value;
 * - a generated uuid as its first position in this answer, so two references
 *   to one id stay equal and to two ids stay different.
 */
function makeNormalizer(
  runStart: number,
  production: boolean,
  generatedSince: number,
) {
  const ids = new Map<string, number>();
  const seeded = new Set<string>(
    [...Object.values(WORLD), ...Object.values(CREDENTIALS)].map(String),
  );
  const id = (text: string) =>
    text.replace(UUID, (found) => {
      if (found.startsWith(WORLD.idPrefix)) return found;
      if (!ids.has(found)) ids.set(found, ids.size + 1);
      return `<runtime-id ${ids.get(found)}>`;
    });
  const timestamp = (value: string, field: string) => {
    const time = Date.parse(value);
    const offset = time - runStart;
    const earliest = CLOCK_RELATIVE_FIELDS.has(field)
      ? runStart - LOOKBACK
      : generatedSince;
    if (
      !ISO_TIMESTAMP.test(value) ||
      SEEDED_TIMES.has(time) ||
      time < earliest ||
      offset > GENERATED_WINDOW
    ) {
      return value;
    }
    return `<${field} ${offset >= 0 ? "+" : ""}${Math.round(offset / HOUR)}h>`;
  };
  const secret = (value: string, field: string) => {
    if (seeded.has(value)) return value;
    const prefix = /^soko_[a-z]+_/.exec(value)?.[0] ?? "";
    return `<${field} ${prefix}${value.length - prefix.length}>`;
  };
  function normalize(value: unknown, field?: string): unknown {
    if (typeof value === "string") {
      if (field !== undefined && TIMESTAMP_FIELDS.has(field)) {
        return id(timestamp(value, field));
      }
      if (field !== undefined && SECRET_FIELDS.has(field)) {
        return id(secret(value, field));
      }
      return id(value);
    }
    if (Array.isArray(value)) return value.map((item) => normalize(item));
    if (value && typeof value === "object") {
      return Object.fromEntries(
        Object.entries(value).map(([k, v]) => [k, normalize(v, k)]),
      );
    }
    return value;
  }
  /** A text answer (the CSV export): its timestamps are compared like the body's. */
  function text(value: string) {
    return id(value).replace(
      /\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z/g,
      (found) => timestamp(found, "timestamp"),
    );
  }
  /** Name and value of every header; a cookie keeps its name and attributes, a download its name without the date. */
  function header(name: string, value: string): [string, string] {
    if (name === "set-cookie") {
      const [pair = "", ...attributes] = value.split(";");
      let [cookie = ""] = pair.split("=", 1);
      if (production) {
        cookie = cookie.replace(
          PRODUCTION_COOKIE_NAME[0] as string,
          PRODUCTION_COOKIE_NAME[1] as string,
        );
      }
      return [name, [`${cookie}=<value>`, ...attributes].join(";")];
    }
    if (name === "content-disposition") {
      return [name, id(value.replace(/\d{4}-\d{2}-\d{2}/g, "<date>"))];
    }
    return [name, id(value)];
  }
  return { normalize, header, text };
}

describe("first-rule timestamp normalization", () => {
  const firstStart = Date.parse("2026-12-01T10:00:00.000Z");
  const stateStarts = [0, 20_000, 40_000, 60_000].map(
    (elapsed) => firstStart + elapsed,
  );

  it("keeps a recently migrated timestamp literal in every state", () => {
    const stored = "2026-12-01T09:59:30.000Z";
    const answers = stateStarts.map((start) => {
      const normalizer = makeNormalizer(start, false, firstStart);
      return {
        body: normalizer.normalize({ createdAt: stored }),
        text: normalizer.text(stored),
      };
    });
    expect(answers).toEqual(
      Array(4).fill({ body: { createdAt: stored }, text: stored }),
    );
  });

  it("normalizes a row created during each state", () => {
    const answers = stateStarts.map((start) => {
      const normalizer = makeNormalizer(start, false, firstStart);
      const createdAt = new Date(start + 5_000).toISOString();
      return {
        body: normalizer.normalize({ createdAt }),
        text: normalizer.text(createdAt),
      };
    });
    expect(answers).toEqual(
      Array(4).fill({
        body: { createdAt: "<createdAt +0h>" },
        text: "<timestamp +0h>",
      }),
    );
  });

  it("includes the shared boundary and preserves the instant before it", () => {
    const normalizer = makeNormalizer(firstStart, false, firstStart);
    expect(
      normalizer.normalize({
        createdAt: "2026-12-01T10:00:00.000Z",
        updatedAt: "2026-12-01T09:59:59.999Z",
      }),
    ).toEqual({
      createdAt: "<createdAt +0h>",
      updatedAt: "2026-12-01T09:59:59.999Z",
    });
  });

  it("keeps clock-relative lookbacks relative to each state's clock", () => {
    for (const start of stateStarts) {
      const normalizer = makeNormalizer(start, false, firstStart);
      expect(
        normalizer.normalize({
          since: new Date(start - LOOKBACK).toISOString(),
          createdAt: CLOCK.toISOString(),
        }),
      ).toEqual({ since: "<since -1440h>", createdAt: CLOCK.toISOString() });
    }
  });
});

/** Parameter names the registry uses, and the world's value for each. */
const PARAMETERS: Record<string, string> = {
  token: WORLD.shareToken,
  userId: WORLD.user,
  organizationId: WORLD.organization,
  workspaceId: WORLD.personalWorkspace,
  projectId: WORLD.project,
  taskId: WORLD.task,
  jobId: WORLD.job,
  coworkerId: WORLD.coworker,
  provider: "github",
  capability: "tasks",
  emoji: "thumbsup",
  name: "first-rule",
  slug: WORLD.organizationSlug,
  publicSlug: "first-rule",
  issueSlug: "first-rule",
};
const GENERIC_ID = "f1250000-0000-4000-8000-0000000000ff";
const NAMED_AS_GENERIC = [
  "accessId",
  "accountId",
  "accountPostId",
  "adConnectionId",
  "assetId",
  "batchId",
  "campaignId",
  "caseId",
  "channelId",
  "claimId",
  "companyId",
  "competitorId",
  "connectionId",
  "consentId",
  "contactId",
  "couponId",
  "decisionId",
  "eveSessionId",
  "fileId",
  "grantId",
  "interactionId",
  "invitationId",
  "inviteId",
  "issueId",
  "itemId",
  "keyId",
  "linkId",
  "listId",
  "memberId",
  "mentionId",
  "messageId",
  "noticeId",
  "occurrenceId",
  "parentMessageId",
  "postId",
  "questionId",
  "resourceId",
  "roomId",
  "runId",
  "scheduleId",
  "scopeId",
  "serverId",
  "sessionId",
  "skillId",
  "sokoBotId",
  "sourceId",
  "strategyId",
  "subscriberId",
  "suggestionId",
  "turnId",
];
for (const name of NAMED_AS_GENERIC) PARAMETERS[name] = GENERIC_ID;

/** The world's id for `:id`, by the resource a path starts with. */
const ID_BY_ROOT: Record<string, string> = {
  agents: WORLD.freeAgent,
  jobs: WORLD.job,
  tasks: WORLD.task,
  organizations: WORLD.organization,
  users: "me",
  workspaces: WORLD.personalWorkspace,
  projects: WORLD.project,
  coworkers: WORLD.coworker,
  notifications: WORLD.notification,
};

function fill(path: string, unknown: Set<string>): string {
  const root = path.split("/")[1] ?? "";
  return path.replace(/:([A-Za-z0-9_]+)/g, (_m, name: string) => {
    if (name === "id") return ID_BY_ROOT[root] ?? GENERIC_ID;
    const value = PARAMETERS[name];
    if (value === undefined) {
      // The sweep goes on with a stand-in; completeness 1 fails the test.
      unknown.add(`:${name} in ${path}`);
      return GENERIC_ID;
    }
    return value;
  });
}

interface Credential {
  /** The row of the decision table. */
  row: number;
  name: string;
}
const CREDENTIAL_LIST: Credential[] = [
  { row: 1, name: "none" },
  { row: 2, name: "session" },
  { row: 3, name: "key-without-prefix" },
  { row: 4, name: "key-with-prefix" },
  { row: 5, name: "first-party-oauth" },
  { row: 6, name: "mcp" },
  { row: 7, name: "coworker" },
  { row: 8, name: "cli-user" },
  { row: 8, name: "cli-coworker" },
  { row: 9, name: "apple" },
];

interface StateSpec {
  name: string;
  layout: "today" | "split";
  preprodOn: boolean;
  /** Production, with Preprod's Masumi variables missing. */
  production?: boolean;
}

interface StateRun {
  spec: StateSpec;
  answers: Map<string, Answer>;
  /** Journey steps in order, `credential step`. */
  journey: string[];
  operations: string[];
  /** Registry entries the sweep leaves out: every method or every path. */
  skipped: string[];
  /** Path parameters of the registry that the suite has no value for. */
  unknownParameters: Set<string>;
  /** `credential` -> status of its `GET /v1/users/me` (the Coworker's own read). */
  proof: Record<string, number>;
  rows: Record<string, number>;
  preprodRows: Record<string, number>;
  sharedPreprodRows: Record<string, number>;
  requests: number;
  unexpectedHosts: string[];
  calls: string[];
  statusHistogram: Record<string, number>;
  /** The admin's `GET /v1/users/me/workspaces` body, replaced fields applied. */
  adminWorkspaces: unknown;
  exportNetworks: (string | null)[];
  /** What Core made of the environment: Preprod on, and keys and headers interpreted. */
  switches: { preprodOn: boolean; routingEnabled: boolean };
  keyPrefixes: (string | null)[];
  mintedKeyStatuses: number[];
  transactionExportNetwork: string | null;
}

async function drain() {
  while (outside.background.length > 0) {
    await Promise.allSettled(outside.background.splice(0));
  }
}

async function closePools() {
  for (const pool of outside.pools.splice(0)) {
    await pool.end().catch(() => undefined);
  }
  delete (globalThis as { coreDatabase?: unknown }).coreDatabase;
}

async function loadState(spec: StateSpec, databaseUrl: string) {
  await closePools();
  vi.resetModules();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  outside.sellerJobs = 0;
  const names =
    spec.layout === "today"
      ? (["public", "public", "public"] as const)
      : (["shared", "mainnet", "preprod"] as const);
  vi.stubEnv("DATABASE_URL", databaseUrl);
  vi.stubEnv("DATABASE_URL_UNPOOLED", databaseUrl);
  vi.stubEnv("DATABASE_SCHEMA_SHARED", names[0]);
  vi.stubEnv("DATABASE_SCHEMA_MAINNET", names[1]);
  vi.stubEnv("DATABASE_SCHEMA_PREPROD", names[2]);
  vi.stubEnv("NETWORK", "Mainnet");
  vi.stubEnv("NETWORK_PREPROD_ENABLED", spec.preprodOn ? "true" : "false");
  vi.stubEnv("MACOS_MINIMUM_BUILD", String(MINIMUM_BUILD));
  if (spec.production) {
    vi.stubEnv("VERCEL_ENV", "production");
    // A deployed Core refuses the in-memory runtime.
    vi.stubEnv("SOKO_BOT_RUNTIME_ADAPTER", "in-process");
    for (const name of [
      "PREPROD_PAYMENT_API_URL",
      "PREPROD_PAYMENT_API_KEY",
      "PREPROD_REGISTRY_API_URL",
      "PREPROD_REGISTRY_API_KEY",
    ]) {
      vi.stubEnv(name, "");
    }
  }

  const { Hono } = await import("hono");
  const { errorHandler } = await import("@/helpers/error-handler");
  const { default: apiV1 } = await import("@/routes/v1/index");
  const { default: authRouter } = await import("@/routes/auth/index");
  const { preAuthenticatedRequests } = await import("@/middleware/auth");
  const { maintenanceMiddleware } = await import("@/middleware/maintenance");
  const { appleClientMinimumBuildMiddleware } = await import(
    "@/middleware/apple-client-minimum-build"
  );
  const app = new Hono();
  // The entry middleware of `src/index.ts` that answers before a route does,
  // in its order: a change to either changes what a Mainnet client is told.
  app.use(maintenanceMiddleware());
  app.use("/v1/*", appleClientMinimumBuildMiddleware());
  app.onError(errorHandler);
  app.route("/auth", authRouter);
  app.route("/v1", apiV1);
  return { app, apiV1, preAuthenticatedRequests };
}

/**
 * Nothing leaves the process but PostgreSQL on this machine: any other
 * connection is recorded as a host without a double, and refused.
 */
function refuseOutsideSockets() {
  const connect = net.Socket.prototype.connect;
  vi.spyOn(net.Socket.prototype, "connect").mockImplementation(function (
    this: net.Socket,
    ...args: unknown[]
  ) {
    const first = args[0] as { host?: string; path?: string } | number | string;
    const host =
      typeof first === "object" && first !== null
        ? (first.host ?? first.path ?? "localhost")
        : String(args[1] ?? "localhost");
    if (typeof first === "object" && first?.path) {
      return (connect as (...a: unknown[]) => net.Socket).apply(this, args);
    }
    if (!["127.0.0.1", "localhost", "::1"].includes(host)) {
      outside.unexpectedHosts.push(`socket ${host} during ${outside.current}`);
      throw new Error(`First-rule suite: no double for ${host}`);
    }
    return (connect as (...a: unknown[]) => net.Socket).apply(this, args);
  } as typeof net.Socket.prototype.connect);
}

/** The doubles of every host a request may reach; a host without one fails the test. */
function installOutside() {
  const masumi = stubMasumiSyncHttp();
  const masumiFetch = globalThis.fetch;
  vi.stubGlobal(
    "fetch",
    async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
      const url = new URL(input instanceof Request ? input.url : String(input));
      outside.calls.push(`${url.host} ${url.pathname}`);
      if (url.host === "challenges.cloudflare.com") {
        const { AUTH_CAPTCHA_ACTION } = await import("@sokosumi/utils");
        return Response.json({ success: true, action: AUTH_CAPTCHA_ACTION });
      }
      if (url.host === "example.com" || url.host === "preprod.example.com") {
        return masumiFetch(input, init);
      }
      if (url.host === "www.skills.sh") {
        return new Response("<html></html>", {
          headers: { "content-type": "text/html" },
        });
      }
      if (url.host === "sandbox-api.polar.sh") {
        return Response.json({
          items: [],
          pagination: { total_count: 0, max_page: 1 },
        });
      }
      outside.unexpectedHosts.push(`${url.host} ${url.pathname}`);
      return new Response("no double for this host", { status: 599 });
    },
  );
  return masumi;
}

function jsonOrText(
  text: string,
  normalizer: ReturnType<typeof makeNormalizer>,
): unknown {
  try {
    return normalizer.normalize(JSON.parse(text));
  } catch {
    return normalizer.text(text);
  }
}

async function countRows(url: string, schemas: string[]) {
  const client = new Client({ connectionString: url });
  await client.connect();
  try {
    const counts: Record<string, number> = {};
    const { rows } = await client.query<{ s: string; t: string }>(
      `SELECT schemaname AS s, tablename AS t FROM pg_tables
       WHERE schemaname = ANY($1) ORDER BY 1, 2`,
      [schemas],
    );
    for (const { s, t } of rows) {
      const { rows: counted } = await client.query<{ n: string }>(
        `SELECT count(*) AS n FROM "${s}"."${t}"`,
      );
      counts[`${schemas.length === 1 ? "" : ""}${t}`] = Number(counted[0]?.n);
    }
    return counts;
  } finally {
    await client.end();
  }
}

async function sharedPreprodRows(url: string, schema: string) {
  const client = new Client({ connectionString: url });
  await client.connect();
  try {
    const { rows } = await client.query<{ t: string }>(
      `SELECT table_name AS t FROM information_schema.columns
       WHERE table_schema = $1 AND column_name = 'network'`,
      [schema],
    );
    const counts: Record<string, number> = {};
    for (const { t } of rows) {
      const { rows: counted } = await client.query<{ n: string }>(
        `SELECT count(*) AS n FROM "${schema}"."${t}" WHERE network = 'preprod'`,
      );
      counts[t] = Number(counted[0]?.n);
    }
    return counts;
  } finally {
    await client.end();
  }
}

async function runState(
  spec: StateSpec,
  template: string,
  generatedSince: number,
): Promise<StateRun> {
  const copy = await copyPostgresTestDatabase(template, "first_rule_test");
  outside.unexpectedHosts.length = 0;
  outside.calls.length = 0;
  const run: StateRun = {
    spec,
    answers: new Map(),
    journey: [],
    operations: [],
    skipped: [],
    unknownParameters: new Set(),
    proof: {},
    rows: {},
    preprodRows: {},
    sharedPreprodRows: {},
    requests: 0,
    unexpectedHosts: [],
    calls: [],
    statusHistogram: {},
    adminWorkspaces: null,
    exportNetworks: [],
    switches: { preprodOn: false, routingEnabled: false },
    keyPrefixes: [],
    mintedKeyStatuses: [],
    transactionExportNetwork: null,
  };
  // Taken before the world is seeded: a timestamp the run generates lies after it.
  const runStart = Date.now();
  try {
    const { app, apiV1, preAuthenticatedRequests } = await loadState(
      spec,
      copy.url,
    );
    // biome-ignore lint/plugin/no-dynamic-import-in-try: The finally block cleans up the test fixture even when the import fails.
    const network = await import("@/lib/network");
    run.switches = {
      preprodOn: network.isPreprodOn(),
      routingEnabled: network.isNetworkRoutingEnabled(),
    };
    refuseOutsideSockets();
    const masumi = installOutside();
    void masumi;
    // biome-ignore lint/plugin/no-dynamic-import-in-try: The finally block cleans up the test fixture even when the import fails.
    const { seedFirstRuleWorld } = await import(
      "@/test-fixtures/first-rule-world"
    );
    const seeded = await seedFirstRuleWorld();

    // The session credential: a real sign-in through /auth.
    const signIn = async (email: string) => {
      const response = await app.request(`${BASE}/auth/sign-in/email`, {
        method: "POST",
        headers: {
          origin: BASE,
          "content-type": "application/json",
          // biome-ignore lint/plugin/no-dynamic-import-in-try: The finally block cleans up the test fixture even when the import fails.
          [(await import("@sokosumi/utils")).AUTH_CAPTCHA_HEADER]:
            "first-rule-turnstile",
        },
        body: JSON.stringify({ email, password: WORLD.password }),
      });
      if (response.status !== 200) {
        throw new Error(`Sign-in answered ${response.status}`);
      }
      const cookie = response.headers
        .getSetCookie()
        .map((header) => header.split(";", 1)[0] ?? "")
        .findLast((pair) => /session_token=.+/.test(pair));
      if (!cookie) throw new Error("No session cookie");
      return cookie;
    };
    const cookie = await signIn(WORLD.userEmail);
    const adminCookie = await signIn(WORLD.adminEmail);

    const headersFor = (credential: Credential): Record<string, string> => {
      switch (credential.name) {
        case "none":
          return { origin: ORIGIN };
        case "session":
          return { origin: BASE, cookie };
        case "key-without-prefix":
          return { authorization: `Bearer ${CREDENTIALS.keyWithoutPrefix}` };
        case "key-with-prefix":
          return {
            authorization: `Bearer ${CREDENTIALS.keyWithMainnetPrefix}`,
          };
        case "first-party-oauth":
          return { authorization: `Bearer ${seeded.oauthToken}` };
        case "mcp":
          return {};
        case "coworker":
          return { authorization: `Bearer ${CREDENTIALS.coworkerKey}` };
        // The headers the installed CLI sends today (`apps/cli/src/api/http-client.ts`).
        case "cli-user":
          return {
            accept: "application/json",
            "x-organization-slug": WORLD.organizationSlug,
            authorization: `Bearer ${CREDENTIALS.keyWithoutPrefix}`,
          };
        case "cli-coworker":
          return {
            accept: "application/json",
            "x-context-user-id": WORLD.user,
            authorization: `Bearer ${CREDENTIALS.coworkerKey}`,
          };
        case "apple":
          return {
            authorization: `Bearer ${seeded.oauthToken}`,
            "x-sokosumi-client": `macos/${MINIMUM_BUILD}`,
          };
        default:
          throw new Error(`Unknown credential ${credential.name}`);
      }
    };

    async function send(
      credential: Credential | { row: number; name: string },
      method: string,
      path: string,
      options: {
        body?: unknown;
        headers?: Record<string, string>;
        raw?: boolean;
      } = {},
    ): Promise<Answer> {
      const headers: Record<string, string> = {
        ...headersFor(credential as Credential),
        ...options.headers,
      };
      // A write names its media type, as every client does; the sweep sends no body.
      if (
        options.body !== undefined ||
        !["GET", "HEAD", "OPTIONS"].includes(method)
      ) {
        headers["content-type"] = "application/json";
      }
      const request = new Request(`${BASE}${path}`, {
        method,
        headers,
        body:
          options.body === undefined ? undefined : JSON.stringify(options.body),
      });
      if (credential.name === "mcp") {
        preAuthenticatedRequests.set(request, {
          isAuthenticated: true,
          authContext: {
            actor: "user",
            userId: WORLD.user,
            organizationId: null,
            role: "user",
            authenticationMethod: "oauth",
          },
        });
      }
      outside.current = `${credential.name} ${method} ${path}`;
      const loggedBefore = coreLogEvents().length;
      const response = await app.fetch(request);
      const text = await response.text();
      await drain();
      run.requests += 1;
      run.statusHistogram[response.status] =
        (run.statusHistogram[response.status] ?? 0) + 1;
      // One normalizer per answer: a generated id is numbered by its first position in it.
      const normalizer = makeNormalizer(
        runStart,
        spec.production === true,
        generatedSince,
      );
      const answer: Answer = {
        status: response.status,
        headers: [...response.headers.entries()]
          .map(([name, value]) => normalizer.header(name, value))
          .sort((a, b) => a[0].localeCompare(b[0]) || a[1].localeCompare(b[1])),
        // OpenAPI examples are fixed data, including dates in the future.
        body:
          method === "GET" && path === "/v1/openapi.json"
            ? JSON.parse(text)
            : jsonOrText(text, normalizer),
      };
      rawHeaders.set(answer, response.headers);
      sentPaths.set(answer, path);
      if (
        response.status === 500 &&
        coreLogEvents()
          .slice(loggedBefore)
          .some(
            (event) =>
              (event as { failure?: { code?: string } }).failure?.code ===
              "P2021",
          )
      ) {
        missingTableAnswers.add(answer);
      }
      try {
        rawBodies.set(answer, JSON.parse(text));
      } catch {
        // A text answer has no ids to read.
      }
      return answer;
    }

    // Completeness 3: every credential authenticates in this state.
    for (const credential of CREDENTIAL_LIST.filter((c) => c.row > 1)) {
      const path =
        credential.name === "coworker" || credential.name === "cli-coworker"
          ? "/v1/coworkers/me"
          : "/v1/users/me";
      run.proof[credential.name] = (await send(credential, "GET", path)).status;
    }

    // The gate of a shipped Apple build: one below the minimum build is told to update.
    run.answers.set(
      "apple-below-minimum GET /v1/users/me",
      await send(
        CREDENTIAL_LIST.find((c) => c.name === "apple") as Credential,
        "GET",
        "/v1/users/me",
        { headers: { "x-sokosumi-client": `macos/${MINIMUM_BUILD - 1}` } },
      ),
    );

    // Journeys, each in the same order in every state, with rows 2, 3 and 5.
    const journeyCredentials = CREDENTIAL_LIST.filter((c) =>
      ["session", "key-without-prefix", "first-party-oauth"].includes(c.name),
    );
    const step = async (
      credential: Credential,
      label: string,
      method: string,
      path: string,
      options?: Parameters<typeof send>[3],
    ) => {
      const answer = await send(credential, method, path, options);
      const key = `${credential.name} journey ${label}`;
      run.answers.set(key, answer);
      run.journey.push(key);
      return answer;
    };
    for (const credential of journeyCredentials) {
      // 1. Sign-in state.
      await step(credential, "1 get-session", "GET", "/auth/get-session");
      await step(credential, "1 users/me", "GET", "/v1/users/me");
      await step(credential, "1 workspaces", "GET", "/v1/users/me/workspaces");
      // 2. Catalog.
      await step(credential, "2 agents", "GET", "/v1/agents");
      await step(credential, "2 agent", "GET", `/v1/agents/${WORLD.freeAgent}`);
      await step(credential, "2 categories", "GET", "/v1/categories");
      // 3. A free Job.
      const hired = await step(
        credential,
        "3 hire",
        "POST",
        `/v1/agents/${WORLD.freeAgent}/jobs`,
        {
          body: {
            inputSchema: {
              input_data: [{ id: "topic", type: "string", name: "Topic" }],
            },
            inputData: { topic: "first rule" },
            name: "First rule hire",
          },
        },
      );
      const hiredId = (
        rawBodies.get(hired) as { data?: { id?: string } } | undefined
      )?.data?.id;
      if (hiredId) {
        await step(credential, "3 read", "GET", `/v1/jobs/${hiredId}`);
        await step(credential, "3 list", "GET", "/v1/jobs");
        await step(credential, "3 rename", "PATCH", `/v1/jobs/${hiredId}`, {
          body: { name: "First rule renamed" },
        });
      }
      // 4. Credits.
      await step(credential, "4 credits", "GET", "/v1/users/me/credits");
      await step(credential, "4 transactions", "GET", "/v1/transactions");
      const exported = await step(
        credential,
        "4 export",
        "GET",
        "/v1/transactions/export",
      );
      run.exportNetworks.push(
        rawHeaders.get(exported)?.get("x-sokosumi-network") ?? null,
      );
      // 5. A Task: create, an event with a charge (the Coworker's key), its events.
      const created = await step(credential, "5 create", "POST", "/v1/tasks", {
        body: {
          name: "First rule journey task",
          assigneeId: WORLD.coworker,
          status: "READY",
        },
      });
      const taskId = (
        rawBodies.get(created) as { data?: { id?: string } } | undefined
      )?.data?.id;
      if (taskId) {
        await step(
          { row: 7, name: "coworker" },
          `5 charge for ${credential.name}`,
          "POST",
          `/v1/tasks/${taskId}/events`,
          {
            // No context headers: the Coworker acts as the assignee, so the
            // event is its own charge.
            body: { comment: "First rule charge", credits: 3 },
          },
        );
        await step(credential, "5 events", "GET", `/v1/tasks/${taskId}/events`);
        await step(credential, "5 history", "GET", "/v1/history");
        await step(
          credential,
          "5 history search",
          "GET",
          "/v1/history?q=First%20rule",
        );
        await step(
          credential,
          "5 history workspace",
          "GET",
          "/v1/history?scope=workspace",
        );
        await step(
          credential,
          "5 history status completed",
          "GET",
          "/v1/history?status=completed",
        );
        await step(
          credential,
          "5 history status failed",
          "GET",
          "/v1/history?status=failed",
        );
        await step(
          credential,
          "5 history status failed or completed",
          "GET",
          "/v1/history?status=failed,completed",
        );
      }
      // 6. A new API key through /auth/api-key/create without `network`.
      const minted = await step(
        credential,
        "6 create key",
        "POST",
        "/auth/api-key/create",
        { body: { name: "First rule journey key" } },
      );
      const mintedKey = rawBodies.get(minted) as
        | { key?: string; prefix?: string | null }
        | undefined;
      if (mintedKey?.key) {
        run.keyPrefixes.push(mintedKey.prefix ?? null);
        const own = await send(
          { row: 3, name: "key-without-prefix" },
          "GET",
          "/v1/users/me",
          { headers: { authorization: `Bearer ${mintedKey.key}` } },
        );
        run.mintedKeyStatuses.push(own.status);
      }
      // 7. Notifications.
      await step(credential, "7 notifications", "GET", "/v1/notifications");
      await step(credential, "7 counts", "GET", "/v1/notifications/counts");
      // 9. Billing reads.
      await step(credential, "9 products", "GET", "/v1/products/credits");
      await step(
        credential,
        "9 subscription",
        "GET",
        "/v1/products/subscription",
      );
    }
    // 8. A public Job share by token, without a credential.
    await step(
      CREDENTIAL_LIST[0] as Credential,
      "8 share",
      "GET",
      `/v1/share/${WORLD.shareToken}`,
    );

    // The registry sweep: every operation, once per credential, no body.
    const operations = new Map<string, { method: string; path: string }>();
    for (const route of apiV1.routes) {
      if (route.method === "ALL" || route.path.includes("*")) {
        run.skipped.push(`${route.method} ${route.path}`);
        continue;
      }
      operations.set(`${route.method} ${route.path}`, {
        method: route.method,
        path: route.path,
      });
    }
    run.operations = [...operations.keys()].sort();
    const ordered = [...operations.values()].sort(
      (a, b) =>
        Number(a.method !== "GET") - Number(b.method !== "GET") ||
        a.path.localeCompare(b.path) ||
        a.method.localeCompare(b.method),
    );
    for (const credential of CREDENTIAL_LIST) {
      for (const operation of ordered) {
        const path = `/v1${fill(operation.path, run.unknownParameters)}`;
        const key = `${credential.name} ${operation.method} ${operation.path}`;
        run.answers.set(key, await send(credential, operation.method, path));
      }
    }
    // The preflight of the public routes, from the Web's origin.
    for (const operation of ordered) {
      const path = `/v1${fill(operation.path, run.unknownParameters)}`;
      run.answers.set(
        `preflight ${operation.method} ${operation.path}`,
        await send(CREDENTIAL_LIST[0] as Credential, "OPTIONS", path, {
          headers: {
            origin: ORIGIN,
            "access-control-request-method": operation.method,
          },
        }),
      );
    }

    // The admin is not the same person: one pinned field.
    run.adminWorkspaces = (
      await send(
        { row: 2, name: "session" },
        "GET",
        "/v1/users/me/workspaces",
        { headers: { cookie: adminCookie } },
      )
    ).body;

    // What the state logged is in its answers; the failures a test would
    // report for undeclared log lines are not this suite's subject.
    takeCoreLogFailures();
    run.unexpectedHosts = [...outside.unexpectedHosts];
    run.calls = [...outside.calls];
    await closePools();
    const schemas =
      spec.layout === "today" ? ["public"] : ["public", "shared", "mainnet"];
    run.rows = await countRows(copy.url, schemas);
    if (spec.layout === "split") {
      run.preprodRows = await countRows(copy.url, ["preprod"]);
      run.sharedPreprodRows = await sharedPreprodRows(copy.url, "shared");
    }
  } finally {
    vi.restoreAllMocks();
    await closePools();
    await copy.drop();
  }
  return run;
}

const runs = new Map<string, StateRun>();

function states(): StateSpec[] {
  return onSplitLayout
    ? [
        { name: "A", layout: "today", preprodOn: false },
        { name: "B", layout: "split", preprodOn: false },
        { name: "C", layout: "split", preprodOn: true },
        // Production with the switch on and Preprod's Masumi variables
        // missing: Core keeps interpreting headers and key prefixes while
        // Preprod is off (`isNetworkRoutingEnabled`).
        { name: "D", layout: "split", preprodOn: true, production: true },
      ]
    : [
        { name: "A", layout: "today", preprodOn: false },
        { name: "A again", layout: "today", preprodOn: false },
      ];
}

function templateFor(spec: StateSpec): string {
  if (!OWN_TEMPLATE) throw new Error("The first-rule suite needs PostgreSQL");
  if (!onSplitLayout || spec.layout !== "today") return OWN_TEMPLATE;
  if (!TODAY_URL) {
    throw new Error(
      "FIRST_RULE_TODAY_DATABASE_URL is not set: the first-rule suite needs the migrated database that was copied before the split",
    );
  }
  return TODAY_URL;
}

/** The first path at which two values differ, or null. */
function firstDifference(a: unknown, b: unknown, path = ""): string | null {
  if (JSON.stringify(a) === JSON.stringify(b)) return null;
  if (
    a &&
    b &&
    typeof a === "object" &&
    typeof b === "object" &&
    Array.isArray(a) === Array.isArray(b)
  ) {
    for (const key of new Set([...Object.keys(a), ...Object.keys(b)])) {
      const found = firstDifference(
        (a as Record<string, unknown>)[key],
        (b as Record<string, unknown>)[key],
        `${path}.${key}`,
      );
      if (found) return found;
    }
  }
  return path || "(root)";
}

/**
 * Every request whose answer in `other` is not its answer in `base`: the
 * request, the first differing field, and the answers of every state.
 */
function answersThatDiffer(base: StateRun, other: StateRun) {
  const found: {
    request: string;
    field: string;
    answers: Record<string, string>;
  }[] = [];
  for (const key of new Set([
    ...base.answers.keys(),
    ...other.answers.keys(),
  ])) {
    const field = firstDifference(
      base.answers.get(key),
      other.answers.get(key),
    );
    if (!field) continue;
    found.push({
      request: key,
      field,
      answers: Object.fromEntries(
        [...runs.values()].map((state) => [
          state.spec.name,
          JSON.stringify(state.answers.get(key) ?? null).slice(0, 700),
        ]),
      ),
    });
  }
  return found;
}

/**
 * Differences between today's layout and the split one that are known and
 * measured on 2026-12-01 (each reads the Network table `Job` through the
 * shared client). Each is asserted exactly, request by request, and fails when
 * it is gone or is any other difference. The pull request that fixes one
 * removes it here.
 */
interface KnownDifference {
  family: string;
  /** The ticket that owns the fix. */
  owner: string;
  since: string;
  /** Every request that differs, in full: no other request of the family may, and each must. */
  requests: string[];
}
const ALL_CREDENTIALS = CREDENTIAL_LIST.map((c) => c.name);
const withJobAccess = [
  "session",
  "key-without-prefix",
  "key-with-prefix",
  "first-party-oauth",
  "mcp",
  "apple",
];
const sweep = (credentials: string[], operation: string) =>
  credentials.map((name) => `${name} ${operation}`);
const KNOWN_DIFFERENCES: KnownDifference[] = [
  {
    family: "public Job share read",
    owner: "33",
    since: "2026-12-01",
    requests: [
      ...sweep(ALL_CREDENTIALS, "GET /share/:token"),
      "none journey 8 share",
    ],
  },
  {
    family: "Job share delete",
    owner: "33",
    since: "2026-12-01",
    requests: [
      ...sweep([...withJobAccess, "cli-user"], "DELETE /jobs/:id/share"),
      // Downstream: the share stays on the Job the session's delete did not delete.
      ...sweep(
        withJobAccess.filter((name) => name !== "session"),
        "GET /jobs/:id",
      ),
    ],
  },
];

/**
 * The whole answer the split layout gives to a request of a known difference,
 * and nothing but that delta from state A's answer:
 * - a read or delete that reaches the missing table: 500, the error body, the
 *   CORS headers A set, and a log that names P2021;
 * - a Job read after the failed delete: A's answer with the share the state
 *   itself showed before the delete (its policy included).
 */
function expectedAnswer(
  family: string,
  request: string,
  base: Answer,
  other: StateRun,
): Answer {
  if (family === "Job share delete" && / GET \/jobs\/:id$/.test(request)) {
    const before = other.answers.get("session GET /jobs/:id")?.body as
      | { data?: { share?: unknown } }
      | undefined;
    const body = structuredClone(base.body) as { data: { share: unknown } };
    body.data.share = before?.data?.share ?? null;
    return { status: base.status, headers: base.headers, body };
  }
  const method = / (GET|DELETE) /.exec(request)?.[1] ?? "GET";
  return {
    status: 500,
    // The CORS middleware's headers are A's own; the rest of a success is gone.
    headers: [
      ...base.headers.filter(
        ([name]) => name.startsWith("access-control-") || name === "vary",
      ),
      ["content-type", "application/json"],
    ].sort(
      (a, b) =>
        (a[0] as string).localeCompare(b[0] as string) ||
        (a[1] as string).localeCompare(b[1] as string),
    ) as [string, string][],
    body: {
      error: "InternalServerError",
      message: "An unexpected error occurred",
      meta: {
        timestamp: "<timestamp +0h>",
        path: sentPaths.get(base) ?? "",
        method,
      },
    },
  };
}

/**
 * The differences of `other` from `base`:
 * - `unexplained`: a request that differs and is not a known one, or a known
 *   one that differs in anything but its recorded delta;
 * - `gone`: a known request that no longer differs.
 */
function explainDifferences(base: StateRun, other: StateRun) {
  const known = new Map<string, string>();
  for (const difference of KNOWN_DIFFERENCES) {
    for (const request of difference.requests) {
      known.set(request, difference.family);
    }
  }
  const unexplained: { request: string; field: string; answers: unknown }[] =
    [];
  const differing = new Map(
    answersThatDiffer(base, other).map((found) => [found.request, found]),
  );
  for (const found of differing.values()) {
    if (!known.has(found.request)) unexplained.push(found);
  }
  const gone: string[] = [];
  for (const [request, family] of known) {
    const baseAnswer = base.answers.get(request);
    const answered = other.answers.get(request);
    const found = differing.get(request);
    if (!found || !baseAnswer || !answered) {
      gone.push(`${family}: ${request}`);
      continue;
    }
    const expected = expectedAnswer(family, request, baseAnswer, other);
    const field = firstDifference(expected, answered);
    const logged =
      !/ (GET \/share\/:token|DELETE \/jobs\/:id\/share|GET \/history)$| journey (8 share|5 history)$/.test(
        request,
      ) || missingTableAnswers.has(answered);
    if (field || !logged) {
      unexplained.push({
        request,
        field: field ?? "(no P2021 in the log)",
        answers: found.answers,
      });
    }
  }
  return { unexplained, gone };
}

function rowsThatDiffer(base: StateRun, other: StateRun) {
  return [...new Set([...Object.keys(base.rows), ...Object.keys(other.rows)])]
    .filter((table) => base.rows[table] !== other.rows[table])
    .map((table) => ({
      table,
      [base.spec.name]: base.rows[table],
      [other.spec.name]: other.rows[table],
    }));
}

const HTTP_METHODS = ["get", "post", "put", "patch", "delete"];
const colonPath = (path: string) => path.replace(/\{([^}]+)\}/g, ":$1");

/** `METHOD /path` of every operation an installed CLI can send (a string `cli`). */
function cliOperations(): string[] {
  const dir = new URL("../../../agent-surface/", import.meta.url);
  const found: string[] = [];
  for (const file of readdirSync(dir)) {
    if (!file.endsWith(".json")) continue;
    const manifest = JSON.parse(readFileSync(new URL(file, dir), "utf8")) as {
      operations?: Record<string, { cli?: unknown }>;
    };
    for (const [key, entry] of Object.entries(manifest.operations ?? {})) {
      if (typeof entry.cli !== "string") continue;
      const [method, path] = key.split(" ");
      found.push(`${method} ${colonPath(path ?? "")}`);
    }
  }
  return found.sort();
}

/** `METHOD /path` of every operation a shipped Apple build is generated from. */
function appleOperations(): string[] {
  const spec = JSON.parse(
    readFileSync(
      new URL(
        "../../../../apple/Packages/CoreAPI/Sources/CoreAPI/openapi.json",
        import.meta.url,
      ),
      "utf8",
    ),
  ) as { paths: Record<string, Record<string, unknown>> };
  return Object.entries(spec.paths)
    .flatMap(([path, item]) =>
      Object.keys(item)
        .filter((method) => HTTP_METHODS.includes(method))
        .map((method) => `${method.toUpperCase()} ${colonPath(path)}`),
    )
    .sort();
}

function stateRun(name: string): StateRun {
  const found = runs.get(name);
  if (!found) throw new Error(`State ${name} did not run`);
  return found;
}

describe.runIf(process.env.RUN_DATABASE_INTEGRATION_TESTS === "true")(
  "the first rule: a client that sends no Network gets the same answers in every state",
  () => {
    beforeAll(async () => {
      // Templates already exist; their stored dates precede this boundary in every state.
      const generatedSince = Date.now();
      for (const spec of states()) {
        runs.set(
          spec.name,
          await runState(spec, templateFor(spec), generatedSince),
        );
      }
    }, 900_000);

    afterAll(async () => {
      await closePools();
    });

    it.runIf(onSplitLayout)(
      "fails, never skips, without the database copied before the split",
      () => {
        expect(TODAY_URL).toBeTruthy();
      },
    );

    it("runs every state in the environment it names", () => {
      const expected: Record<string, StateRun["switches"]> = {
        A: { preprodOn: false, routingEnabled: false },
        "A again": { preprodOn: false, routingEnabled: false },
        B: { preprodOn: false, routingEnabled: false },
        C: { preprodOn: true, routingEnabled: true },
        // Core's startup check switched Preprod off and kept the routing.
        D: { preprodOn: false, routingEnabled: true },
      };
      expect(
        Object.fromEntries([...runs].map(([name, r]) => [name, r.switches])),
      ).toEqual(
        Object.fromEntries(states().map(({ name }) => [name, expected[name]])),
      );
    });

    it("authenticates every credential of the decision table in every state (completeness 3)", () => {
      const proof = Object.fromEntries(
        CREDENTIAL_LIST.filter((c) => c.row > 1).map((c) => [c.name, 200]),
      );
      for (const state of runs.values()) {
        expect([state.spec.name, state.proof]).toEqual([
          state.spec.name,
          proof,
        ]);
      }
    });

    it("sweeps every registered operation with every credential (completeness 1)", () => {
      for (const state of runs.values()) {
        expect([...state.unknownParameters]).toEqual([]);
        const swept = [...state.answers.keys()].filter((key) =>
          CREDENTIAL_LIST.some(
            (c) => key.startsWith(`${c.name} `) && !key.includes(" journey "),
          ),
        );
        expect(swept).toHaveLength(
          state.operations.length * CREDENTIAL_LIST.length,
        );
        expect(
          [...state.answers.keys()].filter((key) =>
            key.startsWith("preflight "),
          ),
        ).toHaveLength(state.operations.length);
        process.stdout.write(
          `first-rule ${state.spec.name}: registry entries ${state.operations.length}, swept operations ${state.operations.length}, requests ${state.requests}\n`,
        );
      }
      const [first, ...rest] = [...runs.values()];
      for (const state of rest) {
        expect(state.operations).toEqual(first?.operations);
      }
      // What the sweep reaches: operations answered 2xx at least once, by credential.
      const reached = CREDENTIAL_LIST.map((credential) => {
        const answered = (operation: string) =>
          [...runs.values()].some((state) => {
            const status = state.answers.get(
              `${credential.name} ${operation}`,
            )?.status;
            return status !== undefined && status >= 200 && status < 300;
          });
        return `${credential.name} ${first?.operations.filter(answered).length}`;
      });
      process.stdout.write(
        `first-rule 2xx at least once: ${reached.join(", ")}; left out of the sweep: ${first?.skipped.length} wildcard or all-method entries\n`,
      );
    });

    it("finds every operation an installed CLI or a shipped Apple build can send in the sweep (completeness 2)", () => {
      const registry = new Set(stateRun("A").operations);
      for (const [client, operations] of [
        ["CLI", cliOperations()],
        ["Apple", appleOperations()],
      ] as const) {
        const missing = operations.filter((o) => !registry.has(o));
        process.stdout.write(
          `first-rule ${client}: ${operations.length} operations, ${operations.length - missing.length} swept, no longer served: ${JSON.stringify(missing)}\n`,
        );
        expect(operations.length).toBeGreaterThan(0);
        expect(operations.length - missing.length).toBeGreaterThan(0);
      }
    });

    it("reaches no host without a double", () => {
      for (const state of runs.values()) {
        expect([state.spec.name, state.unexpectedHosts]).toEqual([
          state.spec.name,
          [],
        ]);
      }
    });

    it("answers each journey step in state A (they reach the handlers)", () => {
      const steps = stateRun("A").journey.map((key) => [
        key,
        stateRun("A").answers.get(key)?.status,
        JSON.stringify(stateRun("A").answers.get(key)?.body).slice(0, 300),
      ]);
      const refused = steps.filter(
        ([key, status]) =>
          (status as number) >= 400 &&
          // An API key or an OAuth token has no browser session.
          !String(key).includes("get-session") &&
          !/^(key-without-prefix|first-party-oauth) journey 6/.test(
            String(key),
          ),
      );
      expect(refused).toEqual([]);
    });

    it("mints a Mainnet-prefixed key that authenticates, with no `network` in the body (journey 6)", () => {
      for (const state of runs.values()) {
        expect(state.keyPrefixes.length).toBeGreaterThan(0);
        expect(new Set(state.keyPrefixes)).toEqual(new Set(["soko_mainnet_"]));
        expect(new Set(state.mintedKeyStatuses)).toEqual(new Set([200]));
      }
    });

    it("sends the Network header of an export as mainnet (journey 4)", () => {
      for (const state of runs.values()) {
        expect(state.exportNetworks.length).toBeGreaterThan(0);
        expect(new Set(state.exportNetworks)).toEqual(new Set(["mainnet"]));
      }
    });

    it("runs the same number of requests in every state", () => {
      const counts = [...runs.values()].map((state) => state.requests);
      expect(new Set(counts).size).toBe(1);
    });

    it("turns a build below the minimum away with 426 in every state (the Apple gate)", () => {
      for (const state of runs.values()) {
        const answer = state.answers.get(
          "apple-below-minimum GET /v1/users/me",
        );
        expect([state.spec.name, answer?.status]).toEqual([
          state.spec.name,
          426,
        ]);
        expect(JSON.stringify(answer?.body)).toContain(
          "client_update_required",
        );
      }
    });

    it("names exactly the known differences, each with its owner (the exception list)", () => {
      expect(KNOWN_DIFFERENCES.map((known) => known.family)).toEqual([
        "public Job share read",
        "Job share delete",
      ]);
      for (const known of KNOWN_DIFFERENCES) {
        expect(known.since).toBe("2026-12-01");
      }
    });

    it.runIf(onSplitLayout).each(["B", "C", "D"])(
      "gives a caller without Preprod access the answers of state A in state %s, but for the known differences",
      (name) => {
        const { unexplained } = explainDifferences(
          stateRun("A"),
          stateRun(name),
        );
        expect(unexplained).toEqual([]);
      },
    );

    it.runIf(onSplitLayout).each(["B", "C", "D"])(
      "still has every known difference in state %s: the pull request that fixes one removes its exception",
      (name) => {
        expect(explainDifferences(stateRun("A"), stateRun(name)).gone).toEqual(
          [],
        );
      },
    );

    it.runIf(!onSplitLayout)(
      "gives the same answers in two runs of state A (the comparison has no run-to-run noise)",
      () => {
        expect(answersThatDiffer(stateRun("A"), stateRun("A again"))).toEqual(
          [],
        );
      },
    );

    it.each(
      states()
        .slice(1)
        .map(({ name }) => name),
    )(
      "leaves the rows of state A in state %s, but for the share the failed delete leaves",
      (name) => {
        const base = stateRun("A");
        const other = stateRun(name);
        const differing = rowsThatDiffer(base, other);
        // Known: the delete of a Job share fails on the split layout, so its row stays.
        const known = differing.filter(
          (row) =>
            row.table === "jobShare" &&
            (other.rows.jobShare ?? 0) - (base.rows.jobShare ?? 0) === 1,
        );
        expect(differing.filter((row) => !known.includes(row))).toEqual([]);
        expect(known).toHaveLength(onSplitLayout ? 1 : 0);
      },
    );

    it.runIf(onSplitLayout).each(["B", "C", "D"])(
      "writes nothing to Preprod in state %s (row 10)",
      (name) => {
        const state = stateRun(name);
        expect(
          Object.entries(state.preprodRows).filter(([, count]) => count > 0),
        ).toEqual([]);
        expect(Object.keys(state.preprodRows).length).toBeGreaterThan(0);
        expect(
          Object.entries(state.sharedPreprodRows).filter(
            ([, count]) => count > 0,
          ),
        ).toEqual([]);
        expect(Object.keys(state.sharedPreprodRows).length).toBeGreaterThan(0);
      },
    );

    it.runIf(onSplitLayout)(
      "pins the one field in which a platform admin differs: canUsePreprod, true only while Preprod is on",
      () => {
        const canUse = (body: unknown) =>
          (
            body as { data: { workspaces: { canUsePreprod: boolean }[] } }
          ).data.workspaces.map((workspace) => workspace.canUsePreprod);
        expect(canUse(stateRun("A").adminWorkspaces)).toEqual([false]);
        expect(canUse(stateRun("B").adminWorkspaces)).toEqual([false]);
        expect(canUse(stateRun("C").adminWorkspaces)).toEqual([true]);
        // Production with the Preprod variables missing: Preprod is off again.
        expect(canUse(stateRun("D").adminWorkspaces)).toEqual([false]);
        const withFlagOff = JSON.parse(
          JSON.stringify(stateRun("C").adminWorkspaces).replaceAll(
            '"canUsePreprod":true',
            '"canUsePreprod":false',
          ),
        );
        expect(withFlagOff).toEqual(stateRun("A").adminWorkspaces);
      },
    );
  },
);
