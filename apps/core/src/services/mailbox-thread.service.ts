import type { Prisma } from "@sokosumi/database";
import { PrismaRaw } from "@sokosumi/database/client";
import { sharedTable } from "@sokosumi/database/sql-tables";
import { CORE_API_ERROR_KINDS } from "@sokosumi/utils";

import { conflict, notFound, unprocessableEntity } from "@/helpers/error";
import prisma from "@/lib/db/prisma";
import { retriedTransaction } from "@/lib/db/transaction";
import { type MailboxCaller, mailboxRepliers } from "@/lib/mailbox/access";
import { MAILBOX_STATE } from "@/lib/mailbox/config";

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
 * The assignee of the row `d` as `p`, while they may still reply and were
 * assigned during that access: a removed person counts as nobody, and one who
 * comes back does not get their old threads.
 */
const currentAssignee = (mailboxId: string) => PrismaRaw.sql`
  (${mailboxRepliers(mailboxId)}) p
    ON p."id" = d."assigneeUserId" AND p."since" <= d."assignedAt"`;

/**
 * The state of each of these threads that has a row; any other is
 * `OPEN_THREAD`. Done holds until a received email that would count as unread,
 * or one over a cap, is newer than `doneThrough`. Our own emails never count.
 */
export async function mailboxThreadStates(
  mailboxId: string,
  threadIds: string[],
): Promise<Map<string, MailboxThreadState>> {
  if (threadIds.length === 0) return new Map();
  const rows = await prisma.$queryRaw<
    {
      threadId: string;
      assigneeId: string | null;
      name: string;
      image: string | null;
      done: boolean;
    }[]
  >`
    SELECT d."resendThreadId" AS "threadId",
      p."id" AS "assigneeId", p."name", p."image",
      d."doneThrough" IS NOT NULL
        AND (d."unrecordedAt" IS NULL OR d."unrecordedAt" <= d."doneThrough")
        AND NOT EXISTS (
          SELECT 1 FROM ${sharedTable("mailbox_email")} e
          WHERE e."mailboxId" = d."mailboxId"
            AND e."resendThreadId" = d."resendThreadId"
            AND e."direction" = 'inbound'
            AND e."guard" IS NULL
            AND e."receivedAt" > d."doneThrough"
        ) AS "done"
    FROM ${sharedTable("mailbox_thread")} d
    LEFT JOIN ${currentAssignee(mailboxId)}
    WHERE d."mailboxId" = ${mailboxId}::uuid
      AND d."resendThreadId" = ANY(${threadIds}::text[])
  `;
  return new Map(
    rows.map(({ threadId, assigneeId, name, image, done }) => [
      threadId,
      { assignee: assigneeId ? { id: assigneeId, name, image } : null, done },
    ]),
  );
}

/**
 * Notes a received email over a cap on its thread, since it gets no row to
 * compare with `doneThrough`. Only for a thread Core already knows: a mail
 * bomb of new threads must not write rows, and those are open anyway. The lock
 * waits for a close, which deletes these rows.
 */
export async function noteUnrecordedEmail(email: {
  mailboxId: string;
  threadId: string;
  emailId: string;
  receivedAt: Date;
}): Promise<void> {
  const { mailboxId, threadId, emailId, receivedAt } = email;
  await prisma.$executeRaw`
    INSERT INTO ${sharedTable("mailbox_thread")} AS d
      ("id", "mailboxId", "resendThreadId", "unrecordedEmailId", "unrecordedAt")
    SELECT gen_random_uuid(), b."id", ${threadId}::text, ${emailId}::text,
      ${receivedAt.toISOString()}::timestamptz AT TIME ZONE 'UTC'
    FROM ${sharedTable("mailbox")} b
    WHERE b."id" = ${mailboxId}::uuid
      AND b."state" = ${MAILBOX_STATE.ACTIVE}
      AND (
        EXISTS (
          SELECT 1 FROM ${sharedTable("mailbox_email")} e
          WHERE e."mailboxId" = b."id" AND e."resendThreadId" = ${threadId}
        ) OR EXISTS (
          SELECT 1 FROM ${sharedTable("mailbox_thread")} t
          WHERE t."mailboxId" = b."id" AND t."resendThreadId" = ${threadId}
        )
      )
    FOR SHARE OF b
    ON CONFLICT ("mailboxId", "resendThreadId") DO UPDATE
      SET "unrecordedEmailId" = EXCLUDED."unrecordedEmailId",
        "unrecordedAt" = EXCLUDED."unrecordedAt"
      WHERE d."unrecordedAt" IS NULL
        OR d."unrecordedAt" < EXCLUDED."unrecordedAt"
  `;
}

/** The thread's newest received email over a cap, by the clock of Core's rows. */
export async function newestUnrecordedEmail(
  mailboxId: string,
  threadId: string,
): Promise<{ id: string; at: Date } | null> {
  const row = await prisma.mailboxThread.findUnique({
    where: {
      mailboxId_resendThreadId: { mailboxId, resendThreadId: threadId },
    },
    select: { unrecordedEmailId: true, unrecordedAt: true },
  });
  return row?.unrecordedEmailId && row.unrecordedAt
    ? { id: row.unrecordedEmailId, at: row.unrecordedAt }
    : null;
}

/**
 * Everyone a thread of the Mailbox can be assigned to, by name. Empty unless
 * the caller is one of them, decided in the same statement: someone removed
 * since an earlier check gets no names.
 */
export function listMailboxAssignees(
  mailboxId: string,
  callerId: string,
): Promise<MailboxAssignee[]> {
  return prisma.$queryRaw<MailboxAssignee[]>`
    WITH p AS (${mailboxRepliers(mailboxId)})
    SELECT p."id", p."name", p."image" FROM p
    WHERE EXISTS (SELECT 1 FROM p c WHERE c."id" = ${callerId})
    ORDER BY p."name", p."id"
  `;
}

/**
 * Unassigns whoever a roster or sharing change left without the access they
 * were assigned in, so getting it back returns no threads. Run it in the
 * change's transaction, under its Mailbox lock: assigning waits for that.
 */
export async function unassignLostRepliers(
  tx: Prisma.TransactionClient,
  mailboxId: string,
): Promise<void> {
  await tx.$executeRaw`
    WITH p AS (${mailboxRepliers(mailboxId)})
    UPDATE ${sharedTable("mailbox_thread")} d
    SET "assigneeUserId" = NULL, "assignedAt" = NULL
    WHERE d."mailboxId" = ${mailboxId}::uuid
      AND d."assigneeUserId" IS NOT NULL
      AND NOT EXISTS (
        SELECT 1 FROM p
        WHERE p."id" = d."assigneeUserId" AND p."since" <= d."assignedAt"
      )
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

/** Marks the thread done through a time Core looked up, never the client's, or open with null. */
export async function setMailboxThreadDone(
  caller: MailboxCaller,
  thread: { mailboxId: string; threadId: string },
  doneThrough: Date | null,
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
