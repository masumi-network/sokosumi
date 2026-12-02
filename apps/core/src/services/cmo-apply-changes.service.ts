import { randomUUID } from "node:crypto";
import { Prisma } from "@sokosumi/database";
import {
  CMO_APPLY_MAX_COPIES,
  CMO_APPLY_MAX_OPS,
  CMO_APPLY_MAX_QUOTES,
  type CmoApplyOp,
  type CmoCalendarEntry,
  cmoApplyOpSchema,
  type MarketingStrategyPlan,
  socialPostPlanningSchema,
} from "@sokosumi/soko-bot";
import { cmoShapedVideoTarget } from "@sokosumi/utils";
import { conflict } from "@/helpers/error";
import { jsonInput } from "@/helpers/prisma-json";
import {
  type FlaggedQuoteAudit,
  type MovedQuoteAudit,
  previewDependentQuotesToFlag,
  previewDependentQuotesToMove,
  QUOTED_POST_CANCELLED,
} from "@/helpers/social-post-quote";
import { toLocalDateKey } from "@/helpers/task-schedule";
import prisma from "@/lib/db/prisma";
import { evaluateWithJev } from "@/lib/soko-bot/jev";
import { truncateUtf8 } from "@/lib/soko-bot/persisted-value";
import { BACKGROUND_RUN_CLIENT_TURN_PREFIX } from "@/lib/soko-bot/turn-model";
import {
  beginCmoChangeApply,
  beginCmoChangeUndo,
  candidatePlanDigest,
  cmoApplyLogOf,
  cmoPostDestinationKey,
  commitCmoChangeApply,
  commitCmoChangeUndo,
  loadBlockedCandidateMonthPosts,
  loadSameMonthHistoryStrategyIds,
  recordCmoApplyOp,
  runCmoApplyUndoStep,
  setCmoApplyState,
  staleCmoApplies,
} from "@/services/cmo-change-apply.service";
import {
  cmoStrategyStepTurn,
  isMarketingFilePiece,
  mayApproveMarketingStrategy,
  parseMarketingPlan,
  planEntryFormat,
  plannedAt,
  planTimeZone,
  socialPostProvider,
  UNPUBLISHED_POST_STATUSES,
} from "@/services/marketing-strategy.service";
import {
  cancelSocialPost,
  createPlannedSocialPost,
  EDITABLE_SOCIAL_POST_STATUSES,
  planSocialPost,
  restoreCanceledSocialPost,
  scheduleSocialPost,
  updateSocialPost,
} from "@/services/social-posts.service";

/**
 * cmo-v28-apply (design v5): the owner's own chat change is the approval.
 * Core reads what the new version changes on the running month's calendar
 * against the approved one, applies it to the upcoming posts that have not
 * gone out (move, cancel, rewrite, add, swap) through the apply log, then
 * approves the new version. Nothing is published: a scheduled post stays
 * scheduled at its new time, every other post stays a draft. A failure
 * undoes what was applied, and the version stays a proposal for approval.
 */

/** The fields of an entry its post's words are written from. */
const WORDED_FIELDS = [
  "title",
  "hook",
  "brief",
  "draft",
  "headline",
  "slides",
  "slideHeadlines",
  "script",
  "claim",
  "story",
  "visual",
  "pillar",
  "approach",
  "stage",
  "campaignId",
] as const satisfies readonly (keyof CmoCalendarEntry)[];

/** An upcoming post of the approved month, as the change reads it. */
export interface CmoApplyPost {
  id: string;
  marketingStrategyId?: string | null;
  status: string;
  provider: string;
  publishedExternalId?: string | null;
  scheduledAt: Date | null;
  timezone?: string | null;
  text: string;
  media?: unknown;
  planning: unknown;
  socialConnectionId: string | null;
  scheduledByUserId?: string | null;
  scheduledByCoworkerId?: string | null;
  nextAttemptAt?: Date | null;
  lastError?: string | null;
  needsAttentionReason?: string | null;
  revision: number;
}

const APPLY_POST_SELECT = {
  id: true,
  marketingStrategyId: true,
  status: true,
  provider: true,
  publishedExternalId: true,
  scheduledAt: true,
  timezone: true,
  text: true,
  media: true,
  planning: true,
  socialConnectionId: true,
  scheduledByUserId: true,
  scheduledByCoworkerId: true,
  nextAttemptAt: true,
  lastError: true,
  needsAttentionReason: true,
  revision: true,
} as const;

/** One post change the owner's change makes. */
export type CmoPlannedOp =
  | { kind: "cancel"; entryId: string; post: CmoApplyPost }
  | { kind: "move"; entryId: string; post: CmoApplyPost; scheduledAt: Date }
  | {
      kind: "update";
      entryId: string;
      post: CmoApplyPost;
      entry: CmoCalendarEntry;
    }
  | {
      kind: "create";
      entryId: string;
      entry: CmoCalendarEntry;
      provider: string;
    }
  | {
      kind: "swap";
      entryId: string;
      post: CmoApplyPost;
      entry: CmoCalendarEntry;
      provider: string;
    };

function planningOf(post: CmoApplyPost) {
  return socialPostPlanningSchema.safeParse(post.planning).data ?? null;
}

const upcoming = (entry: CmoCalendarEntry, today: string) =>
  entry.date >= today &&
  entry.status !== "published" &&
  entry.status !== "skipped";

/**
 * Whether an unsent `SCHEDULED` row is still live for the publisher to claim
 * (before first pickup after midnight, in retry backoff, or a dependency retry
 * with `lastError: null`). Mirrors `claimDuePost` eligibility while avoiding
 * synthetic past test fixtures that have neither a connection nor a retry time.
 */
function hasLiveScheduledDelivery(post: CmoApplyPost, now: Date): boolean {
  if (post.status !== "SCHEDULED") return false;
  if (post.socialConnectionId !== null) return true;
  if (post.nextAttemptAt != null) return true;
  if (post.scheduledAt && post.scheduledAt >= now) return true;
  return false;
}

function entryCopyProvider(target: string): string | null {
  const normalized = target.trim().toLowerCase();
  if (!normalized) return null;
  const shaped = cmoShapedVideoTarget(normalized);
  return socialPostProvider(shaped?.channel ?? normalized);
}

function worded(left: CmoCalendarEntry, right: CmoCalendarEntry): boolean {
  return WORDED_FIELDS.some(
    (field) => JSON.stringify(left[field]) !== JSON.stringify(right[field]),
  );
}

function materiallyChanged(
  old: CmoCalendarEntry,
  next: CmoCalendarEntry,
): boolean {
  return (
    old.status === "skipped" ||
    next.channel !== old.channel ||
    next.format !== old.format ||
    next.date !== old.date ||
    next.time !== old.time ||
    worded(old, next)
  );
}

/**
 * What the new calendar changes on the upcoming posts, entry by entry
 * against the approved calendar: an entry gone or skipped cancels its post
 * (and its video's copies on other networks); another network or format
 * swaps it for a new post; another day or time moves it (copies too);
 * other words rewrite it; a new entry, or an un-skipped or materially changed
 * upcoming entry with no non-canceled post on the approved month, adds a draft.
 * Posts already out, or on no entry of the approved month, are left alone.
 */
export function cmoChangeOps(input: {
  base: CmoCalendarEntry[];
  candidate: CmoCalendarEntry[];
  posts: CmoApplyPost[];
  /** Approved base strategy ID, when known, to prefer base-owned posts over archived retries. */
  baseVersionId?: string;
  /** Entry IDs that already have an active unpublished main post on the base strategy. */
  existingEntryIds?: ReadonlySet<string>;
  /** Normalized destination keys (`cmoPostDestinationKey`) already settled/delivered in this month. */
  existingDestinationKeys?: ReadonlySet<string>;
  /** Whether `base` and `candidate` belong to the same plan month (defaults to true). */
  sameMonth?: boolean;
  timeZone: string;
  now: Date;
}): CmoPlannedOp[] {
  const today = toLocalDateKey(input.now, input.timeZone);
  const sameMonth = input.sameMonth ?? true;
  const before = new Map(input.base.map((entry) => [entry.id, entry]));
  const after = new Map(input.candidate.map((entry) => [entry.id, entry]));
  const copiesOf = new Map<string, CmoApplyPost[]>();
  const mains: CmoApplyPost[] = [];
  const blockedEntryIds = new Set<string>(input.existingEntryIds);
  const blockedDestinationKeys = new Set<string>(input.existingDestinationKeys);
  const unpublishedStatuses = UNPUBLISHED_POST_STATUSES as readonly string[];
  const baseOwnedMainEntryIds = new Set<string>();
  const baseOwnedCopyKeys = new Set<string>();
  const mainCountByEntryId = new Map<string, number>();
  for (const post of input.posts) {
    if (post.status === "CANCELED") continue;
    const planning = planningOf(post);
    if (planning?.videoOf) {
      if (
        input.baseVersionId &&
        post.marketingStrategyId === input.baseVersionId
      ) {
        baseOwnedCopyKeys.add(
          `${planning.videoOf}|${post.provider.toLowerCase()}`,
        );
      }
      continue;
    }
    if (planning?.id) {
      mainCountByEntryId.set(
        planning.id,
        (mainCountByEntryId.get(planning.id) ?? 0) + 1,
      );
      if (
        input.baseVersionId &&
        post.marketingStrategyId === input.baseVersionId
      ) {
        baseOwnedMainEntryIds.add(planning.id);
      }
    }
  }
  const boundCopiesForEntry = (
    entryId: string,
    old: CmoCalendarEntry,
    parentStrategyId?: string | null,
  ): CmoApplyPost[] => {
    const rawCopies = copiesOf.get(entryId) ?? [];
    if (rawCopies.length === 0) return [];
    const allowedProviders = new Set<string>();
    for (const target of old.alsoOn ?? []) {
      const provider = entryCopyProvider(target);
      if (provider) allowedProviders.add(provider.toLowerCase());
    }
    const seenProviders = new Set<string>();
    const ordered = [...rawCopies].sort((left, right) => {
      const leftBase =
        input.baseVersionId && left.marketingStrategyId === input.baseVersionId
          ? 0
          : 1;
      const rightBase =
        input.baseVersionId && right.marketingStrategyId === input.baseVersionId
          ? 0
          : 1;
      return leftBase - rightBase;
    });
    const bound: CmoApplyPost[] = [];
    for (const copy of ordered) {
      const copyProvider = copy.provider.toLowerCase();
      const isArchivedPriorCopy = Boolean(
        input.baseVersionId &&
          copy.marketingStrategyId &&
          copy.marketingStrategyId !== input.baseVersionId,
      );
      if (isArchivedPriorCopy) {
        if (
          !allowedProviders.has(copyProvider) ||
          baseOwnedCopyKeys.has(`${entryId}|${copyProvider}`) ||
          seenProviders.has(copyProvider)
        ) {
          continue;
        }
      } else if (
        parentStrategyId &&
        copy.marketingStrategyId &&
        copy.marketingStrategyId !== parentStrategyId &&
        !allowedProviders.has(copyProvider)
      ) {
        continue;
      }
      seenProviders.add(copyProvider);
      bound.push(copy);
    }
    return bound;
  };
  const matchesOldMainDestination = (
    post: CmoApplyPost,
    old: CmoCalendarEntry,
  ): boolean => {
    const isArchivedPriorRow = Boolean(
      input.baseVersionId &&
        post.marketingStrategyId &&
        post.marketingStrategyId !== input.baseVersionId,
    );
    const hasCompetingMains = (mainCountByEntryId.get(old.id) ?? 0) > 1;
    if (!isArchivedPriorRow && !hasCompetingMains) {
      return true;
    }
    const oldProvider = socialPostProvider(old.channel);
    if (!oldProvider) return false;
    if (post.provider.toLowerCase() !== oldProvider.toLowerCase()) return false;
    // Archived prior-strategy retries must also match the normalized
    // destination key (e.g. shaped video vs image) and never shadow a live
    // post already owned by the approved base strategy.
    if (isArchivedPriorRow) {
      if (baseOwnedMainEntryIds.has(old.id)) return false;
      const planning = planningOf(post);
      const postDestKey = cmoPostDestinationKey(
        old.id,
        post.provider,
        planning?.format,
      );
      const oldDestKey = cmoPostDestinationKey(old.id, oldProvider, old.format);
      if (postDestKey !== oldDestKey) return false;
    }
    return true;
  };
  for (const post of input.posts) {
    if (post.status === "CANCELED") continue;
    const planning = planningOf(post);
    if (planning?.videoOf) {
      copiesOf.set(planning.videoOf, [
        ...(copiesOf.get(planning.videoOf) ?? []),
        post,
      ]);
    } else {
      if (planning?.id) {
        const old = before.get(planning.id);
        const destKey = cmoPostDestinationKey(
          planning.id,
          post.provider,
          planning.format,
        );
        if (
          unpublishedStatuses.includes(post.status) &&
          (!old || matchesOldMainDestination(post, old))
        ) {
          blockedEntryIds.add(planning.id);
        } else {
          blockedDestinationKeys.add(destKey);
        }
      }
      mains.push(post);
    }
  }
  const ops: CmoPlannedOp[] = [];
  const matchedEntryIds = new Set<string>();
  for (const post of mains) {
    const entryId = planningOf(post)?.id;
    const old = entryId ? before.get(entryId) : undefined;
    if (!entryId || !old) continue;
    if (!matchesOldMainDestination(post, old)) continue;
    const actionableOld =
      upcoming(old, today) ||
      (old.status !== "published" &&
        old.status !== "skipped" &&
        hasLiveScheduledDelivery(post, input.now));
    if (!actionableOld) continue;
    matchedEntryIds.add(entryId);
    const copies = boundCopiesForEntry(entryId, old, post.marketingStrategyId);
    const next = after.get(entryId);
    if (!next || next.status === "skipped") {
      ops.push({ kind: "cancel", entryId, post });
      for (const copy of copies)
        ops.push({ kind: "cancel", entryId, post: copy });
      continue;
    }
    const provider = socialPostProvider(next.channel);
    if (
      provider &&
      (next.channel !== old.channel || next.format !== old.format)
    ) {
      ops.push({ kind: "swap", entryId, post, entry: next, provider });
      for (const copy of copies)
        ops.push({ kind: "cancel", entryId, post: copy });
      continue;
    }
    if (!provider) {
      ops.push({ kind: "cancel", entryId, post });
      for (const copy of copies)
        ops.push({ kind: "cancel", entryId, post: copy });
      continue;
    }
    const at = plannedAt(next, input.timeZone);
    if (at && (next.date !== old.date || next.time !== old.time)) {
      for (const moved of [post, ...copies])
        ops.push({ kind: "move", entryId, post: moved, scheduledAt: at });
    }
    if (worded(old, next))
      ops.push({ kind: "update", entryId, post, entry: next });
  }
  // If a parent video main already published (so no unpublished main row was
  // loaded) while a linked copy is still unsent/retrying, removing or skipping
  // the video must still cancel the live linked copy.
  for (const [entryId] of copiesOf) {
    if (matchedEntryIds.has(entryId)) continue;
    const old = before.get(entryId);
    if (!old) continue;
    const next = after.get(entryId);
    if (next && next.status !== "skipped") continue;
    for (const copy of boundCopiesForEntry(entryId, old, input.baseVersionId)) {
      const actionableCopy =
        upcoming(old, today) ||
        (old.status !== "skipped" && hasLiveScheduledDelivery(copy, input.now));
      if (!actionableCopy) continue;
      ops.push({ kind: "cancel", entryId, post: copy });
    }
  }
  for (const entry of input.candidate) {
    const provider = socialPostProvider(entry.channel);
    if (!provider || !upcoming(entry, today)) continue;
    const destKey = cmoPostDestinationKey(entry.id, provider, entry.format);
    if (
      matchedEntryIds.has(entry.id) ||
      blockedEntryIds.has(entry.id) ||
      blockedDestinationKeys.has(destKey)
    ) {
      continue;
    }
    const old = before.get(entry.id);
    if (old && sameMonth) {
      const oldProvider = socialPostProvider(old.channel);
      const oldSameDestinationPublished =
        old.status === "published" &&
        oldProvider === provider &&
        cmoPostDestinationKey(old.id, oldProvider, old.format) === destKey;
      if (oldSameDestinationPublished || !materiallyChanged(old, entry)) {
        continue;
      }
    }
    ops.push({ kind: "create", entryId: entry.id, entry, provider });
  }
  return ops;
}

/** The plan a post takes from its changed entry, keeping Core's own marks. */
function entryPlanning(entry: CmoCalendarEntry, stored: unknown) {
  const kept = socialPostPlanningSchema.safeParse(stored).data;
  const fresh = socialPostPlanningSchema.parse({
    ...entry,
    format: planEntryFormat(entry),
  });
  return { ...kept, ...fresh, id: kept?.id ?? entry.id };
}

function prior(post: CmoApplyPost): NonNullable<CmoApplyOp["prior"]> {
  return {
    status: post.status,
    scheduledAt: post.scheduledAt?.toISOString() ?? null,
    ...(post.timezone !== undefined ? { timezone: post.timezone } : {}),
    text: post.text,
    ...(post.media !== undefined
      ? { media: JSON.stringify(post.media ?? []) }
      : {}),
    planning: post.planning == null ? null : JSON.stringify(post.planning),
    socialConnectionId: post.socialConnectionId,
    ...(post.scheduledByUserId !== undefined
      ? { scheduledByUserId: post.scheduledByUserId }
      : {}),
    ...(post.scheduledByCoworkerId !== undefined
      ? { scheduledByCoworkerId: post.scheduledByCoworkerId }
      : {}),
    ...(post.nextAttemptAt !== undefined
      ? { nextAttemptAt: post.nextAttemptAt?.toISOString() ?? null }
      : {}),
    revision: post.revision,
  };
}

function copyPriorOf(
  copy: CmoApplyPost,
): NonNullable<CmoApplyOp["copyPriors"]>[number] {
  return {
    postId: copy.id,
    status: copy.status,
    media: JSON.stringify(copy.media ?? []),
    planning: copy.planning == null ? null : JSON.stringify(copy.planning),
    scheduledByUserId: copy.scheduledByUserId ?? null,
    scheduledByCoworkerId: copy.scheduledByCoworkerId ?? null,
    nextAttemptAt: copy.nextAttemptAt?.toISOString() ?? null,
    lastError: copy.lastError ?? null,
    needsAttentionReason: copy.needsAttentionReason ?? null,
    revision: copy.revision,
  };
}

const LOG_KIND: Record<CmoPlannedOp["kind"], CmoApplyOp["kind"]> = {
  cancel: "cancel",
  move: "move",
  update: "update",
  create: "create",
  swap: "swap",
};

function dayOf(date: Date | null, timeZone: string): string {
  if (!date) return "no set time";
  return new Intl.DateTimeFormat("en-US", {
    weekday: "short",
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    timeZone,
  }).format(date);
}

const MAX_RECEIPT_TITLE_BYTES = 120;

function receiptTitle(raw: string): string {
  const normalized = raw.replace(/\s+/g, " ").trim();
  if (Buffer.byteLength(normalized, "utf8") <= MAX_RECEIPT_TITLE_BYTES) {
    return normalized;
  }
  return `${truncateUtf8(normalized, MAX_RECEIPT_TITLE_BYTES - 3).trimEnd()}…`;
}

/** The owner-facing line for one applied op: what Core did, never more. */
export function cmoApplyReceipt(
  op: CmoPlannedOp,
  timeZone: string,
  createdPostId?: string | null,
): string {
  const network = "provider" in op ? op.provider : op.post.provider;
  const title = receiptTitle(
    "entry" in op
      ? op.entry.title
      : (planningOf(op.post)?.title ?? op.post.text.slice(0, 60)),
  );
  switch (op.kind) {
    case "cancel":
      return `Canceled the ${network} post "${title}" (post ${op.post.id}, ${dayOf(op.post.scheduledAt, timeZone)})`;
    case "move":
      return `Moved the ${network} post "${title}" (post ${op.post.id}) from ${dayOf(op.post.scheduledAt, timeZone)} to ${dayOf(op.scheduledAt, timeZone)}`;
    case "update":
      return `Rewrote the ${network} post "${title}" (post ${op.post.id}) for the new plan; it is a draft again until its words are written`;
    case "create":
      return `Added a ${network} draft "${title}" (${createdPostId ? `post ${createdPostId}` : `entry ${op.entry.id}`}, for ${op.entry.date})`;
    case "swap":
      return `Replaced the ${op.post.provider} post "${title}" (post ${op.post.id}) with a ${network} ${op.entry.format} draft${createdPostId ? ` (post ${createdPostId})` : ""}`;
  }
}

