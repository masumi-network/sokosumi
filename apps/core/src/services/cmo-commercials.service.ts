import type { ProjectImageJobStatus } from "@sokosumi/database";
import {
  CMO_OWNER_CONFIRMED_CHANNELS,
  type SocialPostMediaRef,
  socialPostProviderLabel,
} from "@sokosumi/utils";
import { parseSocialPostMedia } from "@/helpers/social-post-media";
import prisma from "@/lib/db/prisma";
import { serializableTransaction } from "@/lib/db/transaction";
import { isInDataRoom, publicDriveUrl } from "@/lib/drive-blob";
import {
  CMO_COMMERCIAL_PREFIX,
  type CmoCommercialStatus,
  parseCmoCommercialKey,
  summarizeCmoCommercialJob,
} from "@/services/cmo-commercial";
import {
  CmoConflictError,
  CmoNotFoundError,
  type CusoTarget,
  findCusoOverviewForMember,
} from "@/services/cmo-cuso.service";
import {
  ensureStudioAssetDriveFile,
  IMAGE_STUDIO_DRIVE_FOLDER,
} from "@/services/image-studio-drive.service";
import { createSocialPost } from "@/services/social-posts.service";
import { recordSocialStudioAdEvents } from "@/services/social-studio-events.service";

export const CMO_COMMERCIAL_SCHEDULE_CHANNELS = [
  "instagram",
  "tiktok",
  "youtube",
  "x",
] as const;

export type CmoCommercialScheduleChannel =
  (typeof CMO_COMMERCIAL_SCHEDULE_CHANNELS)[number];

export interface CmoCommercialLinkedPost {
  id: string;
  provider: string;
  status: string;
  scheduledAt: Date | null;
  publishedUrl: string | null;
  needsConfirmation: boolean;
}

export interface CmoCommercialItem {
  id: string;
  week: string;
  slotIndex: 0 | 1 | 2;
  scheduledDate: string;
  status: CmoCommercialStatus;
  title: string;
  angle: string | null;
  pillar: string | null;
  videoUrl: string | null;
  posterUrl: string | null;
  durationSeconds: number | null;
  aspectRatio: string | null;
  error: string | null;
  createdAt: Date;
  linkedPosts: CmoCommercialLinkedPost[];
}

const CMO_COMMERCIALS_SHOWN = 24;
const STUDIO_JOB_SUFFIX_RE = /-([0-9a-f]{8})\.[a-z0-9]+$/i;
const ACTIVE_LINKED_POST_STATUSES = new Set([
  "SCHEDULED",
  "PUBLISHING",
  "PUBLISHED",
  "NEEDS_APPROVAL",
]);

function jobSuffix(jobId: string): string {
  return jobId.replace(/-/g, "").slice(-8).toLowerCase();
}

function mapCommercialStatus(
  status: ProjectImageJobStatus,
  hasVideo: boolean,
): CmoCommercialStatus {
  switch (status) {
    case "PENDING":
    case "SUBMITTING":
    case "QUEUED":
      return "QUEUED";
    case "RUNNING":
    case "SUBMISSION_UNCERTAIN":
      return "RUNNING";
    case "SUCCEEDED":
      return hasVideo ? "COMPLETED" : "FAILED";
    case "CANCELED":
      return "CANCELLED";
    default:
      return "FAILED";
  }
}

function mediaMatchesCommercial(
  media: readonly SocialPostMediaRef[],
  suffix: string,
  pathname: string | null,
): boolean {
  return media.some((ref) => {
    if (ref.kind !== "video") return false;
    if (pathname && ref.pathname === pathname) return true;
    if (!ref.pathname.includes(`/${IMAGE_STUDIO_DRIVE_FOLDER}/`)) return false;
    const match = STUDIO_JOB_SUFFIX_RE.exec(ref.name);
    return match?.[1]?.toLowerCase() === suffix;
  });
}

async function resolvePublicVideoUrl(pathname: string): Promise<string | null> {
  if (await isInDataRoom(pathname).catch(() => true)) return null;
  return publicDriveUrl(pathname).catch(() => null);
}

