import type { Prisma } from "@sokosumi/database";
import { PrismaRaw } from "@sokosumi/database/client";
import { sharedTable } from "@sokosumi/database/sql-tables";
import prisma from "@/lib/db/prisma";

export type MarkSeoAlertHandledResult = "handled" | "notFound" | "changed";

/**
 * Store that staff handled an alert for one run and its reasons.
 *
 * `seenAt` is the stored handling time the page showed, or null when it showed
 * none. One statement checks and writes, so a save from a page that did not see
 * the current handling never replaces it or brings back a deleted one, also when
 * two saves overlap.
 */
export async function markAdminSeoAlertHandled(
  {
    alertId,
    runId,
    reasons,
    note,
    handledBy,
    seenAt,
  }: {
    alertId: string;
    runId: string;
    reasons: string[];
    note: string | null;
    handledBy: string;
    seenAt: string | null;
  },
  client: Pick<Prisma.TransactionClient, "$queryRaw"> = prisma,
): Promise<MarkSeoAlertHandledResult> {
  const sent = PrismaRaw.sql`SELECT id FROM ${sharedTable("project_seo_analysis")}
    WHERE id = ${runId}::uuid AND coalesce("auditId", id) = ${alertId}::uuid`;
  // handledAt is the real save time, the cutoff for newer alert events. Unlike updatedAt it never runs ahead of
  // the clock, so the version step cannot hide an event.
  const handledAt = PrismaRaw.sql`timezone('UTC', now())`;
  // A page that saw no handling may only insert. A page that saw one may only update that version: an UPDATE
  // that waited for a concurrent DELETE finds no row, where an upsert would insert the stale save again.
  const write =
    seenAt === null
      ? PrismaRaw.sql`INSERT INTO ${sharedTable("seo_alert_handled")} ("alertId", "runId", reasons, note, "handledBy", "createdAt", "updatedAt", "handledAt")
          SELECT ${alertId}::uuid, id, ${reasons}::text[], ${note}, ${handledBy}, timezone('UTC', now()), timezone('UTC', now()), ${handledAt} FROM sent
          ON CONFLICT ("alertId") DO NOTHING RETURNING 1`
      : PrismaRaw.sql`UPDATE ${sharedTable("seo_alert_handled")} AS h SET "runId" = sent.id, reasons = ${reasons}::text[], note = ${note},
          "handledBy" = ${handledBy}, "handledAt" = ${handledAt},
          -- Every write moves the version on, so two writes never share the seenAt a page sends back.
          "updatedAt" = greatest(timezone('UTC', now()), h."updatedAt" + interval '1 millisecond')
          FROM sent
          WHERE h."alertId" = ${alertId}::uuid
            AND date_trunc('milliseconds', h."updatedAt") = ${seenAt}::timestamptz AT TIME ZONE 'UTC'
          RETURNING 1`;
  const [row] = await client.$queryRaw<{ found: number; written: number }[]>`
    WITH sent AS (${sent}), written AS (${write})
    SELECT (SELECT count(*)::int FROM sent) AS found, (SELECT count(*)::int FROM written) AS written`;
  if (!row?.found) return "notFound";
  return row.written ? "handled" : "changed";
}

export type ReopenSeoAlertResult = "reopened" | "changed";

/**
 * Delete the stored handling of an alert, but only the one staff saw (`seenAt`). An alert with no stored
 * handling is already open.
 */
export async function reopenAdminSeoAlert(
  { alertId, seenAt }: { alertId: string; seenAt: string },
  client: Pick<Prisma.TransactionClient, "$queryRaw"> = prisma,
): Promise<ReopenSeoAlertResult> {
  const [row] = await client.$queryRaw<{ deleted: number }[]>`
    WITH deleted AS (
      DELETE FROM ${sharedTable("seo_alert_handled")}
      WHERE "alertId" = ${alertId}::uuid
        AND date_trunc('milliseconds', "updatedAt") = ${seenAt}::timestamptz AT TIME ZONE 'UTC'
      RETURNING 1
    )
    SELECT count(*)::int AS deleted FROM deleted`;
  if (row?.deleted) return "reopened";
  // A new statement, so it sees a concurrent reopen that deleted the row while this one waited for it.
  const [left] = await client.$queryRaw<{ stored: boolean }[]>`
    SELECT EXISTS (SELECT 1 FROM ${sharedTable("seo_alert_handled")} WHERE "alertId" = ${alertId}::uuid) AS stored`;
  return left?.stored ? "changed" : "reopened";
}
