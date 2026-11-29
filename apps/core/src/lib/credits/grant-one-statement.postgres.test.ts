/**
 * The grant writer on a real PostgreSQL, on both layouts: today's layout runs
 * origin/main's Prisma nested create, the split layout one statement per grant
 * (`insertCreditGrant`: bucket with `ON CONFLICT DO NOTHING`, its Transaction
 * only from the bucket's RETURNING, parents checked with `EXISTS`). Each case
 * asserts the answer today's layout gives and the rows on both, from the
 * reproductions of the third review of #8607:
 * - a Polar replay against account deletion, in both lock orders;
 * - an invalid date caught by the caller after a valid grant;
 * - a Project that exists only in another, uncommitted transaction;
 * - two deliveries of one reference, the winner committing or rolling back;
 * - which parent rows a grant locks, and in which order.
 */
import { randomUUID } from "node:crypto";
import { CreditBucketReferenceType } from "@sokosumi/database";
import { PrismaRaw } from "@sokosumi/database/client";
import { CMO_SOKO_BOT_VERSION_IDS } from "@sokosumi/soko-bot";
import { Client, type Pool, type PoolClient } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { copyPostgresTestDatabase } from "@/test/postgres-database-copy";
import { onSplitLayout, testSchemaNames } from "@/test/split-layout";

/** Holds the first statement that matches, on whichever connection sends it. */
const hold = vi.hoisted(() => ({
  pools: [] as Pool[],
  gate: null as null | {
    match: (text: string) => boolean;
    reached: (pid: number) => void;
    release: Promise<void>;
  },
}));

vi.unmock("@/lib/db/prisma");
vi.mock("@vercel/functions", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@vercel/functions")>();
  return {
    ...actual,
    waitUntil: vi.fn(),
    attachDatabasePool: (pool: Pool) => {
      hold.pools.push(pool);
      pool.on("connect", (client: PoolClient) => {
        const send = client.query.bind(client) as (...a: unknown[]) => unknown;
        (client as { query: unknown }).query = (...args: unknown[]) => {
          const first = args[0] as string | { text?: string };
          const text = typeof first === "string" ? first : (first?.text ?? "");
          const gate = hold.gate;
          if (gate?.match(text)) {
            hold.gate = null;
            return (async () => {
              const { rows } = (await send(
                "SELECT pg_backend_pid() AS pid",
              )) as { rows: Array<{ pid: number }> };
              gate.reached(rows[0]?.pid ?? 0);
              await gate.release;
              return await send(...args);
            })();
          }
          return send(...args);
        };
      });
      actual.attachDatabasePool(pool);
    },
  };
});

const enabled =
  process.env.RUN_DATABASE_INTEGRATION_TESTS === "true" &&
  process.env.DATABASE_URL?.startsWith("postgres");

/** The grant's write on either layout: Prisma's first INSERT, or the one statement. */
const GRANT_WRITE = (text: string) =>
  /INSERT INTO "[^"]+"\."Transaction"/.test(text);

function gateNext(match: (text: string) => boolean) {
  let reached: (pid: number) => void = () => {};
  let release: () => void = () => {};
  const pid = new Promise<number>((resolve) => {
    reached = resolve;
  });
  hold.gate = {
    match,
    reached,
    release: new Promise<void>((resolve) => {
      release = resolve;
    }),
  };
  return { pid, release };
}

function settle<T>(work: Promise<T>) {
  return work.then(
    (value) => ({ value }) as const,
    (error: unknown) => ({ error }) as const,
  );
}

function codeOf(error: unknown) {
  return (error as { code?: string } | undefined)?.code;
}