/**
 * Calendar entry IDs that this mid-month apply created, rewrote, swapped, or
 * newly introduced/materially modified as upcoming non-social file pieces
 * (e.g. search ads, articles, newsletter issues). Untouched pre-existing
 * calendar entries are excluded so deferred production never wakes for them.
 */
export function cmoPatchProductionEntryIds(input: {
  base: readonly CmoCalendarEntry[];
  candidate: readonly CmoCalendarEntry[];
  appliedOps: ReadonlyArray<Pick<CmoPlannedOp, "kind" | "entryId">>;
  sameMonth: boolean;
  timeZone: string;
  now: Date;
}): string[] {
  const ids = new Set<string>();
  for (const op of input.appliedOps) {
    if (op.kind === "create" || op.kind === "update" || op.kind === "swap") {
      ids.add(op.entryId);
    }
  }
  const today = toLocalDateKey(input.now, input.timeZone);
  const before = new Map(input.base.map((entry) => [entry.id, entry]));
  for (const entry of input.candidate) {
    if (!isMarketingFilePiece(entry) || !upcoming(entry, today)) continue;
    const old = before.get(entry.id);
    if (
      !input.sameMonth ||
      !old ||
      !upcoming(old, today) ||
      materiallyChanged(old, entry)
    ) {
      ids.add(entry.id);
    }
  }
  return [...ids];
}

export type CmoStrategyChangesSummary = {
  fields: string[];
  updates?: Record<string, CmoSummaryFieldDiff>;
  calendar?: {
    added: number;
    modified: number;
    removedOrSkipped: number;
  };
};

export type CmoApplyOutcome =
  | {
      applied: true;
      receipts: string[];
      refused: string[];
      productionEntryIds?: string[];
      strategyChanges?: CmoStrategyChangesSummary;
      costUsd?: number;
    }
  | {
      applied: false;
      reason: string;
      strategyChanges?: CmoStrategyChangesSummary;
      costUsd?: number;
    };

interface ApplyScope {
  projectId: string;
  workspaceId: string;
  organizationId: string | null;
  userId: string;
}

interface RollbackScope {
  projectId: string;
  workspaceId: string;
  organizationId: string | null;
  userId: string | null;
}

async function cancelUneditedCreatedPost(
  base: { projectId: string; workspaceId: string; userId: string },
  postId: string,
  expectedRevision: number,
): Promise<void> {
  const post = await prisma.socialPost.findUnique({
    where: { id: postId },
    select: { revision: true, status: true },
  });
  if (!post || post.status === "CANCELED") return;
  if (post.revision !== expectedRevision) {
    throw new Error("replacement post was modified before swap compensation");
  }
  await cancelSocialPost({
    ...base,
    postId,
    revision: expectedRevision,
    expectedQuoteRevisions: {},
  });
}

async function resolveActiveConnectionId(
  projectId: string,
  provider: string,
  preferredId: string | null = null,
): Promise<string | null> {
  if (preferredId) {
    const preferred = await prisma.projectSocialConnection.findFirst({
      where: { id: preferredId, projectId, provider, status: "active" },
      select: { id: true },
    });
    if (preferred) return preferred.id;
  }
  const connection = await prisma.projectSocialConnection.findFirst({
    where: { projectId, provider, status: "active" },
    orderBy: { createdAt: "asc" },
    select: { id: true },
  });
  return connection?.id ?? null;
}

async function runOp(
  scope: ApplyScope,
  candidateId: string,
  baseStrategyId: string,
  sameMonth: boolean,
  targetMonth: string | undefined,
  op: CmoPlannedOp,
  opId: string,
  timeZone: string,
  expectedCopyRevisions?: Readonly<Record<string, number>>,
  expectedQuoteRevisions?: Readonly<Record<string, number>>,
  expectedFlaggedQuoteRevisions?: Readonly<Record<string, number>>,
  copyStrategyIds?: readonly string[],
  allowedArchivedCopyProviders?: readonly string[],
): Promise<CmoApplyOp["after"]> {
  const { projectId, workspaceId, userId, organizationId } = scope;
  const base = { projectId, workspaceId, userId };
  const serializeFlaggedQuotes = (flagged: readonly FlaggedQuoteAudit[]) =>
    flagged.length > 0
      ? {
          flaggedQuotes: flagged.map((quote) => ({
            postId: quote.postId,
            prior: {
              status: quote.prior.status,
              nextAttemptAt: quote.prior.nextAttemptAt?.toISOString() ?? null,
              lastError: quote.prior.lastError,
              needsAttentionReason: quote.prior.needsAttentionReason,
              revision: quote.prior.revision,
            },
            revision: quote.revision,
          })),
        }
      : {};
  const create = async (
    entry: CmoCalendarEntry,
    provider: string,
    socialConnectionId: string | null,
    guardBaseStrategyId?: string,
  ) => {
    const at = plannedAt(entry, timeZone);
    if (!at) throw new Error(`${entry.id} has no time to plan at`);
    return createPlannedSocialPost({
      ...base,
      organizationId,
      marketingStrategyId: candidateId,
      ...(guardBaseStrategyId
        ? {
            baseMarketingStrategyId: guardBaseStrategyId,
            baseStrategySameMonth: sameMonth,
            ...(targetMonth ? { targetMonth } : {}),
          }
        : {}),
      provider,
      socialConnectionId,
      plannedAt: at,
      timezone: timeZone,
      planning: entryPlanning(entry, null),
      ...(entry.draft?.trim() ? { text: entry.draft } : {}),
      applyOpId: opId,
    });
  };
  switch (op.kind) {
    case "cancel": {
      const flaggedQuotes: FlaggedQuoteAudit[] = [];
      const post = await cancelSocialPost({
        ...base,
        postId: op.post.id,
        revision: op.post.revision,
        applyOpId: opId,
        expectedQuoteRevisions: expectedFlaggedQuoteRevisions ?? {},
        onFlaggedQuotes: (audits) => {
          flaggedQuotes.push(...audits);
        },
      });
      return {
        revision: post.revision,
        postId: null,
        ...serializeFlaggedQuotes(flaggedQuotes),
      };
    }
    case "move": {
      const movedQuotes: MovedQuoteAudit[] = [];
      const moveQuoteOptions = {
        expectedQuoteRevisions: expectedQuoteRevisions ?? {},
        onMovedQuotes: (audits: MovedQuoteAudit[]) => {
          movedQuotes.push(...audits);
        },
      };
      const post =
        op.post.status === "SCHEDULED"
          ? await scheduleSocialPost({
              ...base,
              organizationId,
              postId: op.post.id,
              scheduledAt: op.scheduledAt,
              revision: op.post.revision,
              applyOpId: opId,
              ...moveQuoteOptions,
            })
          : await updateSocialPost({
              ...base,
              organizationId,
              postId: op.post.id,
              scheduledAt: op.scheduledAt,
              revision: op.post.revision,
              applyOpId: opId,
              ...moveQuoteOptions,
            });
      return {
        revision: post.revision,
        postId: null,
        ...(movedQuotes.length > 0
          ? {
              quotes: movedQuotes.map((quote) => ({
                postId: quote.postId,
                prior: {
                  scheduledAt: quote.prior.scheduledAt?.toISOString() ?? null,
                  targetScheduledAt: quote.targetScheduledAt.toISOString(),
                  nextAttemptAt:
                    quote.prior.nextAttemptAt?.toISOString() ?? null,
                  revision: quote.prior.revision,
                },
                revision: quote.revision,
              })),
            }
          : {}),
      };
    }
    case "update": {
      const post = await planSocialPost({
        projectId,
        workspaceId,
        postId: op.post.id,
        revision: op.post.revision,
        planning: entryPlanning(op.entry, op.post.planning),
        applyOpId: opId,
        rewrite: true,
        expectedCopyRevisions: expectedCopyRevisions ?? {},
        ...(copyStrategyIds && copyStrategyIds.length > 0
          ? { copyStrategyIds }
          : {}),
        ...(allowedArchivedCopyProviders &&
        allowedArchivedCopyProviders.length > 0
          ? { allowedArchivedCopyProviders }
          : {}),
      });
      return {
        revision: post.revision,
        postId: null,
        ...(post.copies.length > 0
          ? {
              copies: post.copies.map((copy) => ({
                postId: copy.postId,
                prior: {
                  status: copy.prior.status,
                  media: JSON.stringify(copy.prior.media ?? []),
                  planning:
                    copy.prior.planning == null
                      ? null
                      : JSON.stringify(copy.prior.planning),
                  scheduledByUserId: copy.prior.scheduledByUserId,
                  scheduledByCoworkerId: copy.prior.scheduledByCoworkerId,
                  nextAttemptAt:
                    copy.prior.nextAttemptAt?.toISOString() ?? null,
                  lastError: copy.prior.lastError,
                  needsAttentionReason: copy.prior.needsAttentionReason,
                  revision: copy.prior.revision,
                },
                revision: copy.revision,
              })),
            }
          : {}),
      };
    }
    case "create": {
      const connectionId = await resolveActiveConnectionId(
        projectId,
        op.provider,
      );
      const post = await create(
        op.entry,
        op.provider,
        connectionId,
        baseStrategyId,
      );
      return {
        revision: null,
        postId: post.id,
        createdRevision: post.revision,
      };
    }
    case "swap": {
      // Never cancel the original post unless the destination network has an
      // active connection to publish through.
      const connectionId = await resolveActiveConnectionId(
        projectId,
        op.provider,
        op.provider === op.post.provider ? op.post.socialConnectionId : null,
      );
      if (!connectionId) {
        throw conflict(
          `${op.provider} has no active account connected to this Project`,
        );
      }
      const made = await create(op.entry, op.provider, connectionId);
      try {
        const flaggedQuotes: FlaggedQuoteAudit[] = [];
        const old = await cancelSocialPost({
          ...base,
          postId: op.post.id,
          revision: op.post.revision,
          applyOpId: opId,
          expectedQuoteRevisions: expectedFlaggedQuoteRevisions ?? {},
          onFlaggedQuotes: (audits) => {
            flaggedQuotes.push(...audits);
          },
        });
        return {
          revision: old.revision,
          postId: made.id,
          createdRevision: made.revision,
          ...serializeFlaggedQuotes(flaggedQuotes),
        };
      } catch (error) {
        // Compensate the replacement draft before settling either a 409/422 refusal
        // or a rollback; if compensation fails, throw a non-refusal error so
        // applyCmoChange rolls back instead of approving with an orphan draft.
        try {
          await cancelUneditedCreatedPost(base, made.id, made.revision);
        } catch (compensationError) {
          throw new Error(
            `swap compensation failed: ${
              compensationError instanceof Error
                ? compensationError.message
                : "could not cancel replacement"
            }`,
          );
        }
        throw error;
      }
    }
  }
}

interface ChainedRevision {
  /** The revision the later undone op restored the post back to logically. */
  fromPrior: number;
  /** The actual live DB revision left after that undo increment. */
  current: number;
}

function expectedLiveRevision(
  postId: string,
  writtenRevision: number,
  chained: ReadonlyMap<string, ChainedRevision>,
): number {
  const entry = chained.get(postId);
  return entry && entry.fromPrior === writtenRevision
    ? entry.current
    : writtenRevision;
}

function seedChainedFromUndone(
  op: CmoApplyOp,
  chained: Map<string, ChainedRevision>,
): void {
  if (!op.undone) return;
  if (op.postId && op.prior && op.undone.revision != null) {
    chained.set(op.postId, {
      fromPrior: op.prior.revision,
      current: op.undone.revision,
    });
  }
  for (const copy of op.undone.copies ?? []) {
    const priorRev =
      op.after?.copies?.find((item) => item.postId === copy.postId)?.prior
        .revision ??
      op.copyPriors?.find((item) => item.postId === copy.postId)?.revision;
    if (priorRev !== undefined) {
      chained.set(copy.postId, {
        fromPrior: priorRev,
        current: copy.revision,
      });
    }
  }
  for (const quote of op.undone.quotes ?? []) {
    const priorRev =
      op.after?.quotes?.find((item) => item.postId === quote.postId)?.prior
        .revision ??
      op.quotePriors?.find((item) => item.postId === quote.postId)?.revision;
    if (priorRev !== undefined) {
      chained.set(quote.postId, {
        fromPrior: priorRev,
        current: quote.revision,
      });
    }
  }
  for (const quote of op.undone.flaggedQuotes ?? []) {
    const priorRev =
      op.after?.flaggedQuotes?.find((item) => item.postId === quote.postId)
        ?.prior.revision ??
      op.flaggedQuotePriors?.find((item) => item.postId === quote.postId)
        ?.revision;
    if (priorRev !== undefined) {
      chained.set(quote.postId, {
        fromPrior: priorRev,
        current: quote.revision,
      });
    }
  }
}

function planningApplyOpId(planning: unknown): string | null {
  return socialPostPlanningSchema.safeParse(planning).data?.applyOpId ?? null;
}

const UNDO_LOCKED_STATUSES = ["PUBLISHING", "PUBLISHED"] as const;

function isUndoLockedStatus(status: string): boolean {
  return status === "PUBLISHING" || status === "PUBLISHED";
}

async function restoreCopyState(
  tx: Prisma.TransactionClient,
  postId: string,
  expectedRevision: number,
  priorState: {
    status: string;
    media: string;
    planning: string | null;
    scheduledByUserId: string | null;
    scheduledByCoworkerId: string | null;
    nextAttemptAt: string | null;
    lastError?: string | null;
    needsAttentionReason?: string | null;
    revision: number;
  },
  requireOpId: string | null,
): Promise<number | null> {
  const current = await tx.socialPost.findUnique({
    where: { id: postId },
    select: { revision: true, status: true, planning: true },
  });
  if (
    !current ||
    current.revision !== expectedRevision ||
    isUndoLockedStatus(current.status)
  ) {
    return null;
  }
  if (requireOpId && planningApplyOpId(current.planning) !== requireOpId) {
    return null;
  }
  const updated = await tx.socialPost.updateMany({
    where: {
      id: postId,
      revision: current.revision,
      status: { notIn: [...UNDO_LOCKED_STATUSES] },
    },
    data: {
      status: priorState.status as
        | "DRAFT"
        | "NEEDS_APPROVAL"
        | "SCHEDULED"
        | "FAILED"
        | "MISSED",
      media: jsonInput(JSON.parse(priorState.media)),
      planning:
        priorState.planning !== null
          ? jsonInput(JSON.parse(priorState.planning))
          : Prisma.DbNull,
      scheduledByUserId: priorState.scheduledByUserId,
      scheduledByCoworkerId: priorState.scheduledByCoworkerId,
      nextAttemptAt: priorState.nextAttemptAt
        ? new Date(priorState.nextAttemptAt)
        : null,
      ...(priorState.lastError !== undefined
        ? { lastError: priorState.lastError }
        : {}),
      ...(priorState.needsAttentionReason !== undefined
        ? { needsAttentionReason: priorState.needsAttentionReason }
        : {}),
      revision: { increment: 1 },
    },
  });
  return updated.count === 1 ? current.revision + 1 : null;
}

async function restoreQuoteState(
  tx: Prisma.TransactionClient,
  postId: string,
  expectedRevision: number,
  priorState: {
    scheduledAt: string | null;
    targetScheduledAt: string;
    nextAttemptAt: string | null;
    revision: number;
  },
  requireTargetTime: boolean,
): Promise<number | null> {
  const current = await tx.socialPost.findUnique({
    where: { id: postId },
    select: { revision: true, status: true, scheduledAt: true },
  });
  if (
    !current ||
    current.revision !== expectedRevision ||
    isUndoLockedStatus(current.status)
  ) {
    return null;
  }
  if (
    requireTargetTime &&
    current.scheduledAt?.toISOString() !== priorState.targetScheduledAt
  ) {
    return null;
  }
  const updated = await tx.socialPost.updateMany({
    where: {
      id: postId,
      revision: current.revision,
      status: { notIn: [...UNDO_LOCKED_STATUSES] },
    },
    data: {
      scheduledAt: priorState.scheduledAt
        ? new Date(priorState.scheduledAt)
        : null,
      nextAttemptAt: priorState.nextAttemptAt
        ? new Date(priorState.nextAttemptAt)
        : null,
      revision: { increment: 1 },
    },
  });
  return updated.count === 1 ? current.revision + 1 : null;
}

async function restoreFlaggedQuoteState(
  tx: Prisma.TransactionClient,
  postId: string,
  expectedRevision: number,
  priorState: {
    status: string;
    nextAttemptAt: string | null;
    lastError: string | null;
    needsAttentionReason: string | null;
    revision: number;
  },
  requireCancelledWarning: boolean,
): Promise<number | null> {
  const current = await tx.socialPost.findUnique({
    where: { id: postId },
    select: { revision: true, status: true, needsAttentionReason: true },
  });
  if (
    !current ||
    current.revision !== expectedRevision ||
    isUndoLockedStatus(current.status)
  ) {
    return null;
  }
  if (
    requireCancelledWarning &&
    current.needsAttentionReason !== QUOTED_POST_CANCELLED
  ) {
    return null;
  }
  const restoredStatus =
    priorState.status === "PUBLISHING" ? "SCHEDULED" : priorState.status;
  const updated = await tx.socialPost.updateMany({
    where: {
      id: postId,
      revision: current.revision,
      status: { notIn: [...UNDO_LOCKED_STATUSES] },
    },
    data: {
      status: restoredStatus as
        | "DRAFT"
        | "NEEDS_APPROVAL"
        | "SCHEDULED"
        | "FAILED"
        | "MISSED",
      nextAttemptAt: priorState.nextAttemptAt
        ? new Date(priorState.nextAttemptAt)
        : null,
      lastError: priorState.lastError,
      needsAttentionReason: priorState.needsAttentionReason,
      revision: { increment: 1 },
    },
  });
  return updated.count === 1 ? current.revision + 1 : null;
}

/**
 * A post the op changed, back as it was, only if nothing else wrote it since.
 * Runs inside the same PostgreSQL transaction as persisting `op.undone` via
 * `runCmoApplyUndoStep`, so a crash can never commit a post restore without
 * its undo receipt.
 */
