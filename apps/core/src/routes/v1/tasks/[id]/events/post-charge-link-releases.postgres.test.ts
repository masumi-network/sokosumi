/**
 * Two releases of Core charging Tasks on one today's-layout database, one
 * that writes a charge's link (`task_event_charge`) and one that does not
 * (ticket 54, slice 2): this file is run by two processes together, each on
 * its own checkout (`origin/main` and this head, in both roles), and they
 * meet through a gate table.
 *
 * 1. Each release charges a Task of its own: the Task's History row, which
 *    must be the same from both.
 * 2. Both charge one Task in turn: every event has its debit in its column
 *    and its tag, the Task's History amount is the sum, and each release's
 *    own events have a link exactly when that release writes it.
 *
 * It imports nothing only one of the two releases has, so each process is
 * told whether its release writes the link. Opt-in: only with
 * RELEASE_OVERLAP_ROLE (`holder` or `other`), the same RELEASE_OVERLAP_RUN in
 * both processes, RELEASE_OVERLAP_LINKS (`true` for a release that writes the
 * link, `false` for one that does not), and RELEASE_OVERLAP_OUT for each
 * process's answers. Today's layout only, the database itself, no per-worker
 * copy. For two link-only releases, RELEASE_OVERLAP_DROPPED=true also tests
 * the retired catalog on both public and split layouts.
 *
 * The gate table is there before either process starts: two processes that
 * both create it can collide on its row type (`23505`). Once, by whoever
 * starts the two:
 * CREATE TABLE IF NOT EXISTS release_overlap_gate (run text, step text, value text, PRIMARY KEY (run, step))
 */
// First: schemas built before this module loads have no `.openapi`, and the
// `/v1` router needs it on the ones `@sokosumi/utils` exports.
import "@hono/zod-openapi";

import { writeFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { onSplitLayout, testSchemaNames } from "@/test/split-layout";

vi.hoisted(() => {
  vi.stubEnv("NETWORK", "Mainnet");
});

const ROLE = process.env.RELEASE_OVERLAP_ROLE as "holder" | "other" | undefined;
const RUN = process.env.RELEASE_OVERLAP_RUN ?? "";
/** Whether this process's release writes a charge's link: `true` or `false`. */
const LINKS = process.env.RELEASE_OVERLAP_LINKS;

const column = process.env.RELEASE_OVERLAP_COLUMN ?? "true";
const outside = vi.hoisted(() => ({
  background: [] as Promise<unknown>[],
  hold: false,
}));
vi.mock("@/helpers/task-event-charge", async (original) => {
  const actual = await original<typeof import("@/helpers/task-event-charge")>();
  return {
    ...actual,
    async linkTaskEventCharge(
      args: Parameters<typeof actual.linkTaskEventCharge>[0],
    ) {
      await actual.linkTaskEventCharge(args);
      if (outside.hold) {
        outside.hold = false;
        await step("in-flight");
        await stepped("release");
      }
    },
  };
});
vi.mock("@vercel/functions", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@vercel/functions")>()),
  waitUntil: (promise: Promise<unknown>) => {
    outside.background.push(promise);
  },
}));
vi.mock("@/helpers/billing-notification-email", () => ({
  sendBillingNotificationEmail: vi.fn(async () => undefined),
}));
vi.mock("@/helpers/notification-publish-queue", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/helpers/notification-publish-queue")
  >()),
  scheduleNotificationPublish: vi.fn(),
}));
vi.mock("@/helpers/notification-email-dispatch", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/helpers/notification-email-dispatch")
  >()),
  dispatchNotificationEmail: vi.fn(async () => undefined),
}));
vi.mock("@/lib/ably/publish", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/ably/publish")>()),
  publishTaskEventData: vi.fn(),
}));
vi.mock("@/helpers/calendar-invalidation", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/helpers/calendar-invalidation")>()),
  deliverCalendarInvalidationsNow: vi.fn(),
}));
vi.mock("@/helpers/task-notifications", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/helpers/task-notifications")>()),
  notifyTaskParticipantsAdded: vi.fn(),
  notifyTaskStatusEvent: vi.fn(),
}));

import { convertCreditsToCents } from "@sokosumi/utils";

import { createPersonalWorkspace } from "@/helpers/personal-workspace";
import { createNetworkScope } from "@/lib/db/network-scope";
import prisma from "@/lib/db/prisma";
import { takeCoreLogFailures } from "@/test/core-log";
import {
  createCoreApp,
  createCoworkerKey,
  createPasswordUser,
  ORIGIN,
} from "@/test-fixtures/core-session";

const enabled =
  ROLE !== undefined &&
  (!onSplitLayout || process.env.RELEASE_OVERLAP_COLUMN === "false") &&
  process.env.RUN_DATABASE_INTEGRATION_TESTS === "true" &&
  Boolean(process.env.DATABASE_URL?.startsWith("postgres"));

const CASE_TIMEOUT = 120_000;
const answers: Record<string, unknown> = {};
const names = testSchemaNames();
const eventsTable = `"${names.DATABASE_SCHEMA_SHARED}"."taskEvent"`;
const historyTable = `"${names.DATABASE_SCHEMA_SHARED}".history`;
const linksTable = `"${names.DATABASE_SCHEMA_MAINNET}".task_event_charge`;
let hasEventDebit: boolean;