describe.runIf(enabled)(
  "One statement per grant on the split layout, today's answers on both",
  () => {
    const schemas = testSchemaNames();
    const shared = `"${schemas.DATABASE_SCHEMA_SHARED}"`;
    const mainnet = `"${schemas.DATABASE_SCHEMA_MAINNET}"`;
    let copy: Awaited<ReturnType<typeof copyPostgresTestDatabase>>;
    let observer: Client;
    let core: Awaited<ReturnType<typeof loadCore>>;

    async function loadCore() {
      const [prismaMod, scopeMod, grantMod, polarMod, deletionMod] =
        await Promise.all([
          import("@/lib/db/prisma"),
          import("@/lib/db/network-scope"),
          import("@/lib/credits/grant"),
          import("@/services/polar-credit-grant.service"),
          import("@/helpers/user-deletion-tasks"),
        ]);
      return {
        prisma: prismaMod.default,
        scope: scopeMod.createNetworkScope("mainnet"),
        grant: grantMod.grant,
        grantPolarCredits: polarMod.grantPolarCredits,
        prepareTasksForUserDeletion: deletionMod.prepareTasksForUserDeletion,
      };
    }

    beforeAll(async () => {
      const source =
        process.env.POSTGRES_TEST_TEMPLATE_URL ?? process.env.DATABASE_URL;
      if (!source) throw new Error("Missing DATABASE_URL");
      copy = await copyPostgresTestDatabase(source, "credit_grant_test");
      vi.stubEnv("TZ", "UTC");
      vi.stubEnv("DATABASE_URL", copy.url);
      vi.stubEnv("DATABASE_URL_UNPOOLED", copy.url);
      observer = new Client({ connectionString: copy.url });
      await observer.connect();
      core = await loadCore();
    }, 120_000);

    afterAll(async () => {
      await observer?.end();
      await Promise.all(hold.pools.map((pool) => pool.end()));
      vi.unstubAllEnvs();
      await copy?.drop();
    }, 120_000);

    async function makeFixture() {
      const userId = randomUUID();
      const organizationId = `org-one-${randomUUID()}`;
      const now = new Date();
      await core.prisma.user.create({
        data: {
          id: userId,
          name: "Grant owner",
          email: `${userId}@example.test`,
          emailVerified: true,
          createdAt: now,
          updatedAt: now,
        },
      });
      await core.prisma.organization.create({
        data: {
          id: organizationId,
          name: "Grant org",
          slug: organizationId,
          members: { create: { userId, role: "owner" } },
        },
      });
      const workspace = await core.prisma.workspace.create({
        data: { organizationId },
        select: { id: true },
      });
      await core.prisma.workspace.create({ data: { userId } });
      const project = await core.prisma.project.create({
        data: { workspaceId: workspace.id, name: "Grant project" },
        select: { id: true },
      });
      return {
        userId,
        organizationId,
        workspaceId: workspace.id,
        projectId: project.id,
      };
    }

    type Fixture = Awaited<ReturnType<typeof makeFixture>>;

    function polarGrant(
      tx: Parameters<typeof core.grant>[0]["tx"],
      f: Fixture,
      referenceId: string,
      overrides: { projectId?: string; expiresAt?: Date } = {},
    ) {
      return core.grant({
        kind: "polar",
        scope: core.scope,
        tx,
        cents: 701n,
        organizationId: f.organizationId,
        projectId: overrides.projectId ?? f.projectId,
        referenceId,
        referenceType: CreditBucketReferenceType.PROJECT_TOP_UP,
        note: "Top-up",
        expiresAt: overrides.expiresAt ?? new Date("2030-01-01T00:00:00Z"),
        wakeTasks: false,
      });
    }

    /** Every bucket of a reference, with its Transaction joined: no orphan either way. */
    async function ledgerOf(referenceId: string) {
      const { rows } = await observer.query<{
        amount: string;
        transactionAmount: string | null;
      }>(
        `SELECT b.amount::text AS amount, t.amount::text AS "transactionAmount"
         FROM ${mainnet}.credit_bucket b
         LEFT JOIN ${mainnet}."Transaction" t ON t.id = b."sourceTransactionId"
         WHERE b."referenceId" = $1`,
        [referenceId],
      );
      return rows;
    }

    async function transactionsOf(organizationId: string) {
      const { rows } = await observer.query<{ n: number }>(
        `SELECT count(*)::int AS n FROM ${mainnet}."Transaction" WHERE "organizationId" = $1`,
        [organizationId],
      );
      return rows[0]?.n ?? 0;
    }

    async function waitUntilBlockedBy(pid: number) {
      for (let attempt = 0; attempt < 400; attempt++) {
        const { rows } = await observer.query<{ query: string }>(
          `SELECT query FROM pg_stat_activity
           WHERE datname = current_database() AND $1::int = ANY(pg_blocking_pids(pid))`,
          [pid],
        );
        if (rows[0]) return rows[0].query;
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      throw new Error(`No backend waited for ${pid}`);
    }

    /** True when another session can lock the row FOR UPDATE right now. */
    async function lockable(table: string, id: string) {
      const probe = new Client({ connectionString: copy.url });
      await probe.connect();
      try {
        await probe.query("BEGIN");
        await probe.query(
          `SELECT 1 FROM ${table} WHERE id = $1 FOR UPDATE NOWAIT`,
          [id],
        );
        return true;
      } catch (error) {
        if (codeOf(error) === "55P03") return false;
        throw error;
      } finally {
        await probe.query("ROLLBACK");
        await probe.end();
      }
    }

    async function makeCusoFixture() {
      const f = await makeFixture();
      const creator = randomUUID();
      await core.prisma.user.create({
        data: {
          id: creator,
          name: "Cuso creator",
          email: `${creator}@example.test`,
          emailVerified: true,
          createdAt: new Date(),
          updatedAt: new Date(),
        },
      });
      await core.prisma.sokoBot.create({
        data: {
          workspaceId: f.workspaceId,
          projectId: f.projectId,
          createdByUserId: creator,
          versionId: CMO_SOKO_BOT_VERSION_IDS[0],
          name: "Cuso",
        },
      });
      await core.prisma.task.create({
        data: {
          name: "Cuso project task",
          status: "DRAFT",
          ownerId: creator,
          creatorUserId: f.userId,
          organizationId: f.organizationId,
          workspaceId: f.workspaceId,
          projectId: f.projectId,
        },
      });
      const subscription = await core.prisma.polarSubscription.create({
        data: {
          kind: "CMO",
          organizationId: f.organizationId,
          projectId: f.projectId,
          polarSubscriptionId: `sub_${randomUUID()}`,
          polarProductId: "prod_one_statement",
          tier: "growth",
          interval: "month",
          status: "active",
          currentPeriodStart: new Date(),
          currentPeriodEnd: new Date("2030-01-01T00:00:00Z"),
          polarEventAt: new Date(),
        },
        select: { id: true },
      });
      const referenceId = `ord_${randomUUID()}:0`;
      const pay = () =>
        core.grantPolarCredits({
          scope: core.scope,
          amount: 701n,
          expiresAt: new Date("2030-01-01T00:00:00Z"),
          organizationId: f.organizationId,
          projectId: f.projectId,
          referenceId,
          referenceNote: "Top-up",
          referenceType: CreditBucketReferenceType.PROJECT_TOP_UP,
          subscription: { subscriptionRowId: subscription.id },
        });
      return { ...f, creator, referenceId, pay };
    }

    async function userExists(id: string) {
      const { rows } = await observer.query<{ n: number }>(
        `SELECT count(*)::int AS n FROM ${shared}."user" WHERE id = $1`,
        [id],
      );
      return rows[0]?.n ?? 0;
    }

    it("answers a Polar replay already_granted and lets account deletion finish when the replay holds the Cuso first", async () => {
      const f = await makeCusoFixture();
      expect(await f.pay()).toBe("granted");

      const gate = gateNext(GRANT_WRITE);
      const replay = settle(f.pay());
      const replayPid = await gate.pid;
      const deletion = settle(
        core.prepareTasksForUserDeletion(f.creator, core.prisma),
      );
      try {
        // The deletion has its User, Workspaces and Projects and waits for the Cuso.
        await waitUntilBlockedBy(replayPid);
      } finally {
        gate.release();
      }

      expect(await replay).toEqual({ value: "already_granted" });
      expect(await deletion).toEqual({ value: undefined });
      expect(await userExists(f.creator)).toBe(0);
      expect(await ledgerOf(f.referenceId)).toEqual([
        { amount: "701", transactionAmount: "701" },
      ]);
    }, 30_000);

    it("answers a Polar replay already_granted and lets account deletion finish when the deletion holds the Projects first", async () => {
      const f = await makeCusoFixture();
      expect(await f.pay()).toBe("granted");

      const gate = gateNext((text) =>
        /^\s*DELETE FROM "[^"]+"\."user"/.test(text),
      );
      const deletion = settle(
        core.prepareTasksForUserDeletion(f.creator, core.prisma),
      );
      await gate.pid;
      // The deletion holds the creator, the Workspaces and the Project rows:
      // a replay that needed a Project lock would wait here, and then deadlock
      // with the deletion's update of the Cuso.
      const replay = await settle(f.pay());
      gate.release();

      expect(replay).toEqual({ value: "already_granted" });
      expect(await deletion).toEqual({ value: undefined });
      expect(await userExists(f.creator)).toBe(0);
      expect(await ledgerOf(f.referenceId)).toHaveLength(1);
    }, 30_000);

    it("writes no row for a grant with an invalid date that the caller catches, and keeps the transaction and the earlier grant", async () => {
      const f = await makeFixture();
      const kept = `ord_${randomUUID()}:0`;
      const refused = `ord_${randomUUID()}:0`;
      let caught: unknown;

      const following = await core.prisma.$transaction(async (tx) => {
        await polarGrant(tx, f, kept);
        caught = await polarGrant(tx, f, refused, {
          expiresAt: new Date(Number.NaN),
        }).catch((error: unknown) => error);
        return await tx.$queryRaw<Array<{ ok: number }>>`SELECT 1 AS ok`;
      });

      expect(caught).toBeInstanceOf(PrismaRaw.PrismaClientValidationError);
      expect(String((caught as Error).message)).toContain(
        "Invalid value for argument `expiresAt`: Provided Date object is invalid. Expected Date.",
      );
      expect(following).toEqual([{ ok: 1 }]);
      expect(await ledgerOf(kept)).toEqual([
        { amount: "701", transactionAmount: "701" },
      ]);
      expect(await ledgerOf(refused)).toEqual([]);
      expect(await transactionsOf(f.organizationId)).toBe(1);
    }, 30_000);

    it("never answers a duplicate for a reference with no bucket while its Project is still uncommitted elsewhere", async () => {
      const f = await makeFixture();
      const projectId = randomUUID();
      const referenceId = `ord_${randomUUID()}:0`;
      const other = new Client({ connectionString: copy.url });
      await other.connect();
      try {
        await other.query("BEGIN");
        await other.query(
          `INSERT INTO ${shared}.project (id, "workspaceId", name, "createdAt", "updatedAt")
           VALUES ($1, $2, 'Late project', now(), now())`,
          [projectId, f.workspaceId],
        );

        const answer = await settle(
          core.prisma.$transaction((tx) =>
            polarGrant(tx, f, referenceId, { projectId }),
          ),
        );
        expect("error" in answer && codeOf(answer.error)).toBe("P2003");
        expect(
          "error" in answer &&
            (
              answer.error as {
                meta?: {
                  driverAdapterError?: {
                    cause?: { constraint?: { index?: string } };
                  };
                };
              }
            ).meta?.driverAdapterError?.cause?.constraint?.index,
        ).toBe("credit_bucket_projectId_fkey");
        expect(await ledgerOf(referenceId)).toEqual([]);

        await other.query("COMMIT");
      } finally {
        await other.end();
      }

      const retried = await core.prisma.$transaction((tx) =>
        polarGrant(tx, f, referenceId, { projectId }),
      );
      expect(retried).toEqual({ outcome: "granted", bucketId: null });
      expect(await ledgerOf(referenceId)).toHaveLength(1);
    }, 30_000);

    it("answers a taken reference with a missing Project as a duplicate, as Prisma's key check comes before the Project's", async () => {
      const f = await makeFixture();
      const referenceId = `ord_${randomUUID()}:0`;
      await core.prisma.$transaction((tx) => polarGrant(tx, f, referenceId));

      const answer = await settle(
        core.prisma.$transaction((tx) =>
          polarGrant(tx, f, referenceId, { projectId: randomUUID() }),
        ),
      );
      expect("error" in answer && codeOf(answer.error)).toBe("P2002");
      expect(await ledgerOf(referenceId)).toHaveLength(1);
      expect(await transactionsOf(f.organizationId)).toBe(1);
    }, 30_000);

    for (const winner of ["commits", "rolls back"] as const) {
      it(`lets the second delivery of one reference wait for the first and then answer by it when the first ${winner}`, async () => {
        const f = await makeFixture();
        const referenceId = `ord_${randomUUID()}:0`;
        // The first delivery is held at its COMMIT or ROLLBACK, its bucket written.
        const endGate = gateNext((text) =>
          (winner === "commits" ? /^\s*COMMIT\b/i : /^\s*ROLLBACK\b/i).test(
            text,
          ),
        );
        const first = settle(
          core.prisma.$transaction(async (tx) => {
            await polarGrant(tx, f, referenceId);
            if (winner === "rolls back") {
              throw new Error("first delivery fails after its grant");
            }
          }),
        );
        const firstPid = await endGate.pid;

        const second = settle(
          core.prisma.$transaction(async (tx) => {
            const answer = await settle(polarGrant(tx, f, referenceId));
            const [row] = await tx.$queryRaw<
              Array<{ ok: number }>
            >`SELECT 1 AS ok`;
            return { answer, following: row?.ok };
          }),
        );
        await waitUntilBlockedBy(firstPid);
        endGate.release();
        await first;
        const result = await second;

        if (winner === "commits") {
          if (onSplitLayout) {
            // The loser's statement waited, then did nothing: P2002, and its
            // transaction goes on.
            expect(
              "value" in result &&
                codeOf(
                  "error" in result.value.answer
                    ? result.value.answer.error
                    : undefined,
                ),
            ).toBe("P2002");
            expect("value" in result && result.value.following).toBe(1);
          } else {
            // Prisma's insert fails on the key and aborts the transaction.
            expect("error" in result).toBe(true);
          }
        } else {
          expect(result).toEqual({
            value: {
              answer: { value: { outcome: "granted", bucketId: null } },
              following: 1,
            },
          });
        }
        expect(await ledgerOf(referenceId)).toEqual([
          { amount: "701", transactionAmount: "701" },
        ]);
        expect(await transactionsOf(f.organizationId)).toBe(1);
      }, 30_000);
    }

    it("lets the second of two Polar deliveries answer already_granted while the first is still uncommitted", async () => {
      const f = await makeCusoFixture();
      const commitGate = gateNext((text) => /^\s*COMMIT\b/i.test(text));
      const first = settle(f.pay());
      const firstPid = await commitGate.pid;
      const second = settle(f.pay());
      await waitUntilBlockedBy(firstPid);
      commitGate.release();

      expect(await first).toEqual({ value: "granted" });
      expect(await second).toEqual({ value: "already_granted" });
      expect(await ledgerOf(f.referenceId)).toHaveLength(1);
    }, 30_000);

    it("locks the owner before the Project and nothing else, as Prisma's nested create does", async () => {
      const f = await makeFixture();
      const existing = `ord_${randomUUID()}:0`;
      await core.prisma.$transaction((tx) => polarGrant(tx, f, existing));
      const { rows } = await observer.query<{ id: string }>(
        `SELECT id FROM ${mainnet}.credit_bucket WHERE "referenceId" = $1`,
        [existing],
      );
      const existingBucketId = rows[0]?.id ?? "";

      // Held at COMMIT: the grant's locks are all taken.
      const commitGate = gateNext((text) => /^\s*COMMIT\b/i.test(text));
      const fresh = settle(
        core.prisma.$transaction((tx) =>
          polarGrant(tx, f, `ord_${randomUUID()}:0`),
        ),
      );
      await commitGate.pid;
      try {
        expect({
          user: await lockable(`${shared}."user"`, f.userId),
          organization: await lockable(
            `${shared}.organization`,
            f.organizationId,
          ),
          project: await lockable(`${shared}.project`, f.projectId),
          otherBucket: await lockable(
            `${mainnet}.credit_bucket`,
            existingBucketId,
          ),
        }).toEqual({
          user: true,
          organization: false,
          project: false,
          otherBucket: true,
        });
      } finally {
        commitGate.release();
      }
      expect(await fresh).toEqual({
        value: { outcome: "granted", bucketId: null },
      });

      // The owner first: with the Organization held, the waiting grant holds
      // no Project lock; with the Project held, it holds the Organization.
      for (const held of ["organization", "project"] as const) {
        const holder = new Client({ connectionString: copy.url });
        await holder.connect();
        try {
          await holder.query("BEGIN");
          const { rows: pidRows } = await holder.query<{ pid: number }>(
            "SELECT pg_backend_pid() AS pid",
          );
          await holder.query(
            `SELECT 1 FROM ${shared}.${held} WHERE id = $1 FOR UPDATE`,
            [held === "organization" ? f.organizationId : f.projectId],
          );
          const waiting = settle(
            core.prisma.$transaction((tx) =>
              polarGrant(tx, f, `ord_${randomUUID()}:0`),
            ),
          );
          await waitUntilBlockedBy(pidRows[0]?.pid ?? 0);
          if (held === "organization") {
            expect(await lockable(`${shared}.project`, f.projectId)).toBe(true);
          } else {
            expect(
              await lockable(`${shared}.organization`, f.organizationId),
            ).toBe(false);
          }
          await holder.query("COMMIT");
          expect(await waiting).toEqual({
            value: { outcome: "granted", bucketId: null },
          });
        } finally {
          await holder.end();
        }
      }
    }, 60_000);

    it.runIf(onSplitLayout)(
      "takes no lock for a reference already granted, so a replay never waits on a parent row",
      async () => {
        const f = await makeFixture();
        const referenceId = `ord_${randomUUID()}:0`;
        await core.prisma.$transaction((tx) => polarGrant(tx, f, referenceId));

        const holder = new Client({ connectionString: copy.url });
        await holder.connect();
        try {
          await holder.query("BEGIN");
          await holder.query(
            `SELECT 1 FROM ${shared}.organization WHERE id = $1 FOR UPDATE`,
            [f.organizationId],
          );
          await holder.query(
            `SELECT 1 FROM ${shared}.project WHERE id = $1 FOR UPDATE`,
            [f.projectId],
          );
          const answer = await settle(
            core.prisma.$transaction((tx) => polarGrant(tx, f, referenceId), {
              timeout: 5_000,
            }),
          );
          expect("error" in answer && codeOf(answer.error)).toBe("P2002");
        } finally {
          await holder.query("ROLLBACK");
          await holder.end();
        }
        expect(await transactionsOf(f.organizationId)).toBe(1);
      },
      30_000,
    );
  },
);
