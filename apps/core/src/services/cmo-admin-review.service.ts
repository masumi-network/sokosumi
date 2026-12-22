import { Prisma, type SocialPostStatus } from "@sokosumi/database";
import {
  type MarketingStrategyPlan,
  type SocialPostHumanReview,
  socialPostHumanReviewSchema,
} from "@sokosumi/soko-bot";
import {
  SOCIAL_POST_FIRST_COMMENT_MAX,
  SOCIAL_POST_TEXT_LIMITS,
  SOCIAL_POST_TEXT_MAX,
  type SocialPostProvider,
  socialPostFirstCommentLimit,
  socialPostProviderLabel,
  socialPostTextLength,
  socialPostTextLimit,
} from "@sokosumi/utils";

import {
  cmoPostMediaProblem,
  heldForHumanReview,
  heldReviewFindings,
  postWritten,
  requireCompleteCmoPostMedia,
} from "@/helpers/cmo-post-plan";
import { badRequest, conflict, notFound } from "@/helpers/error";
import { jsonInput } from "@/helpers/prisma-json";
import { parseSocialPostMedia } from "@/helpers/social-post-media";
import prisma from "@/lib/db/prisma";
import { emitCoreWarning } from "@/lib/evlog";
import { messageSafeErrorFields } from "@/lib/safe-error-fields";
import {
  cmoBusinessNameFromUrl,
  findCusoForBot,
  LIVE_CUSO_WHERE,
  startCmoProduction,
} from "@/services/cmo-cuso.service";
import { scheduleApprovedCmoPost } from "@/services/cmo-media-maker.service";
import {
  parseMarketingPlan,
  parseSocialPostPlanning,
} from "@/services/marketing-strategy.service";

const REVIEWABLE_STATUSES: readonly SocialPostStatus[] = [
  "SCHEDULED",
  "NEEDS_APPROVAL",
  "DRAFT",
];

/** Posts Cuso finished and dated: they go out unless Alexa stops them, so they lead the queue. */
const READY_STATUSES: readonly SocialPostStatus[] = [
  "SCHEDULED",
  "NEEDS_APPROVAL",
];

const MAX_READY_SCAN = 2000;
/**
 * Most future drafts are not made yet (placeholder copy, no media) and only
 * code can tell, so the queue reads this many drafts after the ready posts.
 */
const MAX_DRAFT_SCAN = 500;
const REVIEWER_NAME = "Alexa";

function asPlanningRecord(raw: unknown): Record<string, unknown> {
  if (raw && typeof raw === "object" && !Array.isArray(raw)) {
    return raw as Record<string, unknown>;
  }
  return {};
}

/** An approval that followed the reviewer's own rewrite; a regeneration clears it. */
function wasEditedByReviewer(review: unknown): boolean {
  const record = asPlanningRecord(review);
  return record.status === "approved" && record.edited === true;
}

type StatusBeforeRemake = NonNullable<SocialPostHumanReview["previousStatus"]>;

function previousStatusOf(planning: unknown): StatusBeforeRemake | undefined {
  return socialPostHumanReviewSchema.safeParse(
    asPlanningRecord(planning).humanReview,
  ).data?.previousStatus;
}

/** A second remake of a held draft keeps the status from before the first. */
function statusBeforeRemake(post: {
  status: SocialPostStatus;
  planning: unknown;
}): StatusBeforeRemake {
  const earlier = previousStatusOf(post.planning);
  if (post.status === "DRAFT" && earlier) return earlier;
  return post.status as StatusBeforeRemake;
}

/**
 * Her approval puts a held draft back where it stood before the remake: the
 * owner's confirmation again, or its slot on the schedule. A draft from
 * before stays a draft. Without a known status the owner confirms it: her
 * approval never schedules what he had not cleared.
 */
function restoreOnApproval(post: {
  status: SocialPostStatus;
  planning: unknown;
  marketingStrategyId: string | null;
}): { status?: "NEEDS_APPROVAL"; reschedule: boolean } {
  if (
    post.status !== "DRAFT" ||
    !post.marketingStrategyId ||
    !heldForHumanReview(post.planning)
  )
    return { reschedule: false };
  const before = previousStatusOf(post.planning);
  if (before === "SCHEDULED") return { reschedule: true };
  if (before === "DRAFT") return { reschedule: false };
  return { status: "NEEDS_APPROVAL", reschedule: false };
}

