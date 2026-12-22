import { Prisma, type ProjectImageJobStatus } from "@sokosumi/database";
import { normalizeCmoChannelKey } from "@sokosumi/soko-bot";
import {
  CMO_COMMERCIAL_RETRY_MAX_CREDITS,
  CMO_OWNER_CONFIRMED_CHANNELS,
  isSocialProviderEnabled,
  type SocialPostMediaRef,
  socialPostProviderLabel,
} from "@sokosumi/utils";
import { getEnv } from "@/config/env";
import {
  socialProviderProjectSelect,
  socialProviderWorkspaceForProject,
} from "@/config/social-providers";
import { commercialJobIdOf } from "@/helpers/cmo-post-plan";
import { projectBrandName } from "@/helpers/cmo-project-name";
import { isOrganizationOwnerOrAdmin } from "@/helpers/organization-role";
import { jsonInput } from "@/helpers/prisma-json";
import { parseSocialPostMedia } from "@/helpers/social-post-media";
import {
  toLocalDateKey,
  zonedDateTimeLocalToUtc,
} from "@/helpers/task-schedule";
import { cusoEmailConfig } from "@/lib/cuso-email/config";
import prisma from "@/lib/db/prisma";
import { serializableTransaction } from "@/lib/db/transaction";
import { isInDataRoom, publicDriveUrl } from "@/lib/drive-blob";
import { cachedPublicDriveUrl } from "@/lib/drive-public-url";
import { emitCoreWarning } from "@/lib/evlog";
import { briefSchema, filmSchema } from "@/lib/image-studio/commercial-board";
import { messageSafeErrorFields } from "@/lib/safe-error-fields";
import {
  CMO_COMMERCIAL_PREFIX,
  type CmoCommercialStatus,
  parseCmoCommercialKey,
  summarizeCmoCommercialJob,
} from "@/services/cmo-commercial";
import {
  commercialCaption,
  commercialPostCopy,
} from "@/services/cmo-commercial-caption";
import {
  CmoConflictError,
  CmoForbiddenError,
  CmoNotFoundError,
  type CusoTarget,
  findCusoOverviewForMember,
} from "@/services/cmo-cuso.service";
import { cmoLinkSite } from "@/services/cmo-link-site";
import { cmoSpacedTimeOnDay } from "@/services/cmo-post-spacing";
import {
  ensureStudioAssetDriveFile,
  IMAGE_STUDIO_DRIVE_FOLDER,
} from "@/services/image-studio-drive.service";
import {
  approvedMarketingStrategy,
  parseMarketingPlan,
} from "@/services/marketing-strategy.service";
import { createSocialPost } from "@/services/social-posts.service";
import { recordSocialStudioAdEvents } from "@/services/social-studio-events.service";

export const CMO_COMMERCIAL_SCHEDULE_CHANNELS = [
  "instagram",
  "tiktok",
  "youtube",
  "x",
] as const;

/**
 * Where a finished commercial is scheduled by itself. The film is horizontal,
 * so the vertical feeds (TikTok, Instagram Reels) are left to the short videos;
 * an owner can still schedule it there by hand.
 */
export const CMO_COMMERCIAL_AUTO_CHANNELS = [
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
  canRetry: boolean;
  title: string;
  angle: string | null;
  pillar: string | null;
  caption: string | null;
  videoUrl: string | null;
  posterUrl: string | null;
  durationSeconds: number | null;
  aspectRatio: string | null;
  error: string | null;
  createdAt: Date;
  linkedPosts: CmoCommercialLinkedPost[];
}

const CMO_COMMERCIALS_SHOWN = 24;
// Includes earlier retirements made when Cuso was restarted.
const RETIRED_PREFIX = "retired:";
const STUDIO_JOB_SUFFIX_RE = /-([0-9a-f]{8})\.[a-z0-9]+$/i;

function savedBrief(settings: Prisma.JsonValue) {
  return briefSchema.safeParse(
    settings && typeof settings === "object" && !Array.isArray(settings)
      ? settings.commercialBrief
      : null,
  );
}

