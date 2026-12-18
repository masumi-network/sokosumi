import type { SocialPostStatus } from "@sokosumi/database";
import {
  type MarketingStrategyPlan,
  type SocialPostHumanReview,
} from "@sokosumi/soko-bot";
import {
  SOCIAL_POST_FIRST_COMMENT_MAX,
  SOCIAL_POST_TEXT_LIMITS,
  type SocialPostProvider,
  socialPostFirstCommentLimit,
  socialPostProviderLabel,
  socialPostTextLength,
  socialPostTextLimit,
} from "@sokosumi/utils";

import {
  cmoPostMediaProblem,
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
  LIVE_CUSO_WHERE,
  startCmoProduction,
} from "@/services/cmo-cuso.service";
import {
  parseMarketingPlan,
  parseSocialPostPlanning,
} from "@/services/marketing-strategy.service";

const REVIEWABLE_STATUSES: readonly SocialPostStatus[] = [
  "SCHEDULED",
  "NEEDS_APPROVAL",
  "DRAFT",
];

const MAX_QUEUE_SCAN = 2000;
const REVIEWER_NAME = "Alexa";

function asPlanningRecord(raw: unknown): Record<string, unknown> {
  if (raw && typeof raw === "object" && !Array.isArray(raw)) {
    return raw as Record<string, unknown>;
  }
  return {};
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
  offset?: number;
}

export async function listAdminCmoReviewQueue(
  input: ListAdminCmoReviewQueueInput,
) {
  const rows = await prisma.socialPost.findMany({
    where: {
      status: { in: [...REVIEWABLE_STATUSES] },
      text: { not: "" },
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
    take: MAX_QUEUE_SCAN,
    select: {
      id: true,
      projectId: true,
      provider: true,
      text: true,
      firstComment: true,
      scheduledAt: true,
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
    },
  });

  const projectCounts = new Map<
    string,
    { projectId: string; businessName: string; pendingCount: number }
  >();
  const pending = [];

  for (const row of rows) {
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

    pending.push({
      id: row.id,
      projectId: row.projectId,
      businessName,
      provider: row.provider,
      format: planning?.format ?? "post",
      title: planning?.title ?? row.text.trim().slice(0, 80),
      pillar: planning?.pillar ?? null,
      text: row.text,
      firstComment: row.firstComment ?? null,
      scheduledAt: row.scheduledAt,
      status: row.status,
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

  const offset = Math.max(0, input.offset ?? 0);

  return {
    items: pending.slice(offset, offset + input.limit),
    totalPending: pending.length,
    projects,
  };
}

export async function approveAdminCmoReviewPost(
  postId: string,
  now: Date = new Date(),
) {
  return prisma.$transaction(async (tx) => {
    const post = await tx.socialPost.findUnique({
      where: { id: postId },
      select: {
        id: true,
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
    const humanReview: SocialPostHumanReview = {
      status: "approved",
      reviewerName: REVIEWER_NAME,
      reviewedAt: now.toISOString(),
      note: null,
    };
    const nextPlanning = {
      ...asPlanningRecord(post.planning),
      humanReview,
    };

    const updated = await tx.socialPost.updateMany({
      where: {
        id: post.id,
        revision: post.revision,
        status: { not: "CANCELED" },
      },
      data: {
        planning: jsonInput(nextPlanning),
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
      humanReview,
    };
  });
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

  return prisma.$transaction(async (tx) => {
    const post = await tx.socialPost.findUnique({
      where: { id: postId },
      select: {
        id: true,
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

    if (trimmedText !== undefined && isSocialPostProvider(post.provider)) {
      const limit = socialPostTextLimit(
        post.provider,
        post.socialConnection?.subscriptionType,
      );
      if (socialPostTextLength(post.provider, trimmedText) > limit) {
        const label = socialPostProviderLabel(post.provider);
        throw badRequest(
          `Text must be at most ${limit.toLocaleString("en-US")} characters for ${label}`,
        );
      }
    }

    if (nextFirstComment !== undefined && nextFirstComment !== null) {
      if (isSocialPostProvider(post.provider)) {
        const commentLimit = socialPostFirstCommentLimit(
          post.provider,
          post.socialConnection?.subscriptionType,
        );
        const label = socialPostProviderLabel(post.provider);
        if (commentLimit === null) {
          throw badRequest(`${label} does not support first comments`);
        }
        if (
          socialPostTextLength(post.provider, nextFirstComment) > commentLimit
        ) {
          throw badRequest(
            `First comment must be at most ${commentLimit.toLocaleString("en-US")} characters for ${label}`,
          );
        }
      } else if (nextFirstComment.length > SOCIAL_POST_FIRST_COMMENT_MAX) {
        throw badRequest(
          `First comment must be at most ${SOCIAL_POST_FIRST_COMMENT_MAX.toLocaleString("en-US")} characters`,
        );
      }
    }

    requireCompleteCmoPostMedia(
      post,
      parseSocialPostMedia(post.media, post.id),
    );
    const humanReview: SocialPostHumanReview = {
      status: "approved",
      reviewerName: REVIEWER_NAME,
      reviewedAt: now.toISOString(),
      note: null,
    };
    const rawPlanning = asPlanningRecord(post.planning);
    const parsedPlanning = parseSocialPostPlanning(post.planning);
    const nextPlanning = {
      ...rawPlanning,
      ...(trimmedText !== undefined ? { textAuthored: true } : {}),
      humanReview,
    };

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
      status: post.status,
      revision: post.revision + 1,
      humanReview,
    };
  });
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

    const humanReview: SocialPostHumanReview = {
      status: "regenerating",
      reviewerName: REVIEWER_NAME,
      reviewedAt: now.toISOString(),
      note: trimmedNote ?? null,
      requestedRevision: post.revision + 1,
      requestedTarget: input.target,
    };

    const rawPlanning = asPlanningRecord(post.planning);
    const parsedPlanning = parseSocialPostPlanning(post.planning);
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