function isSocialPostProvider(value: string): value is SocialPostProvider {
  return Object.hasOwn(SOCIAL_POST_TEXT_LIMITS, value);
}

function resolveBusinessName(project: {
  name: string;
  websiteUrl: string | null;
}): string {
  const trimmed = project.name.trim();
  if (trimmed.length > 0) return trimmed;
  if (project.websiteUrl) return cmoBusinessNameFromUrl(project.websiteUrl);
  return "CMO Workspace";
}

function isStillRegenerating(
  humanReview: SocialPostHumanReview,
  row: {
    revision: number;
    updatedAt: Date;
    status: SocialPostStatus;
  },
  mediaCount: number,
): boolean {
  const hasAdvanced =
    humanReview.requestedRevision !== undefined
      ? row.revision > humanReview.requestedRevision
      : row.updatedAt.toISOString() > humanReview.reviewedAt;
  if (!hasAdvanced) {
    return true;
  }
  const waitingForVisual =
    (humanReview.requestedTarget === "visual" ||
      humanReview.requestedTarget === "both") &&
    mediaCount === 0 &&
    row.status === "DRAFT";
  return waitingForVisual;
}

export interface ListAdminCmoReviewQueueInput {
  projectId?: string;
  provider?: string;
  limit: number;
  cursor?: string;
}

interface QueueOrderKey {
  id: string;
  status: SocialPostStatus;
  scheduledAt: Date | null;
  createdAt: Date;
}

function queueTier(status: SocialPostStatus): number {
  return READY_STATUSES.includes(status) ? 0 : 1;
}

