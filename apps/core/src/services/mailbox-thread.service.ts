import type { Prisma } from "@sokosumi/database";
import { PrismaRaw } from "@sokosumi/database/client";
import { sharedTable } from "@sokosumi/database/sql-tables";
import { CORE_API_ERROR_KINDS } from "@sokosumi/utils";

import { conflict, notFound, unprocessableEntity } from "@/helpers/error";
import prisma from "@/lib/db/prisma";
import { retriedTransaction } from "@/lib/db/transaction";
import { type MailboxCaller, mailboxRepliers } from "@/lib/mailbox/access";

export interface MailboxAssignee {
  id: string;
  name: string;
  image: string | null;
}

/** What the people of a Mailbox decided about a thread, the same for all of them. */
export interface MailboxThreadState {
  assignee: MailboxAssignee | null;
  done: boolean;
}

/** A thread without a row. */
export const OPEN_THREAD: MailboxThreadState = { assignee: null, done: false };

const CONFLICT = "The Mailbox changed at the same time. Try again.";

/**
 * How far Resend's time of an email and Core's may lie apart.
 * shortcut: mail without a row that comes within this of the email the thread
 * is done through does not open it, compare Resend's times only once Core
 * stores them.
 */
const CLOCK_GAP_MS = 60_000;

/**
 * The assignee of the row `d` as `p`, while they may still reply and were
 * assigned during that access: a removed person counts as nobody, and one who
 * comes back does not get their old threads.
 */
const currentAssignee = (mailboxId: string) => PrismaRaw.sql`
  (${mailboxRepliers(mailboxId)}) p
    ON p."id" = d."assigneeUserId" AND p."since" <= d."assignedAt"`;

/**
 * The state of each of these threads that has a row; any other is
 * `OPEN_THREAD`. `lastAt` is Resend's time of the thread's newest email.
 *
 * Done holds until a received email that would count as unread is newer than
 * `doneThrough`. Mail over a cap has no row to compare, so a thread is also
 * open when Resend knows activity newer than `doneThrough` and every row.
 */
export async function mailboxThreadStates(
  mailboxId: string,
  threads: { id: string; lastAt: string }[],
): Promise<Map<string, MailboxThreadState>> {
  if (threads.length === 0) return new Map();
  const rows = await prisma.$queryRaw<
    {
      threadId: string;
      assigneeId: string | null;
      name: string;
      image: string | null;
      doneThrough: Date | null;
      isReopened: boolean;
      lastRecorded: Date | null;
    }[]
  >`
    SELECT d."resendThreadId" AS "threadId", d."doneThrough",
      p."id" AS "assigneeId", p."name", p."image",
      EXISTS (
        SELECT 1 FROM ${sharedTable("mailbox_email")} e
        WHERE e."mailboxId" = d."mailboxId"
          AND e."resendThreadId" = d."resendThreadId"
          AND e."direction" = 'inbound'
          AND e."guard" IS NULL
          AND e."receivedAt" > d."doneThrough"
      ) AS "isReopened",
      (
        SELECT max(e."receivedAt") FROM ${sharedTable("mailbox_email")} e
        WHERE e."mailboxId" = d."mailboxId"
          AND e."resendThreadId" = d."resendThreadId"
      ) AS "lastRecorded"
    FROM ${sharedTable("mailbox_thread")} d
    LEFT JOIN ${currentAssignee(mailboxId)}
    WHERE d."mailboxId" = ${mailboxId}::uuid
      AND d."resendThreadId" = ANY(${threads.map(({ id }) => id)}::text[])
  `;
  const lastAt = new Map(threads.map((t) => [t.id, Date.parse(t.lastAt)]));
  return new Map(
    rows.map((row) => {
      const known = Math.max(
        row.doneThrough?.getTime() ?? 0,
        row.lastRecorded?.getTime() ?? 0,
      );
      const hasUnrecorded =
        (lastAt.get(row.threadId) ?? 0) > known + CLOCK_GAP_MS;
      return [
        row.threadId,
        {
          assignee: row.assigneeId
            ? { id: row.assigneeId, name: row.name, image: row.image }
            : null,
          done: row.doneThrough !== null && !row.isReopened && !hasUnrecorded,
        },
      ];
    }),
  );
}

/** How many threads the person is assigned in the Mailbox. */
export async function countAssignedThreads(
  mailboxId: string,
  userId: string,
): Promise<number> {
  const [row] = await prisma.$queryRaw<{ count: number }[]>`
    SELECT count(*)::int AS "count"
    FROM ${sharedTable("mailbox_thread")} d
    JOIN ${currentAssignee(mailboxId)}
    WHERE d."mailboxId" = ${mailboxId}::uuid
      AND d."assigneeUserId" = ${userId}
  `;
  return row?.count ?? 0;
}

