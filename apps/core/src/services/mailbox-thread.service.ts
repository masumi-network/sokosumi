import type { Prisma } from "@sokosumi/database";
import { PrismaRaw } from "@sokosumi/database/client";
import { sharedTable } from "@sokosumi/database/sql-tables";
import { CORE_API_ERROR_KINDS } from "@sokosumi/utils";

import { conflict, notFound, unprocessableEntity } from "@/helpers/error";
import prisma from "@/lib/db/prisma";
import { retriedTransaction } from "@/lib/db/transaction";
import { type MailboxCaller, mailboxRepliers } from "@/lib/mailbox/access";
import type { MailboxThreadFolder } from "@/lib/mailbox/config";

export interface MailboxAssignee {
  id: string;
  name: string;
  image: string | null;
}

/** What the people of a Mailbox decided about a thread, the same for all of them. */
export interface MailboxThreadState {
  assignee: MailboxAssignee | null;
  done: boolean;
  /** Where Resend keeps it; null in the inbox and for sent mail only. */
  folder: MailboxThreadFolder | null;
}

/** A thread without a row. */
export const OPEN_THREAD: MailboxThreadState = {
  assignee: null,
  done: false,
  folder: null,
};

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
 * `OPEN_THREAD`. Done holds until a received email that would count as unread
 * is newer than `doneThrough`. Our own emails never count.
 */
export async function mailboxThreadStates(
  mailboxId: string,
  threadIds: string[],
  db: Pick<typeof prisma, "$queryRaw"> = prisma,
): Promise<Map<string, MailboxThreadState>> {
  if (threadIds.length === 0) return new Map();
  const rows = await db.$queryRaw<
    {
      threadId: string;
      assigneeId: string | null;
      name: string;
      image: string | null;
      done: boolean;
      folder: MailboxThreadFolder | null;
    }[]
  >`
    SELECT d."resendThreadId" AS "threadId",
      p."id" AS "assigneeId", p."name", p."image", d."folder",
      d."doneThrough" IS NOT NULL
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
    rows.map(({ threadId, assigneeId, name, image, done, folder }) => [
      threadId,
      {
        assignee: assigneeId ? { id: assigneeId, name, image } : null,
        done,
        folder,
      },
    ]),
  );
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
 * 404 when the caller is not one of them.
 */
export function asMailboxReplier<T>(
  caller: MailboxCaller,
  mailboxId: string,
  write: (tx: Prisma.TransactionClient, since: Map<string, Date>) => Promise<T>,
  userId = caller.userId,
): Promise<T> {
  const userIds = [...new Set([caller.userId, userId])];
  return retriedTransaction(async (tx) => {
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
    return write(tx, since);
  }, CONFLICT);
}

/**
 * {@link asMailboxReplier} for a change of the thread's row, created when
 * missing and locked last: changes of one thread come one after the other.
 */
async function changeThread<T>(
  caller: MailboxCaller,
  { mailboxId, threadId }: { mailboxId: string; threadId: string },
  write: (
    tx: Prisma.TransactionClient,
    where: Prisma.MailboxThreadWhereUniqueInput,
    since: Map<string, Date>,
  ) => Promise<T>,
  userId?: string,
): Promise<T> {
  return asMailboxReplier(
    caller,
    mailboxId,
    async (tx, since) => {
      await tx.mailboxThread.createMany({
        data: { mailboxId, resendThreadId: threadId },
        skipDuplicates: true,
      });
      await tx.$executeRaw`
        SELECT 1 FROM ${sharedTable("mailbox_thread")}
        WHERE "mailboxId" = ${mailboxId}::uuid AND "resendThreadId" = ${threadId}
        FOR UPDATE
      `;
      return write(
        tx,
        { mailboxId_resendThreadId: { mailboxId, resendThreadId: threadId } },
        since,
      );
    },
    userId,
  );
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
 * shown. Repeating a change that is already in place does nothing and returns
 * null; otherwise who had it before and since when the new assignee has it.
 */
export async function assignMailboxThread(
  caller: MailboxCaller,
  thread: { mailboxId: string; threadId: string },
  change: {
    assigneeUserId: string | null;
    expectedAssigneeUserId: string | null;
  },
): Promise<{ previousUserId: string | null; assignedAt: Date | null } | null> {
  const { assigneeUserId, expectedAssigneeUserId } = change;
  return changeThread(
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
      if (currentId === assigneeUserId) return null;
      if (currentId !== expectedAssigneeUserId)
        throw conflict("Someone else changed who has this thread", {
          kind: CORE_API_ERROR_KINDS.MAILBOX_ASSIGNEE_CHANGED,
          extensions: { assignee: current ?? null },
        });
      const start = assigneeUserId && since.get(assigneeUserId);
      if (assigneeUserId && !start)
        throw unprocessableEntity("They cannot reply from this Mailbox");
      // The access may have begun by a clock slightly ahead of this one.
      const assignedAt = start
        ? new Date(Math.max(Date.now(), start.getTime()))
        : null;
      await tx.mailboxThread.update({
        where,
        data: { assigneeUserId, assignedAt },
      });
      return { previousUserId: currentId, assignedAt };
    },
    assigneeUserId ?? undefined,
  );
}
