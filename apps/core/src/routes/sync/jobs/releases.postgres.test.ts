/**
 * Two releases of Core at once on one database (slice 23-3b, PR 2, test 11):
 * this file is run by two processes together, each on its own checkout
 * (`origin/main` and this head, in both roles), and they meet through a gate
 * table. It imports nothing this slice added, so it runs unchanged on either
 * release.
 *
 * Mainnet's Job tick starts from one half-drained purchase diff cursor:
 *
 * 1. Both releases' ticks at once: one answers 200 and runs, the other 409.
 * 2. Each order of one tick per release (old then new, new then old), and
 *    each with the first tick a replay (`?replay=true`): the first tick
 *    leaves the same cursor whichever release ran it, and the second tick
 *    asks the node for the same next page.
 *
 * The node serves one page a tick (its next request fails), so a tick
 * stops with its cursor parked. Both processes run their ticks at one clock
 * (`at` of the gate), so a cursor's horizon is the same on both.
 *
 * Opt-in: only with RELEASE_OVERLAP_ROLE (`holder` or `other`), the same
 * RELEASE_OVERLAP_RUN in both processes, and RELEASE_OVERLAP_OUT for each
 * process's answers. The database itself, no per-worker copy.
 */

import { writeFileSync } from "node:fs";
import { err, ok } from "neverthrow";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { networkCursorKey } from "@/lib/network";
import { PURCHASE_DIFF_SYNC_METADATA_KEY } from "@/services/job-purchase-diff.service";

// Before any import reads the environment.
await vi.hoisted(async () => {
  const { isSplitLayout } = await import("@/test/split-layout-pending");
  vi.stubEnv(
    "NETWORK_PREPROD_ENABLED",
    isSplitLayout(process.env) ? "true" : "false",
  );
  vi.stubEnv("NETWORK", "Mainnet");
  vi.stubEnv("CRON_SECRET", "release-overlap-cron");
  // Both ticks run at the gate's clock; an hour covers the file.
  vi.stubEnv("LOCK_TIMEOUT", "3600000");
});

const ROLE = process.env.RELEASE_OVERLAP_ROLE as "holder" | "other" | undefined;
const RUN = process.env.RELEASE_OVERLAP_RUN ?? "";
const OTHER = ROLE === "holder" ? "other" : "holder";

const outside = vi.hoisted(() => ({
  background: [] as Promise<unknown>[],
  /** This process's diff requests of the current tick, as sent. */
  requests: [] as { since: string; cursorId: string | null }[],
  /** The feed's rows, in the node's order; set from the gate. */
  feed: [] as { id: string; changedAt: Date }[],
  /** Before the node answers a tick's first request, wait for this. */
  beforeAnswer: null as null | (() => Promise<unknown>),
}));
vi.mock("@vercel/functions", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@vercel/functions")>()),
  waitUntil: (promise: Promise<unknown>) => {
    outside.background.push(promise);
  },
}));
vi.mock("@sentry/node", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@sentry/node")>()),
  captureException: vi.fn(),
  captureCheckIn: vi.fn(() => "check-in"),
}));
vi.mock("@/clients/masumi", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/clients/masumi")>()),
  masumiClients: () => ({
    payment: {
      // Inclusive of the cursor's row, as the node pages: the rows from
      // (since, cursorId) on, `limit` of them; a tick's second request fails.
      getPurchasesDiff: async (
        since: Date,
        cursorId: string | null,
        limit: number,
      ) => {
        outside.requests.push({ since: since.toISOString(), cursorId });
        const wait = outside.beforeAnswer;
        outside.beforeAnswer = null;
        await wait?.();
        if (outside.requests.length > 1)
          return err({
            hasNodeErrorEnvelope: true,
            message: "purchase-diff 503",
            status: 503,
          });
        const from = outside.feed.findIndex(
          (row) =>
            row.changedAt.getTime() > since.getTime() ||
            (row.changedAt.getTime() === since.getTime() &&
              row.id >= (cursorId ?? "")),
        );
        const rows = from === -1 ? [] : outside.feed.slice(from, from + limit);
        return ok(
          rows.map((row) => ({
            id: row.id,
            blockchainIdentifier: `chain-${row.id}`,
            nextActionOrOnChainStateOrResultLastChangedAt: row.changedAt,
          })),
        );
      },
      getPurchaseByBlockchainIdentifier: async () => err("not found"),
    },
  }),
}));