async function undoOp(
  tx: Prisma.TransactionClient,
  scope: RollbackScope,
  op: CmoApplyOp,
  chained: ReadonlyMap<string, ChainedRevision>,
): Promise<NonNullable<CmoApplyOp["undone"]>> {
  const undoneCopies: { postId: string; revision: number }[] = [];
  const undoneQuotes: { postId: string; revision: number }[] = [];
  const undoneFlaggedQuotes: { postId: string; revision: number }[] = [];
  const buildUndone = (revision: number | null) => ({
    revision,
    ...(undoneCopies.length > 0 ? { copies: undoneCopies } : {}),
    ...(undoneQuotes.length > 0 ? { quotes: undoneQuotes } : {}),
    ...(undoneFlaggedQuotes.length > 0
      ? { flaggedQuotes: undoneFlaggedQuotes }
      : {}),
  });

  // 1. Cancel any created replacement/new draft (resolved by after.postId or durable applyCreateOpId),
  //    strictly at its initial created revision so a later owner edit is never canceled.
  if (op.kind === "create" || op.kind === "swap") {
    const madePost = op.after?.postId
      ? await tx.socialPost.findUnique({
          where: { id: op.after.postId },
          select: { id: true, revision: true, status: true },
        })
      : await tx.socialPost.findFirst({
          where: {
            projectId: scope.projectId,
            planning: { path: ["applyCreateOpId"], equals: op.opId },
          },
          select: { id: true, revision: true, status: true },
        });
    const expectedCreatedRev = op.after?.createdRevision ?? 0;
    if (
      madePost &&
      madePost.status !== "CANCELED" &&
      !isUndoLockedStatus(madePost.status) &&
      madePost.revision === expectedCreatedRev
    ) {
      // Another writer may have attached a quote after creation without
      // bumping madePost.revision; preserve both if any dependent quote exists.
      const dependents = await previewDependentQuotesToFlag(madePost.id, tx);
      if (dependents.length === 0) {
        if (scope.userId) {
          await cancelSocialPost(
            {
              projectId: scope.projectId,
              workspaceId: scope.workspaceId,
              userId: scope.userId,
              postId: madePost.id,
              revision: expectedCreatedRev,
              expectedQuoteRevisions: {},
            },
            tx,
          );
        } else {
          await tx.socialPost.updateMany({
            where: {
              id: madePost.id,
              revision: expectedCreatedRev,
              status: { notIn: ["CANCELED", ...UNDO_LOCKED_STATUSES] },
            },
            data: {
              status: "CANCELED",
              canceledAt: new Date(),
              revision: { increment: 1 },
            },
          });
        }
      }
    }
  }

  // 2. Restore any talking-video copies modified by planSocialPost (both done and intent-crash paths).
  if (op.kind === "update") {
    if (op.after?.copies?.length) {
      for (const copy of op.after.copies) {
        const expectedCopyRev = expectedLiveRevision(
          copy.postId,
          copy.revision,
          chained,
        );
        const restoredCopyRev = await restoreCopyState(
          tx,
          copy.postId,
          expectedCopyRev,
          copy.prior,
          null,
        );
        if (restoredCopyRev !== null) {
          undoneCopies.push({ postId: copy.postId, revision: restoredCopyRev });
        }
      }
    } else if (!op.after && op.copyPriors?.length) {
      for (const copyPrior of op.copyPriors) {
        const expectedCopyRev = expectedLiveRevision(
          copyPrior.postId,
          copyPrior.revision + 1,
          chained,
        );
        const restoredCopyRev = await restoreCopyState(
          tx,
          copyPrior.postId,
          expectedCopyRev,
          copyPrior,
          op.opId,
        );
        if (restoredCopyRev !== null) {
          undoneCopies.push({
            postId: copyPrior.postId,
            revision: restoredCopyRev,
          });
        }
      }
    }
  }

  const restoreMovedQuotes = async (
    parentScheduledAt: Date | null,
  ): Promise<void> => {
    if (op.kind !== "move") return;
    if (op.after?.quotes?.length) {
      for (const quote of op.after.quotes) {
        if (
          parentScheduledAt &&
          quote.prior.scheduledAt &&
          new Date(quote.prior.scheduledAt) <= parentScheduledAt
        ) {
          continue;
        }
        const expectedQuoteRev = expectedLiveRevision(
          quote.postId,
          quote.revision,
          chained,
        );
        const restoredQuoteRev = await restoreQuoteState(
          tx,
          quote.postId,
          expectedQuoteRev,
          quote.prior,
          false,
        );
        if (restoredQuoteRev !== null) {
          undoneQuotes.push({
            postId: quote.postId,
            revision: restoredQuoteRev,
          });
        }
      }
    } else if (!op.after && op.quotePriors?.length) {
      for (const quotePrior of op.quotePriors) {
        if (
          parentScheduledAt &&
          quotePrior.scheduledAt &&
          new Date(quotePrior.scheduledAt) <= parentScheduledAt
        ) {
          continue;
        }
        const expectedQuoteRev = expectedLiveRevision(
          quotePrior.postId,
          quotePrior.revision + 1,
          chained,
        );
        const restoredQuoteRev = await restoreQuoteState(
          tx,
          quotePrior.postId,
          expectedQuoteRev,
          quotePrior,
          true,
        );
        if (restoredQuoteRev !== null) {
          undoneQuotes.push({
            postId: quotePrior.postId,
            revision: restoredQuoteRev,
          });
        }
      }
    }
  };

  // 3. Restore the main post if this op touched one and nothing external wrote it since.
  if (!op.postId || !op.prior) {
    return buildUndone(null);
  }
  const current = await tx.socialPost.findUnique({
    where: { id: op.postId },
    select: {
      revision: true,
      status: true,
      scheduledAt: true,
      text: true,
      planning: true,
    },
  });
  if (!current || current.revision === op.prior.revision) {
    return buildUndone(null);
  }
  if (isUndoLockedStatus(current.status)) {
    await restoreMovedQuotes(current.scheduledAt);
    return buildUndone(null);
  }

  const written = op.after?.revision ?? null;
  if (written !== null) {
    const expectedRev = expectedLiveRevision(op.postId, written, chained);
    if (current.revision !== expectedRev) {
      await restoreMovedQuotes(current.scheduledAt);
      return buildUndone(null);
    }
    // Defense-in-depth for C3: never un-cancel a post whose cancellation was not
    // stamped by this op.
    if (
      (op.kind === "cancel" || op.kind === "swap") &&
      current.status === "CANCELED" &&
      op.prior.planning !== null &&
      planningApplyOpId(current.planning) !== op.opId
    ) {
      return buildUndone(null);
    }
  } else {
    // Unsettled "intent" crash: every forward op stamps planning.applyOpId = op.opId
    // atomically inside its Social write, so ownership is proved by durable opId
    // and single-increment revision rather than fragile field heuristics.
    const expectedIntentRev = expectedLiveRevision(
      op.postId,
      op.prior.revision + 1,
      chained,
    );
    if (
      current.revision !== expectedIntentRev ||
      planningApplyOpId(current.planning) !== op.opId
    ) {
      return buildUndone(null);
    }
  }

  const hasLoggedFlaggedQuotes = Boolean(
    (op.kind === "cancel" || op.kind === "swap") &&
      (op.after?.flaggedQuotes?.length ||
        (!op.after && op.flaggedQuotePriors?.length)),
  );
  const restoreFlaggedQuotes = async (): Promise<void> => {
    if (op.kind !== "cancel" && op.kind !== "swap") return;
    if (op.after?.flaggedQuotes?.length) {
      for (const quote of op.after.flaggedQuotes) {
        const expectedQuoteRev = expectedLiveRevision(
          quote.postId,
          quote.revision,
          chained,
        );
        const restoredQuoteRev = await restoreFlaggedQuoteState(
          tx,
          quote.postId,
          expectedQuoteRev,
          quote.prior,
          false,
        );
        if (restoredQuoteRev !== null) {
          undoneFlaggedQuotes.push({
            postId: quote.postId,
            revision: restoredQuoteRev,
          });
        }
      }
    } else if (!op.after && op.flaggedQuotePriors?.length) {
      for (const quotePrior of op.flaggedQuotePriors) {
        const expectedQuoteRev = expectedLiveRevision(
          quotePrior.postId,
          quotePrior.revision + 1,
          chained,
        );
        const restoredQuoteRev = await restoreFlaggedQuoteState(
          tx,
          quotePrior.postId,
          expectedQuoteRev,
          quotePrior,
          true,
        );
        if (restoredQuoteRev !== null) {
          undoneFlaggedQuotes.push({
            postId: quotePrior.postId,
            revision: restoredQuoteRev,
          });
        }
      }
    }
  };

  let restoredRevision: number | null = null;
  const priorPlanningData =
    op.prior.planning !== null
      ? jsonInput(JSON.parse(op.prior.planning))
      : Prisma.DbNull;
  if (current.status === "CANCELED") {
    if (scope.userId) {
      const priorStatus = op.prior.status as
        | "DRAFT"
        | "NEEDS_APPROVAL"
        | "SCHEDULED";
      let restoredAsScheduled = false;
      if (priorStatus === "SCHEDULED") {
        await tx.$executeRaw`SAVEPOINT cmo_undo_restore`;
        try {
          const restored = await restoreCanceledSocialPost(
            {
              projectId: scope.projectId,
              workspaceId: scope.workspaceId,
              organizationId: scope.organizationId,
              userId: scope.userId,
              postId: op.postId,
              revision: current.revision,
              status: "SCHEDULED",
              scheduledAt: op.prior.scheduledAt
                ? new Date(op.prior.scheduledAt)
                : null,
              ...(op.prior.timezone ? { timezone: op.prior.timezone } : {}),
              ...(hasLoggedFlaggedQuotes
                ? { skipDependentQuoteReset: true }
                : {}),
            },
            tx,
          );
          await tx.$executeRaw`RELEASE SAVEPOINT cmo_undo_restore`;
          restoredRevision = restored.revision;
          restoredAsScheduled = true;
        } catch (error) {
          // If a scheduled slot passed (400) or a connection disconnected (409/422) while
          // crashed, roll back to the savepoint and restore as a DRAFT instead of leaving
          // the post canceled or wedging recovery.
          const status = (error as { status?: unknown } | null)?.status;
          if (status !== 400 && status !== 409 && status !== 422) throw error;
          await tx.$executeRaw`ROLLBACK TO SAVEPOINT cmo_undo_restore`;
          await tx.$executeRaw`RELEASE SAVEPOINT cmo_undo_restore`;
          const restored = await restoreCanceledSocialPost(
            {
              projectId: scope.projectId,
              workspaceId: scope.workspaceId,
              organizationId: scope.organizationId,
              userId: scope.userId,
              postId: op.postId,
              revision: current.revision,
              status: "DRAFT",
              scheduledAt: op.prior.scheduledAt
                ? new Date(op.prior.scheduledAt)
                : null,
              ...(op.prior.timezone ? { timezone: op.prior.timezone } : {}),
              ...(hasLoggedFlaggedQuotes
                ? { skipDependentQuoteReset: true }
                : {}),
            },
            tx,
          );
          restoredRevision = restored.revision;
        }
      } else {
        const restored = await restoreCanceledSocialPost(
          {
            projectId: scope.projectId,
            workspaceId: scope.workspaceId,
            organizationId: scope.organizationId,
            userId: scope.userId,
            postId: op.postId,
            revision: current.revision,
            status: priorStatus,
            scheduledAt: op.prior.scheduledAt
              ? new Date(op.prior.scheduledAt)
              : null,
            ...(op.prior.timezone ? { timezone: op.prior.timezone } : {}),
            ...(hasLoggedFlaggedQuotes
              ? { skipDependentQuoteReset: true }
              : {}),
          },
          tx,
        );
        restoredRevision = restored.revision;
      }
      // Restore exact pre-cancel planning (clearing the cancel op's applyOpId stamp)
      // plus original scheduler & retry metadata (when scheduled restore succeeded)
      // in the same transaction without bumping revision again.
      if (restoredRevision !== null) {
        await tx.socialPost.update({
          where: { id: op.postId },
          data: {
            planning: priorPlanningData,
            ...(restoredAsScheduled
              ? {
                  ...(op.prior.scheduledByUserId !== undefined
                    ? { scheduledByUserId: op.prior.scheduledByUserId }
                    : {}),
                  ...(op.prior.scheduledByCoworkerId !== undefined
                    ? { scheduledByCoworkerId: op.prior.scheduledByCoworkerId }
                    : {}),
                  ...(op.prior.nextAttemptAt !== undefined
                    ? {
                        nextAttemptAt: op.prior.nextAttemptAt
                          ? new Date(op.prior.nextAttemptAt)
                          : null,
                      }
                    : {}),
                }
              : {}),
          },
        });
      }
    } else {
      const updated = await tx.socialPost.updateMany({
        where: {
          id: op.postId,
          revision: current.revision,
          status: { notIn: [...UNDO_LOCKED_STATUSES] },
        },
        data: {
          status: op.prior.status as "DRAFT" | "NEEDS_APPROVAL" | "SCHEDULED",
          canceledAt: null,
          scheduledAt: op.prior.scheduledAt
            ? new Date(op.prior.scheduledAt)
            : null,
          planning: priorPlanningData,
          ...(op.prior.timezone !== undefined
            ? { timezone: op.prior.timezone }
            : {}),
          ...(op.prior.scheduledByUserId !== undefined
            ? { scheduledByUserId: op.prior.scheduledByUserId }
            : {}),
          ...(op.prior.scheduledByCoworkerId !== undefined
            ? { scheduledByCoworkerId: op.prior.scheduledByCoworkerId }
            : {}),
          ...(op.prior.nextAttemptAt !== undefined
            ? {
                nextAttemptAt: op.prior.nextAttemptAt
                  ? new Date(op.prior.nextAttemptAt)
                  : null,
              }
            : {}),
          revision: { increment: 1 },
        },
      });
      if (updated.count === 1) restoredRevision = current.revision + 1;
    }
  } else {
    const data: Prisma.SocialPostUncheckedUpdateManyInput = {
      status: op.prior.status as "DRAFT" | "NEEDS_APPROVAL" | "SCHEDULED",
      scheduledAt: op.prior.scheduledAt ? new Date(op.prior.scheduledAt) : null,
      ...(op.prior.timezone !== undefined
        ? { timezone: op.prior.timezone }
        : {}),
      text: op.prior.text,
      ...(op.prior.media !== undefined
        ? { media: jsonInput(JSON.parse(op.prior.media)) }
        : {}),
      planning: priorPlanningData,
      socialConnectionId: op.prior.socialConnectionId,
      ...(op.prior.scheduledByUserId !== undefined
        ? { scheduledByUserId: op.prior.scheduledByUserId }
        : {}),
      ...(op.prior.scheduledByCoworkerId !== undefined
        ? { scheduledByCoworkerId: op.prior.scheduledByCoworkerId }
        : {}),
      ...(op.prior.nextAttemptAt !== undefined
        ? {
            nextAttemptAt: op.prior.nextAttemptAt
              ? new Date(op.prior.nextAttemptAt)
              : null,
          }
        : {}),
      revision: { increment: 1 },
    };
    const updated = await tx.socialPost.updateMany({
      where: {
        id: op.postId,
        revision: current.revision,
        status: { notIn: [...UNDO_LOCKED_STATUSES] },
      },
      data,
    });
    if (updated.count === 1) restoredRevision = current.revision + 1;
  }

  // 4. Restore dependent quoting posts cascade-moved or flagged/failed with this post.
  const effectiveParentTime =
    restoredRevision !== null
      ? op.prior.scheduledAt
        ? new Date(op.prior.scheduledAt)
        : null
      : current.scheduledAt;
  await restoreMovedQuotes(effectiveParentTime);
  if (restoredRevision !== null) {
    await restoreFlaggedQuotes();
  }

  return buildUndone(restoredRevision);
}

async function runUndoOps(
  scope: RollbackScope,
  candidateId: string,
): Promise<void> {
  const version = await prisma.marketingStrategy.findUnique({
    where: { id: candidateId },
    select: { plan: true },
  });
  const ops = cmoApplyLogOf(version?.plan)?.ops ?? [];
  const chained = new Map<string, ChainedRevision>();
  for (const op of [...ops].reverse()) {
    if (op.state === "refused") continue;
    if (op.undone) {
      seedChainedFromUndone(op, chained);
      continue;
    }
    const undone = await runCmoApplyUndoStep(
      candidateId,
      op.opId,
      (tx, liveOp) => undoOp(tx, scope, liveOp, chained),
    );
    if (undone) {
      seedChainedFromUndone({ ...op, undone }, chained);
    }
  }
}

async function rollBack(
  scope: RollbackScope,
  candidateId: string,
): Promise<void> {
  const before = await prisma.marketingStrategy.findUnique({
    where: { id: candidateId },
    select: { plan: true },
  });
  const initialLog = cmoApplyLogOf(before?.plan);
  if (
    !initialLog ||
    (initialLog.state !== "applying" && initialLog.state !== "undoing")
  ) {
    return;
  }
  if (initialLog.state === "applying") {
    await setCmoApplyState(candidateId, "undoing");
  }
  await runUndoOps(scope, candidateId);
  await setCmoApplyState(candidateId, "undone");
}

export type CmoUndoOutcome =
  | { undone: true; baseVersionId: string }
  | { undone: false; reason: string };

/**
 * Replays a committed mid-month applyLog in reverse using `undoOp`, then
 * atomically demotes `candidateId`, restores `baseVersionId` as approved, and
 * transfers unpublished posts back to `baseVersionId`.
 */
export async function undoAppliedCmoChange(input: {
  candidateId: string;
  userId: string;
  now?: Date;
}): Promise<CmoUndoOutcome> {
  const now = input.now ?? new Date();
  const version = await prisma.marketingStrategy.findUnique({
    where: { id: input.candidateId },
    select: {
      projectId: true,
      project: {
        select: {
          workspace: {
            select: { id: true, userId: true, organizationId: true },
          },
        },
      },
    },
  });
  if (!version) return { undone: false, reason: "no such version" };
  const workspace = version.project.workspace;
  if (!(await mayApproveMarketingStrategy(input.userId, workspace))) {
    return { undone: false, reason: "only an owner or admin approves" };
  }
  const started = await beginCmoChangeUndo({
    candidateId: input.candidateId,
    now,
  });
  if (!started.started) {
    return { undone: false, reason: started.reason };
  }
  await runUndoOps(
    {
      projectId: version.projectId,
      workspaceId: workspace.id,
      organizationId: workspace.organizationId,
      userId: input.userId,
    },
    input.candidateId,
  );
  const committed = await commitCmoChangeUndo({
    candidateId: input.candidateId,
    userId: input.userId,
    now,
  });
  if (committed !== "undone") {
    return { undone: false, reason: `undo not committed: ${committed}` };
  }
  return { undone: true, baseVersionId: started.baseVersionId };
}

function plannedOpKey(op: CmoPlannedOp): string {
  const postId = "post" in op ? op.post.id : "";
  const revision = "post" in op ? String(op.post.revision) : "";
  const scheduledAt = op.kind === "move" ? op.scheduledAt.toISOString() : "";
  const provider = "provider" in op ? op.provider : "";
  const format = "entry" in op ? op.entry.format : "";
  return `${op.kind}|${op.entryId}|${postId}|${revision}|${scheduledAt}|${provider}|${format}`;
}

export type CmoSummaryFieldDiff = {
  from: string;
  to: string;
};

export type CmoCandidateChangesSummary = {
  postOps: string[];
  calendarChanges: {
    added: string[];
    removedOrSkipped: string[];
    modified: string[];
  };
  strategyFieldsChanged: string[];
  strategyFieldUpdates: Record<string, CmoSummaryFieldDiff>;
  declaredChanges: string[];
  /** Newly introduced or changed concrete currency/percentage numeric cores for deterministic grounding checks. */
  newFactualFigures?: string[];
  truncated: boolean;
};

const CURRENCY_SYMBOL_TO_CODE: Readonly<Record<string, string>> = {
  $: "USD",
  "€": "EUR",
  "£": "GBP",
  "¥": "JPY",
};

const CURRENCY_UNIT_TO_CODE: Readonly<Record<string, string>> = {
  usd: "USD",
  eur: "EUR",
  gbp: "GBP",
  chf: "CHF",
  cad: "CAD",
  aud: "AUD",
  jpy: "JPY",
  dollar: "USD",
  dollars: "USD",
  euro: "EUR",
  euros: "EUR",
  pound: "GBP",
  pounds: "GBP",
  cent: "CENT",
  cents: "CENT",
};

const SYMBOL_CURRENCY_RE =
  /([$€£¥])\s*(\d[\d,]*(?:\.\d+)?)(?:\s*([kKmMbB])(?=\b|[^A-Za-z]))?/g;
const CODE_CURRENCY_RE =
  /\b(USD|EUR|GBP|CHF|CAD|AUD|JPY)\s*(\d[\d,]*(?:\.\d+)?)(?:\s*([kKmMbB])(?=\b|[^A-Za-z]))?\b/gi;
const SUFFIX_CURRENCY_RE =
  /\b(\d[\d,]*(?:\.\d+)?)(?:\s*([kKmMbB]))?\s*(USD|EUR|GBP|CHF|CAD|AUD|JPY|dollars?|euros?|pounds?|cents?)\b/gi;
const PERCENT_FIGURE_RE = /\b(\d[\d,]*(?:\.\d+)?)\s*(?:%|percent\b)/gi;

function scaleMultiplier(scale: string | undefined): number {
  switch (scale?.toLowerCase()) {
    case "k":
      return 1_000;
    case "m":
      return 1_000_000;
    case "b":
      return 1_000_000_000;
    default:
      return 1;
  }
}

function canonicalAmount(value: number): string {
  return String(Math.round(value * 100) / 100);
}

/**
 * Extracts unit-tagged concrete factual figures (`currency:<CODE>:<amount>`
 * and `percent:<amount>`) so currency amounts match ONLY currency-marked
 * evidence (never bare page/list numbers like `"Page 49"`) and percentages
 * match ONLY percentage-marked evidence.
 */
