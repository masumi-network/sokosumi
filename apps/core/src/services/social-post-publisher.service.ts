import { randomUUID } from "node:crypto";
import type { Prisma, SocialPostStatus } from "@sokosumi/database";
import {
  SOCIAL_POST_TEXT_LIMITS,
  type SocialPostMediaRef,
  type SocialPostProvider,
  socialPostMediaRequirementMessage,
  socialPostMeetsMediaRequirement,
  socialPostProviderLabel,
  socialPostTextLength,
  socialPostTextLimit,
  socialProviderUnavailableMessage,
  validateSocialPostMedia,
} from "@sokosumi/utils";
import { HTTPException } from "hono/http-exception";
import {
  publishSocialPostToProvider,
  SOCIAL_POST_ATTEMPT_TOOL_SLUGS,
} from "@/clients/social-post-providers";
import { publishSocialPostFirstComment } from "@/clients/social-post-providers/first-comment";
import { ZERNIO_LINKEDIN_CREATE_POST } from "@/clients/social-post-providers/linkedin";
import { socialPostPublishedUrl } from "@/clients/social-post-providers/published-url";
import { ComposioPublishOutcomeUnknownError } from "@/clients/social-post-providers/tools";
import type {
  SocialPostPublishContext,
  SocialPostPublishResult,
  TikTokPostSettings,
} from "@/clients/social-post-providers/types";
import {
  findYouTubeUpload,
  youTubeUploadTitle,
} from "@/clients/social-post-providers/youtube";
import { ZERNIO_TIKTOK_CREATE_POST } from "@/clients/social-post-providers/zernio-tiktok";
import { getZernioAccountId } from "@/clients/zernio.client";
import {
  requireOwnTikTokAppAllowed,
  requireSocialProviderEnabled,
  socialProviderProjectSelect,
  socialProviderWorkspaceForProject,
} from "@/config/social-providers";
import {
  CMO_MEDIA_HOLD_PREFIX,
  cmoPostMediaProblem,
  heldForHumanReview,
  requireCompleteCmoPostMedia,
  requireNotHeldForReview,
} from "@/helpers/cmo-post-plan";
import { computeNextRun } from "@/helpers/cron";
import { badRequest, conflict, forbidden, notFound } from "@/helpers/error";
import { isOrganizationOwnerOrAdmin } from "@/helpers/organization-role";
import { requireSocialPostPublishingAccess } from "@/helpers/social-post-access";
import {
  parseSocialPostMedia,
  requireSocialPostMedia,
  SocialPostMediaError,
} from "@/helpers/social-post-media";
import {
  CMO_PLAN_PAUSED_HOLD,
  CONNECTION_GONE_KIND,
  classifyPublishError,
  connectionGoneSummary,
  DAILY_QUOTA_KIND,
  PLATFORM_PAUSED,
  type PublishErrorClassification,
  SocialPostTextLimitError,
  shouldRequestReauthorization,
  YOUTUBE_QUOTA_TIME_ZONE,
} from "@/helpers/social-post-publish-errors";
import {
  flagSocialPostQuotes,
  moveSocialPostQuotes,
  QUOTED_POST_FAILED,
  requireSocialPostQuote,
  socialPostQuotePublishDecision,
} from "@/helpers/social-post-quote";
import prisma from "@/lib/db/prisma";
import { serializableTransaction } from "@/lib/db/transaction";
import { evalWorkspaceIds, isEvalWorkspaceNow } from "@/lib/evals/eval-guard";
import {
  EVAL_CONNECTED_ACCOUNT_PREFIX,
  isEvalSocialAccount,
} from "@/lib/evals/eval-social-account";
import { recordCoreError, recordCoreWarning } from "@/lib/evlog";
import { messageSafeErrorFields } from "@/lib/safe-error-fields";
import type { CoworkerAuthenticationContext } from "@/middleware/auth";
import { isCmoSubscribed } from "@/services/cmo-billing.service";
import {
  CMO_PAUSED,
  findCusoOverviewForMember,
  LIVE_CUSO_WHERE,
} from "@/services/cmo-cuso.service";
import { studioVideoOfMedia } from "@/services/image-studio-drive.service";
import {
  connectionExecutorUserId,
  requireLockedOpenProject,
  requireScopedProject,
} from "@/services/project-social-connections.service";
import {
  getSocialPost,
  type SocialPostSummary,
} from "@/services/social-posts.service";
import { recordSocialStudioAdEvents } from "@/services/social-studio-events.service";
import { resolveXSubscriptionType } from "@/services/x-subscription-tier.service";

export const LEASE_MS = 5 * 60_000;
const SOCIAL_POST_PUBLISH_OPERATION = "social_post_publish";
export const MAX_ATTEMPTS = 3;
/** A retry never lands later than this after the planned time. */
export const RETRY_WINDOW_MS = 15 * 60_000;
/** A post first seen this long after its planned time is missed, not published. */
export const MISSED_AFTER_MS = 60 * 60_000;
export const RETRY_BACKOFF_MS = [60_000, 180_000] as const;
/** While a network pauses our posting, a post tries again this much later. */
export const PAUSED_RETRY_MS = 60 * 60_000;
/** How long after its first try a paused post keeps waiting before it fails. */
export const PAUSED_HOLD_MS = 24 * 60 * 60_000;
/** Posts held for YouTube's daily quota spread over this much after the reset. */
export const DAILY_QUOTA_JITTER_MS = 10 * 60_000;
/** A post first tried longer than this before the next reset is missed. */
export const DAILY_QUOTA_HOLD_MS = 26 * 60 * 60_000;
/** An unconfirmed YouTube upload is looked up this long after it, before any retry. */
export const UPLOAD_CHECK_DELAY_MS = 10 * 60_000;
/** The attempt kind of a YouTube upload whose result never came back. */
const UPLOAD_UNCONFIRMED_KIND = "upload_unconfirmed";
const UPLOAD_CHECK_HOLD =
  "Checking YouTube for this upload before trying again.";
/** A post on a connection in one of these states waits for the owner's reconnect. */
const AWAITING_RECONNECT_CONNECTION_STATUSES = [
  "reauthorization_required" as const,
  "disconnected" as const,
];

/** Leave time for session cleanup and durable settlement before runtime/lease expiry. */
const PUBLISH_BUDGET_MS = 240_000;
const SETTLEMENT_RESERVE_MS = 20_000;

const REVISION_CONFLICT_MESSAGE = "Social post was modified, reload and retry";
const CONNECTION_INACTIVE_ERROR = "Social connection needs reconnecting";
/** A test copy schedules real posts and never sends one (ADR 0073). */
export const TEST_COPY_NEVER_PUBLISHES = "A test copy never publishes";
export const EVAL_REAL_ACCOUNT_NEVER_PUBLISHES =
  "An eval lane publishes only on its stand-in accounts";
const PROJECT_CLOSED_ERROR =
  "Cannot publish Social posts in a closing or closed Project";
const AUTHORIZATION_REVOKED_ERROR =
  "Coworker scheduling access was revoked. A workspace member must reschedule this post.";
const PUBLISH_NOW_STATUSES: readonly SocialPostStatus[] = [
  "DRAFT",
  "SCHEDULED",
  "FAILED",
  "MISSED",
];

export interface PublishDueSocialPostsInput {
  abortSignal: AbortSignal;
  deadlineMs: number;
  shouldContinue: () => boolean;
}

export interface PublishDueSocialPostsResult {
  claimed: number;
  published: number;
  retried: number;
  failed: number;
  missed: number;
  /** Claim races lost to another worker plus leases lost mid-publish. */
  skipped: number;
  /** Projects whose posts this run held for an unpaid CMO plan. */
  pausedProjectIds?: string[];
}

export interface PublishSocialPostNowInput {
  tikTokSettings?: TikTokPostSettings;
  projectId: string;
  workspaceId: string;
  userId: string;
  postId: string;
  revision: number;
}

const publisherInclude = {
  threadParts: { orderBy: { position: "asc" } },
  project: { select: socialProviderProjectSelect },
  scheduledByCoworker: { select: { id: true, vendorId: true } },
  workspace: { select: { organizationId: true } },
  socialConnection: {
    select: {
      id: true,
      executorProjectId: true,
      provider: true,
      status: true,
      composioConnectedAccountId: true,
      externalAccountId: true,
      externalHandle: true,
      subscriptionType: true,
    },
  },
} satisfies Prisma.SocialPostInclude;