import { Hono } from "hono";

import prisma from "@/lib/db/prisma";
import mount from "@/routes/sync/jobs/get";
import { takeCoreLogFailures } from "@/test/core-log";

const enabled =
  ROLE !== undefined &&
  process.env.RUN_DATABASE_INTEGRATION_TESTS === "true" &&
  Boolean(process.env.DATABASE_URL?.startsWith("postgres"));

const CASE_TIMEOUT = 120_000;
const KEY = networkCursorKey("mainnet", PURCHASE_DIFF_SYNC_METADATA_KEY);
const LOCK_KEY = "jobs-sync";
const HOUR = 3_600_000;
const answers: Record<string, unknown> = {};
/** Which release this process runs: the new one has Preprod's Job route. */
let release: "old" | "new";
/** The clock both processes tick at, to the second. */
let at: Date;

const sync = new Hono();
mount(sync);
const app = new Hono().route("/sync", sync);
const auth = { headers: { authorization: "Bearer release-overlap-cron" } };

async function step(name: string, value = "") {
  await prisma.$executeRawUnsafe(
    `INSERT INTO release_overlap_gate (run, step, value) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING`,
    RUN,
    name,
    value,
  );
}
async function stepped(name: string, timeoutMs = 60_000) {
  // A monotonic clock: a tick waits here while it fakes Date.
  const until = performance.now() + timeoutMs;
  while (performance.now() < until) {
    const rows = await prisma.$queryRawUnsafe<{ value: string }[]>(
      `SELECT value FROM release_overlap_gate WHERE run = $1 AND step = $2`,
      RUN,
      name,
    );
    if (rows[0]) return rows[0].value;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error(`Gate step ${name} never came`);
}
/** This process's answer of a case to the other one, and both, in role order. */
async function exchange<T>(name: string, mine: T): Promise<[T, T]> {
  await step(`${name}-${ROLE}`, JSON.stringify(mine));
  const theirs = JSON.parse(await stepped(`${name}-${OTHER}`)) as T;
  return ROLE === "holder" ? [mine, theirs] : [theirs, mine];
}
async function settle() {
  while (outside.background.length > 0) {
    await Promise.allSettled(outside.background.splice(0));
  }
}

/**
 * The half-drained cursor every case starts from: parked on the feed's
 * tenth row, its horizon past the feed's end. Written by the holder.
 */
async function resetCursor() {
  const row = outside.feed[9];
  if (!row) throw new Error("No feed");
  const cursorId = JSON.stringify({
    changedAt: row.changedAt.toISOString(),
    cursorId: row.id,
    stableThrough: new Date(at.getTime() - HOUR).toISOString(),
    version: 1,
  });
  const lastSyncedAt = new Date(at.getTime() - 4 * HOUR);
  await prisma.syncMetadata.upsert({
    where: { key: KEY },
    create: { key: KEY, cursorId, lastSyncedAt },
    update: { cursorId, lastSyncedAt },
  });
  await prisma.lock.update({
    where: { key: LOCK_KEY },
    data: { isLocked: false, lockedAt: null, lockedBy: null },
  });
}

/**
 * One tick of this release at the gate's clock: its answer and what it
 * asked. `answered` runs once the tick has its HTTP answer.
 */
async function tick(replay = false, answered?: () => Promise<void>) {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(at);
  try {
    outside.requests.length = 0;
    const response = await app.request(
      `/sync/jobs${replay ? "?replay=true" : ""}`,
      auth,
    );
    await answered?.();
    await settle();
    return { status: response.status, requests: [...outside.requests] };
  } finally {
    vi.useRealTimers();
  }
}

async function cursor() {
  const row = await prisma.syncMetadata.findUniqueOrThrow({
    where: { key: KEY },
  });
  return { cursorId: row.cursorId, lastSyncedAt: row.lastSyncedAt };
}

describe.runIf(enabled)(`two releases' Job ticks at once, ${ROLE}`, () => {
  beforeAll(async () => {
    const probe = await app.request("/sync/preprod/jobs", auth);
    release = probe.status === 404 ? "old" : "new";
    await settle();
    // One CREATE, by the holder: two at once can collide on the type name.
    if (ROLE === "holder") {
      await prisma.$executeRawUnsafe(
        `CREATE TABLE IF NOT EXISTS release_overlap_gate (run text, step text, value text, PRIMARY KEY (run, step))`,
      );
      // The cron's lock row exists before the two crons meet: its first
      // creation under a race is not this proof.
      await prisma.lock.upsert({
        where: { key: LOCK_KEY },
        create: { key: LOCK_KEY },
        update: {},
      });
      await step(
        "at",
        new Date(Math.floor(Date.now() / 1000) * 1000).toISOString(),
      );
    } else
      for (let tries = 0; ; tries += 1) {
        const [gate] = await prisma.$queryRawUnsafe<{ name: string | null }[]>(
          `SELECT to_regclass('release_overlap_gate')::text AS name`,
        );
        if (gate?.name) break;
        if (tries > 3_000) throw new Error("The gate table never came");
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
    at = new Date(await stepped("at"));
    // 45 rows, a second apart, the first three hours before the clock.
    outside.feed = Array.from({ length: 45 }, (_, n) => ({
      id: `feed-${String(n + 1).padStart(2, "0")}`,
      changedAt: new Date(at.getTime() - 3 * HOUR + n * 1000),
    }));
    const [holder, other] = await exchange("release", release);
    expect([holder, other].sort()).toEqual(["new", "old"]);
  }, CASE_TIMEOUT);

  afterAll(() => {
    writeFileSync(
      process.env.RELEASE_OVERLAP_OUT ?? "/dev/null",
      `${JSON.stringify({ role: ROLE, release, ...answers }, null, 2)}\n`,
    );
  });

  it(
    "lets one tick of the two run from the half-drained cursor, the other answers 409",
    async () => {
      if (ROLE === "holder") {
        await resetCursor();
        await step("together-ready");
      } else await stepped("together-ready");
      await exchange("together-set", true);
      // The tick that runs holds its lock until the other has its answer.
      outside.beforeAnswer = () => stepped(`together-answered-${OTHER}`);
      const mine = await tick(false, () => step(`together-answered-${ROLE}`));
      outside.beforeAnswer = null;
      const [holder, other] = await exchange("together", {
        release,
        ...mine,
      });
      answers.together = { holder, other };
      const ran = [holder, other].filter(({ status }) => status === 200);
      expect([holder.status, other.status].sort()).toEqual([200, 409]);
      expect(ran).toHaveLength(1);
      // The one that ran asked for the cursor's page, then failed on the next.
      expect(ran[0]?.requests).toHaveLength(2);
      const refused = [holder, other].find(({ status }) => status === 409);
      expect(refused?.requests).toEqual([]);
      answers.togetherCursor = await cursor();
      // Both read the cursor before the holder resets it for the next case.
      await exchange("together-read", true);
      expect(takeCoreLogFailures()).toEqual([]);
    },
    CASE_TIMEOUT,
  );

  for (const replay of [false, true]) {
    it(
      `leaves the same cursor and asks for the same next page, old then new and new then old${replay ? ", the first tick a replay" : ""}`,
      async () => {
        const name = replay ? "replay" : "plain";
        const rounds: Record<string, unknown> = {};
        for (const first of ["old", "new"] as const) {
          const round = `${name}-${first}-first`;
          if (ROLE === "holder") {
            await resetCursor();
            await step(`${round}-ready`);
          } else await stepped(`${round}-ready`);
          if (release === first) {
            const firstTick = await tick(replay);
            await step(
              `${round}-first`,
              JSON.stringify({ ...firstTick, cursor: await cursor() }),
            );
            await stepped(`${round}-second`);
          } else {
            await stepped(`${round}-first`);
            const secondTick = await tick();
            await step(
              `${round}-second`,
              JSON.stringify({ ...secondTick, cursor: await cursor() }),
            );
          }
          rounds[first] = {
            first: JSON.parse(await stepped(`${round}-first`)),
            second: JSON.parse(await stepped(`${round}-second`)),
          };
        }
        answers[name] = rounds;
        const { old, new: head } = rounds as Record<
          "old" | "new",
          { first: unknown; second: unknown }
        >;
        // The first tick's request and cursor, and the second tick's next
        // page and cursor, whichever release ran which.
        expect(head.first).toEqual(old.first);
        expect(head.second).toEqual(old.second);
        for (const ticked of [old.first, old.second])
          expect((ticked as { status: number }).status).toBe(200);
        expect(takeCoreLogFailures()).toEqual([]);
      },
      CASE_TIMEOUT,
    );
  }
});
