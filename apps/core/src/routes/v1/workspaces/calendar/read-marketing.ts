import { PrismaRaw } from "@sokosumi/database/client";
import { sharedTable, sharedType } from "@sokosumi/database/sql-tables";
import { CMO_CHANNELS } from "@sokosumi/utils";

import prisma from "@/lib/db/prisma";
import { marketingPieceCalendarItemSchema } from "@/schemas/workspace-calendar.schema";
import {
  parseMarketingPlan,
  plannedAt,
  planTimeZones,
  socialPostProvider,
} from "@/services/marketing-strategy.service";

import {
  type CalendarReader,
  calendarEntrySource,
  calendarPerson,
  NO_ENTRIES,
  pageInMemory,
} from "./read-shared.js";

const DAY_MS = 24 * 60 * 60 * 1000;
const AGENDA_STATUSES = ["idea", "draft", "scheduled"];
const LIVE_SOCIAL_CHANNELS = Object.keys(CMO_CHANNELS).filter(
  (channel) => socialPostProvider(channel) !== null,
);

interface MarketingStrategyFileRow {
  entryId: string;
  fileResourceId: string;
}

interface MarketingStrategyCandidateRow {
  id: string;
  projectId: string;
  plan: unknown;
  projectName: string;
  approverId: string | null;
  approverName: string | null;
  approverImage: string | null;
  files: MarketingStrategyFileRow[] | null;
}

/**
 * The approved Marketing strategy's pieces that are not Social posts (ADR
 * 0062), at the plan's date and time in the Project's time zone. A plan
 * holds at most 120 entries, so range and cursor are applied in memory.
 */
export const readMarketing: CalendarReader = async (ctx) => {
  const { workspaceId, query, options } = ctx;
  const projectFilter = options.projectId
    ? PrismaRaw.sql`AND p.id = ${options.projectId}::uuid`
    : PrismaRaw.empty;
  // Pad by one day on both ends so every IANA time zone (UTC-12..UTC+14) is covered
  // before exact instant filtering in JS.
  const minDate = new Date(query.from.getTime() - DAY_MS)
    .toISOString()
    .slice(0, 10);
  const maxDate = new Date(query.to.getTime() + DAY_MS)
    .toISOString()
    .slice(0, 10);
  // Pre-filter in SQL so strategies with no non-social pieces in range never
  // transfer their plan JSONB over the wire; surviving rows still go through
  // whole-plan `parseMarketingPlan` validation below.
  const rows = await prisma.$queryRaw<MarketingStrategyCandidateRow[]>`
    WITH candidates AS (
      SELECT
        ms.id,
        ms."projectId",
        ms.plan,
        p.name AS "projectName",
        u.id AS "approverId",
        u.name AS "approverName",
        u.image AS "approverImage"
      FROM ${sharedTable("marketing_strategy")} ms
      JOIN ${sharedTable("project")} p ON p.id = ms."projectId"
      LEFT JOIN ${sharedTable("user")} u ON u.id = ms."approvedByUserId"
      WHERE ms."approvedAt" IS NOT NULL
        AND p."workspaceId" = ${workspaceId}::uuid
        ${projectFilter}
        AND EXISTS (
          SELECT 1
          FROM jsonb_array_elements(
            CASE
              WHEN jsonb_typeof(ms.plan->'calendar') = 'array' THEN ms.plan->'calendar'
              ELSE '[]'::jsonb
            END
          ) AS entry
          WHERE jsonb_typeof(entry) = 'object'
            AND COALESCE(entry->>'socialPostId', '') = ''
            AND LOWER(TRIM(COALESCE(entry->>'status', ''))) != 'skipped'
            AND NOT (LOWER(TRIM(COALESCE(entry->>'channel', ''))) = ANY(${LIVE_SOCIAL_CHANNELS}::text[]))
            AND TRIM(COALESCE(entry->>'date', '')) >= ${minDate}
            AND TRIM(COALESCE(entry->>'date', '')) <= ${maxDate}
        )
    )
    SELECT
      c.id,
      c."projectId",
      c.plan,
      c."projectName",
      c."approverId",
      c."approverName",
      c."approverImage",
      f.files
    FROM candidates c
    LEFT JOIN (
      SELECT
        msf."marketingStrategyId",
        json_agg(
          json_build_object(
            'entryId', msf."entryId",
            'fileResourceId', msf."fileResourceId"
          )
        ) AS files
      FROM ${sharedTable("marketing_strategy_file")} msf
      JOIN ${sharedTable("file_resource")} fr
        ON fr.id = msf."fileResourceId"
        AND fr.lifecycle = 'ACTIVE'::${sharedType("FileResourceLifecycle")}
      WHERE msf."marketingStrategyId" IN (SELECT id FROM candidates)
      GROUP BY msf."marketingStrategyId"
    ) f ON f."marketingStrategyId" = c.id
  `;
  const parsedStrategies = rows.flatMap((row) => {
    const plan = parseMarketingPlan(row.plan);
    return plan ? [{ row, plan }] : [];
  });
  if (parsedStrategies.length === 0) {
    return NO_ENTRIES;
  }
  const zones = await planTimeZones([
    ...new Set(parsedStrategies.map(({ row }) => row.projectId)),
  ]);
  const fileIds = new Map<string, string>();
  for (const { row } of parsedStrategies) {
    for (const file of row.files ?? []) {
      fileIds.set(`${row.id}:${file.entryId}`, file.fileResourceId);
    }
  }
  return pageInMemory(
    parsedStrategies.flatMap(({ row, plan }) => {
      const timeZone = zones.get(row.projectId) ?? "UTC";
      const approver = row.approverId
        ? {
            id: row.approverId,
            name: row.approverName ?? "",
            image: row.approverImage,
          }
        : null;
      return plan.calendar.flatMap((entry) => {
        const scheduledAt = plannedAt(entry, timeZone);
        if (
          !scheduledAt ||
          scheduledAt < query.from ||
          scheduledAt >= query.to ||
          entry.socialPostId ||
          socialPostProvider(entry.channel) ||
          entry.status === "skipped" ||
          (query.agendaOnly && !AGENDA_STATUSES.includes(entry.status))
        ) {
          return [];
        }
        return [
          marketingPieceCalendarItemSchema.parse({
            kind: "marketingPiece",
            id: `marketing:${row.id}:${entry.id}`,
            scheduledAt: scheduledAt.toISOString(),
            strategyId: row.id,
            entryId: entry.id,
            title: entry.title,
            channel: entry.channel,
            format: entry.format,
            status: entry.status,
            // Only a file that still exists; the entry's own fileId can outlive it.
            fileId: fileIds.get(`${row.id}:${entry.id}`) ?? null,
            projectName: row.projectName,
            ...calendarEntrySource({
              workspaceId,
              projectId: row.projectId,
            }),
            // The plan is Cuso's; the member who approved it answers for it.
            person: calendarPerson(approver),
          }),
        ];
      });
    }),
    ctx,
  );
};