type PublisherPostRecord = Prisma.SocialPostGetPayload<{
  include: typeof publisherInclude;
}>;

/** A post this worker holds under a lease. */
interface ClaimedPost {
  project: PublisherPostRecord["project"];
  id: string;
  projectId: string;
  workspaceId: string;
  provider: string;
  text: string;
  firstComment: string | null;
  marketingStrategyId: string | null;
  planning: Prisma.JsonValue;
  /** Raw `media` Json column; parsed strictly at publish time. */
  media: unknown;
  threadParts: PublisherPostRecord["threadParts"];
  publishedExternalId: string | null;
  quotedPostId: string | null;
  needsAttentionReason: string | null;
  scheduledAt: Date | null;
  lastAttemptAt?: Date | null;
  nextAttemptAt?: Date | null;
  attemptCount: number;
  leaseToken: string;
  recoveringLease?: boolean;
  schedulingCoworker?: {
    authContext: CoworkerAuthenticationContext | null;
    workspaceId: string;
  };
  socialConnection: PublisherPostRecord["socialConnection"];
}

type AttemptTrigger = "scheduler" | "publish_now";
type AttemptOutcome = "published" | "retried" | "failed" | "missed" | "skipped";

interface AttemptOptions {
  tikTokSettings?: TikTokPostSettings;
  trigger: AttemptTrigger;
  actorUserId?: string;
  execution?: PublishDueSocialPostsInput;
}

function isSocialPostProvider(value: string): value is SocialPostProvider {
  return value in SOCIAL_POST_TEXT_LIMITS;
}

function minutesLate(scheduledAt: Date, now: Date): number {
  return Math.floor((now.getTime() - scheduledAt.getTime()) / 60_000);
}

function leaseData(now: Date, leaseToken: string) {
  return {
    status: "PUBLISHING" as const,
    leaseToken,
    leaseExpiresAt: new Date(now.getTime() + LEASE_MS),
    lastAttemptAt: now,
  };
}

/** Every post write after the claim is fenced on the lease; a lost lease never overwrites another worker. */
async function settle(
  post: ClaimedPost,
  data: Prisma.SocialPostUncheckedUpdateManyInput,
  tx: Prisma.TransactionClient = prisma,
): Promise<boolean> {
  const result = await tx.socialPost.updateMany({
    where: { id: post.id, leaseToken: post.leaseToken },
    data: {
      ...data,
      nextAttemptAt: data.nextAttemptAt ?? null,
      leaseToken: null,
      leaseExpiresAt: null,
      revision: { increment: 1 },
    },
  });
  if (result.count === 0) {
    // The publish-now route awaits this; the cron runs it as background work.
    recordCoreWarning(
      {
        operation: SOCIAL_POST_PUBLISH_OPERATION,
        socialPost: { id: post.id, status: data.status },
      },
      {
        message: "Left a Social post untouched after losing its publish lease",
        why: "Another worker took over the post's publish lease first",
        fix: "Nothing to do: the worker that holds the lease settles the post.",
      },
    );
    return false;
  }
  if (
    (data.status === "FAILED" || data.status === "MISSED") &&
    !post.publishedExternalId
  ) {
    await flagSocialPostQuotes(post.id, QUOTED_POST_FAILED, tx);
  }
  if (data.status === "PUBLISHED" && tx === prisma) {
    await recordSocialStudioAdEvents({
      projectId: post.projectId,
      workspaceId: post.workspaceId,
      postId: post.id,
      type: "posted",
      media: parseSocialPostMedia(post.media, post.id),
      threadParts: post.threadParts.map((part) => ({
        media: parseSocialPostMedia(part.media, part.id),
      })),
    });
  }
  return true;
}

/** Serialize retry scheduling with close, just like a manual schedule. */
async function settleRetry(
  post: ClaimedPost,
  data: Prisma.SocialPostUncheckedUpdateManyInput,
): Promise<AttemptOutcome> {
  return serializableTransaction(async (tx) => {
    try {
      await requireLockedOpenProject(tx, post, {
        closedMessage: PROJECT_CLOSED_ERROR,
      });
    } catch (error) {
      if (!(error instanceof HTTPException) || error.status !== 409)
        throw error;
      const settled = await settle(
        post,
        {
          status: "FAILED",
          lastError: PROJECT_CLOSED_ERROR,
          ...(data.attemptCount !== undefined
            ? { attemptCount: data.attemptCount }
            : {}),
        },
        tx,
      );
      return settled ? "failed" : "skipped";
    }
    const settled = await settle(post, data, tx);
    return settled ? "retried" : "skipped";
  }, "Project changed while retrying a Social post");
}

async function nextAttemptNumber(postId: string): Promise<number> {
  const { _max } = await prisma.socialPostPublishAttempt.aggregate({
    where: { socialPostId: postId },
    _max: { attempt: true },
  });
  return (_max.attempt ?? 0) + 1;
}

/** The attempt's summary keeps the title it uploaded, so an edit cannot hide the video. */
const UPLOADED_AS = "Upload unconfirmed, uploaded as ";

interface UnconfirmedUpload {
  since: Date;
  /** Null on attempts recorded before the title was kept. */
  title: string | null;
}

function uploadedTitle(summary: string | null): string | null {
  if (!summary?.startsWith(UPLOADED_AS)) return null;
  try {
    const title: unknown = JSON.parse(summary.slice(UPLOADED_AS.length));
    return typeof title === "string" ? title : null;
  } catch {
    return null;
  }
}

/** This post's last unconfirmed YouTube upload, if it had one. */
async function unconfirmedUpload(
  postId: string,
): Promise<UnconfirmedUpload | null> {
  const unconfirmed = await prisma.socialPostPublishAttempt.findFirst({
    where: { socialPostId: postId, errorKind: UPLOAD_UNCONFIRMED_KIND },
    orderBy: { attempt: "desc" },
    select: { startedAt: true, providerOutcome: true },
  });
  return unconfirmed
    ? {
        since: unconfirmed.startedAt,
        title: uploadedTitle(unconfirmed.providerOutcome),
      }
    : null;
}

/** The late post's earlier upload is not on the channel: missed, not uploaded again. */
class UploadCheckMissedError extends Error {}

async function recordSkippedAttempt(
  post: ClaimedPost,
  options: AttemptOptions,
  outcome:
    | "missed"
    | "connection_inactive"
    | "authorization_revoked"
    | "project_closed",
  now: Date,
): Promise<void> {
  await prisma.socialPostPublishAttempt.create({
    data: {
      socialPostId: post.id,
      attempt: await nextAttemptNumber(post.id),
      trigger: options.trigger,
      actorUserId: options.actorUserId ?? null,
      toolSlug: null,
      finishedAt: now,
      outcome,
    },
    select: { id: true },
  });
}

async function checkProjectPublishingAccess(
  post: ClaimedPost,
  options: AttemptOptions,
  attemptId?: string,
): Promise<AttemptOutcome | null> {
  try {
    const project = await requireScopedProject(post, {
      requireOpen: true,
      closedMessage: PROJECT_CLOSED_ERROR,
    });
    // The last check before the provider: whatever claimed this post, a test
    // copy's post stays here (ADR 0073).
    if (project.testCopyOfProjectId) throw conflict(TEST_COPY_NEVER_PUBLISHES);
    return null;
  } catch (error) {
    if (
      !(error instanceof HTTPException) ||
      ![404, 409].includes(error.status)
    ) {
      throw error;
    }
    if (attemptId) {
      await prisma.socialPostPublishAttempt.update({
        where: { id: attemptId },
        data: { finishedAt: new Date(), outcome: "project_closed" },
      });
    } else {
      await recordSkippedAttempt(post, options, "project_closed", new Date());
    }
    const settled = await settle(post, {
      status: "FAILED",
      lastError:
        error.message === TEST_COPY_NEVER_PUBLISHES
          ? TEST_COPY_NEVER_PUBLISHES
          : PROJECT_CLOSED_ERROR,
    });
    return settled ? "failed" : "skipped";
  }
}