async function step(name: string, value = "") {
  await prisma.$executeRawUnsafe(
    `INSERT INTO release_overlap_gate (run, step, value) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING`,
    RUN,
    name,
    value,
  );
}
async function stepped(name: string, timeoutMs = 60_000) {
  const until = Date.now() + timeoutMs;
  while (Date.now() < until) {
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

interface Fixture {
  token: string;
  userId: string;
  workspaceId: string;
  coworkerId: string;
}
let fixture: Fixture;
const app = createCoreApp();

async function task(name: string) {
  const created = await prisma.task.create({
    data: {
      ownerId: fixture.userId,
      creatorUserId: fixture.userId,
      workspaceId: fixture.workspaceId,
      assigneeId: fixture.coworkerId,
      name,
      status: "RUNNING",
    },
  });
  return created.id;
}

/** A credit charge of the Task; the id of its event. */
async function charge(taskId: string, credits: number) {
  const response = await app.request(`${ORIGIN}/v1/tasks/${taskId}/events`, {
    method: "POST",
    headers: {
      origin: ORIGIN,
      "content-type": "application/json",
      authorization: `Bearer ${fixture.token}`,
    },
    body: JSON.stringify({ credits }),
  });
  const raw = await response.text();
  const body = JSON.parse(raw) as {
    data?: { id?: string; transactionId?: string };
  };
  answers["charge-" + credits + "-" + taskId] = {
    status: response.status,
    raw,
  };
  if (process.env.RELEASE_OVERLAP_COLUMN) {
    expect(body.data?.transactionId).toEqual(expect.any(String));
    await step("receipt-" + body.data?.id, body.data?.transactionId);
  }
  while (outside.background.length > 0) {
    await Promise.allSettled(outside.background.splice(0));
  }
  expect(response.status).toBe(201);
  return body.data?.id ?? "";
}

/** A Task's events: credits, column, tag and whether a link names the event. */
function eventsOf(taskId: string) {
  return prisma.$queryRawUnsafe<
    {
      id: string;
      cents: string;
      debit?: string | null;
      network: string | null;
      linked: boolean;
      linkedDebit: string | null;
    }[]
  >(
    `SELECT e.id, e.cents::text AS cents, ${hasEventDebit ? 'e."transactionId" AS debit,' : ""} e.network,
            c."taskEventId" IS NOT NULL AS linked, c."transactionId" AS "linkedDebit"
       FROM ${eventsTable} e LEFT JOIN ${linksTable} c ON (c."taskEventId",c.network)=(e.id,e.network)
      WHERE e."taskId" = $1 ORDER BY e."createdAt", e.id`,
    taskId,
  );
}

const historyAmount = async (taskId: string) =>
  (
    await prisma.$queryRawUnsafe<{ amount: string | null }[]>(
      `SELECT amount::text AS amount FROM ${historyTable} WHERE kind = 'TASK' AND "entityId" = $1`,
      taskId,
    )
  )[0]?.amount;

describe.runIf(enabled)(`two releases charging at once, ${ROLE}`, () => {
  beforeAll(async () => {
    const [catalog] = await prisma.$queryRawUnsafe<{ present: boolean }[]>(
      `SELECT EXISTS (SELECT FROM pg_attribute WHERE attrelid=$1::regclass
       AND attname='transactionId' AND NOT attisdropped) AS present`,
      eventsTable,
    );
    hasEventDebit = catalog.present;
    if (process.env.RELEASE_OVERLAP_DROPPED === "true")
      expect(hasEventDebit).toBe(false);
    if (ROLE === "holder") {
      const key = await createCoworkerKey();
      const row = await prisma.coworker.findFirstOrThrow({
        where: { vendorId: key.vendorId },
      });
      await prisma.coworker.update({
        where: { id: row.id },
        data: { capabilities: ["tasks"], isWhitelisted: true },
      });
      const user = await createPasswordUser("Release overlap payer");
      const workspace = await createPersonalWorkspace(user.id);
      const cents = convertCreditsToCents(100);
      await createNetworkScope("mainnet").networkDb.transaction.create({
        data: {
          amount: cents,
          userId: user.id,
          sourceCreditBucket: {
            create: {
              amount: cents,
              userId: user.id,
              expiresAt: new Date(Date.now() + 86_400_000),
            },
          },
        },
      });
      fixture = {
        token: key.token,
        userId: user.id,
        workspaceId: workspace.id,
        coworkerId: row.id,
      };
      await step("link-fixture", JSON.stringify(fixture));
    } else {
      fixture = JSON.parse(await stepped("link-fixture")) as Fixture;
    }
  }, CASE_TIMEOUT);

  afterAll(async () => {
    writeFileSync(
      process.env.RELEASE_OVERLAP_OUT ?? "/dev/null",
      `${JSON.stringify(answers, null, 2)}\n`,
    );
  });

  it(
    "writes the same History row for a Task it charges alone",
    async () => {
      const taskId = await task("charged by one release");
      await charge(taskId, 3);
      const [row] = await prisma.$queryRawUnsafe<Record<string, unknown>[]>(
        `SELECT to_jsonb(h) - 'id' - 'entityId' - 'sortAt' AS row FROM ${historyTable} h
          WHERE kind = 'TASK' AND "entityId" = $1`,
        taskId,
      );
      answers.history = row?.row ?? null;
      expect(answers.history).toMatchObject({
        amount: Number(convertCreditsToCents(3)),
      });
      takeCoreLogFailures();
    },
    CASE_TIMEOUT,
  );

  it(
    "charges one Task in turn with the other release",
    async () => {
      let taskId: string;
      if (ROLE === "holder") {
        taskId = await task("charged by both releases");
        await step("link-task", taskId);
      } else taskId = await stepped("link-task");
      // Each process says whether its release writes the link.
      expect(["true", "false"]).toContain(LINKS);
      await step(`links-${ROLE}`, LINKS);
      if (process.env.RELEASE_OVERLAP_COLUMN)
        await step(`column-${ROLE}`, column);
      const theirs = await stepped(
        `links-${ROLE === "holder" ? "other" : "holder"}`,
      );
      // Holder 1, other 2, holder 3, other 4.
      const mine: string[] = [];
      const other = ROLE === "holder" ? "other" : "holder";
      const theirColumn = process.env.RELEASE_OVERLAP_COLUMN
        ? await stepped("column-" + other)
        : "true";
      for (const credits of [1, 2, 3, 4]) {
        const writer = credits % 2 === 1 ? "holder" : "other";
        if (ROLE === writer) {
          outside.hold =
            credits === 1 && Boolean(process.env.RELEASE_OVERLAP_COLUMN);
          mine.push(await charge(taskId, credits));
          await step("turn-" + credits);
        } else {
          if (credits === 1 && process.env.RELEASE_OVERLAP_COLUMN) {
            await stepped("in-flight");
            try {
              expect(await eventsOf(taskId)).toEqual([]);
              expect(BigInt((await historyAmount(taskId)) ?? 0)).toBe(0n);
            } finally {
              await step("release");
            }
          }
          await stepped("turn-" + credits);
        }
        if (
          process.env.RELEASE_OVERLAP_COLUMN &&
          LINKS === "true" &&
          theirs === "true"
        ) {
          const replies = [];
          vi.useFakeTimers({ toFake: ["Date"] });
          vi.setSystemTime(new Date("2026-12-01T00:00:00Z"));
          try {
            for (const suffix of ["", "/events"]) {
              const res = await app.request(
                ORIGIN + "/v1/tasks/" + taskId + suffix,
                {
                  headers: {
                    origin: ORIGIN,
                    authorization: "Bearer " + fixture.token,
                  },
                },
              );
              expect(res.status).toBe(200);
              replies.push(await res.text());
            }
          } finally {
            vi.useRealTimers();
          }
          const label = "reader-" + credits + "-";
          const bodies = JSON.stringify(replies);
          answers[label] = replies;
          await step(label + ROLE, bodies);
          expect(await stepped(label + other)).toBe(bodies);
        }
      }
      const events = await eventsOf(taskId);
      // Every event has its debit in its column and Mainnet's tag.
      expect(events).toHaveLength(4);
      for (const [i, event] of events.entries()) {
        const writerSetsColumn = mine.includes(event.id) ? column : theirColumn;
        expect(event.network).toBe("mainnet");
        expect(event.cents).toBe(String(convertCreditsToCents(i + 1)));
        const expected = process.env.RELEASE_OVERLAP_COLUMN
          ? await stepped("receipt-" + event.id)
          : event.debit;
        if (hasEventDebit)
          expect(event.debit).toBe(
            writerSetsColumn === "true" ? expected : null,
          );
        else expect(event).not.toHaveProperty("debit");
        // A link names its event's debit.
        if (event.linked) expect(event.linkedDebit).toBe(expected);
      }
      answers.physical = events;
      if (process.env.RELEASE_OVERLAP_COLUMN) {
        expect(
          await createNetworkScope("mainnet").networkDb.transaction.count({
            where: { userId: fixture.userId, amount: { lt: 0n } },
          }),
        ).toBe(6);
      }
      expect(await historyAmount(taskId)).toBe(
        String(convertCreditsToCents(10)),
      );
      // Whether this release's own two events got a link.
      const ownEventsLinked = events
        .filter((event) => mine.includes(event.id))
        .map((event) => event.linked);
      const otherEventsLinked = events
        .filter((event) => !mine.includes(event.id))
        .map((event) => event.linked);
      answers.turns = {
        credits: events.map((event) => event.cents),
        historyAmount: await historyAmount(taskId),
        ownEventsLinked,
        otherEventsLinked,
      };
      expect({ ownEventsLinked, otherEventsLinked }).toEqual({
        ownEventsLinked: [LINKS === "true", LINKS === "true"],
        otherEventsLinked: [theirs === "true", theirs === "true"],
      });
      takeCoreLogFailures();
    },
    CASE_TIMEOUT,
  );
});
