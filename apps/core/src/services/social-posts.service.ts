import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";
import type {
  Prisma,
  ProjectSocialConnection,
  SocialPostStatus,
} from "@sokosumi/database";
import { sharedTable } from "@sokosumi/database/sql-tables";
import {
  type CustomerSocialPostPlanning,
  customerSocialPostPlanningSchema,
  LINKEDIN_HOOK_RULE,
  type SocialPostPlanning,
  socialPostPlanningSchema,
} from "@sokosumi/soko-bot";
import {
  CORE_API_ERROR_KINDS,
  isSocialProviderEnabled,
  SOCIAL_POST_FIRST_COMMENT_MAX,
  SOCIAL_POST_MEDIA_RULES,
  SOCIAL_POST_MIN_SCHEDULE_LEAD_MS,
  SOCIAL_POST_TEXT_LIMITS,
  SOCIAL_POST_TEXT_REQUIRED,
  SOCIAL_POST_THREAD_MAX_PARTS,
  type SocialPostMediaRef,
  type SocialPostMediaValidationReason,
  type SocialPostProvider,
  socialPostAcceptedFormats,
  socialPostFirstCommentLimit,
  socialPostMediaKindForMime,
  socialPostMediaRequirementMessage,
  socialPostMeetsMediaRequirement,
  socialPostProviderLabel,
  socialPostTextLength,
  socialPostTextLimit,
  validateSocialPostMedia,
} from "@sokosumi/utils";
import {
  requireSocialProviderEnabled,
  socialProviderProjectSelect,
  socialProviderWorkspaceForProject,
} from "@/config/social-providers";
import {
  cleanCmoFormatChange,
  cmoFormatInvalidatesMedia,
  cmoPostMediaProblem,
  cmoPostMediaProgress,
  cmoSlideLimitProblem,
  commercialJobIdOf,
  heldHumanReview,
  placeholderText,
  planningMetaOf,
  postWritten,
  requireCompatibleCmoPostProvider,
  requireCompleteCmoPostMedia,
  requireNotHeldForReview,
  spokenChanged,
} from "@/helpers/cmo-post-plan";
import { requireWorkspaceDriveFileUrl } from "@/helpers/drive-file-ref";
import {
  badRequest,
  conflict,
  forbidden,
  internalServerError,
  notFound,
  unprocessableEntity,
} from "@/helpers/error";
import { isOrganizationOwnerOrAdmin } from "@/helpers/organization-role";
import {
  createPaginationMeta,
  parseCursorPagination,
} from "@/helpers/pagination";
import { requireWrittenRow } from "@/helpers/prisma";
import { jsonInput } from "@/helpers/prisma-json";
import {
  socialPostConnectionSelect,
  socialPostConnectionSummary,
} from "@/helpers/project-social-connection-summary";
import { parseSocialPostMedia } from "@/helpers/social-post-media";
import {
  type FlaggedQuoteAudit,
  flagSocialPostQuotes,
  isSocialPostWaitingForQuote,
  type MovedQuoteAudit,
  type MovedSocialPostQuote,
  mapSocialPostQuote,
  moveSocialPostQuotes,
  QUOTED_POST_CANCELLED,
  QUOTED_POST_FAILED,
  requireSocialPostQuote,
  socialPostQuotePublishDecision,
  socialPostQuoteSelect,
} from "@/helpers/social-post-quote";
import { summarizeSocialPostThread } from "@/helpers/social-post-thread";
import { organizationRoleInWorkspace } from "@/helpers/soko-bot-management";
import {
  readChannelReviews,
  requiresChannelReview,
} from "@/lib/cmo-channel-reviews";
import prisma from "@/lib/db/prisma";
import { serializableTransaction } from "@/lib/db/transaction";
import type { EmbedTexts } from "@/lib/embeddings";
import { findRepeats, similarities } from "@/lib/repeats";
import {
  postLinkTagger,
  socialPostFormattingError,
  stackedCaveatsProblem,
  trackedPostLinks,
} from "@/lib/social-post-writing";
import { evaluateWithJev } from "@/lib/soko-bot/jev";
import type { CursorPaginationMeta } from "@/schemas/pagination.schema";
import {
  type SocialPostStatistics,
  socialPostStatisticsSchema,
} from "@/schemas/social-post-statistics.schema";
import {
  cmoPostDestinationKey,
  loadBlockedCandidateMonthPosts,
} from "@/services/cmo-change-apply.service";
import {
  RECONNECT_SENSITIVE_POST_STATUSES,
  requireLockedOpenProject,
  requireScopedProject,
} from "@/services/project-social-connections.service";
import {
  scheduleLeadMs,
  TEST_COPY_SCHEDULE_FLOOR_MESSAGE,
} from "@/services/project-test-copy";
import {
  prepareSocialPostMedia,
  requirePreparedSocialPostProvider,
} from "@/services/social-post-media-preparation.service";
import { recordSocialStudioAdEvents } from "@/services/social-studio-events.service";
import { resolveXSubscriptionType } from "@/services/x-subscription-tier.service";
import { cmoLinkSite } from "./cmo-link-site";

const REVISION_CONFLICT_MESSAGE = "Social post was modified, reload and retry";
const CONNECTION_REQUIRED_MESSAGE =
  "A social connection is required to schedule a post";
const PROJECT_CLOSED_MESSAGE =
  "Cannot schedule or approve Social posts in a closing or closed Project";

export const EDITABLE_SOCIAL_POST_STATUSES: readonly SocialPostStatus[] = [
  "DRAFT",
  "NEEDS_APPROVAL",
  "SCHEDULED",
  "FAILED",
  "MISSED",
];
const EDITABLE_STATUSES = EDITABLE_SOCIAL_POST_STATUSES;
const SCHEDULABLE_STATUSES: readonly SocialPostStatus[] = [
  "DRAFT",
  "NEEDS_APPROVAL",
  "SCHEDULED",
  "FAILED",
  "MISSED",
];
const CANCELABLE_STATUSES: readonly SocialPostStatus[] = [
  "DRAFT",
  "NEEDS_APPROVAL",
  "SCHEDULED",
  "FAILED",
  "MISSED",
];
const PUBLISH_NOW_STATUSES: readonly SocialPostStatus[] = [
  "DRAFT",
  "SCHEDULED",
  "FAILED",
  "MISSED",
];
const DUPLICATABLE_STATUSES: readonly SocialPostStatus[] = [
  "PUBLISHED",
  "FAILED",
  "MISSED",
];

const socialPostInclude = {
  threadParts: { orderBy: { position: "asc" } },
  quotedPost: { select: socialPostQuoteSelect },
  project: { select: socialProviderProjectSelect },
  socialConnection: { select: socialPostConnectionSelect },
  creatorUser: { select: { id: true, name: true } },
  creatorCoworker: { select: { id: true, name: true } },
  creatorSokoBot: { select: { id: true, name: true } },
  attempts: {
    orderBy: { attempt: "desc" },
    take: 1,
    select: {
      attempt: true,
      trigger: true,
      outcome: true,
      errorKind: true,
      providerOutcome: true,
      finishedAt: true,
    },
  },
} satisfies Prisma.SocialPostInclude;

type SocialPostRecord = Prisma.SocialPostGetPayload<{
  include: typeof socialPostInclude;
}>;

export interface SocialPostCreator {
  kind: "user" | "coworker" | "sokoBot";
  id: string;
  name: string | null;
}

export interface SocialPostLastAttempt {
  attempt: number;
  trigger: string;
  outcome: string | null;
  errorKind: string | null;
  providerOutcome: string | null;
  finishedAt: Date | null;
}

export interface SocialPostSummary {
  id: string;
  projectId: string;
  provider: string;
  text: string;
  firstComment: string | null;
  media: SocialPostMediaRef[];
  quotedPostId: string | null;
  quotedPost: ReturnType<typeof mapSocialPostQuote> | null;
  needsAttentionReason: string | null;
  waitingForQuotedPost?: boolean;
  movedQuotes?: MovedSocialPostQuote[];
  threadParts: SocialPostThreadPartSummary[];
  threadPartCount: number;
  publishedThreadPartCount: number;
  failedThreadPartPosition: number | null;
  partiallyPublished: boolean;
  publishingThreadPartPosition: number | null;
  status: SocialPostStatus;
  scheduledAt: Date | null;
  timezone: string | null;
  socialConnection: {
    id: string;
    externalHandle: string | null;
    displayName: string | null;
    avatarUrl: string | null;
    subscriptionType: string | null;
    status: string;
    personalProfile: boolean;
  } | null;
  creator: SocialPostCreator;
  scheduledByUserId: string | null;
  scheduledByCoworkerId: string | null;
  canceledAt: Date | null;
  publishedAt: Date | null;
  publishedExternalId: string | null;
  publishedUrl: string | null;
  statistics?: SocialPostStatistics | null;
  lastError: string | null;
  attemptCount: number;
  nextAttemptAt: Date | null;
  lastAttemptAt: Date | null;
  lastAttempt: SocialPostLastAttempt | null;
  revision: number;
  /** The Marketing strategy version that planned it, and its planning record. */
  marketingStrategyId?: string | null;
  planning?: CustomerSocialPostPlanning | null;
  createdAt: Date;
  updatedAt: Date;
  canEdit: boolean;
  canSchedule: boolean;
  canCancel: boolean;
  canPublishNow: boolean;
  canApprove: boolean;
  canReject: boolean;
  canDuplicate: boolean;
  /** The linked connection exists but is no longer active, so the post cannot go out. */
  connectionNeedsReconnect: boolean;
}

interface ProjectScope {
  projectId: string;
  workspaceId: string;
}

export interface ListSocialPostsInput extends ProjectScope {
  statuses?: readonly SocialPostStatus[];
  provider?: string;
  quoteCandidates?: boolean;
  excludePostId?: string;
  search?: string;
  publishedFrom?: Date;
  publishedUntil?: Date;
  cursor?: string;
  limit?: number;
}

export interface GetSocialPostInput extends ProjectScope {
  postId: string;
}

/** Active workspace owner: `null` for a personal workspace. Binds media refs to that Drive. */
interface WorkspaceOwnerScope {
  organizationId: string | null;
}

export interface SocialPostThreadPartInput {
  text: string;
  media?: SocialPostMediaRef[];
}

interface SocialPostThreadPartSummary {
  id: string;
  position: number;
  text: string;
  media: SocialPostMediaRef[];
  externalPostId: string | null;
  publishedAt: Date | null;
  error: string | null;
}

/**
 * X subscription tiers resolved outside database transactions, keyed by
 * connection id. Passing a mutable `Map` lets batch callers (such as a CMO
 * production pass) resolve each X connection at most once across many posts.
 */
export type PrefetchedXSubscriptions =
  | Map<string, string | null>
  | ReadonlyMap<string, string | null>;

export interface CreateSocialPostInput
  extends ProjectScope,
    WorkspaceOwnerScope {
  userId: string;
  coworkerId?: string;
  /** ADR 0077: no person at the keyboard (API key, OAuth or MCP token, Coworker); the write waits for a person's approval. */
  agent?: boolean;
  sokoBotId?: string;
  cmo?: boolean;
  commercialJobId?: string;
  text: string;
  firstComment?: string;
  media?: SocialPostMediaRef[];
  threadParts?: SocialPostThreadPartInput[];
  quotedPostId?: string | null;
  socialConnectionId?: string;
  scheduledAt?: Date;
  timezone?: string;
  /** A Soko Bot keeps a link in the post body because the owner asked. */
  linkInPost?: boolean;
  /** Reject non-active connections (such as reauthorization_required) inside the save transaction. */
  requireActiveConnection?: boolean;
  /** Pre-resolved X subscription tiers keyed by connection id (resolved outside any DB transaction). */
  prefetchedXSubscriptions?: PrefetchedXSubscriptions;
}

export interface UpdateSocialPostInput
  extends ProjectScope,
    WorkspaceOwnerScope {
  userId: string;
  coworkerId?: string;
  /** ADR 0077: no person at the keyboard (API key, OAuth or MCP token, Coworker); the write waits for a person's approval. */
  agent?: boolean;
  /** The Soko Bot editing it: its writing is checked for formatting mistakes. */
  sokoBotId?: string;
  cmo?: boolean;
  postId: string;
  text?: string;
  firstComment?: string;
  media?: SocialPostMediaRef[];
  threadParts?: SocialPostThreadPartInput[];
  quotedPostId?: string | null;
  socialConnectionId?: string | null;
  scheduledAt?: Date;
  timezone?: string;
  revision: number;
  /** A Soko Bot keeps a link in the post body because the owner asked. */
  linkInPost?: boolean;
  /** Optional CMO apply op id stamped into planning so crash recovery proves ownership. */
  applyOpId?: string;
  /** Compute the visual key from the final, link-tagged text in this revision. */
  coAuthoredPlanning?: (text: string) => SocialPostPlanning;
  /** Optional revision map binding every dependent quote shifted by moveSocialPostQuotes. */
  expectedQuoteRevisions?: Readonly<Record<string, number>>;
  /** Delivered after commit with prior/new revisions of every dependent quote moved. */
  onMovedQuotes?: (audits: MovedQuoteAudit[]) => void;
  /** Refuse editing a SCHEDULED post if its slot is already due/missing or retry-delayed (prevents resetting scheduledAt to now or moving quotes). */
  forbidOverdueScheduledReset?: boolean;
  /** When set, refuse moving any direct or transitive dependent quote outside these statuses before writing. */
  allowedQuoteStatuses?: ReadonlySet<SocialPostStatus>;
  /** Optional CMO strategy version guard checked atomically alongside revision. */
  expectedMarketingStrategyId?: string;
  /** When true, requires the post's marketingStrategy to still be approved at write time. */
  expectedApprovedStrategy?: boolean;
  /** Optional approval timestamp (ms) guard for CMO production turns. */
  expectedApprovedAtMs?: number;
  /** When true (direct owner CHAT edits), allow reusing a month picture across paired variants. */
  allowMonthMediaReuse?: boolean;
  /** Pre-resolved X subscription tiers keyed by connection id (resolved outside any DB transaction). */
  prefetchedXSubscriptions?: PrefetchedXSubscriptions;
}

export interface ScheduleSocialPostInput extends ProjectScope {
  userId: string;
  organizationId?: string | null;
  /** Prepared before the scheduling transaction when the target account changes. */
  media?: SocialPostMediaRef[];
  coworkerId?: string;
  /** ADR 0077: no person at the keyboard (API key, OAuth or MCP token, Coworker); the write waits for a person's approval. */
  agent?: boolean;
  postId: string;
  scheduledAt: Date;
  timezone?: string;
  socialConnectionId?: string;
  revision: number;
  /** Optional CMO apply op id stamped into planning so crash recovery proves ownership. */
  applyOpId?: string;
  /** Optional revision map binding every dependent quote shifted by moveSocialPostQuotes. */
  expectedQuoteRevisions?: Readonly<Record<string, number>>;
  /** Delivered after commit with prior/new revisions of every dependent quote moved. */
  onMovedQuotes?: (audits: MovedQuoteAudit[]) => void;
  /** Optional CMO strategy version guard checked atomically alongside revision. */
  expectedMarketingStrategyId?: string;
  /** When true, requires the post's marketingStrategy to still be approved at schedule time. */
  expectedApprovedStrategy?: boolean;
  /** Optional approval timestamp (ms) guard for CMO production turns. */
  expectedApprovedAtMs?: number;
  /** Pre-resolved X subscription tiers keyed by connection id (resolved outside any DB transaction). */
  prefetchedXSubscriptions?: PrefetchedXSubscriptions;
}

export interface CancelSocialPostInput extends ProjectScope {
  userId: string;
  coworkerId?: string;
  postId: string;
  revision: number;
  /** Optional CMO apply op id stamped into planning so crash recovery proves ownership. */
  applyOpId?: string;
  /** Optional revision map binding every dependent quote flagged/failed by flagSocialPostQuotes. */
  expectedQuoteRevisions?: Readonly<Record<string, number>>;
  /** Delivered after commit with prior/new revisions of every dependent quote flagged/failed. */
  onFlaggedQuotes?: (audits: FlaggedQuoteAudit[]) => void;
  /** Optional strategy id guard so stale production turns never cancel a post across approvals. */
  expectedMarketingStrategyId?: string;
  /** When true, the post's marketing strategy must still be approved at mutation time. */
  expectedApprovedStrategy?: boolean;
  /** Optional approvedAt timestamp (ms) guard for direct production turns without a strategy id. */
  expectedApprovedAtMs?: number;
}

