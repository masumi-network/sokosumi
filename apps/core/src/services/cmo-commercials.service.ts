import { Prisma, type ProjectImageJobStatus } from "@sokosumi/database";
import {
  CMO_OWNER_CONFIRMED_CHANNELS,
  type SocialPostMediaRef,
  socialPostProviderLabel,
} from "@sokosumi/utils";
import { parseSocialPostMedia } from "@/helpers/social-post-media";
import {
  readChannelReviews,
  requiresChannelReview,
} from "@/lib/cmo-channel-reviews";
import prisma from "@/lib/db/prisma";
import { serializableTransaction } from "@/lib/db/transaction";
import { isInDataRoom, publicDriveUrl } from "@/lib/drive-blob";
import { cachedPublicDriveUrl } from "@/lib/drive-public-url";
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

export const CMO_COMMERCIAL_AUTO_CHANNELS = [
  "instagram",
  "tiktok",
  "youtube",
  "x",
  "linkedin",
  "facebook",
] as const;

export type CmoCommercialScheduleChannel =
  (typeof CMO_COMMERCIAL_SCHEDULE_CHANNELS)[number];

export type CmoCommercialAutoChannel =
  (typeof CMO_COMMERCIAL_AUTO_CHANNELS)[number];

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
const CMO_COMMERCIAL_RETIRED_PREFIX = "retired:";
const STUDIO_JOB_SUFFIX_RE = /-([0-9a-f]{8})\.[a-z0-9]+$/i;

function isCommercialBriefSettings(settings: unknown): boolean {
  if (!settings || typeof settings !== "object" || Array.isArray(settings)) {
    return false;
  }
  const brief = (settings as Record<string, unknown>).commercialBrief;
  return Boolean(brief && typeof brief === "object" && !Array.isArray(brief));
}

function isRetiredCommercialKey(idempotencyKey: string | null): boolean {
  return (
    typeof idempotencyKey === "string" &&
    idempotencyKey.startsWith(CMO_COMMERCIAL_RETIRED_PREFIX)
  );
}