async function settleAuthorizationRevoked(
  post: ClaimedPost,
  options: AttemptOptions,
  now: Date,
  attemptId?: string,
): Promise<AttemptOutcome> {
  if (attemptId) {
    await prisma.socialPostPublishAttempt.update({
      where: { id: attemptId },
      data: {
        finishedAt: now,
        outcome: "authorization_revoked",
        errorKind: null,
        providerOutcome: null,
        externalId: null,
      },
    });
  } else {
    await recordSkippedAttempt(post, options, "authorization_revoked", now);
  }
  const settled = await settle(post, {
    status: "FAILED",
    lastError: AUTHORIZATION_REVOKED_ERROR,
  });
  return settled ? "failed" : "skipped";
}

async function checkSchedulingCoworkerAccess(
  post: ClaimedPost,
  options: AttemptOptions,
  attemptId?: string,
): Promise<AttemptOutcome | null> {
  if (!post.schedulingCoworker) return null;
  const { authContext, workspaceId } = post.schedulingCoworker;
  if (!authContext) {
    return settleAuthorizationRevoked(post, options, new Date(), attemptId);
  }
  try {
    await requireSocialPostPublishingAccess(authContext, workspaceId);
    return null;
  } catch (error) {
    if (!(error instanceof HTTPException) || ![403, 404].includes(error.status))
      throw error;
    return settleAuthorizationRevoked(post, options, new Date(), attemptId);
  }
}

class PublishLeaseLostError extends Error {}

class ThreadPartPublishError extends Error {
  readonly classification;

  constructor(position: number, error: unknown) {
    const classified = classifyPublishError(error, "x");
    const summary = `Thread part ${position} failed: ${classified.summary}`;
    super(summary, { cause: error });
    this.classification = {
      ...classified,
      transient: classified.kind === "unknown" ? false : classified.transient,
      summary,
    };
  }
}

function requireValidPublishMedia(
  post:
    | Pick<
        ClaimedPost,
        "id" | "media" | "planning" | "marketingStrategyId" | "provider"
      >
    | PublisherPostRecord["threadParts"][number],
  provider: SocialPostProvider,
): SocialPostMediaRef[] {
  const media = requireSocialPostMedia(post.media, post.id);
  if ("planning" in post) {
    const problem = cmoPostMediaProblem(post, media);
    if (problem) throw new SocialPostMediaError("media_missing", problem);
  }
  const requirement = socialPostMediaRequirementMessage(provider);
  if (requirement && !socialPostMeetsMediaRequirement(provider, media)) {
    throw new SocialPostMediaError("media_missing", requirement);
  }
  if (!validateSocialPostMedia(provider, media).ok) {
    throw new SocialPostMediaError(
      "media_type_mismatch",
      `The attached media no longer matches ${socialPostProviderLabel(provider)} publishing rules`,
    );
  }
  return media;
}

/** The parent row fences both its own progress and the child write in one transaction. */
async function writeThreadProgress(
  post: ClaimedPost,
  data: Prisma.SocialPostUncheckedUpdateManyInput,
  part?: { id: string; data: Prisma.SocialPostThreadPartUpdateInput },
): Promise<void> {
  await prisma.$transaction(async (tx) => {
    const owned = await tx.socialPost.updateMany({
      where: {
        id: post.id,
        leaseToken: post.leaseToken,
        leaseExpiresAt: { gt: new Date() },
      },
      data,
    });
    if (owned.count === 0) throw new PublishLeaseLostError();
    if (part) {
      await tx.socialPostThreadPart.update({
        where: { id: part.id },
        data: part.data,
      });
    }
  });
}

async function publishThread(
  post: ClaimedPost,
  context: SocialPostPublishContext,
): Promise<{
  published: SocialPostPublishResult;
  publishedAt: Date | null;
  lastExternalId: string;
}> {
  let published: SocialPostPublishResult | null = null;
  let headPublishedAt: Date | null = null;
  let previousId: string | undefined;
  for (let position = 1; position <= post.threadParts.length + 1; position++) {
    context.signal?.throwIfAborted();
    // Read durable ids before every call, including recovery after a worker crash.
    const current = await prisma.socialPost.findFirst({
      where: {
        id: post.id,
        leaseToken: post.leaseToken,
        leaseExpiresAt: { gt: new Date() },
      },
      include: { threadParts: { orderBy: { position: "asc" } } },
    });
    if (!current) throw new PublishLeaseLostError();
    const part = position === 1 ? null : current.threadParts[position - 2];
    const existingId = part ? part.externalPostId : current.publishedExternalId;
    if (existingId) {
      if (position === 1) {
        headPublishedAt = current.publishedAt;
        published = {
          externalId: existingId,
          publishedUrl: current.publishedUrl,
        };
      }
      previousId = existingId;
      continue;
    }

    let result: SocialPostPublishResult;
    let unconfirmed = current.publishingThreadPartPosition != null;
    try {
      if (unconfirmed) throw new ComposioPublishOutcomeUnknownError("X");
      const media = requireValidPublishMedia(part ?? current, "x");
      const owned = await prisma.socialPost.updateMany({
        where: {
          id: post.id,
          leaseToken: post.leaseToken,
          leaseExpiresAt: { gt: new Date() },
          publishingThreadPartPosition: null,
        },
        data: { publishingThreadPartPosition: position },
      });
      if (owned.count === 0) throw new PublishLeaseLostError();
      unconfirmed = true;
      result = await publishSocialPostToProvider({
        ...context,
        text: part?.text ?? current.text,
        media,
        ...(previousId
          ? { replyToExternalId: previousId, quoteExternalId: undefined }
          : {}),
      });
      // The next part replies to this id, so a post without one is unconfirmed.
      if (!result.externalId) throw new ComposioPublishOutcomeUnknownError("X");
    } catch (error) {
      if (error instanceof PublishLeaseLostError) throw error;
      const failure = new ThreadPartPublishError(position, error);
      await writeThreadProgress(
        post,
        {
          publishingThreadPartPosition:
            unconfirmed && failure.classification.kind === "unknown"
              ? position
              : null,
        },
        part ? { id: part.id, data: { error: failure.message } } : undefined,
      );
      throw failure;
    }

    const publishedAt = new Date();
    try {
      await writeThreadProgress(
        post,
        {
          publishingThreadPartPosition: null,
          ...(position === 1
            ? {
                publishedExternalId: result.externalId,
                publishedAt,
                publishedUrl: result.publishedUrl,
              }
            : {}),
        },
        part
          ? {
              id: part.id,
              data: {
                externalPostId: result.externalId,
                publishedAt,
                error: null,
              },
            }
          : undefined,
      );
    } catch (error) {
      if (error instanceof PublishLeaseLostError) throw error;
      // X may have succeeded before storage failed. Keep the in-flight marker.
      throw new ThreadPartPublishError(
        position,
        new ComposioPublishOutcomeUnknownError("X"),
      );
    }
    if (position === 1) {
      published = result;
      post.publishedExternalId = result.externalId;
      headPublishedAt = publishedAt;
    }
    previousId = result.externalId;
  }
  if (!published || !previousId) throw new PublishLeaseLostError();
  return {
    published,
    publishedAt: headPublishedAt,
    lastExternalId: previousId,
  };
}