export interface ApproveSocialPostInput extends ProjectScope {
  userId: string;
  postId: string;
  revision: number;
}

export interface ResumeSocialPostThreadInput extends ProjectScope {
  userId: string;
  postId: string;
  revision: number;
  confirmedNotPosted: true;
}

export interface RejectSocialPostInput extends ProjectScope {
  userId: string;
  postId: string;
  revision: number;
}

export interface DuplicateSocialPostInput
  extends ProjectScope,
    WorkspaceOwnerScope {
  userId: string;
  coworkerId?: string;
  /** ADR 0077: no person at the keyboard (API key, OAuth or MCP token, Coworker); the write waits for a person's approval. */
  agent?: boolean;
  postId: string;
  /** Pre-resolved X subscription tiers keyed by connection id (resolved outside any DB transaction). */
  prefetchedXSubscriptions?: PrefetchedXSubscriptions;
}

export interface RecycleSocialAccountPostInput
  extends ProjectScope,
    WorkspaceOwnerScope {
  userId: string;
  coworkerId?: string;
  /** ADR 0077: no person at the keyboard (API key, OAuth or MCP token, Coworker); the write waits for a person's approval. */
  agent?: boolean;
  accountPostId: string;
  delayDays?: 7 | 14 | 30;
  timezone?: string;
  /** Pre-resolved X subscription tiers keyed by connection id (resolved outside any DB transaction). */
  prefetchedXSubscriptions?: PrefetchedXSubscriptions;
}

function mapCreator(record: SocialPostRecord): SocialPostCreator {
  if (record.creatorUser) {
    return { kind: "user", ...record.creatorUser };
  }
  if (record.creatorCoworker) {
    return { kind: "coworker", ...record.creatorCoworker };
  }
  if (record.creatorSokoBot) {
    return { kind: "sokoBot", ...record.creatorSokoBot };
  }
  throw internalServerError("Social post has no creator");
}

/** The post's provider, and its connection's, are available to the owning Project. */
export function isSocialPostProviderEnabled(
  record: Pick<SocialPostRecord, "provider" | "project"> & {
    socialConnection: { provider: string } | null;
  },
): boolean {
  const workspace = socialProviderWorkspaceForProject(record.project);
  return (
    isSocialProviderEnabled(record.provider, workspace) &&
    (!record.socialConnection ||
      isSocialProviderEnabled(record.socialConnection.provider, workspace))
  );
}

export function mapSocialPost(record: SocialPostRecord): SocialPostSummary {
  const media = parseSocialPostMedia(record.media, record.id);
  const provider = isSocialPostProvider(record.provider)
    ? record.provider
    : null;
  const mediaReady =
    provider !== null &&
    !cmoPostMediaProblem(record, media) &&
    socialPostMeetsMediaRequirement(provider, media) &&
    validateSocialPostMedia(provider, media).ok;
  const quoteReady =
    socialPostQuotePublishDecision(record, record.quotedPost, new Date())
      .kind === "ready";
  const providerEnabled = isSocialPostProviderEnabled(record);
  return {
    id: record.id,
    projectId: record.projectId,
    provider: record.provider,
    text: record.text,
    firstComment: record.firstComment,
    media,
    quotedPostId: record.quotedPostId,
    quotedPost: record.quotedPost
      ? mapSocialPostQuote(record.quotedPost)
      : null,
    needsAttentionReason: record.needsAttentionReason,
    waitingForQuotedPost: isSocialPostWaitingForQuote(
      record,
      record.quotedPost,
      new Date(),
    ),
    threadParts: record.threadParts.map((part) => ({
      id: part.id,
      position: part.position,
      text: part.text,
      media: parseSocialPostMedia(part.media, part.id),
      externalPostId: part.externalPostId,
      publishedAt: part.publishedAt,
      error:
        part.error ??
        (record.status === "FAILED" &&
        record.publishingThreadPartPosition === part.position
          ? record.lastError
          : null),
    })),
    ...summarizeSocialPostThread(record),
    publishingThreadPartPosition: record.publishingThreadPartPosition,
    status: record.status,
    scheduledAt: record.scheduledAt,
    timezone: record.timezone,
    socialConnection: socialPostConnectionSummary(record.socialConnection),
    creator: mapCreator(record),
    scheduledByUserId: record.scheduledByUserId,
    scheduledByCoworkerId: record.scheduledByCoworkerId,
    canceledAt: record.canceledAt,
    publishedAt: record.publishedAt,
    publishedExternalId: record.publishedExternalId,
    publishedUrl: record.publishedUrl,
    statistics:
      socialPostStatisticsSchema.safeParse(record.statistics).data ?? null,
    lastError: record.lastError,
    attemptCount: record.attemptCount,
    nextAttemptAt: record.nextAttemptAt,
    lastAttemptAt: record.lastAttemptAt,
    lastAttempt: record.attempts[0] ?? null,
    revision: record.revision,
    marketingStrategyId: record.marketingStrategyId ?? null,
    planning:
      customerSocialPostPlanningSchema.safeParse(record.planning).data ?? null,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
    canEdit:
      (EDITABLE_STATUSES.includes(record.status) ||
        (record.status === "FAILED" && record.needsAttentionReason !== null) ||
        canRepairDisabledPost(record)) &&
      !hasStartedThread(record),
    canSchedule:
      providerEnabled &&
      mediaReady &&
      SCHEDULABLE_STATUSES.includes(record.status) &&
      record.publishingThreadPartPosition == null,
    canCancel: CANCELABLE_STATUSES.includes(record.status),
    canPublishNow:
      providerEnabled &&
      mediaReady &&
      record.socialConnection !== null &&
      PUBLISH_NOW_STATUSES.includes(record.status) &&
      record.publishingThreadPartPosition == null &&
      quoteReady,
    canDuplicate:
      providerEnabled && DUPLICATABLE_STATUSES.includes(record.status),
    canApprove:
      providerEnabled && mediaReady && record.status === "NEEDS_APPROVAL",
    canReject: record.status === "NEEDS_APPROVAL",
    connectionNeedsReconnect:
      RECONNECT_SENSITIVE_POST_STATUSES.includes(record.status) &&
      record.socialConnection !== null &&
      record.socialConnection.status !== "active",
  };
}

async function requireScopedPost(
  input: GetSocialPostInput,
  tx: Prisma.TransactionClient = prisma,
): Promise<SocialPostRecord> {
  const post = await tx.socialPost.findFirst({
    where: {
      id: input.postId,
      projectId: input.projectId,
      workspaceId: input.workspaceId,
    },
    include: socialPostInclude,
  });
  if (!post) {
    const near = await nearPostId(input, tx);
    throw notFound(
      near
        ? `Social post not found. Did you mean ${near}?`
        : "Social post not found",
    );
  }
  return post;
}

/**
 * The one post in the scope whose id ends like the one asked for: a bot
 * once copied "b3d8" for "b3d9" in a month of near-identical ids and
 * retried the wrong id until its runs ran out.
 */
async function nearPostId(
  input: GetSocialPostInput,
  tx: Prisma.TransactionClient,
): Promise<string | null> {
  const tail = input.postId.match(/-([0-9a-f]{12})$/i)?.[1]?.toLowerCase();
  if (!tail) return null;
  const rows = await tx.$queryRaw<{ id: string }[]>`
    SELECT id::text AS id FROM ${sharedTable("social_post")}
    WHERE "projectId" = ${input.projectId}::uuid
      AND "workspaceId" = ${input.workspaceId}::uuid
      AND id::text LIKE ${`%-${tail}`}
    LIMIT 2`;
  return rows.length === 1 ? (rows[0]?.id ?? null) : null;
}

function isSocialPostProvider(value: string): value is SocialPostProvider {
  return value in SOCIAL_POST_TEXT_LIMITS;
}

/** Failed disabled-provider posts can be rescued as drafts with an enabled account. */
function canRepairDisabledPost(post: SocialPostRecord): boolean {
  return (
    (post.status === "FAILED" || post.status === "MISSED") &&
    (!isSocialProviderEnabled(
      post.provider,
      socialProviderWorkspaceForProject(post.project),
    ) ||
      (post.socialConnection !== null &&
        !isSocialProviderEnabled(
          post.socialConnection.provider,
          socialProviderWorkspaceForProject(post.project),
        )))
  );
}

function requireProvider(provider: string): SocialPostProvider {
  if (!isSocialPostProvider(provider)) {
    throw badRequest(`Unsupported social provider: ${provider}`);
  }
  return provider;
}

/** Text rules differ per provider: some require text, others accept media only. */
function requireFirstCommentWithinLimit(
  value: string | null | undefined,
  provider: string,
  subscriptionType?: string | null,
): string | null {
  const trimmed = value?.trim() ?? "";
  if (trimmed.length === 0) return null;
  const scopedProvider = requireProvider(provider);
  const limit = socialPostFirstCommentLimit(scopedProvider, subscriptionType);
  const cap = limit ?? SOCIAL_POST_FIRST_COMMENT_MAX;
  if (socialPostTextLength(scopedProvider, trimmed) > cap) {
    throw badRequest(
      limit === null
        ? `First comment must be at most ${cap.toLocaleString("en-US")} characters`
        : `First comment must be at most ${cap.toLocaleString("en-US")} characters for ${provider}`,
    );
  }
  return trimmed;
}

function requireTextWithinLimit(
  text: string,
  provider: string,
  hasMedia: boolean,
  subscriptionType?: string | null,
): string {
  const scopedProvider = requireProvider(provider);
  const label = socialPostProviderLabel(scopedProvider);
  const trimmed = text.trim();
  const limit = socialPostTextLimit(scopedProvider, subscriptionType);
  if (SOCIAL_POST_TEXT_REQUIRED[scopedProvider] && trimmed.length === 0) {
    throw badRequest(`${label} requires text`);
  }
  if (trimmed.length === 0 && !hasMedia) {
    throw badRequest("Text is required");
  }
  if (socialPostTextLength(scopedProvider, trimmed) > limit) {
    throw badRequest(
      `Text must be at most ${limit.toLocaleString("en-US")} characters for ${label}`,
    );
  }
  return trimmed;
}

/** A Soko Bot's post that would show raw Markdown or a wall of hashtags. */
function planningFormatOf(raw: unknown): string | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const format = (raw as Record<string, unknown>).format;
  return typeof format === "string" ? format : null;
}

function requireBotFormatting(
  provider: string,
  post: Parameters<typeof socialPostFormattingError>[1],
): void {
  const error = socialPostFormattingError(requireProvider(provider), post);
  if (error) throw badRequest(error);
}

/**
 * What a Soko Bot's post in a marketing month does to its links: those to
 * the business's own site get UTM tags (network, social, cmo-YYYY-MM), so
 * analytics can tell the visits Cuso brought. Every other text stays as is.
 */
async function cmoLinkTags(
  tx: Prisma.TransactionClient,
  post: {
    id: string;
    projectId: string;
    scheduledAt?: Date | null;
    createdAt?: Date;
  },
  provider: string,
  enabled: boolean,
) {
  const site = enabled ? await cmoLinkSite(tx, post.projectId) : null;
  return postLinkTagger(
    site?.siteUrl,
    post.id,
    provider,
    post.scheduledAt ?? post.createdAt ?? new Date(),
    site?.offers,
  );
}

/** Talking-video posts shared across networks intentionally carry the same copy and video. */
function monthVideoGroup(planning: unknown): unknown {
  const plan = planning as { id?: unknown; videoOf?: unknown } | null;
  return plan?.videoOf ?? plan?.id ?? null;
}

function monthMediaReuseMessage(
  item: Pick<SocialPostMediaRef, "name">,
  holder: { id: string; text: string },
): string {
  return `Use another picture: "${item.name}" is already on post ${holder.id} ("${firstLine(holder.text)}"), and each post gets its own. Generate a new image with generate_image, attach an unused file from list_files, or omit media.`;
}

async function monthMediaReuseProblems(
  client: Pick<Prisma.TransactionClient, "socialPost">,
  post: { id: string; marketingStrategyId: string; planning?: unknown },
  media: readonly SocialPostMediaRef[],
): Promise<string[]> {
  if (media.length === 0) return [];
  const video = monthVideoGroup(post.planning);
  const siblings = await client.socialPost.findMany({
    where: {
      marketingStrategyId: post.marketingStrategyId,
      id: { not: post.id },
      status: { not: "CANCELED" },
    },
    select: { id: true, text: true, media: true, planning: true },
  });
  const problems: string[] = [];
  for (const item of media) {
    // Only the shared talking video itself may be reused across videoOf siblings;
    // still images must still be unique across every post of the month.
    const candidates =
      item.kind === "video" && video !== null
        ? siblings.filter(
            (sibling) => monthVideoGroup(sibling.planning) !== video,
          )
        : siblings;
    const holder = candidates.find((sibling) =>
      parseSocialPostMedia(sibling.media, sibling.id).some(
        (other) => other.pathname === item.pathname,
      ),
    );
    if (holder) problems.push(monthMediaReuseMessage(item, holder));
  }
  return [...new Set(problems)];
}

/**
 * A Soko Bot's post in a marketing month carries its own pictures (one
 * picture once went on three posts) and states its facts plainly.
 */
async function requireOwnInMonth(
  tx: Prisma.TransactionClient,
  post: { id: string; marketingStrategyId: string; planning?: unknown },
  change: {
    text: string | null;
    media: readonly SocialPostMediaRef[];
    allowMediaReuse?: boolean;
  },
): Promise<void> {
  if (!change.allowMediaReuse) {
    const reuseProblems = await monthMediaReuseProblems(tx, post, change.media);
    if (reuseProblems.length > 0) throw badRequest(reuseProblems.join("\n"));
  }
  if (change.text === null) return;
  const caveats = stackedCaveatsProblem(change.text);
  if (caveats) throw badRequest(`Rewrite the post: it ${caveats}.`);
}

/**
 * Read-only pre-transaction bot quality checks for `update_social_post`,
 * combined with `ownMessageProblem` and `linkedInOpeningProblem` so a post
 * with multiple issues (formatting, stacked caveats, reused picture, duplicate
 * message, weak LinkedIn opening) is refused once with every problem named.
 * Skips missing, uneditable, or stale-revision posts so 404/409 errors stay
 * authoritative inside the transaction.
 */
export async function botSocialPostUpdateProblems(input: {
  projectId: string;
  postId: string;
  workspaceId: string;
  revision: number;
  text?: string;
  firstComment?: string | null;
  linkInPost?: boolean;
  socialConnectionId?: string | null;
  quotedPostId?: string | null;
  media?: readonly SocialPostMediaRef[];
  threadParts?: readonly { text: string }[];
  allowMonthMediaReuse?: boolean;
  onWarning?: (warning: string) => void;
}): Promise<string[]> {
  const post = await prisma.socialPost.findFirst({
    where: {
      id: input.postId,
      projectId: input.projectId,
      workspaceId: input.workspaceId,
    },
    include: socialPostInclude,
  });
  if (!post) return [];
  if (hasStartedThread(post)) return [];
  const repairingDisabledPost = canRepairDisabledPost(post);
  const repairingQuote =
    post.status === "FAILED" &&
    post.needsAttentionReason !== null &&
    input.quotedPostId !== undefined;
  if (
    !EDITABLE_STATUSES.includes(post.status) &&
    !repairingDisabledPost &&
    !repairingQuote
  )
    return [];
  if (post.revision !== input.revision) return [];
  if (input.socialConnectionId === null && post.status === "SCHEDULED")
    return [];

  let providerRaw = post.provider;
  if (input.socialConnectionId === null) {
    providerRaw = post.socialConnectionId === null ? post.provider : "x";
  } else if (input.socialConnectionId !== undefined) {
    const connection = await prisma.projectSocialConnection.findFirst({
      where: { id: input.socialConnectionId, projectId: input.projectId },
      select: { provider: true },
    });
    if (!connection) return [];
    providerRaw = connection.provider;
  }
  if (!isSocialPostProvider(providerRaw)) return [];

  const problems: string[] = [];
  const providerChanged = providerRaw !== post.provider;
  if (
    input.text !== undefined ||
    input.firstComment !== undefined ||
    input.threadParts !== undefined ||
    providerChanged
  ) {
    const text = (input.text !== undefined ? input.text : post.text).trim();
    const firstComment =
      input.firstComment !== undefined
        ? input.firstComment?.trim() || null
        : post.firstComment;
    const threadTexts = (input.threadParts ?? post.threadParts).map(
      (part) => part.text,
    );
    const formatting = socialPostFormattingError(providerRaw, {
      texts: [text, firstComment, ...threadTexts],
      body: text,
      firstComment,
      linkInPost: input.linkInPost,
      format: planningFormatOf(post.planning),
    });
    if (formatting) problems.push(formatting);
  }
  if (post.marketingStrategyId) {
    if (input.text !== undefined) {
      const caveats = stackedCaveatsProblem(input.text);
      if (caveats) problems.push(`Rewrite the post: it ${caveats}.`);
    }
    if (input.media && input.media.length > 0) {
      const reuseProblems = await monthMediaReuseProblems(
        prisma,
        {
          id: post.id,
          marketingStrategyId: post.marketingStrategyId,
          planning: post.planning,
        },
        input.media,
      );
      if (input.allowMonthMediaReuse) {
        for (const warning of reuseProblems) input.onWarning?.(warning);
      } else {
        problems.push(...reuseProblems);
      }
    }
  }
  return problems;
}

