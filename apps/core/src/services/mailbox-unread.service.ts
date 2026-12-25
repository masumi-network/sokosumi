import type { Prisma as PrismaTypes } from "@sokosumi/database";
import { PrismaRaw as Prisma } from "@sokosumi/database/client";
import { sharedTable } from "@sokosumi/database/sql-tables";
import { v7 as uuidv7 } from "uuid";

import prisma from "@/lib/db/prisma";
import { retriedTransaction } from "@/lib/db/transaction";
import { readableMailboxes } from "@/lib/mailbox/access";

/** One more than a badge shows ("99+"): counting stops here. */
export const UNREAD_COUNT_LIMIT = 100;

/**
 * The one unread rule, as FROM and WHERE beside a `readableMailboxes` row `b`:
 * `e` is a recorded inbound email the loop guards let through, newer than what
 * the person read of its thread, than the start of their access and than what
 * the thread is done through. A thread outside the inbox counts as done forever.
 * An email without a row never counts (spec T4, T15).
 * The three `…_unread_idx` indexes hold every column it reads of them, in one
 * order: a merge of index-only scans.
 * The three times stay one condition: PostgreSQL takes each condition to keep a
 * third of the rows, and with one per join it looked every thread up singly
 * (p95 3 s at 500,000 threads).
 */
function unreadEmails(userId: string) {
  return Prisma.sql`
    FROM ${sharedTable("mailbox_email")} e
    LEFT JOIN ${sharedTable("mailbox_thread_read_state")} s
      ON s."userId" = ${userId}
      AND s."mailboxId" = b."id"
      AND s."resendThreadId" = e."resendThreadId"
    LEFT JOIN ${sharedTable("mailbox_thread")} d
      ON d."mailboxId" = b."id"
      AND d."resendThreadId" = e."resendThreadId"
    WHERE e."mailboxId" = b."id"
      AND e."direction" = 'inbound'
      AND e."guard" IS NULL
      AND e."receivedAt" > GREATEST(b."since", s."lastReadAt",
        CASE WHEN d."folder" IS NULL THEN d."doneThrough" ELSE 'infinity' END)`;
}

/**
 * Unread threads per Mailbox, up to `UNREAD_COUNT_LIMIT`. Access is decided in
 * the same statement: a Mailbox the person no longer reads is absent.
 * shortcut: with nothing unread it walks every recorded thread (p95 240 ms at
 * 500,000), store a count per person when Mailboxes near a million.
 */
export async function countUnreadThreads(
  userId: string,
  mailboxIds: string[],
): Promise<Map<string, number>> {
  if (mailboxIds.length === 0) return new Map();
  const rows = await prisma.$queryRaw<{ mailboxId: string; count: number }[]>`
    WITH b AS MATERIALIZED (${readableMailboxes(userId, mailboxIds)})
    SELECT b."id" AS "mailboxId", (
      SELECT count(*)::int FROM (
        SELECT 1 ${unreadEmails(userId)}
        GROUP BY e."resendThreadId"
        LIMIT ${UNREAD_COUNT_LIMIT}
      ) t
    ) AS "count"
    FROM b
  `;
  return new Map(rows.map(({ mailboxId, count }) => [mailboxId, count]));
}

/** The newest unread email's time for each of these threads that is unread. */
export async function unreadThreads(
  userId: string,
  mailboxId: string,
  threadIds: string[],
): Promise<Map<string, Date>> {
  if (threadIds.length === 0) return new Map();
  const rows = await prisma.$queryRaw<{ threadId: string; through: Date }[]>`
    WITH b AS MATERIALIZED (${readableMailboxes(userId, [mailboxId])})
    SELECT t."threadId", t."through"
    FROM b CROSS JOIN LATERAL (
      SELECT e."resendThreadId" AS "threadId", max(e."receivedAt") AS "through"
      ${unreadEmails(userId)}
        AND e."resendThreadId" = ANY(${threadIds}::text[])
      GROUP BY e."resendThreadId"
    ) t
  `;
  return new Map(rows.map(({ threadId, through }) => [threadId, through]));
}

/** Whether this email counts as unread for the person, read in the caller's transaction. */
export async function isEmailUnread(
  tx: PrismaTypes.TransactionClient,
  userId: string,
  mailboxId: string,
  emailId: string,
): Promise<boolean> {
  const rows = await tx.$queryRaw<unknown[]>`
    WITH b AS MATERIALIZED (${readableMailboxes(userId, [mailboxId])})
    SELECT 1 FROM b CROSS JOIN LATERAL (
      SELECT 1 ${unreadEmails(userId)} AND e."resendEmailId" = ${emailId}
    ) t
  `;
  return rows.length > 0;
}

/**
 * Where the person's reading of one thread stands: mail after this time is new
 * to them. Their read mark, the start of their access or what the thread is
 * done through, whichever is latest.
 * And whether they can mark it unread: only with mail that counts once their
 * read mark moves back, so not while it is done or outside the inbox.
 * Null when they do not read the Mailbox.
 */