async function attemptPublish(
  post: ClaimedPost,
  options: AttemptOptions,
): Promise<AttemptOutcome> {
  if (!isSocialPostProvider(post.provider)) {
    const settled = await settle(post, {
      status: "FAILED",
      lastError: `Unsupported social provider: ${post.provider}`,
    });
    return settled ? "failed" : "skipped";
  }
  const provider = post.provider;
  const now = new Date();

  if (post.recoveringLease) {
    const previous = await prisma.socialPostPublishAttempt.findFirst({
      where: {
        socialPostId: post.id,
        // A waiting quote is claimed many times; an attempt settled before this lease is history.
        ...(post.quotedPostId && post.lastAttemptAt
          ? {
              OR: [
                { finishedAt: null },
                { finishedAt: { gte: post.lastAttemptAt } },
              ],
            }
          : {}),
      },
      orderBy: { attempt: "desc" },
      select: {
        outcome: true,
        externalId: true,
        finishedAt: true,
        providerOutcome: true,
      },
    });
    if (previous?.finishedAt) {
      switch (previous.outcome) {
        case "succeeded": {
          // Thread ids are already durable; finish the loop and its last-part comment.
          if (post.threadParts.length > 0) break;
          // The platform confirmed the post; a missing id only drops the link.
          const settled = await settle(post, {
            status: "PUBLISHED",
            publishedAt: previous.finishedAt,
            publishedExternalId: previous.externalId,
            ...(post.firstComment?.trim() && {
              firstCommentStatus: !previous.externalId
                ? "manual"
                : post.socialConnection &&
                    !getZernioAccountId(
                      post.socialConnection.composioConnectedAccountId,
                    )
                  ? "failed"
                  : "unknown",
            }),
            publishedUrl: previous.externalId
              ? socialPostPublishedUrl(
                  provider,
                  post.socialConnection?.externalHandle ?? null,
                  previous.externalId,
                )
              : null,
            lastError: null,
            attemptCount: post.attemptCount + 1,
          });
          return settled ? "published" : "skipped";
        }
        case "failed_transient": {
          const backoff = RETRY_BACKOFF_MS[post.attemptCount];
          if (backoff === undefined) break;
          return settleRetry(post, {
            status: "SCHEDULED",
            nextAttemptAt: new Date(previous.finishedAt.getTime() + backoff),
            attemptCount: post.attemptCount + 1,
            lastError:
              previous.providerOutcome ?? "Publishing failed temporarily",
          });
        }
        case "failed_permanent": {
          const settled = await settle(post, {
            status: "FAILED",
            lastError: previous.providerOutcome ?? "Publishing failed",
            attemptCount: post.attemptCount + 1,
          });
          return settled ? "failed" : "skipped";
        }
        case "missed": {
          if (!post.scheduledAt) break;
          const settled = await settle(post, {
            status: "MISSED",
            lastError: `Missed: found ${minutesLate(post.scheduledAt, previous.finishedAt)} minutes after the planned time`,
          });
          return settled ? "missed" : "skipped";
        }
        case "connection_inactive": {
          const settled = await settle(post, {
            status: "FAILED",
            lastError: CONNECTION_INACTIVE_ERROR,
          });
          return settled ? "failed" : "skipped";
        }
        case "authorization_revoked": {
          const settled = await settle(post, {
            status: "FAILED",
            lastError: AUTHORIZATION_REVOKED_ERROR,
          });
          return settled ? "failed" : "skipped";
        }
        case "project_closed": {
          const settled = await settle(post, {
            status: "FAILED",
            lastError: PROJECT_CLOSED_ERROR,
          });
          return settled ? "failed" : "skipped";
        }
      }
    }
    if (
      (previous || !post.quotedPostId) &&
      (post.threadParts.length === 0 ||
        (previous?.finishedAt && previous.outcome !== "succeeded"))
    ) {
      const settled = await settle(post, {
        status: "FAILED",
        lastError: `The previous publishing attempt could not be confirmed. Check ${socialPostProviderLabel(provider)} before retrying to avoid a duplicate post.`,
      });
      return settled ? "failed" : "skipped";
    }
  }

  const projectOutcome = await checkProjectPublishingAccess(post, options);
  if (projectOutcome) return projectOutcome;

  if (post.planning && !post.publishedExternalId) {
    const problem = cmoPostMediaProblem(
      post,
      parseSocialPostMedia(post.media, post.id),
    );
    if (problem) {
      // Keep the intended slot. Production can finish a draft and move an overdue slot.
      await settle(post, {
        status: "DRAFT",
        scheduledByUserId: null,
        scheduledByCoworkerId: null,
        attemptCount: 0,
        lastError: CMO_MEDIA_HOLD_PREFIX + problem,
      });
      return "skipped";
    }
    // Scheduled before Alexa held it: a draft until she approves it.
    if (heldForHumanReview(post.planning)) {
      await settle(post, {
        status: "DRAFT",
        scheduledByUserId: null,
        scheduledByCoworkerId: null,
        attemptCount: 0,
      });
      return "skipped";
    }
  }

  const disabledProvider = [provider, post.socialConnection?.provider].find(
    (value): value is SocialPostProvider =>
      value !== undefined &&
      isSocialPostProvider(value) &&
      socialProviderUnavailableMessage(
        value,
        socialProviderWorkspaceForProject(post.project),
      ) !== null,
  );
  // Our own TikTok app's connections publish only where it is allowed.
  const ownTikTokApp =
    provider === "tiktok" &&
    !!post.socialConnection &&
    !getZernioAccountId(post.socialConnection.composioConnectedAccountId) &&
    !isEvalSocialAccount(post.socialConnection.composioConnectedAccountId);
  let closedMessage = disabledProvider
    ? socialProviderUnavailableMessage(
        disabledProvider,
        socialProviderWorkspaceForProject(post.project),
      )
    : null;
  if (!closedMessage && ownTikTokApp) {
    try {
      requireOwnTikTokAppAllowed(post.project);
    } catch (error) {
      if (!(error instanceof HTTPException)) throw error;
      closedMessage = error.message;
    }
  }
  if (closedMessage) {
    const message = closedMessage;
    await prisma.socialPostPublishAttempt.create({
      data: {
        socialPostId: post.id,
        attempt: await nextAttemptNumber(post.id),
        trigger: options.trigger,
        actorUserId: options.actorUserId ?? null,
        finishedAt: now,
        outcome: "failed_permanent",
        errorKind: `provider_coming_soon:${disabledProvider ?? provider}`,
        providerOutcome: message,
      },
      select: { id: true },
    });
    const settled = await settle(post, {
      status: "FAILED",
      lastError: message,
    });
    return settled ? "failed" : "skipped";
  }

  const quoted =
    post.quotedPostId && !post.publishedExternalId
      ? await prisma.socialPost.findFirst({
          where: {
            id: post.quotedPostId,
            projectId: post.projectId,
            workspaceId: post.workspaceId,
            provider: "x",
          },
          select: {
            status: true,
            publishedExternalId: true,
            publishedAt: true,
          },
        })
      : null;
  const quote = socialPostQuotePublishDecision(post, quoted, now);
  if (quote.kind === "blocked") {
    const settled = await settle(post, {
      status: "FAILED",
      needsAttentionReason: quote.reason,
      lastError: quote.reason,
    });
    return settled ? "failed" : "skipped";
  }
  if (quote.kind === "defer") {
    return settleRetry(post, {
      status: "SCHEDULED",
      nextAttemptAt: quote.retryAt,
    });
  }
  // Dependency checks never spend the provider's retry window.
  const firstQuoteAttempt =
    post.quotedPostId && post.attemptCount > 0
      ? await prisma.socialPostPublishAttempt.findFirst({
          where: { socialPostId: post.id },
          orderBy: { attempt: "desc" },
          skip: post.attemptCount - 1,
          select: { startedAt: true },
        })
      : null;
  const retryWindowStart = post.quotedPostId
    ? (firstQuoteAttempt?.startedAt ?? now)
    : (post.scheduledAt ?? now);

  if (
    post.attemptCount > 0 &&
    post.scheduledAt &&
    now.getTime() > retryWindowStart.getTime() + RETRY_WINDOW_MS
  ) {
    const settled = await settle(post, {
      status: "FAILED",
      lastError:
        "The publishing retry window expired. Reschedule or publish the post manually.",
    });
    return settled ? "failed" : "skipped";
  }

  const quoteWasDelayed = Boolean(
    post.quotedPostId &&
      (post.nextAttemptAt ||
        (quoted?.publishedAt &&
          post.scheduledAt &&
          quoted.publishedAt > post.scheduledAt)),
  );
  const unconfirmed =
    provider === "youtube" ? await unconfirmedUpload(post.id) : null;
  const tooLate = Boolean(
    post.attemptCount === 0 &&
      !post.publishedExternalId &&
      !quoteWasDelayed &&
      post.scheduledAt &&
      now.getTime() - post.scheduledAt.getTime() > MISSED_AFTER_MS,
  );
  // A late post whose earlier upload may be live is looked up first: the
  // attempt below marks it published, or missed without uploading again.
  if (tooLate && !unconfirmed && post.scheduledAt) {
    await recordSkippedAttempt(post, options, "missed", now);
    const settled = await settle(post, {
      status: "MISSED",
      lastError: `Missed: found ${minutesLate(post.scheduledAt, now)} minutes after the planned time`,
    });
    return settled ? "missed" : "skipped";
  }

  const accessOutcome = await checkSchedulingCoworkerAccess(post, options);
  if (accessOutcome) return accessOutcome;

  const connection = post.socialConnection;
  if (
    options.trigger === "scheduler" &&
    connection &&
    AWAITING_RECONNECT_CONNECTION_STATUSES.some(
      (status) => status === connection.status,
    ) &&
    !post.publishedExternalId
  ) {
    // A claim that raced the account's sign-out: the post waits like the
    // others on it and spends no attempt.
    return settleRetry(post, {
      status: "SCHEDULED",
      attemptCount: 0,
      lastError: CONNECTION_INACTIVE_ERROR,
    });
  }
  if (!connection || connection.status !== "active") {
    await recordSkippedAttempt(post, options, "connection_inactive", now);
    const settled = await settle(post, {
      status: "FAILED",
      lastError: CONNECTION_INACTIVE_ERROR,
    });
    return settled ? "failed" : "skipped";
  }

  const zernio = Boolean(
    getZernioAccountId(connection.composioConnectedAccountId),
  );
  const toolSlug =
    zernio && provider === "tiktok"
      ? ZERNIO_TIKTOK_CREATE_POST
      : zernio && provider === "linkedin"
        ? ZERNIO_LINKEDIN_CREATE_POST
        : SOCIAL_POST_ATTEMPT_TOOL_SLUGS[provider];
  const attempt = await prisma.socialPostPublishAttempt.create({
    data: {
      socialPostId: post.id,
      attempt: await nextAttemptNumber(post.id),
      trigger: options.trigger,
      actorUserId: options.actorUserId ?? null,
      toolSlug,
    },
    select: { id: true },
  });
  const attemptCount = post.attemptCount + 1;

  const deadlineMs = Math.min(
    Date.now() + PUBLISH_BUDGET_MS,
    options.execution
      ? options.execution.deadlineMs - SETTLEMENT_RESERVE_MS
      : Infinity,
  );
  const timeoutSignal = AbortSignal.timeout(
    Math.max(1, deadlineMs - Date.now()),
  );
  const signal = options.execution
    ? AbortSignal.any([options.execution.abortSignal, timeoutSignal])
    : timeoutSignal;
  let published: SocialPostPublishResult;
  let lastExternalId: string | undefined;
  let threadPublishedAt: Date | null = null;
  let media: SocialPostMediaRef[] = [];
  let subscriptionType = connection.subscriptionType;
  try {
    if (Date.now() >= deadlineMs)
      throw new DOMException("Publish deadline exceeded", "TimeoutError");
    signal.throwIfAborted();
    if (
      !(provider === "x" && post.publishedExternalId && post.threadParts.length)
    )
      media = requireValidPublishMedia(post, provider);
    if (provider === "x") {
      subscriptionType = await resolveXSubscriptionType(
        { ...connection, provider, projectId: post.projectId },
        { signal, throwIfGone: true },
      );
      const limit = socialPostTextLimit(provider, subscriptionType);
      const account = connection.externalHandle
        ? `@${connection.externalHandle.replace(/^@/, "")}`
        : "this account";
      // Parts already on X are not re-checked; a resumed thread only needs the rest to fit.
      const unpublished: [string, string][] = [
        ...(post.publishedExternalId
          ? []
          : [["This post", post.text] as [string, string]]),
        ...post.threadParts
          .filter((part) => !part.externalPostId)
          .map((part): [string, string] => [
            `Thread part ${part.position}`,
            part.text,
          ]),
        ["The first comment", post.firstComment ?? ""],
      ];
      for (const [subject, text] of unpublished) {
        const length = socialPostTextLength(provider, text);
        if (length > limit) {
          throw new SocialPostTextLimitError(
            `${subject} is ${length.toLocaleString("en-US")} characters, but ${account} can now post at most ${limit.toLocaleString("en-US")} characters on X${limit === 280 ? " (no X Premium)" : ""}. Shorten it${limit === 280 ? " or renew Premium" : ""}, then retry.`,
          );
        }
      }
    }
    const accessOutcome = await checkSchedulingCoworkerAccess(
      post,
      options,
      attempt.id,
    );
    if (accessOutcome) return accessOutcome;
    const projectOutcome = await checkProjectPublishingAccess(
      post,
      options,
      attempt.id,
    );
    if (projectOutcome) return projectOutcome;
    const studioVideo = await studioVideoOfMedia(post.projectId, media);
    const context: SocialPostPublishContext = {
      // Zernio's idempotency key, and the first comment it posts itself.
      ...(zernio && { postId: post.id }),
      // A CMO post needs a separate comment receipt. A bundled post only confirms the parent.
      ...(zernio && !post.marketingStrategyId && post.firstComment
        ? { firstComment: post.firstComment }
        : {}),
      provider,
      connectedAccountId: connection.composioConnectedAccountId,
      executorUserId: connectionExecutorUserId({
        projectId: post.projectId,
        executorProjectId: connection.executorProjectId,
      }),
      externalAccountId: connection.externalAccountId,
      externalHandle: connection.externalHandle,
      text: post.text,
      tikTokSettings: options.tikTokSettings,
      ...(quote.externalId ? { quoteExternalId: quote.externalId } : {}),
      ...(studioVideo.talking ? { aiGenerated: true } : {}),
      ...(studioVideo.reel ? { reel: true } : {}),
      media,
      signal,
    };
    if (post.threadParts.length > 0) {
      if (provider !== "x")
        throw badRequest("Thread parts are only supported for X accounts");
      ({
        published,
        publishedAt: threadPublishedAt,
        lastExternalId,
      } = await publishThread(post, context));
    } else {
      // One quota unit settles a lost upload response before uploading again.
      const found = unconfirmed
        ? await findYouTubeUpload(
            context,
            unconfirmed.since,
            unconfirmed.title ?? youTubeUploadTitle(post.text),
          )
        : null;
      if (!found && tooLate) throw new UploadCheckMissedError();
      published = found ?? (await publishSocialPostToProvider(context));
    }
  } catch (error) {
    if (error instanceof PublishLeaseLostError) return "skipped";
    if (error instanceof UploadCheckMissedError && post.scheduledAt) {
      const finishedAt = new Date();
      await prisma.socialPostPublishAttempt.update({
        where: { id: attempt.id },
        data: { finishedAt, outcome: "missed" },
      });
      const settled = await settle(post, {
        status: "MISSED",
        lastError: `Missed: found ${minutesLate(post.scheduledAt, finishedAt)} minutes after the planned time`,
      });
      return settled ? "missed" : "skipped";
    }
    const finishedAt = new Date();
    const classified =
      error instanceof ThreadPartPublishError
        ? error.classification
        : classifyPublishError(error, provider);
    const backoff = RETRY_BACKOFF_MS[post.attemptCount];
    const retryAt =
      backoff === undefined ? null : new Date(finishedAt.getTime() + backoff);
    const retrying =
      classified.transient &&
      attemptCount < MAX_ATTEMPTS &&
      retryAt !== null &&
      post.scheduledAt !== null &&
      retryAt.getTime() <= retryWindowStart.getTime() + RETRY_WINDOW_MS;
    const providerError =
      error instanceof ThreadPartPublishError ? error.cause : error;
    // A thread that stopped partway keeps the usual path: moving it could
    // post its first part again.
    const paused =
      classified.kind === PLATFORM_PAUSED && post.threadParts.length === 0;
    const reauthorize = shouldRequestReauthorization(providerError, classified);
    // The account is gone or its sign-in no longer works: nothing of this
    // post went out, so it waits for the owner to reconnect instead of
    // failing. A thread whose head is already out keeps the usual path.
    const awaitingReconnect = reauthorize && !post.publishedExternalId;
    const awaitingQuota =
      classified.kind === DAILY_QUOTA_KIND && post.threadParts.length === 0;
    // YouTube may have the video though its answer was lost: the post is
    // looked up before one more upload, never uploaded again blind.
    const checkingUpload =
      provider === "youtube" &&
      providerError instanceof ComposioPublishOutcomeUnknownError &&
      !unconfirmed;
    // The provider's error can quote the post, so content-free metadata only.
    recordCoreWarning(
      {
        operation: SOCIAL_POST_PUBLISH_OPERATION,
        socialPost: { id: post.id, attempt: attemptCount, provider },
      },
      {
        message: "A Social post publish attempt failed",
        why: awaitingQuota
          ? "The provider answered that our daily upload quota is used up"
          : checkingUpload
            ? "The upload's result never came back"
            : retrying
              ? "The provider call failed with a transient error"
              : awaitingReconnect
                ? "The provider answered that the connected account is gone or its sign-in no longer works"
                : "The provider call failed and the post will not be retried",
        fix: awaitingQuota
          ? "Nothing to do for one day: the post waits for the quota reset at midnight Pacific. If it repeats daily, raise the Google project's YouTube upload quota."
          : checkingUpload
            ? "Nothing to do: the next attempt looks the video up on the channel first, and uploads once more only if it is not there."
            : retrying
              ? "Nothing to do: the publisher retries the post."
              : awaitingReconnect
                ? "Nothing to do: the connection is flagged for reconnect and its posts wait until the owner reconnects it."
                : "The post is marked failed with the reason on its publish attempt; the user can reschedule it.",
      },
      {
        failure: messageSafeErrorFields(providerError),
        publishFailure: { kind: classified.kind, retrying },
      },
    );
    await prisma.socialPostPublishAttempt.update({
      where: { id: attempt.id },
      data: {
        finishedAt,
        outcome:
          retrying ||
          paused ||
          awaitingReconnect ||
          awaitingQuota ||
          checkingUpload
            ? "failed_transient"
            : "failed_permanent",
        errorKind: checkingUpload ? UPLOAD_UNCONFIRMED_KIND : classified.kind,
        providerOutcome: checkingUpload
          ? `${UPLOADED_AS}${JSON.stringify(youTubeUploadTitle(post.text))}`
          : classified.summary,
        externalId: null,
      },
    });
    let flagged = true;
    if (reauthorize) {
      try {
        await prisma.projectSocialConnection.updateMany({
          where: { id: connection.id, status: "active" },
          data: { status: "reauthorization_required" },
        });
      } catch (flagError) {
        flagged = false;
        recordCoreWarning(
          {
            operation: SOCIAL_POST_PUBLISH_OPERATION,
            socialPost: { id: post.id },
            socialConnection: { id: connection.id },
          },
          {
            message: "Could not flag a Social connection for reconnect",
            why: "The database update failed",
            fix: "The post still failed; the next publish to this connection flags it again. If this repeats, read the database error under cause.",
            cause: flagError,
          },
        );
      }
    }
    if (paused) return holdPausedPost(post, provider, finishedAt, classified);
    if (awaitingQuota) return holdForDailyQuota(post, finishedAt, classified);
    // Unflagged, the publisher would claim the waiting post again at once.
    if (awaitingReconnect && flagged) {
      return settleRetry(post, {
        status: "SCHEDULED",
        attemptCount: 0,
        lastError: connectionGoneSummary(provider),
      });
    }
    if (checkingUpload) {
      return settleRetry(post, {
        status: "SCHEDULED",
        scheduledAt: new Date(finishedAt.getTime() + UPLOAD_CHECK_DELAY_MS),
        nextAttemptAt: null,
        attemptCount: 0,
        lastError: UPLOAD_CHECK_HOLD,
      });
    }
    if (retrying) {
      return settleRetry(post, {
        status: "SCHEDULED",
        nextAttemptAt: retryAt,
        attemptCount,
        lastError: classified.summary,
      });
    }
    const settled = await settle(post, {
      status: "FAILED",
      lastError:
        classified.kind === CONNECTION_GONE_KIND
          ? CONNECTION_INACTIVE_ERROR
          : classified.summary,
      attemptCount,
    });
    if (!settled) return "skipped";
    return "failed";
  }

  const finishedAt = new Date();
  await prisma.socialPostPublishAttempt.update({
    where: { id: attempt.id },
    data: {
      finishedAt,
      outcome: "succeeded",
      errorKind: null,
      toolSlug: published.toolSlug ?? toolSlug,
      providerOutcome:
        published.providerOutcome ??
        (media.length > 0 ? `published, ${media.length} media` : "published"),
      externalId: published.externalId,
    },
  });
  const firstComment = post.firstComment?.trim() ?? "";
  const settled = await settle(post, {
    status: "PUBLISHED",
    ...(firstComment && {
      firstCommentStatus: published.firstCommentIncluded
        ? "sent"
        : published.externalId
          ? "unknown"
          : "manual",
    }),
    publishedAt: threadPublishedAt ?? finishedAt,
    publishedExternalId: published.externalId,
    publishedUrl: published.publishedUrl,
    lastError: null,
    needsAttentionReason: null,
    attemptCount,
  });
  if (
    settled &&
    firstComment &&
    published.externalId &&
    !published.firstCommentIncluded
  ) {
    await deliverFirstComment(
      post,
      provider,
      connection,
      lastExternalId ?? published.externalId,
      firstComment,
      subscriptionType,
      signal,
    );
  }
  return settled ? "published" : "skipped";
}