const batchStorage = new AsyncLocalStorage<ReadonlySet<string>>();

/**
 * Runs an update_social_posts batch. `unsaved` holds the batch's posts whose
 * new text is not settled yet. The checks still compare with the words those
 * posts hold now, since each edit commits on its own and a later one can
 * fail; a match on one of them only asks the post to wait for it.
 */
export function withSocialPostBatch<T>(
  unsaved: ReadonlySet<string>,
  run: () => Promise<T>,
): Promise<T> {
  return batchStorage.run(unsaved, run);
}

/** Whether a post's words may still change in the running batch. */
function unsavedInBatch(postId: string): boolean {
  return batchStorage.getStore()?.has(postId) ?? false;
}

/**
 * A check's answer. `waitsForBatch` marks a match on a post of the running
 * batch that may still get new words: the edit is tried again after it.
 */
export interface SocialPostCheck {
  problem: string | null;
  costUsd: number;
  waitsForBatch?: true;
}

/**
 * The month's other posts as `id:revision`, read before a post's words are
 * checked and again in the save's transaction: two edits checked at once
 * each passed against the other's old words and both saved "April release."
 * (Codex round 11). Null for a post outside a marketing month.
 */
export async function monthSiblingsStamp(
  input: { postId: string; workspaceId: string },
  client: Pick<Prisma.TransactionClient, "socialPost"> = prisma,
): Promise<string | null> {
  const post = await client.socialPost.findFirst({
    where: { id: input.postId, workspaceId: input.workspaceId },
    select: { marketingStrategyId: true },
  });
  if (!post?.marketingStrategyId) return null;
  const siblings = await client.socialPost.findMany({
    where: {
      marketingStrategyId: post.marketingStrategyId,
      id: { not: input.postId },
      status: { not: "CANCELED" },
    },
    select: { id: true, revision: true },
    orderBy: { id: "asc" },
  });
  return siblings.map((sibling) => `${sibling.id}:${sibling.revision}`).join();
}

/** Another post of the month changed between a post's check and its save. */
export class MonthPostsChangedError extends Error {
  constructor() {
    super(
      "Another post of this month changed while this edit was checked: send it again, and its words are checked against the new ones.",
    );
  }
}

/** A tainted in-place edit cannot reset an overdue or retry-delayed scheduled slot to now. */
export class OverdueScheduledPostResetError extends Error {
  constructor() {
    super(
      "Scheduled post is already due or awaiting retry; reschedule to a future time instead of resetting its slot.",
    );
    this.name = "OverdueScheduledPostResetError";
  }
}

function waitForBatchPost(text: string, costUsd: number): SocialPostCheck {
  return {
    problem: `Wait for another post of this batch: this text says nearly what the post "${firstLine(text)}" says now.`,
    costUsd,
    waitsForBatch: true,
  };
}

/**
 * Why a Soko Bot's new text for a post in a marketing month says what
 * another post of the month says (a month once repeated four messages
 * across 45 posts), or null, with what comparing cost. It waits on the
 * embedding model, so callers run it before the save's transaction.
 */
export async function ownMessageProblem(
  input: { postId: string; workspaceId: string; text: string },
  embed?: EmbedTexts,
): Promise<SocialPostCheck> {
  const post = await prisma.socialPost.findFirst({
    where: { id: input.postId, workspaceId: input.workspaceId },
    select: { marketingStrategyId: true, planning: true },
  });
  if (!post?.marketingStrategyId) return { problem: null, costUsd: 0 };
  // A talking video's posts on several networks say the same thing on purpose.
  const video = monthVideoGroup(post.planning);
  const siblings = await prisma.socialPost.findMany({
    where: {
      marketingStrategyId: post.marketingStrategyId,
      id: { not: input.postId },
      status: { not: "CANCELED" },
    },
    select: { id: true, provider: true, text: true, planning: true },
  });
  // An idea still shows its plan's brief or title until it is written.
  const written = siblings.filter(
    (sibling) =>
      postWritten(sibling, planningMetaOf(sibling.planning)) &&
      (video === null || monthVideoGroup(sibling.planning) !== video),
  );
  const { repeats, costUsd } = await findRepeats(
    [...written.map((sibling) => sibling.text), input.text],
    "post",
    embed,
  );
  const repeated = written[repeats.at(-1) ?? -1];
  if (repeated && unsavedInBatch(repeated.id))
    return waitForBatchPost(repeated.text, costUsd);
  return {
    problem: repeated
      ? `Rewrite the post: it says nearly what the post "${firstLine(repeated.text)}" says. Give it its own message from its pillar: another claim, number, customer or step.`
      : null,
    costUsd,
  };
}

const OPENING_REFUSAL = "Rewrite the post's first line";
const MAX_OPENING_REFUSALS = 2;

/**
 * Below this Jev reads the opening as a miss. LINKEDIN_HOOK_RULE's labelled
 * lines split cleanly at 0.35, but on NMKR's real month advice lines ("A
 * token mint does not finish a launch.") scored 0.36 to 0.45 and failed the
 * month review.
 */
const OPENING_PASS = 0.45;

/**
 * The line a LinkedIn reader decides on before "see more". Two lines once let
 * a flat first line pass on the result Cuso moved to the second, which Jev's
 * month review then failed.
 */
export function linkedInOpening(text: string): string {
  return (
    text
      .trim()
      .split(/\n+/)
      .find((line) => line.trim())
      ?.trim()
      .slice(0, 160) ?? ""
  );
}

/**
 * cmo-v8: a LinkedIn post in a month opens on a result, a number, a named
 * customer or a surprising decision. cal.com's month (2026-11-20) failed
 * Jev's hook rule on 2 of 2 runs with openings that gave advice.
 */
export async function linkedInOpeningProblem(
  input: {
    postId: string;
    workspaceId: string;
    text: string;
    /** Skip the Jev LINKEDIN_HOOK_RULE check while keeping duplicate-opening detection active. */
    skipHookRule?: boolean;
  },
  evaluate: typeof evaluateWithJev = evaluateWithJev,
  embed?: EmbedTexts,
): Promise<SocialPostCheck> {
  const post = await prisma.socialPost.findFirst({
    where: { id: input.postId, workspaceId: input.workspaceId },
    select: { marketingStrategyId: true, provider: true },
  });
  if (!post?.marketingStrategyId || post.provider.toLowerCase() !== "linkedin")
    return { problem: null, costUsd: 0 };
  // A post's opening is held up twice at most: on NMKR's one-pillar month
  // the same posts came back again and again, and the month never finished.
  const [{ refused } = { refused: 0 }] = await prisma.$queryRaw<
    { refused: number }[]
  >`
    SELECT count(*)::int AS refused FROM ${sharedTable("soko_bot_tool_call")}
    WHERE "capability" = 'update_social_post' AND "status" = 'FAILED'
      AND "input"->>'postId' = ${input.postId}
      AND "errorDetail" LIKE ${`%${OPENING_REFUSAL}%`}
  `.catch(() => [{ refused: 0 }]);
  if (refused >= MAX_OPENING_REFUSALS) return { problem: null, costUsd: 0 };
  const opening = linkedInOpening(input.text);
  // One proof as five posts' first line (NMKR's month opened on Book.io's
  // 130,000 NFTs again and again) reads as one post.
  const others = await prisma.socialPost.findMany({
    where: {
      marketingStrategyId: post.marketingStrategyId,
      id: { not: input.postId },
      provider: post.provider,
      status: { not: "CANCELED" },
    },
    select: { id: true, text: true, planning: true },
  });
  const written = others.filter((other) =>
    postWritten(
      { text: other.text, provider: post.provider },
      planningMetaOf(other.planning),
    ),
  );
  const openings = written.map((other) => linkedInOpening(other.text));
  const { repeats, costUsd: compared } = await findRepeats(
    [...openings, opening],
    "title",
    embed,
  );
  const echoedIndex = repeats.at(-1) ?? -1;
  const echoed = openings[echoedIndex];
  const echoedPost = written[echoedIndex];
  if (echoedPost && unsavedInBatch(echoedPost.id))
    return waitForBatchPost(echoedPost.text, compared);
  if (echoed)
    return {
      problem: `${OPENING_REFUSAL}: it opens like another LinkedIn post of the month ("${echoed}"). Open with another true fact from the piece: its own result, number, customer or decision.`,
      costUsd: compared,
    };
  if (input.skipHookRule) return { problem: null, costUsd: compared };
  try {
    const { answers, costUsd } = await evaluate({
      state: { opening },
      questions: {
        hook: {
          type: "boolean",
          instructions: `Does this LinkedIn post's opening line follow this rule? ${LINKEDIN_HOOK_RULE}`,
        },
      },
      timeoutMs: 15_000,
    });
    const answer = answers.get("hook");
    const passed =
      answer?.type !== "boolean" || answer.probability >= OPENING_PASS;
    return {
      problem: passed
        ? null
        : `${OPENING_REFUSAL}: "${opening}" gives no reason to tap "see more". Open with the sharpest hook in the piece: a contrarian take or myth-buster, a concrete failure or cost teardown, a surprising decision, a named customer and what they did, or a real number with stakes. Generic advice or a definition is not an opening.`,
      costUsd: costUsd + compared,
    };
  } catch {
    // A quality check: when Jev does not answer, the post is not held up.
    return { problem: null, costUsd: 0 };
  }
}

/**
 * How much closer to another piece's claim than to its own a post must be
 * to argue that one instead (cmo-v8), and how close at least.
 */
export const CLAIM_MARGIN = 0.15;
export const CLAIM_FLOOR = 0.6;

/**
 * A post whose words argue another piece's claim rather than its own: the
 * same point in other words, which a word-by-word compare misses.
 */
export async function otherClaimArgued(
  text: string,
  own: string | null,
  claims: readonly string[],
  embed?: EmbedTexts,
): Promise<{ problem: string | null; costUsd: number }> {
  const theirs = [...new Set(claims)].filter((claim) => claim !== own);
  if (!own || theirs.length === 0) return { problem: null, costUsd: 0 };
  const { scores, costUsd } = await similarities(text, [own, ...theirs], embed);
  if (!scores) return { problem: null, costUsd };
  const [ownScore = 0, ...others] = scores;
  const best = others.reduce(
    (top, score, index) => (score > top.score ? { score, index } : top),
    { score: 0, index: -1 },
  );
  const claim = theirs[best.index];
  return {
    problem:
      claim &&
      best.score >= CLAIM_FLOOR &&
      best.score >= ownScore + CLAIM_MARGIN
        ? `Rewrite the post: it argues another piece's claim ("${claim}"), not its own ("${own}"). Make the post argue its own claim.`
        : null,
    costUsd,
  };
}

function firstLine(text: string): string {
  const line = text.trim().split("\n")[0] ?? "";
  return line.length > 80 ? `${line.slice(0, 77)}...` : line;
}

/** Publish and schedule refuse a post without the media the network needs. */
function requireMediaRequirement(
  provider: SocialPostProvider,
  media: readonly SocialPostMediaRef[],
): void {
  const message = socialPostMediaRequirementMessage(provider);
  if (message && !socialPostMeetsMediaRequirement(provider, media)) {
    throw badRequest(message);
  }
}

interface NormalizeMediaInput extends WorkspaceOwnerScope {
  userId: string;
  provider: string;
  media: readonly SocialPostMediaRef[];
}

/** Human-readable reason for a media rule violation, keyed by the shared reason. */
function mediaValidationMessage(
  provider: SocialPostProvider,
  reason: SocialPostMediaValidationReason,
): string {
  const label = socialPostProviderLabel(provider);
  switch (reason) {
    case "too_many_images":
      return `${label} allows at most ${SOCIAL_POST_MEDIA_RULES[provider].maxImages} images per post`;
    case "too_many_gifs":
      return `${label} allows one GIF per post`;
    case "too_many_videos":
      return `${label} allows one video per post`;
    case "mixed_media":
      return `${label} does not allow a post that mixes images, a GIF, or a video`;
    case "unsupported_type":
      return `${label} does not accept this file type. It takes ${socialPostAcceptedFormats(provider)}`;
    case "too_large":
      return `A file is too large for ${label}`;
  }
}

/**
 * Pins every ref to a Drive file in the active workspace store, checks its
 * declared type, and applies the provider's media rules. Returns the refs as
 * they will be stored.
 */
function normalizeSocialPostMedia(
  input: NormalizeMediaInput,
): SocialPostMediaRef[] {
  const provider = requireProvider(input.provider);
  requirePreparedSocialPostProvider(input.media, provider);
  const media = input.media.map((ref): SocialPostMediaRef => {
    const fileUrl = requireWorkspaceDriveFileUrl(input, ref);
    const mimeType = ref.mimeType.trim().toLowerCase();
    if (socialPostMediaKindForMime(mimeType) !== ref.kind) {
      throw badRequest(
        `Media file "${ref.name}" is not a file type ${socialPostProviderLabel(provider)} accepts. It takes ${socialPostAcceptedFormats(provider)}`,
      );
    }
    return {
      pathname: ref.pathname,
      fileUrl,
      name: ref.name,
      size: ref.size,
      mimeType,
      kind: ref.kind,
      ...(ref.aiGenerated && { aiGenerated: true }),
      ...(ref.transformation ? { transformation: ref.transformation } : {}),
    };
  });
  const validation = validateSocialPostMedia(provider, media);
  if (!validation.ok) {
    throw badRequest(mediaValidationMessage(provider, validation.reason));
  }
  return media;
}

/** Prisma Json input wants a plain JSON value; refs are plain objects already. */
function mediaJson(media: SocialPostMediaRef[]): Prisma.InputJsonValue {
  return media.map((ref) => ({ ...ref }));
}

function mediaChanged(
  before: readonly SocialPostMediaRef[],
  after: readonly SocialPostMediaRef[],
): boolean {
  return (
    before.length !== after.length ||
    before.some((item, index) => item.pathname !== after[index].pathname)
  );
}

function requireThreadPartsAllowed(provider: string, partCount: number): void {
  if (partCount > 0 && provider !== "x") {
    throw badRequest("Thread parts are only supported for X accounts");
  }
  if (partCount >= SOCIAL_POST_THREAD_MAX_PARTS) {
    throw badRequest(
      `Threads allow at most ${SOCIAL_POST_THREAD_MAX_PARTS} parts including the main post`,
    );
  }
}

function normalizeThreadParts(
  input: Omit<NormalizeMediaInput, "media"> & {
    threadParts: readonly SocialPostThreadPartInput[];
    subscriptionType?: string | null;
  },
): Prisma.SocialPostThreadPartCreateWithoutPostInput[] {
  requireThreadPartsAllowed(input.provider, input.threadParts.length);
  return input.threadParts.map((part, index) => {
    const media = normalizeSocialPostMedia({
      ...input,
      media: part.media ?? [],
    });
    return {
      position: index + 2,
      text: requireTextWithinLimit(
        part.text,
        input.provider,
        media.length > 0,
        input.subscriptionType,
      ),
      media: mediaJson(media),
    };
  });
}

