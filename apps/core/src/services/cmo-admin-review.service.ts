import type { SocialPostStatus } from "@sokosumi/database";
import {
  type MarketingStrategyPlan,
  type SocialPostHumanReview,
} from "@sokosumi/soko-bot";

import { conflict, notFound } from "@/helpers/error";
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

const IMMUTABLE_POST_STATUSES: readonly SocialPostStatus[] = [
  "PUBLISHED",
  "PUBLISHING",
];

const MAX_QUEUE_SCAN = 2000;
const REVIEWER_NAME = "Alexa";

function asPlanningRecord(raw: unknown): Record<string, unknown> {
  if (raw && typeof raw === "object" && !Array.isArray(raw)) {
    return raw as Record<string, unknown>;
  }
  return {};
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

export interface ListAdminCmoReviewQueueInput {
  projectId?: string;
  provider?: string;
  limit: number;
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
      scheduledAt: true,
      status: true,
      media: true,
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
    const reviewStatus = planning?.humanReview?.status;
    if (reviewStatus === "approved" || reviewStatus === "regenerating") {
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

    const mediaRefs = parseSocialPostMedia(row.media, row.id);
    pending.push({
      id: row.id,
      projectId: row.projectId,
      businessName,
      provider: row.provider,
      format: planning?.format ?? "post",
      title: planning?.title ?? row.text.trim().slice(0, 80),
      pillar: planning?.pillar ?? null,
      text: row.text,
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

  return {
    items: pending.slice(0, input.limit),
    totalPending: pending.length,
    projects,
  };
}

export async function approveAdminCmoReviewPost(
  postId: string,
  now: Date = new Date(),
) {
  const post = await prisma.socialPost.findUnique({
    where: { id: postId },
    select: {
      id: true,
      planning: true,
    },
  });
  if (!post) {
    throw notFound("Social post not found");
  }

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

  await prisma.socialPost.update({
    where: { id: post.id },
    data: {
      planning: jsonInput(nextPlanning),
      revision: { increment: 1 },
    },
    select: { id: true },
  });

  return {
    id: post.id,
    humanReview,
  };
}

export async function rewriteAdminCmoReviewPost(
  postId: string,
  text: string,
  now: Date = new Date(),
) {
  const post = await prisma.socialPost.findUnique({
    where: { id: postId },
    select: {
      id: true,
      status: true,
      revision: true,
      planning: true,
      marketingStrategyId: true,
    },
  });
  if (!post) {
    throw notFound("Social post not found");
  }
  if (IMMUTABLE_POST_STATUSES.includes(post.status)) {
    throw conflict("Published or publishing posts cannot be rewritten");
  }

  const trimmedText = text.trim();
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
    textAuthored: true,
    humanReview,
  };

  const updated = await prisma.$transaction(async (tx) => {
    const savedPost = await tx.socialPost.update({
      where: { id: post.id },
      data: {
        text: trimmedText,
        planning: jsonInput(nextPlanning),
        revision: { increment: 1 },
      },
      select: {
        id: true,
        text: true,
        status: true,
        revision: true,
      },
    });

    if (post.marketingStrategyId) {
      const strategy = await tx.marketingStrategy.findUnique({
        where: { id: post.marketingStrategyId },
        select: { id: true, plan: true },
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
          await tx.marketingStrategy.update({
            where: { id: strategy.id },
            data: { plan: jsonInput(nextPlan) },
            select: { id: true },
          });
        }
      }
    }

    return savedPost;
  });

  return {
    id: updated.id,
    text: updated.text,
    status: updated.status,
    revision: updated.revision,
    humanReview,
  };
}

export async function regenerateAdminCmoReviewPost(
  postId: string,
  input: { note?: string; target: "copy" | "visual" | "both" },
  now: Date = new Date(),
) {
  const post = await prisma.socialPost.findUnique({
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
  if (IMMUTABLE_POST_STATUSES.includes(post.status)) {
    throw conflict("Published or publishing posts cannot be regenerated");
  }

  const trimmedNote = input.note?.trim().slice(0, 400) || undefined;
  const regenVisual = input.target === "visual" || input.target === "both";
  const regenCopy = input.target === "copy" || input.target === "both";

  const humanReview: SocialPostHumanReview = {
    status: "regenerating",
    reviewerName: REVIEWER_NAME,
    reviewedAt: now.toISOString(),
    note: trimmedNote ?? null,
  };

  const rawPlanning = asPlanningRecord(post.planning);
  const parsedPlanning = parseSocialPostPlanning(post.planning);
  const nextRegenVersion = Math.min(
    (parsedPlanning?.mediaRegenVersion ?? 0) + 1,
    20,
  );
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

  await prisma.$transaction(async (tx) => {
    await tx.socialPost.update({
      where: { id: post.id },
      data: {
        planning: jsonInput(nextPlanning),
        status: "DRAFT",
        scheduledByUserId: null,
        scheduledByCoworkerId: null,
        ...(regenVisual ? { media: [] } : {}),
        ...(regenCopy ? { text: "" } : {}),
        revision: { increment: 1 },
      },
      select: { id: true },
    });

    if (post.marketingStrategyId) {
      const strategy = await tx.marketingStrategy.findUnique({
        where: { id: post.marketingStrategyId },
        select: { id: true, plan: true },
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
          await tx.marketingStrategy.update({
            where: { id: strategy.id },
            data: { plan: jsonInput(nextPlan) },
            select: { id: true },
          });
        }
      }
    }
  });

  // Trigger scoped CMO production on the project's live Cuso if present.
  const cuso = await prisma.sokoBot.findFirst({
    where: { ...LIVE_CUSO_WHERE, projectId: post.projectId },
    select: { id: true },
  });
  if (cuso) {
    try {
      await startCmoProduction(cuso.id, { onlyForEntryIds: entryIdsToProduce });
    } catch (error) {
      emitCoreWarning(
        {
          operation: "cmo_admin_review_regenerate",
          postId: post.id,
          projectId: post.projectId,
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
    id: post.id,
    humanReview,
  };
}