async function deliverFirstComment(
  post: Pick<ClaimedPost, "id" | "projectId">,
  provider: SocialPostProvider,
  connection: NonNullable<ClaimedPost["socialConnection"]>,
  externalId: string,
  text: string,
  subscriptionType: string | null,
  signal: AbortSignal,
) {
  let status: "sent" | "failed" | "unknown" | "manual";
  try {
    status = await publishSocialPostFirstComment({
      provider,
      subscriptionType,
      connectedAccountId: connection.composioConnectedAccountId,
      executorUserId: connectionExecutorUserId({
        projectId: post.projectId,
        executorProjectId: connection.executorProjectId,
      }),
      externalAccountId: connection.externalAccountId,
      externalId,
      text,
      signal,
    });
  } catch (commentError) {
    status =
      commentError instanceof ComposioPublishOutcomeUnknownError
        ? "unknown"
        : "failed";
    // The provider's error can quote the comment, so content-free metadata only.
    recordCoreWarning(
      {
        operation: SOCIAL_POST_PUBLISH_OPERATION,
        socialPost: { id: post.id, provider },
      },
      {
        message: "Published a Social post without its first comment",
        why: "The provider call for the first comment failed",
        fix: "The post is live; the user can add the comment by hand.",
      },
      { failure: messageSafeErrorFields(commentError) },
    );
  }
  await prisma.socialPost
    .updateMany({
      where: {
        id: post.id,
        status: "PUBLISHED",
        firstCommentStatus: "unknown",
      },
      data: { firstCommentStatus: status, revision: { increment: 1 } },
    })
    .catch((error) => {
      recordCoreWarning(
        {
          operation: SOCIAL_POST_PUBLISH_OPERATION,
          socialPost: { id: post.id, provider },
        },
        {
          message: "Could not record first comment delivery",
          why: "The post is live and its comment remains unconfirmed.",
          fix: "Check the live post before adding a comment.",
        },
        { failure: messageSafeErrorFields(error) },
      );
    });
}