function storedThreadChanges(
  post: SocialPostRecord,
  provider: SocialPostProvider,
  tag: (text: string, placement: string) => string,
  subscriptionType?: string | null,
): Prisma.SocialPostUpdateInput["threadParts"] {
  const update: Prisma.SocialPostThreadPartUpdateWithWhereUniqueWithoutPostInput[] =
    [];
  requireThreadPartsAllowed(provider, post.threadParts.length);
  for (const [index, part] of post.threadParts.entries()) {
    if (part.externalPostId) continue;
    const media = parseSocialPostMedia(part.media, part.id);
    const text = tag(part.text, `thread${index + 1}`);
    requireTextWithinLimit(text, provider, media.length > 0, subscriptionType);
    if (text !== part.text)
      update.push({ where: { id: part.id }, data: { text } });
    const validation = validateSocialPostMedia(provider, media);
    if (!validation.ok) {
      throw badRequest(mediaValidationMessage(provider, validation.reason));
    }
  }
  return update.length ? { update } : undefined;
}

function hasStartedThread(post: SocialPostRecord): boolean {
  return (
    post.threadParts.length > 0 &&
    (post.publishedExternalId !== null ||
      post.publishingThreadPartPosition != null ||
      post.threadParts.some((part) => part.externalPostId !== null))
  );
}

/** A time far enough ahead: at once for most, 12 hours for a test copy (ADR 0073). */
function requireFutureScheduledAt(
  scheduledAt: Date,
  project: { testCopyOfProjectId: string | null },
): void {
  const leadMs = scheduleLeadMs(project, SOCIAL_POST_MIN_SCHEDULE_LEAD_MS);
  if (scheduledAt.getTime() <= Date.now() + leadMs) {
    throw badRequest(
      project.testCopyOfProjectId
        ? TEST_COPY_SCHEDULE_FLOOR_MESSAGE
        : "Scheduled time must be in the future",
    );
  }
}

type ConnectionCandidate = Pick<
  ProjectSocialConnection,
  | "id"
  | "projectId"
  | "provider"
  | "status"
  | "subscriptionType"
  | "composioConnectedAccountId"
  | "executorProjectId"
>;

const X_SUBSCRIPTION_CONNECTION_SELECT = {
  id: true,
  projectId: true,
  provider: true,
  status: true,
  subscriptionType: true,
  composioConnectedAccountId: true,
  executorProjectId: true,
} as const;

function recordPrefetchedXSubscription(
  prefetched: PrefetchedXSubscriptions | undefined,
  connectionId: string,
  tier: string | null,
): PrefetchedXSubscriptions {
  if (prefetched instanceof Map) {
    prefetched.set(connectionId, tier);
    return prefetched;
  }
  const next = new Map(prefetched);
  next.set(connectionId, tier);
  return next;
}

/**
 * Refreshes an X account's subscription tier BEFORE opening a database
 * transaction, so Composio timeouts never hold a Serializable transaction open
 * and trigger Prisma P2028. Callers that already resolved the tier for this
 * connection pass it in `prefetched` to avoid redundant lookups.
 */
export async function prefetchSocialPostXSubscriptions(input: {
  projectId: string;
  workspaceId: string;
  socialConnectionId?: string | null;
  postId?: string;
  accountPostId?: string;
  requireOpenProject?: boolean;
  prefetched?: PrefetchedXSubscriptions;
}): Promise<PrefetchedXSubscriptions> {
  if (input.socialConnectionId === null) {
    return input.prefetched ?? new Map();
  }
  if (input.requireOpenProject) {
    const project = await prisma.project.findFirst({
      where: { id: input.projectId, workspaceId: input.workspaceId },
      select: { closingAt: true, closedAt: true },
    });
    if (!project || project.closingAt != null || project.closedAt != null) {
      return input.prefetched ?? new Map();
    }
  }
  if (input.socialConnectionId) {
    if (input.prefetched?.has(input.socialConnectionId)) {
      return input.prefetched;
    }
    const connection = await prisma.projectSocialConnection.findFirst({
      where: {
        id: input.socialConnectionId,
        projectId: input.projectId,
        project: { workspaceId: input.workspaceId },
      },
      select: X_SUBSCRIPTION_CONNECTION_SELECT,
    });
    if (
      !connection ||
      connection.provider !== "x" ||
      connection.status === "disconnected"
    ) {
      return input.prefetched ?? new Map();
    }
    const tier = await resolveXSubscriptionType(connection);
    return recordPrefetchedXSubscription(input.prefetched, connection.id, tier);
  }
  const connection = input.postId
    ? (
        await prisma.socialPost.findUnique({
          where: {
            id: input.postId,
            projectId: input.projectId,
            workspaceId: input.workspaceId,
          },
          select: {
            socialConnection: { select: X_SUBSCRIPTION_CONNECTION_SELECT },
          },
        })
      )?.socialConnection
    : input.accountPostId
      ? (
          await prisma.socialAccountPost.findFirst({
            where: {
              id: input.accountPostId,
              connection: {
                projectId: input.projectId,
                project: { workspaceId: input.workspaceId },
              },
            },
            select: {
              connection: { select: X_SUBSCRIPTION_CONNECTION_SELECT },
            },
          })
        )?.connection
      : null;
  if (
    !connection ||
    connection.provider !== "x" ||
    connection.status === "disconnected"
  ) {
    return input.prefetched ?? new Map();
  }
  if (input.prefetched?.has(connection.id)) {
    return input.prefetched;
  }
  const tier = await resolveXSubscriptionType(connection);
  return recordPrefetchedXSubscription(input.prefetched, connection.id, tier);
}

/** Loads a connection that belongs to the Project. Disconnected rows never qualify. */
async function requireProjectConnection(
  projectId: string,
  socialConnectionId: string,
  tx: Prisma.TransactionClient,
  prefetchedXSubscriptions?: PrefetchedXSubscriptions,
): Promise<ConnectionCandidate> {
  const connection = await tx.projectSocialConnection.findFirst({
    where: { id: socialConnectionId, projectId },
    select: {
      id: true,
      projectId: true,
      provider: true,
      status: true,
      subscriptionType: true,
      composioConnectedAccountId: true,
      executorProjectId: true,
      project: { select: socialProviderProjectSelect },
    },
  });
  if (!connection) {
    throw notFound("Project social connection not found");
  }
  requireProvider(connection.provider);
  requireSocialProviderEnabled(connection.provider, connection.project);
  if (connection.status === "disconnected") {
    throw conflict("Social connection is disconnected");
  }
  return {
    ...connection,
    subscriptionType: prefetchedXSubscriptions?.has(connection.id)
      ? (prefetchedXSubscriptions.get(connection.id) ?? null)
      : connection.subscriptionType,
  };
}

async function requireActiveProjectConnection(
  projectId: string,
  socialConnectionId: string | null | undefined,
  tx: Prisma.TransactionClient,
  prefetchedXSubscriptions?: PrefetchedXSubscriptions,
): Promise<ConnectionCandidate> {
  if (!socialConnectionId) {
    throw badRequest(CONNECTION_REQUIRED_MESSAGE);
  }
  const connection = await requireProjectConnection(
    projectId,
    socialConnectionId,
    tx,
    prefetchedXSubscriptions,
  );
  if (connection.status !== "active") {
    throw conflict("Social connection is not active");
  }
  return connection;
}

function requireRevision(post: SocialPostRecord, revision: number): void {
  if (post.revision !== revision) {
    throw conflict(REVISION_CONFLICT_MESSAGE, {
      kind: CORE_API_ERROR_KINDS.SOCIAL_POST_REVISION_CONFLICT,
    });
  }
}

function resolveSocialPostTextAndPlanning(input: {
  post: { text: string; planning: Prisma.JsonValue | null };
  currentProvider: SocialPostProvider;
  provider: SocialPostProvider;
  hasMedia: boolean;
  mediaChanged?: boolean;
  subscriptionType?: string | null;
  nextText?: string;
  tag?: (text: string) => string;
}): {
  text: string;
  textChanged: boolean;
  planning: Prisma.JsonObject | undefined;
} {
  const providerChanged = input.provider !== input.currentProvider;
  const planningRecord =
    input.post.planning &&
    typeof input.post.planning === "object" &&
    !Array.isArray(input.post.planning)
      ? input.post.planning
      : null;
  const planningMeta = planningMetaOf(input.post.planning);
  const storedPlanning = planningRecord
    ? socialPostPlanningSchema.safeParse(planningRecord).data
    : undefined;
  const wasWritten = postWritten(
    { text: input.post.text, provider: input.currentProvider },
    storedPlanning ?? planningMeta,
  );
  const placeholderSource = storedPlanning
    ? { brief: storedPlanning.brief, title: storedPlanning.title }
    : planningMeta &&
        (planningMeta.brief !== undefined || planningMeta.title !== undefined)
      ? { brief: planningMeta.brief, title: planningMeta.title ?? "" }
      : null;

  const regeneratedPlaceholder =
    input.nextText === undefined &&
    providerChanged &&
    !wasWritten &&
    input.post.text.trim() !== "" &&
    placeholderSource !== null
      ? placeholderText(placeholderSource, input.provider)
      : undefined;
  const rawText =
    input.nextText !== undefined
      ? input.nextText
      : regeneratedPlaceholder !== undefined
        ? regeneratedPlaceholder
        : input.post.text;
  const text = requireTextWithinLimit(
    input.tag && (wasWritten || input.nextText !== undefined)
      ? input.tag(rawText)
      : rawText,
    input.provider,
    input.hasMedia,
    input.subscriptionType,
  );

  let planning: Prisma.JsonObject | undefined;
  if (planningRecord && (storedPlanning || planningMeta)) {
    const currentAuthored =
      storedPlanning?.textAuthored ?? planningMeta?.textAuthored;
    if (input.nextText !== undefined) {
      if (text.trim() !== "" && currentAuthored !== true) {
        planning = { ...planningRecord, textAuthored: true };
      } else if (text.trim() === "" && currentAuthored !== undefined) {
        const { textAuthored: _cleared, ...restPlanning } = planningRecord;
        planning = restPlanning;
      }
    } else if (providerChanged) {
      if (wasWritten) {
        if (currentAuthored !== true) {
          planning = { ...planningRecord, textAuthored: true };
        }
      } else if (regeneratedPlaceholder !== undefined) {
        if (currentAuthored !== undefined) {
          const { textAuthored: _cleared, ...restPlanning } = planningRecord;
          planning = restPlanning;
        }
      } else if (input.post.text.trim() !== "" && currentAuthored !== false) {
        planning = { ...planningRecord, textAuthored: false };
      }
    }
  }

  if (input.mediaChanged && storedPlanning?.humanReview?.status === "approved")
    planning = { ...(planning ?? planningRecord), humanReview: null };
  return {
    text,
    textChanged:
      input.nextText !== undefined ||
      regeneratedPlaceholder !== undefined ||
      text !== input.post.text,
    planning,
  };
}

function planningWithApplyOpId(
  planning: unknown,
  applyOpId: string | undefined,
): { planning?: Prisma.InputJsonValue } {
  if (!applyOpId) return {};
  const stored = socialPostPlanningSchema.safeParse(planning).data;
  return stored ? { planning: jsonInput({ ...stored, applyOpId }) } : {};
}

async function requireExpectedStrategy(
  tx: Prisma.TransactionClient,
  post: { marketingStrategyId: string | null },
  input: {
    expectedMarketingStrategyId?: string;
    expectedApprovedStrategy?: boolean;
    expectedApprovedAtMs?: number;
  },
): Promise<string | undefined> {
  if (
    input.expectedMarketingStrategyId !== undefined &&
    post.marketingStrategyId !== input.expectedMarketingStrategyId
  ) {
    throw conflict(REVISION_CONFLICT_MESSAGE, {
      kind: CORE_API_ERROR_KINDS.SOCIAL_POST_REVISION_CONFLICT,
    });
  }
  let pinnedStrategyId = input.expectedMarketingStrategyId;
  if (
    input.expectedApprovedStrategy ||
    input.expectedApprovedAtMs !== undefined
  ) {
    const strategyId =
      input.expectedMarketingStrategyId ?? post.marketingStrategyId;
    if (!strategyId) {
      throw conflict(REVISION_CONFLICT_MESSAGE, {
        kind: CORE_API_ERROR_KINDS.SOCIAL_POST_REVISION_CONFLICT,
      });
    }
    const strategy = await tx.marketingStrategy.findUnique({
      where: { id: strategyId },
      select: { approvedAt: true },
    });
    if (
      !strategy?.approvedAt ||
      (input.expectedApprovedAtMs !== undefined &&
        strategy.approvedAt.getTime() !== input.expectedApprovedAtMs)
    ) {
      throw conflict(REVISION_CONFLICT_MESSAGE, {
        kind: CORE_API_ERROR_KINDS.SOCIAL_POST_REVISION_CONFLICT,
      });
    }
    pinnedStrategyId = strategyId;
  }
  return pinnedStrategyId;
}

/**
 * Optimistic-lock write: the row must still carry the observed revision.
 * Returns the refreshed record; a zero-row update means someone else wrote first.
 */
async function writeWithRevision(
  input: GetSocialPostInput,
  revision: number,
  data: Prisma.SocialPostUncheckedUpdateManyInput,
  tx: Prisma.TransactionClient,
  expectedMarketingStrategyId?: string,
  threadParts?: Prisma.SocialPostUpdateInput["threadParts"],
): Promise<SocialPostRecord> {
  const result = await tx.socialPost.updateMany({
    where: {
      id: input.postId,
      revision,
      ...(expectedMarketingStrategyId !== undefined
        ? { marketingStrategyId: expectedMarketingStrategyId }
        : {}),
    },
    data: { ...data, revision: { increment: 1 } },
  });
  if (result.count === 0) {
    throw conflict(REVISION_CONFLICT_MESSAGE, {
      kind: CORE_API_ERROR_KINDS.SOCIAL_POST_REVISION_CONFLICT,
    });
  }
  if (threadParts)
    return tx.socialPost
      .update({
        where: {
          id: input.postId,
          projectId: input.projectId,
          workspaceId: input.workspaceId,
        },
        data: { threadParts },
        include: socialPostInclude,
      })
      .then(requireWrittenRow);
  return requireScopedPost(input, tx);
}

export async function listSocialPosts(
  input: ListSocialPostsInput,
): Promise<{ posts: SocialPostSummary[]; pagination: CursorPaginationMeta }> {
  await requireScopedProject(input);
  return readSocialPostsPage(input);
}

/**
 * Social posts of every Project in the workspace: the same Projects a member
 * can open one at a time, read in one list (Social's All projects view).
 */
export function listWorkspaceSocialPosts(
  input: Omit<ListSocialPostsInput, "projectId">,
): Promise<{ posts: SocialPostSummary[]; pagination: CursorPaginationMeta }> {
  return readSocialPostsPage(input);
}

async function readSocialPostsPage(
  input: Omit<ListSocialPostsInput, "projectId"> & { projectId?: string },
): Promise<{ posts: SocialPostSummary[]; pagination: CursorPaginationMeta }> {
  const { cursor, take } = parseCursorPagination(input);
  const where: Prisma.SocialPostWhereInput = {
    ...(input.projectId !== undefined ? { projectId: input.projectId } : {}),
    workspaceId: input.workspaceId,
    ...(input.statuses ? { status: { in: [...input.statuses] } } : {}),
    ...(input.provider ? { provider: input.provider } : {}),
    ...(input.quoteCandidates
      ? {
          provider: "x",
          status: { in: ["SCHEDULED", "NEEDS_APPROVAL", "PUBLISHED"] },
        }
      : {}),
    ...(input.excludePostId ? { id: { not: input.excludePostId } } : {}),
    ...(input.search
      ? { text: { contains: input.search, mode: "insensitive" } }
      : {}),
    ...(input.publishedFrom || input.publishedUntil
      ? {
          publishedAt: {
            ...(input.publishedFrom ? { gte: input.publishedFrom } : {}),
            ...(input.publishedUntil ? { lte: input.publishedUntil } : {}),
          },
        }
      : {}),
  };
  const upcoming = input.statuses?.every(
    (status) => status === "SCHEDULED" || status === "PUBLISHING",
  );
  const attention =
    Boolean(input.statuses?.length) &&
    input.statuses?.every(
      (status) => status === "FAILED" || status === "MISSED",
    );
  const [rows, count] = await Promise.all([
    prisma.socialPost.findMany({
      where,
      include: socialPostInclude,
      orderBy: input.quoteCandidates
        ? [{ createdAt: "desc" }, { id: "desc" }]
        : upcoming
          ? [{ scheduledAt: "asc" }, { id: "asc" }]
          : input.statuses?.length === 1 && input.statuses[0] === "PUBLISHED"
            ? [{ publishedAt: "desc" }, { id: "desc" }]
            : attention
              ? [
                  { lastAttemptAt: { sort: "desc", nulls: "last" } },
                  { scheduledAt: { sort: "desc", nulls: "last" } },
                  { id: "desc" },
                ]
              : [{ updatedAt: "desc" }, { id: "desc" }],
      take: take + 1,
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
    }),
    prisma.socialPost.count({ where }),
  ]);
  const posts = rows.slice(0, take).map(mapSocialPost);
  return {
    posts,
    pagination: createPaginationMeta(
      posts,
      count,
      take,
      rows.length > take,
      cursor,
    ),
  };
}