export async function retryCmoCommercial(
  input: CusoTarget & { jobId: string },
): Promise<string> {
  const found = await findCusoOverviewForMember(input);
  if (!found) throw new CmoNotFoundError("Cuso is not hired yet");
  if (!isOrganizationOwnerOrAdmin(found.memberRole))
    throw new CmoForbiddenError(
      "Only an owner or admin can retry a weekly commercial.",
    );

  const { projectId, workspaceId } = found.cuso;
  const job = await prisma.projectImageJob.findFirst({
    where: {
      id: input.jobId,
      projectId,
      kind: "TALKING_VIDEO",
      status: { in: ["FAILED", "CANCELED"] },
      idempotencyKey: { startsWith: CMO_COMMERCIAL_PREFIX },
    },
    select: { id: true, idempotencyKey: true, settings: true },
  });
  if (!job || !parseCmoCommercialKey(job.idempotencyKey))
    throw new CmoConflictError(
      "This weekly commercial is no longer waiting for a retry. Refresh Calendar.",
    );
  const brief = savedBrief(job.settings);
  if (!brief.success)
    throw new CmoConflictError("The original commercial brief is unavailable.");

  const { createCommercialVideoJob } = await import(
    "@/services/image-studio-jobs.service"
  );
  const retry = await createCommercialVideoJob({
    ...brief.data,
    projectId,
    workspaceId,
    userId: input.userId,
    idempotencyKey: job.idempotencyKey,
    retryCommercialJobId: job.id,
    forCmoMonth: true,
    maxCredits: CMO_COMMERCIAL_RETRY_MAX_CREDITS,
  });
  return retry.id;
}

/**
 * What an owner does when a commercial had nothing real to show. CMO's chat
 * takes no files, so pictures go to Cuso by email, while that channel is on.
 */
function nothingToShowCopy(
  reason: string | null,
  canRetry: boolean,
): string | null {
  if (reason !== "site_blocked" && reason !== "no_product_pictures")
    return null;
  const inbox = cusoEmailConfig(getEnv())?.fromAddress;
  const blocked = reason === "site_blocked";
  const then = canRetry ? ", then try again" : "";
  return [
    blocked
      ? "Your website turns away automatic visitors, Cuso's included, so he had no pictures of your product to show. Nothing was charged."
      : "Cuso could not take pictures of your website and had no pictures of your product to show. Nothing was charged.",
    inbox
      ? `Email two or three product pictures to ${inbox} and ask him to make a commercial with them.`
      : null,
    `${inbox ? "Or ask" : "Ask"} whoever runs your website to ${
      blocked
        ? "let in the visitor named CMOxyzBot"
        : "check that it opens for everyone"
    }${then}.`,
  ]
    .filter(Boolean)
    .join(" ");
}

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
    idempotencyKey.startsWith(RETIRED_PREFIX)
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
      return "RUNNING";
    case "SUBMISSION_UNCERTAIN":
      return "CHECKING";
    case "ORPHANED":
      return "UNAVAILABLE";
    case "SUCCEEDED":
      return hasVideo ? "COMPLETED" : "UNAVAILABLE";
    case "CANCELED":
      return "CANCELLED";
    default:
      return "FAILED";
  }
}

function commercialLink(post: {
  id: string;
  planning: Prisma.JsonValue;
  media: Prisma.JsonValue;
}) {
  const jobId = commercialJobIdOf(post.planning);
  return {
    jobId,
    media: jobId ? [] : parseSocialPostMedia(post.media, post.id),
  };
}

