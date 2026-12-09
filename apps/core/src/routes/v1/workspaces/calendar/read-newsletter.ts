import type { NewsletterIssueStatus } from "@sokosumi/database";
import { PrismaRaw } from "@sokosumi/database/client";
import { sharedTable, sharedType } from "@sokosumi/database/sql-tables";
import { NEWSLETTER_BETA_ORGANIZATION_SLUG } from "@sokosumi/utils";

import prisma from "@/lib/db/prisma";
import { isEvalWorkspace } from "@/lib/evals/eval-guard";
import { newsletterIssueCalendarItemSchema } from "@/schemas/workspace-calendar.schema";

import {
  type CalendarReader,
  calendarEntrySource,
  calendarPerson,
  pageInMemory,
} from "./read-shared.js";

interface NewsletterIssueCalendarRow {
  id: string;
  subject: string;
  status: NewsletterIssueStatus;
  scheduledAt: Date | null;
  sentAt: Date | null;
  projectId: string;
  workspaceId: string;
  projectName: string;
  creatorId: string | null;
  creatorName: string | null;
  creatorImage: string | null;
}

/** Newsletter issues at their scheduled time, else their sent time. */
export const readNewsletter: CalendarReader = async (ctx) => {
  const { workspaceId, userId, query, options } = ctx;
  const evalWorkspace = await isEvalWorkspace(workspaceId);
  const accessJoin = evalWorkspace
    ? PrismaRaw.empty
    : PrismaRaw.sql`
      JOIN ${sharedTable("workspace")} w ON w.id = ni."workspaceId"
      JOIN ${sharedTable("organization")} o ON o.id = w."organizationId"
        AND o.slug = ${NEWSLETTER_BETA_ORGANIZATION_SLUG}
    `;
  const projectFilter = options.projectId
    ? PrismaRaw.sql`AND ni."projectId" = ${options.projectId}::uuid`
    : PrismaRaw.empty;
  const ownerFilter =
    query.scope === "owned"
      ? PrismaRaw.sql`AND ni."creatorUserId" = ${userId}`
      : PrismaRaw.empty;
  const statusFilter = query.agendaOnly
    ? PrismaRaw.sql`AND ni.status IN (
        'NEEDS_APPROVAL'::${sharedType("NewsletterIssueStatus")},
        'SCHEDULED'::${sharedType("NewsletterIssueStatus")},
        'SENDING'::${sharedType("NewsletterIssueStatus")}
      )`
    : PrismaRaw.sql`AND ni.status NOT IN (
        'DRAFT'::${sharedType("NewsletterIssueStatus")},
        'CANCELED'::${sharedType("NewsletterIssueStatus")}
      )`;
  const fromIso = query.from.toISOString();
  const toIso = query.to.toISOString();
  const issues = await prisma.$queryRaw<NewsletterIssueCalendarRow[]>`
    SELECT
      ni.id,
      ni.subject,
      ni.status::text AS status,
      ni."scheduledAt",
      ni."sentAt",
      ni."projectId",
      ni."workspaceId",
      p.name AS "projectName",
      u.id AS "creatorId",
      u.name AS "creatorName",
      u.image AS "creatorImage"
    FROM ${sharedTable("newsletter_issue")} ni
    ${accessJoin}
    JOIN ${sharedTable("project")} p ON p.id = ni."projectId"
    LEFT JOIN ${sharedTable("user")} u ON u.id = ni."creatorUserId"
    WHERE ni."workspaceId" = ${workspaceId}::uuid
      ${projectFilter}
      ${ownerFilter}
      ${statusFilter}
      AND (
        (
          ni."scheduledAt" >= (${fromIso}::timestamptz AT TIME ZONE 'UTC')
          AND ni."scheduledAt" < (${toIso}::timestamptz AT TIME ZONE 'UTC')
        )
        OR (
          ni."scheduledAt" IS NULL
          AND ni."sentAt" >= (${fromIso}::timestamptz AT TIME ZONE 'UTC')
          AND ni."sentAt" < (${toIso}::timestamptz AT TIME ZONE 'UTC')
        )
      )
  `;
  return pageInMemory(
    issues.flatMap((issue) => {
      const scheduledAt = issue.scheduledAt ?? issue.sentAt;
      const creator = issue.creatorId
        ? {
            id: issue.creatorId,
            name: issue.creatorName ?? "",
            image: issue.creatorImage,
          }
        : null;
      return scheduledAt
        ? [
            newsletterIssueCalendarItemSchema.parse({
              kind: "newsletterIssue",
              id: `newsletter:${issue.id}`,
              scheduledAt: scheduledAt.toISOString(),
              issueId: issue.id,
              subject: issue.subject,
              status: issue.status,
              projectName: issue.projectName,
              ...calendarEntrySource({
                workspaceId: issue.workspaceId,
                projectId: issue.projectId,
              }),
              person: calendarPerson(creator),
            }),
          ]
        : [];
    }),
    ctx,
  );
};