export async function getSocialPost(
  input: GetSocialPostInput,
  tx: Prisma.TransactionClient = prisma,
): Promise<SocialPostSummary> {
  await requireScopedProject(input, { client: tx });
  return mapSocialPost(await requireScopedPost(input, tx));
}

interface SocialPostMediaMutationInput {
  organizationId?: string | null;
  workspaceId: string;
  userId: string;
  projectId: string;
  postId?: string;
  socialConnectionId?: string | null;
  media?: readonly SocialPostMediaRef[];
  threadParts?: SocialPostThreadPartInput[];
}

function providerWithoutSocialConnection(
  post: { provider: string; socialConnectionId: string | null } | null,
  inputSocialConnectionId: string | null | undefined,
): SocialPostProvider {
  if (!post) return "x";
  // Keep the post's network unless an attached account is explicitly detached.
  if (
    inputSocialConnectionId === undefined ||
    (inputSocialConnectionId === null && post.socialConnectionId === null)
  ) {
    return requireProvider(post.provider);
  }
  return "x";
}

/** Resolves image adaptations before opening the mutation's database transaction. */
export async function prepareSocialPostMutationMedia<
  T extends SocialPostMediaMutationInput,
>(input: T): Promise<T> {
  if (
    input.media === undefined &&
    input.socialConnectionId === undefined &&
    !input.threadParts?.some((part) => part.media?.length)
  )
    return input;
  await requireScopedProject(input);
  const post = input.postId
    ? await prisma.socialPost.findUnique({
        where: {
          id: input.postId,
          projectId: input.projectId,
          workspaceId: input.workspaceId,
        },
        select: {
          id: true,
          provider: true,
          media: true,
          socialConnectionId: true,
        },
      })
    : null;
  if (input.postId && !post) throw notFound("Social post not found");
  const connectionId =
    input.socialConnectionId !== undefined
      ? input.socialConnectionId
      : post?.socialConnectionId;
  const provider = connectionId
    ? requireProvider(
        (await requireProjectConnection(input.projectId, connectionId, prisma))
          .provider,
      )
    : providerWithoutSocialConnection(post, input.socialConnectionId);
  const media =
    input.media ?? (post ? parseSocialPostMedia(post.media, post.id) : []);
  if (
    media.length === 0 &&
    input.media === undefined &&
    !input.threadParts?.some((part) => part.media?.length)
  )
    return input;
  const organizationId =
    input.organizationId !== undefined
      ? input.organizationId
      : (
          await prisma.workspace.findUniqueOrThrow({
            where: { id: input.workspaceId },
            select: { organizationId: true },
          })
        ).organizationId;
  const scope = { ...input, organizationId };
  return {
    ...input,
    media: await prepareSocialPostMedia(scope, provider, media),
    ...(input.threadParts
      ? {
          threadParts: await Promise.all(
            input.threadParts.map(async (part) => ({
              ...part,
              ...(part.media
                ? {
                    media: await prepareSocialPostMedia(
                      scope,
                      provider,
                      part.media,
                    ),
                  }
                : {}),
            })),
          ),
        }
      : {}),
  };
}

export async function createSocialPost(
  input: CreateSocialPostInput,
  tx: Prisma.TransactionClient = prisma,
): Promise<SocialPostSummary> {
  if (tx === prisma) {
    input = await prepareSocialPostMutationMedia(input);
    if (input.socialConnectionId) {
      input = {
        ...input,
        prefetchedXSubscriptions: await prefetchSocialPostXSubscriptions({
          projectId: input.projectId,
          workspaceId: input.workspaceId,
          socialConnectionId: input.socialConnectionId,
          requireOpenProject: Boolean(input.scheduledAt),
          prefetched: input.prefetchedXSubscriptions,
        }),
      };
    }
  }
  if ((input.scheduledAt || input.quotedPostId) && tx === prisma) {
    const post = await serializableTransaction(
      (tx) => createSocialPost(input, tx),
      "Project changed while scheduling a Social post",
    );
    await recordSocialStudioAdEvents({
      ...input,
      postId: post.id,
      type: "attached_to_post",
      media: post.media,
      threadParts: post.threadParts,
    });
    if (post.status === "SCHEDULED") {
      await recordSocialStudioAdEvents({
        ...input,
        postId: post.id,
        type: "scheduled",
        media: post.media,
        threadParts: post.threadParts,
      });
    }
    return post;
  }
  if (input.coworkerId && input.sokoBotId) {
    throw badRequest(
      "A social post cannot have both a Coworker and Soko Bot creator",
    );
  }
  const project = input.scheduledAt
    ? await requireLockedOpenProject(tx, input, {
        closedMessage: PROJECT_CLOSED_MESSAGE,
      })
    : await requireScopedProject(input, { client: tx });

  let connection: ConnectionCandidate | null = null;
  if (input.scheduledAt) {
    requireFutureScheduledAt(input.scheduledAt, project);
    connection = await requireActiveProjectConnection(
      input.projectId,
      input.socialConnectionId,
      tx,
      input.prefetchedXSubscriptions,
    );
  } else if (input.socialConnectionId) {
    connection = input.requireActiveConnection
      ? await requireActiveProjectConnection(
          input.projectId,
          input.socialConnectionId,
          tx,
          input.prefetchedXSubscriptions,
        )
      : await requireProjectConnection(
          input.projectId,
          input.socialConnectionId,
          tx,
          input.prefetchedXSubscriptions,
        );
  }

  const provider = connection?.provider ?? "x";
  const media = normalizeSocialPostMedia({
    userId: input.userId,
    organizationId: input.organizationId,
    provider,
    media: input.media ?? [],
  });
  const id = randomUUID();
  const tag = await cmoLinkTags(
    tx,
    { ...input, id },
    provider,
    Boolean(input.cmo),
  );
  const text = requireTextWithinLimit(
    tag(input.text),
    provider,
    media.length > 0,
    connection?.subscriptionType,
  );
  const firstComment = requireFirstCommentWithinLimit(
    input.firstComment && tag(input.firstComment, "comment"),
    provider,
    connection?.subscriptionType,
  );
  const threadParts = normalizeThreadParts({
    ...input,
    provider,
    threadParts: (input.threadParts ?? []).map((part, i) => ({
      ...part,
      text: tag(part.text, `thread${i + 1}`),
    })),
    subscriptionType: connection?.subscriptionType,
  });
  if (input.sokoBotId)
    requireBotFormatting(provider, {
      texts: [text, firstComment, ...threadParts.map((part) => part.text)],
      body: text,
      firstComment,
      linkInPost: input.linkInPost,
    });
  const scheduled = input.scheduledAt !== undefined;
  const planning = input.commercialJobId
    ? {
        id: input.commercialJobId,
        title: "Commercial",
        format: "commercial",
        commercialJobId: input.commercialJobId,
        textAuthored: true,
      }
    : null;
  if (planning)
    requireCompleteCmoPostMedia(
      { provider, marketingStrategyId: null, planning },
      media,
    );
  if (scheduled) {
    requireMediaRequirement(requireProvider(provider), media);
  }
  const agentDraft = Boolean(
    input.agent ||
      input.coworkerId ||
      input.sokoBotId ||
      (planning &&
        input.scheduledAt &&
        requiresChannelReview(
          await readChannelReviews(tx, input.projectId),
          provider,
          input.scheduledAt,
        )),
  );
  await requireSocialPostQuote(
    { ...input, provider, quotedPostId: input.quotedPostId ?? null },
    tx,
  );

  const post = await tx.socialPost.create({
    data: {
      ...(input.cmo ? { id } : {}),
      ...(planning ? { planning } : {}),
      projectId: input.projectId,
      workspaceId: input.workspaceId,
      socialConnectionId: connection?.id ?? null,
      provider,
      text,
      firstComment,
      media: mediaJson(media),
      quotedPostId: input.quotedPostId ?? null,
      ...(threadParts.length > 0
        ? { threadParts: { create: threadParts } }
        : {}),
      status: agentDraft ? "NEEDS_APPROVAL" : scheduled ? "SCHEDULED" : "DRAFT",
      scheduledAt: input.scheduledAt ?? null,
      timezone: input.timezone ?? null,
      creatorUserId: input.coworkerId || input.sokoBotId ? null : input.userId,
      creatorCoworkerId: input.coworkerId ?? null,
      creatorSokoBotId: input.sokoBotId ?? null,
      scheduledByUserId: scheduled ? input.userId : null,
      scheduledByCoworkerId: scheduled ? (input.coworkerId ?? null) : null,
    },
    include: socialPostInclude,
  });
  const summary = mapSocialPost(post);
  if (tx === prisma) {
    await recordSocialStudioAdEvents({
      ...input,
      postId: summary.id,
      type: "attached_to_post",
      media: summary.media,
      threadParts: summary.threadParts,
    });
  }
  return summary;
}

export async function updateSocialPost(
  input: UpdateSocialPostInput,
  tx: Prisma.TransactionClient = prisma,
): Promise<SocialPostSummary> {
  if (tx === prisma) {
    input = await prepareSocialPostMutationMedia(input);
    if (input.socialConnectionId !== null) {
      input = {
        ...input,
        prefetchedXSubscriptions: await prefetchSocialPostXSubscriptions({
          projectId: input.projectId,
          workspaceId: input.workspaceId,
          socialConnectionId: input.socialConnectionId,
          postId: input.postId,
          prefetched: input.prefetchedXSubscriptions,
        }),
      };
    }
    const previous =
      input.media !== undefined || input.threadParts !== undefined
        ? await getSocialPost(input).catch(() => undefined)
        : undefined;
    let quoteAudits: MovedQuoteAudit[] = [];
    const post = await serializableTransaction(async (innerTx) => {
      quoteAudits = [];
      return updateSocialPost(
        {
          ...input,
          onMovedQuotes: (audits) => {
            quoteAudits = audits;
          },
        },
        innerTx,
      );
    }, "Project changed while editing a Social post");
    if (quoteAudits.length > 0) input.onMovedQuotes?.(quoteAudits);
    if (previous) {
      await recordSocialStudioAdEvents({
        ...input,
        postId: post.id,
        type: "attached_to_post",
        media: post.media,
        threadParts: post.threadParts,
        previousMedia: previous.media,
        previousThreadParts: previous.threadParts,
      });
    }
    if (input.scheduledAt && post.status === "SCHEDULED") {
      await recordSocialStudioAdEvents({
        ...input,
        postId: post.id,
        type: "scheduled",
        media: post.media,
        threadParts: post.threadParts,
      });
    }
    return post;
  }
  const project = await requireScopedProject(input, { client: tx });
  const post = await requireScopedPost(input, tx);
  if (post.status === "SCHEDULED" || input.scheduledAt) {
    await requireLockedOpenProject(tx, input, {
      closedMessage: PROJECT_CLOSED_MESSAGE,
    });
  }
  if (hasStartedThread(post)) {
    throw conflict("A thread cannot be edited after publishing has started");
  }
  const repairingDisabledPost = canRepairDisabledPost(post);
  const repairingQuote =
    post.status === "FAILED" &&
    post.needsAttentionReason !== null &&
    input.quotedPostId !== undefined;
  if (
    !EDITABLE_STATUSES.includes(post.status) &&
    !repairingDisabledPost &&
    !repairingQuote
  ) {
    throw conflict(
      "Only a draft, scheduled, or needs-approval post can be edited",
    );
  }
  requireRevision(post, input.revision);
  const pinnedStrategyId = await requireExpectedStrategy(tx, post, input);
  if (input.scheduledAt) requireFutureScheduledAt(input.scheduledAt, project);

  const now = new Date();
  if (
    input.forbidOverdueScheduledReset &&
    !repairingDisabledPost &&
    post.status === "SCHEDULED" &&
    !input.scheduledAt &&
    (!post.scheduledAt ||
      post.scheduledAt.getTime() <= now.getTime() ||
      post.nextAttemptAt !== null)
  ) {
    throw new OverdueScheduledPostResetError();
  }

  const data: Prisma.SocialPostUncheckedUpdateManyInput = repairingDisabledPost
    ? {
        status: "DRAFT",
        scheduledAt: null,
        scheduledByUserId: null,
        scheduledByCoworkerId: null,
        nextAttemptAt: null,
        lastError: null,
        attemptCount: 0,
      }
    : post.status === "SCHEDULED"
      ? {
          scheduledByUserId: input.userId,
          scheduledByCoworkerId: input.coworkerId ?? null,
          lastError: null,
          attemptCount: 0,
          nextAttemptAt: null,
          // Past-due + attemptCount 0 is marked MISSED. Keep the slot due now.
          ...(post.scheduledAt && post.scheduledAt.getTime() < now.getTime()
            ? { scheduledAt: now }
            : {}),
        }
      : post.status === "FAILED" || post.status === "MISSED"
        ? { lastError: null, attemptCount: 0, nextAttemptAt: null }
        : {};
  // ADR 0077: an agent's edit never publishes on its own; a person approves it.
  if (input.agent || input.coworkerId) data.status = "NEEDS_APPROVAL";
  if (input.scheduledAt) data.scheduledAt = input.scheduledAt;
  if (input.timezone !== undefined) data.timezone = input.timezone;
  const currentProvider = requireProvider(post.provider);
  let provider = currentProvider;
  let subscriptionType = post.socialConnection?.subscriptionType;
  if (input.socialConnectionId === null) {
    if (post.status === "SCHEDULED") {
      throw badRequest("A scheduled post must keep a social connection");
    }
    data.socialConnectionId = null;
    provider = providerWithoutSocialConnection(post, null);
    subscriptionType = null;
  } else if (input.socialConnectionId !== undefined) {
    const connection =
      post.status === "SCHEDULED"
        ? await requireActiveProjectConnection(
            input.projectId,
            input.socialConnectionId,
            tx,
            input.prefetchedXSubscriptions,
          )
        : await requireProjectConnection(
            input.projectId,
            input.socialConnectionId,
            tx,
            input.prefetchedXSubscriptions,
          );
    data.socialConnectionId = connection.id;
    provider = requireProvider(connection.provider);
    subscriptionType = connection.subscriptionType;
  } else if (
    post.socialConnectionId &&
    post.socialConnection?.status !== "disconnected"
  ) {
    const connection =
      post.status === "SCHEDULED"
        ? await requireActiveProjectConnection(
            input.projectId,
            post.socialConnectionId,
            tx,
            input.prefetchedXSubscriptions,
          )
        : await requireProjectConnection(
            input.projectId,
            post.socialConnectionId,
            tx,
            input.prefetchedXSubscriptions,
          );
    subscriptionType = connection.subscriptionType;
  } else if (post.socialConnection) {
    requireSocialProviderEnabled(post.socialConnection.provider, post.project);
  }

  requireSocialProviderEnabled(provider, post.project);
  const providerChanged = provider !== currentProvider;
  if (providerChanged) {
    requireCompatibleCmoPostProvider(post, provider);
    data.provider = provider;
  }
  const previousMedia = parseSocialPostMedia(post.media, post.id);
  let media = previousMedia;
  if (input.media !== undefined) {
    media = normalizeSocialPostMedia({
      userId: input.userId,
      organizationId: input.organizationId,
      provider,
      media: input.media,
    });
    data.media = mediaJson(media);
  }
  const tag = await cmoLinkTags(
    tx,
    { ...post, scheduledAt: input.scheduledAt ?? post.scheduledAt },
    provider,
    Boolean(
      input.cmo || post.marketingStrategyId || trackedPostLinks(post).length,
    ),
  );
  const resolved = resolveSocialPostTextAndPlanning({
    post,
    currentProvider,
    provider,
    hasMedia: media.length > 0,
    mediaChanged:
      input.media !== undefined && mediaChanged(previousMedia, media),
    subscriptionType,
    nextText: input.text,
    tag,
  });
  const effective = {
    ...post,
    provider,
    planning: resolved.planning ?? post.planning,
  };
  const commercial = commercialJobIdOf(effective.planning);
  if (post.status === "SCHEDULED" || commercial) {
    const problem = cmoPostMediaProblem(effective, media);
    if (problem) {
      // Production can still append missing slides to a legacy schedule in place.
      if (
        commercial ||
        input.media === undefined ||
        input.scheduledAt ||
        input.socialConnectionId !== undefined ||
        cmoPostMediaProgress(effective, media) <=
          cmoPostMediaProgress(post, previousMedia)
      )
        throw conflict(problem);
      delete data.scheduledAt;
    }
    const due = input.scheduledAt ?? post.scheduledAt;
    if (
      post.status === "SCHEDULED" &&
      due &&
      (post.marketingStrategyId || commercial) &&
      requiresChannelReview(
        await readChannelReviews(tx, input.projectId),
        provider,
        due,
      )
    )
      data.status = "NEEDS_APPROVAL";
  }
  const text = resolved.text;
  if (
    resolved.textChanged ||
    input.media !== undefined ||
    input.socialConnectionId !== undefined ||
    providerChanged
  ) {
    data.text = text;
    if (resolved.planning !== undefined) {
      data.planning = jsonInput(resolved.planning);
    }
    if (input.media === undefined) {
      const validation = validateSocialPostMedia(provider, media);
      if (!validation.ok) {
        throw badRequest(mediaValidationMessage(provider, validation.reason));
      }
    }
    if (
      post.status === "SCHEDULED" ||
      post.status === "FAILED" ||
      post.status === "MISSED"
    ) {
      requireMediaRequirement(provider, media);
    }
  }

  const firstComment = requireFirstCommentWithinLimit(
    input.firstComment !== undefined
      ? input.firstComment && tag(input.firstComment, "comment")
      : post.firstComment && tag(post.firstComment, "comment"),
    provider,
    subscriptionType,
  );
  if (
    input.firstComment !== undefined ||
    firstComment !== post.firstComment ||
    providerChanged
  ) {
    data.firstComment = firstComment;
  }

  const threadParts =
    input.threadParts !== undefined
      ? normalizeThreadParts({
          ...input,
          provider,
          threadParts: input.threadParts.map((part, i) => ({
            ...part,
            text: tag(part.text, `thread${i + 1}`),
          })),
          subscriptionType,
        })
      : undefined;
  const threadChanges =
    threadParts === undefined
      ? storedThreadChanges(post, provider, tag, subscriptionType)
      : { deleteMany: {}, create: threadParts };
  if (
    input.sokoBotId &&
    (input.text !== undefined ||
      input.firstComment !== undefined ||
      input.threadParts !== undefined ||
      providerChanged)
  )
    requireBotFormatting(provider, {
      texts: [
        text,
        firstComment,
        ...(threadParts ?? post.threadParts).map((part) => part.text),
      ],
      body: text,
      firstComment,
      linkInPost: input.linkInPost,
      format: planningFormatOf(post.planning),
    });
  if (
    input.sokoBotId &&
    post.marketingStrategyId &&
    (input.text !== undefined || input.media !== undefined)
  )
    await requireOwnInMonth(
      tx,
      {
        id: post.id,
        marketingStrategyId: post.marketingStrategyId,
        planning: post.planning,
      },
      {
        text: input.text !== undefined ? text : null,
        media: input.media !== undefined ? media : [],
        allowMediaReuse: input.allowMonthMediaReuse,
      },
    );

  const quotedPostId =
    input.quotedPostId !== undefined ? input.quotedPostId : post.quotedPostId;
  await requireSocialPostQuote(
    {
      ...input,
      provider,
      quotedPostId,
      scheduledAt:
        post.status === "SCHEDULED" || input.scheduledAt
          ? data.scheduledAt instanceof Date
            ? data.scheduledAt
            : post.scheduledAt
          : null,
      needsAttentionReason:
        input.quotedPostId !== undefined ? null : post.needsAttentionReason,
    },
    tx,
  );
  if (input.quotedPostId !== undefined) {
    data.quotedPostId = quotedPostId;
    data.needsAttentionReason = null;
    data.lastError = null;
  }
  let movedQuotes: MovedSocialPostQuote[] = [];
  const quoteAudits: MovedQuoteAudit[] = [];
  if (providerChanged || data.scheduledAt instanceof Date) {
    movedQuotes = await moveSocialPostQuotes(
      post,
      {
        provider,
        scheduledAt:
          data.scheduledAt instanceof Date
            ? data.scheduledAt
            : post.scheduledAt,
      },
      tx,
      input.expectedQuoteRevisions ||
        input.onMovedQuotes ||
        input.allowedQuoteStatuses
        ? {
            ...(input.expectedQuoteRevisions
              ? { expectedQuoteRevisions: input.expectedQuoteRevisions }
              : {}),
            ...(input.onMovedQuotes
              ? { onMoved: (audit) => quoteAudits.push(audit) }
              : {}),
            ...(input.allowedQuoteStatuses
              ? { allowedStatuses: input.allowedQuoteStatuses }
              : {}),
          }
        : undefined,
    );
  }
  if (quoteAudits.length > 0) input.onMovedQuotes?.(quoteAudits);

  if (input.coAuthoredPlanning) {
    data.planning = jsonInput(input.coAuthoredPlanning(text));
  }
  const updated = await writeWithRevision(
    input,
    input.revision,
    {
      ...data,
      ...planningWithApplyOpId(data.planning ?? post.planning, input.applyOpId),
    },
    tx,
    pinnedStrategyId,
    threadChanges,
  );
  return { ...mapSocialPost(updated), movedQuotes };
}

