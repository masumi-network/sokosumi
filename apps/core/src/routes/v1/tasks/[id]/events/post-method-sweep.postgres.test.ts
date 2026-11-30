/**
 * The Task event route under HEAD, OPTIONS, the wrong methods and invalid
 * Network headers, with a credit-only and a Cardano body, on a real
 * PostgreSQL through Core's `/v1` with a real Coworker key: status, body
 * without its clock, the CORS and Allow headers, and whether any row was
 * written on either Network (ticket 29, slice 3c, proof 5's sweep).
 *
 * It imports nothing this slice added, so it runs unchanged on `origin/main`;
 * `SWEEP_OUT` keeps the answers for the comparison. Every answer below is the
 * one `origin/main` gives on both layouts (Preprod on in the split run) but
 * one: a header with spaces around `preprod`, which Fetch trims, is a
 * Preprod charge. `origin/main` refuses it with 403 `network_mismatch`; this
 * head reaches Preprod's admission, which answers 503 `preprod_paused` (the
 * sweep pauses Preprod for its run). Neither writes anything. On today's
 * layout, where Preprod is off, both answer it 422.
 * RUN_DATABASE_INTEGRATION_TESTS=true DATABASE_URL=… [DATABASE_SCHEMA_*=… SPLIT_LAYOUT_RUN=must-pass] pnpm --filter core test src/routes/v1/tasks/[id]/events/post-method-sweep.postgres.test.ts
 */
// First: schemas built before this module loads have no `.openapi`, and the
// `/v1` router needs it on the ones `@sokosumi/utils` exports.
import "@hono/zod-openapi";

import { randomBytes } from "node:crypto";
import { writeFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { onSplitLayout } from "@/test/split-layout";

await vi.hoisted(async () => {
  const { isSplitLayout } = await import("@/test/split-layout-pending");
  vi.stubEnv(
    "NETWORK_PREPROD_ENABLED",
    isSplitLayout(process.env) ? "true" : "false",
  );
  vi.stubEnv("NETWORK", "Mainnet");
});

const outside = vi.hoisted(() => ({ node: [] as string[] }));
vi.mock("@vercel/functions", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@vercel/functions")>()),
  waitUntil: () => undefined,
}));
vi.mock("@/clients/masumi", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/clients/masumi")>()),
  masumiClients: (network: string) => ({
    payment: {
      createPurchaseFromMasumiTaskPayment: async () => {
        outside.node.push(`${network} create`);
        throw new Error("The sweep makes no purchase");
      },
    },
  }),
}));
vi.mock("@/lib/ably/publish", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/ably/publish")>()),
  publishTaskEventData: vi.fn(),
}));
vi.mock("@/helpers/calendar-invalidation", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/helpers/calendar-invalidation")>()),
  deliverCalendarInvalidationsNow: vi.fn(),
}));

import { convertCreditsToCents } from "@sokosumi/utils";

import { createPersonalWorkspace } from "@/helpers/personal-workspace";
import {
  PREPROD_GENERATION_KEY,
  PREPROD_PAUSE_KEY,
} from "@/helpers/preprod-control";
import { createNetworkScope } from "@/lib/db/network-scope";
import prisma from "@/lib/db/prisma";
import {
  createCoreApp,
  createCoworkerKey,
  createPasswordUser,
  ORIGIN,
} from "@/test-fixtures/core-session";

const enabled =
  process.env.RUN_DATABASE_INTEGRATION_TESTS === "true" &&
  Boolean(process.env.DATABASE_URL?.startsWith("postgres"));
const SETUP_TIMEOUT = 60_000;
const NETWORKS = onSplitLayout
  ? (["mainnet", "preprod"] as const)
  : (["mainnet"] as const);

const made = { userIds: [] as string[], vendorIds: [] as string[] };
let app: ReturnType<typeof createCoreApp>;
let token: string;
let taskId: string;
let unit: string;
let unitId: string;
const CONTROL = [PREPROD_PAUSE_KEY, PREPROD_GENERATION_KEY];
let keptControl: Awaited<ReturnType<typeof prisma.syncMetadata.findMany>>;
const answers: Record<string, unknown> = {};

const bodies = {
  credits: () => ({ credits: 1 }),
  cardano: () => ({
    masumiPayment: {
      blockchainIdentifier: randomBytes(20).toString("hex"),
      identifierFromPurchaser: "aabbccddeeff00112233",
      agentIdentifier:
        "7e8bdaf2b2b919a3a4b94002cafb50086c0c845fe535d07a77ab7f7773756d6d617279426f74",
      sellerVkey: "0bde475ace6b116298363b268309fa62172f7208625a9a83eeaffdbd",
      submitResultTime: "1775681853000",
      payByTime: "1775737949000",
      unlockTime: "1775763149000",
      externalDisputeUnlockTime: "1775784749000",
      inputHash:
        "3b2d456a720bf5b3e2cc2cebaea9f9a937cd8b4d64267da3271bca937cb56af1",
      Amounts: [{ amount: "1", unit }],
    },
  }),
} as const;