/**
 * Lists weekly commercial video drafts for a Cuso Project, ordered by
 * scheduled date ascending, with playable URLs and any linked social posts.
 */
export async function listCmoCommercials(input: {
  projectId: string;
  workspaceId: string;
  organizationId: string | null;
  userId: string;
  from?: string;
  to?: string;
}): Promise<CmoCommercialItem[]> {
  if (typeof prisma.projectImageJob?.findMany !== "function") return [];

  const jobs = await prisma.projectImageJob.findMany({
    where: {
      projectId: input.projectId,
      idempotencyKey: { startsWith: CMO_COMMERCIAL_PREFIX },
      kind: "TALKING_VIDEO",
    },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    take: CMO_COMMERCIALS_SHOWN,
    select: {
      id: true,
      idempotencyKey: true,
      status: true,
      prompt: true,
      settings: true,
      error: true,
      createdAt: true,
      asset: {
        select: {
          id: true,
          durationSeconds: true,
        },
      },
    },
  });

  const parsedJobs = jobs
    .map((job) => {
      const parsed = parseCmoCommercialKey(job.idempotencyKey);
      if (!parsed) return null;
      if (input.from && parsed.scheduledDate < input.from) return null;
      if (input.to && parsed.scheduledDate > input.to) return null;
      return { job, parsed };
    })
    .filter(
      (
        entry,
      ): entry is {
        job: (typeof jobs)[number];
        parsed: NonNullable<ReturnType<typeof parseCmoCommercialKey>>;
      } => entry !== null,
    );

  if (parsedJobs.length === 0) return [];

  const socialPosts =
    typeof prisma.socialPost?.findMany === "function"
      ? await prisma.socialPost.findMany({
          where: {
            projectId: input.projectId,
            marketingStrategyId: null,
            status: { not: "CANCELED" },
          },
          orderBy: [{ createdAt: "desc" }, { id: "desc" }],
          select: {
            id: true,
            provider: true,
            status: true,
            scheduledAt: true,
            publishedUrl: true,
            media: true,
          },
        })
      : [];

  const parsedPosts = socialPosts.map((post) => ({
    ...post,
    parsedMedia: parseSocialPostMedia(post.media, post.id),
  }));

  const items = await Promise.all(
    parsedJobs.map(async ({ job, parsed }): Promise<CmoCommercialItem> => {
      const driveFile =
        job.status === "SUCCEEDED" && job.asset
          ? await ensureStudioAssetDriveFile({
              projectId: input.projectId,
              assetId: job.asset.id,
              workspaceId: input.workspaceId,
              organizationId: input.organizationId,
              userId: input.userId,
              prompt: job.prompt,
              jobId: job.id,
            }).catch(() => null)
          : null;
      const videoUrl = driveFile
        ? await resolvePublicVideoUrl(driveFile.pathname)
        : null;
      const status = mapCommercialStatus(job.status, Boolean(videoUrl));
      const summary = summarizeCmoCommercialJob({
        prompt: job.prompt,
        settings: job.settings,
        assetDurationSeconds: job.asset?.durationSeconds ?? null,
      });
      const suffix = jobSuffix(job.id);
      const linkedPosts: CmoCommercialLinkedPost[] = parsedPosts
        .filter((post) =>
          mediaMatchesCommercial(
            post.parsedMedia,
            suffix,
            driveFile?.pathname ?? null,
          ),
        )
        .map((post) => ({
          id: post.id,
          provider: post.provider.toLowerCase(),
          status: post.status,
          scheduledAt: post.scheduledAt,
          publishedUrl: post.publishedUrl,
          needsConfirmation:
            post.provider.toLowerCase() === "tiktok" &&
            post.status === "NEEDS_APPROVAL",
        }));

      const error =
        status === "FAILED"
          ? (job.error ??
            (job.status === "SUCCEEDED" && !videoUrl
              ? "The commercial video file could not be loaded."
              : "This commercial could not be rendered."))
          : job.error;

      return {
        id: job.id,
        week: parsed.week,
        slotIndex: parsed.slotIndex,
        scheduledDate: parsed.scheduledDate,
        status,
        title: summary.title,
        angle: summary.angle,
        pillar: summary.pillar,
        videoUrl,
        posterUrl: null,
        durationSeconds: summary.durationSeconds,
        aspectRatio: summary.aspectRatio,
        error,
        createdAt: job.createdAt,
        linkedPosts,
      };
    }),
  );

  return items.sort(
    (a, b) =>
      a.scheduledDate.localeCompare(b.scheduledDate) ||
      a.slotIndex - b.slotIndex ||
      a.createdAt.getTime() - b.createdAt.getTime(),
  );
}