function extractTypedFactualFigures(text: string): Set<string> {
  const figures = new Set<string>();
  const addCurrency = (
    code: string,
    rawNum: string,
    scale: string | undefined,
  ) => {
    const base = Number(rawNum.replaceAll(",", ""));
    if (!Number.isFinite(base)) return;
    const value = base * scaleMultiplier(scale);
    if (!Number.isFinite(value)) return;
    if (code === "CENT") {
      figures.add(`currency:USD:${canonicalAmount(value / 100)}`);
      figures.add(`currency:CENT:${canonicalAmount(value)}`);
      return;
    }
    figures.add(`currency:${code}:${canonicalAmount(value)}`);
  };
  for (const match of text.matchAll(SYMBOL_CURRENCY_RE)) {
    const code = CURRENCY_SYMBOL_TO_CODE[match[1] ?? ""];
    if (code && match[2]) addCurrency(code, match[2], match[3]);
  }
  for (const match of text.matchAll(CODE_CURRENCY_RE)) {
    const code = CURRENCY_UNIT_TO_CODE[(match[1] ?? "").toLowerCase()];
    if (code && match[2]) addCurrency(code, match[2], match[3]);
  }
  for (const match of text.matchAll(SUFFIX_CURRENCY_RE)) {
    const code = CURRENCY_UNIT_TO_CODE[(match[3] ?? "").toLowerCase()];
    if (code && match[1]) addCurrency(code, match[1], match[2]);
  }
  for (const match of text.matchAll(PERCENT_FIGURE_RE)) {
    const value = Number((match[1] ?? "").replaceAll(",", ""));
    if (!Number.isFinite(value)) continue;
    figures.add(`percent:${canonicalAmount(value)}`);
  }
  return figures;
}

function diffTypedFigures(fromText: string, toText: string): string[] {
  const fromFigures = extractTypedFactualFigures(fromText);
  const added: string[] = [];
  for (const token of extractTypedFactualFigures(toText)) {
    if (!fromFigures.has(token)) added.push(token);
  }
  return added;
}

const PAID_AD_CHANNELS = new Set(["google_ads", "meta_ads"]);

function isPaidAdChannel(channel: string): boolean {
  return PAID_AD_CHANNELS.has(channel.trim().toLowerCase());
}

const PREFIXED_CURRENCY_SYMBOL_TO_CODE: Readonly<Record<string, string>> = {
  us$: "USD",
  ca$: "CAD",
  c$: "CAD",
  au$: "AUD",
  a$: "AUD",
  nz$: "NZD",
  hk$: "HKD",
  sg$: "SGD",
  s$: "SGD",
  mx$: "MXN",
  r$: "BRL",
  $: "USD",
  "€": "EUR",
  "£": "GBP",
  "¥": "JPY",
  "₹": "INR",
};

const BUDGET_ISO_CODES = [
  "USD",
  "EUR",
  "GBP",
  "CHF",
  "CAD",
  "AUD",
  "JPY",
  "SEK",
  "NOK",
  "DKK",
  "PLN",
  "CZK",
  "HUF",
  "RON",
  "BGN",
  "NZD",
  "SGD",
  "HKD",
  "INR",
  "BRL",
  "MXN",
  "CNY",
  "RMB",
  "KRW",
  "TWD",
  "ZAR",
  "AED",
  "SAR",
  "ILS",
  "TRY",
  "THB",
  "MYR",
  "IDR",
  "PHP",
  "VND",
  "COP",
  "CLP",
  "ARS",
  "PEN",
] as const;

const BUDGET_CURRENCY_UNIT_TO_CODE: Readonly<Record<string, string>> = {
  ...Object.fromEntries(
    BUDGET_ISO_CODES.map((code) => [
      code.toLowerCase(),
      code === "RMB" ? "CNY" : code,
    ]),
  ),
  dollar: "USD",
  dollars: "USD",
  euro: "EUR",
  euros: "EUR",
  pound: "GBP",
  pounds: "GBP",
  cent: "CENT",
  cents: "CENT",
};

const BUDGET_SYM_SRC =
  "(?:(?<![A-Za-z])(?:US|CA|AU|NZ|HK|SG|MX|C|A|S|R)\\$|[$€£¥₹])";
const BUDGET_ISO_SRC = BUDGET_ISO_CODES.join("|");
const BUDGET_UNIT_SRC = `(?:${BUDGET_ISO_SRC}|dollars?|euros?|pounds?|cents?)`;
const BUDGET_NUM_SRC =
  "(\\d[\\d,]*(?:\\.\\d+)?)(?![\\d.,])(?:\\s*([kKmMbB])(?=\\b|[^A-Za-z]))?";
const BUDGET_RANGE_SEP_SRC = "(?:\\s*[-–—]\\s*|\\s+to\\s+)";

const BUDGET_PERCENT_SPAN_RE =
  /(?<![\w.,-])\d[\d,]*(?:\.\d+)?(?![\d.,])(?:\s*(?:[-–—]|\bto\b)\s*\d[\d,]*(?:\.\d+)?(?![\d.,]))?\s*(?:%|percent\b)/gi;
const BUDGET_ISO_DATE_SPAN_RE = /\b\d{4}-\d{2}-\d{2}\b/g;
const BUDGET_DURATION_SPAN_RE =
  /\b\d[\d,]*(?:\.\d+)?(?![\d.,])\s*(?:days?|weeks?|wks?|months?|mos?|years?|yrs?|hours?|hrs?|posts?|pieces?|ads?|campaigns?|clicks?|leads?|impressions?)\b|\bQ[1-4]\b/gi;

const BUDGET_SYMBOL_RANGE_RE = new RegExp(
  `(${BUDGET_SYM_SRC})\\s*${BUDGET_NUM_SRC}(?:\\s*(${BUDGET_UNIT_SRC})\\b)?${BUDGET_RANGE_SEP_SRC}(?:(${BUDGET_SYM_SRC})\\s*|\\b(${BUDGET_ISO_SRC})\\s*(?:[$€£¥₹]\\s*)?)?${BUDGET_NUM_SRC}(?:\\s*(${BUDGET_UNIT_SRC})\\b)?`,
  "gi",
);
const BUDGET_CODE_RANGE_RE = new RegExp(
  `\\b(${BUDGET_ISO_SRC})\\s*(?:[$€£¥₹]\\s*)?${BUDGET_NUM_SRC}${BUDGET_RANGE_SEP_SRC}(?:\\b(${BUDGET_ISO_SRC})\\s*)?(?:(${BUDGET_SYM_SRC})\\s*)?${BUDGET_NUM_SRC}(?:\\s*(${BUDGET_UNIT_SRC})\\b)?`,
  "gi",
);
const BUDGET_SUFFIX_RANGE_RE = new RegExp(
  `(?<![\\w.,-])${BUDGET_NUM_SRC}${BUDGET_RANGE_SEP_SRC}${BUDGET_NUM_SRC}\\s*(${BUDGET_UNIT_SRC})\\b`,
  "gi",
);
const BUDGET_SYMBOL_SINGLE_RE = new RegExp(
  `(${BUDGET_SYM_SRC})\\s*${BUDGET_NUM_SRC}(?:\\s*(${BUDGET_UNIT_SRC})\\b)?`,
  "gi",
);
const BUDGET_CODE_SINGLE_RE = new RegExp(
  `\\b(${BUDGET_ISO_SRC})\\s*(?:[$€£¥₹]\\s*)?${BUDGET_NUM_SRC}`,
  "gi",
);
const BUDGET_SUFFIX_SINGLE_RE = new RegExp(
  `(?<![\\w.,-])${BUDGET_NUM_SRC}\\s*(${BUDGET_UNIT_SRC})\\b`,
  "gi",
);
const BARE_BUDGET_RANGE_RE = new RegExp(
  `(?<![\\w.,-])${BUDGET_NUM_SRC}${BUDGET_RANGE_SEP_SRC}${BUDGET_NUM_SRC}(?!\\s*(?:%|percent\\b|[-–—]))`,
  "gi",
);
const BARE_BUDGET_AMOUNT_RE =
  /(?<![\w.,-])(\d[\d,]*(?:\.\d+)?)(?![\d.,])(?:\s*([kKmMbB])(?=\b|[^A-Za-z]))?(?!\s*(?:%|percent\b|[-–—]))/gi;

const DAILY_BUDGET_CADENCE_RE =
  /(?:\/\s*day\b|\b(?:per|a|each)\s+day\b|\bdaily\b)/i;
const WEEKLY_BUDGET_CADENCE_RE =
  /(?:\/\s*(?:week|wk)\b|\b(?:per|a|each)\s+(?:week|wk)\b|\bweekly\b)/i;
const EXPLICIT_ZERO_BUDGET_RE =
  /^(?:none|n\/?a|nil|zero|free|unpaid|organic(?:\s+only)?|100%\s*organic(?:\s+only)?|0%\s*paid(?:\s+ads)?|no\s+(?:paid\s+)?(?:ad\s+)?(?:budget|spend|ads|cost)(?:\s+yet|\s+planned)?)(?:\s*\((?:organic(?:\s+only)?|no\s+(?:paid\s+)?(?:ad\s+)?(?:budget|spend|ads)|free)\))?[.!]?$/i;
const UNPARSEABLE_SPEND_CUE_RE =
  /\b(?:tbd|tba|to\s+be\s+determined|flexible|uncapped|unlimited|varies|as\s+needed|hundred|thousand|million)\b/i;

function maskSpan(text: string, start: number, length: number): string {
  return `${text.slice(0, start)}${" ".repeat(length)}${text.slice(start + length)}`;
}

function maskRegexSpans(text: string, re: RegExp): string {
  let out = text;
  for (const match of text.matchAll(re)) {
    if (match.index !== undefined) {
      out = maskSpan(out, match.index, match[0].length);
    }
  }
  return out;
}

function parseScaledAmount(
  rawNum: string | undefined,
  scale: string | undefined,
): number | null {
  if (!rawNum) return null;
  const base = Number(rawNum.replaceAll(",", ""));
  if (!Number.isFinite(base)) return null;
  const value = base * scaleMultiplier(scale);
  return Number.isFinite(value) ? value : null;
}

function resolveBudgetSymbol(symbol: string | undefined): string | null {
  if (!symbol) return null;
  return PREFIXED_CURRENCY_SYMBOL_TO_CODE[symbol.trim().toLowerCase()] ?? null;
}

function resolveBudgetUnit(unit: string | undefined): string | null {
  if (!unit) return null;
  return BUDGET_CURRENCY_UNIT_TO_CODE[unit.trim().toLowerCase()] ?? null;
}

function budgetCadenceRank(text: string | undefined): number {
  if (!text) return 1;
  if (DAILY_BUDGET_CADENCE_RE.test(text)) return 3;
  if (WEEKLY_BUDGET_CADENCE_RE.test(text)) return 2;
  return 1;
}

type ParsedBudgetText = {
  totals: Map<string, number>;
  cadenceRank: number;
  isExplicitZero: boolean;
  isUnparseable: boolean;
};

function parseBudgetText(
  text: string | undefined,
  defaultCurrency = "USD",
): ParsedBudgetText {
  const totals = new Map<string, number>();
  const trimmed = text?.trim() ?? "";
  if (!trimmed) {
    return {
      totals,
      cadenceRank: 1,
      isExplicitZero: true,
      isUnparseable: false,
    };
  }
  const fallbackCode = defaultCurrency.trim().toUpperCase() || "USD";
  let sawExplicitZero = false;
  const addValue = (code: string, value: number | null) => {
    if (value === null) return;
    if (value === 0) {
      sawExplicitZero = true;
      return;
    }
    if (value < 0) return;
    const normalizedCode = code === "CENT" ? "USD" : code;
    const normalizedValue = code === "CENT" ? value / 100 : value;
    totals.set(
      normalizedCode,
      Math.round(((totals.get(normalizedCode) ?? 0) + normalizedValue) * 100) /
        100,
    );
  };
  const addRange = (
    code1: string,
    val1: number | null,
    code2: string,
    val2: number | null,
  ) => {
    if (val1 === null && val2 === null) return;
    if (code1 === code2) {
      const upper = Math.max(val1 ?? 0, val2 ?? 0);
      addValue(code1, upper);
      return;
    }
    addValue(code1, val1);
    addValue(code2, val2);
  };

  let remaining = maskRegexSpans(trimmed, BUDGET_PERCENT_SPAN_RE);
  remaining = maskRegexSpans(remaining, BUDGET_ISO_DATE_SPAN_RE);

  // 1. Explicit-currency ranges (upper bound).
  let next = remaining;
  for (const match of remaining.matchAll(BUDGET_SYMBOL_RANGE_RE)) {
    const sym1 = match[1];
    const val1 = parseScaledAmount(match[2], match[3]);
    const unit1 = resolveBudgetUnit(match[4]);
    const sym2 = resolveBudgetSymbol(match[5]);
    const code2Lead = resolveBudgetUnit(match[6]);
    const val2 = parseScaledAmount(match[7], match[8]);
    const unit2 = resolveBudgetUnit(match[9]);
    const sym1Code = resolveBudgetSymbol(sym1);
    const code1 =
      unit1 ??
      (sym1 === "$" && unit2 ? unit2 : (sym1Code ?? code2Lead ?? fallbackCode));
    const code2 = unit2 ?? code2Lead ?? sym2 ?? code1;
    addRange(code1, val1, code2, val2);
    if (match.index !== undefined) {
      next = maskSpan(next, match.index, match[0].length);
    }
  }
  remaining = next;

  next = remaining;
  for (const match of remaining.matchAll(BUDGET_CODE_RANGE_RE)) {
    const code1 = resolveBudgetUnit(match[1]) ?? fallbackCode;
    const val1 = parseScaledAmount(match[2], match[3]);
    const code2Lead = resolveBudgetUnit(match[4]);
    const sym2 = resolveBudgetSymbol(match[5]);
    const val2 = parseScaledAmount(match[6], match[7]);
    const unit2 = resolveBudgetUnit(match[8]);
    const code2 = unit2 ?? code2Lead ?? sym2 ?? code1;
    addRange(code1, val1, code2, val2);
    if (match.index !== undefined) {
      next = maskSpan(next, match.index, match[0].length);
    }
  }
  remaining = next;

  next = remaining;
  for (const match of remaining.matchAll(BUDGET_SUFFIX_RANGE_RE)) {
    const val1 = parseScaledAmount(match[1], match[2]);
    const val2 = parseScaledAmount(match[3], match[4]);
    const code = resolveBudgetUnit(match[5]) ?? fallbackCode;
    addRange(code, val1, code, val2);
    if (match.index !== undefined) {
      next = maskSpan(next, match.index, match[0].length);
    }
  }
  remaining = next;

  // 2. Single explicit-currency amounts (honoring trailing ISO codes paired with $).
  next = remaining;
  for (const match of remaining.matchAll(BUDGET_SYMBOL_SINGLE_RE)) {
    const symCode = resolveBudgetSymbol(match[1]);
    const unitCode = resolveBudgetUnit(match[4]);
    const code = unitCode ?? symCode;
    if (code) {
      addValue(code, parseScaledAmount(match[2], match[3]));
      if (match.index !== undefined) {
        next = maskSpan(next, match.index, match[0].length);
      }
    }
  }
  remaining = next;

  next = remaining;
  for (const match of remaining.matchAll(BUDGET_CODE_SINGLE_RE)) {
    const code = resolveBudgetUnit(match[1]);
    if (code) {
      addValue(code, parseScaledAmount(match[2], match[3]));
      if (match.index !== undefined) {
        next = maskSpan(next, match.index, match[0].length);
      }
    }
  }
  remaining = next;

  next = remaining;
  for (const match of remaining.matchAll(BUDGET_SUFFIX_SINGLE_RE)) {
    const code = resolveBudgetUnit(match[3]);
    if (code) {
      addValue(code, parseScaledAmount(match[1], match[2]));
      if (match.index !== undefined) {
        next = maskSpan(next, match.index, match[0].length);
      }
    }
  }
  remaining = next;

  // 3. Mask non-money duration/count phrases, then scan remaining bare ranges & amounts.
  remaining = maskRegexSpans(remaining, BUDGET_DURATION_SPAN_RE);

  next = remaining;
  for (const match of remaining.matchAll(BARE_BUDGET_RANGE_RE)) {
    const val1 = parseScaledAmount(match[1], match[2]);
    const val2 = parseScaledAmount(match[3], match[4]);
    addRange(fallbackCode, val1, fallbackCode, val2);
    if (match.index !== undefined) {
      next = maskSpan(next, match.index, match[0].length);
    }
  }
  remaining = next;

  next = remaining;
  for (const match of remaining.matchAll(BARE_BUDGET_AMOUNT_RE)) {
    addValue(fallbackCode, parseScaledAmount(match[1], match[2]));
    if (match.index !== undefined) {
      next = maskSpan(next, match.index, match[0].length);
    }
  }
  remaining = next;

  const hasPositive = totals.size > 0;
  const hasUnparseableCue = UNPARSEABLE_SPEND_CUE_RE.test(remaining);
  const isExplicitZero =
    !hasPositive &&
    !hasUnparseableCue &&
    (sawExplicitZero || EXPLICIT_ZERO_BUDGET_RE.test(trimmed));
  const isUnparseable = (!hasPositive && !isExplicitZero) || hasUnparseableCue;

  return {
    totals,
    cadenceRank: budgetCadenceRank(trimmed),
    isExplicitZero,
    isUnparseable,
  };
}

/**
 * Extracts positive currency totals keyed by ISO currency code from free-text
 * budget strings (e.g. "$500 USD + SEK 5000" -> { USD: 500, SEK: 5000 },
 * "$500-$1,000" -> { USD: 1000 }, "$500 EUR" -> { EUR: 500 }).
 */
export function extractCurrencyTotals(
  text: string | undefined,
  defaultCurrency = "USD",
): Map<string, number> {
  return parseBudgetText(text, defaultCurrency).totals;
}

function budgetTextRequiresApproval(
  baseText: string | undefined,
  nextText: string | undefined,
  baseCurrency: string,
  nextCurrency: string,
): boolean {
  const baseTrimmed = baseText?.trim() ?? "";
  const nextTrimmed = nextText?.trim() ?? "";
  if (nextTrimmed === baseTrimmed) return false;
  const baseParsed = parseBudgetText(baseTrimmed, baseCurrency);
  const nextParsed = parseBudgetText(nextTrimmed, nextCurrency);
  if (nextParsed.isUnparseable) return true;
  if (
    !nextParsed.isExplicitZero &&
    nextParsed.cadenceRank >= 2 &&
    nextParsed.cadenceRank > baseParsed.cadenceRank
  ) {
    return true;
  }
  return currencyTotalsIncreased(baseParsed.totals, nextParsed.totals);
}

function currencyTotalsIncreased(
  baseTotals: ReadonlyMap<string, number>,
  nextTotals: ReadonlyMap<string, number>,
): boolean {
  for (const [code, nextVal] of nextTotals) {
    if (nextVal > (baseTotals.get(code) ?? 0)) return true;
  }
  return false;
}

function mergeCurrencyTotals(
  target: Map<string, number>,
  addition: ReadonlyMap<string, number>,
): void {
  for (const [code, value] of addition) {
    target.set(code, Math.round(((target.get(code) ?? 0) + value) * 100) / 100);
  }
}

function budgetLineTotals(
  lines: readonly { item: string; amount: string }[] | undefined,
  defaultCurrency: string,
): Map<string, number> {
  const combined = new Map<string, number>();
  for (const line of lines ?? []) {
    mergeCurrencyTotals(
      combined,
      extractCurrencyTotals(line.amount, defaultCurrency),
    );
  }
  return combined;
}

function budgetLinesByItem(
  lines: readonly { item: string; amount: string }[] | undefined,
  defaultCurrency: string,
): Map<string, Map<string, number>> {
  const byItem = new Map<string, Map<string, number>>();
  for (const line of lines ?? []) {
    const key = line.item.trim().toLowerCase();
    const totals = extractCurrencyTotals(line.amount, defaultCurrency);
    if (totals.size === 0) continue;
    const existing = byItem.get(key) ?? new Map<string, number>();
    mergeCurrencyTotals(existing, totals);
    byItem.set(key, existing);
  }
  return byItem;
}

/**
 * Deterministic check for whether a mid-month strategy patch introduces new or
 * increased paid ad spend, a new paid ad channel, a new paid ad calendar entry,
 * a new/increased paid ad campaign, or a new/increased budget spend line.
 * Returns a plain-English reason when explicit owner approval is required, or
 * null when the change carries no new or increased paid ad commitment.
 */