/** Rows a request could write: events of the Task and money rows of the payer. */
async function written() {
  const counts: Record<string, number> = {
    events: await prisma.taskEvent.count({ where: { taskId } }),
  };
  for (const network of NETWORKS) {
    const db = createNetworkScope(network).networkDb;
    counts[`${network}Transactions`] = await db.transaction.count({
      where: { userId: { in: made.userIds } },
    });
    counts[`${network}Claims`] = await db.taskPaymentClaim.count({
      where: { transaction: { userId: { in: made.userIds } } },
    });
  }
  return counts;
}

const KEPT_HEADERS = [
  "allow",
  "access-control-allow-origin",
  "access-control-allow-methods",
  "access-control-allow-headers",
  "access-control-allow-credentials",
  "content-type",
];

async function ask(
  method: string,
  headers: Record<string, string>,
  body?: string,
) {
  const before = await written();
  outside.node.length = 0;
  const response = await app.request(`${ORIGIN}/v1/tasks/${taskId}/events`, {
    method,
    headers: { origin: ORIGIN, ...headers },
    ...(body !== undefined && { body }),
  });
  const text = await response.text();
  let parsed: unknown = text;
  try {
    const json = JSON.parse(text) as { meta?: Record<string, unknown> };
    if (json.meta)
      json.meta = {
        ...json.meta,
        timestamp: "<now>",
        ...(json.meta.path !== undefined && {
          path: String(json.meta.path).replace(taskId, "<task>"),
        }),
      };
    parsed = json;
  } catch {
    // Not JSON: kept as text.
  }
  const kept = Object.fromEntries(
    KEPT_HEADERS.flatMap((name) => {
      const value = response.headers.get(name);
      return value === null ? [] : [[name, value]];
    }),
  );
  const after = await written();
  return {
    status: response.status,
    headers: kept,
    body: parsed,
    wrote: JSON.stringify(after) !== JSON.stringify(before),
    node: [...outside.node],
  };
}

const auth = () => ({ authorization: `Bearer ${token}` });
const json = { "content-type": "application/json" };

/** Every request of the sweep, by name. */
const SWEEP: [
  string,
  () => [string, Record<string, string>, string | undefined],
][] = [
  ["HEAD", () => ["HEAD", auth(), undefined]],
  [
    "HEAD naming preprod",
    () => ["HEAD", { ...auth(), "X-Sokosumi-Network": "preprod" }, undefined],
  ],
  ["OPTIONS without a preflight", () => ["OPTIONS", {}, undefined]],
  [
    "OPTIONS preflight for POST with the Network header",
    () => [
      "OPTIONS",
      {
        "access-control-request-method": "POST",
        "access-control-request-headers":
          "authorization,content-type,x-sokosumi-network",
      },
      undefined,
    ],
  ],
  ...(["PUT", "PATCH", "DELETE"] as const).flatMap(
    (method) =>
      (["credits", "cardano"] as const).map((kind) => [
        `${method} with a ${kind} body`,
        () => [
          method,
          { ...auth(), ...json, "X-Sokosumi-Network": "preprod" },
          JSON.stringify(bodies[kind]()),
        ],
      ]) as [string, () => [string, Record<string, string>, string]][],
  ),
  ...(
    [
      ["an unknown Network", "testnet"],
      ["a capitalised Network", "Preprod"],
      ["an empty Network", ""],
      ["two Networks", "mainnet, preprod"],
      ["a padded Network", " preprod "],
    ] as const
  ).flatMap(
    ([label, value]) =>
      (["credits", "cardano"] as const).map((kind) => [
        `POST ${kind} naming ${label}`,
        () => [
          "POST",
          { ...auth(), ...json, "X-Sokosumi-Network": value },
          JSON.stringify(bodies[kind]()),
        ],
      ]) as [string, () => [string, Record<string, string>, string]][],
  ),
  [
    "POST credits naming preprod without a key",
    () => [
      "POST",
      { ...json, "X-Sokosumi-Network": "preprod" },
      JSON.stringify(bodies.credits()),
    ],
  ],
  [
    "POST credits naming an unknown Network without a key",
    () => [
      "POST",
      { ...json, "X-Sokosumi-Network": "testnet" },
      JSON.stringify(bodies.credits()),
    ],
  ],
  [
    "POST credits naming preprod as text/plain",
    () => [
      "POST",
      {
        ...auth(),
        "content-type": "text/plain",
        "X-Sokosumi-Network": "preprod",
      },
      JSON.stringify(bodies.credits()),
    ],
  ],
  [
    "POST naming preprod with a body that is not JSON",
    () => [
      "POST",
      { ...auth(), ...json, "X-Sokosumi-Network": "preprod" },
      "{credits: 1",
    ],
  ],
];