export async function retryCmoFirstComment(input: {
  userId: string;
  projectId: string;
  postId: string;
  revision: number;
}) {
  const found = await findCusoOverviewForMember(input);
  if (!found) throw notFound("Cuso is not hired yet");
  if (!isOrganizationOwnerOrAdmin(found.memberRole))
    throw forbidden("Only an owner or admin can retry a public comment.");
  if (!(await isCmoSubscribed({ projectId: input.projectId })))
    throw conflict(CMO_PAUSED);
  const workspaceId = found.cuso.workspaceId;
  const { post, provider, connection, externalId, text } =
    await serializableTransaction(async (tx) => {
      const project = await requireLockedOpenProject(tx, {
        projectId: input.projectId,
        workspaceId,
      });
      if (project.testCopyOfProjectId)
        throw conflict(TEST_COPY_NEVER_PUBLISHES);
      const post = await tx.socialPost.findFirst({
        where: {
          id: input.postId,
          projectId: input.projectId,
          workspaceId,
          marketingStrategyId: { not: null },
          status: "PUBLISHED",
          firstCommentStatus: "failed",
          revision: input.revision,
        },
        include: publisherInclude,
      });
      if (!post)
        throw conflict(
          "This comment changed. Refresh the calendar before trying again.",
        );
      const provider = post.provider;
      const connection = post.socialConnection;
      const externalId = post.threadParts.length
        ? post.threadParts.at(-1)?.externalPostId
        : post.publishedExternalId;
      const text = post.firstComment?.trim();
      if (!externalId || !text || !isSocialPostProvider(provider))
        throw conflict("Open the live post to add this comment by hand.");
      if (
        !connection ||
        connection.status !== "active" ||
        connection.provider !== provider
      )
        throw conflict(
          "Reconnect the original account in Channels before retrying.",
        );
      requireSocialProviderEnabled(provider, post.project);
      if (
        (await isEvalWorkspaceNow(tx, workspaceId)) &&
        !isEvalSocialAccount(connection.composioConnectedAccountId)
      )
        throw conflict(EVAL_REAL_ACCOUNT_NEVER_PUBLISHES);
      const claimed = await tx.socialPost.updateMany({
        where: {
          id: post.id,
          status: "PUBLISHED",
          revision: input.revision,
          firstCommentStatus: "failed",
          socialConnectionId: connection.id,
        },
        data: { firstCommentStatus: "unknown", revision: { increment: 1 } },
      });
      if (!claimed.count)
        throw conflict("This comment is already being handled.");
      return { post, provider, connection, externalId, text };
    }, "The post changed during the retry.");
  await deliverFirstComment(
    post,
    provider,
    connection,
    externalId,
    text,
    connection.subscriptionType,
    AbortSignal.timeout(30_000),
  );
}

