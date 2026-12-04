/**
 * `GET /sync/soko-bot-turns` on a real PostgreSQL, on both layouts. One tick
 * runs Mainnet's selections, claims and drains first, with Mainnet's full
 * batch, and then Preprod's pass with Preprod's share and its own counts and
 * error boundary. With Preprod off the tick is the recorded Mainnet tick.
 * RUN_DATABASE_INTEGRATION_TESTS=true DATABASE_URL=postgresql://… pnpm --filter core test src/routes/sync/soko-bot-turns/get.postgres.test.ts
 */
import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import type { Prisma } from "@sokosumi/database";
import { Hono } from "hono";
import { v7 as uuidv7 } from "uuid";
import {
  afterAll,
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { getEnv } from "@/config/env";
import {
  PREPROD_GENERATION_KEY,
  PREPROD_PAUSE_KEY,
} from "@/helpers/preprod-control";
import { createNetworkScope } from "@/lib/db/network-scope";
import prisma from "@/lib/db/prisma";
import mountGetSokoBotTurnsSync from "@/routes/sync/soko-bot-turns/get";
import { sokoBotControlPlane } from "@/services/soko-bot-control-plane.service";
import {
  type SokoBotTurnsSyncCounts,
  sokoBotTurnsSyncService,
} from "@/services/soko-bot-turns-sync.service";
import { coreLogEvents, expectCoreLog } from "@/test/core-log";
import { networkStatementInspector } from "@/test/network-statement-invariants";
import {
  baselineValue,
  expectRecordedParity,
  sqlFieldsFor,
  withoutRecordedFields,
} from "@/test/parity-baseline";
import { recordStatements } from "@/test/record-statements";
import { onSplitLayout } from "@/test/split-layout";

const LOCK_KEYS = [
  "soko-bot-turns-sync",
  "preprod:soko-bot-foreign-decisions-sync",
];
const CONTROL_KEYS = [
  PREPROD_PAUSE_KEY,
  PREPROD_GENERATION_KEY,
  "preprod:soko-bot-foreign-decisions-sync",
];
const GENERATION = 7;
const MAINNET_BATCH = 20;
const PREPROD_SHARE = 5;
const UNCLAIMED = "stale-initial";
const BASELINE = new URL("./turns-mainnet.base.json", import.meta.url);
const PASS_WARNING =
  "Could not finish the Preprod pass of the Soko Bot turns sync";

type Network = "mainnet" | "preprod";
/** One kind per selection of a pass, in the pass's order. */
const KINDS = ["overdue", "cancelled", "starting", "stale"] as const;
type Kind = (typeof KINDS)[number];

const state = vi.hoisted(() => {
  if (process.env.DATABASE_SCHEMA_PREPROD === "preprod") {
    process.env.NETWORK_PREPROD_ENABLED = "true";
  }
  return {
    on: false,
    /** Runs inside each stale turn's claim, with the turn's stored Network. */
    claim: undefined as
      | ((turn: { network: string | null }) => Promise<void>)
      | undefined,
    /** Runs before each read of Preprod's control. */
    control: undefined as (() => void) | undefined,
  };
});

const background = vi.hoisted(() => [] as Promise<unknown>[]);
vi.mock("@vercel/functions", async (original) => ({
  ...(await original<typeof import("@vercel/functions")>()),
  waitUntil: vi.fn((work: Promise<unknown>) => {
    background.push(work);
  }),
}));

vi.mock("@sentry/node", async (original) => ({
  ...(await original<typeof import("@sentry/node")>()),
  captureCheckIn: vi.fn(() => "check-in-id"),
  flush: vi.fn(async () => true),
}));

vi.mock("@/lib/ably/client", async () =>
  (await import("@/test/ably-client")).fakeAblyClientModule(),
);

vi.mock("@/lib/network", async (original) => {
  const network = await original<typeof import("@/lib/network")>();
  return {
    ...network,
    isPreprodOn: () => state.on,
    networksThatAreOn: () => (state.on ? network.NETWORKS : ["mainnet"]),
    requireNetworkOn: (value: unknown) =>
      state.on
        ? network.requireNetwork(value)
        : network.requireNetworkOn(value),
  };
});

vi.mock("@/helpers/preprod-control", async (original) => {
  const actual = await original<typeof import("@/helpers/preprod-control")>();
  const readPreprodControl: typeof actual.readPreprodControl = async (
    ...args
  ) => {
    state.control?.();
    return actual.readPreprodControl(...args);
  };
  return { ...actual, readPreprodControl };
});

vi.mock("@/lib/soko-bot/detached-network", async (original) => {
  const actual =
    await original<typeof import("@/lib/soko-bot/detached-network")>();
  const detachedNetworkScope: typeof actual.detachedNetworkScope = async (
    turn,
    ...rest
  ) => {
    await state.claim?.(turn);
    return actual.detachedNetworkScope(turn, ...rest);
  };
  return { ...actual, detachedNetworkScope };
});

const enabled =
  process.env.RUN_DATABASE_INTEGRATION_TESTS === "true" &&
  Boolean(process.env.DATABASE_URL?.startsWith("postgres"));

const inspectStatements = networkStatementInspector();
/** Set while Preprod's pass runs, so a test can tell its reads from others. */
const inPreprodPass = new AsyncLocalStorage<true>();

let cleanups: Array<() => Promise<unknown>> = [];

async function clearControl() {
  await prisma.lock.deleteMany({ where: { key: { in: LOCK_KEYS } } });
  await prisma.syncMetadata.deleteMany({
    where: { key: { in: CONTROL_KEYS } },
  });
}

async function setPreprodControl(pause: "open" | "paused") {
  for (const [key, cursorId] of [
    [PREPROD_PAUSE_KEY, pause],
    [PREPROD_GENERATION_KEY, String(GENERATION)],
  ]) {
    await prisma.syncMetadata.upsert({
      where: { key },
      create: { id: uuidv7(), key, cursorId, lastSyncedAt: new Date() },
      update: { cursorId },
    });
  }
}

async function createOwner(network: Network) {
  const userId = randomUUID();
  const workspaceId = uuidv7();
  await prisma.user.create({
    data: {
      id: userId,
      name: "Turns sync fixture owner",
      email: `${userId}@example.test`,
      emailVerified: true,
      preprodEnabled: network === "preprod",
      createdAt: new Date(),
      updatedAt: new Date(),
      workspace: { create: { id: workspaceId } },
    },
  });
  const bot = await prisma.sokoBot.create({
    data: { userId, workspaceId, status: "RUNNING" },
  });
  cleanups.push(async () => {
    const scopes = onSplitLayout
      ? [createNetworkScope("mainnet"), createNetworkScope("preprod")]
      : [createNetworkScope("mainnet")];
    for (const { networkDb } of scopes) {
      await networkDb.sokoBotUsage.deleteMany({ where: { userId } });
      await networkDb.creditConsumption.deleteMany({
        where: { bucket: { userId } },
      });
      await networkDb.creditBucket.deleteMany({ where: { userId } });
      await networkDb.transaction.deleteMany({ where: { userId } });
    }
    await prisma.sokoBotDelivery.deleteMany({
      where: { turn: { sokoBotId: bot.id } },
    });
    await prisma.sokoBotTurn.deleteMany({ where: { sokoBotId: bot.id } });
    await prisma.sokoBot.deleteMany({ where: { id: bot.id } });
    await prisma.workspace.deleteMany({ where: { id: workspaceId } });
    await prisma.user.deleteMany({ where: { id: userId } });
  });
  return { network, userId, workspaceId, botId: bot.id };
}
type Owner = Awaited<ReturnType<typeof createOwner>>;

/**
 * `count` turns of one kind, each selected by one selection of a pass only.
 * `olderBy` moves every sort key of the selections back, so a selection over
 * both Networks would take these turns first.
 */
async function seedTurns(
  owner: Owner,
  kind: Kind,
  count: number,
  options: { olderBy?: number; generation?: number } = {},
) {
  const future = new Date(Date.now() + 3_600_000);
  const base = Date.parse("2021-01-01T00:00:00Z") - (options.olderBy ?? 0);
  const rows = Array.from({ length: count }, (_, index) => {
    const id = uuidv7();
    const at = new Date(base + index * 1_000);
    return {
      id,
      network: owner.network,
      preprodGeneration:
        owner.network === "preprod" ? (options.generation ?? GENERATION) : null,
      sokoBotId: owner.botId,
      workspaceId: owner.workspaceId,
      requestedByUserId: owner.userId,
      source: "CHAT",
      clientTurnId: `${kind}-${index}-${id}`,
      userMessage: `A ${kind} turn`,
      capabilityNames: [],
      status:
        kind === "cancelled"
          ? "CANCEL_REQUESTED"
          : kind === "starting"
            ? "STARTING"
            : "RUNNING",
      eveSessionId: kind === "stale" ? `session:${id}` : null,
      leaseToken: UNCLAIMED,
      leaseExpiresAt: at,
      reconcilerHeartbeatAt: at,
      createdAt: at,
      deadlineAt: kind === "overdue" ? at : future,
    } satisfies Prisma.SokoBotTurnCreateManyInput;
  });
  await prisma.sokoBotTurn.createMany({ data: rows });
  return rows.map((row) => row.id);
}

/** Each kind's turns of one owner, keyed by kind. */
async function seedEachKind(
  owner: Owner,
  count: number,
  options?: Parameters<typeof seedTurns>[3],
) {
  const ids = {} as Record<Kind, string[]>;
  for (const kind of KINDS) {
    ids[kind] = await seedTurns(owner, kind, count, options);
  }
  return ids;
}

/**
 * The control plane's part of a tick, replaced by a record of the turns each
 * selection handed to it. The turns keep their rows, so a claim's lease
 * token is the only committed change.
 */
function recordControlPlane() {
  const seen: Record<Kind, string[]> = {
    overdue: [],
    cancelled: [],
    starting: [],
    stale: [],
  };
  vi.spyOn(sokoBotControlPlane, "expireTurn").mockImplementation(async (id) => {
    seen.overdue.push(id);
    return true;
  });
  vi.spyOn(
    sokoBotControlPlane,
    "settleUndeliverableCancellation",
  ).mockImplementation(async (id) => {
    seen.cancelled.push(id);
    return true;
  });
  vi.spyOn(sokoBotControlPlane, "recoverStartingTurn").mockImplementation(
    async (id) => {
      seen.starting.push(id);
      return null;
    },
  );
  vi.spyOn(sokoBotControlPlane, "reconcileTurn").mockImplementation(
    async (id) => {
      seen.stale.push(id);
    },
  );
  return seen;
}

/** Runs `onEnter` before Preprod's pass starts, and marks the pass's work. */
function observePreprodPass(onEnter?: () => Promise<void>) {
  const pass = sokoBotTurnsSyncService.syncPreprodTurns.bind(
    sokoBotTurnsSyncService,
  );
  vi.spyOn(sokoBotTurnsSyncService, "syncPreprodTurns").mockImplementation(
    async (...args) => {
      await onEnter?.();
      return inPreprodPass.run(true, () => pass(...args));
    },
  );
}

async function claimedOf(ids: readonly string[]) {
  const rows = await prisma.sokoBotTurn.findMany({
    where: { id: { in: [...ids] }, leaseToken: { not: UNCLAIMED } },
    select: { id: true },
  });
  return ids.filter((id) => rows.some((row) => row.id === id));
}

/** Puts claimed stale turns back, so the next tick selects them again. */
async function unclaim(ids: readonly string[]) {
  const stale = new Date("2021-01-01T00:00:00Z");
  await prisma.sokoBotTurn.updateMany({
    where: { id: { in: [...ids] } },
    data: {
      leaseToken: UNCLAIMED,
      leaseExpiresAt: stale,
      reconcilerHeartbeatAt: stale,
    },
  });
}

/** The cron's own run, as its request and its log event report it. */
async function runTick() {
  const sync = new Hono();
  mountGetSokoBotTurnsSync(sync);
  const app = new Hono().route("/sync", sync);
  background.length = 0;
  const response = await app.request("http://localhost/sync/soko-bot-turns", {
    headers: { Authorization: `Bearer ${getEnv().CRON_SECRET}` },
  });
  for (let next = 0; next < background.length; next += 1) {
    await background[next];
  }
  const event = coreLogEvents().findLast(
    (entry) =>
      entry.operation === "cron_sync" &&
      (entry.sync as { lockKey?: string } | undefined)?.lockKey ===
        LOCK_KEYS[0],
  ) as
    | {
        sync: { outcome: string };
        result?: SokoBotTurnsSyncCounts & { preprod?: SokoBotTurnsSyncCounts };
      }
    | undefined;
  expect(response.status).toBe(200);
  const result = event?.result;
  return {
    outcome: event?.sync.outcome,
    mainnet: {
      claimed: result?.claimed,
      reconciled: result?.reconciled,
      expired: result?.expired,
      interrupted: result?.interrupted,
    },
    preprod: result?.preprod,
  };
}

/** Generated ids and clock readings differ per run; their positions do not. */
function stable(value: unknown): unknown {
  const ids = new Map<string, string>();
  return JSON.parse(
    JSON.stringify(value)
      .replace(
        /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g,
        (id) => {
          if (!ids.has(id)) ids.set(id, `<id ${ids.size + 1}>`);
          return ids.get(id)!;
        },
      )
      .replace(
        /\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}(?::?\d{2})?)?/g,
        "<time>",
      ),
  );
}

