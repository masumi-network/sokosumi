import { PrismaRaw } from "@sokosumi/database/client";
import { sharedTable, sharedType } from "@sokosumi/database/sql-tables";
import { CMO_CHANNELS } from "@sokosumi/utils";

import { zonedDateTimeLocalToUtc } from "@/helpers/task-schedule";
import { createNetworkScope } from "@/lib/db/network-scope";
import prisma from "@/lib/db/prisma";
import { marketingPieceCalendarItemSchema } from "@/schemas/workspace-calendar.schema";
import { socialPostProvider } from "@/services/marketing-strategy.service";

import {
  type CalendarReader,
  calendarEntrySource,
  calendarPerson,
  pageInMemory,
} from "./read-shared.js";

const DAY_MS = 24 * 60 * 60 * 1000;
const AGENDA_STATUSES = ["idea", "draft", "scheduled"] as const;
const LIVE_SOCIAL_CHANNELS = Object.keys(CMO_CHANNELS).filter(
  (channel) => socialPostProvider(channel) !== null,
);

interface MarketingPieceRow {
  strategyId: string;
  projectId: string;
  projectName: string;
  approverId: string | null;
  approverName: string | null;
  approverImage: string | null;
  timeZone: string | null;
  entryId: string | null;
  date: string | null;
  time: string | null;
  title: string | null;
  channel: string | null;
  format: string | null;
  status: string | null;
  fileId: string | null;
}

/**
 * The approved Marketing strategy's pieces that are not Social posts (ADR
 * 0062), at the plan's date and time in the Project's time zone. A plan
 * holds at most 120 entries, so range and cursor are applied in memory.
 */
export const readMarketing: CalendarReader = async (ctx) => {
  const { workspaceId, query, options } = ctx;
  const scope = createNetworkScope("mainnet");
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
  const rows = await prisma.$queryRaw<MarketingPieceRow[]>`
    SELECT
      ms.id AS "strategyId",
      ms."projectId",
      p.name AS "projectName",
      u.id AS "approverId",
      u.name AS "approverName",
      u.image AS "approverImage",
      tz.timezone AS "timeZone",
      entry->>'id' AS "entryId",
      entry->>'date' AS date,
      entry->>'time' AS time,
      entry->>'title' AS title,
      entry->>'channel' AS channel,
      entry->>'format' AS format,
      entry->>'status' AS status,
      msf."fileResourceId" AS "fileId"
    FROM ${sharedTable("marketing_strategy")} ms
    JOIN ${sharedTable("project")} p ON p.id = ms."projectId"
    LEFT JOIN ${sharedTable("user")} u ON u.id = ms."approvedByUserId"
    LEFT JOIN LATERAL (
      SELECT s.timezone
      FROM ${scope.networkTable("soko_bot_schedule")} s
      JOIN ${sharedTable("soko_bot")} b ON b.id = s."sokoBotId"
      WHERE b."projectId" = ms."projectId"
        AND s."systemKey" IS NOT NULL
      LIMIT 1
    ) tz ON TRUE
    CROSS JOIN LATERAL jsonb_array_elements(
      CASE
        WHEN jsonb_typeof(ms.plan->'calendar') = 'array' THEN ms.plan->'calendar'
        ELSE '[]'::jsonb
      END
    ) AS entry
    LEFT JOIN ${sharedTable("marketing_strategy_file")} msf
      ON msf."marketingStrategyId" = ms.id
      AND msf."entryId" = entry->>'id'
      AND EXISTS (
        SELECT 1
        FROM ${sharedTable("file_resource")} fr
        WHERE fr.id = msf."fileResourceId"
          AND fr.lifecycle = 'ACTIVE'::${sharedType("FileResourceLifecycle")}
      )
    WHERE ms."approvedAt" IS NOT NULL
      AND p."workspaceId" = ${workspaceId}::uuid
      ${projectFilter}
      AND jsonb_typeof(entry) = 'object'
      AND COALESCE(entry->>'socialPostId', '') = ''
      AND COALESCE(entry->>'status', '') != 'skipped'
      AND NOT (LOWER(TRIM(COALESCE(entry->>'channel', ''))) = ANY(${LIVE_SOCIAL_CHANNELS}::text[]))
      AND COALESCE(entry->>'date', '') >= ${minDate}
      AND COALESCE(entry->>'date', '') <= ${maxDate}
  `;
  return pageInMemory(
    rows.flatMap((row) => {
      const entryId = row.entryId?.trim();
      const date = row.date?.trim();
      const title = row.title?.trim();
      const channel = row.channel?.trim().toLowerCase();
      const format = row.format?.trim();
      const status = row.status;
      if (!entryId || !date || !title || !channel || !format || !status) {
        return [];
      }
      if (
        socialPostProvider(channel) ||
        status === "skipped" ||
        (query.agendaOnly &&
          !(AGENDA_STATUSES as readonly string[]).includes(status))
      ) {
        return [];
      }
      const timeZone = row.timeZone ?? "UTC";
      const scheduledAt = zonedDateTimeLocalToUtc(
        `${date}T${row.time ?? "09:00"}`,
        timeZone,
      );
      if (!scheduledAt || scheduledAt < query.from || scheduledAt >= query.to) {
        return [];
      }
      const approver = row.approverId
        ? {
            id: row.approverId,
            name: row.approverName ?? "",
            image: row.approverImage,
          }
        : null;
      const parsed = marketingPieceCalendarItemSchema.safeParse({
        kind: "marketingPiece",
        id: `marketing:${row.strategyId}:${entryId}`,
        scheduledAt: scheduledAt.toISOString(),
        strategyId: row.strategyId,
        entryId,
        title,
        channel,
        format,
        status,
        // Only a file that still exists; the entry's own fileId can outlive it.
        fileId: row.fileId ?? null,
        projectName: row.projectName,
        ...calendarEntrySource({
          workspaceId,
          projectId: row.projectId,
        }),
        // The plan is Cuso's; the member who approved it answers for it.
        person: calendarPerson(approver),
      });
      return parsed.success ? [parsed.data] : [];
    }),
    ctx,
  );
};