export async function scheduleSocialPost(
  input: ScheduleSocialPostInput,
  tx: Prisma.TransactionClient = prisma,
): Promise<SocialPostSummary> {
  if (tx === prisma) {
    input = await prepareSocialPostMutationMedia(input);
    input = {
      ...input,
      prefetchedXSubscriptions: await prefetchSocialPostXSubscriptions({
        projectId: input.projectId,
        workspaceId: input.workspaceId,
        socialConnectionId: input.socialConnectionId,
        postId: input.postId,
        requireOpenProject: true,
        prefetched: input.prefetchedXSubscriptions,
      }),
    };
    const previous =
      input.media !== undefined
        ? await getSocialPost(input).catch(() => undefined)
        : undefined;
    let quoteAudits: MovedQuoteAudit[] = [];
    const post = await serializableTransaction(async (innerTx) => {
      quoteAudits = [];
      return scheduleSocialPost(
        {
          ...input,
          onMovedQuotes: (audits) => {
            quoteAudits = audits;
          },
        },
        innerTx,
      );
    }, "Project changed while scheduling a Social post");
    if (quoteAudits.length > 0) input.onMovedQuotes?.(quoteAudits);
    if (previous) {
      await recordSocialStudioAdEvents({
        ...input,
        postId: post.id,
        type: "attached_to_post",
        media: post.media,
        threadParts: post.threadParts,
        previousMedia: previous.media,
        previousThreadParts: previous.threadParts,
      });
    }
    if (post.status === "SCHEDULED") {
      await recordSocialStudioAdEvents({
        ...input,
        postId: post.id,
        type: "scheduled",
        media: post.media,
        threadParts: post.threadParts,
      });
    }
    return post;
  }
  const project = await requireLockedOpenProject(tx, input, {
    closedMessage: PROJECT_CLOSED_MESSAGE,
  });
  const post = await requireScopedPost(input, tx);
  if (!SCHEDULABLE_STATUSES.includes(post.status)) {
    throw conflict("This post can no longer be scheduled");
  }
  requireRevision(post, input.revision);
  requireNotHeldForReview(post);
  const pinnedStrategyId = await requireExpectedStrategy(tx, post, input);
  requireFutureScheduledAt(input.scheduledAt, project);
  if (post.publishingThreadPartPosition != null) {
    throw conflict(
      `Thread part ${post.publishingThreadPartPosition} has an unconfirmed publishing result. Check X before retrying to avoid a duplicate post.`,
    );
  }
  if (
    hasStartedThread(post) &&
    input.socialConnectionId &&
    input.socialConnectionId !== post.socialConnectionId
  ) {
    throw conflict(
      "A partially published thread must keep its original X account",
    );
  }
  const previousMedia = parseSocialPostMedia(post.media, post.id);
  const media = input.media ?? previousMedia;
  const currentProvider = requireProvider(post.provider);
  const connection = await requireActiveProjectConnection(
    input.projectId,
    input.socialConnectionId ?? post.socialConnectionId,
    tx,
    input.prefetchedXSubscriptions,
  );
  const provider = requireProvider(connection.provider);
  if (provider !== currentProvider)
    requireCompatibleCmoPostProvider(post, provider);
  requirePreparedSocialPostProvider(media, provider);
  const tag = await cmoLinkTags(
    tx,
    { ...post, scheduledAt: input.scheduledAt },
    provider,
    !post.publishedExternalId &&
      Boolean(post.marketingStrategyId || trackedPostLinks(post).length),
  );
  const threadChanges = storedThreadChanges(
    post,
    provider,
    tag,
    connection.subscriptionType,
  );
  let resolvedOnSchedule:
    | ReturnType<typeof resolveSocialPostTextAndPlanning>
    | undefined;
  if (!post.publishedExternalId) {
    const validation = validateSocialPostMedia(provider, media);
    if (!validation.ok) {
      throw badRequest(mediaValidationMessage(provider, validation.reason));
    }
    resolvedOnSchedule = resolveSocialPostTextAndPlanning({
      post,
      currentProvider,
      provider,
      hasMedia: media.length > 0,
      mediaChanged:
        input.media !== undefined && mediaChanged(previousMedia, media),
      subscriptionType: connection.subscriptionType,
      tag,
    });
    requireCompleteCmoPostMedia(
      {
        ...post,
        provider,
        planning: resolvedOnSchedule.planning ?? post.planning,
      },
      media,
    );
    requireMediaRequirement(provider, media);
  }
  const firstComment = requireFirstCommentWithinLimit(
    post.firstComment && tag(post.firstComment, "comment"),
    provider,
    connection.subscriptionType,
  );

  if (!post.publishedExternalId)
    await requireSocialPostQuote(
      {
        ...input,
        provider,
        quotedPostId: post.quotedPostId,
        needsAttentionReason: post.needsAttentionReason,
      },
      tx,
    );
  const quoteAudits: MovedQuoteAudit[] = [];
  const movedQuotes = await moveSocialPostQuotes(
    post,
    { provider, scheduledAt: input.scheduledAt },
    tx,
    input.expectedQuoteRevisions || input.onMovedQuotes
      ? {
          expectedQuoteRevisions: input.expectedQuoteRevisions,
          onMoved: (audit) => quoteAudits.push(audit),
        }
      : undefined,
  );
  if (quoteAudits.length > 0) input.onMovedQuotes?.(quoteAudits);

  return {
    ...mapSocialPost(
      await writeWithRevision(
        input,
        input.revision,
        {
          // ADR 0077: an agent's schedule waits for a person's approval.
          status:
            input.agent ||
            input.coworkerId ||
            post.status === "NEEDS_APPROVAL" ||
            ((post.marketingStrategyId || commercialJobIdOf(post.planning)) &&
              requiresChannelReview(
                await readChannelReviews(tx, input.projectId),
                provider,
                input.scheduledAt,
              ))
              ? "NEEDS_APPROVAL"
              : "SCHEDULED",
          scheduledAt: input.scheduledAt,
          timezone: input.timezone ?? post.timezone,
          socialConnectionId: connection.id,
          ...(input.media ? { media: mediaJson(media) } : {}),
          ...(provider !== currentProvider ? { provider } : {}),
          ...(firstComment !== post.firstComment ? { firstComment } : {}),
          ...(resolvedOnSchedule?.textChanged
            ? { text: resolvedOnSchedule.text }
            : {}),
          ...(resolvedOnSchedule?.planning !== undefined
            ? { planning: jsonInput(resolvedOnSchedule.planning) }
            : {}),
          scheduledByUserId: input.userId,
          scheduledByCoworkerId: input.coworkerId ?? null,
          lastError: null,
          needsAttentionReason: null,
          attemptCount: 0,
          nextAttemptAt: null,
          ...planningWithApplyOpId(
            resolvedOnSchedule?.planning ?? post.planning,
            input.applyOpId,
          ),
        },
        tx,
        pinnedStrategyId,
        threadChanges,
      ),
    ),
    movedQuotes,
  };
}

/**
 * Moves a waiting or scheduled post to another time and changes nothing
 * else: its status, approval, scheduler and words stay, so an approved post
 * is not sent back for review the way scheduling it again would. Posts that
 * quote it move with it. Runs inside the caller's transaction.
 */
export async function moveSocialPostTime(
  input: GetSocialPostInput & { revision: number; scheduledAt: Date },
  tx: Prisma.TransactionClient,
): Promise<SocialPostSummary> {
  const project = await requireLockedOpenProject(tx, input, {
    closedMessage: PROJECT_CLOSED_MESSAGE,
  });
  const post = await requireScopedPost(input, tx);
  if (post.status !== "SCHEDULED" && post.status !== "NEEDS_APPROVAL")
    throw conflict("Only a scheduled or waiting post can be moved");
  if (hasStartedThread(post) || post.publishingThreadPartPosition != null)
    throw conflict("A thread cannot be moved after publishing has started");
  requireRevision(post, input.revision);
  requireFutureScheduledAt(input.scheduledAt, project);
  await moveSocialPostQuotes(
    post,
    { provider: post.provider, scheduledAt: input.scheduledAt },
    tx,
  );
  return mapSocialPost(
    await writeWithRevision(
      input,
      input.revision,
      { scheduledAt: input.scheduledAt },
      tx,
    ),
  );
}

export async function resumeSocialPostThread(
  input: ResumeSocialPostThreadInput,
  tx: Prisma.TransactionClient = prisma,
): Promise<SocialPostSummary> {
  if (tx === prisma) {
    return serializableTransaction(
      (tx) => resumeSocialPostThread(input, tx),
      "Project changed while resuming a Social thread",
    );
  }
  await requireLockedOpenProject(tx, input, {
    closedMessage: PROJECT_CLOSED_MESSAGE,
  });
  const post = await requireScopedPost(input, tx);
  requireRevision(post, input.revision);
  if (
    input.confirmedNotPosted !== true ||
    post.status !== "FAILED" ||
    post.provider !== "x" ||
    post.threadParts.length === 0 ||
    post.publishingThreadPartPosition == null ||
    (post.leaseExpiresAt && post.leaseExpiresAt > new Date())
  ) {
    throw conflict(
      "Only a failed X thread with an unconfirmed part can be resumed",
    );
  }
  return mapSocialPost(
    await writeWithRevision(
      input,
      input.revision,
      { publishingThreadPartPosition: null },
      tx,
    ),
  );
}

export async function cancelSocialPost(
  input: CancelSocialPostInput,
  tx: Prisma.TransactionClient = prisma,
): Promise<SocialPostSummary> {
  if (tx === prisma) {
    let flaggedAudits: FlaggedQuoteAudit[] = [];
    const post = await serializableTransaction(async (innerTx) => {
      flaggedAudits = [];
      return cancelSocialPost(
        {
          ...input,
          onFlaggedQuotes: (audits) => {
            flaggedAudits = audits;
          },
        },
        innerTx,
      );
    }, "Post changed while cancelling a Social post");
    if (flaggedAudits.length > 0) input.onFlaggedQuotes?.(flaggedAudits);
    return post;
  }
  await requireScopedProject(input, { client: tx });
  const post = await requireScopedPost(input, tx);
  if (post.status === "CANCELED") {
    if (
      input.applyOpId &&
      socialPostPlanningSchema.safeParse(post.planning).data?.applyOpId !==
        input.applyOpId
    ) {
      throw conflict("This post was already canceled");
    }
    return mapSocialPost(post);
  }
  if (!CANCELABLE_STATUSES.includes(post.status)) {
    throw conflict(
      "Only a draft, scheduled, needs-approval, failed, or missed post can be canceled",
    );
  }
  requireRevision(post, input.revision);
  const pinnedStrategyId = await requireExpectedStrategy(tx, post, input);

  const canceled = await writeWithRevision(
    input,
    input.revision,
    {
      status: "CANCELED",
      canceledAt: new Date(),
      ...planningWithApplyOpId(post.planning, input.applyOpId),
    },
    tx,
    pinnedStrategyId,
  );
  const flaggedAudits: FlaggedQuoteAudit[] = [];
  await flagSocialPostQuotes(
    post.id,
    QUOTED_POST_CANCELLED,
    tx,
    input.expectedQuoteRevisions || input.onFlaggedQuotes
      ? {
          expectedQuoteRevisions: input.expectedQuoteRevisions,
          onFlagged: (audit) => flaggedAudits.push(audit),
        }
      : undefined,
  );
  if (flaggedAudits.length > 0) input.onFlaggedQuotes?.(flaggedAudits);
  return mapSocialPost(canceled);
}