/**
 * A network paused our app's posting (X's monthly spend cap): our limit, not
 * the owner's. The post moves an hour on and starts its tries afresh, so it
 * goes out once posting works again; a day after its first try it fails in
 * our words. Each pause raises the `x_posting_paused` alert for us.
 */
async function holdPausedPost(
  post: ClaimedPost,
  provider: SocialPostProvider,
  finishedAt: Date,
  classified: PublishErrorClassification,
): Promise<AttemptOutcome> {
  const first = await prisma.socialPostPublishAttempt.findFirst({
    where: { socialPostId: post.id },
    orderBy: { attempt: "asc" },
    select: { startedAt: true },
  });
  const since = first?.startedAt ?? finishedAt;
  const holding = finishedAt.getTime() - since.getTime() < PAUSED_HOLD_MS;
  recordCoreError(
    {
      operation: SOCIAL_POST_PUBLISH_OPERATION,
      socialPost: { id: post.id, provider },
    },
    {
      message: `${socialPostProviderLabel(provider)} paused our posting`,
      why: "The network answered that our app's monthly spend cap is reached",
      fix: holding
        ? "Raise or reset the cap in the network's developer portal; held posts go out within the hour after."
        : "Raise or reset the cap; this post waited a day and failed, so the owner's Cuso writes it again or the owner reschedules it.",
    },
    { alert: `${provider}_posting_paused`, holding },
  );
  if (!holding) {
    const settled = await settle(post, {
      status: "FAILED",
      lastError: `${socialPostProviderLabel(provider)} paused our posting for a day, so this post didn't go out.`,
    });
    return settled ? "failed" : "skipped";
  }
  return settleRetry(post, {
    status: "SCHEDULED",
    scheduledAt: new Date(finishedAt.getTime() + PAUSED_RETRY_MS),
    attemptCount: 0,
    lastError: classified.summary,
  });
}

/**
 * YouTube's daily upload quota of our Google project is used up: the post
 * moves to just after the next reset (midnight Pacific, plus a jitter so held
 * posts don't all upload at once) and starts its tries afresh. Held past a
 * day since its first try, it is missed like any post found that late.
 */
async function holdForDailyQuota(
  post: ClaimedPost,
  finishedAt: Date,
  classified: PublishErrorClassification,
): Promise<AttemptOutcome> {
  const first = await prisma.socialPostPublishAttempt.findFirst({
    where: { socialPostId: post.id },
    orderBy: { attempt: "asc" },
    select: { startedAt: true },
  });
  const since = first?.startedAt ?? finishedAt;
  const resetAt =
    computeNextRun({
      cron: "0 0 * * *",
      timezone: YOUTUBE_QUOTA_TIME_ZONE,
      from: finishedAt,
    }) ?? new Date(finishedAt.getTime() + PAUSED_HOLD_MS);
  const retryAt = new Date(
    resetAt.getTime() + Math.floor(Math.random() * DAILY_QUOTA_JITTER_MS),
  );
  // Measured to the reset, not the jittered retry, with slack for tries that
  // straddled midnight: every held post gets one try after a reset.
  if (resetAt.getTime() - since.getTime() > DAILY_QUOTA_HOLD_MS) {
    const settled = await settle(post, {
      status: "MISSED",
      lastError:
        "Missed: YouTube's daily upload limit held it for more than a day",
    });
    return settled ? "missed" : "skipped";
  }
  return settleRetry(post, {
    status: "SCHEDULED",
    scheduledAt: retryAt,
    attemptCount: 0,
    lastError: classified.summary,
  });
}

/**
 * Due posts the publisher holds get the owner's reason in `lastError`, once:
 * a paused CMO plan, or an account that needs a new sign-in. The post's own
 * publish or miss replaces the reason later. The publish sync runs this
 * after publishing, with the paused Projects that run found.
 */
export async function markHeldSocialPosts(
  held: string[],
  now = new Date(),
): Promise<number> {
  const due = { status: "SCHEDULED" as const, scheduledAt: { lte: now } };
  const paused =
    held.length > 0
      ? await prisma.socialPost.updateMany({
          where: {
            ...due,
            projectId: { in: held },
            OR: [
              { lastError: null },
              { lastError: { not: CMO_PLAN_PAUSED_HOLD } },
            ],
          },
          data: { lastError: CMO_PLAN_PAUSED_HOLD },
        })
      : { count: 0 };
  const reconnect = await prisma.socialPost.updateMany({
    where: {
      ...due,
      ...(held.length > 0 && { projectId: { notIn: held } }),
      socialConnection: {
        is: { status: { in: AWAITING_RECONNECT_CONNECTION_STATUSES } },
      },
      OR: [
        { lastError: null },
        { lastError: { not: { contains: "reconnect" } } },
      ],
    },
    data: { lastError: CONNECTION_INACTIVE_ERROR },
  });
  return paused.count + reconnect.count;
}

type ClaimResult = { post: ClaimedPost } | "none" | "lost";

/**
 * The Cuso Projects among `where` whose posts wait: a Cuso paused without a
 * CMO plan publishes nothing, by schedule or by hand (ADR 0068). One gate per
 * Project; Projects without a live Cuso are not looked at. The scheduler asks
 * about Projects with a post due before the run ends: a held post stays
 * scheduled and spends no attempt; once he may work again it goes out, or,
 * found more than `MISSED_AFTER_MS` late, is missed for the person to publish
 * or reschedule.
 */
async function pausedCusoProjectIds(
  where: Prisma.ProjectWhereInput,
): Promise<string[]> {
  const projects = await prisma.project.findMany({
    where: {
      ...where,
      closingAt: null,
      closedAt: null,
      sokoBots: { some: LIVE_CUSO_WHERE },
    },
    select: { id: true },
  });
  const paused: string[] = [];
  for (const { id } of projects) {
    if (!(await isCmoSubscribed({ projectId: id }))) paused.push(id);
  }
  return paused;
}

/**
 * Optimistic claim of the earliest due post (or one whose lease expired): the
 * row must still carry the observed status and revision when the lease lands.
 *
 * Social scheduling is public. Expired publishing leases are always recovered
 * so a previously started attempt can be reconciled without publishing twice.
 */