/**
 * Two Mainnet turns per selection, and the tick's own statements, results
 * and rows: which turns each selection handed on, in order, and which
 * stale turns hold a claim.
 */
async function recordMainnetTick(
  owner: Owner,
  started?: (recorder: ReturnType<typeof recordStatements>) => void,
) {
  const ids = await seedEachKind(owner, 2);
  const seen = recordControlPlane();
  const recorder = recordStatements();
  started?.(recorder);
  let result: Awaited<
    ReturnType<typeof sokoBotTurnsSyncService.syncActiveTurns>
  >;
  try {
    result = await sokoBotTurnsSyncService.syncActiveTurns({
      abortSignal: new AbortController().signal,
      shouldContinue: () => true,
      sokoBotIds: [owner.botId],
    });
  } finally {
    recorder.restore();
  }
  expect(seen).toEqual(ids);
  return {
    recorder,
    result,
    handedOn: seen,
    claimed: await claimedOf(ids.stale),
    sql: recorder.texts.map((text, index) => ({
      text,
      values: recorder.statements[index],
    })),
  };
}

describe.runIf(enabled)("GET /sync/soko-bot-turns on two Networks", () => {
  beforeEach(async () => {
    cleanups = [];
    state.on = false;
    state.claim = undefined;
    state.control = undefined;
    await clearControl();
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    state.claim = undefined;
    state.control = undefined;
    for (const cleanup of cleanups.reverse()) await cleanup();
    await clearControl();
  }, 30_000);

  afterAll(async () => {
    await clearControl();
  });

  it("runs the recorded Mainnet tick while Preprod is off, and leaves Preprod's turns alone", async () => {
    const preprod = onSplitLayout
      ? await seedEachKind(await createOwner("preprod"), 1, { olderBy: 1e9 })
      : undefined;
    if (preprod) await setPreprodControl("open");
    const layout = onSplitLayout ? "split" : "today";

    const { recorder, result, handedOn, claimed, sql } =
      await recordMainnetTick(await createOwner("mainnet"));

    expect(result).toEqual({
      claimed: 2,
      reconciled: 2,
      expired: 4,
      interrupted: 0,
    });
    await inspectStatements(recorder, "mainnet");
    const observed = stable({ handedOn, claimed, result, sql });
    expectRecordedParity(
      observed,
      baselineValue(BASELINE, observed, [layout]),
      {
        business: (value) =>
          withoutRecordedFields(value, sqlFieldsFor("turns-mainnet")),
      },
    );
    if (preprod) {
      const untouched = await prisma.sokoBotTurn.count({
        where: {
          id: { in: Object.values(preprod).flat() },
          leaseToken: UNCLAIMED,
          status: { in: ["RUNNING", "CANCEL_REQUESTED", "STARTING"] },
        },
      });
      expect(untouched).toBe(KINDS.length);
    }
  }, 30_000);

  describe.runIf(onSplitLayout)("with Preprod on", () => {
    beforeEach(() => {
      state.on = true;
    });

    it("runs Mainnet's part of the tick as recorded while Preprod is open", async () => {
      await setPreprodControl("open");
      // Scoped to the Mainnet owner's bot, as the recorded tick is: Preprod's
      // pass runs its selections and finds nothing.
      let beforePreprod: number | undefined;
      const { result, handedOn, claimed, sql } = await recordMainnetTick(
        await createOwner("mainnet"),
        (recorder) =>
          observePreprodPass(async () => {
            beforePreprod = recorder.texts.length;
          }),
      );

      const { preprod, ...mainnet } = result;
      expect(preprod).toEqual({
        claimed: 0,
        reconciled: 0,
        expired: 0,
        interrupted: 0,
      });
      expect(sql.length).toBeGreaterThan(beforePreprod!);
      expectRecordedParity(
        stable({
          handedOn,
          claimed,
          result: mainnet,
          sql: sql.slice(0, beforePreprod),
        }),
        JSON.parse(readFileSync(BASELINE, "utf8")).split,
        {
          business: (value) =>
            withoutRecordedFields(value, sqlFieldsFor("turns-mainnet")),
        },
      );
    }, 30_000);

    it("completes Mainnet's full batch before Preprod's first selection, then gives each Preprod selection its share", async () => {
      await setPreprodControl("open");
      const preprod = await seedEachKind(
        await createOwner("preprod"),
        PREPROD_SHARE + 1,
        { olderBy: 1e9 },
      );
      const mainnet = await seedEachKind(
        await createOwner("mainnet"),
        MAINNET_BATCH + 1,
      );
      const firstOf = (ids: Record<Kind, string[]>, count: number) =>
        Object.fromEntries(
          KINDS.map((kind) => [kind, ids[kind].slice(0, count)]),
        );
      const seen = recordControlPlane();
      let atPreprodPass: unknown;
      observePreprodPass(async () => {
        atPreprodPass = {
          handedOn: structuredClone(seen),
          claimed: await claimedOf(mainnet.stale),
        };
      });
      let atFirstPreprodClaim: string[] | undefined;
      state.claim = async (turn) => {
        if (turn.network === "preprod")
          atFirstPreprodClaim ??= await claimedOf(mainnet.stale);
      };

      const tick = await runTick();

      // Committed rows, read on another connection than the claim's.
      expect(atFirstPreprodClaim).toEqual(
        mainnet.stale.slice(0, MAINNET_BATCH),
      );
      expect(atPreprodPass).toEqual({
        handedOn: firstOf(mainnet, MAINNET_BATCH),
        claimed: mainnet.stale.slice(0, MAINNET_BATCH),
      });
      for (const kind of KINDS) {
        expect(seen[kind], kind).toEqual([
          ...mainnet[kind].slice(0, MAINNET_BATCH),
          ...preprod[kind].slice(0, PREPROD_SHARE),
        ]);
      }
      expect(await claimedOf(preprod.stale)).toEqual(
        preprod.stale.slice(0, PREPROD_SHARE),
      );
      expect(tick).toEqual({
        outcome: "completed",
        mainnet: {
          claimed: MAINNET_BATCH,
          reconciled: MAINNET_BATCH,
          expired: 2 * MAINNET_BATCH,
          interrupted: 0,
        },
        preprod: {
          claimed: PREPROD_SHARE,
          reconciled: PREPROD_SHARE,
          expired: 2 * PREPROD_SHARE,
          interrupted: 0,
        },
      });
    }, 60_000);

    it("keeps the tick's outcome and Mainnet's counts when Preprod's control read throws", async () => {
      await setPreprodControl("open");
      const preprod = await seedTurns(
        await createOwner("preprod"),
        "stale",
        2,
        {
          olderBy: 1e9,
        },
      );
      const mainnet = await seedTurns(await createOwner("mainnet"), "stale", 2);
      recordControlPlane();
      observePreprodPass();
      const clean = await runTick();
      expect(clean.preprod).toMatchObject({ claimed: 2, reconciled: 2 });
      await unclaim([...mainnet, ...preprod]);

      state.control = () => {
        if (inPreprodPass.getStore()) throw new Error("injected control error");
      };
      expectCoreLog("warn", PASS_WARNING, 1);
      const tick = await runTick();

      expect(tick).toEqual({
        outcome: clean.outcome,
        mainnet: clean.mainnet,
        preprod: { claimed: 0, reconciled: 0, expired: 0, interrupted: 0 },
      });
      expect(await claimedOf(preprod)).toEqual([]);
    }, 30_000);

    it("keeps the tick's outcome and Mainnet's counts when any Preprod selection throws", async () => {
      await setPreprodControl("open");
      const preprod = await seedEachKind(await createOwner("preprod"), 2, {
        olderBy: 1e9,
      });
      const mainnet = await seedEachKind(await createOwner("mainnet"), 2);
      recordControlPlane();
      observePreprodPass();
      let selections = 0;
      let failing = 0;
      const findMany = prisma.sokoBotTurn.findMany.bind(prisma.sokoBotTurn);
      vi.spyOn(prisma.sokoBotTurn, "findMany").mockImplementation(((
        args: Prisma.SokoBotTurnFindManyArgs,
      ) => {
        selections += inPreprodPass.getStore() ? 1 : 0;
        return inPreprodPass.getStore() && selections === failing
          ? Promise.reject(new Error("injected selection error"))
          : findMany(args);
      }) as typeof prisma.sokoBotTurn.findMany);

      const clean = await runTick();
      const count = selections;
      expect(clean.outcome).toBe("completed");
      expect(clean.preprod).toMatchObject({ claimed: 2, expired: 4 });
      // Every selection of the pass is failed once, however many there are.
      expect(count).toBeGreaterThanOrEqual(KINDS.length);
      expectCoreLog("warn", PASS_WARNING, count);

      for (failing = 1; failing <= count; failing += 1) {
        await unclaim([...mainnet.stale, ...preprod.stale]);
        selections = 0;
        const tick = await runTick();
        expect(
          { outcome: tick.outcome, mainnet: tick.mainnet },
          `Preprod selection ${failing}`,
        ).toEqual({ outcome: clean.outcome, mainnet: clean.mainnet });
      }
    }, 60_000);

    it("drains the Preprod claims committed before a later Preprod claim throws", async () => {
      await setPreprodControl("open");
      const preprod = await seedTurns(
        await createOwner("preprod"),
        "stale",
        2,
        {
          olderBy: 1e9,
        },
      );
      const mainnet = await seedTurns(await createOwner("mainnet"), "stale", 2);
      const seen = recordControlPlane();
      const clean = await runTick();
      expect(clean.preprod).toMatchObject({ claimed: 2, reconciled: 2 });
      await unclaim([...mainnet, ...preprod]);
      seen.stale.length = 0;

      let preprodClaims = 0;
      state.claim = async (turn) => {
        if (turn.network !== "preprod") return;
        preprodClaims += 1;
        if (preprodClaims === 2) throw new Error("injected claim error");
      };
      expectCoreLog("warn", PASS_WARNING, 1);
      const tick = await runTick();

      expect(tick).toEqual({
        outcome: clean.outcome,
        mainnet: clean.mainnet,
        preprod: { claimed: 1, reconciled: 1, expired: 0, interrupted: 0 },
      });
      expect(seen.stale).toEqual([...mainnet, preprod[0]]);
      expect(await claimedOf(preprod)).toEqual([preprod[0]]);
    }, 30_000);

    it("keeps the tick's outcome and Mainnet's counts when a Preprod drain throws", async () => {
      await setPreprodControl("open");
      const preprod = await seedTurns(
        await createOwner("preprod"),
        "stale",
        2,
        {
          olderBy: 1e9,
        },
      );
      const mainnet = await seedTurns(await createOwner("mainnet"), "stale", 2);
      recordControlPlane();
      const clean = await runTick();
      await unclaim([...mainnet, ...preprod]);

      vi.spyOn(sokoBotControlPlane, "reconcileTurn").mockImplementation(
        async (id) => {
          if (id === preprod[0]) throw new Error("injected drain error");
        },
      );
      expectCoreLog("warn", "Could not resume a stalled Soko Bot turn", 1);
      const tick = await runTick();

      expect(tick).toEqual({
        outcome: clean.outcome,
        mainnet: clean.mainnet,
        preprod: { claimed: 2, reconciled: 1, expired: 0, interrupted: 1 },
      });
    }, 30_000);

    it("ends only Preprod turns of another generation while Preprod is paused", async () => {
      await setPreprodControl("paused");
      const owner = await createOwner("preprod");
      // A full share of this generation's turns sorts first: they are not
      // selected, so they cannot take the share.
      const thisGeneration = await seedTurns(owner, "stale", PREPROD_SHARE, {
        olderBy: 2e9,
      });
      const otherGeneration = await seedTurns(owner, "stale", 2, {
        olderBy: 1e9,
        generation: GENERATION - 1,
      });
      const mainnet = await seedTurns(await createOwner("mainnet"), "stale", 2);
      const reconciled: string[] = [];
      vi.spyOn(sokoBotControlPlane, "reconcileTurn").mockImplementation(
        async (id) => {
          reconciled.push(id);
        },
      );

      const tick = await runTick();

      expect(tick).toEqual({
        outcome: "completed",
        mainnet: { claimed: 2, reconciled: 2, expired: 0, interrupted: 0 },
        preprod: { claimed: 0, reconciled: 0, expired: 0, interrupted: 0 },
      });
      expect(reconciled).toEqual(mainnet);
      const rows = await prisma.sokoBotTurn.findMany({
        where: { id: { in: [...otherGeneration, ...thisGeneration] } },
        select: { id: true, status: true, errorKind: true, leaseToken: true },
      });
      for (const id of otherGeneration) {
        expect(rows.find((row) => row.id === id)).toMatchObject({
          status: "FAILED",
          errorKind: "soko_bot_network_stale",
        });
      }
      for (const id of thisGeneration) {
        expect(rows.find((row) => row.id === id)).toMatchObject({
          status: "RUNNING",
          leaseToken: UNCLAIMED,
        });
      }
    }, 30_000);
  });
});