function parseJobCommercialSlot(job: {
  idempotencyKey: string | null;
  settings: unknown;
  createdAt: Date;
}): {
  week: string;
  slotIndex: 0 | 1 | 2;
  scheduledDate: string;
  isWeekly: boolean;
} | null {
  if (isRetiredCommercialKey(job.idempotencyKey)) return null;
  if (typeof job.idempotencyKey === "string") {
    const weekly = parseCmoCommercialKey(job.idempotencyKey);
    if (weekly) return { ...weekly, isWeekly: true };
  }
  if (!isCommercialBriefSettings(job.settings)) return null;
  const day = (job.createdAt.getUTCDay() + 6) % 7;
  const monday = new Date(job.createdAt);
  monday.setUTCDate(job.createdAt.getUTCDate() - day);
  return {
    week: monday.toISOString().slice(0, 10),
    slotIndex: day < 2 ? 0 : day < 4 ? 1 : 2,
    scheduledDate: job.createdAt.toISOString().slice(0, 10),
    isWeekly: false,
  };
}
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
      kind: "TALKING_VIDEO",
      NOT: { idempotencyKey: { startsWith: CMO_COMMERCIAL_RETIRED_PREFIX } },
      OR: [
        { idempotencyKey: { startsWith: CMO_COMMERCIAL_PREFIX } },
        {
          status: { notIn: ["FAILED", "CANCELED"] },
          settings: { path: ["commercialBrief"], not: Prisma.AnyNull },
        },
      ],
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

  const candidateJobs = jobs
    .map((job) => {
      const parsed = parseJobCommercialSlot(job);
      if (!parsed) return null;
      if (
        !parsed.isWeekly &&
        (job.status === "FAILED" || job.status === "CANCELED")
      ) {
        return null;
      }
      return { job, parsed };
    })
    .filter(
      (
        entry,
      ): entry is {
        job: (typeof jobs)[number];
        parsed: NonNullable<ReturnType<typeof parseJobCommercialSlot>>;
      } => entry !== null,
    );

  // If an ad-hoc/Chat commercial (e.g. "Ask Cuso to try again") is active or
  // completed in the same week on or after a failed weekly slot, hide the stale
  // failed weekly card so the Calendar shows the replacement cleanly.
  const latestActiveAdHocByWeek = new Map<string, number>();
  for (const { job, parsed } of candidateJobs) {
    if (parsed.isWeekly) continue;
    const prev = latestActiveAdHocByWeek.get(parsed.week) ?? -Infinity;
    latestActiveAdHocByWeek.set(
      parsed.week,
      Math.max(prev, job.createdAt.getTime()),
    );
  }
  const parsedJobs = candidateJobs.filter(({ job, parsed }) => {
    if (input.from && parsed.scheduledDate < input.from) return false;
    if (input.to && parsed.scheduledDate > input.to) return false;
    if (!parsed.isWeekly) return true;
    if (job.status !== "FAILED" && job.status !== "CANCELED") return true;
    const replacementAt = latestActiveAdHocByWeek.get(parsed.week);
    return (
      replacementAt === undefined || replacementAt < job.createdAt.getTime()
    );
  });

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
      // The listing a client polls reads the cached address; publishing
      // below asks Blob again so a removed file is never posted.
      const videoUrl = driveFile
        ? await cachedPublicDriveUrl(driveFile.pathname)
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
      kind: "TALKING_VIDEO",
      NOT: { idempotencyKey: { startsWith: CMO_COMMERCIAL_RETIRED_PREFIX } },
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
  if (
    !job ||
    isRetiredCommercialKey(job.idempotencyKey) ||
    ((typeof job.idempotencyKey !== "string" ||
      !parseCmoCommercialKey(job.idempotencyKey)) &&
      !isCommercialBriefSettings(job.settings))
  ) {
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

const COMMERCIAL_MIN_LEAD_MS = 30 * 60_000;

function stripDashes(value: string): string {
  return value
    .replace(/\s*[—–]\s*/g, ", ")
    .replace(/\s+/g, " ")
    .trim();
}

function commercialAutoCaption(input: {
  businessName: string;
  pillar: string | null;
  title: string;
  settings: unknown;
}): string {
  const settings =
    input.settings && typeof input.settings === "object"
      ? (input.settings as Record<string, unknown>)
      : null;
  const brief =
    settings?.commercialBrief && typeof settings.commercialBrief === "object"
      ? (settings.commercialBrief as Record<string, unknown>)
      : null;
  const film =
    settings?.film && typeof settings.film === "object"
      ? (settings.film as Record<string, unknown>)
      : null;
  const story =
    film?.story && typeof film.story === "object"
      ? (film.story as Record<string, unknown>)
      : null;
  const hook =
    typeof story?.hook === "string" && story.hook.trim()
      ? stripDashes(story.hook)
      : null;
  const cta =
    typeof story?.cta === "string" && story.cta.trim()
      ? stripDashes(story.cta)
      : typeof brief?.cta === "string" && brief.cta.trim()
        ? stripDashes(brief.cta)
        : null;
  const headline = hook ?? stripDashes(input.title);
  const parts = [
    headline || defaultCommercialCaption(input.businessName, input.pillar),
    cta,
  ].filter((part): part is string => Boolean(part));
  const combined = stripDashes(parts.join(" "));
  return combined.length <= 240
    ? combined
    : `${combined.slice(0, 237).trimEnd()}...`;
}

function commercialAutoScheduledAt(scheduledDate: string, now: Date): Date {
  const slotMorning = new Date(`${scheduledDate}T09:00:00.000Z`);
  const floor = new Date(now.getTime() + COMMERCIAL_MIN_LEAD_MS);
  if (
    Number.isFinite(slotMorning.getTime()) &&
    slotMorning.getTime() >= floor.getTime()
  ) {
    return slotMorning;
  }
  return floor;
}

/**
 * Automatically schedules a completed weekly commercial across every connected
 * video-capable channel that does not already have an active post for it.
 *
 * Respects per-channel owner review rules (`cmoChannelReviews`) and keeps
 * TikTok strictly `NEEDS_APPROVAL` with `scheduledAt: null`. Idempotent across
 * retries and a clean no-op when no video-capable channels are connected.
 */
export async function autoScheduleCmoCommercial(input: {
  jobId: string;
  projectId: string;
  now?: Date;
}): Promise<{ postIds: string[]; channels: string[] }> {
  const now = input.now ?? new Date();
  const job = await prisma.projectImageJob.findFirst({
    where: {
      id: input.jobId,
      projectId: input.projectId,
      idempotencyKey: { startsWith: CMO_COMMERCIAL_PREFIX },
      kind: "TALKING_VIDEO",
      status: "SUCCEEDED",
    },
    select: {
      id: true,
      idempotencyKey: true,
      prompt: true,
      settings: true,
      workspaceId: true,
      requestedByUserId: true,
      project: {
        select: {
          name: true,
          workspace: { select: { organizationId: true } },
          sokoBots: {
            where: { archivedAt: null, deletedAt: null },
            take: 1,
            select: { ingestTimezone: true },
          },
        },
      },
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
  if (!job || !job.asset || !job.requestedByUserId) {
    return { postIds: [], channels: [] };
  }
  const parsed = parseCmoCommercialKey(job.idempotencyKey);
  if (!parsed) return { postIds: [], channels: [] };

  const connections = await prisma.projectSocialConnection.findMany({
    where: {
      projectId: input.projectId,
      status: "active",
      provider: { in: [...CMO_COMMERCIAL_AUTO_CHANNELS] },
    },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    select: { id: true, provider: true },
  });
  if (connections.length === 0) return { postIds: [], channels: [] };

  const connectionByProvider = new Map<string, string>();
  for (const conn of connections) {
    const key = conn.provider.toLowerCase();
    if (!connectionByProvider.has(key)) connectionByProvider.set(key, conn.id);
  }
  const connectedChannels = [...connectionByProvider.keys()];

  const organizationId = job.project.workspace.organizationId;
  const driveFile = await ensureStudioAssetDriveFile({
    projectId: input.projectId,
    assetId: job.asset.id,
    workspaceId: job.workspaceId,
    organizationId,
    userId: job.requestedByUserId,
    prompt: job.prompt,
    jobId: job.id,
  });
  if (!driveFile) return { postIds: [], channels: [] };
  const fileUrl = await resolvePublicVideoUrl(driveFile.pathname);
  if (!fileUrl) return { postIds: [], channels: [] };

  const summary = summarizeCmoCommercialJob({
    prompt: job.prompt,
    settings: job.settings,
    assetDurationSeconds: job.asset.durationSeconds,
  });
  const caption = commercialAutoCaption({
    businessName: job.project.name,
    pillar: summary.pillar,
    title: summary.title,
    settings: job.settings,
  });
  const scheduledAt = commercialAutoScheduledAt(parsed.scheduledDate, now);
  const timezone = job.project.sokoBots[0]?.ingestTimezone ?? undefined;
  const ownerConfirmed = new Set<string>(CMO_OWNER_CONFIRMED_CHANNELS);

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
        projectId: input.projectId,
        marketingStrategyId: null,
        provider: { in: connectedChannels },
        status: { not: "CANCELED" },
      },
      select: { id: true, provider: true, status: true, media: true },
    });
    const reviewRules = await readChannelReviews(tx, input.projectId);
    const alreadyCovered = new Set<string>();
    for (const post of existingPosts) {
      if (!ACTIVE_LINKED_POST_STATUSES.has(post.status)) continue;
      const refs = parseSocialPostMedia(post.media, post.id);
      if (mediaMatchesCommercial(refs, suffix, driveFile.pathname)) {
        alreadyCovered.add(post.provider.toLowerCase());
      }
    }

    const pendingChannels = connectedChannels.filter(
      (channel) => !alreadyCovered.has(channel),
    );
    if (pendingChannels.length === 0) return [];

    const posts = [];
    for (const channel of pendingChannels) {
      const socialConnectionId = connectionByProvider.get(channel)!;
      const requiresTikTokConfirm = ownerConfirmed.has(channel);
      const needsReview =
        !requiresTikTokConfirm &&
        requiresChannelReview(reviewRules, channel, scheduledAt);
      const created = await createSocialPost(
        {
          projectId: input.projectId,
          workspaceId: job.workspaceId,
          organizationId,
          userId: job.requestedByUserId,
          cmo: true,
          socialConnectionId,
          requireActiveConnection: true,
          text: caption,
          media: [mediaRef],
          ...(requiresTikTokConfirm
            ? { agent: true }
            : needsReview
              ? { agent: true, scheduledAt, timezone }
              : { scheduledAt, timezone }),
        },
        tx,
      );
      posts.push({ post: created, channel });
    }
    return posts;
  }, "Project changed while auto-scheduling weekly commercial");

  for (const { post } of createdPosts) {
    await recordSocialStudioAdEvents({
      projectId: input.projectId,
      workspaceId: job.workspaceId,
      userId: job.requestedByUserId,
      postId: post.id,
      type: "attached_to_post",
      media: post.media,
      threadParts: post.threadParts,
    });
    if (post.status === "SCHEDULED") {
      await recordSocialStudioAdEvents({
        projectId: input.projectId,
        workspaceId: job.workspaceId,
        userId: job.requestedByUserId,
        postId: post.id,
        type: "scheduled",
        media: post.media,
        threadParts: post.threadParts,
      });
    }
  }

  return {
    postIds: createdPosts.map(({ post }) => post.id),
    channels: createdPosts.map(({ channel }) => channel),
  };
}