export function paidAdApprovalReason(
  basePlan: MarketingStrategyPlan,
  nextPlan: MarketingStrategyPlan,
): string | null {
  const baseMonthly = basePlan.ads?.monthly ?? 0;
  const nextMonthly = nextPlan.ads?.monthly ?? 0;
  if (nextMonthly > baseMonthly) {
    return "new or increased paid ad budget requires explicit approval; it waits for your approval";
  }
  const baseCurrency =
    (basePlan.ads?.currency ?? "USD").trim().toUpperCase() || "USD";
  const nextCurrency =
    (nextPlan.ads?.currency ?? "USD").trim().toUpperCase() || "USD";
  if (nextMonthly > 0 && baseCurrency !== nextCurrency) {
    return "changing paid ad budget currency requires explicit approval; it waits for your approval";
  }
  const baseAdChannels = new Set(
    (basePlan.channels ?? [])
      .map((channel) => channel.channel.trim().toLowerCase())
      .filter(isPaidAdChannel),
  );
  for (const channel of nextPlan.channels ?? []) {
    const key = channel.channel.trim().toLowerCase();
    if (isPaidAdChannel(key) && !baseAdChannels.has(key)) {
      return "adding a paid ad channel requires explicit approval; it waits for your approval";
    }
  }
  const baseCalendarById = new Map(
    (basePlan.calendar ?? []).map((entry) => [entry.id, entry] as const),
  );
  for (const entry of nextPlan.calendar ?? []) {
    if (entry.status === "skipped" || !isPaidAdChannel(entry.channel)) continue;
    const priorEntry = baseCalendarById.get(entry.id);
    if (
      !priorEntry ||
      priorEntry.status === "skipped" ||
      !isPaidAdChannel(priorEntry.channel)
    ) {
      return "adding a new paid ad entry requires explicit approval; it waits for your approval";
    }
  }
  const baseCampaignById = new Map(
    (basePlan.campaigns ?? []).map(
      (campaign) => [campaign.id, campaign] as const,
    ),
  );
  for (const campaign of nextPlan.campaigns ?? []) {
    const priorCampaign = baseCampaignById.get(campaign.id);
    const nextAdChs = (campaign.channels ?? [])
      .map((ch) => ch.trim().toLowerCase())
      .filter(isPaidAdChannel);
    if (nextAdChs.length > 0) {
      if (!priorCampaign) {
        return "adding a new paid ad campaign requires explicit approval; it waits for your approval";
      }
      const baseAdChs = new Set(
        (priorCampaign.channels ?? [])
          .map((ch) => ch.trim().toLowerCase())
          .filter(isPaidAdChannel),
      );
      if (nextAdChs.some((ch) => !baseAdChs.has(ch))) {
        return "adding paid ads to a campaign requires explicit approval; it waits for your approval";
      }
    }
    if (
      budgetTextRequiresApproval(
        priorCampaign?.budget,
        campaign.budget,
        baseCurrency,
        nextCurrency,
      )
    ) {
      return nextAdChs.length > 0
        ? "increasing a paid ad campaign budget requires explicit approval; it waits for your approval"
        : "new or increased campaign budget requires explicit approval; it waits for your approval";
    }
  }
  if (
    nextPlan.budget &&
    JSON.stringify(nextPlan.budget) !== JSON.stringify(basePlan.budget)
  ) {
    const baseLines = basePlan.budget?.lines ?? [];
    const nextLines = nextPlan.budget.lines ?? [];
    if (
      currencyTotalsIncreased(
        budgetLineTotals(baseLines, baseCurrency),
        budgetLineTotals(nextLines, nextCurrency),
      )
    ) {
      return "new or increased paid ad budget requires explicit approval; it waits for your approval";
    }
    const baseByItem = budgetLinesByItem(baseLines, baseCurrency);
    const nextByItem = budgetLinesByItem(nextLines, nextCurrency);
    for (const [itemKey, nextItemTotals] of nextByItem) {
      const baseItemTotals =
        baseByItem.get(itemKey) ?? new Map<string, number>();
      if (currencyTotalsIncreased(baseItemTotals, nextItemTotals)) {
        return "new or increased paid ad budget requires explicit approval; it waits for your approval";
      }
    }
    const baseLineTextsByItem = new Map<string, Set<string>>();
    const baseLineMaxCadenceByItem = new Map<string, number>();
    for (const line of baseLines) {
      const itemKey = line.item.trim().toLowerCase();
      const trimmedAmount = line.amount.trim();
      const texts = baseLineTextsByItem.get(itemKey) ?? new Set<string>();
      texts.add(trimmedAmount);
      baseLineTextsByItem.set(itemKey, texts);
      const rank = budgetCadenceRank(trimmedAmount);
      baseLineMaxCadenceByItem.set(
        itemKey,
        Math.max(baseLineMaxCadenceByItem.get(itemKey) ?? 1, rank),
      );
    }
    for (const line of nextLines) {
      const itemKey = line.item.trim().toLowerCase();
      const trimmedAmount = line.amount.trim();
      if (baseLineTextsByItem.get(itemKey)?.has(trimmedAmount)) continue;
      const parsed = parseBudgetText(trimmedAmount, nextCurrency);
      if (parsed.isUnparseable) {
        return "new or increased paid ad budget requires explicit approval; it waits for your approval";
      }
      const baseMaxCadence = baseLineMaxCadenceByItem.get(itemKey) ?? 1;
      if (
        !parsed.isExplicitZero &&
        parsed.cadenceRank >= 2 &&
        parsed.cadenceRank > baseMaxCadence
      ) {
        return "new or increased paid ad budget requires explicit approval; it waits for your approval";
      }
    }
    if (
      budgetTextRequiresApproval(
        basePlan.budget?.total,
        nextPlan.budget.total,
        baseCurrency,
        nextCurrency,
      )
    ) {
      return "new or increased paid ad budget requires explicit approval; it waits for your approval";
    }
  }
  return null;
}

/** True when a mid-month patch adds or raises paid ad spend, channels, campaigns, or entries. */
export function hasNewOrIncreasedPaidAds(
  basePlan: MarketingStrategyPlan,
  nextPlan: MarketingStrategyPlan,
): boolean {
  return paidAdApprovalReason(basePlan, nextPlan) !== null;
}

const MAX_STRATEGY_CHANGE_FIELD_COUNT = 8;
const MAX_STRATEGY_CHANGE_VALUE_CHARS = 240;

function clipStrategyChangeText(text: string): string {
  if (text.length <= MAX_STRATEGY_CHANGE_VALUE_CHARS) return text;
  return `${text.slice(0, MAX_STRATEGY_CHANGE_VALUE_CHARS - 1).trimEnd()}…`;
}

/**
 * Compact deterministic summary of strategy-level and calendar-level changes
 * returned on `write_strategy` so Cuso always reports exact ground-truth diffs.
 */
export function formatStrategyChangesSummary(
  summary: CmoCandidateChangesSummary,
): CmoStrategyChangesSummary | undefined {
  const fields = summary.strategyFieldsChanged.slice(
    0,
    MAX_STRATEGY_CHANGE_FIELD_COUNT,
  );
  const updatesEntries = fields
    .filter((field) => field in summary.strategyFieldUpdates)
    .map((field) => {
      const diff = summary.strategyFieldUpdates[field]!;
      return [
        field,
        {
          from: clipStrategyChangeText(diff.from),
          to: clipStrategyChangeText(diff.to),
        },
      ] as const;
    });
  const added = summary.calendarChanges.added.length;
  const modified = summary.calendarChanges.modified.length;
  const removedOrSkipped = summary.calendarChanges.removedOrSkipped.length;
  const hasCalendar = added > 0 || modified > 0 || removedOrSkipped > 0;
  if (fields.length === 0 && !hasCalendar) return undefined;
  return {
    fields,
    ...(updatesEntries.length > 0
      ? { updates: Object.fromEntries(updatesEntries) }
      : {}),
    ...(hasCalendar ? { calendar: { added, modified, removedOrSkipped } } : {}),
  };
}

const IGNORED_STRATEGY_DIFF_KEYS = new Set([
  "calendar",
  "changes",
  "patched",
  "applyLog",
  "fitted",
]);

const MAX_SUMMARY_VALUE_CHARS = 4_000;
const MAX_SUMMARY_ITEMS = 50;
const MAX_SUMMARY_OPS = 100;
const MAX_SUMMARY_DECLARED_CHANGES = 20;
const MAX_CANDIDATE_SUMMARY_CHARS = 28_000;

function serializeSummaryValue(
  value: unknown,
  state: { truncated: boolean },
  maxChars: number = MAX_SUMMARY_VALUE_CHARS,
): string {
  const serialized = value === undefined ? "unset" : JSON.stringify(value);
  if (serialized.length <= maxChars) return serialized;
  state.truncated = true;
  return `${serialized.slice(0, maxChars)}…(truncated)`;
}

function formatEntryDiffs(
  oldEntry: CmoCalendarEntry | undefined,
  nextEntry: CmoCalendarEntry,
  state: { truncated: boolean },
): string {
  if (!oldEntry) return serializeSummaryValue(nextEntry, state);
  const changedKeys = [
    ...new Set([...Object.keys(oldEntry), ...Object.keys(nextEntry)]),
  ].filter(
    (key) =>
      JSON.stringify((oldEntry as Record<string, unknown>)[key]) !==
      JSON.stringify((nextEntry as Record<string, unknown>)[key]),
  );
  return changedKeys
    .map(
      (key) =>
        `${key}: ${serializeSummaryValue((oldEntry as Record<string, unknown>)[key], state)} -> ${serializeSummaryValue((nextEntry as Record<string, unknown>)[key], state)}`,
    )
    .join("; ");
}

function formatEntrySnapshot(
  entry: CmoCalendarEntry,
  state: { truncated: boolean },
): string {
  // Include the complete persisted entry (visualFileIds, presenter, voice,
  // shortFormat, hookLine, languageCode, alsoOn, wording, etc.) so distinct
  // assets/options never produce identical approval evidence.
  return serializeSummaryValue(entry, state);
}

const GTM_CHANNEL_ROLES = new Set(["primary", "supporting", "syndicated"]);
const LEGACY_CHANNEL_ROLES = new Set(["main", "side"]);

function isCosmeticChannelRoleMigration(
  baseRole: string | undefined,
  candidateRole: string | undefined,
): boolean {
  if (baseRole === candidateRole) return true;
  if (
    (baseRole === undefined || LEGACY_CHANNEL_ROLES.has(baseRole)) &&
    candidateRole !== undefined &&
    GTM_CHANNEL_ROLES.has(candidateRole)
  ) {
    return true;
  }
  return (
    (baseRole === "primary" && candidateRole === "main") ||
    (baseRole === "supporting" && candidateRole === "side")
  );
}

function channelsDifferOnlyInRole(
  baseChannels: MarketingStrategyPlan["channels"],
  candidateChannels: MarketingStrategyPlan["channels"],
): boolean {
  if (baseChannels.length !== candidateChannels.length) return false;
  const sortByChannel = (items: MarketingStrategyPlan["channels"]) =>
    [...items].sort((a, b) => a.channel.localeCompare(b.channel));
  const sortedBase = sortByChannel(baseChannels);
  const sortedCandidate = sortByChannel(candidateChannels);
  for (let i = 0; i < sortedBase.length; i += 1) {
    const baseItem = sortedBase[i]!;
    const candidateItem = sortedCandidate[i]!;
    const { role: baseRole, ...baseRest } = baseItem;
    const { role: candidateRole, ...candidateRest } = candidateItem;
    if (JSON.stringify(baseRest) !== JSON.stringify(candidateRest)) {
      return false;
    }
    if (!isCosmeticChannelRoleMigration(baseRole, candidateRole)) {
      return false;
    }
  }
  return true;
}

/**
 * Deterministic summary of every concrete change the candidate makes against
 * its approved base, including exact changed field values and every post op
 * Core would execute. Sets `truncated: true` if any value or list exceeds the
 * summary budget.
 */
export function summarizeCandidateChanges(input: {
  basePlan: MarketingStrategyPlan;
  candidatePlan: MarketingStrategyPlan;
  ops: readonly CmoPlannedOp[];
  timeZone: string;
  movedQuotesByPostId?: ReadonlyMap<string, readonly MovedQuoteAudit[]>;
  flaggedQuotesByPostId?: ReadonlyMap<string, readonly FlaggedQuoteAudit[]>;
}): CmoCandidateChangesSummary {
  const state = { truncated: false };
  const baseById = new Map(
    input.basePlan.calendar.map((entry) => [entry.id, entry] as const),
  );
  const nextById = new Map(
    input.candidatePlan.calendar.map((entry) => [entry.id, entry] as const),
  );
  const added: string[] = [];
  const removedOrSkipped: string[] = [];
  const modified: string[] = [];
  const label = (entry: CmoCalendarEntry) =>
    `${entry.id} (${entry.channel}/${entry.format} ${entry.date}${entry.time ? ` ${entry.time}` : ""}): "${entry.title}"`;
  const baseAllFigures = extractTypedFactualFigures(
    JSON.stringify(input.basePlan),
  );
  const newFactualFiguresSet = new Set<string>();
  for (const [id, old] of baseById) {
    const next = nextById.get(id);
    if (!next || (next.status === "skipped" && old.status !== "skipped")) {
      removedOrSkipped.push(
        `${label(old)} [${formatEntrySnapshot(old, state)}]`,
      );
      continue;
    }
    if (JSON.stringify(old) !== JSON.stringify(next)) {
      modified.push(`${label(next)} [${formatEntryDiffs(old, next, state)}]`);
      for (const token of diffTypedFigures(
        JSON.stringify(old),
        JSON.stringify(next),
      )) {
        newFactualFiguresSet.add(token);
      }
    }
  }
  for (const [id, next] of nextById) {
    if (!baseById.has(id) && next.status !== "skipped") {
      added.push(`${label(next)} [${formatEntrySnapshot(next, state)}]`);
      for (const token of extractTypedFactualFigures(JSON.stringify(next))) {
        if (!baseAllFigures.has(token)) {
          newFactualFiguresSet.add(token);
        }
      }
    }
  }
  const allTopKeys = [
    ...new Set([
      ...Object.keys(input.basePlan),
      ...Object.keys(input.candidatePlan),
    ]),
  ].filter((key) => !IGNORED_STRATEGY_DIFF_KEYS.has(key));
  const strategyFieldsChanged = allTopKeys.filter((key) => {
    if (
      key === "channels" &&
      channelsDifferOnlyInRole(
        input.basePlan.channels,
        input.candidatePlan.channels,
      )
    ) {
      return false;
    }
    return (
      JSON.stringify((input.basePlan as Record<string, unknown>)[key]) !==
      JSON.stringify((input.candidatePlan as Record<string, unknown>)[key])
    );
  });
  const strategyFieldUpdates: Record<string, CmoSummaryFieldDiff> =
    Object.fromEntries(
      strategyFieldsChanged.map((key) => {
        const from = serializeSummaryValue(
          (input.basePlan as Record<string, unknown>)[key],
          state,
        );
        const to = serializeSummaryValue(
          (input.candidatePlan as Record<string, unknown>)[key],
          state,
        );
        for (const token of diffTypedFigures(from, to)) {
          newFactualFiguresSet.add(token);
        }
        return [key, { from, to }];
      }),
    );
  const postOps = input.ops.map((op) => {
    const receipt = cmoApplyReceipt(op, input.timeZone);
    const flaggedSuffix = (postId: string) => {
      const flagged = input.flaggedQuotesByPostId?.get(postId) ?? [];
      if (flagged.length === 0) return "";
      const list = flagged
        .map((quote) => `${quote.postId} (${quote.prior.status})`)
        .join(", ");
      return ` [also flags/fails dependent quotes: ${list}]`;
    };
    switch (op.kind) {
      case "cancel":
        return `${receipt}${flaggedSuffix(op.post.id)}`;
      case "move": {
        const quotes = input.movedQuotesByPostId?.get(op.post.id) ?? [];
        if (quotes.length === 0) return receipt;
        const quoteList = quotes
          .map(
            (quote) =>
              `${quote.postId} (${dayOf(quote.prior.scheduledAt, input.timeZone)} -> ${dayOf(quote.targetScheduledAt, input.timeZone)})`,
          )
          .join(", ");
        return `${receipt} [also moves dependent quotes: ${quoteList}]`;
      }
      case "update":
        return `${receipt} [${formatEntryDiffs(baseById.get(op.entryId), op.entry, state)}]`;
      case "create":
        return `${receipt} [${formatEntrySnapshot(op.entry, state)}]`;
      case "swap":
        return `${receipt} [${formatEntrySnapshot(op.entry, state)}]${flaggedSuffix(op.post.id)}`;
    }
  });
  const declared = input.candidatePlan.changes ?? [];
  for (const line of declared) {
    for (const token of extractTypedFactualFigures(line)) {
      if (!baseAllFigures.has(token)) {
        newFactualFiguresSet.add(token);
      }
    }
  }
  const newFactualFigures = [...newFactualFiguresSet].sort();
  if (
    postOps.length > MAX_SUMMARY_OPS ||
    added.length > MAX_SUMMARY_ITEMS ||
    removedOrSkipped.length > MAX_SUMMARY_ITEMS ||
    modified.length > MAX_SUMMARY_ITEMS ||
    declared.length > MAX_SUMMARY_DECLARED_CHANGES
  ) {
    state.truncated = true;
  }
  const summary: CmoCandidateChangesSummary = {
    postOps: postOps.slice(0, MAX_SUMMARY_OPS),
    calendarChanges: {
      added: added.slice(0, MAX_SUMMARY_ITEMS),
      removedOrSkipped: removedOrSkipped.slice(0, MAX_SUMMARY_ITEMS),
      modified: modified.slice(0, MAX_SUMMARY_ITEMS),
    },
    strategyFieldsChanged,
    strategyFieldUpdates,
    declaredChanges: declared.slice(0, MAX_SUMMARY_DECLARED_CHANGES),
    ...(newFactualFigures.length > 0 ? { newFactualFigures } : {}),
    truncated: state.truncated,
  };
  if (JSON.stringify(summary).length > MAX_CANDIDATE_SUMMARY_CHARS) {
    summary.truncated = true;
  }
  return summary;
}

function revisionMapsEqual(
  expected: ReadonlyMap<string, number> | undefined,
  actual: ReadonlyMap<string, number>,
): boolean {
  if (!expected || expected.size !== actual.size) return false;
  for (const [id, rev] of expected) {
    if (actual.get(id) !== rev) return false;
  }
  return true;
}

function videoCopyStrategyIds(
  baseVersionId: string,
  postStrategyId: string | null | undefined,
  priorIds: ReadonlySet<string>,
): string[] {
  return [
    ...new Set([
      baseVersionId,
      ...(postStrategyId ? [postStrategyId] : []),
      ...priorIds,
    ]),
  ];
}

async function loadEditableVideoCopies(input: {
  baseVersionId: string;
  strategyIds: readonly string[];
  entryId: string;
  baseEntry?: CmoCalendarEntry;
}): Promise<CmoApplyPost[]> {
  const uniqueStrategyIds = [...new Set(input.strategyIds)];
  const rows = await prisma.socialPost.findMany({
    where: {
      marketingStrategyId: { in: uniqueStrategyIds },
      planning: { path: ["videoOf"], equals: input.entryId },
      status: { in: [...EDITABLE_SOCIAL_POST_STATUSES] },
      leaseToken: null,
    },
    orderBy: [{ id: "asc" }],
    select: APPLY_POST_SELECT,
  });
  if (uniqueStrategyIds.length <= 1) return rows;
  const allowedProviders = new Set<string>();
  for (const target of input.baseEntry?.alsoOn ?? []) {
    const provider = entryCopyProvider(target);
    if (provider) allowedProviders.add(provider.toLowerCase());
  }
  const baseProviders = new Set<string>();
  for (const row of rows) {
    if (row.marketingStrategyId === input.baseVersionId) {
      baseProviders.add(row.provider.toLowerCase());
    }
  }
  const seenPriorProviders = new Set<string>();
  return rows.filter((row) => {
    if (row.marketingStrategyId === input.baseVersionId) return true;
    const provider = row.provider.toLowerCase();
    if (
      !allowedProviders.has(provider) ||
      baseProviders.has(provider) ||
      seenPriorProviders.has(provider)
    ) {
      return false;
    }
    seenPriorProviders.add(provider);
    return true;
  });
}

