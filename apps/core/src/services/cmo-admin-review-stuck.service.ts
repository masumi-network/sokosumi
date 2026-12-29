import type { Prisma, SocialPostStatus } from "@sokosumi/database";
import { HTTPException } from "hono/http-exception";

import { notFound } from "@/helpers/error";
import prisma from "@/lib/db/prisma";
import { resolveBusinessName } from "@/services/cmo-admin-review.service";
import { LIVE_CUSO_WHERE } from "@/services/cmo-cuso.service";
import { cancelSocialPost } from "@/services/social-posts.service";

/** Posts that should have gone out, or that something stops: Social's own states. */
const STUCK_STATUSES: readonly SocialPostStatus[] = [
  "SCHEDULED",
  "FAILED",
  "MISSED",
];
const MAX_STUCK_SCAN = 2000;
const MAX_POSTS_PER_PROJECT = 10;
/** One call cancels at most this many: each is its own serializable write. */
export const MAX_CANCEL_OVERDUE = 200;

/** The publisher picks a due post up within minutes; later than this it is stuck. */
const OVERDUE_GRACE_MS = 15 * 60 * 1000;

function overdueBefore(now: Date): Date {
  return new Date(now.getTime() - OVERDUE_GRACE_MS);
}

const STUCK_PROJECT_WHERE = {
  testCopyOfProjectId: null,
  sokoBots: { some: LIVE_CUSO_WHERE },
} satisfies Prisma.ProjectWhereInput;

function stuckWhere(now: Date): Prisma.SocialPostWhereInput {
  return {
    status: { in: [...STUCK_STATUSES] },
    OR: [
      { status: { in: ["FAILED", "MISSED"] } },
      { scheduledAt: { lt: overdueBefore(now) } },
      { lastError: { not: null } },
      { needsAttentionReason: { not: null } },
    ],
    project: STUCK_PROJECT_WHERE,
  };
}

/** What a person reads as the reason: the publisher's own words first. */
function stuckReason(
  post: {
    status: SocialPostStatus;
    lastError: string | null;
    needsAttentionReason: string | null;
  },
  overdue: boolean,
): string {
  const reason = post.lastError?.trim() || post.needsAttentionReason?.trim();
  if (reason) return reason.slice(0, 200);
  if (post.status === "FAILED") return "Failed to publish";
  if (post.status === "MISSED") return "Missed its time";
  return overdue ? "Past its time and not sent" : "Waiting";
}

function isOverdue(scheduledAt: Date | null, now: Date): boolean {
  return scheduledAt !== null && scheduledAt < overdueBefore(now);
}

/**
 * Posts that are not going out as planned, per CMO Project: past their
 * time, failed, or held by the publisher (an account to reconnect, an
 * unpaid plan). Overdue ones would all go out at once on a reconnect.
 */
export async function listAdminCmoReviewStuck(now: Date = new Date()) {
  const rows = await prisma.socialPost.findMany({
    where: stuckWhere(now),
    orderBy: [{ scheduledAt: { sort: "asc", nulls: "last" } }, { id: "asc" }],
    take: MAX_STUCK_SCAN,
    select: {
      id: true,
      projectId: true,
      provider: true,
      status: true,
      scheduledAt: true,
      lastError: true,
      needsAttentionReason: true,
      project: { select: { name: true, websiteUrl: true } },
    },
  });

  const groups = new Map<
    string,
    {
      projectId: string;
      businessName: string;
      total: number;
      overdueCount: number;
      reasons: Map<string, number>;
      posts: {
        id: string;
        provider: string;
        status: SocialPostStatus;
        scheduledAt: Date | null;
        reason: string;
        overdue: boolean;
      }[];
    }
  >();
  for (const row of rows) {
    const overdue = isOverdue(row.scheduledAt, now);
    const reason = stuckReason(row, overdue);
    let group = groups.get(row.projectId);
    if (!group) {
      group = {
        projectId: row.projectId,
        businessName: resolveBusinessName(row.project),
        total: 0,
        overdueCount: 0,
        reasons: new Map(),
        posts: [],
      };
      groups.set(row.projectId, group);
    }
    group.total += 1;
    if (overdue) group.overdueCount += 1;
    group.reasons.set(reason, (group.reasons.get(reason) ?? 0) + 1);
    if (group.posts.length < MAX_POSTS_PER_PROJECT)
      group.posts.push({
        id: row.id,
        provider: row.provider,
        status: row.status,
        scheduledAt: row.scheduledAt,
        reason,
        overdue,
      });
  }

  const projects = [...groups.values()]
    .map((group) => ({
      ...group,
      reasons: [...group.reasons.entries()]
        .map(([reason, count]) => ({ reason, count }))
        .sort((a, b) => b.count - a.count),
    }))
    .sort((a, b) => b.total - a.total);
  return {
    projects,
    total: rows.length,
    truncated: rows.length === MAX_STUCK_SCAN,
    overdueBefore: overdueBefore(now),
  };
}

function cancelError(error: unknown): string {
  if (error instanceof HTTPException) return error.message;
  return "Could not cancel the post";
}

/**
 * Cancels one Project's overdue posts through Social's own cancel, one by
 * one, so a reconnected account does not send a backlog of old posts.
 * Only posts already overdue at `scheduledBefore` (what the person
 * confirmed), at most `count` of them, and never the `skipIds` that
 * failed in an earlier call.
 */
export async function cancelAdminCmoReviewOverdue(input: {
  projectId: string;
  adminUserId: string;
  scheduledBefore?: Date;
  count?: number;
  skipIds?: readonly string[];
  now?: Date;
}) {
  const now = input.now ?? new Date();
  const latest = overdueBefore(now);
  const cutoff =
    input.scheduledBefore && input.scheduledBefore < latest
      ? input.scheduledBefore
      : latest;
  const take = Math.min(input.count ?? MAX_CANCEL_OVERDUE, MAX_CANCEL_OVERDUE);
  const posts = await prisma.socialPost.findMany({
    where: {
      ...stuckWhere(now),
      projectId: input.projectId,
      scheduledAt: { lt: cutoff },
      ...(input.skipIds?.length ? { id: { notIn: [...input.skipIds] } } : {}),
    },
    orderBy: [{ scheduledAt: "asc" }, { id: "asc" }],
    take,
    select: { id: true, workspaceId: true, revision: true },
  });
  const failed: { id: string; message: string }[] = [];
  let canceled = 0;
  for (const post of posts) {
    try {
      await cancelSocialPost({
        projectId: input.projectId,
        workspaceId: post.workspaceId,
        userId: input.adminUserId,
        postId: post.id,
        revision: post.revision,
      });
      canceled += 1;
    } catch (error) {
      failed.push({ id: post.id, message: cancelError(error) });
    }
  }
  return {
    projectId: input.projectId,
    canceled,
    failed,
    scheduledBefore: cutoff,
    more: posts.length === take,
  };
}

/** Cancels one post the way its owner would in Social. */
export async function cancelAdminCmoReviewPost(input: {
  postId: string;
  adminUserId: string;
}) {
  const post = await prisma.socialPost.findUnique({
    where: { id: input.postId },
    select: { id: true, projectId: true, workspaceId: true, revision: true },
  });
  if (!post) throw notFound("Social post not found");
  const canceled = await cancelSocialPost({
    projectId: post.projectId,
    workspaceId: post.workspaceId,
    userId: input.adminUserId,
    postId: post.id,
    revision: post.revision,
  });
  return { id: canceled.id, status: canceled.status };
}