/** The warnings a quote carries about the post it quotes. */
const QUOTE_WARNINGS: ReadonlySet<string> = new Set([
  QUOTED_POST_CANCELLED,
  QUOTED_POST_FAILED,
]);

/** The warning a quote needs for its quoted post's status; gone counts as cancelled. */
function quoteWarning(status: SocialPostStatus | null): string | null {
  if (status === null || status === "CANCELED") return QUOTED_POST_CANCELLED;
  if (status === "FAILED" || status === "MISSED") return QUOTED_POST_FAILED;
  return null;
}

export interface RestoreCanceledSocialPostInput extends CancelSocialPostInput {
  organizationId?: string | null;
  /** The status it had before the cancel: any status a cancel accepts. */
  status: "DRAFT" | "NEEDS_APPROVAL" | "SCHEDULED" | "FAILED" | "MISSED";
  /** The time it was planned at before the cancel. */
  scheduledAt: Date | null;
  timezone?: string;
  /** A FAILED or MISSED post's diagnostics, so it comes back as it was. */
  diagnostics?: {
    lastError: string | null;
    needsAttentionReason: string | null;
  };
  /**
   * When CMO rollback restores every logged dependent quote directly from its
   * own receipt inside the same transaction, skip the draft-only bulk reset so
   * logged revisions stay exact and owner-edited drafts are never overwritten.
   */
  skipDependentQuoteReset?: boolean;
  /** Pre-resolved X subscription tiers keyed by connection id (resolved outside any DB transaction). */
  prefetchedXSubscriptions?: PrefetchedXSubscriptions;
}

/**
 * Takes back a cancel (an owner's change undone, cmo-v25), in one
 * transaction: the post comes back with the status it had at its planned
 * time, under the revision the cancel left; a scheduled one is scheduled
 * again through `scheduleSocialPost` on the same transaction, so a refused
 * schedule leaves it cancelled and the retry intact. A draft quoting it
 * loses the flag the cancel set; a quote the cancel failed keeps its
 * reason, never a FAILED row without one.
 */
export async function restoreCanceledSocialPost(
  input: RestoreCanceledSocialPostInput,
  tx: Prisma.TransactionClient = prisma,
): Promise<SocialPostSummary> {
  if (input.status === "SCHEDULED" && !input.scheduledAt)
    throw conflict("A scheduled post is restored at its time");
  if (tx === prisma) {
    if (input.status === "SCHEDULED") {
      input = {
        ...input,
        prefetchedXSubscriptions: await prefetchSocialPostXSubscriptions({
          projectId: input.projectId,
          workspaceId: input.workspaceId,
          postId: input.postId,
          requireOpenProject: true,
          prefetched: input.prefetchedXSubscriptions,
        }),
      };
    }
    const post = await serializableTransaction(
      (innerTx) => restoreCanceledSocialPost(input, innerTx),
      "Post changed while restoring a Social post",
    );
    if (post.status === "SCHEDULED")
      await recordSocialStudioAdEvents({
        ...input,
        postId: post.id,
        type: "scheduled",
        media: post.media,
        threadParts: post.threadParts,
      });
    return post;
  }
  if (input.status === "SCHEDULED")
    await requireLockedOpenProject(tx, input, {
      closedMessage: PROJECT_CLOSED_MESSAGE,
    });
  else await requireScopedProject(input, { client: tx });
  const post = await requireScopedPost(input, tx);
  if (post.status !== "CANCELED")
    throw conflict("Only a canceled post can be restored");
  requireRevision(post, input.revision);
  // A quote carries the warning its quoted post's state calls for now:
  // still cancelled, failed, or none, so a flag from a cancel since taken
  // back never blocks it, and one that still holds is never dropped. A
  // quote whose quoted post was deleted keeps its warning until the owner
  // detaches or replaces the quote.
  const target = post.quotedPostId
    ? await tx.socialPost.findUnique({
        where: { id: post.quotedPostId },
        select: { status: true },
      })
    : null;
  const settled = input.status === "FAILED" || input.status === "MISSED";
  const own = (settled && input.diagnostics) || {
    lastError: post.lastError,
    needsAttentionReason: post.needsAttentionReason,
  };
  const quoteFlagged =
    own.needsAttentionReason !== null &&
    QUOTE_WARNINGS.has(own.needsAttentionReason);
  const warning = post.quotedPostId
    ? quoteWarning(target?.status ?? null)
    : quoteFlagged
      ? own.needsAttentionReason
      : null;
  if (warning === QUOTED_POST_CANCELLED && input.status === "SCHEDULED")
    throw conflict(
      "The post it quotes is cancelled; restore that post first, then schedule this one",
    );
  const stale = quoteFlagged && post.quotedPostId !== null;
  const restored = await writeWithRevision(
    input,
    input.revision,
    {
      status: input.status === "SCHEDULED" ? "DRAFT" : input.status,
      canceledAt: null,
      scheduledAt: input.scheduledAt,
      ...(input.timezone ? { timezone: input.timezone } : {}),
      ...(warning
        ? {
            needsAttentionReason: warning,
            lastError:
              warning === own.needsAttentionReason ? own.lastError : warning,
          }
        : stale
          ? { needsAttentionReason: null, lastError: null }
          : settled
            ? own
            : {}),
    },
    tx,
  );
  // Quotes of this post: the cancel's flag becomes what its status now
  // calls for: none once it is back, the failure's once it failed.
  if (!input.skipDependentQuoteReset) {
    const dependents = quoteWarning(input.status);
    await tx.socialPost.updateMany({
      where: {
        quotedPostId: post.id,
        needsAttentionReason: QUOTED_POST_CANCELLED,
        status: { in: ["DRAFT", "NEEDS_APPROVAL"] },
      },
      data: {
        needsAttentionReason: dependents,
        lastError: dependents,
        revision: { increment: 1 },
      },
    });
  }
  if (input.status !== "SCHEDULED" || !input.scheduledAt)
    return mapSocialPost(restored);
  return scheduleSocialPost(
    {
      projectId: input.projectId,
      workspaceId: input.workspaceId,
      userId: input.userId,
      organizationId: input.organizationId,
      ...(input.coworkerId ? { coworkerId: input.coworkerId } : {}),
      postId: restored.id,
      revision: restored.revision,
      scheduledAt: input.scheduledAt,
      ...(input.timezone ? { timezone: input.timezone } : {}),
      ...(input.prefetchedXSubscriptions
        ? { prefetchedXSubscriptions: input.prefetchedXSubscriptions }
        : {}),
    },
    tx,
  );
}

export interface CreatePlannedSocialPostInput
  extends ProjectScope,
    WorkspaceOwnerScope {
  userId: string;
  /** The strategy version whose calendar plans it. */
  marketingStrategyId: string;
  provider: string;
  socialConnectionId: string | null;
  /** Its planned time; it stays a draft until production schedules it. */
  plannedAt: Date;
  timezone: string;
  planning: SocialPostPlanning;
  /** Optional approved wording from the calendar entry; clipped to provider limits when non-empty. */
  text?: string;
  /** The owner's change op that makes it: a retry finds it instead of making another. */
  applyOpId: string;
  /**
   * Approved base strategy whose non-canceled main posts must not already hold
   * `planning.id` (prevents duplicate active drafts if production raced an apply).
   */
  baseMarketingStrategyId?: string;
  /**
   * Whether `marketingStrategyId` and `baseMarketingStrategyId` belong to the
   * same plan month.
   */
  baseStrategySameMonth?: boolean;
  /** Target month (`YYYY-MM`) of `marketingStrategyId`, for cross-month delivery checks. */
  targetMonth?: string;
  /** Pre-resolved X subscription tiers keyed by connection id (resolved outside any DB transaction). */
  prefetchedXSubscriptions?: PrefetchedXSubscriptions;
}

/**
 * Thrown when `createPlannedSocialPost` detects that a concurrent writer
 * already materialized a non-canceled main post for the same entry. Intentionally
 * carries no HTTP refusal status so `applyCmoChange` rolls back instead of
 * soft-refusing and committing a stale draft.
 */
export class PlannedSocialPostEntryExistsError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PlannedSocialPostEntryExistsError";
  }
}

/**
 * A calendar entry's post, made as a draft at its planned time, its words
 * the supplied entry draft (clipped to provider limits) or the entry's
 * placeholder, for production to write and schedule. Made once per op: a
 * retry of the same op returns the post it made, whatever was written on it
 * since.
 */
export async function createPlannedSocialPost(
  input: CreatePlannedSocialPostInput,
): Promise<SocialPostSummary> {
  const prefetchedXSubscriptions =
    input.socialConnectionId && input.text
      ? await prefetchSocialPostXSubscriptions({
          projectId: input.projectId,
          workspaceId: input.workspaceId,
          socialConnectionId: input.socialConnectionId,
          prefetched: input.prefetchedXSubscriptions,
        })
      : input.prefetchedXSubscriptions;
  return serializableTransaction(async (tx) => {
    await requireScopedProject(input, { client: tx });
    if (input.baseMarketingStrategyId) {
      await tx.$executeRaw`SELECT 1 FROM ${sharedTable("project")} WHERE id = ${input.projectId}::uuid FOR UPDATE`;
    }
    const made = await tx.socialPost.findFirst({
      where: {
        projectId: input.projectId,
        provider: input.provider,
        planning: { path: ["applyCreateOpId"], equals: input.applyOpId },
      },
      include: socialPostInclude,
    });
    if (made) return mapSocialPost(made);
    if (input.baseMarketingStrategyId && !input.planning.videoOf) {
      const sameMonth = input.baseStrategySameMonth ?? true;
      const targetDestKey = cmoPostDestinationKey(
        input.planning.id,
        input.provider,
        input.planning.format,
      );
      const existingOnCandidate = await tx.socialPost.findMany({
        where: {
          projectId: input.projectId,
          marketingStrategyId: input.marketingStrategyId,
          status: { not: "CANCELED" },
          planning: { path: ["id"], equals: input.planning.id },
        },
        select: { provider: true, planning: true },
      });
      const candidateDup = existingOnCandidate.some((row) => {
        const parsed = socialPostPlanningSchema.safeParse(row.planning).data;
        return Boolean(
          parsed &&
            !parsed.videoOf &&
            parsed.id === input.planning.id &&
            cmoPostDestinationKey(parsed.id, row.provider, parsed.format) ===
              targetDestKey,
        );
      });
      const blocked = candidateDup
        ? null
        : await loadBlockedCandidateMonthPosts(tx, {
            projectId: input.projectId,
            baseVersionId: input.baseMarketingStrategyId,
            candidateId: input.marketingStrategyId,
            targetMonth: input.targetMonth,
            sameMonth,
            timeZone: input.timezone,
          });
      if (
        candidateDup ||
        blocked?.unpublishedEntryIds.has(input.planning.id) ||
        blocked?.destinationKeys.has(targetDestKey)
      ) {
        throw new PlannedSocialPostEntryExistsError(
          `Entry ${input.planning.id} already has an active post on the approved month`,
        );
      }
    }
    const connection = input.socialConnectionId
      ? await requireProjectConnection(
          input.projectId,
          input.socialConnectionId,
          tx,
          prefetchedXSubscriptions,
        )
      : null;
    if (connection && connection.provider !== input.provider)
      throw conflict("That connection is on another network");
    const scopedProvider = requireProvider(input.provider);
    const id = randomUUID();
    const tag = await cmoLinkTags(
      tx,
      { id, projectId: input.projectId, scheduledAt: input.plannedAt },
      scopedProvider,
      Boolean(input.text?.includes("://")),
    );
    const suppliedText = input.text && tag(input.text.trim());
    if (suppliedText) {
      const limit = socialPostTextLimit(
        scopedProvider,
        connection?.subscriptionType,
      );
      if (socialPostTextLength(scopedProvider, suppliedText) > limit) {
        throw unprocessableEntity(
          `Text must be at most ${limit.toLocaleString("en-US")} characters for ${socialPostProviderLabel(scopedProvider)}`,
        );
      }
    }
    const { textAuthored: _ignoredAuthored, ...basePlanning } = input.planning;
    const post = await tx.socialPost.create({
      data: {
        projectId: input.projectId,
        workspaceId: input.workspaceId,
        id,
        marketingStrategyId: input.marketingStrategyId,
        socialConnectionId: connection?.id ?? null,
        provider: scopedProvider,
        text: suppliedText
          ? suppliedText
          : placeholderText(input.planning, scopedProvider),
        status: "DRAFT",
        scheduledAt: input.plannedAt,
        timezone: input.timezone,
        creatorUserId: input.userId,
        planning: jsonInput({
          ...basePlanning,
          ...(suppliedText ? { textAuthored: true } : {}),
          applyOpId: input.applyOpId,
          applyCreateOpId: input.applyOpId,
        }),
      },
      include: socialPostInclude,
    });
    return mapSocialPost(post);
  }, "Project changed while planning a Social post");
}

export interface PlanSocialPostInput extends ProjectScope {
  postId: string;
  revision: number;
  planning: SocialPostPlanning;
  /** The owner's change op that writes it, kept on the plan as its mark. */
  applyOpId: string;
  /** A written post's words are to be written again for the new plan. */
  rewrite?: boolean;
  /**
   * Expected revisions for linked videoOf copies, carried forward from earlier
   * ops in the same apply: if a copy was edited meanwhile, refuse with 409
   * instead of overwriting the intervening edit.
   */
  expectedCopyRevisions?: Readonly<Record<string, number>>;
  /**
   * Optional strategy IDs searched for linked videoOf copies (defaults to the
   * parent post's strategy; includes actionable prior same-month strategies so
   * recovered archived copies stay in sync with talking-video updates).
   */
  copyStrategyIds?: readonly string[];
  /**
   * Optional allowed providers (lowercased) for linked copies recovered from
   * archived prior strategies (`marketingStrategyId !== post.marketingStrategyId`),
   * matching the approved base entry's `alsoOn` targets so unrelated dropped-channel
   * retries on archived strategies are never touched or treated as conflicts.
   */
  allowedArchivedCopyProviders?: readonly string[];
}

function holdForProduction(status: SocialPostStatus) {
  return {
    status: status === "NEEDS_APPROVAL" ? "NEEDS_APPROVAL" : "DRAFT",
    scheduledByUserId: null,
    scheduledByCoworkerId: null,
    nextAttemptAt: null,
  } as const;
}

/**
 * Writes a post's plan, revision-checked: only while it has not gone out.
 * - an unwritten post's placeholder follows the new plan;
 * - a rewrite takes a written post back to an unwritten draft at its time;
 * - a talking video that now speaks other words (or with another presenter
 *   or voice) loses its recording, and so does each copy of it on other
 *   networks that still holds one, even when the post itself has none left,
 *   so production records it again; other plan changes keep it.
 * The op that made the post stays on its plan. The copies it changed come
 * back with what they were, so the change can be taken back.
 */