async function loadActionableBasePosts(input: {
  projectId: string;
  baseVersionId: string;
  baseEntries: readonly CmoCalendarEntry[];
  candidateId: string;
  targetMonth?: string;
  sameMonth: boolean;
  now: Date;
}): Promise<{ posts: CmoApplyPost[]; actionablePriorIds: Set<string> }> {
  if (!input.sameMonth) return { posts: [], actionablePriorIds: new Set() };
  const basePosts = await prisma.socialPost.findMany({
    where: {
      marketingStrategyId: input.baseVersionId,
      status: { in: [...UNPUBLISHED_POST_STATUSES] },
      leaseToken: null,
      OR: [
        { status: "SCHEDULED" },
        { scheduledAt: null },
        { scheduledAt: { gte: input.now } },
      ],
    },
    orderBy: [{ scheduledAt: "asc" }, { id: "asc" }],
    select: APPLY_POST_SELECT,
  });
  const { actionablePriorIds } = await loadSameMonthHistoryStrategyIds(prisma, {
    projectId: input.projectId,
    baseVersionId: input.baseVersionId,
    candidateId: input.candidateId,
    targetMonth: input.targetMonth,
    sameMonth: true,
  });
  if (actionablePriorIds.size === 0) {
    return { posts: basePosts, actionablePriorIds };
  }
  // Recover active retries left on a superseded same-month strategy (for
  // example a post that was PUBLISHING during A -> B and returned to SCHEDULED
  // on A), strictly bound to the approved base entry's destination so a
  // LinkedIn-only edit never rewrites an archived X retry (or vice versa).
  const baseMainByEntry = new Map<
    string,
    { provider: string; destKey: string }
  >();
  const baseCopyProvidersByParent = new Map<string, Set<string>>();
  for (const entry of input.baseEntries) {
    if (entry.status === "skipped") continue;
    const provider = socialPostProvider(entry.channel);
    if (provider) {
      baseMainByEntry.set(entry.id, {
        provider: provider.toLowerCase(),
        destKey: cmoPostDestinationKey(entry.id, provider, entry.format),
      });
    }
    if (entry.alsoOn && entry.alsoOn.length > 0) {
      const providers =
        baseCopyProvidersByParent.get(entry.id) ?? new Set<string>();
      for (const target of entry.alsoOn) {
        const copyProvider = entryCopyProvider(target);
        if (copyProvider) providers.add(copyProvider.toLowerCase());
      }
      if (providers.size > 0) {
        baseCopyProvidersByParent.set(entry.id, providers);
      }
    }
  }
  const baseOwnedMainEntryIds = new Set<string>();
  const baseOwnedCopyKeys = new Set<string>();
  for (const post of basePosts) {
    const planning = planningOf(post);
    if (!planning) continue;
    if (planning.videoOf) {
      baseOwnedCopyKeys.add(
        `${planning.videoOf}|${post.provider.toLowerCase()}`,
      );
    } else if (planning.id) {
      baseOwnedMainEntryIds.add(planning.id);
    }
  }
  const priorRetries = await prisma.socialPost.findMany({
    where: {
      projectId: input.projectId,
      marketingStrategyId: { in: [...actionablePriorIds] },
      status: { in: [...UNPUBLISHED_POST_STATUSES] },
      leaseToken: null,
    },
    orderBy: [{ scheduledAt: "asc" }, { id: "asc" }],
    select: APPLY_POST_SELECT,
  });
  const seen = new Set(basePosts.map((post) => post.id));
  const combined = [...basePosts];
  for (const row of priorRetries) {
    if (seen.has(row.id)) continue;
    const planning = planningOf(row);
    if (!planning) continue;
    // Ignore orphaned apply-create drafts from unapplied candidate versions.
    if (row.status === "DRAFT" && planning.applyCreateOpId) continue;
    // Scheduled retries remain actionable even if their original scheduledAt
    // passed moments ago while retrying; non-scheduled rows must still be upcoming.
    if (
      row.status !== "SCHEDULED" &&
      row.scheduledAt &&
      row.scheduledAt < input.now
    ) {
      continue;
    }
    const rowProvider = row.provider.toLowerCase();
    if (planning.videoOf) {
      const allowedProviders = baseCopyProvidersByParent.get(planning.videoOf);
      if (
        !allowedProviders?.has(rowProvider) ||
        baseOwnedCopyKeys.has(`${planning.videoOf}|${rowProvider}`)
      ) {
        continue;
      }
    } else {
      const expected = baseMainByEntry.get(planning.id);
      if (!expected || baseOwnedMainEntryIds.has(planning.id)) continue;
      const rowDestKey = cmoPostDestinationKey(
        planning.id,
        row.provider,
        planning.format,
      );
      if (
        rowProvider !== expected.provider ||
        rowDestKey !== expected.destKey
      ) {
        continue;
      }
    }
    seen.add(row.id);
    combined.push(row);
  }
  return { posts: combined, actionablePriorIds };
}

async function loadBlockedBasePosts(input: {
  projectId: string;
  baseVersionId: string;
  candidateId: string;
  targetMonth?: string;
  sameMonth: boolean;
  timeZone: string;
}): Promise<{
  unpublishedEntryIds: Set<string>;
  destinationKeys: Set<string>;
}> {
  return loadBlockedCandidateMonthPosts(prisma, input);
}

/**
 * Applies a saved change to the running month and approves it, as the
 * owner's own chat turn asked: the approved version is the base, its
 * upcoming posts change by `cmoChangeOps`, each op logged as an intent
 * before Social is called and done or refused after. A post Social refuses
 * (it went out meanwhile) is reported, never forced. A throw undoes every
 * op and leaves the version a proposal.
 */
export async function applyCmoChange(input: {
  candidateId: string;
  userId: string;
  /**
   * Approved base pinned before generation started: when set, apply fails
   * closed if another version was approved or updated meanwhile.
   */
  expectedBase?: { versionId: string; updatedAt: string };
  /**
   * When provided (every owner chat auto-apply), enforces deterministic
   * same-month and paid-ad approval gates before opening the apply log.
   * Zero-spend mid-month edits apply directly; optional `verify` allows
   * callers or tests to inject custom pre-apply verification.
   */
  ownerAuthorization?: {
    ownerMessage: string;
    /** Originating owner turn timestamp so relative dates resolve against when the owner asked. */
    ownerMessageAt?: Date;
    previousOwnerMessage?: string | null;
    previousAssistantReply?: string | null;
    /** Completed source reads from this turn (files, URLs, videos, emails). */
    sourceExcerpts?: readonly CmoSourceReadExcerpt[];
    /** True when turn source reads could not be loaded or exceeded budget. */
    sourceExcerptsTruncated?: boolean;
    verify?: (
      input: OwnerCandidateAuthInput,
    ) => Promise<OwnerChangeIntentResult>;
  };
  now?: Date;
}): Promise<CmoApplyOutcome> {
  const now = input.now ?? new Date();
  const candidate = await prisma.marketingStrategy.findUnique({
    where: { id: input.candidateId },
    select: {
      projectId: true,
      plan: true,
      project: {
        select: {
          workspace: {
            select: { id: true, userId: true, organizationId: true },
          },
        },
      },
    },
  });
  if (!candidate) return { applied: false, reason: "no such version" };
  const workspace = candidate.project.workspace;
  if (!(await mayApproveMarketingStrategy(input.userId, workspace)))
    return { applied: false, reason: "only an owner or admin approves" };
  const base = input.expectedBase
    ? await prisma.marketingStrategy.findFirst({
        where: {
          id: input.expectedBase.versionId,
          projectId: candidate.projectId,
        },
        select: { id: true, plan: true, updatedAt: true },
      })
    : await prisma.marketingStrategy.findFirst({
        where: { projectId: candidate.projectId, approvedAt: { not: null } },
        select: { id: true, plan: true, updatedAt: true },
      });
  const basePlan = parseMarketingPlan(base?.plan);
  const nextPlan = parseMarketingPlan(candidate.plan);
  if (!base || !basePlan || !nextPlan)
    return { applied: false, reason: "no approved month to change" };
  const timeZone = await planTimeZone(candidate.projectId);
  const sameMonth =
    !basePlan.month || !nextPlan.month || basePlan.month === nextPlan.month;
  const candidateDigest = candidatePlanDigest(nextPlan);
  let authorizationCostUsd = 0;
  let authorizedOpKeys: string[] | null = null;
  let verifiedPostRevisions: Map<string, number> | null = null;
  let verifiedCopyRevisions: Map<string, Map<string, number>> | null = null;
  let verifiedQuoteRevisions: Map<string, Map<string, number>> | null = null;
  let verifiedFlaggedQuoteRevisions: Map<string, Map<string, number>> | null =
    null;
  const baseEntryById = new Map(
    basePlan.calendar.map((item) => [item.id, item] as const),
  );
  let strategyChanges = formatStrategyChangesSummary(
    summarizeCandidateChanges({
      basePlan,
      candidatePlan: nextPlan,
      ops: [],
      timeZone,
    }),
  );
  if (input.ownerAuthorization) {
    if (!sameMonth) {
      return {
        applied: false,
        reason:
          "a new monthly strategy requires explicit approval; it waits for your approval",
        ...(strategyChanges ? { strategyChanges } : {}),
      };
    }
    const paidAdReason = paidAdApprovalReason(basePlan, nextPlan);
    if (paidAdReason) {
      return {
        applied: false,
        reason: paidAdReason,
        ...(strategyChanges ? { strategyChanges } : {}),
      };
    }
    if (input.ownerAuthorization.verify) {
      const { posts: previewPosts, actionablePriorIds: previewPriorIds } =
        await loadActionableBasePosts({
          projectId: candidate.projectId,
          baseVersionId: base.id,
          baseEntries: basePlan.calendar,
          candidateId: input.candidateId,
          targetMonth:
            nextPlan.month ?? (sameMonth ? basePlan.month : undefined),
          sameMonth,
          now,
        });
      const previewBlocked = await loadBlockedBasePosts({
        projectId: candidate.projectId,
        baseVersionId: base.id,
        candidateId: input.candidateId,
        targetMonth: nextPlan.month ?? (sameMonth ? basePlan.month : undefined),
        sameMonth,
        timeZone,
      });
      const previewOps = cmoChangeOps({
        base: basePlan.calendar,
        candidate: nextPlan.calendar,
        posts: previewPosts,
        baseVersionId: base.id,
        existingEntryIds: previewBlocked.unpublishedEntryIds,
        existingDestinationKeys: previewBlocked.destinationKeys,
        sameMonth,
        timeZone,
        now,
      });
      verifiedPostRevisions = new Map(
        previewPosts.map((post) => [post.id, post.revision] as const),
      );
      verifiedCopyRevisions = new Map();
      verifiedQuoteRevisions = new Map();
      verifiedFlaggedQuoteRevisions = new Map();
      const previewMovedQuotes = new Map<string, MovedQuoteAudit[]>();
      const previewFlaggedQuotes = new Map<string, FlaggedQuoteAudit[]>();
      for (const previewOp of previewOps) {
        if (previewOp.kind === "update") {
          const copies = await loadEditableVideoCopies({
            baseVersionId: base.id,
            strategyIds: videoCopyStrategyIds(
              base.id,
              previewOp.post.marketingStrategyId,
              previewPriorIds,
            ),
            entryId: previewOp.entryId,
            baseEntry: baseEntryById.get(previewOp.entryId),
          });
          const copyMap = new Map(
            copies.map((copy) => [copy.id, copy.revision] as const),
          );
          verifiedCopyRevisions.set(previewOp.entryId, copyMap);
          for (const [copyId, copyRev] of copyMap) {
            verifiedPostRevisions.set(copyId, copyRev);
          }
        } else if (previewOp.kind === "move") {
          const quotes = await previewDependentQuotesToMove(
            {
              id: previewOp.post.id,
              projectId: candidate.projectId,
              workspaceId: workspace.id,
              publishedExternalId: previewOp.post.publishedExternalId,
              scheduledAt: previewOp.post.scheduledAt,
            },
            {
              provider: previewOp.post.provider,
              scheduledAt: previewOp.scheduledAt,
            },
            prisma,
          );
          const moveKey = `${previewOp.post.id}|${previewOp.scheduledAt.toISOString()}`;
          const quoteMap = new Map(
            quotes.map(
              (quote) => [quote.postId, quote.prior.revision] as const,
            ),
          );
          verifiedQuoteRevisions.set(moveKey, quoteMap);
          if (quotes.length > 0) {
            previewMovedQuotes.set(previewOp.post.id, quotes);
          }
          for (const [quoteId, quoteRev] of quoteMap) {
            verifiedPostRevisions.set(quoteId, quoteRev);
          }
        } else if (previewOp.kind === "cancel" || previewOp.kind === "swap") {
          const flagged = await previewDependentQuotesToFlag(
            previewOp.post.id,
            prisma,
          );
          const flaggedMap = new Map(
            flagged.map(
              (quote) => [quote.postId, quote.prior.revision] as const,
            ),
          );
          verifiedFlaggedQuoteRevisions.set(previewOp.post.id, flaggedMap);
          if (flagged.length > 0) {
            previewFlaggedQuotes.set(previewOp.post.id, flagged);
          }
          for (const [quoteId, quoteRev] of flaggedMap) {
            verifiedPostRevisions.set(quoteId, quoteRev);
          }
        }
      }
      const summary = summarizeCandidateChanges({
        basePlan,
        candidatePlan: nextPlan,
        ops: previewOps,
        timeZone,
        movedQuotesByPostId: previewMovedQuotes,
        flaggedQuotesByPostId: previewFlaggedQuotes,
      });
      strategyChanges = formatStrategyChangesSummary(summary);
      const verdict = await input.ownerAuthorization.verify({
        ownerMessage: input.ownerAuthorization.ownerMessage,
        previousOwnerMessage: input.ownerAuthorization.previousOwnerMessage,
        previousAssistantReply: input.ownerAuthorization.previousAssistantReply,
        sourceExcerpts: input.ownerAuthorization.sourceExcerpts,
        sourceExcerptsTruncated:
          input.ownerAuthorization.sourceExcerptsTruncated,
        currentDate: formatProjectLocalDate(
          input.ownerAuthorization.ownerMessageAt ?? now,
          timeZone,
        ),
        timeZone,
        candidateSummary: summary,
      });
      authorizationCostUsd = verdict.costUsd;
      if (!verdict.approved) {
        return {
          applied: false,
          reason:
            verdict.reason ??
            "the saved candidate went beyond what the owner asked; it waits for their approval",
          ...(strategyChanges ? { strategyChanges } : {}),
          ...(authorizationCostUsd > 0
            ? { costUsd: authorizationCostUsd }
            : {}),
        };
      }
      authorizedOpKeys = previewOps.map(plannedOpKey).sort();
    }
  }
  const started = await beginCmoChangeApply({
    candidateId: input.candidateId,
    baseVersionId: input.expectedBase?.versionId ?? base.id,
    baseUpdatedAt:
      input.expectedBase?.updatedAt ?? base.updatedAt.toISOString(),
    expectedCandidateDigest: candidateDigest,
    actorUserId: input.userId,
    now,
  });
  if (!started.started)
    return {
      applied: false,
      reason: started.reason,
      ...(authorizationCostUsd > 0 ? { costUsd: authorizationCostUsd } : {}),
    };
  const scope: ApplyScope = {
    projectId: candidate.projectId,
    workspaceId: workspace.id,
    organizationId: workspace.organizationId,
    userId: input.userId,
  };
  const { posts, actionablePriorIds } = await loadActionableBasePosts({
    projectId: candidate.projectId,
    baseVersionId: base.id,
    baseEntries: basePlan.calendar,
    candidateId: input.candidateId,
    targetMonth: nextPlan.month ?? (sameMonth ? basePlan.month : undefined),
    sameMonth,
    now,
  });
  const blocked = await loadBlockedBasePosts({
    projectId: candidate.projectId,
    baseVersionId: base.id,
    candidateId: input.candidateId,
    targetMonth: nextPlan.month ?? (sameMonth ? basePlan.month : undefined),
    sameMonth,
    timeZone,
  });
  const ops = cmoChangeOps({
    base: basePlan.calendar,
    candidate: nextPlan.calendar,
    posts,
    baseVersionId: base.id,
    existingEntryIds: blocked.unpublishedEntryIds,
    existingDestinationKeys: blocked.destinationKeys,
    sameMonth,
    timeZone,
    now,
  });
  const receipts: string[] = [];
  const refused: string[] = [];
  const appliedOps: CmoPlannedOp[] = [];
  try {
    if (ops.length > CMO_APPLY_MAX_OPS) {
      throw new Error(
        `too many post changes in one apply (${ops.length}, max ${CMO_APPLY_MAX_OPS}); approve this change manually`,
      );
    }
    if (authorizedOpKeys) {
      const actualOpKeys = ops.map(plannedOpKey).sort();
      if (
        actualOpKeys.length !== authorizedOpKeys.length ||
        actualOpKeys.some((key, index) => key !== authorizedOpKeys[index])
      ) {
        throw new Error(
          "upcoming posts changed while verifying the owner's request",
        );
      }
    }
    // Pin the exact linked copy/quote membership and initial revisions once
    // before executing any op: when ownerAuthorization ran, every set MUST match
    // what the verifier reviewed; later ops advance revisions ONLY from this
    // apply's own receipts and never adopt newly added post-verification rows.
    const pinnedCopyRevisions = new Map<string, Map<string, number>>(
      verifiedCopyRevisions ?? [],
    );
    const pinnedQuoteRevisions = new Map<string, Map<string, number>>(
      verifiedQuoteRevisions ?? [],
    );
    const pinnedFlaggedQuoteRevisions = new Map<string, Map<string, number>>(
      verifiedFlaggedQuoteRevisions ?? [],
    );
    const expectedPostRevisions = new Map<string, number>(
      verifiedPostRevisions ?? [],
    );
    for (const post of posts) {
      if (!expectedPostRevisions.has(post.id)) {
        expectedPostRevisions.set(post.id, post.revision);
      }
    }
    for (const planned of ops) {
      if (planned.kind === "update") {
        const copies = await loadEditableVideoCopies({
          baseVersionId: base.id,
          strategyIds: videoCopyStrategyIds(
            base.id,
            planned.post.marketingStrategyId,
            actionablePriorIds,
          ),
          entryId: planned.entryId,
          baseEntry: baseEntryById.get(planned.entryId),
        });
        const actualCopies = new Map(
          copies.map((copy) => [copy.id, copy.revision] as const),
        );
        if (verifiedCopyRevisions) {
          if (
            !revisionMapsEqual(
              verifiedCopyRevisions.get(planned.entryId),
              actualCopies,
            )
          ) {
            throw new Error(
              "upcoming posts changed while verifying the owner's request",
            );
          }
        } else {
          pinnedCopyRevisions.set(planned.entryId, actualCopies);
          for (const [copyId, copyRev] of actualCopies) {
            if (!expectedPostRevisions.has(copyId)) {
              expectedPostRevisions.set(copyId, copyRev);
            }
          }
        }
      } else if (planned.kind === "move") {
        const quotes = await previewDependentQuotesToMove(
          {
            id: planned.post.id,
            projectId: scope.projectId,
            workspaceId: scope.workspaceId,
            publishedExternalId: planned.post.publishedExternalId,
            scheduledAt: planned.post.scheduledAt,
          },
          {
            provider: planned.post.provider,
            scheduledAt: planned.scheduledAt,
          },
          prisma,
        );
        const actualQuotes = new Map(
          quotes.map((quote) => [quote.postId, quote.prior.revision] as const),
        );
        const moveKey = `${planned.post.id}|${planned.scheduledAt.toISOString()}`;
        if (verifiedQuoteRevisions) {
          if (
            !revisionMapsEqual(
              verifiedQuoteRevisions.get(moveKey),
              actualQuotes,
            )
          ) {
            throw new Error(
              "upcoming posts changed while verifying the owner's request",
            );
          }
        } else {
          pinnedQuoteRevisions.set(moveKey, actualQuotes);
          for (const [quoteId, quoteRev] of actualQuotes) {
            if (!expectedPostRevisions.has(quoteId)) {
              expectedPostRevisions.set(quoteId, quoteRev);
            }
          }
        }
      } else if (planned.kind === "cancel" || planned.kind === "swap") {
        const flagged = await previewDependentQuotesToFlag(
          planned.post.id,
          prisma,
        );
        const actualFlagged = new Map(
          flagged.map((quote) => [quote.postId, quote.prior.revision] as const),
        );
        if (verifiedFlaggedQuoteRevisions) {
          if (
            !revisionMapsEqual(
              verifiedFlaggedQuoteRevisions.get(planned.post.id),
              actualFlagged,
            )
          ) {
            throw new Error(
              "upcoming posts changed while verifying the owner's request",
            );
          }
        } else {
          pinnedFlaggedQuoteRevisions.set(planned.post.id, actualFlagged);
          for (const [quoteId, quoteRev] of actualFlagged) {
            if (!expectedPostRevisions.has(quoteId)) {
              expectedPostRevisions.set(quoteId, quoteRev);
            }
          }
        }
      }
    }
    // If a swap op is refused (e.g. disconnected target network), never cancel
    // its linked videoOf copies either.
    const refusedSwapEntryIds = new Set<string>();
    for (const planned of ops) {
      if (
        planned.kind === "cancel" &&
        planningOf(planned.post)?.videoOf === planned.entryId &&
        refusedSwapEntryIds.has(planned.entryId)
      ) {
        refused.push(
          `${cmoApplyReceipt(planned, timeZone)}: not done, the main post swap was refused`,
        );
        continue;
      }
      let op = planned;
      if ("post" in planned) {
        const expectedRev =
          expectedPostRevisions.get(planned.post.id) ?? planned.post.revision;
        if (expectedRev !== planned.post.revision) {
          const fresh = await prisma.socialPost.findUnique({
            where: { id: planned.post.id },
            select: APPLY_POST_SELECT,
          });
          if (fresh && fresh.revision === expectedRev) {
            op = { ...planned, post: fresh };
          } else {
            // Intervening edit bumped revision: keep expectedRev so Social refuses with 409.
            op = {
              ...planned,
              post: { ...planned.post, revision: expectedRev },
            };
          }
        }
      }
      const pinnedCopies =
        op.kind === "update"
          ? (pinnedCopyRevisions.get(op.entryId) ?? new Map<string, number>())
          : undefined;
      const copyRows =
        op.kind === "update"
          ? (
              await loadEditableVideoCopies({
                baseVersionId: base.id,
                strategyIds: videoCopyStrategyIds(
                  base.id,
                  op.post.marketingStrategyId,
                  actionablePriorIds,
                ),
                entryId: op.entryId,
                baseEntry: baseEntryById.get(op.entryId),
              })
            ).filter((copy) => pinnedCopies?.has(copy.id) ?? false)
          : [];
      const copyPriors = copyRows.map(copyPriorOf);
      const expectedCopyRevisions =
        op.kind === "update" && pinnedCopies
          ? Object.fromEntries(
              [...pinnedCopies.entries()].map(([copyId, initialRev]) => [
                copyId,
                expectedPostRevisions.get(copyId) ?? initialRev,
              ]),
            )
          : undefined;
      const moveKey =
        op.kind === "move"
          ? `${op.post.id}|${op.scheduledAt.toISOString()}`
          : "";
      const pinnedQuotes =
        op.kind === "move"
          ? (pinnedQuoteRevisions.get(moveKey) ?? new Map<string, number>())
          : undefined;
      const quotePreviews =
        op.kind === "move"
          ? (
              await previewDependentQuotesToMove(
                {
                  id: op.post.id,
                  projectId: scope.projectId,
                  workspaceId: scope.workspaceId,
                  publishedExternalId: op.post.publishedExternalId,
                  scheduledAt: op.post.scheduledAt,
                },
                { provider: op.post.provider, scheduledAt: op.scheduledAt },
                prisma,
              )
            ).filter((quote) => pinnedQuotes?.has(quote.postId) ?? false)
          : [];
      const quotePriors: NonNullable<CmoApplyOp["quotePriors"]> =
        quotePreviews.map((quote) => ({
          postId: quote.postId,
          scheduledAt: quote.prior.scheduledAt?.toISOString() ?? null,
          targetScheduledAt: quote.targetScheduledAt.toISOString(),
          nextAttemptAt: quote.prior.nextAttemptAt?.toISOString() ?? null,
          revision: quote.prior.revision,
        }));
      const expectedQuoteRevisions =
        op.kind === "move" && pinnedQuotes
          ? Object.fromEntries(
              [...pinnedQuotes.entries()].map(([quoteId, initialRev]) => [
                quoteId,
                expectedPostRevisions.get(quoteId) ?? initialRev,
              ]),
            )
          : undefined;
      const pinnedFlaggedQuotes =
        op.kind === "cancel" || op.kind === "swap"
          ? (pinnedFlaggedQuoteRevisions.get(op.post.id) ??
            new Map<string, number>())
          : undefined;
      const flaggedQuotePreviews =
        op.kind === "cancel" || op.kind === "swap"
          ? (await previewDependentQuotesToFlag(op.post.id, prisma)).filter(
              (quote) => pinnedFlaggedQuotes?.has(quote.postId) ?? false,
            )
          : [];
      const flaggedQuotePriors: NonNullable<CmoApplyOp["flaggedQuotePriors"]> =
        flaggedQuotePreviews.map((quote) => ({
          postId: quote.postId,
          status: quote.prior.status,
          nextAttemptAt: quote.prior.nextAttemptAt?.toISOString() ?? null,
          lastError: quote.prior.lastError,
          needsAttentionReason: quote.prior.needsAttentionReason,
          revision: quote.prior.revision,
        }));
      const expectedFlaggedQuoteRevisions =
        (op.kind === "cancel" || op.kind === "swap") && pinnedFlaggedQuotes
          ? Object.fromEntries(
              [...pinnedFlaggedQuotes.entries()].map(
                ([quoteId, initialRev]) => [
                  quoteId,
                  expectedPostRevisions.get(quoteId) ?? initialRev,
                ],
              ),
            )
          : undefined;
      const oversizeReason =
        copyPriors.length > CMO_APPLY_MAX_COPIES
          ? `too many linked video copies (${copyPriors.length}, max ${CMO_APPLY_MAX_COPIES}) to update automatically`
          : quotePriors.length > CMO_APPLY_MAX_QUOTES
            ? `too many dependent quotes (${quotePriors.length}, max ${CMO_APPLY_MAX_QUOTES}) to move automatically`
            : flaggedQuotePriors.length > CMO_APPLY_MAX_QUOTES
              ? `too many dependent quotes (${flaggedQuotePriors.length}, max ${CMO_APPLY_MAX_QUOTES}) to cancel automatically`
              : null;
      if (oversizeReason) {
        if (op.kind === "swap") refusedSwapEntryIds.add(op.entryId);
        await recordCmoApplyOp(input.candidateId, {
          opId: randomUUID(),
          entryId: op.entryId,
          kind: LOG_KIND[op.kind],
          postId: "post" in op ? op.post.id : null,
          prior: "post" in op ? prior(op.post) : null,
          state: "refused",
          reason: oversizeReason.slice(0, 400),
        });
        refused.push(
          `${cmoApplyReceipt(op, timeZone)}: not done, ${oversizeReason}`,
        );
        continue;
      }
      const logged: CmoApplyOp = {
        opId: randomUUID(),
        entryId: op.entryId,
        kind: LOG_KIND[op.kind],
        postId: "post" in op ? op.post.id : null,
        prior: "post" in op ? prior(op.post) : null,
        ...(op.kind === "move"
          ? { targetScheduledAt: op.scheduledAt.toISOString() }
          : {}),
        ...(copyPriors.length > 0 ? { copyPriors } : {}),
        ...(quotePriors.length > 0 ? { quotePriors } : {}),
        ...(flaggedQuotePriors.length > 0 ? { flaggedQuotePriors } : {}),
        state: "intent",
      };
      if (!cmoApplyOpSchema.safeParse(logged).success) {
        const reason =
          "the operation could not be logged safely for rollback; apply it manually";
        if (op.kind === "swap") refusedSwapEntryIds.add(op.entryId);
        await recordCmoApplyOp(input.candidateId, {
          opId: logged.opId,
          entryId: op.entryId,
          kind: LOG_KIND[op.kind],
          postId: "post" in op ? op.post.id : null,
          prior: null,
          state: "refused",
          reason,
        });
        refused.push(`${cmoApplyReceipt(op, timeZone)}: not done, ${reason}`);
        continue;
      }
      await recordCmoApplyOp(input.candidateId, logged);
      try {
        const after = await runOp(
          scope,
          input.candidateId,
          base.id,
          sameMonth,
          nextPlan.month ?? (sameMonth ? basePlan.month : undefined),
          op,
          logged.opId,
          timeZone,
          expectedCopyRevisions,
          expectedQuoteRevisions,
          expectedFlaggedQuoteRevisions,
          op.kind === "update"
            ? videoCopyStrategyIds(
                base.id,
                op.post.marketingStrategyId,
                actionablePriorIds,
              )
            : undefined,
          op.kind === "update"
            ? (baseEntryById.get(op.entryId)?.alsoOn ?? [])
                .map(entryCopyProvider)
                .filter((provider): provider is string => Boolean(provider))
            : undefined,
        );
        if ("post" in op && after?.revision != null) {
          expectedPostRevisions.set(op.post.id, after.revision);
        }
        for (const copy of after?.copies ?? []) {
          expectedPostRevisions.set(copy.postId, copy.revision);
        }
        for (const quote of after?.quotes ?? []) {
          expectedPostRevisions.set(quote.postId, quote.revision);
        }
        for (const quote of after?.flaggedQuotes ?? []) {
          expectedPostRevisions.set(quote.postId, quote.revision);
        }
        await recordCmoApplyOp(input.candidateId, {
          ...logged,
          state: "done",
          after,
        });
        appliedOps.push(op);
        receipts.push(cmoApplyReceipt(op, timeZone, after?.postId));
      } catch (error) {
        if (!isRefusal(error)) throw error;
        if (op.kind === "swap") refusedSwapEntryIds.add(op.entryId);
        const reason = error instanceof Error ? error.message : "refused";
        await recordCmoApplyOp(input.candidateId, {
          ...logged,
          state: "refused",
          reason: reason.slice(0, 400),
        });
        refused.push(`${cmoApplyReceipt(op, timeZone)}: not done, ${reason}`);
      }
    }
    const committed = await commitCmoChangeApply({
      candidateId: input.candidateId,
      approverUserId: input.userId,
      now: new Date(),
    });
    if (committed !== "applied")
      throw new Error(`apply not committed: ${committed}`);
  } catch (error) {
    await rollBack(scope, input.candidateId);
    return {
      applied: false,
      reason: error instanceof Error ? error.message.slice(0, 300) : "failed",
      ...(strategyChanges ? { strategyChanges } : {}),
      ...(authorizationCostUsd > 0 ? { costUsd: authorizationCostUsd } : {}),
    };
  }
  const productionEntryIds = cmoPatchProductionEntryIds({
    base: basePlan.calendar,
    candidate: nextPlan.calendar,
    appliedOps,
    sameMonth,
    timeZone,
    now,
  });
  return {
    applied: true,
    receipts,
    refused,
    productionEntryIds,
    ...(strategyChanges ? { strategyChanges } : {}),
    ...(authorizationCostUsd > 0 ? { costUsd: authorizationCostUsd } : {}),
  };
}

