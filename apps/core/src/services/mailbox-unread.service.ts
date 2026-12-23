import { PrismaRaw as Prisma } from "@sokosumi/database/client";
import { sharedTable } from "@sokosumi/database/sql-tables";
import { v7 as uuidv7 } from "uuid";

import prisma from "@/lib/db/prisma";
import { MAILBOX_STATE } from "@/lib/mailbox/config";

/** A Mailbox the caller reads, and when their unread mail starts (`resolveMailboxCaller`). */
interface UnreadScope {
  id: string;
  unreadSince: Date;
}

/**
 * The one unread rule, as FROM and WHERE: `e` is a recorded inbound email the
 * loop guards let through, newer than what the person read of its thread and
 * than the start of their access. An email without a row never counts, so
 * neither does mail over a cap (spec T15).
 */
function unreadEmails(userId: string, mailboxes: UnreadScope[]) {
  const ids = mailboxes.map(({ id }) => id);
  // As text: a bound Date is a timestamptz, which the session's zone would shift.
  const since = mailboxes.map(({ unreadSince }) => unreadSince.toISOString());
  return Prisma.sql`
    FROM unnest(${ids}::uuid[], ${since}::text[]::timestamp[]) AS b("id", "since")
    JOIN ${sharedTable("mailbox_email")} e
      ON e."mailboxId" = b."id"
      AND e."direction" = 'inbound'
      AND e."guard" IS NULL
      AND e."receivedAt" > b."since"
    LEFT JOIN ${sharedTable("mailbox_thread_read_state")} s
      ON s."userId" = ${userId}
      AND s."mailboxId" = e."mailboxId"
      AND s."resendThreadId" = e."resendThreadId"
    WHERE (s."lastReadAt" IS NULL OR e."receivedAt" > s."lastReadAt")`;
}

/** Unread threads per Mailbox; one without any is absent. */
export async function countUnreadThreads(
  userId: string,
  mailboxes: UnreadScope[],
): Promise<Map<string, number>> {
  if (mailboxes.length === 0) return new Map();
  const rows = await prisma.$queryRaw<{ mailboxId: string; count: number }[]>`
    SELECT e."mailboxId", count(DISTINCT e."resendThreadId")::int AS "count"
    ${unreadEmails(userId, mailboxes)}
    GROUP BY e."mailboxId"
  `;
  return new Map(rows.map(({ mailboxId, count }) => [mailboxId, count]));
}

/** The newest unread email's time for each of these threads that is unread. */
export async function unreadThreads(
  userId: string,
  mailbox: UnreadScope,
  threadIds: string[],
): Promise<Map<string, Date>> {
  if (threadIds.length === 0) return new Map();
  const rows = await prisma.$queryRaw<{ threadId: string; through: Date }[]>`
    SELECT e."resendThreadId" AS "threadId", max(e."receivedAt") AS "through"
    ${unreadEmails(userId, [mailbox])}
      AND e."resendThreadId" = ANY(${threadIds}::text[])
    GROUP BY e."resendThreadId"
  `;
  return new Map(rows.map(({ threadId, through }) => [threadId, through]));
}

/**
 * Records that the person was shown the thread up to `through`, never moving
 * back. It stops at an email Core recorded, so it can neither hide later mail
 * nor store a thread id the Mailbox does not have. The lock waits for a close
 * in progress, which then leaves no row behind.
 */
export async function markMailboxThreadRead(
  userId: string,
  mailboxId: string,
  threadId: string,
  through: string,
): Promise<void> {
  await prisma.$executeRaw`
    WITH live AS (
      SELECT "id" FROM ${sharedTable("mailbox")}
      WHERE "id" = ${mailboxId}::uuid AND "state" = ${MAILBOX_STATE.ACTIVE}
      FOR SHARE
    )
    INSERT INTO ${sharedTable("mailbox_thread_read_state")} AS s
      ("id", "userId", "mailboxId", "resendThreadId", "lastReadAt")
    SELECT ${uuidv7()}::uuid, ${userId}, live."id", ${threadId}, max(e."receivedAt")
    FROM live
    JOIN ${sharedTable("mailbox_email")} e
      ON e."mailboxId" = live."id"
      AND e."resendThreadId" = ${threadId}
      AND e."direction" = 'inbound'
      AND e."receivedAt" <= ${through}::text::timestamp
    GROUP BY live."id"
    ON CONFLICT ("userId", "mailboxId", "resendThreadId")
      DO UPDATE SET "lastReadAt" = EXCLUDED."lastReadAt"
      WHERE s."lastReadAt" < EXCLUDED."lastReadAt"
  `;
}
