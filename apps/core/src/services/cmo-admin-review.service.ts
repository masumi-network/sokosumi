import {
  Prisma,
  type ProjectImageJobStatus,
  type SocialPostStatus,
} from "@sokosumi/database";
import { sharedTable, sharedType } from "@sokosumi/database/sql-tables";
import {
  type MarketingStrategyPlan,
  SOCIAL_POST_REVIEW_HISTORY_MAX,
  SOCIAL_POST_REVIEW_TEXT_MAX,
  type SocialPostHumanCall,
  type SocialPostHumanReview,
  type SocialPostPlanning,
  type SocialPostReviewActor,
  type SocialPostReviewHistoryEntry,
  socialPostHumanReviewSchema,
  socialPostPlanningSchema,
} from "@sokosumi/soko-bot";
import {
  CMO_CHANNELS,
  SOCIAL_POST_FIRST_COMMENT_MAX,
  SOCIAL_POST_TEXT_LIMITS,
  SOCIAL_POST_TEXT_MAX,
  type SocialPostMediaRef,
  type SocialPostProvider,
  socialPostFirstCommentLimit,
  socialPostProviderLabel,
  socialPostTextLength,
  socialPostTextLimit,
} from "@sokosumi/utils";

import {
  cleanCmoFormatChange,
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
import type { UserAuthenticationContext } from "@/middleware/auth";
import {
  cmoBusinessNameFromUrl,
  findCusoForBot,
  LIVE_CUSO_WHERE,
  startCmoProduction,
} from "@/services/cmo-cuso.service";
import {
  cmoReviewStamp,
  letterApprovedCmoPost,
  scheduleApprovedCmoPost,
} from "@/services/cmo-media-maker.service";
import { CMO_MONTH_JOB_KEY_PREFIX } from "@/services/image-studio-jobs.service";
import {
  parseMarketingPlan,
  parseSocialPostPlanning,
} from "@/services/marketing-strategy.service";

export const REVIEWABLE_STATUSES: readonly SocialPostStatus[] = [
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
const MAX_HUMAN_CALLS = 100;
const MAX_REMAKING = 200;
/** The window the review agent works in; the headline count is this window's. */
export const DUE_SOON_MS = 48 * 60 * 60 * 1000;
const REVIEWER_NAME = "Alexa";
export const REVIEW_AGENT_NAME = "Review agent";
const REVIEW_AGENT: SocialPostReviewActor = {
  kind: "agent",
  name: REVIEW_AGENT_NAME,
};
const ACTIVE_JOB_STATUSES: readonly ProjectImageJobStatus[] = [
  "PENDING",
  "SUBMITTING",
  "QUEUED",
  "RUNNING",
  "SUBMISSION_UNCERTAIN",
];

/** CMO Projects whose posts the review covers: live Cuso, not a test copy. */
const REVIEWED_PROJECT_WHERE = {
  testCopyOfProjectId: null,
  sokoBots: { some: LIVE_CUSO_WHERE },
} satisfies Prisma.ProjectWhereInput;

/**
 * A browser session is a person at the page; an API key or OAuth token is
 * the review agent working through the CLI.
 */
export async function resolveReviewActor(
  auth: Pick<UserAuthenticationContext, "userId" | "authenticationMethod">,
): Promise<SocialPostReviewActor> {
  if (auth.authenticationMethod !== "session") return REVIEW_AGENT;
  const user = await prisma.user.findUnique({
    where: { id: auth.userId },
    select: { name: true, email: true },
  });
  const name = user?.name?.trim() || user?.email || "Admin";
  return { kind: "person", name: name.slice(0, 80) };
}

function asPlanningRecord(raw: unknown): Record<string, unknown> {
  if (raw && typeof raw === "object" && !Array.isArray(raw)) {
    return raw as Record<string, unknown>;
  }
  return {};
}

const historySchema = socialPostPlanningSchema.shape.reviewHistory;

function historyOf(planning: unknown): SocialPostReviewHistoryEntry[] {
  return (
    historySchema.safeParse(asPlanningRecord(planning).reviewHistory).data ?? []
  );
}

function withHistory(
  planning: unknown,
  entry: SocialPostReviewHistoryEntry,
): SocialPostReviewHistoryEntry[] {
  return [...historyOf(planning), entry].slice(-SOCIAL_POST_REVIEW_HISTORY_MAX);
}

function clipText(text: string): string {
  return text.slice(0, SOCIAL_POST_REVIEW_TEXT_MAX);
}

export function reviewMediaOf(refs: readonly SocialPostMediaRef[]) {
  return refs
    .slice(0, 20)
    .map((ref) => ({ url: ref.fileUrl.slice(0, 2000), kind: ref.kind }));
}

function trimmedReason(reason: string | undefined): string | null {
  return reason?.trim().slice(0, 400) || null;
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

export function resolveBusinessName(project: {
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

function isDueBy(key: Pick<QueueOrderKey, "scheduledAt">, dueBy: Date) {
  return key.scheduledAt !== null && key.scheduledAt <= dueBy;
}

/** Due in the review window first, then ready before drafts, then by time. */
function compareQueueOrder(
  a: QueueOrderKey,
  b: QueueOrderKey,
  dueBy: Date,
): number {
  const dueDiff = Number(isDueBy(b, dueBy)) - Number(isDueBy(a, dueBy));
  if (dueDiff !== 0) return dueDiff;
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
  dueBy: Date,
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
    (item) => compareQueueOrder(item, cursorKey, dueBy) > 0,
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

const QUEUE_ROW_SELECT = {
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
} satisfies Prisma.SocialPostSelect;

type QueueRow = Prisma.SocialPostGetPayload<{
  select: typeof QUEUE_ROW_SELECT;
}>;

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
      project: REVIEWED_PROJECT_WHERE,
    },
    orderBy: [
      { scheduledAt: { sort: "asc", nulls: "last" } },
      { createdAt: "asc" },
      { id: "asc" },
    ],
    take,
    select: QUEUE_ROW_SELECT,
  });
}

/** Rows whose `planning.<field>.status` is `value`; raw SQL because Prisma 8 drops JSON path filters. */
async function findRowsByPlanningStatus(
  field: "humanCall" | "humanReview",
  value: string,
  statuses: readonly SocialPostStatus[],
  take: number,
) {
  // Mirrors REVIEWED_PROJECT_WHERE, so the limit counts only reviewed Projects.
  const matches = await prisma.$queryRaw<{ id: string }[]>`
    SELECT p."id"
    FROM ${sharedTable("social_post")} p
    JOIN ${sharedTable("project")} pr ON pr."id" = p."projectId"
    WHERE p."status" = ANY(${[...statuses]}::${sharedType("SocialPostStatus")}[])
      AND p."planning" #>> ${[field, "status"]}::text[] = ${value}
      AND pr."testCopyOfProjectId" IS NULL
      AND EXISTS (
        SELECT 1 FROM ${sharedTable("soko_bot")} b
        WHERE b."projectId" = pr."id"
          AND b."versionId" = ANY(${[...LIVE_CUSO_WHERE.versionId.in]}::text[])
          AND b."userId" IS NULL
          AND b."deletedAt" IS NULL
          AND b."archivedAt" IS NULL
      )
    ORDER BY p."scheduledAt" ASC NULLS LAST, p."id" ASC
    LIMIT ${take}
  `;
  if (matches.length === 0) return [];
  return prisma.socialPost.findMany({
    where: { id: { in: matches.map(({ id }) => id) } },
    orderBy: [{ scheduledAt: { sort: "asc", nulls: "last" } }, { id: "asc" }],
    select: QUEUE_ROW_SELECT,
  });
}

/** Posts the review agent handed to a person, whatever their review state. */
function findHumanCallRows() {
  return findRowsByPlanningStatus(
    "humanCall",
    "open",
    REVIEWABLE_STATUSES,
    MAX_HUMAN_CALLS,
  );
}

/** Posts sent back to be remade: held as drafts until the remake lands. */
function findRemakingRows() {
  return findRowsByPlanningStatus(
    "humanReview",
    "regenerating",
    ["DRAFT"],
    MAX_REMAKING,
  );
}

function openHumanCall(
  planning: SocialPostPlanning | null,
): SocialPostHumanCall | null {
  return planning?.humanCall?.status === "open" ? planning.humanCall : null;
}

function toQueueItem(
  row: QueueRow,
  planning: SocialPostPlanning | null,
  mediaRefs: readonly SocialPostMediaRef[],
  dueBy: Date,
) {
  return {
    id: row.id,
    projectId: row.projectId,
    businessName: resolveBusinessName(row.project),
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
    dueSoon: isDueBy(row, dueBy),
    status: row.status,
    revision: row.revision,
    // Studio's reviewers still saw these in the video: the post waits for her.
    reviewFindings: heldReviewFindings(planning),
    media: mediaRefs.map((ref) => ({
      url: ref.fileUrl,
      mimeType: ref.mimeType,
      kind: ref.kind,
    })),
    humanCall: openHumanCall(planning),
    history: planning?.reviewHistory ?? [],
  };
}

interface RemakeJob {
  status: ProjectImageJobStatus;
  step: string;
  createdAt: Date;
}

function remakeJobPrefixes(
  row: Pick<QueueRow, "marketingStrategyId" | "id">,
  planning: SocialPostPlanning | null,
): string[] {
  if (!row.marketingStrategyId) return [];
  const pieces = new Set([planning?.id ?? row.id]);
  if (planning?.videoOf) pieces.add(planning.videoOf);
  return [...pieces].map(
    (piece) =>
      `${CMO_MONTH_JOB_KEY_PREFIX}:${row.marketingStrategyId}:${piece}:`,
  );
}

/**
 * The newest media job each remake started, read in one statement through
 * the job's Project and creation time.
 */
async function readRemakeJobs(
  remakes: readonly {
    id: string;
    projectId: string;
    since: Date;
    prefixes: string[];
  }[],
): Promise<Map<string, RemakeJob>> {
  const withPrefixes = remakes.filter((remake) => remake.prefixes.length > 0);
  if (withPrefixes.length === 0) return new Map();
  const since = new Date(
    Math.min(...withPrefixes.map((remake) => remake.since.getTime())),
  );
  const rows = await prisma.projectImageJob.findMany({
    where: {
      projectId: { in: [...new Set(withPrefixes.map((r) => r.projectId))] },
      createdAt: { gte: since },
      OR: withPrefixes.flatMap((remake) =>
        remake.prefixes.map((prefix) => ({
          idempotencyKey: { startsWith: prefix },
        })),
      ),
    },
    orderBy: { createdAt: "desc" },
    take: 500,
    select: { idempotencyKey: true, status: true, createdAt: true },
  });
  const jobs = new Map<string, RemakeJob>();
  for (const remake of withPrefixes) {
    const row = rows.find(
      (job) =>
        job.createdAt >= remake.since &&
        remake.prefixes.some((prefix) => job.idempotencyKey.startsWith(prefix)),
    );
    if (row)
      jobs.set(remake.id, {
        status: row.status,
        step: row.idempotencyKey.split(":")[4] ?? "image",
        createdAt: row.createdAt,
      });
  }
  return jobs;
}

function reviewedAtDate(review: SocialPostHumanReview): Date {
  const parsed = new Date(review.reviewedAt);
  return Number.isNaN(parsed.getTime()) ? new Date(0) : parsed;
}

export async function listAdminCmoReviewQueue(
  input: ListAdminCmoReviewQueueInput,
  now: Date = new Date(),
) {
  const dueBy = new Date(now.getTime() + DUE_SOON_MS);
  const [readyRows, draftRows, humanCallRows, remakingRows] = await Promise.all(
    [
      findQueueRows(READY_STATUSES, MAX_READY_SCAN, now),
      findQueueRows(["DRAFT"], MAX_DRAFT_SCAN, now),
      findHumanCallRows(),
      findRemakingRows(),
    ],
  );
  const rows = [...readyRows, ...draftRows];

  const projectCounts = new Map<
    string,
    {
      projectId: string;
      businessName: string;
      pendingCount: number;
      dueSoonCount: number;
    }
  >();
  const pending: {
    key: QueueOrderKey;
    item: ReturnType<typeof toQueueItem>;
  }[] = [];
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
    // A post with an open human call is answered in its own section.
    if (openHumanCall(planning)) continue;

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
    const dueSoon = isDueBy(row, dueBy);
    const existing = projectCounts.get(row.projectId);
    if (existing) {
      existing.pendingCount += 1;
      if (dueSoon) existing.dueSoonCount += 1;
    } else {
      projectCounts.set(row.projectId, {
        projectId: row.projectId,
        businessName,
        pendingCount: 1,
        dueSoonCount: dueSoon ? 1 : 0,
      });
    }

    if (input.projectId && row.projectId !== input.projectId) continue;
    if (input.provider && row.provider !== input.provider) continue;

    pending.push({
      key: orderKey,
      item: toQueueItem(row, planning, mediaRefs, dueBy),
    });
  }
  pending.sort((a, b) => compareQueueOrder(a.key, b.key, dueBy));
  const pendingKeys = pending.map((entry) => entry.key);

  const projects = [...projectCounts.values()].sort((a, b) =>
    a.businessName.localeCompare(b.businessName),
  );

  const humanCalls = humanCallRows.flatMap((row) => {
    const planning = parseSocialPostPlanning(row.planning);
    if (!openHumanCall(planning)) return [];
    return [
      toQueueItem(
        row,
        planning,
        parseSocialPostMedia(row.media, row.id),
        dueBy,
      ),
    ];
  });

  const remakes = remakingRows.flatMap((row) => {
    const planning = parseSocialPostPlanning(row.planning);
    const review = planning?.humanReview;
    if (review?.status !== "regenerating") return [];
    const media = parseSocialPostMedia(row.media, row.id);
    if (!isStillRegenerating(review, row, media.length)) return [];
    if (openHumanCall(planning)) return [];
    return [{ row, planning, review }];
  });

  const [startIndex, remakeJobs] = await Promise.all([
    resolveQueueStartIndex(pendingKeys, rowKeys, dueBy, input.cursor),
    readRemakeJobs(
      remakes.map(({ row, planning, review }) => ({
        id: row.id,
        projectId: row.projectId,
        since: reviewedAtDate(review),
        prefixes: remakeJobPrefixes(row, planning),
      })),
    ),
  ]);
  const page = pending
    .slice(startIndex, startIndex + input.limit)
    .map((entry) => entry.item);
  const hasMore = startIndex + page.length < pending.length;
  const nextCursor =
    hasMore && page.length > 0 ? page[page.length - 1].id : null;
  const dueSoonCount = pending.filter((entry) => entry.item.dueSoon).length;

  return {
    items: page,
    totalPending: pending.length,
    dueSoonCount,
    laterCount: pending.length - dueSoonCount,
    projects,
    nextCursor,
    humanCalls,
    remaking: remakes.map(({ row, planning, review }) => {
      const job = remakeJobs.get(row.id);
      return {
        id: row.id,
        projectId: row.projectId,
        businessName: resolveBusinessName(row.project),
        provider: row.provider,
        title: planning?.title ?? (row.text.trim().slice(0, 80) || row.id),
        scheduledAt: row.scheduledAt,
        target: review.requestedTarget ?? "both",
        note: review.note ?? null,
        requestedAt: review.reviewedAt,
        requestedBy: review.reviewedBy ?? null,
        job: job
          ? {
              status: job.status,
              step: job.step,
              active: ACTIVE_JOB_STATUSES.includes(job.status),
              createdAt: job.createdAt,
            }
          : null,
      };
    }),
  };
}

export interface ReviewActionOptions {
  actor?: SocialPostReviewActor;
  reason?: string;
}

function humanReviewBy(
  actor: SocialPostReviewActor,
  reason: string | null,
  now: Date,
) {
  return {
    reviewerName: REVIEWER_NAME,
    reviewedAt: now.toISOString(),
    reviewedBy: actor,
    ...(reason ? { reason } : {}),
  };
}

export async function approveAdminCmoReviewPost(
  postId: string,
  options: ReviewActionOptions = {},
  now: Date = new Date(),
) {
  const actor = options.actor ?? REVIEW_AGENT;
  const reason = trimmedReason(options.reason);
  const approved = await prisma.$transaction(async (tx) => {
    const post = await tx.socialPost.findUnique({
      where: { id: postId },
      select: {
        id: true,
        projectId: true,
        provider: true,
        text: true,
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
      ...humanReviewBy(actor, reason, now),
      note: null,
      // Approving again keeps the mark of an earlier rewrite.
      ...(wasEditedByReviewer(planning.humanReview) ? { edited: true } : {}),
    };
    const nextPlanning = {
      ...planning,
      humanReview,
      humanCall: null,
      reviewHistory: withHistory(planning, {
        action: "approved",
        at: now.toISOString(),
        by: actor,
        reason,
      }),
    };
    const restore = restoreOnApproval(post);

    const updated = await tx.socialPost.updateMany({
      where: {
        id: post.id,
        revision: post.revision,
        status: { not: "CANCELED" },
      },
      data: {
        planning: jsonInput({
          ...nextPlanning,
          ...(await cmoReviewStamp(
            post,
            { text: post.text, planning: nextPlanning },
            tx,
          )),
        }),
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

async function liveCusoOf(projectId: string) {
  const bot = await prisma.sokoBot.findFirst({
    where: { ...LIVE_CUSO_WHERE, projectId },
    select: { id: true },
  });
  return bot ? findCusoForBot(bot.id) : null;
}

/** Puts an approved remake back on the schedule now, not at the next sync. */
async function rescheduleApproved(post: { id: string; projectId: string }) {
  const cuso = await liveCusoOf(post.projectId);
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

export interface RewriteAdminCmoReviewPostInput extends ReviewActionOptions {
  text?: string;
  firstComment?: string | null;
}

export async function rewriteAdminCmoReviewPost(
  postId: string,
  input: RewriteAdminCmoReviewPostInput,
  now: Date = new Date(),
) {
  const actor = input.actor ?? REVIEW_AGENT;
  const reason = trimmedReason(input.reason);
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
    const textChanged =
      trimmedText !== undefined && trimmedText !== (post.text ?? "").trim();
    const changed =
      textChanged ||
      (nextFirstComment !== undefined &&
        nextFirstComment !== (post.firstComment?.trim() || null));
    const humanReview: SocialPostHumanReview = {
      status: "approved",
      ...humanReviewBy(actor, reason, now),
      note: null,
      ...(changed || wasEditedByReviewer(rawPlanning.humanReview)
        ? { edited: true }
        : {}),
    };
    const nextPlanning = {
      ...rawPlanning,
      ...(trimmedText !== undefined ? { textAuthored: true } : {}),
      humanReview,
      humanCall: null,
      reviewHistory: withHistory(rawPlanning, {
        action: changed ? "rewritten" : "approved",
        at: now.toISOString(),
        by: actor,
        reason,
        ...(textChanged
          ? {
              textBefore: clipText(post.text ?? ""),
              textAfter: clipText(trimmedText),
            }
          : {}),
      }),
    };

    const stamp = await cmoReviewStamp(
      post,
      { text: effectiveText, planning: nextPlanning },
      tx,
    );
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
        planning: jsonInput({
          ...nextPlanning,
          ...stamp,
        }),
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
      letterAgain: stamp.reviewedLetteringStale === true,
    };
  });

  const { projectId, reschedule, letterAgain, ...result } = rewritten;
  const post = { id: result.id, projectId };
  if (letterAgain && (await letterRewritten(post))) result.revision += 1;
  if (reschedule) await rescheduleApproved(post);
  return result;
}

/** Letters the rewritten words on the picture now, before the post can go out. */
async function letterRewritten(post: {
  id: string;
  projectId: string;
}): Promise<boolean> {
  try {
    const cuso = await liveCusoOf(post.projectId);
    return cuso ? await letterApprovedCmoPost(cuso, post.id) : false;
  } catch (error) {
    emitCoreWarning(
      {
        operation: "cmo_admin_review_rewrite",
        postId: post.id,
        projectId: post.projectId,
      },
      {
        message: "A rewritten post's picture was not lettered again at once",
        why: "Reading the post or its jobs threw after saving the rewrite",
        fix: "The next CMO production sync letters it; check the picture if the post goes out sooner.",
      },
      { failure: messageSafeErrorFields(error) },
    );
    return false;
  }
}

export type CmoReviewPieceKind = "image" | "video" | "text";

interface ChannelFormatFlags {
  image: boolean;
  video?: boolean;
  talking?: boolean;
  slides?: readonly number[];
  shape?: string;
  gate?: string;
}

function channelFormats(provider: string): [string, ChannelFormatFlags][] {
  const channels: Record<
    string,
    { formats: Record<string, ChannelFormatFlags> } | undefined
  > = CMO_CHANNELS;
  return Object.entries(channels[provider]?.formats ?? {});
}

function pieceKindOf(flags: ChannelFormatFlags): CmoReviewPieceKind {
  if (flags.video) return "video";
  return flags.image ? "image" : "text";
}

/** The plain format of a kind on a network: one picture, one video, or words only. */
export function cmoFormatForPieceKind(
  provider: string,
  kind: CmoReviewPieceKind,
): string | null {
  const match = channelFormats(provider).find(
    ([, flags]) =>
      !flags.gate &&
      !flags.shape &&
      !flags.slides &&
      !flags.talking &&
      pieceKindOf(flags) === kind,
  );
  return match?.[0] ?? null;
}

function pieceKindOfFormat(
  provider: string,
  format: string | undefined,
): CmoReviewPieceKind | null {
  const flags = channelFormats(provider).find(([key]) => key === format)?.[1];
  return flags ? pieceKindOf(flags) : null;
}

export interface RegenerateAdminCmoReviewPostInput extends ReviewActionOptions {
  note?: string;
  target: "copy" | "visual" | "both";
  /** Make the piece another kind: a picture, a video, or words only. */
  pieceKind?: CmoReviewPieceKind;
}

/** Words-only needs new words; a picture or video needs a new visual. */
function effectiveTarget(
  target: RegenerateAdminCmoReviewPostInput["target"],
  pieceKind: CmoReviewPieceKind | undefined,
): RegenerateAdminCmoReviewPostInput["target"] {
  if (pieceKind === "text") return "copy";
  if (pieceKind && target === "copy") return "both";
  return target;
}

function formatChange(
  post: { provider: string; marketingStrategyId: string | null },
  planning: Record<string, unknown>,
  pieceKind: CmoReviewPieceKind | undefined,
): string | null {
  if (!pieceKind) return null;
  if (!post.marketingStrategyId || typeof planning.format !== "string")
    throw conflict("Only a post from a CMO month plan can change its kind");
  if (pieceKindOfFormat(post.provider, planning.format) === pieceKind)
    return null;
  if (planning.videoOf)
    throw conflict(
      "This post shares another network's video: remake that post instead",
    );
  const format = cmoFormatForPieceKind(post.provider, pieceKind);
  if (!format) {
    const label = isSocialPostProvider(post.provider)
      ? socialPostProviderLabel(post.provider)
      : post.provider;
    throw conflict(`${label} has no ${pieceKind} post Cuso can make`);
  }
  return format;
}

export async function regenerateAdminCmoReviewPost(
  postId: string,
  input: RegenerateAdminCmoReviewPostInput,
  now: Date = new Date(),
) {
  const actor = input.actor ?? REVIEW_AGENT;
  const reason = trimmedReason(input.reason);
  const trimmedNote = input.note?.trim().slice(0, 400) || undefined;
  const target = effectiveTarget(input.target, input.pieceKind);
  const regenVisual = target === "visual" || target === "both";
  const regenCopy = target === "copy" || target === "both";

  const committed = await prisma.$transaction(async (tx) => {
    const post = await tx.socialPost.findUnique({
      where: { id: postId },
      select: {
        id: true,
        projectId: true,
        provider: true,
        text: true,
        media: true,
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
    const nextFormat = formatChange(post, rawPlanning, input.pieceKind);
    const clearMedia = regenVisual || nextFormat !== null;
    // New words keep a held video held: only a new video or her approval
    // lets it go out.
    const heldFindings = clearMedia ? null : heldReviewFindings(post.planning);
    const humanReview: SocialPostHumanReview = {
      status: "regenerating",
      ...humanReviewBy(actor, reason, now),
      note: trimmedNote ?? null,
      requestedRevision: post.revision + 1,
      requestedTarget: target,
      previousStatus: statusBeforeRemake(post),
      ...(heldFindings ? { findings: heldFindings } : {}),
    };

    const nextRegenVersion = (parsedPlanning?.mediaRegenVersion ?? 0) + 1;
    if (regenVisual && nextRegenVersion > 20) {
      throw conflict("This post has reached its visual remake limit.");
    }
    const { mediaRegenNote: _prevNote, ...planningRest } = rawPlanning;
    const reformatted = nextFormat
      ? cleanCmoFormatChange(
          { format: String(rawPlanning.format) },
          { ...planningRest, format: nextFormat },
          post.provider,
        )
      : planningRest;
    const nextPlanning = {
      ...reformatted,
      humanReview,
      humanCall: null,
      reviewHistory: withHistory(rawPlanning, {
        action: "regenerated",
        at: now.toISOString(),
        by: actor,
        reason,
        target,
        ...(input.pieceKind ? { pieceKind: input.pieceKind } : {}),
        ...(regenCopy && post.text ? { textBefore: clipText(post.text) } : {}),
        ...(clearMedia
          ? {
              mediaBefore: reviewMediaOf(
                parseSocialPostMedia(post.media, post.id),
              ),
            }
          : {}),
      }),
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
        ...(clearMedia ? { media: [] } : {}),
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
          const entryBase = nextFormat
            ? cleanCmoFormatChange(
                entry,
                { ...entryRest, format: nextFormat },
                post.provider,
              )
            : entryRest;
          return {
            ...entryBase,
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
          target,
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

/**
 * The review agent hands a post to a person with a short question. It does
 * not hold the post: a scheduled one still goes out unless someone acts.
 */
export async function flagAdminCmoReviewPost(
  postId: string,
  input: { note: string; actor?: SocialPostReviewActor },
  now: Date = new Date(),
) {
  const actor = input.actor ?? REVIEW_AGENT;
  const note = input.note.trim().slice(0, 400);
  if (!note) throw badRequest("Note is required");
  const post = await prisma.socialPost.findUnique({
    where: { id: postId },
    select: { id: true, status: true, revision: true, planning: true },
  });
  if (!post) throw notFound("Social post not found");
  if (!REVIEWABLE_STATUSES.includes(post.status))
    throw conflict(
      "Only draft, scheduled, or pending-approval posts can be flagged",
    );
  const planning = asPlanningRecord(post.planning);
  const humanCall: SocialPostHumanCall = {
    status: "open",
    note,
    flaggedAt: now.toISOString(),
    by: actor,
  };
  const updated = await prisma.socialPost.updateMany({
    where: {
      id: post.id,
      revision: post.revision,
      status: { in: [...REVIEWABLE_STATUSES] },
    },
    data: {
      planning: jsonInput({
        ...planning,
        humanCall,
        reviewHistory: withHistory(planning, {
          action: "flagged",
          at: humanCall.flaggedAt,
          by: actor,
          reason: note,
        }),
      }),
      revision: { increment: 1 },
    },
  });
  if (updated.count === 0)
    throw conflict("Social post changed concurrently. Refresh and try again.");
  return { id: post.id, humanCall };
}

/** Records a step on a post's review history and closes its human call. */
export function reviewedPlanning(
  planning: unknown,
  entry: SocialPostReviewHistoryEntry,
): Record<string, unknown> {
  return {
    ...asPlanningRecord(planning),
    humanCall: null,
    reviewHistory: withHistory(planning, entry),
  };
}