/** The answer to each request, the same on both releases but one. */
function expected(name: string, release: "head" | "origin/main") {
  if (name.startsWith("HEAD")) return { status: 200, kind: null };
  if (name.startsWith("OPTIONS")) return { status: 204, kind: null };
  if (/^(PUT|PATCH|DELETE) /.test(name)) return { status: 404, kind: null };
  if (name.endsWith("without a key") && !name.includes("unknown"))
    return { status: 401, kind: null };
  if (name.includes("text/plain")) return { status: 415, kind: null };
  if (name.includes("not JSON")) return { status: 400, kind: null };
  if (name.includes("a padded Network"))
    return !onSplitLayout
      ? // Preprod is off: the charge answers "Preprod is switched off".
        { status: 422, kind: null }
      : release === "head"
        ? { status: 503, kind: "preprod_paused" }
        : { status: 403, kind: "network_mismatch" };
  return { status: 400, kind: "network_unknown" };
}

describe.runIf(enabled)(
  "The Task event route's method and header sweep",
  () => {
    beforeAll(async () => {
      // Paused for the run, whatever another file left: put back after it.
      keptControl = await prisma.syncMetadata.findMany({
        where: { key: { in: CONTROL } },
      });
      await prisma.syncMetadata.upsert({
        where: { key: PREPROD_PAUSE_KEY },
        create: {
          key: PREPROD_PAUSE_KEY,
          cursorId: "paused",
          lastSyncedAt: new Date(),
        },
        update: { cursorId: "paused" },
      });
      app = createCoreApp();
      const key = await createCoworkerKey();
      made.vendorIds.push(key.vendorId);
      token = key.token;
      const coworker = await prisma.coworker.findFirstOrThrow({
        where: { vendorId: key.vendorId },
      });
      await prisma.coworker.update({
        where: { id: coworker.id },
        data: { capabilities: ["tasks"], isWhitelisted: true },
      });
      const user = await createPasswordUser("Method sweep payer");
      made.userIds.push(user.id);
      await prisma.user.update({
        where: { id: user.id },
        data: { preprodEnabled: true },
      });
      const workspace = await createPersonalWorkspace(user.id);
      const task = await prisma.task.create({
        data: {
          ownerId: user.id,
          creatorUserId: user.id,
          workspaceId: workspace.id,
          assigneeId: coworker.id,
          name: "Method sweep",
          status: "RUNNING",
        },
      });
      taskId = task.id;
      unit = randomBytes(30).toString("hex");
      unitId = (
        await createNetworkScope("mainnet").netTransaction(async (tx) => {
          // shortcut: the unit trigger calls `public.canonical_credit_cost_unit`,
          // which the split layout moved to `shared`; drop this line with ticket 19.
          if (onSplitLayout)
            await tx.$executeRaw`SET LOCAL session_replication_role = replica`;
          return tx.creditCost.create({
            data: { unit, centsPerUnit: convertCreditsToCents(1) },
          });
        }, "Fixture conflict")
      ).id;
    }, SETUP_TIMEOUT);

    afterAll(async () => {
      const dir = process.env.SWEEP_OUT;
      if (dir)
        writeFileSync(
          `${dir}/${onSplitLayout ? "split" : "today"}.json`,
          `${JSON.stringify(answers, null, 2)}\n`,
        );
      await prisma.taskEvent.deleteMany({ where: { taskId } });
      await prisma.task.deleteMany({ where: { id: taskId } });
      await createNetworkScope("mainnet").netTransaction(async (tx) => {
        if (onSplitLayout)
          await tx.$executeRaw`SET LOCAL session_replication_role = replica`;
        await tx.creditCost.deleteMany({ where: { id: unitId } });
      }, "Fixture conflict");
      await prisma.workspace.deleteMany({
        where: { userId: { in: made.userIds } },
      });
      await prisma.user.deleteMany({ where: { id: { in: made.userIds } } });
      await prisma.coworker.deleteMany({
        where: { vendorId: { in: made.vendorIds } },
      });
      await prisma.vendor.deleteMany({ where: { id: { in: made.vendorIds } } });
      await prisma.syncMetadata.deleteMany({
        where: { key: { in: CONTROL } },
      });
      for (const row of keptControl)
        await prisma.syncMetadata.create({ data: row });
    }, SETUP_TIMEOUT);

    it.each(SWEEP)("answers %s and writes nothing", async (name, request) => {
      const [method, headers, body] = request();
      const answer = await ask(method, headers, body);
      answers[name] = answer;
      const { kind } = (answer.body ?? {}) as { kind?: string };
      const claims = await import("@/services/task-payment-claim.service");
      const release = "preprodClaimFence" in claims ? "head" : "origin/main";
      expect({
        status: answer.status,
        kind: kind ?? null,
        wrote: answer.wrote,
        node: answer.node,
      }).toEqual({
        ...expected(name, release),
        wrote: false,
        node: [],
      });
    });
  },
);