export async function threadReadUntil(
  userId: string,
  mailboxId: string,
  threadId: string,
): Promise<{ readUntil: Date; canMarkUnread: boolean } | null> {
  const rows = await prisma.$queryRaw<
    { readUntil: Date; canMarkUnread: boolean }[]
  >`
    WITH b AS MATERIALIZED (${readableMailboxes(userId, [mailboxId])})
    SELECT GREATEST(b."since", s."lastReadAt", d."doneThrough") AS "readUntil",
      EXISTS (
        SELECT 1
        FROM ${sharedTable("mailbox_email")} e
        WHERE e."mailboxId" = b."id"
          AND e."resendThreadId" = ${threadId}
          AND e."direction" = 'inbound'
          AND e."guard" IS NULL
          AND d."folder" IS NULL
          AND e."receivedAt" > GREATEST(b."since", d."doneThrough")
      ) AS "canMarkUnread"
    FROM b
    LEFT JOIN ${sharedTable("mailbox_thread_read_state")} s
      ON s."userId" = ${userId}
      AND s."mailboxId" = b."id"
      AND s."resendThreadId" = ${threadId}
    LEFT JOIN ${sharedTable("mailbox_thread")} d
      ON d."mailboxId" = b."id"
      AND d."resendThreadId" = ${threadId}
  `;
  return rows[0] ?? null;
}

/**
 * Waits for whatever is ending the person's access (a roster change, a leave,
 * a close or a disconnect) and holds off the next, in `lockRoster`'s order.
 * `alone` also keeps out everyone else who locks the Mailbox, such as an
 * assignment, a read mark or another email's alerts. Read what the locks
 * protect in a later statement: only that one sees what they waited for.
 */
export async function lockMailboxReader(
  tx: PrismaTypes.TransactionClient,
  userId: string,
  mailboxId: string,
  { alone = false } = {},
): Promise<void> {
  await tx.$executeRaw`
    SELECT 1
    FROM ${sharedTable("mailbox")} b
    JOIN ${sharedTable("workspace")} w ON w."id" = b."workspaceId"
    JOIN ${sharedTable("member")} m
      ON m."organizationId" = w."organizationId" AND m."userId" = ${userId}
    JOIN ${sharedTable("user")} u ON u."id" = m."userId"
    WHERE b."id" = ${mailboxId}::uuid
    FOR SHARE OF u, m
    ${alone ? Prisma.sql`FOR NO KEY UPDATE OF b` : Prisma.sql`FOR SHARE OF b`}
  `;
}

/**
 * Records that the person was shown the thread up to `through`, never moving
 * back. It stops at an email Core recorded, so it can neither hide later mail
 * nor store a thread the Mailbox does not have.
 *
 * The insert is its own statement so that it sees what the locks waited for,
 * and writes nothing once the person no longer reads the Mailbox.
 */
export async function markMailboxThreadRead(
  userId: string,
  mailboxId: string,
  threadId: string,
  through: string,
): Promise<void> {
  await retriedTransaction(async (tx) => {
    await lockMailboxReader(tx, userId, mailboxId);
    await tx.$executeRaw`
      WITH b AS (${readableMailboxes(userId, [mailboxId])})
      INSERT INTO ${sharedTable("mailbox_thread_read_state")} AS s
        ("id", "userId", "mailboxId", "resendThreadId", "lastReadAt")
      SELECT ${uuidv7()}::uuid, ${userId}, b."id", ${threadId}, max(e."receivedAt")
      FROM b
      JOIN ${sharedTable("mailbox_email")} e
        ON e."mailboxId" = b."id"
        AND e."resendThreadId" = ${threadId}
        AND e."direction" = 'inbound'
        AND e."receivedAt" <= ${through}::text::timestamp
      GROUP BY b."id"
      ON CONFLICT ("userId", "mailboxId", "resendThreadId")
        DO UPDATE SET "lastReadAt" = EXCLUDED."lastReadAt"
        WHERE s."lastReadAt" < EXCLUDED."lastReadAt"
    `;
  }, "The Mailbox changed at the same time. Try again.");
}

/**
 * Makes the thread's newest email that counts unread again, for this person
 * only: their read mark goes to just before it. Without a mark, or with one
 * before that email, the thread is unread already.
 * It takes no locks as the read mark does: it only moves back a row that is
 * there, which gives nobody anything once their access has ended.
 */
export async function markMailboxThreadUnread(
  userId: string,
  mailboxId: string,
  threadId: string,
): Promise<void> {
  await prisma.$executeRaw`
    WITH b AS MATERIALIZED (${readableMailboxes(userId, [mailboxId])})
    UPDATE ${sharedTable("mailbox_thread_read_state")} s
    SET "lastReadAt" = n."at" - interval '1 millisecond'
    FROM b
    LEFT JOIN ${sharedTable("mailbox_thread")} d
      ON d."mailboxId" = b."id"
      AND d."resendThreadId" = ${threadId}
    CROSS JOIN LATERAL (
      SELECT max(e."receivedAt") AS "at"
      FROM ${sharedTable("mailbox_email")} e
      WHERE e."mailboxId" = b."id"
        AND e."resendThreadId" = ${threadId}
        AND e."direction" = 'inbound'
        AND e."guard" IS NULL
    ) n
    WHERE s."userId" = ${userId}
      AND s."mailboxId" = b."id"
      AND s."resendThreadId" = ${threadId}
      AND s."lastReadAt" >= n."at"
      AND d."folder" IS NULL
      AND n."at" > GREATEST(b."since", d."doneThrough")
  `;
}
