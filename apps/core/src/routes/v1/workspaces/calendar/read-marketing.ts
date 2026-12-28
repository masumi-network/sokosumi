import { PrismaRaw } from "@sokosumi/database/client";
import { sharedTable, sharedType } from "@sokosumi/database/sql-tables";
import type { MarketingStrategyPlan } from "@sokosumi/soko-bot";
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
  updatedAt: Date;
  projectName: string;
  approverId: string | null;
  approverName: string | null;
  approverImage: string | null;
  files: MarketingStrategyFileRow[] | null;
}

/**
 * Parsed approved plans by strategy and version (`updatedAt`; every plan write
 * goes through Prisma, which bumps it). A plan is up to 600 KB of JSON, and
 * reading and parsing a workspace's on every Calendar read cost more than all
 * its other layers. `null` is a plan that failed validation.
 */
const planCache = new Map<string, MarketingStrategyPlan | null>();
export const PLAN_CACHE_SIZE = 200;

/** The plans of these strategies, parsed: from the cache, else read once. */
export async function readPlans(
  rows: Pick<MarketingStrategyCandidateRow, "id" | "updatedAt">[],
): Promise<Map<string, MarketingStrategyPlan | null>> {
  const key = (row: { id: string; updatedAt: Date }) =>
    `${row.id}:${row.updatedAt.getTime()}`;
  // The answer is built here, not from the cache: caching a fetched plan may
  // evict one this request already found there.
  const plans = new Map<string, MarketingStrategyPlan | null>();
  const missing: string[] = [];
  for (const row of rows) {
    const cached = planCache.get(key(row));
    if (cached === undefined) missing.push(row.id);
    else plans.set(row.id, cached);
  }
  if (missing.length === 0) return plans;
  const read = await prisma.$queryRaw<
    { id: string; updatedAt: Date; plan: unknown }[]
  >`
    SELECT id, "updatedAt", plan
    FROM ${sharedTable("marketing_strategy")}
    WHERE id = ANY(${missing}::uuid[])
  `;
  for (const row of read) {
    // A plan written since the first read is newer; it is cached by its own version.
    const plan = parseMarketingPlan(row.plan);
    plans.set(row.id, plan);
    // Oldest first out; a Map keeps insertion order.
    if (planCache.size >= PLAN_CACHE_SIZE) {
      planCache.delete(planCache.keys().next().value as string);
    }
    planCache.set(key(row), plan);
  }
  return plans;
}

/** Forget every parsed plan (tests). */
export function clearMarketingPlanCache() {
  planCache.clear();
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
  // No date bound here: `plannedAt` rolls an impossible date (2026-02-31 is
  // March 3), so only it decides the range, in JS below.
  // Pre-filter in SQL so strategies with no non-social pieces never
  // transfer their plan JSONB over the wire; surviving rows still go through
  // whole-plan `parseMarketingPlan` validation below.
  const rows = await prisma.$queryRaw<MarketingStrategyCandidateRow[]>`
    WITH candidates AS (
      SELECT
        ms.id,
        ms."projectId",
        ms."updatedAt",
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
        )
    )
    SELECT
      c.id,
      c."projectId",
      c."updatedAt",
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
  const plans = await readPlans(rows);
  const parsedStrategies = rows.flatMap((row) => {
    const plan = plans.get(row.id);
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
        // The cheap checks first: most entries are Social posts, and
        // placing one in its time zone is the costly part.
        if (
          entry.socialPostId ||
          socialPostProvider(entry.channel) ||
          entry.status === "skipped" ||
          (query.agendaOnly && !AGENDA_STATUSES.includes(entry.status))
        ) {
          return [];
        }
        const scheduledAt = plannedAt(entry, timeZone);
        if (
          !scheduledAt ||
          scheduledAt < query.from ||
          scheduledAt >= query.to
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