/** Everyone a thread of the Mailbox can be assigned to, by name. */
export function listMailboxAssignees(
  mailboxId: string,
): Promise<MailboxAssignee[]> {
  return prisma.$queryRaw<MailboxAssignee[]>`
    SELECT p."id", p."name", p."image"
    FROM (${mailboxRepliers(mailboxId)}) p
    ORDER BY p."name", p."id"
  `;
}

/**
 * Runs `write` while nobody can end the access of the caller or `userId`, or
 * the Mailbox: whatever is ending one is waited for, the next is held off, in
 * `lockRoster`'s order. Then decides again who may reply, in a statement that
 * sees what the locks waited for, and hands over those of the two who may.
 * 404 when the caller is not one of them. The thread's row, created when
 * missing, is locked last, so changes of one thread come one after the other.
 */
async function changeThread(
  caller: MailboxCaller,
  { mailboxId, threadId }: { mailboxId: string; threadId: string },
  write: (
    tx: Prisma.TransactionClient,
    where: Prisma.MailboxThreadWhereUniqueInput,
    since: Map<string, Date>,
  ) => Promise<void>,
  userId = caller.userId,
): Promise<void> {
  const userIds = [...new Set([caller.userId, userId])];
  await retriedTransaction(async (tx) => {
    await tx.$executeRaw`
      SELECT 1 FROM ${sharedTable("user")}
      WHERE "id" = ANY(${userIds}::text[])
      ORDER BY "id"
      FOR SHARE
    `;
    await tx.$executeRaw`
      SELECT 1 FROM ${sharedTable("member")}
      WHERE "organizationId" = ${caller.organizationId}
        AND "userId" = ANY(${userIds}::text[])
      ORDER BY "id"
      FOR SHARE
    `;
    await tx.$executeRaw`
      SELECT 1 FROM ${sharedTable("mailbox")}
      WHERE "id" = ${mailboxId}::uuid
      FOR SHARE
    `;
    const repliers = await tx.$queryRaw<{ id: string; since: Date }[]>`
      SELECT p."id", p."since" FROM (${mailboxRepliers(mailboxId)}) p
      WHERE p."id" = ANY(${userIds}::text[])
    `;
    const since = new Map(repliers.map((row) => [row.id, row.since]));
    if (!since.has(caller.userId)) throw notFound("Not Found");
    await tx.mailboxThread.createMany({
      data: { mailboxId, resendThreadId: threadId },
      skipDuplicates: true,
    });
    await tx.$executeRaw`
      SELECT 1 FROM ${sharedTable("mailbox_thread")}
      WHERE "mailboxId" = ${mailboxId}::uuid AND "resendThreadId" = ${threadId}
      FOR UPDATE
    `;
    await write(
      tx,
      { mailboxId_resendThreadId: { mailboxId, resendThreadId: threadId } },
      since,
    );
  }, CONFLICT);
}

/** Marks the thread done through a received email of that time, or open with null. */
export async function setMailboxThreadDone(
  caller: MailboxCaller,
  thread: { mailboxId: string; threadId: string },
  doneThrough: string | null,
): Promise<void> {
  await changeThread(caller, thread, async (tx, where) => {
    await tx.mailboxThread.update({ where, data: { doneThrough } });
  });
}

/**
 * Assigns the thread, unless someone changed the assignee the caller was
 * shown. Repeating a change that is already in place does nothing.
 */
export async function assignMailboxThread(
  caller: MailboxCaller,
  thread: { mailboxId: string; threadId: string },
  change: {
    assigneeUserId: string | null;
    expectedAssigneeUserId: string | null;
  },
): Promise<void> {
  const { assigneeUserId, expectedAssigneeUserId } = change;
  await changeThread(
    caller,
    thread,
    async (tx, where, since) => {
      const [current] = await tx.$queryRaw<MailboxAssignee[]>`
        SELECT p."id", p."name", p."image"
        FROM ${sharedTable("mailbox_thread")} d
        JOIN ${currentAssignee(thread.mailboxId)}
        WHERE d."mailboxId" = ${thread.mailboxId}::uuid
          AND d."resendThreadId" = ${thread.threadId}
      `;
      const currentId = current?.id ?? null;
      if (currentId === assigneeUserId) return;
      if (currentId !== expectedAssigneeUserId)
        throw conflict("Someone else changed who has this thread", {
          kind: CORE_API_ERROR_KINDS.MAILBOX_ASSIGNEE_CHANGED,
          extensions: { assignee: current ?? null },
        });
      const start = assigneeUserId && since.get(assigneeUserId);
      if (assigneeUserId && !start)
        throw unprocessableEntity("They cannot reply from this Mailbox");
      await tx.mailboxThread.update({
        where,
        data: {
          assigneeUserId,
          // The access may have begun by a clock slightly ahead of this one.
          assignedAt: start
            ? new Date(Math.max(Date.now(), start.getTime()))
            : null,
        },
      });
    },
    assigneeUserId ?? undefined,
  );
}
