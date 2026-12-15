/**
 * The Calendar scope lock beside inserts that reference the same Workspace and
 * Project, on separate connections of a real PostgreSQL.
 *
 * A burst of image jobs in one workspace (2026-12-10, SOKOSUMI-CORE-5V, 5W,
 * 5X) ran three writers on the same two rows:
 *
 * - a Calendar writer (a Social post edit) locks the Workspace, then the
 *   Project;
 * - an image job or asset insert takes KEY SHARE on the Project, then on the
 *   Workspace: the order its foreign keys fire in, read from the catalog below;
 * - a Jev admission inserts its row, which takes KEY SHARE on the Workspace,
 *   while it holds the one advisory lock every admission needs.
 *
 * With the Calendar lock taken FOR UPDATE the first two close a cycle
 * (`40P01`), and the admission waits for the Workspace row with the global
 * admission lock held until its transaction expires. Each case here runs the
 * old statement as the control, so a schedule that stops reproducing the
 * failure fails the test, and then `lockCalendarScope` itself.
 *
 * RUN_DATABASE_INTEGRATION_TESTS=true DATABASE_URL=… pnpm --filter core test src/helpers/calendar-locks.postgres.test.ts
 */
import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { sharedTable } from "@sokosumi/database/sql-tables";
import { Client } from "pg";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";

import { lockCalendarScope } from "@/helpers/calendar-locks";
import prisma from "@/lib/db/prisma";
import { resolveScopeEpoch } from "@/lib/files/evidence-scope";
import { admitJevRequest } from "@/lib/files/jev-admission";

const url = process.env.DATABASE_URL;
const enabled =
  process.env.RUN_DATABASE_INTEGRATION_TESTS === "true" &&
  Boolean(url?.startsWith("postgres"));

const workspaceTable = sharedTable("workspace").sql;
const projectTable = sharedTable("project").sql;

let userId: string;
let workspaceId: string;
let projectId: string;
const clients: Client[] = [];

/** A connection of its own, with a short deadlock timeout so a cycle ends fast. */
async function connect(): Promise<Client> {
  const client = new Client({ connectionString: url });
  await client.connect();
  await client.query("SET deadlock_timeout = '200ms'");
  clients.push(client);
  return client;
}

async function backendPid(client: Client): Promise<number> {
  const { rows } = await client.query<{ pid: number }>(
    "SELECT pg_backend_pid() AS pid",
  );
  return rows[0]!.pid;
}

/** Resolves once that backend waits for a lock; fails when it never does. */
async function waitsForLock(pid: number): Promise<void> {
  const monitor = await connect();
  for (let attempt = 0; attempt < 100; attempt += 1) {
    const { rows } = await monitor.query(
      "SELECT 1 FROM pg_stat_activity WHERE pid = $1 AND wait_event_type = 'Lock'",
      [pid],
    );
    if (rows.length === 1) return;
    await delay(20);
  }
  throw new Error("The statement never waited for a lock");
}

/** The old Calendar lock: both rows FOR UPDATE, Workspace first. */
const LEGACY_WORKSPACE_LOCK = `SELECT id FROM ${workspaceTable} WHERE id = $1::uuid FOR UPDATE`;
const LEGACY_PROJECT_LOCK = `SELECT id FROM ${projectTable} WHERE id = $1::uuid FOR UPDATE`;

/** Holds `lockCalendarScope` in an open transaction until `release` is called. */
async function holdCalendarLock(): Promise<{ release: () => Promise<void> }> {
  let locked!: () => void;
  let release!: () => void;
  const held = new Promise<void>((resolve) => {
    locked = resolve;
  });
  const released = new Promise<void>((resolve) => {
    release = resolve;
  });
  const transaction = prisma.$transaction(
    async (tx) => {
      expect(await lockCalendarScope(tx, workspaceId, [projectId])).toBe(true);
      locked();
      await released;
    },
    { timeout: 30_000 },
  );
  await Promise.race([held, transaction]);
  return {
    release: async () => {
      release();
      await transaction;
    },
  };
}

function insertImageJob() {
  return prisma.projectImageJob.create({
    data: {
      projectId,
      workspaceId,
      requestedByUserId: userId,
      kind: "GENERATE",
      model: "fal-ai/gemini-3.1-flash-image-preview",
      prompt: "a cup",
      settings: {},
      referenceAssetIds: [],
      idempotencyKey: randomUUID(),
      status: "PENDING",
    },
    select: { id: true },
  });
}

async function admit() {
  const actor = { userId, organizationId: null, kind: "interactive" } as const;
  return admitJevRequest({
    workspaceId,
    actor,
    purpose: "label-suggest",
    payloadDigest: randomUUID(),
    inputTokens: 10,
    model: "test-model",
    preparedEpoch: await resolveScopeEpoch({ workspaceId, actor }),
  });
}

/** Fails instead of hanging when a statement that must not wait does. */
async function withoutWaiting<T>(work: Promise<T>): Promise<T> {
  return Promise.race([
    work,
    delay(5_000).then(() => {
      throw new Error("The statement waited for the lock");
    }),
  ]);
}