function compareQueueOrder(a: QueueOrderKey, b: QueueOrderKey): number {
  const tierDiff = queueTier(a.status) - queueTier(b.status);
  if (tierDiff !== 0) return tierDiff;
  if (a.scheduledAt && b.scheduledAt) {
    const diff = a.scheduledAt.getTime() - b.scheduledAt.getTime();
    if (diff !== 0) return diff;
  } else if (a.scheduledAt !== b.scheduledAt) {
    return a.scheduledAt ? -1 : 1;
  }
  const createdDiff = a.createdAt.getTime() - b.createdAt.getTime();
  if (createdDiff !== 0) return createdDiff;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

async function resolveQueueStartIndex(
  pendingKeys: readonly QueueOrderKey[],
  rowKeys: readonly QueueOrderKey[],
  cursor?: string,
): Promise<number> {
  if (!cursor) return 0;
  const pendingIndex = pendingKeys.findIndex((item) => item.id === cursor);
  if (pendingIndex >= 0) return pendingIndex + 1;

  const cursorKey =
    rowKeys.find((row) => row.id === cursor) ??
    (await prisma.socialPost.findUnique({
      where: { id: cursor },
      select: { id: true, status: true, scheduledAt: true, createdAt: true },
    }));
  if (!cursorKey) return pendingKeys.length;

  const nextIndex = pendingKeys.findIndex(
    (item) => compareQueueOrder(item, cursorKey) > 0,
  );
  return nextIndex >= 0 ? nextIndex : pendingKeys.length;
}

/**
 * The length and limit Core enforces on a rewrite, so a reviewer reads the
 * same count instead of counting raw characters (X counts each link as 23).
 */
function textCount(
  provider: string,
  text: string,
  subscriptionType?: string | null,
): { textLength: number; textLimit: number | null } {
  if (!isSocialPostProvider(provider))
    return { textLength: text.length, textLimit: null };
  return {
    textLength: socialPostTextLength(provider, text),
    textLimit: socialPostTextLimit(provider, subscriptionType),
  };
}

function assertTextFieldWithinProviderLimit(input: {
  value: string;
  provider: string;
  subscriptionType?: string | null;
  fieldLabel: "Text" | "First comment";
  getLimit: (
    provider: SocialPostProvider,
    subscriptionType?: string | null,
  ) => number | null;
  fallbackMax: number;
}): void {
  if (!isSocialPostProvider(input.provider)) {
    if (input.value.length > input.fallbackMax) {
      throw badRequest(
        `${input.fieldLabel} must be at most ${input.fallbackMax.toLocaleString("en-US")} characters`,
      );
    }
    return;
  }
  const limit = input.getLimit(input.provider, input.subscriptionType);
  const label = socialPostProviderLabel(input.provider);
  if (limit === null) {
    throw badRequest(
      `${label} does not support ${input.fieldLabel.toLowerCase()}s`,
    );
  }
  const length = socialPostTextLength(input.provider, input.value);
  if (length > limit) {
    throw badRequest(
      `${input.fieldLabel} must be at most ${limit.toLocaleString("en-US")} characters for ${label}; it is ${length.toLocaleString("en-US")}${input.provider === "x" ? " as X counts them (each link counts 23, most emoji and CJK characters 2)" : ""}`,
    );
  }
}

function findQueueRows(
  statuses: readonly SocialPostStatus[],
  take: number,
  now: Date,
) {
  return prisma.socialPost.findMany({
    where: {
      status: { in: [...statuses] },
      text: { not: "" },
      OR: [{ scheduledAt: null }, { scheduledAt: { gte: now } }],
      // `NOT` alone drops posts without a review: a missing path compares as NULL.
      AND: [
        {
          OR: [
            { planning: { equals: Prisma.AnyNull } },
            {
              planning: {
                path: ["humanReview", "status"],
                equals: Prisma.AnyNull,
              },
            },
            {
              NOT: {
                planning: {
                  path: ["humanReview", "status"],
                  equals: "approved",
                },
              },
            },
          ],
        },
      ],
      project: {
        testCopyOfProjectId: null,
        sokoBots: { some: LIVE_CUSO_WHERE },
      },
    },
    orderBy: [
      { scheduledAt: { sort: "asc", nulls: "last" } },
      { createdAt: "asc" },
      { id: "asc" },
    ],
    take,
    select: {
      id: true,
      projectId: true,
      provider: true,
      text: true,
      firstComment: true,
      scheduledAt: true,
      createdAt: true,
      status: true,
      revision: true,
      updatedAt: true,
      media: true,
      marketingStrategyId: true,
      planning: true,
      project: {
        select: {
          name: true,
          websiteUrl: true,
        },
      },
      socialConnection: { select: { subscriptionType: true } },
    },
  });
}

export async function listAdminCmoReviewQueue(
  input: ListAdminCmoReviewQueueInput,
  now: Date = new Date(),
) {
  const [readyRows, draftRows] = await Promise.all([
    findQueueRows(READY_STATUSES, MAX_READY_SCAN, now),
    findQueueRows(["DRAFT"], MAX_DRAFT_SCAN, now),
  ]);
  const rows = [...readyRows, ...draftRows];

  const projectCounts = new Map<
    string,
    { projectId: string; businessName: string; pendingCount: number }
  >();
  const pending = [];
  const pendingKeys: QueueOrderKey[] = [];
  const rowKeys: QueueOrderKey[] = [];

  for (const row of rows) {
    const orderKey: QueueOrderKey = {
      id: row.id,
      status: row.status,
      scheduledAt: row.scheduledAt,
      createdAt: row.createdAt ?? row.updatedAt,
    };
    rowKeys.push(orderKey);

    if (row.text.trim().length === 0) continue;
    const planning = parseSocialPostPlanning(row.planning);
    if (!postWritten({ text: row.text, provider: row.provider }, planning)) {
      continue;
    }

    const mediaRefs = parseSocialPostMedia(row.media, row.id);
    if (cmoPostMediaProblem(row, mediaRefs)) continue;
    const humanReview = planning?.humanReview;
    if (humanReview?.status === "approved") {
      continue;
    }
    if (
      humanReview?.status === "regenerating" &&
      isStillRegenerating(humanReview, row, mediaRefs.length)
    ) {
      continue;
    }

    const businessName = resolveBusinessName(row.project);
    const existing = projectCounts.get(row.projectId);
    if (existing) {
      existing.pendingCount += 1;
    } else {
      projectCounts.set(row.projectId, {
        projectId: row.projectId,
        businessName,
        pendingCount: 1,
      });
    }

    if (input.projectId && row.projectId !== input.projectId) continue;
    if (input.provider && row.provider !== input.provider) continue;

    pendingKeys.push(orderKey);
    pending.push({
      id: row.id,
      projectId: row.projectId,
      businessName,
      provider: row.provider,
      format: planning?.format ?? "post",
      title: planning?.title ?? row.text.trim().slice(0, 80),
      pillar: planning?.pillar ?? null,
      text: row.text,
      ...textCount(
        row.provider,
        row.text,
        row.socialConnection?.subscriptionType,
      ),
      firstComment: row.firstComment ?? null,
      scheduledAt: row.scheduledAt,
      status: row.status,
      // Studio's reviewers still saw these in the video: the post waits for her.
      reviewFindings: heldReviewFindings(planning),
      media: mediaRefs.map((ref) => ({
        url: ref.fileUrl,
        mimeType: ref.mimeType,
        kind: ref.kind,
      })),
    });
  }

  const projects = [...projectCounts.values()].sort((a, b) =>
    a.businessName.localeCompare(b.businessName),
  );

  const startIndex = await resolveQueueStartIndex(
    pendingKeys,
    rowKeys,
    input.cursor,
  );
  const page = pending.slice(startIndex, startIndex + input.limit);
  const hasMore = startIndex + page.length < pending.length;
  const nextCursor =
    hasMore && page.length > 0 ? page[page.length - 1].id : null;

  return {
    items: page,
    totalPending: pending.length,
    projects,
    nextCursor,
  };
}

export async function approveAdminCmoReviewPost(
  postId: string,
  now: Date = new Date(),
) {
  const approved = await prisma.$transaction(async (tx) => {
    const post = await tx.socialPost.findUnique({
      where: { id: postId },
      select: {
        id: true,
        projectId: true,
        provider: true,
        marketingStrategyId: true,
        media: true,
        status: true,
        revision: true,
        planning: true,
      },
    });
    if (!post) {
      throw notFound("Social post not found");
    }
    if (post.status === "CANCELED") {
      throw conflict("Canceled posts cannot be approved");
    }

    requireCompleteCmoPostMedia(
      post,
      parseSocialPostMedia(post.media, post.id),
    );
    const planning = asPlanningRecord(post.planning);
    const humanReview: SocialPostHumanReview = {
      status: "approved",
      reviewerName: REVIEWER_NAME,
      reviewedAt: now.toISOString(),
      note: null,
      // Approving again keeps the mark of an earlier rewrite.
      ...(wasEditedByReviewer(planning.humanReview) ? { edited: true } : {}),
    };
    const nextPlanning = {
      ...planning,
      humanReview,
    };
    const restore = restoreOnApproval(post);

    const updated = await tx.socialPost.updateMany({
      where: {
        id: post.id,
        revision: post.revision,
        status: { not: "CANCELED" },
      },
      data: {
        planning: jsonInput(nextPlanning),
        ...(restore.status ? { status: restore.status } : {}),
        revision: { increment: 1 },
      },
    });
    if (updated.count === 0) {
      throw conflict(
        "Social post changed concurrently. Refresh and try again.",
      );
    }

    return {
      id: post.id,
      projectId: post.projectId,
      humanReview,
      reschedule: restore.reschedule,
    };
  });

  if (approved.reschedule) await rescheduleApproved(approved);
  return { id: approved.id, humanReview: approved.humanReview };
}

/** Puts an approved remake back on the schedule now, not at the next sync. */
async function rescheduleApproved(post: { id: string; projectId: string }) {
  const bot = await prisma.sokoBot.findFirst({
    where: { ...LIVE_CUSO_WHERE, projectId: post.projectId },
    select: { id: true },
  });
  const cuso = bot ? await findCusoForBot(bot.id) : null;
  if (!cuso) return;
  try {
    await scheduleApprovedCmoPost(cuso, post.id);
  } catch (error) {
    emitCoreWarning(
      {
        operation: "cmo_admin_review_approve",
        postId: post.id,
        projectId: post.projectId,
        sokoBot: { id: cuso.sokoBotId },
      },
      {
        message: "An approved post did not go back on the schedule",
        why: "Scheduling the approved post threw after saving the approval",
        fix: "The post stays a draft; the next CMO production sync schedules it.",
      },
      { failure: messageSafeErrorFields(error) },
    );
  }
}

export interface RewriteAdminCmoReviewPostInput {
  text?: string;
  firstComment?: string | null;
}

export async function rewriteAdminCmoReviewPost(
  postId: string,
  input: RewriteAdminCmoReviewPostInput,
  now: Date = new Date(),
) {
  const trimmedText = input.text?.trim();
  if (input.text === undefined && input.firstComment === undefined) {
    throw badRequest("Provide text or firstComment");
  }
  if (input.text !== undefined && (!trimmedText || trimmedText.length === 0)) {
    throw badRequest("Text is required");
  }

  let nextFirstComment: string | null | undefined;
  if (input.firstComment !== undefined) {
    const trimmedComment = input.firstComment?.trim() ?? "";
    nextFirstComment = trimmedComment.length > 0 ? trimmedComment : null;
  }

  const rewritten = await prisma.$transaction(async (tx) => {
    const post = await tx.socialPost.findUnique({
      where: { id: postId },
      select: {
        id: true,
        projectId: true,
        provider: true,
        text: true,
        firstComment: true,
        status: true,
        revision: true,
        planning: true,
        marketingStrategyId: true,
        media: true,
        socialConnection: {
          select: {
            subscriptionType: true,
          },
        },
      },
    });
    if (!post) {
      throw notFound("Social post not found");
    }
    if (!REVIEWABLE_STATUSES.includes(post.status)) {
      throw conflict(
        "Only draft, scheduled, or pending-approval posts can be rewritten",
      );
    }

    const effectiveText = trimmedText ?? post.text ?? "";
    if (effectiveText.trim().length === 0) {
      throw badRequest("Text is required");
    }

    const rawPlanning = asPlanningRecord(post.planning);
    const parsedPlanning = parseSocialPostPlanning(post.planning);
    if (
      trimmedText === undefined &&
      !postWritten({ text: post.text, provider: post.provider }, parsedPlanning)
    ) {
      throw conflict(
        "Post copy is still a placeholder; include text to approve it",
      );
    }

    if (trimmedText !== undefined) {
      assertTextFieldWithinProviderLimit({
        value: trimmedText,
        provider: post.provider,
        subscriptionType: post.socialConnection?.subscriptionType,
        fieldLabel: "Text",
        getLimit: socialPostTextLimit,
        fallbackMax: SOCIAL_POST_TEXT_MAX,
      });
    }

    if (nextFirstComment !== undefined && nextFirstComment !== null) {
      assertTextFieldWithinProviderLimit({
        value: nextFirstComment,
        provider: post.provider,
        subscriptionType: post.socialConnection?.subscriptionType,
        fieldLabel: "First comment",
        getLimit: socialPostFirstCommentLimit,
        fallbackMax: SOCIAL_POST_FIRST_COMMENT_MAX,
      });
    }

    requireCompleteCmoPostMedia(
      post,
      parseSocialPostMedia(post.media, post.id),
    );
    const changed =
      (trimmedText !== undefined && trimmedText !== (post.text ?? "").trim()) ||
      (nextFirstComment !== undefined &&
        nextFirstComment !== (post.firstComment?.trim() || null));
    const humanReview: SocialPostHumanReview = {
      status: "approved",
      reviewerName: REVIEWER_NAME,
      reviewedAt: now.toISOString(),
      note: null,
      ...(changed || wasEditedByReviewer(rawPlanning.humanReview)
        ? { edited: true }
        : {}),
    };
    const nextPlanning = {
      ...rawPlanning,
      ...(trimmedText !== undefined ? { textAuthored: true } : {}),
      humanReview,
    };

    const restore = restoreOnApproval(post);
    const updatedPost = await tx.socialPost.updateMany({
      where: {
        id: post.id,
        revision: post.revision,
        status: { in: [...REVIEWABLE_STATUSES] },
      },
      data: {
        ...(trimmedText !== undefined ? { text: trimmedText } : {}),
        ...(nextFirstComment !== undefined
          ? { firstComment: nextFirstComment }
          : {}),
        planning: jsonInput(nextPlanning),
        ...(restore.status ? { status: restore.status } : {}),
        revision: { increment: 1 },
      },
    });
    if (updatedPost.count === 0) {
      throw conflict(
        "Social post changed concurrently. Refresh and try again.",
      );
    }

    if (trimmedText !== undefined && post.marketingStrategyId) {
      const strategy = await tx.marketingStrategy.findUnique({
        where: { id: post.marketingStrategyId },
        select: { id: true, updatedAt: true, plan: true },
      });
      const plan = parseMarketingPlan(strategy?.plan);
      if (strategy && plan) {
        const entryId = parsedPlanning?.id;
        let touched = false;
        const nextCalendar = plan.calendar.map((entry) => {
          if (
            entry.socialPostId === post.id ||
            (entryId && entry.id === entryId)
          ) {
            touched = true;
            return { ...entry, draft: trimmedText };
          }
          return entry;
        });
        if (touched) {
          const nextPlan: MarketingStrategyPlan = {
            ...plan,
            calendar: nextCalendar,
          };
          const updatedStrategy = await tx.marketingStrategy.updateMany({
            where: { id: strategy.id, updatedAt: strategy.updatedAt },
            data: { plan: jsonInput(nextPlan) },
          });
          if (updatedStrategy.count === 0) {
            throw conflict(
              "Marketing strategy changed concurrently. Refresh and try again.",
            );
          }
        }
      }
    }

    return {
      id: post.id,
      text: effectiveText,
      firstComment:
        nextFirstComment !== undefined
          ? nextFirstComment
          : (post.firstComment ?? null),
      status: restore.status ?? post.status,
      revision: post.revision + 1,
      humanReview,
      projectId: post.projectId,
      reschedule: restore.reschedule,
    };
  });

  const { projectId, reschedule, ...result } = rewritten;
  if (reschedule) await rescheduleApproved({ id: result.id, projectId });
  return result;
}

export async function regenerateAdminCmoReviewPost(
  postId: string,
  input: { note?: string; target: "copy" | "visual" | "both" },
  now: Date = new Date(),
) {
  const trimmedNote = input.note?.trim().slice(0, 400) || undefined;
  const regenVisual = input.target === "visual" || input.target === "both";
  const regenCopy = input.target === "copy" || input.target === "both";

  const committed = await prisma.$transaction(async (tx) => {
    const post = await tx.socialPost.findUnique({
      where: { id: postId },
      select: {
        id: true,
        projectId: true,
        status: true,
        revision: true,
        planning: true,
        marketingStrategyId: true,
      },
    });
    if (!post) {
      throw notFound("Social post not found");
    }
    if (!REVIEWABLE_STATUSES.includes(post.status)) {
      throw conflict(
        "Only draft, scheduled, or pending-approval posts can be regenerated",
      );
    }

    const rawPlanning = asPlanningRecord(post.planning);
    const parsedPlanning = parseSocialPostPlanning(post.planning);
    // New words keep a held video held: only a new video or her approval
    // lets it go out.
    const heldFindings = regenVisual ? null : heldReviewFindings(post.planning);
    const humanReview: SocialPostHumanReview = {
      status: "regenerating",
      reviewerName: REVIEWER_NAME,
      reviewedAt: now.toISOString(),
      note: trimmedNote ?? null,
      requestedRevision: post.revision + 1,
      requestedTarget: input.target,
      previousStatus: statusBeforeRemake(post),
      ...(heldFindings ? { findings: heldFindings } : {}),
    };

    const nextRegenVersion = (parsedPlanning?.mediaRegenVersion ?? 0) + 1;
    if (regenVisual && nextRegenVersion > 20) {
      throw conflict("This post has reached its visual remake limit.");
    }
    const { mediaRegenNote: _prevNote, ...planningRest } = rawPlanning;
    const nextPlanning = {
      ...planningRest,
      humanReview,
      ...(regenVisual
        ? {
            mediaRegenVersion: nextRegenVersion,
            ...(trimmedNote ? { mediaRegenNote: trimmedNote } : {}),
          }
        : {}),
      ...(regenCopy ? { textAuthored: false } : {}),
    };

    const entryIdsToProduce: string[] = [post.id];
    if (parsedPlanning?.id && parsedPlanning.id !== post.id) {
      entryIdsToProduce.push(parsedPlanning.id);
    }

    const updatedPost = await tx.socialPost.updateMany({
      where: {
        id: post.id,
        revision: post.revision,
        status: { in: [...REVIEWABLE_STATUSES] },
      },
      data: {
        planning: jsonInput(nextPlanning),
        status: "DRAFT",
        scheduledByUserId: null,
        scheduledByCoworkerId: null,
        ...(regenVisual ? { media: [] } : {}),
        ...(regenCopy ? { text: "" } : {}),
        revision: { increment: 1 },
      },
    });
    if (updatedPost.count === 0) {
      throw conflict(
        "Social post changed concurrently. Refresh and try again.",
      );
    }

    if (post.marketingStrategyId) {
      const strategy = await tx.marketingStrategy.findUnique({
        where: { id: post.marketingStrategyId },
        select: { id: true, updatedAt: true, plan: true },
      });
      const plan = parseMarketingPlan(strategy?.plan);
      if (strategy && plan) {
        const entryId = parsedPlanning?.id;
        let touched = false;
        const nextCalendar = plan.calendar.map((entry) => {
          if (
            entry.socialPostId !== post.id &&
            (!entryId || entry.id !== entryId)
          ) {
            return entry;
          }
          touched = true;
          const {
            mediaRegenNote: _entryPrevNote,
            draft: existingDraft,
            ...entryRest
          } = entry;
          return {
            ...entryRest,
            ...(regenCopy
              ? { status: "idea" as const }
              : existingDraft !== undefined
                ? { draft: existingDraft }
                : {}),
            ...(regenVisual
              ? {
                  mediaRegenVersion: nextRegenVersion,
                  ...(trimmedNote ? { mediaRegenNote: trimmedNote } : {}),
                }
              : {}),
          };
        });
        if (touched) {
          const nextPlan: MarketingStrategyPlan = {
            ...plan,
            calendar: nextCalendar,
          };
          const updatedStrategy = await tx.marketingStrategy.updateMany({
            where: { id: strategy.id, updatedAt: strategy.updatedAt },
            data: { plan: jsonInput(nextPlan) },
          });
          if (updatedStrategy.count === 0) {
            throw conflict(
              "Marketing strategy changed concurrently. Refresh and try again.",
            );
          }
        }
      }
    }

    return {
      id: post.id,
      projectId: post.projectId,
      entryIdsToProduce,
      humanReview,
    };
  });

  // Trigger scoped CMO production on the project's live Cuso if present.
  const cuso = await prisma.sokoBot.findFirst({
    where: { ...LIVE_CUSO_WHERE, projectId: committed.projectId },
    select: { id: true },
  });
  if (cuso) {
    try {
      await startCmoProduction(cuso.id, {
        onlyForEntryIds: committed.entryIdsToProduce,
      });
    } catch (error) {
      emitCoreWarning(
        {
          operation: "cmo_admin_review_regenerate",
          postId: committed.id,
          projectId: committed.projectId,
          sokoBot: { id: cuso.id },
        },
        {
          message:
            "Admin review regeneration did not kick production immediately",
          why: "Starting scoped CMO production threw after saving regeneration state",
          fix: "The post stays queued for regeneration and will be picked up by the next production sync.",
        },
        {
          target: input.target,
          failure: messageSafeErrorFields(error),
        },
      );
    }
  }

  return {
    id: committed.id,
    humanReview: committed.humanReview,
  };
}