function linkedToCommercial(
  link: ReturnType<typeof commercialLink>,
  jobId: string,
  pathname: string | null,
): boolean {
  if (link.jobId) return link.jobId === jobId;
  // Legacy commercial posts predate the persisted job association.
  const suffix = jobSuffix(jobId);
  return link.media.some((ref) => {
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
  mayRetry?: boolean;
  commercialId?: string;
  from?: string;
  to?: string;
}): Promise<CmoCommercialItem[]> {
  if (typeof prisma.projectImageJob?.findMany !== "function") return [];

  const where = {
    projectId: input.projectId,
    kind: "TALKING_VIDEO",
    NOT: { idempotencyKey: { startsWith: RETIRED_PREFIX } },
    OR: [
      { idempotencyKey: { startsWith: CMO_COMMERCIAL_PREFIX } },
      { settings: { path: ["commercialBrief"], not: Prisma.AnyNull } },
    ],
  } satisfies Prisma.ProjectImageJobWhereInput;
  const select = {
    id: true,
    idempotencyKey: true,
    status: true,
    prompt: true,
    settings: true,
    error: true,
    failureReason: true,
    createdAt: true,
    asset: { select: { id: true, durationSeconds: true } },
  } satisfies Prisma.ProjectImageJobSelect;
  const jobs = await prisma.projectImageJob.findMany({
    where,
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    take: CMO_COMMERCIALS_SHOWN,
    select,
  });
  if (
    input.commercialId &&
    !jobs.some((job) => job.id === input.commercialId)
  ) {
    const focused = await prisma.projectImageJob.findFirst({
      where: { ...where, id: input.commercialId },
      select,
    });
    if (focused) jobs.push(focused);
  }

  const parsedJobs = jobs.flatMap((job) => {
    const parsed = parseJobCommercialSlot(job);
    if (!parsed) return [];
    if (job.id !== input.commercialId) {
      if (input.from && parsed.scheduledDate < input.from) return [];
      if (input.to && parsed.scheduledDate > input.to) return [];
    }
    return [{ job, parsed }];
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
            planning: true,
            media: true,
          },
        })
      : [];

  const posts = socialPosts.map((post) => ({
    ...post,
    link: commercialLink(post),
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
      const linkedPosts: CmoCommercialLinkedPost[] = posts
        .filter((post) =>
          linkedToCommercial(post.link, job.id, driveFile?.pathname ?? null),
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

      const canRetry =
        Boolean(input.mayRetry) &&
        parsed.isWeekly &&
        (job.status === "FAILED" || job.status === "CANCELED") &&
        savedBrief(job.settings).success;
      const error =
        status === "UNAVAILABLE"
          ? "The commercial video file is unavailable."
          : status === "FAILED"
            ? (nothingToShowCopy(job.failureReason, canRetry) ??
              job.error ??
              "This commercial could not be rendered.")
            : job.error;

      return {
        id: job.id,
        week: parsed.week,
        slotIndex: parsed.slotIndex,
        scheduledDate: parsed.scheduledDate,
        status,
        canRetry,
        title: summary.title,
        angle: summary.angle,
        pillar: summary.pillar,
        caption: commercialCaption(job.settings),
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
      NOT: { idempotencyKey: { startsWith: RETIRED_PREFIX } },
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
    commercialCaption(job.settings) ||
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

  const createdPosts = await serializableTransaction(async (tx) => {
    const connections = await tx.projectSocialConnection.findMany({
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
      if (!connectionByProvider.has(key))
        connectionByProvider.set(key, conn.id);
    }
    const missingChannel = uniqueChannels.find(
      (ch) => !connectionByProvider.has(ch),
    );
    if (missingChannel) {
      throw new CmoConflictError(
        `Connect ${socialPostProviderLabel(missingChannel)} in Channels before scheduling to it.`,
      );
    }

    const existingPosts = await tx.socialPost.findMany({
      where: {
        projectId: cuso.projectId,
        marketingStrategyId: null,
        provider: { in: uniqueChannels },
        status: { not: "CANCELED" },
      },
      select: {
        id: true,
        provider: true,
        status: true,
        media: true,
        planning: true,
      },
    });
    for (const post of existingPosts) {
      if (!ACTIVE_LINKED_POST_STATUSES.has(post.status)) continue;
      if (
        linkedToCommercial(commercialLink(post), job.id, driveFile.pathname)
      ) {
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
          commercialJobId: job.id,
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

/** The commercial goes out among the day's posts, never as its first one. */
const COMMERCIAL_LOCAL_TIMES = ["13:00", "15:30", "11:30", "17:30"] as const;
/** Days from the day it is made before a commercial may go out. */
const COMMERCIAL_MIN_DAYS_AHEAD = 2;
/** Days after that to look for a day with room. */
const COMMERCIAL_SEARCH_DAYS = 7;
const DAY_MS = 86_400_000;
const HOUR_MS = 3_600_000;

function addLocalDays(date: string, days: number): string {
  return new Date(Date.parse(`${date}T00:00:00Z`) + days * DAY_MS)
    .toISOString()
    .slice(0, 10);
}

/**
 * When a finished commercial goes out: inside the month's calendar, mixed in
 * among the brand's other posts. Never sooner than two days after it is made
 * nor before its Mon/Wed/Fri slot, never ahead of the brand's first post, and
 * at a time that keeps the spacing rule (`cmo-post-spacing`) on the networks
 * it goes to; the first day with room wins, else the closest fit on the first
 * day. A commercial already out on another network joins that time, so the
 * cross-posts stay together. It used to go out at 10:00 the next morning,
 * before the month's own posts (Patrick, 2026-12-22: "too fast").
 */
export function commercialAutoScheduledAt(input: {
  scheduledDate: string;
  now: Date;
  timeZone?: string;
  networks: readonly string[];
  /** The brand's posts around then, every network, this commercial's left out. */
  posts: readonly { provider: string; scheduledAt: Date }[];
  /** When this commercial is already scheduled on another network. */
  crossPostAt?: Date | null;
}): Date {
  const timeZone = input.timeZone ?? "UTC";
  const earliest = new Date(input.now.getTime() + HOUR_MS);
  if (input.crossPostAt && input.crossPostAt > earliest)
    return input.crossPostAt;
  const soonest = addLocalDays(
    toLocalDateKey(input.now, timeZone),
    COMMERCIAL_MIN_DAYS_AHEAD,
  );
  const firstDay =
    input.scheduledDate > soonest ? input.scheduledDate : soonest;
  const firstPost = input.posts.reduce<Date | null>(
    (first, post) =>
      !first || post.scheduledAt < first ? post.scheduledAt : first,
    null,
  );
  const notBefore = new Date(
    Math.max(earliest.getTime(), (firstPost?.getTime() ?? 0) + HOUR_MS),
  );
  const taken = input.posts.map((post) => ({
    networks: [post.provider],
    at: post.scheduledAt,
  }));
  let fallback: Date | null = null;
  for (let day = 0; day < COMMERCIAL_SEARCH_DAYS; day++) {
    const pick = cmoSpacedTimeOnDay({
      date: addLocalDays(firstDay, day),
      timeZone,
      networks: input.networks,
      preferred: COMMERCIAL_LOCAL_TIMES,
      taken,
      notBefore,
    });
    if (pick?.fits) return pick.at;
    fallback ??= pick?.at ?? null;
  }
  return (
    fallback ??
    zonedDateTimeLocalToUtc(
      `${firstDay}T${COMMERCIAL_LOCAL_TIMES[0]}`,
      timeZone,
    ) ??
    new Date(`${firstDay}T${COMMERCIAL_LOCAL_TIMES[0]}:00.000Z`)
  );
}

/** Statuses whose posts hold a time on the brand's calendar. */
const CALENDAR_POST_STATUSES = [
  "DRAFT",
  "SCHEDULED",
  "NEEDS_APPROVAL",
  "PUBLISHING",
  "PUBLISHED",
] as const;

async function commercialSlot(input: {
  projectId: string;
  jobId: string;
  pathname: string;
  scheduledDate: string;
  now: Date;
  timeZone?: string;
}): Promise<Date> {
  const [connections, posts] = await Promise.all([
    prisma.projectSocialConnection.findMany({
      where: {
        projectId: input.projectId,
        status: "active",
        provider: { in: [...CMO_COMMERCIAL_AUTO_CHANNELS] },
      },
      select: { provider: true },
    }),
    prisma.socialPost.findMany({
      where: {
        projectId: input.projectId,
        status: { in: [...CALENDAR_POST_STATUSES] },
        scheduledAt: {
          gte: new Date(input.now.getTime() - DAY_MS),
          lte: new Date(
            input.now.getTime() +
              (COMMERCIAL_MIN_DAYS_AHEAD + COMMERCIAL_SEARCH_DAYS + 31) *
                DAY_MS,
          ),
        },
      },
      select: {
        id: true,
        provider: true,
        status: true,
        scheduledAt: true,
        planning: true,
        media: true,
      },
    }),
  ]);
  const own = (post: (typeof posts)[number]) =>
    linkedToCommercial(commercialLink(post), input.jobId, input.pathname);
  const crossPostAt =
    posts.find(
      (post) =>
        own(post) &&
        ACTIVE_LINKED_POST_STATUSES.has(post.status) &&
        post.status !== "PUBLISHED",
    )?.scheduledAt ?? null;
  return commercialAutoScheduledAt({
    scheduledDate: input.scheduledDate,
    now: input.now,
    timeZone: input.timeZone,
    networks: [...new Set(connections.map(({ provider }) => provider))],
    posts: posts.flatMap((post) =>
      !own(post) && post.scheduledAt
        ? [{ provider: post.provider, scheduledAt: post.scheduledAt }]
        : [],
    ),
    crossPostAt,
  });
}

/**
 * Automatically schedules a completed weekly commercial across every connected
 * video-capable channel that does not already have an active post for it.
 *
 * Respects per-channel owner review rules (`cmoChannelReviews`). TikTok and
 * Instagram are not among `CMO_COMMERCIAL_AUTO_CHANNELS`. Idempotent across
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
  const caption =
    commercialCaption(job.settings) ??
    defaultCommercialCaption(
      projectBrandName(job.project.name),
      summary.pillar,
    );
  const timezone = job.project.sokoBots[0]?.ingestTimezone ?? undefined;
  const scheduledAt = await commercialSlot({
    projectId: input.projectId,
    jobId: job.id,
    pathname: driveFile.pathname,
    scheduledDate: parsed.scheduledDate,
    now,
    timeZone: timezone,
  });

  const mediaRef: SocialPostMediaRef = {
    pathname: driveFile.pathname,
    fileUrl,
    name: driveFile.name,
    size: driveFile.size || job.asset.bytes,
    mimeType: driveFile.mimeType || job.asset.contentType || "video/mp4",
    kind: "video",
    aiGenerated: true,
  };

  const scheduleChannel = (channel: CmoCommercialAutoChannel) =>
    serializableTransaction(async (tx) => {
      const connection = await tx.projectSocialConnection.findFirst({
        where: {
          projectId: input.projectId,
          status: "active",
          provider: channel,
        },
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        select: { id: true, project: { select: socialProviderProjectSelect } },
      });
      if (
        !connection ||
        !isSocialProviderEnabled(
          channel,
          socialProviderWorkspaceForProject(connection.project),
        )
      )
        return null;
      const strategy = await approvedMarketingStrategy(input.projectId, tx);
      const plan = parseMarketingPlan(strategy?.plan);
      if (
        !plan?.channels.some(
          (item) => normalizeCmoChannelKey(item.channel) === channel,
        )
      )
        return null;
      const existingPosts = await tx.socialPost.findMany({
        where: {
          projectId: input.projectId,
          marketingStrategyId: null,
          provider: channel,
          status: { not: "CANCELED" },
        },
        select: { id: true, status: true, planning: true, media: true },
      });
      if (
        existingPosts.some(
          (post) =>
            ACTIVE_LINKED_POST_STATUSES.has(post.status) &&
            linkedToCommercial(
              commercialLink(post),
              job.id,
              driveFile.pathname,
            ),
        )
      )
        return null;
      // The main offer's page, as Cuso's posts link it; the site without one.
      const site = await cmoLinkSite(tx, input.projectId);
      return createSocialPost(
        {
          projectId: input.projectId,
          workspaceId: job.workspaceId,
          organizationId,
          userId: job.requestedByUserId,
          cmo: true,
          commercialJobId: job.id,
          socialConnectionId: connection.id,
          requireActiveConnection: true,
          ...commercialPostCopy({
            caption,
            link: site.offers?.[0] ?? site.siteUrl ?? null,
            provider: channel,
          }),
          media: [mediaRef],
          scheduledAt,
          timezone,
        },
        tx,
      );
    }, "Project changed while auto-scheduling weekly commercial");

  const createdPosts = [];
  for (const channel of CMO_COMMERCIAL_AUTO_CHANNELS) {
    // A disconnected account or an invalid caption on one network must not
    // roll back the other posts. Re-read the inputs on every retry.
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const post = await scheduleChannel(channel);
        if (post) createdPosts.push({ post, channel });
        break;
      } catch (error) {
        if (attempt === 0) continue;
        emitCoreWarning(
          {
            operation: "cmo_commercial_auto_schedule",
            channel,
            imageJobs: [{ id: job.id, failure: messageSafeErrorFields(error) }],
          },
          {
            message: "Could not schedule a weekly commercial on one channel",
            why: "Scheduling failed twice",
            fix: "Check the channel and its posting requirements.",
          },
        );
      }
    }
  }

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

function savedFilm(settings: Prisma.JsonValue) {
  const film = filmSchema.safeParse(
    settings && typeof settings === "object" && !Array.isArray(settings)
      ? settings.film
      : null,
  );
  return film.success ? film.data : null;
}

/**
 * Watches a delivered weekly commercial once, stores what the review said on
 * the job's film, and schedules the film unless the review held it back.
 *
 * Safe to call again: a stored review is not repeated, and scheduling skips
 * every channel that already has the film. A film whose review could not run
 * (reviewer down, no stored film) is scheduled.
 */
export async function reviewAndScheduleCmoCommercial(input: {
  jobId: string;
  projectId: string;
  /** The finished film, when the caller already holds it. */
  bytes?: Uint8Array;
  now?: Date;
}): Promise<{ blocked: string | null; postIds: string[]; channels: string[] }> {
  const job = await prisma.projectImageJob.findFirst({
    where: {
      id: input.jobId,
      projectId: input.projectId,
      idempotencyKey: { startsWith: CMO_COMMERCIAL_PREFIX },
      kind: "TALKING_VIDEO",
      status: "SUCCEEDED",
    },
    select: { settings: true, asset: { select: { blobPathname: true } } },
  });
  if (!job) return { blocked: null, postIds: [], channels: [] };
  const film = savedFilm(job.settings);
  let blocked = film?.review?.blocked ?? null;
  if (film && !film.review) {
    const { readStoredAssetBytes } = await import(
      "@/services/image-studio-assets.service"
    );
    const bytes =
      input.bytes ??
      (job.asset ? await readStoredAssetBytes(job.asset.blobPathname) : null);
    if (bytes) {
      const { commercialReviewBlocker } = await import(
        "@/lib/image-studio/commercial-review"
      );
      const { readLaunchOutcome } = await import(
        "@/lib/image-studio/launch-film"
      );
      blocked = await commercialReviewBlocker(film, bytes, {
        launchDelivered: readLaunchOutcome(job.settings).delivered === true,
      });
    }
    await prisma.projectImageJob.update({
      where: { id: input.jobId },
      data: {
        settings: jsonInput({
          ...(job.settings as Record<string, unknown>),
          film: { ...film, review: { blocked } },
        }),
      },
    });
    if (blocked) {
      emitCoreWarning(
        {
          operation: "cmo_commercial_review",
          imageJobs: [{ id: input.jobId }],
        },
        {
          message: "A finished weekly commercial was not auto-scheduled",
          why: `The review of the finished film found: ${blocked}`,
          fix: "The commercial stays completed and manually schedulable on Calendar.",
        },
      );
    }
  }
  if (blocked) return { blocked, postIds: [], channels: [] };
  return {
    blocked: null,
    ...(await autoScheduleCmoCommercial({
      jobId: input.jobId,
      projectId: input.projectId,
      now: input.now,
    })),
  };
}

/** How long the delivering worker gets to review its own film before the sync does. */
const COMMERCIAL_REVIEW_GRACE_MS = 10 * 60_000;
/** How long after delivery the sync still picks up a film nobody reviewed. */
const COMMERCIAL_REVIEW_WINDOW_MS = 2 * 60 * 60_000;

/**
 * Reviews and schedules one delivered weekly commercial whose delivering
 * worker died before it could: the review runs after the response, where a
 * worker can be stopped. One film a pass.
 */
export async function settleCmoCommercialReview(
  projectId: string,
  now: Date,
): Promise<void> {
  const jobs = await prisma.projectImageJob.findMany({
    where: {
      projectId,
      idempotencyKey: { startsWith: CMO_COMMERCIAL_PREFIX },
      kind: "TALKING_VIDEO",
      status: "SUCCEEDED",
      updatedAt: {
        gte: new Date(now.getTime() - COMMERCIAL_REVIEW_WINDOW_MS),
        lte: new Date(now.getTime() - COMMERCIAL_REVIEW_GRACE_MS),
      },
    },
    orderBy: { updatedAt: "asc" },
    take: 3,
    select: { id: true, settings: true },
  });
  const unreviewed = jobs.find((job) => {
    const film = savedFilm(job.settings);
    return film !== null && !film.review;
  });
  if (unreviewed) {
    await reviewAndScheduleCmoCommercial({
      jobId: unreviewed.id,
      projectId,
      now,
    });
  }
}