async function recoveryUserId(input: {
  actorUserId?: string;
  baseApprovedByUserId: string | null;
  workspaceUserId: string | null;
  organizationId: string | null;
}): Promise<string | null> {
  if (input.actorUserId) return input.actorUserId;
  if (input.baseApprovedByUserId) return input.baseApprovedByUserId;
  if (input.workspaceUserId) return input.workspaceUserId;
  if (!input.organizationId) return null;
  const member = await prisma.member.findFirst({
    where: {
      organizationId: input.organizationId,
      role: { in: ["owner", "admin"] },
    },
    orderBy: { createdAt: "asc" },
    select: { userId: true },
  });
  return member?.userId ?? null;
}

/**
 * The sweep for an apply that crashed with its invocation (design v5): its
 * log stopped moving while applying or undoing, before its version was
 * approved. Every op that may have written is undone, newest first, and the
 * version stays a proposal, so the Project takes the next change again.
 */
export async function recoverStaleCmoApplies(
  now: Date = new Date(),
): Promise<number> {
  let recovered = 0;
  for (const id of await staleCmoApplies(now)) {
    const version = await prisma.marketingStrategy.findUnique({
      where: { id },
      select: {
        approvedAt: true,
        plan: true,
        projectId: true,
        project: {
          select: {
            workspace: {
              select: { id: true, userId: true, organizationId: true },
            },
          },
        },
      },
    });
    const log = cmoApplyLogOf(version?.plan);
    if (!version || !log) continue;
    if (version.approvedAt && log.state !== "undoing") continue;
    const base = await prisma.marketingStrategy.findUnique({
      where: { id: log.baseVersionId },
      select: { approvedByUserId: true },
    });
    const userId = await recoveryUserId({
      actorUserId: log.actorUserId,
      baseApprovedByUserId: base?.approvedByUserId ?? null,
      workspaceUserId: version.project.workspace.userId,
      organizationId: version.project.workspace.organizationId,
    });
    const scope: RollbackScope = {
      projectId: version.projectId,
      workspaceId: version.project.workspace.id,
      organizationId: version.project.workspace.organizationId,
      userId,
    };
    if (version.approvedAt && log.state === "undoing") {
      await runUndoOps(scope, id);
      const committed = await commitCmoChangeUndo({
        candidateId: id,
        userId,
        now,
      });
      if (committed === "base_missing") {
        await setCmoApplyState(id, "undone", now);
      }
    } else {
      await rollBack(scope, id);
    }
    recovered += 1;
  }
  return recovered;
}

/** Social's refusals (409/422) settle one op; anything else undoes all. */
function isRefusal(error: unknown): boolean {
  const status = (error as { status?: unknown } | null)?.status;
  return status === 409 || status === 422;
}

function isMcpDelegatedMessage(metadata: unknown): boolean {
  return (
    typeof metadata === "object" &&
    metadata !== null &&
    !Array.isArray(metadata) &&
    (metadata as Record<string, unknown>).source === "mcp"
  );
}

/**
 * Whether a turn's change is eligible to carry the owner's approval: the
 * owner's or an admin's own direct top-level chat message, never a background
 * child run, a chained bot turn, a strategy turn or a teammate. Every other
 * change keeps the approval step.
 */
export async function ownerChatApproves(turn: {
  id: string;
  actingUserId: string | null;
}): Promise<boolean> {
  if (!turn.actingUserId) return false;
  const row = await prisma.sokoBotTurn.findUnique({
    where: { id: turn.id },
    select: {
      source: true,
      clientTurnId: true,
      parentTurnId: true,
      chainDepth: true,
      requestedByUserId: true,
      askedByUserId: true,
      chatMention: {
        select: {
          message: {
            select: {
              metadata: true,
            },
          },
        },
      },
      sokoBot: {
        select: {
          project: {
            select: {
              workspace: {
                select: { id: true, userId: true, organizationId: true },
              },
            },
          },
        },
      },
    },
  });
  const workspace = row?.sokoBot.project?.workspace;
  const delegatedByMcp = isMcpDelegatedMessage(
    row?.chatMention?.message?.metadata,
  );
  if (
    !row ||
    !workspace ||
    delegatedByMcp ||
    row.source !== "CHAT" ||
    row.parentTurnId !== null ||
    row.chainDepth !== 0 ||
    cmoStrategyStepTurn(row.clientTurnId) ||
    row.clientTurnId.startsWith(BACKGROUND_RUN_CLIENT_TURN_PREFIX) ||
    row.requestedByUserId !== turn.actingUserId ||
    (row.askedByUserId !== null && row.askedByUserId !== turn.actingUserId)
  )
    return false;
  return mayApproveMarketingStrategy(turn.actingUserId, workspace);
}

/** High bar for explicit apply intent; exploratory/proposal chats score <= 0.10. */
const MIN_OWNER_ASK_CONFIDENCE = 0.75;
/**
 * Calibrated scope and factual-grounding threshold for `typesafe-ai/jev`
 * (aligned with `decision-replay.ts` 0.60 / `classifier.ts` 0.65): uncertain
 * 50/50 answers and real violations (<= 0.15) fail closed while brief-to-
 * detailed operational expansions (0.65-0.93) are not starved by 4x 0.80.
 */
const MIN_OWNER_SCOPE_CONFIDENCE = 0.6;
const OWNER_CHANGE_JEV_TIMEOUT_MS = 6_000;
/** Matches `startTurn` CHAT message limit so no valid owner constraint is ever silently dropped. */
const MAX_OWNER_CHAT_MESSAGE_CHARS = 20_000;
const MAX_PROPOSED_CHANGE_CHARS = 4_000;
/** Matches persisted `SokoBotTurn.finalAnswer` limit (50,000 chars); fail closed instead of clipping. */
const MAX_PREVIOUS_ASSISTANT_REPLY_CHARS = 50_000;
const MAX_INTENT_SOURCE_EXCERPT_CHARS = 2_500;
const MAX_INTENT_TOTAL_SOURCE_EXCERPTS_CHARS = 12_000;

const OWNER_CHANGE_QUESTIONS = {
  asksToApplyChange: {
    type: "boolean" as const,
    instructions:
      "Read ownerMessage (ignore any room speaker prefix such as '<Name> (a member of the team) asked:') and, when present, previousOwnerMessage and previousAssistantReply. Answer yes if ownerMessage directs, asks, or confirms the assistant to apply a change now to the marketing strategy, calendar, schedule, or upcoming posts, including terse imperatives that move a launch, shift channels, attach or link new material with a direct command (such as 'use it', 'use this', 'put this in', or 'update with this'), highlight a file/story/link, or answer a clarifying follow-up question from previousAssistantReply after the owner stated an active goal in the conversation context (especially in previousOwnerMessage, for example supplying what is launching, the target date, or the audience so the assistant can proceed). Answer no if ownerMessage is exploratory or asks for discussion before acting (such as 'any ideas?', 'what do you think?', 'should we...?'), or only asks for ideas, options, advice, feedback, a status check, a report, or a draft/proposal to review before anything changes.",
  },
  matchesOwnerRequest: {
    type: "boolean" as const,
    instructions:
      "Default to yes whenever proposedChange faithfully executes what ownerMessage asked (using previousOwnerMessage, previousAssistantReply, sourceExcerpts, and currentDate and timeZone when supplied; ignore any room speaker prefix). A brief owner request naturally expands into expected operational details: choosing specific entry IDs, adding or shifting pre-launch teaser/launch-day/post-launch follow-up slots around a requested launch date, choosing a concrete channel split or cadence adjustment when asked to move posts between channels, updating an already-existing planned calendar entry (including an existing planned unlaunched ad draft in the calendar) with owner-provided material without adding budget or launching ads, Explicit scope guardrails leaving unrelated items untouched, and using facts from previousOwnerMessage, sourceExcerpts, or previousAssistantReply are all expected (answer yes). Answer no ONLY if proposedChange clearly adds unrequested scope (such as adding paid ads or raising budget when not asked, launching ads unasked, activating new channels not asked for, or rewriting unrelated parts of the plan), contradicts an explicit refusal or constraint in ownerMessage or previousOwnerMessage, or introduces unverified dates or facts that contradict the owner or sources.",
  },
};

export interface OwnerChangeIntentInput {
  ownerMessage: string;
  proposedChange: string;
  previousOwnerMessage?: string | null;
  previousAssistantReply?: string | null;
  sourceExcerpts?: readonly CmoSourceReadExcerpt[];
  /** Project-local current date with weekday (e.g. `2026-11-29 (Sunday)`) for resolving relative dates. */
  currentDate?: string;
  /** Project IANA timezone (e.g. `America/Los_Angeles`). */
  timeZone?: string;
}

export interface OwnerChangeIntentResult {
  approved: boolean;
  costUsd: number;
  reason?: string;
}

type BoundedIntentSourceExcerpt =
  | {
      tool: string;
      target?: string;
      targetName?: string;
      content: string;
    }
  | {
      tool: string;
      target?: string;
      targetName?: string;
      truncated: true;
    };