async function claimDuePost(held: string[]): Promise<ClaimResult> {
  const now = new Date();
  const candidate = await prisma.socialPost.findFirst({
    where: {
      // An eval lane never publishes: not its stand-in accounts, and not a
      // real account someone connected inside a lane.
      workspaceId: { notIn: await evalWorkspaceIds() },
      NOT: {
        socialConnection: {
          is: {
            composioConnectedAccountId: {
              startsWith: EVAL_CONNECTED_ACCOUNT_PREFIX,
            },
          },
        },
      },
      OR: [
        {
          status: "SCHEDULED",
          // A test copy's due post is held, never sent (ADR 0073).
          project: {
            closingAt: null,
            closedAt: null,
            testCopyOfProjectId: null,
          },
          ...(held.length > 0 && { projectId: { notIn: held } }),
          // A post whose account waits for a new sign-in stays scheduled and
          // spends no attempt; the reconnect releases it.
          NOT: {
            socialConnection: {
              is: { status: { in: AWAITING_RECONNECT_CONNECTION_STATUSES } },
            },
          },
          scheduledAt: { lte: now },
          OR: [{ nextAttemptAt: null }, { nextAttemptAt: { lte: now } }],
        },
        { status: "PUBLISHING", leaseExpiresAt: { lt: now } },
      ],
    },
    include: publisherInclude,
    orderBy: [{ scheduledAt: "asc" }, { id: "asc" }],
  });
  if (!candidate) return "none";

  const leaseToken = randomUUID();
  const claimed = await prisma.socialPost.updateMany({
    where: {
      id: candidate.id,
      status: candidate.status,
      revision: candidate.revision,
      ...(candidate.status === "SCHEDULED"
        ? { project: { closingAt: null, closedAt: null } }
        : {}),
    },
    data: { ...leaseData(now, leaseToken), revision: { increment: 1 } },
  });
  if (claimed.count === 0) return "lost";
  return {
    post: {
      id: candidate.id,
      projectId: candidate.projectId,
      workspaceId: candidate.workspaceId,
      provider: candidate.provider,
      text: candidate.text,
      firstComment: candidate.firstComment,
      marketingStrategyId: candidate.marketingStrategyId,
      planning: candidate.planning,
      media: candidate.media,
      threadParts: candidate.threadParts,
      publishedExternalId: candidate.publishedExternalId,
      quotedPostId: candidate.quotedPostId,
      needsAttentionReason: candidate.needsAttentionReason,
      scheduledAt: candidate.scheduledAt,
      lastAttemptAt: candidate.lastAttemptAt,
      nextAttemptAt: candidate.nextAttemptAt,
      attemptCount: candidate.attemptCount,
      leaseToken,
      recoveringLease: candidate.status === "PUBLISHING",
      socialConnection: candidate.socialConnection,
      project: candidate.project,
      ...(candidate.scheduledByCoworker
        ? {
            schedulingCoworker: {
              workspaceId: candidate.workspaceId,
              authContext: candidate.scheduledByUserId
                ? {
                    actor: "coworker" as const,
                    coworkerId: candidate.scheduledByCoworker.id,
                    vendorId: candidate.scheduledByCoworker.vendorId,
                    context: {
                      userId: candidate.scheduledByUserId,
                      organizationId: candidate.workspace.organizationId,
                    },
                  }
                : null,
            },
          }
        : {}),
    },
  };
}

export async function publishDueSocialPosts(
  input: PublishDueSocialPostsInput,
): Promise<PublishDueSocialPostsResult> {
  const result: PublishDueSocialPostsResult = {
    claimed: 0,
    published: 0,
    retried: 0,
    failed: 0,
    missed: 0,
    skipped: 0,
  };
  const held = await pausedCusoProjectIds({
    socialPosts: {
      some: {
        status: "SCHEDULED",
        scheduledAt: { lte: new Date(input.deadlineMs) },
      },
    },
  });
  while (
    input.shouldContinue() &&
    !input.abortSignal.aborted &&
    Date.now() < input.deadlineMs - SETTLEMENT_RESERVE_MS
  ) {
    const claim = await claimDuePost(held);
    if (claim === "none") break;
    if (claim === "lost") {
      result.skipped += 1;
      continue;
    }
    result.claimed += 1;
    const outcome = await attemptPublish(claim.post, {
      trigger: "scheduler",
      execution: input,
    });
    result[outcome] += 1;
  }
  return { ...result, pausedProjectIds: held };
}

/**
 * Human "publish now": resets the retry state, takes the lease under the
 * observed revision, and attempts inline. The missed rule cannot trigger
 * because the planned time becomes now.
 */
export async function publishSocialPostNow(
  input: PublishSocialPostNowInput,
): Promise<SocialPostSummary> {
  // Before anything changes, so a refused post keeps its status.
  const paused = await pausedCusoProjectIds({
    id: input.projectId,
    workspaceId: input.workspaceId,
  });
  if (paused.length > 0) throw conflict(CMO_PAUSED);
  const { post, now, leaseToken, movedQuotes } = await serializableTransaction(
    async (tx) => {
      const project = await requireLockedOpenProject(tx, input, {
        closedMessage: PROJECT_CLOSED_ERROR,
      });
      if (project.testCopyOfProjectId) {
        throw conflict(TEST_COPY_NEVER_PUBLISHES);
      }
      const post = await tx.socialPost.findFirst({
        where: {
          id: input.postId,
          projectId: input.projectId,
          workspaceId: input.workspaceId,
        },
        include: publisherInclude,
      });
      if (!post) {
        throw notFound("Social post not found");
      }
      if (!PUBLISH_NOW_STATUSES.includes(post.status)) {
        throw conflict("This post cannot be published now");
      }
      if (post.revision !== input.revision) {
        throw conflict(REVISION_CONFLICT_MESSAGE);
      }
      requireNotHeldForReview(post);
      if (post.publishingThreadPartPosition != null) {
        throw conflict(
          `Thread part ${post.publishingThreadPartPosition} has an unconfirmed publishing result. Check X before retrying to avoid a duplicate post.`,
        );
      }
      // An eval lane publishes on its stand-in accounts only, never a real one.
      if (
        (await isEvalWorkspaceNow(tx, input.workspaceId)) &&
        !(
          post.socialConnection &&
          isEvalSocialAccount(post.socialConnection.composioConnectedAccountId)
        )
      ) {
        throw conflict(EVAL_REAL_ACCOUNT_NEVER_PUBLISHES);
      }
      requireSocialProviderEnabled(post.provider, post.project);
      if (post.socialConnection) {
        requireSocialProviderEnabled(
          post.socialConnection.provider,
          post.project,
        );
      }
      if (post.provider === "tiktok" && !input.tikTokSettings)
        throw badRequest(
          "Choose the TikTok audience and confirm the music usage before publishing",
        );
      if (post.status === "DRAFT") {
        if (!post.socialConnection) {
          throw badRequest("A social connection is required to publish a post");
        }
        if (post.socialConnection.status !== "active") {
          throw conflict("Social connection is not active");
        }
      }
      if (isSocialPostProvider(post.provider)) {
        const media = parseSocialPostMedia(post.media, post.id);
        requireCompleteCmoPostMedia(post, media);
        const mediaRequirement = socialPostMediaRequirementMessage(
          post.provider,
        );
        if (
          mediaRequirement &&
          !socialPostMeetsMediaRequirement(post.provider, media)
        ) {
          throw badRequest(mediaRequirement);
        }
      }

      if (!post.publishedExternalId) {
        await requireSocialPostQuote(
          {
            ...input,
            provider: post.provider,
            quotedPostId: post.quotedPostId,
            needsAttentionReason: post.needsAttentionReason,
            publishNow: true,
          },
          tx,
        );
      }
      const now = new Date();
      const movedQuotes = await moveSocialPostQuotes(
        post,
        { provider: post.provider, scheduledAt: now },
        tx,
      );
      const leaseToken = randomUUID();
      const claimed = await tx.socialPost.updateMany({
        where: { id: post.id, revision: input.revision },
        data: {
          ...leaseData(now, leaseToken),
          scheduledAt: now,
          scheduledByUserId: input.userId,
          scheduledByCoworkerId: null,
          attemptCount: 0,
          nextAttemptAt: null,
          lastError: null,
          needsAttentionReason: null,
          revision: { increment: 1 },
        },
      });
      if (claimed.count === 0) {
        throw conflict(REVISION_CONFLICT_MESSAGE);
      }
      return { post, now, leaseToken, movedQuotes };
    },
    "Project changed while publishing a Social post",
  );

  await attemptPublish(
    {
      id: post.id,
      projectId: post.projectId,
      workspaceId: post.workspaceId,
      provider: post.provider,
      text: post.text,
      firstComment: post.firstComment,
      marketingStrategyId: post.marketingStrategyId,
      planning: post.planning,
      media: post.media,
      threadParts: post.threadParts,
      publishedExternalId: post.publishedExternalId,
      quotedPostId: post.quotedPostId,
      needsAttentionReason: null,
      scheduledAt: now,
      attemptCount: 0,
      leaseToken,
      socialConnection: post.socialConnection,
      project: post.project,
    },
    {
      trigger: "publish_now",
      actorUserId: input.userId,
      tikTokSettings: input.tikTokSettings,
    },
  );
  return {
    ...(await getSocialPost({
      projectId: input.projectId,
      workspaceId: input.workspaceId,
      postId: input.postId,
    })),
    ...(movedQuotes.length > 0 ? { movedQuotes } : {}),
  };
}
