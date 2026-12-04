/**
 * `GET /sync/soko-bot-turns` on a real PostgreSQL, on both layouts. A tick's
 * first step is the recorded Mainnet tick, under Mainnet's lock. While
 * Preprod is on, a second step follows once that lock is released: Preprod's
 * turns, under Preprod's lock, with Preprod's share, its own run event and
 * its own error boundary.
 * RUN_DATABASE_INTEGRATION_TESTS=true DATABASE_URL=postgresql://… pnpm --filter core test src/routes/sync/soko-bot-turns/get.postgres.test.ts
 */
import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";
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
  type SokoBotTurnsSyncResult,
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

const MAINNET_LOCK_KEY = "soko-bot-turns-sync";
const PREPROD_LOCK_KEY = "preprod:soko-bot-turns-sync";
const LOCK_KEYS = [
  MAINNET_LOCK_KEY,
  PREPROD_LOCK_KEY,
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
const STEP_WARNING =
  "Could not finish the Preprod step of the Soko Bot turns sync";
const NO_COUNTS = { claimed: 0, reconciled: 0, expired: 0, interrupted: 0 };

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

/** Each request's own background work, so two ticks can overlap. */
const background = await vi.hoisted(async () => {
  const { AsyncLocalStorage: Store } = await import("node:async_hooks");
  return new Store<Promise<unknown>[]>();
});
vi.mock("@vercel/functions", async (original) => ({
  ...(await original<typeof import("@vercel/functions")>()),
  waitUntil: vi.fn((work: Promise<unknown>) => {
    background.getStore()?.push(work);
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
/** Set while Preprod's step runs, so a test can tell its reads from others. */
const inPreprodStep = new AsyncLocalStorage<true>();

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
  options: {
    olderBy?: number;
    generation?: number | null;
    /** The first turn's heartbeat, lease end and creation time. */
    at?: number;
  } = {},
) {
  const future = new Date(Date.now() + 3_600_000);
  const base =
    options.at ?? Date.parse("2021-01-01T00:00:00Z") - (options.olderBy ?? 0);
  const rows = Array.from({ length: count }, (_, index) => {
    const id = uuidv7();
    const at = new Date(base + index * 1_000);
    return {
      id,
      network: owner.network,
      preprodGeneration:
        owner.network !== "preprod"
          ? null
          : options.generation === undefined
            ? GENERATION
            : options.generation,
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

/** Runs `onEnter` before Preprod's step starts, and marks the step's work. */
function observePreprodStep(onEnter?: () => Promise<void>) {
  const step = sokoBotTurnsSyncService.syncPreprodTurns.bind(
    sokoBotTurnsSyncService,
  );
  vi.spyOn(sokoBotTurnsSyncService, "syncPreprodTurns").mockImplementation(
    async (...args) => {
      await onEnter?.();
      return inPreprodStep.run(true, () => step(...args));
    },
  );
}

/** How many of these seeded turns are still as seeded. */
function untouched(turns: Record<Kind, string[]>) {
  return prisma.sokoBotTurn.count({
    where: {
      id: { in: Object.values(turns).flat() },
      leaseToken: UNCLAIMED,
      status: { in: ["RUNNING", "CANCEL_REQUESTED", "STARTING"] },
    },
  });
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

interface StepRun {
  outcome: string;
  result: SokoBotTurnsSyncResult;
}

/** The run events of one step's lock sent since event `from`, in order. */
function runsOf(lockKey: string, from: number): StepRun[] {
  return coreLogEvents()
    .slice(from)
    .filter(
      (entry) =>
        entry.operation === "cron_sync" &&
        (entry.sync as { lockKey?: string }).lockKey === lockKey,
    )
    .map((entry) => ({
      outcome: (entry.sync as { outcome: string }).outcome,
      result: entry.result as SokoBotTurnsSyncResult,
    }));
}

/** One request to the cron. Its background work goes on after the response. */
async function startTick() {
  const sync = new Hono();
  mountGetSokoBotTurnsSync(sync);
  const app = new Hono().route("/sync", sync);
  const work: Promise<unknown>[] = [];
  const from = coreLogEvents().length;
  const response = await background.run(work, () =>
    app.request("http://localhost/sync/soko-bot-turns", {
      headers: { Authorization: `Bearer ${getEnv().CRON_SECRET}` },
    }),
  );
  return {
    from,
    status: response.status,
    async settled() {
      for (let next = 0; next < work.length; next += 1) await work[next];
    },
  };
}

/** One whole tick: each step's run, as its own run event reports it. */
async function runTick() {
  const tick = await startTick();
  expect(tick.status).toBe(200);
  await tick.settled();
  const [mainnet, ...moreMainnet] = runsOf(MAINNET_LOCK_KEY, tick.from);
  const [preprod, ...morePreprod] = runsOf(PREPROD_LOCK_KEY, tick.from);
  expect([...moreMainnet, ...morePreprod]).toEqual([]);
  return { mainnet, preprod };
}

function lockOf(key: string) {
  return prisma.lock.findUnique({
    where: { key },
    select: { isLocked: true, lockedBy: true },
  });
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
    if (preprod) expect(await untouched(preprod)).toBe(KINDS.length);
  }, 30_000);

  it("runs Mainnet's step with its recorded result keys, and no Preprod step or lock, while Preprod is off", async () => {
    const preprod = onSplitLayout
      ? await seedEachKind(await createOwner("preprod"), 1, { olderBy: 1e9 })
      : undefined;
    if (preprod) await setPreprodControl("open");
    await seedEachKind(await createOwner("mainnet"), 2);
    recordControlPlane();

    const tick = await runTick();

    expect(tick.mainnet?.outcome).toBe("completed");
    expect(tick.mainnet?.result).toMatchObject({
      claimed: 2,
      reconciled: 2,
      expired: 4,
      interrupted: 0,
    });
    expect(Object.keys(tick.mainnet?.result ?? {})).toEqual([
      "claimed",
      "reconciled",
      "expired",
      "interrupted",
      "deliveriesPublished",
      "effectsPublished",
    ]);
    expect(tick.preprod).toBeUndefined();
    expect(await lockOf(PREPROD_LOCK_KEY)).toBeNull();
    if (preprod) expect(await untouched(preprod)).toBe(KINDS.length);
  }, 30_000);

  it("claims a Mainnet turn whose heartbeat is past the stale limit, and leaves a fresher one", async () => {
    const owner = await createOwner("mainnet");
    const [past] = await seedTurns(owner, "stale", 1, {
      at: Date.now() - 50_000,
    });
    const [fresh] = await seedTurns(owner, "stale", 1, {
      at: Date.now() - 40_000,
    });
    recordControlPlane();

    await sokoBotTurnsSyncService.syncActiveTurns({
      abortSignal: new AbortController().signal,
      shouldContinue: () => true,
      sokoBotIds: [owner.botId],
    });

    expect(await claimedOf([past!, fresh!])).toEqual([past]);
  }, 30_000);

  describe.runIf(onSplitLayout)("with Preprod on", () => {
    beforeEach(() => {
      state.on = true;
    });

    it("runs the recorded Mainnet tick while Preprod is open, and leaves the same bot's Preprod turns alone", async () => {
      await setPreprodControl("open");
      const owner = await createOwner("mainnet");
      // Older than Mainnet's, so a selection over both Networks takes them.
      const preprod = await seedEachKind({ ...owner, network: "preprod" }, 1, {
        olderBy: 1e9,
      });

      const { result, handedOn, claimed, sql } = await recordMainnetTick(owner);

      const observed = stable({ handedOn, claimed, result, sql });
      expectRecordedParity(
        observed,
        baselineValue(BASELINE, observed, ["split"]),
        {
          business: (value) =>
            withoutRecordedFields(value, sqlFieldsFor("turns-mainnet")),
        },
      );
      expect(await untouched(preprod)).toBe(KINDS.length);
    }, 30_000);

    it("starts Preprod's step after Mainnet's step has released its lock and sent its run event, then gives each Preprod selection its share", async () => {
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
      const mainnetCounts = {
        claimed: MAINNET_BATCH,
        reconciled: MAINNET_BATCH,
        expired: 2 * MAINNET_BATCH,
        interrupted: 0,
      };
      const from = coreLogEvents().length;
      let atPreprodStep: unknown;
      observePreprodStep(async () => {
        atPreprodStep = {
          mainnetLock: (await lockOf(MAINNET_LOCK_KEY))?.isLocked,
          mainnetRuns: runsOf(MAINNET_LOCK_KEY, from),
          handedOn: structuredClone(seen),
          claimed: await claimedOf(mainnet.stale),
        };
      });

      const tick = await runTick();

      expect(atPreprodStep).toEqual({
        mainnetLock: false,
        mainnetRuns: [
          {
            outcome: "completed",
            result: expect.objectContaining(mainnetCounts),
          },
        ],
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
      expect(tick.mainnet?.result).toMatchObject(mainnetCounts);
      expect(tick.mainnet?.result).not.toHaveProperty("preprod");
      expect(tick.preprod).toEqual({
        outcome: "completed",
        result: {
          claimed: PREPROD_SHARE,
          reconciled: PREPROD_SHARE,
          expired: 2 * PREPROD_SHARE,
          interrupted: 0,
        },
      });
      expect((await lockOf(PREPROD_LOCK_KEY))?.isLocked).toBe(false);
    }, 60_000);

    it("answers the next tick and claims Mainnet's turn while a Preprod drain is held; the Preprod step that finds Preprod's lock held writes nothing", async () => {
      await setPreprodControl("open");
      const preprodOwner = await createOwner("preprod");
      const mainnetOwner = await createOwner("mainnet");
      const [heldTurn] = await seedTurns(preprodOwner, "stale", 1);
      const [firstMainnet] = await seedTurns(mainnetOwner, "stale", 1);
      const entered = Promise.withResolvers<void>();
      const release = Promise.withResolvers<void>();
      const reconciled: string[] = [];
      vi.spyOn(sokoBotControlPlane, "reconcileTurn").mockImplementation(
        async (id) => {
          reconciled.push(id);
          if (id !== heldTurn) return;
          entered.resolve();
          await release.promise;
        },
      );
      const leaseOf = async (id: string) =>
        (await prisma.sokoBotTurn.findUniqueOrThrow({ where: { id } }))
          .leaseToken;

      const first = await startTick();
      try {
        expect(first.status).toBe(200);
        await entered.promise;
        // Mainnet's run is complete while Preprod's step is still running.
        expect(runsOf(MAINNET_LOCK_KEY, first.from)).toEqual([
          {
            outcome: "completed",
            result: expect.objectContaining({ claimed: 1, reconciled: 1 }),
          },
        ]);
        const heldLease = await leaseOf(heldTurn!);
        const heldLock = await lockOf(PREPROD_LOCK_KEY);
        expect(heldLock?.isLocked).toBe(true);
        const [nextMainnet] = await seedTurns(mainnetOwner, "stale", 1);
        const [nextPreprod] = await seedTurns(preprodOwner, "stale", 1);

        const second = await startTick();
        await second.settled();

        expect(second.status).toBe(200);
        expect(runsOf(MAINNET_LOCK_KEY, second.from)).toEqual([
          {
            outcome: "completed",
            result: expect.objectContaining({ claimed: 1, reconciled: 1 }),
          },
        ]);
        expect(reconciled).toEqual([firstMainnet, heldTurn, nextMainnet]);
        expect(await claimedOf([nextMainnet!])).toEqual([nextMainnet]);
        expect(runsOf(PREPROD_LOCK_KEY, first.from)).toEqual([]);
        expect(await claimedOf([nextPreprod!])).toEqual([]);
        expect(await leaseOf(heldTurn!)).toBe(heldLease);
        expect(await lockOf(PREPROD_LOCK_KEY)).toEqual(heldLock);
      } finally {
        release.resolve();
        await first.settled();
      }
      expect(runsOf(PREPROD_LOCK_KEY, first.from)).toEqual([
        {
          outcome: "completed",
          result: { ...NO_COUNTS, claimed: 1, reconciled: 1 },
        },
      ]);
    }, 45_000);

    it("keeps the Preprod step's run completed, with a warning and no claim, when Preprod's control read throws", async () => {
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
      observePreprodStep();
      const clean = await runTick();
      expect(clean.preprod?.result).toMatchObject({
        claimed: 2,
        reconciled: 2,
      });
      await unclaim([...mainnet, ...preprod]);

      state.control = () => {
        if (inPreprodStep.getStore()) throw new Error("injected control error");
      };
      expectCoreLog("warn", STEP_WARNING, 1);
      const tick = await runTick();

      expect(tick).toEqual({
        mainnet: clean.mainnet,
        preprod: { outcome: "completed", result: NO_COUNTS },
      });
      expect(await claimedOf(preprod)).toEqual([]);
    }, 30_000);

    it("keeps the Preprod step's run completed, with a warning, when any Preprod selection throws", async () => {
      await setPreprodControl("open");
      const preprod = await seedEachKind(await createOwner("preprod"), 2, {
        olderBy: 1e9,
      });
      const mainnet = await seedEachKind(await createOwner("mainnet"), 2);
      recordControlPlane();
      observePreprodStep();
      let selections = 0;
      let failing = 0;
      const findMany = prisma.sokoBotTurn.findMany.bind(prisma.sokoBotTurn);
      vi.spyOn(prisma.sokoBotTurn, "findMany").mockImplementation(((
        args: Prisma.SokoBotTurnFindManyArgs,
      ) => {
        selections += inPreprodStep.getStore() ? 1 : 0;
        return inPreprodStep.getStore() && selections === failing
          ? Promise.reject(new Error("injected selection error"))
          : findMany(args);
      }) as typeof prisma.sokoBotTurn.findMany);

      const clean = await runTick();
      const count = selections;
      expect(clean.mainnet?.outcome).toBe("completed");
      expect(clean.preprod?.result).toMatchObject({ claimed: 2, expired: 4 });
      // Every selection of the step is failed once, however many there are.
      expect(count).toBeGreaterThanOrEqual(KINDS.length);
      expectCoreLog("warn", STEP_WARNING, count);

      for (failing = 1; failing <= count; failing += 1) {
        await unclaim([...mainnet.stale, ...preprod.stale]);
        selections = 0;
        const tick = await runTick();
        expect(
          { mainnet: tick.mainnet, preprod: tick.preprod?.outcome },
          `Preprod selection ${failing}`,
        ).toEqual({ mainnet: clean.mainnet, preprod: "completed" });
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
      expect(clean.preprod?.result).toMatchObject({
        claimed: 2,
        reconciled: 2,
      });
      await unclaim([...mainnet, ...preprod]);
      seen.stale.length = 0;

      let preprodClaims = 0;
      state.claim = async (turn) => {
        if (turn.network !== "preprod") return;
        preprodClaims += 1;
        if (preprodClaims === 2) throw new Error("injected claim error");
      };
      expectCoreLog("warn", STEP_WARNING, 1);
      const tick = await runTick();

      expect(tick).toEqual({
        mainnet: clean.mainnet,
        preprod: {
          outcome: "completed",
          result: { ...NO_COUNTS, claimed: 1, reconciled: 1 },
        },
      });
      expect(seen.stale).toEqual([...mainnet, preprod[0]]);
      expect(await claimedOf(preprod)).toEqual([preprod[0]]);
    }, 30_000);

    it("counts a Preprod drain that throws as interrupted, in the Preprod step's own run", async () => {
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
        mainnet: clean.mainnet,
        preprod: {
          outcome: "completed",
          result: { claimed: 2, reconciled: 1, expired: 0, interrupted: 1 },
        },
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
      const otherGeneration = [
        ...(await seedTurns(owner, "stale", 2, {
          olderBy: 1e9,
          generation: GENERATION - 1,
        })),
        ...(await seedTurns(owner, "stale", 1, { generation: null })),
      ];
      const mainnet = await seedTurns(await createOwner("mainnet"), "stale", 2);
      const reconciled: string[] = [];
      vi.spyOn(sokoBotControlPlane, "reconcileTurn").mockImplementation(
        async (id) => {
          reconciled.push(id);
        },
      );

      const tick = await runTick();

      expect(tick.mainnet?.result).toMatchObject({ claimed: 2, reconciled: 2 });
      expect(tick.preprod).toEqual({ outcome: "completed", result: NO_COUNTS });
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

    it("leaves Preprod's turns alone while Preprod's control cannot be read", async () => {
      await setPreprodControl("paused");
      await prisma.syncMetadata.update({
        where: { key: PREPROD_GENERATION_KEY },
        data: { cursorId: "not a count" },
      });
      const owner = await createOwner("preprod");
      const turns = [
        ...(await seedTurns(owner, "stale", 1, { generation: GENERATION - 1 })),
        ...(await seedTurns(owner, "stale", 1, { generation: null })),
      ];
      expectCoreLog(
        "error",
        "Could not read the Preprod pause and generation",
        1,
      );

      const counts = await sokoBotTurnsSyncService.syncPreprodTurns({
        abortSignal: new AbortController().signal,
        shouldContinue: () => true,
        sokoBotIds: [owner.botId],
      });

      expect(counts).toEqual(NO_COUNTS);
      expect(
        await prisma.sokoBotTurn.count({
          where: {
            id: { in: turns },
            status: "RUNNING",
            leaseToken: UNCLAIMED,
          },
        }),
      ).toBe(turns.length);
    }, 30_000);

    it("takes only the named bots' Preprod turns, and none once asked to stop", async () => {
      await setPreprodControl("open");
      const named = await createOwner("preprod");
      const [namedTurn] = await seedTurns(named, "stale", 1);
      const overdue = await seedTurns(named, "overdue", 1);
      const [otherTurn] = await seedTurns(
        await createOwner("preprod"),
        "stale",
        1,
      );
      const seen = recordControlPlane();
      const input = {
        abortSignal: new AbortController().signal,
        sokoBotIds: [named.botId],
      };

      const stopped = await sokoBotTurnsSyncService.syncPreprodTurns({
        ...input,
        shouldContinue: () => false,
      });
      expect(stopped).toEqual(NO_COUNTS);
      expect(seen.overdue).toEqual([]);
      expect(await claimedOf([namedTurn!, otherTurn!])).toEqual([]);

      const counts = await sokoBotTurnsSyncService.syncPreprodTurns({
        ...input,
        shouldContinue: () => true,
      });
      expect(counts).toEqual({
        claimed: 1,
        reconciled: 1,
        expired: 1,
        interrupted: 0,
      });
      expect(seen.overdue).toEqual(overdue);
      expect(await claimedOf([namedTurn!, otherTurn!])).toEqual([namedTurn]);
    }, 30_000);
  });
});