export async function planSocialPost(
  input: PlanSocialPostInput,
): Promise<PlannedSocialPost> {
  return serializableTransaction(async (tx) => {
    await requireScopedProject(input, { client: tx });
    const post = await requireScopedPost(input, tx);
    if (!EDITABLE_STATUSES.includes(post.status) || post.leaseToken)
      throw conflict("Only a post that has not gone out can be planned again");
    requireRevision(post, input.revision);
    const stored = socialPostPlanningSchema.safeParse(post.planning).data;
    if (commercialJobIdOf(post.planning))
      throw conflict("A commercial cannot be replanned as a strategy post.");
    const planning = cleanCmoFormatChange(
      stored,
      input.planning,
      post.provider,
    );
    const limit = cmoSlideLimitProblem({ ...planning, channel: post.provider });
    if (limit) throw badRequest(limit);
    // A post without a plan holds the words someone wrote.
    const written = !stored || postWritten(post, stored);
    const rewrite = Boolean(input.rewrite) && written;
    const spoken = spokenChanged(stored, planning);
    const media = parseSocialPostMedia(post.media, post.id);
    const incomplete = cmoPostMediaProblem({ ...post, planning }, media);
    const clearMedia =
      (spoken && media.length > 0) ||
      cmoFormatInvalidatesMedia(stored, planning, post.provider, media);
    const { textAuthored: _ignoredAuthored, ...nextPlanning } = planning;
    const held = heldHumanReview(post.planning);
    const planned = await writeWithRevision(
      input,
      input.revision,
      {
        planning: jsonInput({
          ...nextPlanning,
          // A replan drops an old review, never the one holding it for Alexa.
          ...(held
            ? { humanReview: held }
            : clearMedia || incomplete
              ? { humanReview: null }
              : {}),
          ...(written && !rewrite ? { textAuthored: true } : {}),
          applyOpId: input.applyOpId,
          applyCreateOpId: stored?.applyCreateOpId,
        }),
        ...(!written || rewrite
          ? { text: placeholderText(input.planning, post.provider) }
          : {}),
        ...(rewrite || clearMedia || (incomplete && post.status === "SCHEDULED")
          ? holdForProduction(post.status)
          : {}),
        ...(clearMedia ? { media: [] } : {}),
      },
      tx,
    );
    const copies =
      spoken && stored && post.marketingStrategyId
        ? await respeakCopies(
            tx,
            input.copyStrategyIds && input.copyStrategyIds.length > 0
              ? input.copyStrategyIds
              : [post.marketingStrategyId],
            stored.id,
            planning,
            input.applyOpId,
            input.expectedCopyRevisions,
            input.allowedArchivedCopyProviders,
          )
        : [];
    return { ...mapSocialPost(planned), copies };
  }, "Project changed while planning a Social post");
}

/** A copy a plan write changed: what it was, and its revision after. */
export interface ChangedSocialPostCopy {
  postId: string;
  prior: {
    status: SocialPostStatus;
    media: Prisma.JsonValue;
    planning: Prisma.JsonValue;
    /** Who scheduled it and when the publisher may retry: a rewrite clears both. */
    scheduledByUserId: string | null;
    scheduledByCoworkerId: string | null;
    nextAttemptAt: Date | null;
    lastError: string | null;
    needsAttentionReason: string | null;
    revision: number;
  };
  revision: number;
}

export type PlannedSocialPost = SocialPostSummary & {
  copies: ChangedSocialPostCopy[];
};

/**
 * A talking video's copies speak its words: they take the new ones, and a
 * copy holding a recording of the old ones loses it. Only its own month's
 * copies: entry ids repeat from month to month.
 */
async function respeakCopies(
  tx: Prisma.TransactionClient,
  marketingStrategyIds: readonly string[],
  entryId: string,
  spoken: Pick<SocialPostPlanning, "script" | "presenter" | "voice">,
  applyOpId: string,
  expectedCopyRevisions?: Readonly<Record<string, number>>,
  allowedArchivedCopyProviders?: readonly string[],
): Promise<ChangedSocialPostCopy[]> {
  const strategyIds = [...new Set(marketingStrategyIds)];
  const primaryStrategyId = strategyIds[0];
  if (!primaryStrategyId) return [];
  const rawCopies = await tx.socialPost.findMany({
    where: {
      marketingStrategyId:
        strategyIds.length === 1 ? strategyIds[0] : { in: strategyIds },
      planning: { path: ["videoOf"], equals: entryId },
      status: { in: [...EDITABLE_STATUSES] },
      leaseToken: null,
    },
    orderBy: [{ id: "asc" }],
    select: {
      id: true,
      marketingStrategyId: true,
      provider: true,
      status: true,
      media: true,
      planning: true,
      scheduledByUserId: true,
      scheduledByCoworkerId: true,
      nextAttemptAt: true,
      lastError: true,
      needsAttentionReason: true,
      revision: true,
    },
  });
  let copies = rawCopies;
  if (strategyIds.length > 1) {
    const allowedArchived = new Set(
      (allowedArchivedCopyProviders ?? []).map((p) => p.toLowerCase()),
    );
    const primaryProviders = new Set<string>();
    for (const row of rawCopies) {
      if (row.marketingStrategyId === primaryStrategyId) {
        primaryProviders.add(row.provider.toLowerCase());
      }
    }
    const seenArchivedProviders = new Set<string>();
    copies = rawCopies.filter((row) => {
      if (row.marketingStrategyId === primaryStrategyId) return true;
      const provider = row.provider.toLowerCase();
      if (
        !allowedArchived.has(provider) ||
        primaryProviders.has(provider) ||
        seenArchivedProviders.has(provider)
      ) {
        return false;
      }
      seenArchivedProviders.add(provider);
      return true;
    });
  }
  const changed: ChangedSocialPostCopy[] = [];
  for (const copy of copies) {
    if (expectedCopyRevisions !== undefined) {
      const expectedRevision = expectedCopyRevisions[copy.id];
      if (
        expectedRevision === undefined ||
        copy.revision !== expectedRevision
      ) {
        throw conflict(REVISION_CONFLICT_MESSAGE, {
          kind: CORE_API_ERROR_KINDS.SOCIAL_POST_REVISION_CONFLICT,
        });
      }
    }
    const expectedRevision = expectedCopyRevisions?.[copy.id];
    const planning = socialPostPlanningSchema.safeParse(copy.planning).data;
    const recorded = parseSocialPostMedia(copy.media, copy.id).length > 0;
    const written = await tx.socialPost.updateMany({
      where: { id: copy.id, revision: expectedRevision ?? copy.revision },
      data: {
        ...(recorded ? { ...holdForProduction(copy.status), media: [] } : {}),
        planning: jsonInput({
          ...planning,
          ...(recorded ? { humanReview: heldHumanReview(copy.planning) } : {}),
          script: spoken.script,
          presenter: spoken.presenter,
          voice: spoken.voice,
          applyOpId,
        }),
        revision: { increment: 1 },
      },
    });
    if (written.count === 0) {
      if (expectedCopyRevisions !== undefined) {
        throw conflict(REVISION_CONFLICT_MESSAGE, {
          kind: CORE_API_ERROR_KINDS.SOCIAL_POST_REVISION_CONFLICT,
        });
      }
      continue;
    }
    const {
      id,
      marketingStrategyId: _marketingStrategyId,
      provider: _provider,
      revision,
      ...prior
    } = copy;
    changed.push({
      postId: id,
      prior: { ...prior, revision },
      revision: revision + 1,
    });
  }
  return changed;
}

export async function approveSocialPost(
  input: ApproveSocialPostInput,
  tx: Prisma.TransactionClient = prisma,
): Promise<SocialPostSummary> {
  if (tx === prisma) {
    const post = await serializableTransaction(
      (tx) => approveSocialPost(input, tx),
      "Project changed while approving a Social post",
    );
    if (post.status === "SCHEDULED") {
      await recordSocialStudioAdEvents({
        ...input,
        postId: post.id,
        type: "scheduled",
        media: post.media,
        threadParts: post.threadParts,
      });
    }
    return post;
  }
  const project = await requireLockedOpenProject(tx, input, {
    closedMessage: PROJECT_CLOSED_MESSAGE,
  });
  const post = await requireScopedPost(input, tx);
  if (post.status !== "NEEDS_APPROVAL") {
    throw conflict("Only a post that needs approval can be approved");
  }
  requireRevision(post, input.revision);
  requireNotHeldForReview(post);
  if (
    (post.marketingStrategyId || commercialJobIdOf(post.planning)) &&
    post.project.workspace.organization
  ) {
    const role = await organizationRoleInWorkspace(
      input.userId,
      input.workspaceId,
      tx,
    );
    if (!role || !isOrganizationOwnerOrAdmin(role))
      throw forbidden("Only an owner or admin can approve this post.");
  }
  const provider = requireProvider(post.provider);
  requireSocialProviderEnabled(post.provider, post.project);
  if (post.socialConnection) {
    requireSocialProviderEnabled(post.socialConnection.provider, post.project);
  }
  const media = parseSocialPostMedia(post.media, post.id);
  requireCompleteCmoPostMedia(post, media);
  requireMediaRequirement(provider, media);
  const validation = validateSocialPostMedia(provider, media);
  if (!validation.ok)
    throw badRequest(mediaValidationMessage(provider, validation.reason));
  const due = post.scheduledAt;
  // A test copy's approved post sooner than its floor stays a draft.
  const schedule =
    due != null &&
    due.getTime() >=
      Date.now() + scheduleLeadMs(project, SOCIAL_POST_MIN_SCHEDULE_LEAD_MS);
  if (schedule) {
    await requireActiveProjectConnection(
      input.projectId,
      post.socialConnectionId,
      tx,
    );
    await requireSocialPostQuote(
      {
        ...input,
        provider: post.provider,
        quotedPostId: post.quotedPostId,
        needsAttentionReason: post.needsAttentionReason,
        scheduledAt: due,
      },
      tx,
    );
  }

  const approved = await writeWithRevision(
    input,
    input.revision,
    {
      status: schedule ? "SCHEDULED" : "DRAFT",
      ...(schedule
        ? {
            scheduledByUserId: input.userId,
            scheduledByCoworkerId: null,
          }
        : {}),
    },
    tx,
  );
  if (!schedule) await flagSocialPostQuotes(post.id, QUOTED_POST_CANCELLED, tx);
  return mapSocialPost(approved);
}

export async function rejectSocialPost(
  input: RejectSocialPostInput,
  tx: Prisma.TransactionClient = prisma,
): Promise<SocialPostSummary> {
  if (tx === prisma) {
    return serializableTransaction(
      (tx) => rejectSocialPost(input, tx),
      "Post changed while rejecting a Social post",
    );
  }
  await requireScopedProject(input, { client: tx });
  const post = await requireScopedPost(input, tx);
  if (post.status !== "NEEDS_APPROVAL") {
    throw conflict("Only a post that needs approval can be rejected");
  }
  requireRevision(post, input.revision);

  const rejected = await writeWithRevision(
    input,
    input.revision,
    {
      status: "CANCELED",
      canceledAt: new Date(),
    },
    tx,
  );
  await flagSocialPostQuotes(post.id, QUOTED_POST_CANCELLED, tx);
  return mapSocialPost(rejected);
}

export async function duplicateSocialPost(
  input: DuplicateSocialPostInput,
  tx: Prisma.TransactionClient = prisma,
): Promise<SocialPostSummary> {
  const prefetchedXSubscriptions =
    tx === prisma
      ? await prefetchSocialPostXSubscriptions({
          projectId: input.projectId,
          workspaceId: input.workspaceId,
          postId: input.postId,
          prefetched: input.prefetchedXSubscriptions,
        })
      : input.prefetchedXSubscriptions;
  await requireScopedProject(input, { client: tx });
  const source = await requireScopedPost(input, tx);
  if (!DUPLICATABLE_STATUSES.includes(source.status)) {
    throw conflict(
      "Only a published, failed, or missed post can be duplicated",
    );
  }

  const provider = requireProvider(source.provider);
  requireSocialProviderEnabled(provider, source.project);
  if (source.socialConnection) {
    requireSocialProviderEnabled(
      source.socialConnection.provider,
      source.project,
    );
  }
  const media = normalizeSocialPostMedia({
    userId: input.userId,
    organizationId: input.organizationId,
    provider,
    media: parseSocialPostMedia(source.media, source.id),
  });
  const connection =
    source.socialConnection && source.socialConnection.status !== "disconnected"
      ? await requireProjectConnection(
          input.projectId,
          source.socialConnection.id,
          tx,
          prefetchedXSubscriptions,
        )
      : null;
  const id = randomUUID();
  const tracked = Boolean(
    source.marketingStrategyId || trackedPostLinks(source).length,
  );
  const tag = await cmoLinkTags(
    tx,
    { id, projectId: input.projectId },
    provider,
    tracked,
  );
  const text = requireTextWithinLimit(
    tag(source.text),
    provider,
    media.length > 0,
    connection?.subscriptionType,
  );
  const threadParts = normalizeThreadParts({
    ...input,
    provider,
    threadParts: source.threadParts.map((part, i) => ({
      text: tag(part.text, `thread${i + 1}`),
      media: parseSocialPostMedia(part.media, part.id),
    })),
    subscriptionType: connection?.subscriptionType,
  });
  requireMediaRequirement(provider, media);
  const firstComment = requireFirstCommentWithinLimit(
    source.firstComment && tag(source.firstComment, "comment"),
    provider,
    connection?.subscriptionType,
  );

  const post = await tx.socialPost.create({
    data: {
      projectId: input.projectId,
      workspaceId: input.workspaceId,
      socialConnectionId: connection?.id ?? null,
      provider,
      text,
      firstComment,
      ...(tracked ? { id } : {}),
      quotedPostId: source.quotedPostId,
      needsAttentionReason: source.needsAttentionReason,
      media: mediaJson(media),
      ...(threadParts.length > 0
        ? { threadParts: { create: threadParts } }
        : {}),
      status: input.agent || input.coworkerId ? "NEEDS_APPROVAL" : "DRAFT",
      creatorUserId: input.coworkerId ? null : input.userId,
      creatorCoworkerId: input.coworkerId ?? null,
    },
    include: socialPostInclude,
  });
  return mapSocialPost(post);
}

const DAY_MS = 86_400_000;

export async function recycleSocialAccountPost(
  input: RecycleSocialAccountPostInput,
  tx: Prisma.TransactionClient = prisma,
): Promise<SocialPostSummary> {
  if (tx === prisma) {
    input = {
      ...input,
      prefetchedXSubscriptions: await prefetchSocialPostXSubscriptions({
        projectId: input.projectId,
        workspaceId: input.workspaceId,
        accountPostId: input.accountPostId,
        requireOpenProject: Boolean(input.delayDays),
        prefetched: input.prefetchedXSubscriptions,
      }),
    };
  }
  if (input.delayDays && tx === prisma) {
    return serializableTransaction(
      (tx) => recycleSocialAccountPost(input, tx),
      "Project changed while scheduling a Social post",
    );
  }
  if (input.delayDays) {
    await requireLockedOpenProject(tx, input, {
      closedMessage: PROJECT_CLOSED_MESSAGE,
    });
  } else {
    await requireScopedProject(input, { client: tx });
  }
  const accountPost = await tx.socialAccountPost.findFirst({
    where: {
      id: input.accountPostId,
      connection: {
        projectId: input.projectId,
        project: { workspaceId: input.workspaceId },
      },
    },
    include: {
      connection: {
        select: {
          id: true,
          status: true,
          provider: true,
          project: { select: socialProviderProjectSelect },
        },
      },
    },
  });
  if (!accountPost) {
    throw notFound("Performance post not found");
  }
  requireSocialProviderEnabled(
    accountPost.connection.provider,
    accountPost.connection.project,
  );

  const match = await tx.socialPost.findFirst({
    where: {
      projectId: input.projectId,
      workspaceId: input.workspaceId,
      publishedExternalId: accountPost.externalId,
      status: { in: [...DUPLICATABLE_STATUSES] },
    },
    select: { id: true },
  });

  let post: SocialPostSummary;
  if (match) {
    post = await duplicateSocialPost({ ...input, postId: match.id }, tx);
  } else if (!accountPost.text.trim()) {
    throw badRequest("This post has no text to reshare");
  } else {
    post = await createSocialPost(
      {
        ...input,
        text: accountPost.text,
        socialConnectionId: accountPost.connection.id,
      },
      tx,
    );
  }

  if (!input.delayDays) return post;
  if (!input.timezone) {
    throw badRequest("timezone is required when scheduling");
  }
  return scheduleSocialPost(
    {
      projectId: input.projectId,
      workspaceId: input.workspaceId,
      userId: input.userId,
      coworkerId: input.coworkerId,
      agent: input.agent,
      postId: post.id,
      scheduledAt: new Date(Date.now() + input.delayDays * DAY_MS),
      timezone: input.timezone,
      socialConnectionId:
        post.socialConnection?.id ?? accountPost.connection.id,
      revision: post.revision,
      ...(input.prefetchedXSubscriptions
        ? { prefetchedXSubscriptions: input.prefetchedXSubscriptions }
        : {}),
    },
    tx,
  );
}