describe.skipIf(!enabled)("Calendar scope lock (PostgreSQL)", () => {
  beforeAll(async () => {
    userId = randomUUID();
    workspaceId = randomUUID();
    await prisma.user.create({
      data: {
        id: userId,
        name: "calendar lock fixture",
        email: `${userId}@example.test`,
        emailVerified: true,
        createdAt: new Date(),
        updatedAt: new Date(),
        workspace: { create: { id: workspaceId } },
      },
    });
    projectId = (
      await prisma.project.create({
        data: { workspaceId, name: "calendar lock fixture" },
      })
    ).id;
  }, 30_000);

  afterEach(async () => {
    for (const client of clients.splice(0)) {
      await client.query("ROLLBACK").catch(() => undefined);
      await client.end();
    }
  });

  afterAll(async () => {
    if (!workspaceId) return;
    await prisma.fileAuthorizationAdmission.deleteMany({
      where: { workspaceId },
    });
    if (projectId) {
      await prisma.projectImageJob.deleteMany({ where: { projectId } });
      await prisma.project.deleteMany({ where: { id: projectId } });
    }
    await prisma.workspace.deleteMany({ where: { id: workspaceId } });
    await prisma.user.deleteMany({ where: { id: userId } });
  });

  it("checks an image job's Project key before its Workspace key", async () => {
    const reader = await connect();
    // Key checks fire in the byte order of their trigger names.
    const { rows } = await reader.query<{ parent: string }>(
      `SELECT parent.relname AS parent
       FROM pg_trigger AS check_trigger
       JOIN pg_constraint AS key ON key.oid = check_trigger.tgconstraint
       JOIN pg_class AS parent ON parent.oid = key.confrelid
       WHERE check_trigger.tgrelid = $1::regclass
         AND key.conrelid = check_trigger.tgrelid
         AND check_trigger.tgtype & 4 = 4
         AND parent.relname IN ('project', 'workspace')
       ORDER BY check_trigger.tgname COLLATE "C"`,
      [sharedTable("project_image_job").sql],
    );
    expect(rows.map((row) => row.parent)).toEqual(["project", "workspace"]);
  });

  it("lets an image job insert and an admission through while held", async () => {
    // Control: the old lock makes the insert wait until it is released.
    const legacy = await connect();
    await legacy.query("BEGIN");
    await legacy.query(LEGACY_WORKSPACE_LOCK, [workspaceId]);
    await legacy.query(LEGACY_PROJECT_LOCK, [projectId]);
    let inserted = false;
    const blocked = insertImageJob().then(() => {
      inserted = true;
    });
    await delay(300);
    expect(inserted).toBe(false);
    await legacy.query("COMMIT");
    await blocked;

    const lock = await holdCalendarLock();
    try {
      await withoutWaiting(insertImageJob());
      // The admission's insert runs under the global admission lock, so a
      // wait here would refuse every workspace's admissions.
      expect(await withoutWaiting(admit())).not.toBeNull();
    } finally {
      await lock.release();
    }
  }, 30_000);

  it("closes no cycle with an insert that holds the Project key", async () => {
    // Control: the old lock order against the insert's key order is a cycle.
    const insert = await connect();
    const legacy = await connect();
    await insert.query("BEGIN");
    await insert.query(
      `SELECT 1 FROM ${projectTable} WHERE id = $1::uuid FOR KEY SHARE`,
      [projectId],
    );
    const legacyPid = await backendPid(legacy);
    await legacy.query("BEGIN");
    await legacy.query(LEGACY_WORKSPACE_LOCK, [workspaceId]);
    const legacyProject = legacy.query(LEGACY_PROJECT_LOCK, [projectId]).then(
      () => "committed",
      (error: { code?: string }) => error.code,
    );
    await waitsForLock(legacyPid);
    const insertWorkspace = insert
      .query(
        `SELECT 1 FROM ${workspaceTable} WHERE id = $1::uuid FOR KEY SHARE`,
        [workspaceId],
      )
      .then(
        () => "committed",
        (error: { code?: string }) => error.code,
      );
    const outcomes = [await legacyProject, await insertWorkspace];
    expect(outcomes.sort()).toEqual(["40P01", "committed"]);
    await insert.query("ROLLBACK");
    await legacy.query("ROLLBACK");

    // The same schedule with the lock Core takes: both go through.
    await insert.query("BEGIN");
    await insert.query(
      `SELECT 1 FROM ${projectTable} WHERE id = $1::uuid FOR KEY SHARE`,
      [projectId],
    );
    const lock = await withoutWaiting(holdCalendarLock());
    try {
      await withoutWaiting(
        insert.query(
          `SELECT 1 FROM ${workspaceTable} WHERE id = $1::uuid FOR KEY SHARE`,
          [workspaceId],
        ),
      );
      await insert.query("COMMIT");
    } finally {
      await lock.release();
    }
  }, 30_000);

  it("still makes Calendar writers, readers and deletes wait", async () => {
    const lock = await holdCalendarLock();
    try {
      for (const statement of [
        // Another Calendar writer.
        `SELECT id FROM ${workspaceTable} WHERE id = '${workspaceId}' FOR NO KEY UPDATE`,
        // A label merge and a Task chat send wait for Task edits this way.
        `SELECT id FROM ${workspaceTable} WHERE id = '${workspaceId}' FOR SHARE`,
        // A payer check holds the Project open against a close.
        `SELECT id FROM ${projectTable} WHERE id = '${projectId}' FOR SHARE`,
        `DELETE FROM ${projectTable} WHERE id = '${projectId}'`,
        `DELETE FROM ${workspaceTable} WHERE id = '${workspaceId}'`,
      ]) {
        const waiter = await connect();
        const pid = await backendPid(waiter);
        await waiter.query("BEGIN");
        const cancelled = waiter.query(statement).then(
          () => "ran",
          (error: { code?: string }) => error.code,
        );
        await waitsForLock(pid);
        const monitor = await connect();
        await monitor.query("SELECT pg_cancel_backend($1)", [pid]);
        // 57014: cancelled while it waited, so it never ran.
        expect(await cancelled).toBe("57014");
        await waiter.query("ROLLBACK");
      }
    } finally {
      await lock.release();
    }
  }, 30_000);
});