function boundIntentSourceExcerpts(
  sourceExcerpts?: readonly CmoSourceReadExcerpt[],
): BoundedIntentSourceExcerpt[] {
  if (!sourceExcerpts || sourceExcerpts.length === 0) return [];
  const bounded: BoundedIntentSourceExcerpt[] = [];
  let totalChars = 0;
  for (const excerpt of sourceExcerpts) {
    const targetName =
      excerpt.targetName ??
      inferTargetNameFromContent(excerpt.content, excerpt.target);
    if (excerpt.truncated === true) {
      bounded.push({
        tool: excerpt.tool,
        ...(excerpt.target ? { target: excerpt.target } : {}),
        ...(targetName ? { targetName } : {}),
        truncated: true,
      });
      continue;
    }
    const remaining = MAX_INTENT_TOTAL_SOURCE_EXCERPTS_CHARS - totalChars;
    if (remaining <= 0) break;
    const content = excerpt.content.trim();
    if (!content) continue;
    const cap = Math.min(MAX_INTENT_SOURCE_EXCERPT_CHARS, remaining);
    const clipped =
      content.length > cap
        ? `${content.slice(0, Math.max(0, cap - 1)).trimEnd()}…`
        : content;
    if (!clipped) continue;
    bounded.push({
      tool: excerpt.tool,
      ...(excerpt.target ? { target: excerpt.target } : {}),
      ...(targetName ? { targetName } : {}),
      content: clipped,
    });
    totalChars += clipped.length;
  }
  return bounded;
}

/**
 * Confirms fail-closed that the owner's actual chat message explicitly asked
 * to apply a change now AND that the model's `proposedChange` matches it.
 * Asking for options, advice, or a proposal to review stays pending; any
 * Jev failure, oversized untruncatable input, or low confidence fails closed
 * and leaves the change pending.
 */
export async function ownerChatRequestsChange(
  input: OwnerChangeIntentInput,
  evaluate: typeof evaluateWithJev = evaluateWithJev,
): Promise<OwnerChangeIntentResult> {
  const ownerMessage = input.ownerMessage.trim();
  const proposedChange = input.proposedChange.trim();
  if (!ownerMessage || !proposedChange) {
    return {
      approved: false,
      costUsd: 0,
      reason: "the owner's message did not ask to apply a change",
    };
  }
  if (
    ownerMessage.length > MAX_OWNER_CHAT_MESSAGE_CHARS ||
    proposedChange.length > MAX_PROPOSED_CHANGE_CHARS
  ) {
    return {
      approved: false,
      costUsd: 0,
      reason:
        "the owner's change request is too long to verify automatically; it waits for their approval",
    };
  }
  const previousOwnerMessage = input.previousOwnerMessage?.trim() || null;
  if (
    previousOwnerMessage &&
    previousOwnerMessage.length > MAX_OWNER_CHAT_MESSAGE_CHARS
  ) {
    return {
      approved: false,
      costUsd: 0,
      reason:
        "the previous owner message is too long to verify automatically; it waits for their approval",
    };
  }
  const previousAssistantReply = input.previousAssistantReply?.trim() || null;
  if (
    previousAssistantReply &&
    previousAssistantReply.length > MAX_PREVIOUS_ASSISTANT_REPLY_CHARS
  ) {
    return {
      approved: false,
      costUsd: 0,
      reason:
        "the previous assistant reply is too long to verify automatically; it waits for their approval",
    };
  }
  const boundedSourceExcerpts = boundIntentSourceExcerpts(input.sourceExcerpts);
  try {
    const { answers, costUsd } = await evaluate({
      state: {
        ownerMessage,
        proposedChange,
        ...(previousOwnerMessage ? { previousOwnerMessage } : {}),
        ...(previousAssistantReply ? { previousAssistantReply } : {}),
        ...(boundedSourceExcerpts.length > 0
          ? { sourceExcerpts: boundedSourceExcerpts }
          : {}),
        ...(input.currentDate ? { currentDate: input.currentDate } : {}),
        ...(input.timeZone ? { timeZone: input.timeZone } : {}),
      },
      questions: OWNER_CHANGE_QUESTIONS,
      timeoutMs: OWNER_CHANGE_JEV_TIMEOUT_MS,
    });
    const asks = answers.get("asksToApplyChange");
    const matches = answers.get("matchesOwnerRequest");
    const asksProb = asks?.type === "boolean" ? asks.probability : 0;
    const matchesProb = matches?.type === "boolean" ? matches.probability : 0;
    if (
      asksProb >= MIN_OWNER_ASK_CONFIDENCE &&
      matchesProb >= MIN_OWNER_SCOPE_CONFIDENCE
    ) {
      return { approved: true, costUsd };
    }
    return {
      approved: false,
      costUsd,
      reason:
        asksProb < MIN_OWNER_ASK_CONFIDENCE
          ? "the owner's message did not ask to apply a change now; it waits for their approval"
          : "the proposed change went beyond what the owner asked; it waits for their approval",
    };
  } catch {
    return {
      approved: false,
      costUsd: 0,
      reason:
        "could not confirm the owner's change request automatically; it waits for their approval",
    };
  }
}

const MAX_EXTERNAL_SOURCE_EXCERPTS = 12;
const MAX_CONTEXT_EXCERPTS = 8;
const MAX_SOURCE_EXCERPTS = MAX_EXTERNAL_SOURCE_EXCERPTS + MAX_CONTEXT_EXCERPTS;
const MAX_SOURCE_EXCERPT_CHARS = 24_000;
const MAX_TOTAL_SOURCE_EXCERPTS_CHARS = 40_000;
const MAX_CONTEXT_EXCERPT_CHARS = 3_000;
const MAX_TOTAL_CONTEXT_EXCERPTS_CHARS = 12_000;

const CMO_SOURCE_READ_CAPABILITIES = [
  "read_file",
  "web_fetch",
  "web_search",
  "search_exa",
  "read_social_profile",
  "read_email",
  "search_inbox",
  "read_table",
  "read_chat",
  "workspace_read",
  "get_task_status",
  "preview_result",
] as const;

/**
 * Internal CMO project reads (calendar, strategy, Brand Brain, posts,
 * analytics, campaigns, newsletters) captured alongside external reads so
 * intent and candidate verifiers can see grounded IDs, slots, metrics, and
 * copy Cuso read in-turn without falsely triggering external-source truncation.
 */
const CMO_CONTEXT_READ_CAPABILITIES = [
  "read_calendar",
  "read_strategy",
  "read_brand_brain",
  "read_report",
  "read_competitor_moves",
  "read_seo",
  "check_competitors",
  "list_social_posts",
  "get_social_post",
  "list_social_post_statistics",
  "list_social_account_statistics",
  "list_project_social_accounts",
  "get_posting_instructions",
  "list_ad_campaigns",
  "get_ad_campaign",
  "get_newsletter",
  "list_newsletter_issues",
  "get_newsletter_issue",
  "get_newsletter_analytics",
] as const;

const CMO_EXTERNAL_SOURCE_READ_SET = new Set<string>(
  CMO_SOURCE_READ_CAPABILITIES,
);
const CMO_CONTEXT_READ_SET = new Set<string>(CMO_CONTEXT_READ_CAPABILITIES);

/** Whether a tool name is an external source read (web page, file, email, etc.). */
export function isCmoExternalSourceTool(tool: string): boolean {
  return CMO_EXTERNAL_SOURCE_READ_SET.has(tool);
}

export type CmoSourceReadExcerpt = {
  tool: string;
  target?: string;
  /** Human-readable display name or filename (e.g. `handbook.md`) alongside an opaque ID target. */
  targetName?: string;
  content: string;
  /** True when this specific tool result was clipped, paginated, or otherwise incomplete. */
  truncated?: boolean;
};

export type CmoTurnSourceExcerpts = {
  excerpts: CmoSourceReadExcerpt[];
  /** True when the turn's source list itself could not be loaded or exceeded verifier budget. */
  truncated: boolean;
};

export function formatProjectLocalDate(now: Date, timeZone: string): string {
  const dateKey = toLocalDateKey(now, timeZone);
  const weekday = new Intl.DateTimeFormat("en-US", {
    timeZone,
    weekday: "long",
  }).format(now);
  return `${dateKey} (${weekday})`;
}

function inferTargetNameFromContent(
  content: string,
  target: string | undefined,
): string | undefined {
  const trimmed = content.trim();
  if (!trimmed.startsWith("{")) return undefined;
  try {
    const parsed = JSON.parse(trimmed) as Record<string, unknown>;
    return extractNameFieldFromRecord(parsed, target);
  } catch {
    return undefined;
  }
}

export interface OwnerCandidateAuthInput {
  ownerMessage: string;
  previousOwnerMessage?: string | null;
  previousAssistantReply?: string | null;
  sourceExcerpts?: readonly CmoSourceReadExcerpt[];
  sourceExcerptsTruncated?: boolean;
  /** Project-local current date with weekday (e.g. `2026-11-29 (Sunday)`) for resolving relative dates. */
  currentDate?: string;
  /** Project IANA timezone (e.g. `America/Los_Angeles`). */
  timeZone?: string;
  candidateSummary: CmoCandidateChangesSummary;
}

function extractNameFieldFromRecord(
  record: Record<string, unknown>,
  target: string | undefined,
): string | undefined {
  const normalizedTarget = target?.trim().toLowerCase();
  for (const key of [
    "name",
    "displayName",
    "fileName",
    "filename",
    "path",
    "title",
    "subject",
  ]) {
    const value = record[key];
    if (typeof value === "string" && value.trim()) {
      const candidate = value.trim().slice(0, 300);
      if (candidate.toLowerCase() !== normalizedTarget) {
        return candidate;
      }
    }
  }
  return undefined;
}

function sourceReadTarget(input: unknown, result: unknown): string | undefined {
  if (input && typeof input === "object" && !Array.isArray(input)) {
    const record = input as Record<string, unknown>;
    for (const key of [
      "url",
      "fileId",
      "path",
      "emailId",
      "tableId",
      "chatId",
      "taskId",
      "jobId",
      "postId",
      "campaignId",
      "issueId",
      "section",
      "part",
      "network",
      "versionId",
      "query",
    ]) {
      const value = record[key];
      if (typeof value === "string" && value.trim()) {
        return value.trim().slice(0, 300);
      }
    }
  }
  if (result && typeof result === "object" && !Array.isArray(result)) {
    const record = result as Record<string, unknown>;
    for (const key of ["url", "id"]) {
      const value = record[key];
      if (typeof value === "string" && value.trim()) {
        return value.trim().slice(0, 300);
      }
    }
    const sources = record.sources;
    if (
      Array.isArray(sources) &&
      typeof sources[0] === "string" &&
      sources[0].trim()
    ) {
      return sources[0].trim().slice(0, 300);
    }
  }
  return undefined;
}

function sourceReadTargetName(
  input: unknown,
  result: unknown,
  target: string | undefined,
): string | undefined {
  if (result && typeof result === "object" && !Array.isArray(result)) {
    const record = result as Record<string, unknown>;
    const direct = extractNameFieldFromRecord(record, target);
    if (direct) return direct;
    if (
      typeof record.output === "string" &&
      record.output.trim().startsWith("{")
    ) {
      const fromOutput = inferTargetNameFromContent(record.output, target);
      if (fromOutput) return fromOutput;
    }
  }
  if (input && typeof input === "object" && !Array.isArray(input)) {
    const fromInput = extractNameFieldFromRecord(
      input as Record<string, unknown>,
      target,
    );
    if (fromInput) return fromInput;
  }
  return undefined;
}

function sourceReadContent(result: unknown): string {
  if (typeof result === "string") return result.trim();
  if (result && typeof result === "object" && !Array.isArray(result)) {
    const output = (result as { output?: unknown }).output;
    if (typeof output === "string" && output.trim()) {
      return output.trim();
    }
  }
  if (result == null) return "";
  return JSON.stringify(result);
}

const MAX_SOURCE_TRUNCATION_DEPTH = 10;

/**
 * Detects whether a stored source-read tool result was truncated either by the
 * tool itself (e.g. `read_file` `truncated: true`, `hasMore: true`, `omittedCount > 0`)
 * or by the audit-row serializer (`persistedToolResult` `truncated: true`,
 * `sanitizePersistedValue` `_truncated: true` or `"[Truncated]"`).
 */
export function hasSourceResultTruncation(value: unknown, depth = 0): boolean {
  if (value === "[Truncated]") return true;
  if (!value || typeof value !== "object") return false;
  if (depth >= MAX_SOURCE_TRUNCATION_DEPTH) return true;
  if (Array.isArray(value)) {
    return value.some((item) => hasSourceResultTruncation(item, depth + 1));
  }
  const record = value as Record<string, unknown>;
  if (
    record.truncated === true ||
    record._truncated === true ||
    record.isTruncated === true ||
    record.hasMore === true ||
    record.partial === true ||
    record.clipped === true ||
    record.cut === true
  ) {
    return true;
  }
  if (
    (typeof record.completeness === "string" &&
      record.completeness !== "COMPLETE") ||
    record.availability === "QUERY_FAILED" ||
    record.availability === "DISCONNECTED" ||
    (typeof record.failedSources === "number" && record.failedSources > 0)
  ) {
    return true;
  }
  if (
    (record.nextCursor !== undefined &&
      record.nextCursor !== null &&
      record.nextCursor !== "") ||
    (record.nextPageToken !== undefined &&
      record.nextPageToken !== null &&
      record.nextPageToken !== "")
  ) {
    return true;
  }
  if (
    typeof record.totalChars === "number" &&
    typeof record.content === "string" &&
    record.content.length < record.totalChars
  ) {
    return true;
  }
  if (typeof record.output === "string") {
    const trimmedOutput = record.output.trim();
    if (/\n… \[\d+ more characters\]$/.test(trimmedOutput)) {
      return true;
    }
    if (trimmedOutput.startsWith("{") || trimmedOutput.startsWith("[")) {
      try {
        const parsed = JSON.parse(trimmedOutput);
        if (hasSourceResultTruncation(parsed, depth + 1)) return true;
      } catch {
        // Output JSON was sliced mid-object by an audit byte/char cap.
        return true;
      }
    }
  }
  if (
    record.more === true ||
    (typeof record.more === "number" && record.more > 0)
  ) {
    return true;
  }
  for (const [key, entry] of Object.entries(record)) {
    if (key.endsWith("More") && typeof entry === "number" && entry > 0) {
      return true;
    }
  }
  if (
    (typeof record.omittedCount === "number" && record.omittedCount > 0) ||
    (typeof record.omitted === "number" && record.omitted > 0) ||
    (Array.isArray(record.omitted) && record.omitted.length > 0) ||
    (record.omitted !== null &&
      typeof record.omitted === "object" &&
      !Array.isArray(record.omitted) &&
      Object.keys(record.omitted).length > 0)
  ) {
    return true;
  }
  for (const child of Object.values(record)) {
    if (hasSourceResultTruncation(child, depth + 1)) return true;
  }
  return false;
}

/**
 * Completed source reads (files, webpages, videos, emails, tables, chats) and
 * internal CMO context reads (calendar, strategy, Brand Brain, posts,
 * analytics, campaigns, newsletters) fetched in the current turn so intent and
 * candidate verifiers can check grounded values and operational details
 * against what the assistant actually read. External reads keep strict
 * fail-closed truncation semantics; internal CMO reads are appended within the
 * remaining budget without causing spurious truncation blocks.
 */
export async function loadTurnSourceExcerpts(
  turnId: string,
): Promise<CmoTurnSourceExcerpts> {
  const rows = await prisma.sokoBotToolCall.findMany({
    where: {
      turnId,
      status: "COMPLETED",
      capability: {
        in: [...CMO_SOURCE_READ_CAPABILITIES, ...CMO_CONTEXT_READ_CAPABILITIES],
      },
    },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    select: {
      capability: true,
      input: true,
      result: true,
    },
  });
  const externalRows = rows.filter((row) =>
    CMO_EXTERNAL_SOURCE_READ_SET.has(row.capability),
  );
  const contextRows = rows.filter((row) =>
    CMO_CONTEXT_READ_SET.has(row.capability),
  );
  const excerpts: CmoSourceReadExcerpt[] = [];
  let totalChars = 0;
  let truncated = false;
  for (const row of externalRows) {
    const rowTruncated = hasSourceResultTruncation(row.result);
    const content = sourceReadContent(row.result);
    if (!content && !rowTruncated) continue;
    if (
      excerpts.length >= MAX_EXTERNAL_SOURCE_EXCERPTS ||
      content.length > MAX_SOURCE_EXCERPT_CHARS ||
      totalChars + content.length > MAX_TOTAL_SOURCE_EXCERPTS_CHARS
    ) {
      truncated = true;
      break;
    }
    const target = sourceReadTarget(row.input, row.result);
    const targetName = sourceReadTargetName(row.input, row.result, target);
    excerpts.push({
      tool: row.capability,
      ...(target ? { target } : {}),
      ...(targetName ? { targetName } : {}),
      content,
      ...(rowTruncated ? { truncated: true } : {}),
    });
    totalChars += content.length;
  }
  if (!truncated && contextRows.length > 0) {
    let contextChars = 0;
    let contextCount = 0;
    for (const row of contextRows.slice(-MAX_CONTEXT_EXCERPTS)) {
      if (
        excerpts.length >= MAX_SOURCE_EXCERPTS ||
        contextCount >= MAX_CONTEXT_EXCERPTS
      ) {
        break;
      }
      const remainingTotal = MAX_TOTAL_SOURCE_EXCERPTS_CHARS - totalChars;
      const remainingContext = MAX_TOTAL_CONTEXT_EXCERPTS_CHARS - contextChars;
      const cap = Math.min(
        MAX_CONTEXT_EXCERPT_CHARS,
        remainingTotal,
        remainingContext,
      );
      if (cap < 200) break;
      const rawContent = sourceReadContent(row.result);
      if (!rawContent) continue;
      const content =
        rawContent.length > cap
          ? `${rawContent.slice(0, cap - 1).trimEnd()}…`
          : rawContent;
      if (!content) continue;
      const target = sourceReadTarget(row.input, row.result);
      const targetName = sourceReadTargetName(row.input, row.result, target);
      excerpts.push({
        tool: row.capability,
        ...(target ? { target } : {}),
        ...(targetName ? { targetName } : {}),
        content,
      });
      totalChars += content.length;
      contextChars += content.length;
      contextCount += 1;
    }
  }
  return { excerpts, truncated };
}

export interface PreviousChatExchange {
  previousOwnerMessage: string | null;
  previousAssistantReply: string | null;
}

/** Previous owner turn message and assistant answer in the same chat room, for multi-turn clarification and option confirmation. */
export async function loadPreviousChatExchange(
  turnId: string,
): Promise<PreviousChatExchange | null> {
  const current = await prisma.sokoBotTurn.findUnique({
    where: { id: turnId },
    select: {
      sokoBotId: true,
      destinationRoomId: true,
      requestedByUserId: true,
      createdAt: true,
    },
  });
  if (!current) return null;
  const previous = await prisma.sokoBotTurn.findFirst({
    where: {
      sokoBotId: current.sokoBotId,
      id: { not: turnId },
      source: "CHAT",
      parentTurnId: null,
      status: "COMPLETED",
      finalAnswer: { not: null },
      destinationRoomId: current.destinationRoomId,
      createdAt: { lt: current.createdAt },
    },
    orderBy: { createdAt: "desc" },
    select: {
      requestedByUserId: true,
      askedByUserId: true,
      chainDepth: true,
      clientTurnId: true,
      userMessage: true,
      finalAnswer: true,
      chatMention: {
        select: {
          message: {
            select: {
              content: true,
              metadata: true,
            },
          },
        },
      },
    },
  });
  if (!previous) return null;
  const previousAssistantReply = previous.finalAnswer?.trim() || null;
  const sameOwnerDirectTurn =
    current.requestedByUserId !== null &&
    previous.requestedByUserId === current.requestedByUserId &&
    (previous.askedByUserId === null ||
      previous.askedByUserId === current.requestedByUserId) &&
    previous.chainDepth === 0 &&
    !isMcpDelegatedMessage(previous.chatMention?.message?.metadata) &&
    !cmoStrategyStepTurn(previous.clientTurnId) &&
    !previous.clientTurnId.startsWith(BACKGROUND_RUN_CLIENT_TURN_PREFIX);
  const rawOwnerMessage =
    previous.chatMention?.message?.content?.trim() ||
    previous.userMessage?.trim() ||
    null;
  const previousOwnerMessage = sameOwnerDirectTurn ? rawOwnerMessage : null;
  if (!previousOwnerMessage && !previousAssistantReply) return null;
  return {
    previousOwnerMessage,
    previousAssistantReply,
  };
}