function defaultCommercialCaption(
  businessName: string,
  pillar: string | null,
): string {
  const base = pillar
    ? `${businessName}: ${pillar}.`
    : `See ${businessName} in action.`;
  return base.slice(0, 240);
}

/**
 * Schedules a completed weekly commercial onto one or more connected channels.
 *
 * TikTok requires creator confirmation for every video (`CMO_OWNER_CONFIRMED_CHANNELS`),
 * so TikTok posts are NEVER auto-scheduled or auto-published: they are created as
 * `NEEDS_APPROVAL` with `scheduledAt: null` so the owner completes TikTok's
 * confirmation step before posting.
 */
export async function scheduleCmoCommercial(
  input: CusoTarget & {
    jobId: string;
    channels: readonly CmoCommercialScheduleChannel[];
    scheduledAt?: Date;
    caption?: string;
  },
): Promise<{ postIds: string[] }> {
  const found = await findCusoOverviewForMember(input);
  if (!found) throw new CmoNotFoundError("Cuso is not hired yet");
  const { cuso, project, bot } = found;
  const organizationId = project.workspace.organizationId;

  const job = await prisma.projectImageJob.findFirst({
    where: {
      id: input.jobId,
      projectId: cuso.projectId,
      idempotencyKey: { startsWith: CMO_COMMERCIAL_PREFIX },
      kind: "TALKING_VIDEO",
    },
    select: {
      id: true,
      idempotencyKey: true,
      status: true,
      prompt: true,
      settings: true,
      asset: {
        select: {
          id: true,
          contentType: true,
          bytes: true,
          durationSeconds: true,
          aiGenerated: true,
        },
      },
    },
  });
  if (!job || !parseCmoCommercialKey(job.idempotencyKey)) {
    throw new CmoNotFoundError("Weekly commercial not found");
  }
  if (job.status !== "SUCCEEDED" || !job.asset) {
    throw new CmoConflictError(
      "Wait until this commercial finishes rendering before scheduling it.",
    );
  }

  const uniqueChannels = [
    ...new Set(input.channels.map((ch) => ch.toLowerCase())),
  ] as CmoCommercialScheduleChannel[];
  if (uniqueChannels.length === 0) {
    throw new CmoConflictError("Choose at least one channel to schedule to.");
  }

  const ownerConfirmed = new Set<string>(CMO_OWNER_CONFIRMED_CHANNELS);
  const autoChannels = uniqueChannels.filter((ch) => !ownerConfirmed.has(ch));
  if (autoChannels.length > 0 && !input.scheduledAt) {
    throw new CmoConflictError(
      "Choose a date and time to schedule this commercial.",
    );
  }

  const connections = await prisma.projectSocialConnection.findMany({
    where: {
      projectId: cuso.projectId,
      status: "active",
      provider: { in: uniqueChannels },
    },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    select: { id: true, provider: true },
  });
  const connectionByProvider = new Map<string, string>();
  for (const conn of connections) {
    const key = conn.provider.toLowerCase();
    if (!connectionByProvider.has(key)) connectionByProvider.set(key, conn.id);
  }
  const missingChannel = uniqueChannels.find(
    (ch) => !connectionByProvider.has(ch),
  );
  if (missingChannel) {
    throw new CmoConflictError(
      `Connect ${socialPostProviderLabel(missingChannel)} in Channels before scheduling to it.`,
    );
  }

  const driveFile = await ensureStudioAssetDriveFile({
    projectId: cuso.projectId,
    assetId: job.asset.id,
    workspaceId: cuso.workspaceId,
    organizationId,
    userId: input.userId,
    prompt: job.prompt,
    jobId: job.id,
  });
  if (!driveFile) {
    throw new CmoConflictError(
      "This commercial video file is not available right now. Try again in a moment.",
    );
  }
  const fileUrl = await resolvePublicVideoUrl(driveFile.pathname);
  if (!fileUrl) {
    throw new CmoConflictError(
      "This commercial video file is not available right now. Try again in a moment.",
    );
  }

  const summary = summarizeCmoCommercialJob({
    prompt: job.prompt,
    settings: job.settings,
    assetDurationSeconds: job.asset.durationSeconds,
  });
  const caption =
    input.caption?.trim() ||
    defaultCommercialCaption(cuso.businessName, summary.pillar);

  const mediaRef: SocialPostMediaRef = {
    pathname: driveFile.pathname,
    fileUrl,
    name: driveFile.name,
    size: driveFile.size || job.asset.bytes,
    mimeType: driveFile.mimeType || job.asset.contentType || "video/mp4",
    kind: "video",
    aiGenerated: true,
  };

  const suffix = jobSuffix(job.id);
  const createdPosts = await serializableTransaction(async (tx) => {
    const existingPosts = await tx.socialPost.findMany({
      where: {
        projectId: cuso.projectId,
        marketingStrategyId: null,
        provider: { in: uniqueChannels },
        status: { not: "CANCELED" },
      },
      select: { id: true, provider: true, status: true, media: true },
    });
    for (const post of existingPosts) {
      if (!ACTIVE_LINKED_POST_STATUSES.has(post.status)) continue;
      const refs = parseSocialPostMedia(post.media, post.id);
      if (mediaMatchesCommercial(refs, suffix, driveFile.pathname)) {
        const label = socialPostProviderLabel(
          post.provider.toLowerCase() as CmoCommercialScheduleChannel,
        );
        throw new CmoConflictError(
          `This commercial is already scheduled or waiting confirmation on ${label}.`,
        );
      }
    }

    const posts = [];
    for (const channel of uniqueChannels) {
      const socialConnectionId = connectionByProvider.get(channel)!;
      const requiresConfirmation = ownerConfirmed.has(channel);
      const created = await createSocialPost(
        {
          projectId: cuso.projectId,
          workspaceId: cuso.workspaceId,
          organizationId,
          userId: input.userId,
          cmo: true,
          socialConnectionId,
          requireActiveConnection: true,
          text: caption,
          media: [mediaRef],
          // TikTok posts must stay NEEDS_APPROVAL with no scheduledAt so the owner
          // confirms audience, interactions, and TikTok's Music Usage Confirmation.
          ...(requiresConfirmation
            ? { agent: true }
            : {
                scheduledAt: input.scheduledAt,
                timezone: bot.ingestTimezone ?? undefined,
              }),
        },
        tx,
      );
      posts.push(created);
    }
    return posts;
  }, "Project changed while scheduling this commercial");

  for (const post of createdPosts) {
    await recordSocialStudioAdEvents({
      projectId: cuso.projectId,
      workspaceId: cuso.workspaceId,
      userId: input.userId,
      postId: post.id,
      type: "attached_to_post",
      media: post.media,
      threadParts: post.threadParts,
    });
    if (post.status === "SCHEDULED") {
      await recordSocialStudioAdEvents({
        projectId: cuso.projectId,
        workspaceId: cuso.workspaceId,
        userId: input.userId,
        postId: post.id,
        type: "scheduled",
        media: post.media,
        threadParts: post.threadParts,
      });
    }
  }

  return { postIds: createdPosts.map((post) => post.id) };
}
