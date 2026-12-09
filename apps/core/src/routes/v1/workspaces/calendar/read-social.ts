import { type Prisma, SocialPostStatus } from "@sokosumi/database";
import { PrismaRaw } from "@sokosumi/database/client";
import { sharedTable, sharedType } from "@sokosumi/database/sql-tables";

import { parseSocialPostMedia } from "@/helpers/social-post-media";
import { isSocialPostWaitingForQuote } from "@/helpers/social-post-quote";
import { summarizeSocialPostThread } from "@/helpers/social-post-thread";
import prisma from "@/lib/db/prisma";
import { socialPostCalendarItemSchema } from "@/schemas/workspace-calendar.schema";

import {
  type CalendarReader,
  calendarEntrySource,
  calendarPerson,
  idFilterAtCursorTime,
  layerPage,
  readWithCalendarTotal,
} from "./read-shared.js";

interface SocialPostThreadPartRow {
  position: number;
  externalPostId: string | null;
  error: string | null;
}

interface SocialPostCalendarRow {
  id: string;
  provider: string;
  text: string;
  status: SocialPostStatus;
  revision: number;
  publishedExternalId: string | null;
  quotedPostId: string | null;
  quotedStatus: SocialPostStatus | null;
  quotedPublishedExternalId: string | null;
  needsAttentionReason: string | null;
  publishingThreadPartPosition: number | null;
  lastError: string | null;
  scheduledAt: Date;
  projectId: string;
  externalHandle: string | null;
  avatarUrl: string | null;
  projectName: string;
  scheduledByUserId: string | null;
  scheduledByUserName: string | null;
  scheduledByUserImage: string | null;
  media: unknown;
  lastAttemptOutcome: string | null;
  lastAttemptErrorKind: string | null;
  hasLastAttempt: boolean;
  threadParts: SocialPostThreadPartRow[] | null;
}

export const readSocial: CalendarReader = async (ctx) => {
  const { workspaceId, userId, query, options } = ctx;
  const { cursor, from, to } = query;
  const maxCandidates = query.limit + 1;
  const socialBaseWhere: Prisma.SocialPostWhereInput = {
    workspaceId,
    ...(options.projectId ? { projectId: options.projectId } : {}),
    ...(query.scope === "owned" ? { scheduledByUserId: userId } : {}),
    // The agenda view shows only what is still to come: a scheduled,
    // needs-approval, or publishing post whose `scheduledAt` is today or later
    // (the `from` bound below). Everything else is history the agenda would
    // filter out anyway.
    ...(query.agendaOnly
      ? {
          status: {
            in: [
              SocialPostStatus.NEEDS_APPROVAL,
              SocialPostStatus.SCHEDULED,
              SocialPostStatus.PUBLISHING,
            ],
          },
        }
      : { status: { not: "DRAFT" } }),
    scheduledAt: { gte: from, lt: to },
  };
  const projectFilter = options.projectId
    ? PrismaRaw.sql`AND sp."projectId" = ${options.projectId}::uuid`
    : PrismaRaw.empty;
  const ownerFilter =
    query.scope === "owned"
      ? PrismaRaw.sql`AND sp."scheduledByUserId" = ${userId}`
      : PrismaRaw.empty;
  const statusFilter = query.agendaOnly
    ? PrismaRaw.sql`AND sp.status IN (
        'NEEDS_APPROVAL'::${sharedType("SocialPostStatus")},
        'SCHEDULED'::${sharedType("SocialPostStatus")},
        'PUBLISHING'::${sharedType("SocialPostStatus")}
      )`
    : PrismaRaw.sql`AND sp.status != 'DRAFT'::${sharedType("SocialPostStatus")}`;
  const atCursorTime = cursor && idFilterAtCursorTime("social:", cursor);
  const cursorAt = cursor
    ? PrismaRaw.sql`(${cursor.scheduledAt}::timestamptz AT TIME ZONE 'UTC')`
    : null;
  const cursorSql =
    cursor && cursorAt
      ? atCursorTime?.id?.gt
        ? PrismaRaw.sql`AND (sp."scheduledAt", sp.id) > (${cursorAt}, ${atCursorTime.id.gt}::uuid)`
        : atCursorTime
          ? PrismaRaw.sql`AND sp."scheduledAt" >= ${cursorAt}`
          : PrismaRaw.sql`AND sp."scheduledAt" > ${cursorAt}`
      : PrismaRaw.empty;

  const [posts, postCount] = await readWithCalendarTotal(
    prisma.$queryRaw<SocialPostCalendarRow[]>`
      WITH page AS (
        SELECT
          sp.id,
          sp.provider,
          sp.text,
          sp.status::text AS status,
          sp.revision,
          sp."publishedExternalId",
          sp."quotedPostId",
          sp."needsAttentionReason",
          sp."publishingThreadPartPosition",
          sp."lastError",
          sp."scheduledAt",
          sp."projectId",
          sp."socialConnectionId",
          sp."scheduledByUserId",
          CASE WHEN sp.media = '[]'::jsonb THEN NULL ELSE sp.media END AS media
        FROM ${sharedTable("social_post")} sp
        WHERE sp."workspaceId" = ${workspaceId}::uuid
          ${projectFilter}
          ${ownerFilter}
          ${statusFilter}
          AND sp."scheduledAt" >= (${from.toISOString()}::timestamptz AT TIME ZONE 'UTC')
          AND sp."scheduledAt" < (${to.toISOString()}::timestamptz AT TIME ZONE 'UTC')
          ${cursorSql}
        ORDER BY sp."scheduledAt" ASC, sp.id ASC
        LIMIT ${maxCandidates}
      )
      SELECT
        page.id,
        page.provider,
        page.text,
        page.status,
        page.revision,
        page."publishedExternalId",
        page."quotedPostId",
        qp."quotedStatus",
        qp."quotedPublishedExternalId",
        page."needsAttentionReason",
        page."publishingThreadPartPosition",
        page."lastError",
        page."scheduledAt",
        page."projectId",
        sc."externalHandle",
        sc."avatarUrl",
        p.name AS "projectName",
        u.id AS "scheduledByUserId",
        u.name AS "scheduledByUserName",
        u.image AS "scheduledByUserImage",
        page.media,
        la.outcome AS "lastAttemptOutcome",
        la."errorKind" AS "lastAttemptErrorKind",
        (la."socialPostId" IS NOT NULL) AS "hasLastAttempt",
        tp.parts AS "threadParts"
      FROM page
      JOIN ${sharedTable("project")} p ON p.id = page."projectId"
      LEFT JOIN ${sharedTable("project_social_connection")} sc ON sc.id = page."socialConnectionId"
      LEFT JOIN ${sharedTable("user")} u ON u.id = page."scheduledByUserId"
      LEFT JOIN LATERAL (
        SELECT
          q.status::text AS "quotedStatus",
          q."publishedExternalId" AS "quotedPublishedExternalId"
        FROM ${sharedTable("social_post")} q
        WHERE page."quotedPostId" IS NOT NULL AND q.id = page."quotedPostId"
      ) qp ON TRUE
      LEFT JOIN (
        SELECT DISTINCT ON (a."socialPostId")
          a."socialPostId",
          a.outcome,
          a."errorKind"
        FROM ${sharedTable("social_post_publish_attempt")} a
        WHERE a."socialPostId" IN (SELECT id FROM page)
        ORDER BY a."socialPostId", a.attempt DESC
      ) la ON la."socialPostId" = page.id
      LEFT JOIN (
        SELECT
          t."postId",
          json_agg(
            json_build_object(
              'position', t.position,
              'externalPostId', t."externalPostId",
              'error', t.error
            )
            ORDER BY t.position ASC
          ) AS parts
        FROM ${sharedTable("social_post_thread_part")} t
        WHERE t."postId" IN (SELECT id FROM page)
        GROUP BY t."postId"
      ) tp ON tp."postId" = page.id
      ORDER BY page."scheduledAt" ASC, page.id ASC
    `,
    () => prisma.socialPost.count({ where: socialBaseWhere }),
    ctx,
  );
  const now = new Date();
  const socialItems = posts.map((post) => {
    const media =
      post.media === null ? [] : parseSocialPostMedia(post.media, post.id);
    const scheduledByUser = post.scheduledByUserId
      ? {
          id: post.scheduledByUserId,
          name: post.scheduledByUserName ?? "",
          image: post.scheduledByUserImage,
        }
      : null;
    const quotedPost = post.quotedStatus
      ? {
          status: post.quotedStatus,
          publishedExternalId: post.quotedPublishedExternalId,
        }
      : null;
    return socialPostCalendarItemSchema.parse({
      kind: "socialPost",
      // A post nobody scheduled came off a project's feed.
      automation: !scheduledByUser,
      id: `social:${post.id}`,
      postId: post.id,
      quotedPostId: post.quotedPostId,
      needsAttentionReason: post.needsAttentionReason,
      waitingForQuotedPost: isSocialPostWaitingForQuote(post, quotedPost, now),
      ...summarizeSocialPostThread({
        publishedExternalId: post.publishedExternalId,
        lastError: post.lastError,
        publishingThreadPartPosition: post.publishingThreadPartPosition,
        threadParts: post.threadParts ?? [],
      }),
      provider: post.provider,
      text: post.text,
      status: post.status,
      revision: post.revision,
      externalHandle: post.externalHandle ?? null,
      avatarUrl: post.avatarUrl ?? null,
      projectName: post.projectName,
      scheduledByName: scheduledByUser?.name ?? null,
      scheduledByImage: scheduledByUser?.image ?? null,
      attachmentCount: media.length,
      previewMedia: media[0]
        ? { fileUrl: media[0].fileUrl, kind: media[0].kind }
        : null,
      scheduledAt: post.scheduledAt.toISOString(),
      lastAttempt: post.hasLastAttempt
        ? {
            outcome: post.lastAttemptOutcome,
            errorKind: post.lastAttemptErrorKind,
          }
        : null,
      ...calendarEntrySource({
        workspaceId,
        projectId: post.projectId,
      }),
      person: calendarPerson(scheduledByUser),
    });
  });
  return layerPage(socialItems, query.limit, postCount);
};
