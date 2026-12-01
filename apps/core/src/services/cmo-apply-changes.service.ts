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
  candidatePlanDigest,
  cmoApplyLogOf,
  cmoPostDestinationKey,
  commitCmoChangeApply,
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

export type CmoApplyOutcome =
  | {
      applied: true;
      receipts: string[];
      refused: string[];
      productionEntryIds?: string[];
      costUsd?: number;
    }
  | { applied: false; reason: string; costUsd?: number };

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
    select: { revision: true, planning: true },
  });
  if (!current || current.revision !== expectedRevision) return null;
  if (requireOpId && planningApplyOpId(current.planning) !== requireOpId) {
    return null;
  }
  const updated = await tx.socialPost.updateMany({
    where: { id: postId, revision: current.revision },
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
    select: { revision: true, scheduledAt: true },
  });
  if (!current || current.revision !== expectedRevision) return null;
  if (
    requireTargetTime &&
    current.scheduledAt?.toISOString() !== priorState.targetScheduledAt
  ) {
    return null;
  }
  const updated = await tx.socialPost.updateMany({
    where: { id: postId, revision: current.revision },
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
    select: { revision: true, needsAttentionReason: true },
  });
  if (!current || current.revision !== expectedRevision) return null;
  if (
    requireCancelledWarning &&
    current.needsAttentionReason !== QUOTED_POST_CANCELLED
  ) {
    return null;
  }
  const restoredStatus =
    priorState.status === "PUBLISHING" ? "SCHEDULED" : priorState.status;
  const updated = await tx.socialPost.updateMany({
    where: { id: postId, revision: current.revision },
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
            where: { id: madePost.id, revision: expectedCreatedRev },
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
        where: { id: op.postId, revision: current.revision },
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
      where: { id: op.postId, revision: current.revision },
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
  await setCmoApplyState(candidateId, "undone");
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

function extractBaseFiguresFromSummary(
  summary: CmoCandidateChangesSummary,
): Set<string> {
  const found = new Set<string>();
  for (const diff of Object.values(summary.strategyFieldUpdates)) {
    for (const token of extractTypedFactualFigures(diff.from)) {
      found.add(token);
    }
  }
  for (const item of [
    ...summary.calendarChanges.modified,
    ...summary.postOps,
  ]) {
    const bracketStart = item.indexOf("[");
    const body =
      bracketStart >= 0
        ? item.slice(bracketStart + 1, item.lastIndexOf("]"))
        : item;
    if (!body.includes(" -> ")) continue;
    for (const clause of body.split("; ")) {
      const arrow = clause.indexOf(" -> ");
      if (arrow < 0) continue;
      for (const token of extractTypedFactualFigures(clause.slice(0, arrow))) {
        found.add(token);
      }
    }
  }
  return found;
}

function parseCurrencyToken(
  token: string,
): { code: string; amount: number } | null {
  if (!token.startsWith("currency:")) return null;
  const [, code, raw] = token.split(":");
  if (!code || !raw) return null;
  const amount = Number(raw);
  return Number.isFinite(amount) ? { code, amount } : null;
}

function parsePercentToken(token: string): number | null {
  if (!token.startsWith("percent:")) return null;
  const value = Number(token.slice("percent:".length));
  return Number.isFinite(value) ? value : null;
}

function roundHalfUpCents(value: number): number {
  return Math.floor(value * 100 + 0.5 + 1e-9) / 100;
}

type CurrencyRoundingSpec =
  | { unit: "cent"; mode: "nearest" | "up" | "down" }
  | { unit: "whole"; mode: "nearest" | "up" | "down" };

const CENT_ROUND_UP_RE =
  /\bround(?:ed|ing)?\s+up\s+to(?:\s+the)?(?:\s+nearest)?\s+(?:cent|cents|penny|pennies|0\.01|(?:2|two)\s+decimal(?:\s+places?)?)\b/i;
const CENT_ROUND_DOWN_RE =
  /\bround(?:ed|ing)?\s+down\s+to(?:\s+the)?(?:\s+nearest)?\s+(?:cent|cents|penny|pennies|0\.01|(?:2|two)\s+decimal(?:\s+places?)?)\b/i;
const CENT_ROUND_NEAREST_RE =
  /\b(?:round(?:ed|ing)?(?:\s+to)?(?:\s+the)?\s+(?:nearest\s+)?(?:cent|cents|penny|pennies|0\.01|(?:2|two)\s+decimal(?:\s+places?)?)|nearest\s+(?:cent|penny))\b/i;

const WHOLE_UNIT_ROUND_UP_RE =
  /\bround(?:ed|ing)?\s+up\s+to(?:\s+the)?(?:\s+nearest)?\s+(?:whole\s+)?(?:dollar|euro|pound|unit|integer|whole\s+number)\b/i;
const WHOLE_UNIT_ROUND_DOWN_RE =
  /\bround(?:ed|ing)?\s+down\s+to(?:\s+the)?(?:\s+nearest)?\s+(?:whole\s+)?(?:dollar|euro|pound|unit|integer|whole\s+number)\b/i;
const WHOLE_UNIT_ROUND_NEAREST_RE =
  /\b(?:round(?:ed|ing)?(?:\s+to)?(?:\s+the)?\s+(?:nearest\s+)?(?:whole\s+)?(?:dollar|euro|pound|unit|integer|whole\s+number)|nearest\s+(?:whole\s+)?(?:dollar|euro|pound)|whole\s+(?:dollar|euro|pound)s?)\b/i;

const BARE_ROUND_UP_RE = /\bround(?:ed|ing)?\s+up\b(?!\s+to\b)/i;
const BARE_ROUND_DOWN_RE = /\bround(?:ed|ing)?\s+down\b(?!\s+to\b)/i;

const DECREASE_MATH_CUE_RE =
  /(?:\b(?:discount(?:ed|ing)?|reduce(?:d|s|ing)?|reduction|cut(?:ting)?|lower(?:ed|ing)?|drop(?:ped|ping)?|markdown|deduct(?:ed|ing)?|subtract(?:ed|ing)?|cheaper)\b|\b(?:minus|less)\s+(?:\d[\d,]*(?:\.\d+)?\s*(?:%|percent\b)|[$€£¥]\s*\d|\d[\d,]*(?:\.\d+)?\s*(?:usd|eur|gbp|chf|cad|aud|jpy|dollars?|euros?|pounds?|cents?))|\b\d[\d,]*(?:\.\d+)?\s*(?:%|percent\b)\s+off\b|\b(?:down|lower)\s+by\b|\b[$€£¥]\s*\d[\d,]*(?:\.\d+)?\s+off\b|\b\d[\d,]*(?:\.\d+)?\s*(?:usd|eur|gbp|dollars?|euros?|pounds?|cents?)\s+off\b)/i;

const INCREASE_MATH_CUE_RE =
  /(?:\b(?:increase(?:d|s|ing)?|raise(?:d|s|ing)?|markup|mark\s+up|marked\s+up|surcharge|hike(?:d)?|bump(?:ed|ing)?\s+up)\b|\b(?:plus|add(?:ed|ing)?)\s+(?:\d[\d,]*(?:\.\d+)?\s*(?:%|percent\b)|[$€£¥]\s*\d|\d[\d,]*(?:\.\d+)?\s*(?:usd|eur|gbp|chf|cad|aud|jpy|dollars?|euros?|pounds?|cents?))|\b(?:up|higher)\s+by\b|\b\d[\d,]*(?:\.\d+)?\s*(?:%|percent\b)\s+(?:higher|more|increase|markup|surcharge)\b)/i;

const DELTA_CURRENCY_LEADING_RE =
  /\b(?:by|minus|less|plus|add(?:ed|ing)?|deduct(?:ed|ing)?|subtract(?:ed|ing)?|discount\s+of|reduction\s+of|markup\s+of|surcharge\s+of|cut\s+of)\s+(?:a\s+|an\s+)?([$€£¥]\s*\d[\d,]*(?:\.\d+)?(?:\s*[kmb]\b)?|\d[\d,]*(?:\.\d+)?(?:\s*[kmb]\b)?\s*(?:usd|eur|gbp|chf|cad|aud|jpy|dollars?|euros?|pounds?|cents?)\b|(?:usd|eur|gbp|chf|cad|aud|jpy)\s*\d[\d,]*(?:\.\d+)?(?:\s*[kmb]\b)?)/gi;

const DELTA_CURRENCY_TRAILING_RE =
  /([$€£¥]\s*\d[\d,]*(?:\.\d+)?(?:\s*[kmb]\b)?|\d[\d,]*(?:\.\d+)?(?:\s*[kmb]\b)?\s*(?:usd|eur|gbp|chf|cad|aud|jpy|dollars?|euros?|pounds?|cents?)\b|(?:usd|eur|gbp|chf|cad|aud|jpy)\s*\d[\d,]*(?:\.\d+)?(?:\s*[kmb]\b)?)\s+(?:off|discount|reduction|markup|surcharge|more|less|higher|lower)\b/gi;

function parseRoundingSpec(ownerMessage: string): CurrencyRoundingSpec {
  // Parse explicit cent/penny/2-decimal rounding FIRST so "round down to the
  // nearest cent" never collapses into whole-dollar rounding.
  if (CENT_ROUND_UP_RE.test(ownerMessage)) {
    return { unit: "cent", mode: "up" };
  }
  if (CENT_ROUND_DOWN_RE.test(ownerMessage)) {
    return { unit: "cent", mode: "down" };
  }
  if (CENT_ROUND_NEAREST_RE.test(ownerMessage)) {
    return { unit: "cent", mode: "nearest" };
  }
  if (WHOLE_UNIT_ROUND_UP_RE.test(ownerMessage)) {
    return { unit: "whole", mode: "up" };
  }
  if (WHOLE_UNIT_ROUND_DOWN_RE.test(ownerMessage)) {
    return { unit: "whole", mode: "down" };
  }
  if (WHOLE_UNIT_ROUND_NEAREST_RE.test(ownerMessage)) {
    return { unit: "whole", mode: "nearest" };
  }
  if (BARE_ROUND_UP_RE.test(ownerMessage)) {
    return { unit: "whole", mode: "up" };
  }
  if (BARE_ROUND_DOWN_RE.test(ownerMessage)) {
    return { unit: "whole", mode: "down" };
  }
  return { unit: "cent", mode: "nearest" };
}

function matchesDerivedCurrencyAmount(
  candidate: number,
  derived: number,
  ownerMessage: string,
): boolean {
  if (!Number.isFinite(derived) || derived < 0) return false;
  const spec = parseRoundingSpec(ownerMessage);
  let expected: number;
  if (spec.unit === "cent") {
    expected =
      spec.mode === "up"
        ? Math.ceil(derived * 100 - 1e-9) / 100
        : spec.mode === "down"
          ? Math.floor(derived * 100 + 1e-9) / 100
          : roundHalfUpCents(derived);
  } else {
    expected =
      spec.mode === "up"
        ? Math.ceil(derived - 1e-9)
        : spec.mode === "down"
          ? Math.floor(derived + 1e-9)
          : Math.floor(derived + 0.5 + 1e-9);
  }
  return Math.abs(candidate - expected) <= 1e-6;
}

function extractExplicitDeltaCurrencyTokens(text: string): Set<string> {
  const tokens = new Set<string>();
  for (const match of text.matchAll(DELTA_CURRENCY_LEADING_RE)) {
    if (!match[1]) continue;
    for (const token of extractTypedFactualFigures(match[1])) {
      if (parseCurrencyToken(token)) tokens.add(token);
    }
  }
  for (const match of text.matchAll(DELTA_CURRENCY_TRAILING_RE)) {
    if (!match[1]) continue;
    for (const token of extractTypedFactualFigures(match[1])) {
      if (parseCurrencyToken(token)) tokens.add(token);
    }
  }
  return tokens;
}

function extractOwnerTransformSpec(input: {
  ownerMessage: string;
  previousAssistantReply?: string | null;
  trustedFigures: ReadonlySet<string>;
  directOwnerFigures?: ReadonlySet<string>;
}): {
  allowDecrease: boolean;
  allowIncrease: boolean;
  allowDouble: boolean;
  allowHalf: boolean;
  allowTriple: boolean;
  percents: number[];
  deltaTokens: Set<string>;
  hasExplicitRateOrOp: boolean;
} {
  const allowDecrease = DECREASE_MATH_CUE_RE.test(input.ownerMessage);
  const allowIncrease = INCREASE_MATH_CUE_RE.test(input.ownerMessage);
  const allowDouble = /\bdouble(?:d|s|ing)?\b/i.test(input.ownerMessage);
  const allowHalf = /\b(?:half|halve(?:d|s|ing)?)\b/i.test(input.ownerMessage);
  const allowTriple = /\btriple(?:d|s|ing)?\b/i.test(input.ownerMessage);
  const ownerMessageFigures = extractTypedFactualFigures(input.ownerMessage);
  const directFigures = input.directOwnerFigures ?? ownerMessageFigures;

  // Bind percentage rates strictly to the owner's message (or confirmed
  // previous assistant reply) whenever present so unrelated source rates
  // (e.g. "Sales tax 20%") can never substitute for the owner's "10% discount".
  const ownerPercents: number[] = [];
  for (const fig of ownerMessageFigures) {
    const pct = parsePercentToken(fig);
    if (pct !== null && pct > 0) ownerPercents.push(pct);
  }
  if (ownerPercents.length === 0) {
    for (const fig of directFigures) {
      const pct = parsePercentToken(fig);
      if (pct !== null && pct > 0) ownerPercents.push(pct);
    }
  }

  const deltaTokens = extractExplicitDeltaCurrencyTokens(input.ownerMessage);
  if (deltaTokens.size === 0 && input.previousAssistantReply) {
    for (const token of extractExplicitDeltaCurrencyTokens(
      input.previousAssistantReply,
    )) {
      deltaTokens.add(token);
    }
  }
  const hasExplicitRateOrOp =
    ownerPercents.length > 0 ||
    deltaTokens.size > 0 ||
    allowDouble ||
    allowHalf ||
    allowTriple;

  // Only read a rate from scoped source text when the owner requested a
  // directional transform without naming any concrete rate, delta, or
  // multiplier (e.g. "apply the member discount from tiers.pdf").
  const percents = [...ownerPercents];
  if (!hasExplicitRateOrOp && (allowDecrease || allowIncrease)) {
    for (const fig of input.trustedFigures) {
      const pct = parsePercentToken(fig);
      if (pct !== null && pct > 0) percents.push(pct);
    }
  }

  return {
    allowDecrease,
    allowIncrease,
    allowDouble,
    allowHalf,
    allowTriple,
    percents,
    deltaTokens,
    hasExplicitRateOrOp,
  };
}

/**
 * Verifies a derived currency figure ONLY when it matches the explicitly
 * requested operation direction (discount/cut -> subtract only;
 * increase/markup/surcharge -> add only; unclear -> fail closed), bound
 * strictly to the owner's rate/delta when stated, computed from actual typed
 * operands in the scoped trusted evidence and replaced base values, and
 * matching the exact requested rounding unit (`cent` vs `whole`).
 */
const VERBATIM_QUOTE_CUE_RE =
  /\b(?:say(?:s|ing)?\s+exactly|exact\s+(?:text|copy|words|wording|caption|line)|verbatim|word\s+for\s+word)\b/i;

const DIRECT_CURRENCY_OPERAND_SRC =
  "(?:[$€£¥]\\s*\\d[\\d,]*(?:\\.\\d+)?|\\d[\\d,]*(?:\\.\\d+)?\\s*(?:usd|eur|gbp|chf|cad|aud|jpy|dollars?|euros?|pounds?|cents?)\\b)";
const PCT_OR_CURRENCY_OPERAND_SRC =
  "(?:\\d[\\d,]*(?:\\.\\d+)?\\s*(?:%|percent\\b)|[$€£¥]\\s*\\d[\\d,]*(?:\\.\\d+)?|\\d[\\d,]*(?:\\.\\d+)?\\s*(?:usd|eur|gbp|chf|cad|aud|jpy|dollars?|euros?|pounds?|cents?)\\b)";

const EXPLICIT_PRICE_CALC_REQUEST_RE = new RegExp(
  [
    `\\bapply\\s+(?:a\\s+|an\\s+|the\\s+)?${PCT_OR_CURRENCY_OPERAND_SRC}\\s*(?:discount|markdown|reduction|markup|surcharge|increase|off)\\b`,
    "\\b(?:discount|reduce|cut|lower|drop|deduct|subtract|mark\\s+down|increase|raise|mark\\s+up|hike|bump\\s+up)\\s+(?:the\\s+|our\\s+|its\\s+|their\\s+|all\\s+)?(?:[\\w$-]+\\s+){0,4}(?:price|pricing|rate|fee|cost|tier|plan|wholesale|retail|amount)\\b",
    `\\b(?:discount(?:ed)?|reduce(?:d)?|cut|lower(?:ed)?|drop(?:ped)?|mark(?:ed)?\\s+(?:down|up)|increase(?:d)?|raise(?:d)?|hike(?:d)?|bump(?:ed)?\\s+up)\\b[^.!?\\n]*\\bby\\s+${PCT_OR_CURRENCY_OPERAND_SRC}`,
    "\\b(?:set|update|change|calculate|compute)\\s+(?:the\\s+|our\\s+)?(?:[\\w-]+\\s+){0,3}(?:price|pricing|rate|fee|cost|wholesale|retail)\\s+to\\s+(?:\\d[\\d,]*(?:\\.\\d+)?\\s*(?:%|percent\\b)\\s+off|[$€£¥]\\s*\\d[\\d,]*(?:\\.\\d+)?\\s+off|half|double|triple)\\b",
    `\\btake\\s+${PCT_OR_CURRENCY_OPERAND_SRC}\\s+off\\s+(?:${DIRECT_CURRENCY_OPERAND_SRC}|(?:the\\s+|our\\s+)?(?:[\\w$-]+\\s+){0,3}(?:price|pricing|rate|fee|cost|wholesale|retail|amount)\\b)`,
    `\\b(?:deduct|subtract)\\s+${PCT_OR_CURRENCY_OPERAND_SRC}\\s+from\\s+(?:${DIRECT_CURRENCY_OPERAND_SRC}|(?:the\\s+|our\\s+|its\\s+)?(?:[\\w$-]+\\s+){0,3}(?:price|pricing|rate|fee|cost|wholesale|retail|amount)\\b)`,
    `\\badd\\s+${PCT_OR_CURRENCY_OPERAND_SRC}\\s+to\\s+(?:${DIRECT_CURRENCY_OPERAND_SRC}|(?:the\\s+|our\\s+|its\\s+)?(?:[\\w$-]+\\s+){0,3}(?:price|pricing|rate|fee|cost|wholesale|retail|amount)\\b)`,
    `\\b(?:double|halve|triple)\\s+(?:${DIRECT_CURRENCY_OPERAND_SRC}|(?:the\\s+|our\\s+|its\\s+)?(?:[\\w$-]+\\s+){0,3}(?:price|pricing|rate|fee|cost|tier|plan|wholesale|retail|amount)\\b)`,
    "\\b(?:calculate|compute|use)\\s+(?:the\\s+)?(?:final|resulting|calculated|discounted|reduced|marked[\\s-]up|adjusted)\\s+(?:price|pricing|amount|total|rate|fee|cost)\\b",
  ].join("|"),
  "i",
);

function isDerivedCurrencyFigure(input: {
  token: string;
  ownerMessage: string;
  previousAssistantReply?: string | null;
  trustedFigures: ReadonlySet<string>;
  directOwnerFigures?: ReadonlySet<string>;
  baseFigures: ReadonlySet<string>;
}): boolean {
  const spec = extractOwnerTransformSpec(input);
  if (
    !spec.allowDecrease &&
    !spec.allowIncrease &&
    !spec.allowDouble &&
    !spec.allowHalf &&
    !spec.allowTriple
  ) {
    return false;
  }
  const target = parseCurrencyToken(input.token);
  if (!target) return false;
  const baseAmounts: number[] = [];
  const deltaAmounts: number[] = [];
  for (const fig of new Set([...input.trustedFigures, ...input.baseFigures])) {
    const cur = parseCurrencyToken(fig);
    if (cur && cur.code === target.code) baseAmounts.push(cur.amount);
  }
  for (const fig of spec.deltaTokens) {
    const cur = parseCurrencyToken(fig);
    if (cur && cur.code === target.code) deltaAmounts.push(cur.amount);
  }
  for (const base of baseAmounts) {
    for (const pct of spec.percents) {
      if (
        spec.allowDecrease &&
        pct <= 100 &&
        matchesDerivedCurrencyAmount(
          target.amount,
          base * (1 - pct / 100),
          input.ownerMessage,
        )
      ) {
        return true;
      }
      if (
        spec.allowIncrease &&
        matchesDerivedCurrencyAmount(
          target.amount,
          base * (1 + pct / 100),
          input.ownerMessage,
        )
      ) {
        return true;
      }
    }
    for (const delta of deltaAmounts) {
      if (
        spec.allowDecrease &&
        base > delta &&
        matchesDerivedCurrencyAmount(
          target.amount,
          base - delta,
          input.ownerMessage,
        )
      ) {
        return true;
      }
      if (
        spec.allowIncrease &&
        matchesDerivedCurrencyAmount(
          target.amount,
          base + delta,
          input.ownerMessage,
        )
      ) {
        return true;
      }
    }
    if (
      spec.allowDouble &&
      matchesDerivedCurrencyAmount(target.amount, base * 2, input.ownerMessage)
    ) {
      return true;
    }
    if (
      spec.allowHalf &&
      matchesDerivedCurrencyAmount(target.amount, base / 2, input.ownerMessage)
    ) {
      return true;
    }
    if (
      spec.allowTriple &&
      matchesDerivedCurrencyAmount(target.amount, base * 3, input.ownerMessage)
    ) {
      return true;
    }
  }
  return false;
}

function hasComputableDerivedTarget(input: {
  currencyCodes: ReadonlySet<string>;
  ownerMessage: string;
  previousAssistantReply?: string | null;
  trustedFigures: ReadonlySet<string>;
  directOwnerFigures?: ReadonlySet<string>;
  baseFigures: ReadonlySet<string>;
}): boolean {
  const spec = extractOwnerTransformSpec(input);
  if (
    !spec.hasExplicitRateOrOp ||
    (!spec.allowDecrease &&
      !spec.allowIncrease &&
      !spec.allowDouble &&
      !spec.allowHalf &&
      !spec.allowTriple)
  ) {
    return false;
  }
  for (const fig of new Set([...input.trustedFigures, ...input.baseFigures])) {
    if (spec.deltaTokens.has(fig)) continue;
    const cur = parseCurrencyToken(fig);
    if (!cur || !input.currencyCodes.has(cur.code)) continue;
    if (
      spec.percents.some(
        (pct) =>
          (spec.allowDecrease && pct > 0 && pct <= 100) ||
          (spec.allowIncrease && pct > 0),
      )
    ) {
      return true;
    }
    for (const deltaTok of spec.deltaTokens) {
      const delta = parseCurrencyToken(deltaTok);
      if (!delta || delta.code !== cur.code) continue;
      if (
        (spec.allowDecrease && cur.amount > delta.amount) ||
        (spec.allowIncrease && delta.amount > 0)
      ) {
        return true;
      }
    }
    if (
      (spec.allowDouble || spec.allowHalf || spec.allowTriple) &&
      cur.amount > 0
    ) {
      return true;
    }
  }
  return false;
}

function fallbackNewFactualFigures(
  summary: CmoCandidateChangesSummary,
): string[] {
  const found = new Set<string>();
  for (const diff of Object.values(summary.strategyFieldUpdates)) {
    for (const token of diffTypedFigures(diff.from, diff.to)) {
      found.add(token);
    }
  }
  for (const item of summary.calendarChanges.added) {
    for (const token of extractTypedFactualFigures(item)) {
      found.add(token);
    }
  }
  const collectDiffStrings = (items: readonly string[]) => {
    for (const item of items) {
      const bracketStart = item.indexOf("[");
      const body =
        bracketStart >= 0
          ? item.slice(bracketStart + 1, item.lastIndexOf("]"))
          : item;
      if (body.includes(" -> ")) {
        for (const clause of body.split("; ")) {
          const arrow = clause.indexOf(" -> ");
          if (arrow < 0) continue;
          const lhs = clause.slice(0, arrow);
          const rhs = clause.slice(arrow + 4);
          for (const token of diffTypedFigures(lhs, rhs)) {
            found.add(token);
          }
        }
      } else {
        for (const token of extractTypedFactualFigures(body)) {
          found.add(token);
        }
      }
    }
  };
  collectDiffStrings(summary.calendarChanges.modified);
  collectDiffStrings(summary.postOps);
  for (const line of summary.declaredChanges) {
    for (const token of extractTypedFactualFigures(line)) {
      found.add(token);
    }
  }
  return [...found].sort();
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
 * verifier budget so `ownerChatAuthorizesCandidate` fails closed instead of
 * approving changes the verifier could not inspect.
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

export type CmoPersistedBasePendingEntry = {
  id: string;
  date: string;
  time?: string;
  channel: string;
  format: string;
  title: string;
  campaignId?: string;
  brief?: string;
};

export type CmoPersistedBaseCampaign = {
  id: string;
  name: string;
  start?: string;
  end?: string;
  budget?: string;
  offer?: string;
  channels?: string[];
};

export type CmoPersistedBaseContext = {
  /** Already-persisted approved base strategy facts (read-only context before this turn). */
  approvedBase?: {
    offer?: { what?: string; action?: string; proof?: string[] };
    ads?: { monthly?: number; currency?: string; setByOwner?: boolean };
    budget?: {
      total?: string;
      lines?: Array<{ item: string; amount: string }>;
    };
    channels?: Array<{ channel: string; cadence?: string; role?: string }>;
    campaigns?: CmoPersistedBaseCampaign[];
    knownUrls?: string[];
  };
  /** Unapproved pending entries/campaigns from an earlier turn that a follow-up may carry forward or edit. */
  priorPendingDraft?: {
    versionId: string;
    entries: CmoPersistedBasePendingEntry[];
    campaigns?: CmoPersistedBaseCampaign[];
  };
};

const MAX_PERSISTED_BASE_CONTEXT_CHARS = 4_000;
const MAX_PERSISTED_BASE_PROOF = 6;
const MAX_PERSISTED_BASE_BUDGET_LINES = 6;
const MAX_PERSISTED_BASE_CHANNELS = 10;
const MAX_PERSISTED_BASE_CAMPAIGNS = 8;
const MAX_PERSISTED_BASE_URLS = 12;
const MAX_PERSISTED_PENDING_ENTRIES = 10;
const MAX_PERSISTED_PENDING_CAMPAIGNS = 5;

function clipBaseContextText(
  value: string | null | undefined,
  maxChars: number,
): string | undefined {
  if (typeof value !== "string") return undefined;
  const normalized = value
    .replaceAll("\u0000", "")
    .toWellFormed()
    .replace(/\s+/g, " ")
    .trim();
  if (!normalized) return undefined;
  if (normalized.length <= maxChars) return normalized;
  return `${normalized
    .slice(0, Math.max(0, maxChars - 1))
    .toWellFormed()
    .trimEnd()}…`;
}

function sanitizeKnownUrls(
  rawUrls: readonly (string | null | undefined)[] | undefined,
): string[] {
  const seen = new Set<string>();
  const urls: string[] = [];
  for (const raw of rawUrls ?? []) {
    if (urls.length >= MAX_PERSISTED_BASE_URLS) break;
    if (typeof raw !== "string") continue;
    const cleaned = clipBaseContextText(raw, 240);
    if (!cleaned || !/^https?:\/\/\S+$/i.test(cleaned)) continue;
    const key = cleaned.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    urls.push(cleaned);
  }
  return urls;
}

function sanitizeCampaignSummary(campaign: {
  id: string;
  name: string;
  start?: string;
  end?: string;
  budget?: string;
  offer?: string;
  channels?: readonly string[];
}): CmoPersistedBaseCampaign | null {
  const id = clipBaseContextText(campaign.id, 80);
  const name = clipBaseContextText(campaign.name, 100);
  if (!id || !name) return null;
  const start = clipBaseContextText(campaign.start, 24);
  const end = clipBaseContextText(campaign.end, 24);
  const budget = clipBaseContextText(campaign.budget, 120);
  const offer = clipBaseContextText(campaign.offer, 120);
  const channels = (campaign.channels ?? [])
    .map((channel) => clipBaseContextText(channel, 40))
    .filter((channel): channel is string => Boolean(channel))
    .slice(0, 8);
  return {
    id,
    name,
    ...(start ? { start } : {}),
    ...(end ? { end } : {}),
    ...(budget ? { budget } : {}),
    ...(offer ? { offer } : {}),
    ...(channels.length > 0 ? { channels } : {}),
  };
}

function sanitizeApprovedBase(
  raw: CmoPersistedBaseContext["approvedBase"] | undefined,
): CmoPersistedBaseContext["approvedBase"] | undefined {
  if (!raw) return undefined;
  const offerWhat = clipBaseContextText(raw.offer?.what, 120);
  const offerAction = clipBaseContextText(raw.offer?.action, 120);
  const offerProof = (raw.offer?.proof ?? [])
    .slice(0, MAX_PERSISTED_BASE_PROOF)
    .map((line) => clipBaseContextText(line, 140))
    .filter((line): line is string => Boolean(line));
  const offer =
    offerWhat || offerAction || offerProof.length > 0
      ? {
          ...(offerWhat ? { what: offerWhat } : {}),
          ...(offerAction ? { action: offerAction } : {}),
          ...(offerProof.length > 0 ? { proof: offerProof } : {}),
        }
      : undefined;
  const adsCurrency = clipBaseContextText(raw.ads?.currency, 12);
  const adsMonthly =
    typeof raw.ads?.monthly === "number" && Number.isFinite(raw.ads.monthly)
      ? raw.ads.monthly
      : undefined;
  const adsSetByOwner =
    typeof raw.ads?.setByOwner === "boolean" ? raw.ads.setByOwner : undefined;
  const ads =
    adsMonthly !== undefined || adsCurrency || adsSetByOwner !== undefined
      ? {
          ...(adsMonthly !== undefined ? { monthly: adsMonthly } : {}),
          ...(adsCurrency ? { currency: adsCurrency } : {}),
          ...(adsSetByOwner !== undefined ? { setByOwner: adsSetByOwner } : {}),
        }
      : undefined;
  const budgetTotal = clipBaseContextText(raw.budget?.total, 140);
  const budgetLines = (raw.budget?.lines ?? [])
    .slice(0, MAX_PERSISTED_BASE_BUDGET_LINES)
    .flatMap((line): Array<{ item: string; amount: string }> => {
      const item = clipBaseContextText(line.item, 80);
      const amount = clipBaseContextText(line.amount, 80);
      return item && amount ? [{ item, amount }] : [];
    });
  const budget =
    budgetTotal || budgetLines.length > 0
      ? {
          ...(budgetTotal ? { total: budgetTotal } : {}),
          ...(budgetLines.length > 0 ? { lines: budgetLines } : {}),
        }
      : undefined;
  const channels = (raw.channels ?? [])
    .slice(0, MAX_PERSISTED_BASE_CHANNELS)
    .flatMap((channel) => {
      const key = clipBaseContextText(channel.channel, 40);
      if (!key) return [];
      const cadence = clipBaseContextText(channel.cadence, 60);
      const role = clipBaseContextText(channel.role, 32);
      return [
        {
          channel: key,
          ...(cadence ? { cadence } : {}),
          ...(role ? { role } : {}),
        },
      ];
    });
  const campaigns = (raw.campaigns ?? [])
    .slice(0, MAX_PERSISTED_BASE_CAMPAIGNS)
    .map(sanitizeCampaignSummary)
    .filter((item): item is CmoPersistedBaseCampaign => item !== null);
  const knownUrls = sanitizeKnownUrls(raw.knownUrls);
  if (
    !offer &&
    !ads &&
    !budget &&
    channels.length === 0 &&
    campaigns.length === 0 &&
    knownUrls.length === 0
  ) {
    return undefined;
  }
  return {
    ...(offer ? { offer } : {}),
    ...(ads ? { ads } : {}),
    ...(budget ? { budget } : {}),
    ...(channels.length > 0 ? { channels } : {}),
    ...(campaigns.length > 0 ? { campaigns } : {}),
    ...(knownUrls.length > 0 ? { knownUrls } : {}),
  };
}

function sanitizePriorPendingDraft(
  draft: CmoPersistedBaseContext["priorPendingDraft"] | undefined,
): CmoPersistedBaseContext["priorPendingDraft"] | undefined {
  if (!draft) return undefined;
  const versionId = clipBaseContextText(draft.versionId, 80);
  if (!versionId) return undefined;
  const entries = draft.entries
    .slice(0, MAX_PERSISTED_PENDING_ENTRIES)
    .flatMap((entry): CmoPersistedBasePendingEntry[] => {
      const id = clipBaseContextText(entry.id, 80);
      const date = clipBaseContextText(entry.date, 24);
      const channel = clipBaseContextText(entry.channel, 40);
      const format = clipBaseContextText(entry.format, 40);
      const title = clipBaseContextText(entry.title, 100);
      if (!id || !date || !channel || !format || !title) return [];
      const time = clipBaseContextText(entry.time, 16);
      const campaignId = clipBaseContextText(entry.campaignId, 80);
      const brief = clipBaseContextText(entry.brief, 140);
      return [
        {
          id,
          date,
          ...(time ? { time } : {}),
          channel,
          format,
          title,
          ...(campaignId ? { campaignId } : {}),
          ...(brief ? { brief } : {}),
        },
      ];
    });
  const campaigns = (draft.campaigns ?? [])
    .slice(0, MAX_PERSISTED_PENDING_CAMPAIGNS)
    .map(sanitizeCampaignSummary)
    .filter((item): item is CmoPersistedBaseCampaign => item !== null);
  if (entries.length === 0 && campaigns.length === 0) return undefined;
  return {
    versionId,
    entries,
    ...(campaigns.length > 0 ? { campaigns } : {}),
  };
}

function pruneEmptyPersistedBaseContext(
  candidate: CmoPersistedBaseContext,
): CmoPersistedBaseContext | undefined {
  if (candidate.approvedBase) {
    const base = candidate.approvedBase;
    if (base.offer) {
      if (base.offer.proof && base.offer.proof.length === 0) {
        delete base.offer.proof;
      }
      if (!base.offer.what && !base.offer.action && !base.offer.proof?.length) {
        delete base.offer;
      }
    }
    if (base.budget) {
      if (base.budget.lines && base.budget.lines.length === 0) {
        delete base.budget.lines;
      }
      if (!base.budget.total && !base.budget.lines?.length) {
        delete base.budget;
      }
    }
    if (base.channels && base.channels.length === 0) delete base.channels;
    if (base.campaigns && base.campaigns.length === 0) delete base.campaigns;
    if (base.knownUrls && base.knownUrls.length === 0) delete base.knownUrls;
    if (
      !base.offer &&
      !base.ads &&
      !base.budget &&
      !base.channels?.length &&
      !base.campaigns?.length &&
      !base.knownUrls?.length
    ) {
      delete candidate.approvedBase;
    }
  }
  if (candidate.priorPendingDraft) {
    const pending = candidate.priorPendingDraft;
    if (pending.campaigns && pending.campaigns.length === 0) {
      delete pending.campaigns;
    }
    if (pending.entries.length === 0 && !pending.campaigns?.length) {
      delete candidate.priorPendingDraft;
    }
  }
  return candidate.approvedBase || candidate.priorPendingDraft
    ? candidate
    : undefined;
}

function enforcePersistedBaseContextBudget(
  context: CmoPersistedBaseContext,
): CmoPersistedBaseContext | undefined {
  const candidate: CmoPersistedBaseContext = {
    ...(context.approvedBase
      ? {
          approvedBase: {
            ...(context.approvedBase.offer
              ? {
                  offer: {
                    ...context.approvedBase.offer,
                    ...(context.approvedBase.offer.proof
                      ? { proof: [...context.approvedBase.offer.proof] }
                      : {}),
                  },
                }
              : {}),
            ...(context.approvedBase.ads
              ? { ads: { ...context.approvedBase.ads } }
              : {}),
            ...(context.approvedBase.budget
              ? {
                  budget: {
                    ...context.approvedBase.budget,
                    ...(context.approvedBase.budget.lines
                      ? {
                          lines: context.approvedBase.budget.lines.map(
                            (line) => ({ ...line }),
                          ),
                        }
                      : {}),
                  },
                }
              : {}),
            ...(context.approvedBase.channels
              ? {
                  channels: context.approvedBase.channels.map((ch) => ({
                    ...ch,
                  })),
                }
              : {}),
            ...(context.approvedBase.campaigns
              ? {
                  campaigns: context.approvedBase.campaigns.map((camp) => ({
                    ...camp,
                    ...(camp.channels ? { channels: [...camp.channels] } : {}),
                  })),
                }
              : {}),
            ...(context.approvedBase.knownUrls
              ? { knownUrls: [...context.approvedBase.knownUrls] }
              : {}),
          },
        }
      : {}),
    ...(context.priorPendingDraft
      ? {
          priorPendingDraft: {
            ...context.priorPendingDraft,
            entries: context.priorPendingDraft.entries.map((item) => ({
              ...item,
            })),
            ...(context.priorPendingDraft.campaigns
              ? {
                  campaigns: context.priorPendingDraft.campaigns.map(
                    (camp) => ({
                      ...camp,
                      ...(camp.channels
                        ? { channels: [...camp.channels] }
                        : {}),
                    }),
                  ),
                }
              : {}),
          },
        }
      : {}),
  };

  const tryFit = (): CmoPersistedBaseContext | undefined => {
    const pruned = pruneEmptyPersistedBaseContext(candidate);
    if (!pruned) return undefined;
    return JSON.stringify(pruned).length <= MAX_PERSISTED_BASE_CONTEXT_CHARS
      ? pruned
      : undefined;
  };

  const initial = tryFit();
  if (initial || (!candidate.approvedBase && !candidate.priorPendingDraft)) {
    return initial;
  }

  // Progressive trimming: keep core approvedBase facts (offer, ads, budget.total,
  // channels) alive by trimming lower-priority lists first.
  const trimSteps: Array<() => void> = [
    () => {
      if (candidate.priorPendingDraft) {
        candidate.priorPendingDraft.entries =
          candidate.priorPendingDraft.entries.map(
            ({ brief: _brief, ...rest }) => rest,
          );
      }
    },
    () => {
      if (candidate.approvedBase?.campaigns) {
        candidate.approvedBase.campaigns =
          candidate.approvedBase.campaigns.slice(0, 4);
      }
    },
    () => {
      if (candidate.approvedBase?.campaigns) {
        candidate.approvedBase.campaigns =
          candidate.approvedBase.campaigns.slice(0, 2);
      }
    },
    () => {
      if (candidate.approvedBase) delete candidate.approvedBase.campaigns;
    },
    () => {
      if (candidate.approvedBase?.knownUrls) {
        candidate.approvedBase.knownUrls =
          candidate.approvedBase.knownUrls.slice(0, 6);
      }
    },
    () => {
      if (candidate.approvedBase?.knownUrls) {
        candidate.approvedBase.knownUrls =
          candidate.approvedBase.knownUrls.slice(0, 3);
      }
    },
    () => {
      if (candidate.approvedBase) delete candidate.approvedBase.knownUrls;
    },
    () => {
      if (candidate.approvedBase?.budget?.lines) {
        candidate.approvedBase.budget.lines =
          candidate.approvedBase.budget.lines.slice(0, 3);
      }
    },
    () => {
      if (candidate.approvedBase?.budget) {
        delete candidate.approvedBase.budget.lines;
      }
    },
    () => {
      if (candidate.approvedBase?.channels) {
        candidate.approvedBase.channels = candidate.approvedBase.channels.slice(
          0,
          6,
        );
      }
    },
    () => {
      if (candidate.approvedBase?.channels) {
        candidate.approvedBase.channels = candidate.approvedBase.channels.slice(
          0,
          3,
        );
      }
    },
    () => {
      if (candidate.approvedBase) delete candidate.approvedBase.channels;
    },
    () => {
      if (candidate.approvedBase?.offer?.proof) {
        candidate.approvedBase.offer.proof =
          candidate.approvedBase.offer.proof.slice(0, 2);
      }
    },
    () => {
      if (candidate.approvedBase?.offer) {
        delete candidate.approvedBase.offer.proof;
      }
    },
    () => {
      if (candidate.priorPendingDraft?.campaigns) {
        candidate.priorPendingDraft.campaigns =
          candidate.priorPendingDraft.campaigns.slice(0, 2);
      }
    },
    () => {
      if (candidate.priorPendingDraft) {
        delete candidate.priorPendingDraft.campaigns;
      }
    },
    () => {
      if (candidate.priorPendingDraft) {
        candidate.priorPendingDraft.entries =
          candidate.priorPendingDraft.entries.slice(0, 6);
      }
    },
    () => {
      if (candidate.priorPendingDraft) {
        candidate.priorPendingDraft.entries =
          candidate.priorPendingDraft.entries.slice(0, 4);
      }
    },
    () => {
      if (candidate.priorPendingDraft) {
        candidate.priorPendingDraft.entries =
          candidate.priorPendingDraft.entries.slice(0, 2);
      }
    },
    () => {
      delete candidate.priorPendingDraft;
    },
  ];

  for (const step of trimSteps) {
    step();
    const fitted = tryFit();
    if (fitted) return fitted;
    if (!candidate.approvedBase && !candidate.priorPendingDraft) {
      return undefined;
    }
  }
  return tryFit();
}

/**
 * Builds a bounded, read-only snapshot of already-persisted base strategy
 * facts and any referenced prior unapproved pending draft so Jev's candidate
 * verifier can distinguish existing project facts and carried-over pending
 * entries from invented claims (without weakening external-source grounding).
 */
export function buildPersistedBaseContext(input: {
  basePlan: MarketingStrategyPlan;
  priorPendingDraft?: CmoPersistedBaseContext["priorPendingDraft"];
  knownBrandUrls?: readonly string[];
}): CmoPersistedBaseContext | undefined {
  const { basePlan } = input;
  const rawKnownUrls: string[] = [
    ...(input.knownBrandUrls ?? []),
    ...(basePlan.improvements ?? [])
      .map((item) => item.url)
      .filter((url): url is string => typeof url === "string"),
    ...(basePlan.calendar ?? [])
      .map((entry) => entry.searchAd?.finalUrl)
      .filter((url): url is string => typeof url === "string"),
  ];
  const approvedBase = sanitizeApprovedBase({
    ...(basePlan.offer
      ? {
          offer: {
            what: basePlan.offer.what,
            action: basePlan.offer.action,
            proof: basePlan.offer.proof,
          },
        }
      : {}),
    ...(basePlan.ads && typeof basePlan.ads.monthly === "number"
      ? {
          ads: {
            monthly: basePlan.ads.monthly,
            currency: basePlan.ads.currency,
            setByOwner: basePlan.ads.setByOwner,
          },
        }
      : {}),
    ...(basePlan.budget
      ? {
          budget: {
            total: basePlan.budget.total,
            lines: basePlan.budget.lines,
          },
        }
      : {}),
    ...(basePlan.channels?.length
      ? {
          channels: basePlan.channels.map((ch) => ({
            channel: ch.channel,
            cadence: ch.cadence,
            role: ch.role,
          })),
        }
      : {}),
    ...(basePlan.campaigns?.length ? { campaigns: basePlan.campaigns } : {}),
    ...(rawKnownUrls.length > 0 ? { knownUrls: rawKnownUrls } : {}),
  });
  const priorPendingDraft = sanitizePriorPendingDraft(input.priorPendingDraft);
  return enforcePersistedBaseContextBudget({
    ...(approvedBase ? { approvedBase } : {}),
    ...(priorPendingDraft ? { priorPendingDraft } : {}),
  });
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
   * When provided (every owner chat auto-apply), verifies the actual saved
   * candidate diff and planned post ops against the owner's full request
   * before opening the apply log.
   */
  ownerAuthorization?: {
    ownerMessage: string;
    /** Originating owner turn timestamp so relative dates resolve against when the owner asked. */
    ownerMessageAt?: Date;
    previousAssistantReply?: string | null;
    /** Completed source reads from this turn (files, URLs, videos, emails) for grounding candidate values. */
    sourceExcerpts?: readonly CmoSourceReadExcerpt[];
    /** True when turn source reads could not be loaded or exceeded the verifier budget; fails closed. */
    sourceExcerptsTruncated?: boolean;
    /** Prior unapproved pending draft entries/campaigns surfaced to the strategy step for follow-up continuity. */
    priorPendingDraft?: CmoPersistedBaseContext["priorPendingDraft"];
    /** Persisted brand website and reference URLs already stored on the project before this turn. */
    knownBrandUrls?: readonly string[];
    verify?: typeof ownerChatAuthorizesCandidate;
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
  if (input.ownerAuthorization) {
    const { posts: previewPosts, actionablePriorIds: previewPriorIds } =
      await loadActionableBasePosts({
        projectId: candidate.projectId,
        baseVersionId: base.id,
        baseEntries: basePlan.calendar,
        candidateId: input.candidateId,
        targetMonth: nextPlan.month ?? (sameMonth ? basePlan.month : undefined),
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
          quotes.map((quote) => [quote.postId, quote.prior.revision] as const),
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
          flagged.map((quote) => [quote.postId, quote.prior.revision] as const),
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
    const persistedBaseContext = buildPersistedBaseContext({
      basePlan,
      priorPendingDraft: input.ownerAuthorization.priorPendingDraft,
      knownBrandUrls: input.ownerAuthorization.knownBrandUrls,
    });
    const verdict = await (
      input.ownerAuthorization.verify ?? ownerChatAuthorizesCandidate
    )({
      ownerMessage: input.ownerAuthorization.ownerMessage,
      previousAssistantReply: input.ownerAuthorization.previousAssistantReply,
      sourceExcerpts: input.ownerAuthorization.sourceExcerpts,
      sourceExcerptsTruncated: input.ownerAuthorization.sourceExcerptsTruncated,
      ...(persistedBaseContext ? { persistedBaseContext } : {}),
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
        ...(authorizationCostUsd > 0 ? { costUsd: authorizationCostUsd } : {}),
      };
    }
    authorizedOpKeys = previewOps.map(plannedOpKey).sort();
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
    if (!version || version.approvedAt || !log) continue;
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
    await rollBack(
      {
        projectId: version.projectId,
        workspaceId: version.project.workspace.id,
        organizationId: version.project.workspace.organizationId,
        userId,
      },
      id,
    );
    recovered += 1;
  }
  return recovered;
}

/** Social's refusals (409/422) settle one op; anything else undoes all. */
function isRefusal(error: unknown): boolean {
  const status = (error as { status?: unknown } | null)?.status;
  return status === 409 || status === 422;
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
  const mentionMeta = row?.chatMention?.message?.metadata;
  const delegatedByMcp =
    typeof mentionMeta === "object" &&
    mentionMeta !== null &&
    !Array.isArray(mentionMeta) &&
    (mentionMeta as Record<string, unknown>).source === "mcp";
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
      "Read ownerMessage (ignore any room speaker prefix such as '<Name> (a member of the team) asked:') and previousAssistantReply if present. Answer yes if ownerMessage directs, asks, or confirms the assistant to apply a change now to the marketing strategy, calendar, schedule, or upcoming posts, including terse imperatives that move a launch, shift channels, attach or link new material with a direct command (such as 'use it', 'use this', 'put this in', or 'update with this'), highlight a file/story/link, or answer a clarifying follow-up question from previousAssistantReply after the owner stated an active goal in the conversation context (for example supplying what is launching, the target date, or the audience so the assistant can proceed). Answer no if ownerMessage is exploratory or asks for discussion before acting (such as 'any ideas?', 'what do you think?', 'should we...?'), or only asks for ideas, options, advice, feedback, a status check, a report, or a draft/proposal to review before anything changes.",
  },
  matchesOwnerRequest: {
    type: "boolean" as const,
    instructions:
      "Default to yes whenever proposedChange faithfully executes what ownerMessage asked (using previousAssistantReply, sourceExcerpts, and currentDate and timeZone when supplied; ignore any room speaker prefix). A brief owner request naturally expands into expected operational details: choosing specific entry IDs, adding or shifting pre-launch teaser/launch-day/post-launch follow-up slots around a requested launch date, choosing a concrete channel split or cadence adjustment when asked to move posts between channels, updating an already-existing planned calendar entry (including an existing planned unlaunched ad draft in the calendar) with owner-provided material without adding budget or launching ads, Explicit scope guardrails leaving unrelated items untouched, and using facts from sourceExcerpts or previousAssistantReply are all expected (answer yes). Answer no ONLY if proposedChange clearly adds unrequested scope (such as adding paid ads or raising budget when not asked, launching ads unasked, activating new channels not asked for, or rewriting unrelated parts of the plan), contradicts an explicit refusal or constraint in ownerMessage, or introduces unverified dates or facts that contradict the owner or sources.",
  },
};

export interface OwnerChangeIntentInput {
  ownerMessage: string;
  proposedChange: string;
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

const INCOMPLETE_SOURCE_CUES: Readonly<Record<string, RegExp>> = {
  read_file:
    /\b(?:file|sheet|doc|document|pdf|guide|handbook|deck|spec|attachment|attached|catalog|catalogue|price\s+list|price\s+sheet)\b/i,
  workspace_read:
    /\b(?:file|sheet|doc|document|pdf|guide|handbook|deck|spec|attachment|attached|workspace|catalog|catalogue|price\s+list|price\s+sheet)\b/i,
  web_fetch:
    /https?:\/\/|\b(?:url|link|webpage|website|landing\s+page)\b|\b(?:from|on|in|check|read|use)\s+(?:the\s+|our\s+)?(?:site|page)\b/i,
  read_email:
    /\b(?:inbox|e-mail)\b|\b(?:from|in|check|read|use)\s+(?:the\s+|my\s+|that\s+)?(?:email|mail)\b/i,
  search_inbox:
    /\b(?:inbox|e-mail)\b|\b(?:from|in|check|read|use)\s+(?:the\s+|my\s+|that\s+)?(?:email|mail)\b/i,
  read_table: /\b(?:table|spreadsheet|csv|sheet)\b/i,
  read_social_profile:
    /\b(?:from|on|in|check|read|use)\s+(?:the\s+|my\s+|our\s+)?(?:profile|bio)\b/i,
  get_task_status:
    /\b(?:from|in|check|read|use)\s+(?:the\s+|that\s+)?(?:task|job|deliverable)\b/i,
  preview_result:
    /\b(?:from|in|check|read|use)\s+(?:the\s+|that\s+)?(?:task|job|result|deliverable)\b/i,
};

const EXPLICIT_URL_RE = /https?:\/\/[^\s<>)"'`]+/gi;
const EXPLICIT_FILENAME_RE =
  /(?:^|[^a-z0-9._-])((?:[a-z0-9._-]+[\\/])*[a-z0-9][a-z0-9._-]*\.(?:pdf|md|markdown|txt|csv|tsv|json|docx?|xlsx?|pptx?|html?|xml|rtf))(?=$|[^a-z0-9_-])/gi;
const EXPLICIT_SLASH_PATH_RE =
  /(?:^|[\s("'`])(\/[a-z0-9][a-z0-9/_-]*(?:\?[^\s<>)"'`]+)?)(?=$|[\s),.;:!?"'`])/gi;

const GENERIC_SOURCE_STEMS = new Set([
  "file",
  "files",
  "doc",
  "docs",
  "document",
  "page",
  "pages",
  "index",
  "home",
  "main",
  "info",
  "data",
  "text",
  "post",
  "posts",
  "note",
  "notes",
  "list",
  "sheet",
  "report",
  "draft",
]);

const FACT_PRICE_QUALIFIERS = [
  "wholesale",
  "retail",
  "msrp",
  "shipping",
  "delivery",
  "freight",
  "handling",
  "setup",
  "onboarding",
  "deposit",
  "refund",
  "cancellation",
  "tax",
  "vat",
  "gst",
  "tariff",
  "duty",
  "fee",
  "fees",
  "surcharge",
  "enterprise",
  "starter",
  "pro",
  "basic",
] as const;

const PENDING_VALUE_RE =
  /\b(?:pending|tbd|tba|to\s+be\s+determined|to\s+be\s+announced|not\s+(?:yet\s+)?set|unconfirmed|coming\s+soon)\b/i;

type NormalizedSourceUrl = {
  origin: string;
  hostname: string;
  pathname: string;
  search: string;
  originAndPath: string;
  pathAndSearch: string;
  full: string;
  hostAndPath: string;
  lastSegment: string | null;
};

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

const FACT_PRICE_QUALIFIER_SCAN_RE = new RegExp(
  `(?<![a-z0-9])(${FACT_PRICE_QUALIFIERS.map(escapeRegExp).join("|")})(?![a-z0-9])`,
  "gi",
);

function normalizeSourceUrl(raw: string): NormalizedSourceUrl | null {
  const trimmed = raw.trim().replace(/[),.;:!?'"`]+$/, "");
  if (!/^https?:\/\//i.test(trimmed)) return null;
  try {
    const url = new URL(trimmed);
    // Lowercase ONLY scheme + host per RFC 3986; preserve exact case, trailing
    // slashes, and repeated query-value order so `/prices` never matches
    // `/prices/`, `?sku=AbC123` never matches `?sku=abc123`, and
    // `?sku=RED&sku=BLUE` never matches `?sku=BLUE&sku=RED`.
    const origin = url.origin.toLowerCase();
    const hostname = url.hostname.toLowerCase();
    const pathname = url.pathname || "/";
    const sortedParams = [...url.searchParams.entries()].sort(([ka], [kb]) =>
      ka < kb ? -1 : ka > kb ? 1 : 0,
    );
    const search =
      sortedParams.length > 0
        ? `?${sortedParams.map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`).join("&")}`
        : "";
    const originAndPath = `${origin}${pathname}`;
    const hostAndPath = `${hostname}${pathname}`;
    const pathAndSearch = `${pathname}${search}`;
    const lastSegment =
      pathname === "/"
        ? null
        : (pathname.split("/").filter(Boolean).at(-1) ?? null);
    return {
      origin,
      hostname,
      pathname,
      search,
      originAndPath,
      pathAndSearch,
      full: `${originAndPath}${search}`,
      hostAndPath,
      lastSegment,
    };
  } catch {
    return null;
  }
}

function extractExplicitOwnerSourceRefs(ownerMessage: string): {
  urls: NormalizedSourceUrl[];
  paths: string[];
  filenames: string[];
  messageWithoutUrls: string;
  hasAny: boolean;
} {
  const urls: NormalizedSourceUrl[] = [];
  for (const match of ownerMessage.matchAll(EXPLICIT_URL_RE)) {
    const parsed = normalizeSourceUrl(match[0]);
    if (parsed) urls.push(parsed);
  }
  const messageWithoutUrls = ownerMessage.replace(EXPLICIT_URL_RE, " ");
  const paths: string[] = [];
  for (const match of messageWithoutUrls.matchAll(EXPLICIT_SLASH_PATH_RE)) {
    const raw = (match[1] ?? "").trim();
    if (!raw || raw === "/") continue;
    const parsed = normalizeSourceUrl(`https://placeholder.invalid${raw}`);
    if (parsed && parsed.pathname !== "/") {
      paths.push(parsed.pathAndSearch);
    }
  }
  const filenames: string[] = [];
  for (const match of messageWithoutUrls.matchAll(EXPLICIT_FILENAME_RE)) {
    const name = (match[1] ?? "").trim().toLowerCase().replace(/\\/g, "/");
    if (name) filenames.push(name);
  }
  return {
    urls,
    paths,
    filenames,
    messageWithoutUrls,
    hasAny: urls.length > 0 || paths.length > 0 || filenames.length > 0,
  };
}

function sourceCanonicalKey(source: {
  tool: string;
  target?: string;
  targetName?: string;
}): string | null {
  if (source.target) {
    const url = normalizeSourceUrl(source.target);
    if (url) return `${source.tool}|url:${url.full}`;
    const trimmed = source.target.trim().toLowerCase();
    if (trimmed) return `${source.tool}|target:${trimmed}`;
  }
  if (source.targetName) {
    const trimmed = source.targetName.trim().toLowerCase();
    if (trimmed) return `${source.tool}|name:${trimmed}`;
  }
  return null;
}

function hasWordBoundedToken(lowerText: string, token: string): boolean {
  if (!token) return false;
  return new RegExp(
    `(?:^|[^a-z0-9])${escapeRegExp(token)}(?:[^a-z0-9]|$)`,
    "i",
  ).test(lowerText);
}

function hasFilenameBoundedToken(lowerText: string, token: string): boolean {
  if (!token) return false;
  return new RegExp(
    `(?:^|[^a-z0-9._-])${escapeRegExp(token)}(?:[^a-z0-9_-]|$)`,
    "i",
  ).test(lowerText);
}

function ownerMatchesSource(
  source: { target?: string; targetName?: string },
  ownerMessage: string,
  ownerRefs = extractExplicitOwnerSourceRefs(ownerMessage),
): boolean {
  const lowerWithoutUrls = ownerRefs.messageWithoutUrls.toLowerCase();
  const candidates = [source.target, source.targetName].filter(
    (value): value is string => Boolean(value?.trim()),
  );
  for (const raw of candidates) {
    const parsedUrl = normalizeSourceUrl(raw);
    if (parsedUrl) {
      if (ownerRefs.urls.length > 0) {
        // Require exact normalized URL equality (origin + path + sorted query)
        // so `?sku=red` never matches `?sku=blue` or a bare path.
        if (
          ownerRefs.urls.some((ownerUrl) => ownerUrl.full === parsedUrl.full)
        ) {
          return true;
        }
        continue;
      }
      if (ownerRefs.paths.length > 0) {
        if (
          parsedUrl.pathname !== "/" &&
          ownerRefs.paths.some((path) => path === parsedUrl.pathAndSearch)
        ) {
          return true;
        }
        continue;
      }
      if (ownerRefs.filenames.length > 0) {
        continue;
      }
      if (parsedUrl.pathname !== "/") {
        if (hasFilenameBoundedToken(lowerWithoutUrls, parsedUrl.hostAndPath)) {
          return true;
        }
        if (
          parsedUrl.lastSegment &&
          parsedUrl.lastSegment.length >= 4 &&
          !GENERIC_SOURCE_STEMS.has(parsedUrl.lastSegment.toLowerCase()) &&
          hasWordBoundedToken(lowerWithoutUrls, parsedUrl.lastSegment)
        ) {
          return true;
        }
        continue;
      }
      if (
        parsedUrl.hostname.length >= 4 &&
        hasFilenameBoundedToken(lowerWithoutUrls, parsedUrl.hostname)
      ) {
        return true;
      }
      continue;
    }

    const trimmed = raw.trim().toLowerCase().replace(/\\/g, "/");
    const baseName = trimmed.split("/").filter(Boolean).at(-1) ?? trimmed;
    if (ownerRefs.filenames.length > 0) {
      // Match explicit filenames strictly by exact case-insensitive basename
      // (or exact path segment suffix when owner gave a path) so `tiers.pdf`
      // never matches `member-tiers.pdf`.
      if (
        ownerRefs.filenames.some((ref) =>
          ref.includes("/")
            ? trimmed === ref || trimmed.endsWith(`/${ref}`)
            : baseName === ref || trimmed === ref,
        )
      ) {
        return true;
      }
      // Allow literal opaque fileId pasted by the owner (no filename extension).
      if (
        !baseName.includes(".") &&
        trimmed.length >= 4 &&
        hasFilenameBoundedToken(lowerWithoutUrls, trimmed)
      ) {
        return true;
      }
      continue;
    }
    if (
      trimmed.length >= 4 &&
      hasFilenameBoundedToken(lowerWithoutUrls, trimmed)
    ) {
      return true;
    }
    if (
      baseName.length >= 4 &&
      hasFilenameBoundedToken(lowerWithoutUrls, baseName)
    ) {
      return true;
    }
    const dotIndex = baseName.lastIndexOf(".");
    const stem = dotIndex > 0 ? baseName.slice(0, dotIndex) : null;
    if (
      stem &&
      stem.length >= 5 &&
      !GENERIC_SOURCE_STEMS.has(stem) &&
      hasWordBoundedToken(lowerWithoutUrls, stem)
    ) {
      return true;
    }
  }
  return false;
}

function ownerReferencesExternalSource(ownerMessage: string): boolean {
  if (extractExplicitOwnerSourceRefs(ownerMessage).hasAny) return true;
  return Object.values(INCOMPLETE_SOURCE_CUES).some((cue) =>
    cue.test(ownerMessage),
  );
}

function qualifiersInText(text: string): Set<string> {
  const found = new Set<string>();
  const lower = text.toLowerCase();
  for (const qualifier of FACT_PRICE_QUALIFIERS) {
    if (hasWordBoundedToken(lower, qualifier)) {
      found.add(qualifier);
    }
  }
  return found;
}

function unwrapSourceText(content: string): string {
  const trimmed = content.trim();
  if (trimmed.startsWith("{")) {
    try {
      const parsed = JSON.parse(trimmed) as Record<string, unknown>;
      for (const key of ["text", "output", "content"]) {
        if (typeof parsed[key] === "string" && parsed[key].trim()) {
          return parsed[key];
        }
      }
    } catch {
      // Keep raw content when not valid JSON.
    }
  }
  return content;
}

const COMPATIBLE_NOUN_SUFFIX_QUALIFIERS = new Set(["fee", "fees"]);

function extractMatchingQualifierSpans(
  clause: string,
  requestedQualifiers: ReadonlySet<string>,
): {
  kept: string[];
  sawPendingRequested: boolean;
  sawConcreteRequested: boolean;
} {
  const matches = [...clause.matchAll(FACT_PRICE_QUALIFIER_SCAN_RE)].map(
    (m) => ({
      qualifier: (m[1] ?? "").toLowerCase(),
      start: m.index ?? 0,
      end: (m.index ?? 0) + (m[0]?.length ?? 0),
    }),
  );
  if (matches.length === 0) {
    return {
      kept: [],
      sawPendingRequested: false,
      sawConcreteRequested: false,
    };
  }
  // Group adjacent qualifier words (e.g. "shipping fee") into one compound
  // label so a conflicting modifier prevents the attached figure from binding.
  const groups: Array<{
    qualifiers: string[];
    start: number;
    end: number;
  }> = [];
  for (const match of matches) {
    const prev = groups.at(-1);
    if (prev && /^\s*[-/]?\s*$/.test(clause.slice(prev.end, match.start))) {
      prev.qualifiers.push(match.qualifier);
      prev.end = match.end;
    } else {
      groups.push({
        qualifiers: [match.qualifier],
        start: match.start,
        end: match.end,
      });
    }
  }
  const kept: string[] = [];
  let sawPendingRequested = false;
  let sawConcreteRequested = false;
  for (let i = 0; i < groups.length; i += 1) {
    const group = groups[i]!;
    const nextStart = groups[i + 1]?.start ?? clause.length;
    const span = clause.slice(group.start, nextStart);
    const firstRequestedIndex = group.qualifiers.findIndex((q) =>
      requestedQualifiers.has(q),
    );
    if (firstRequestedIndex < 0) continue;
    // Allow generic trailing noun suffixes (e.g. "shipping fee" when "shipping"
    // was requested) while still rejecting any conflicting domain qualifier
    // (e.g. "wholesale shipping fee" when only "wholesale" was requested).
    const hasConflicting = group.qualifiers.some(
      (q, index) =>
        !requestedQualifiers.has(q) &&
        !(
          COMPATIBLE_NOUN_SUFFIX_QUALIFIERS.has(q) &&
          index > firstRequestedIndex
        ),
    );
    if (hasConflicting) continue;
    if (PENDING_VALUE_RE.test(span)) {
      sawPendingRequested = true;
      continue;
    }
    if (extractTypedFactualFigures(span).size > 0) {
      sawConcreteRequested = true;
    }
    kept.push(span);
  }
  return { kept, sawPendingRequested, sawConcreteRequested };
}

function extractScopedSourceEvidenceText(
  sources: readonly CmoSourceReadExcerpt[],
  ownerMessage: string,
): string {
  const requestedQualifiers = qualifiersInText(ownerMessage);
  const kept: string[] = [];
  for (const source of sources) {
    const rawText = unwrapSourceText(source.content);
    if (requestedQualifiers.size === 0) {
      kept.push(rawText);
      continue;
    }
    const sourceNameQualifiers = qualifiersInText(
      [source.target ?? "", source.targetName ?? ""].join(" "),
    );
    const sourceNameMismatched =
      sourceNameQualifiers.size > 0 &&
      ![...sourceNameQualifiers].some((q) => requestedQualifiers.has(q));
    // Split on newlines, sentence/clause punctuation (comma+space preserves
    // thousands separators like `$1,200`), dashes/pipes/spaced slashes, parens,
    // and contrast conjunctions so same-line conflicting clauses never leak.
    const rawClauses = rawText.split(
      /\r?\n|(?<=[.!?;,])\s+|\s+[—–|/]\s+|\s+-\s+|\s*\(|\s+\b(?:while|whereas|but)\b\s+/i,
    );
    const clauses: string[] = [];
    for (const rawClause of rawClauses) {
      const cq = qualifiersInText(rawClause);
      const hasReq = [...cq].some((q) => requestedQualifiers.has(q));
      const hasConflict = [...cq].some((q) => !requestedQualifiers.has(q));
      if (hasReq && hasConflict) {
        clauses.push(...rawClause.split(/\s+\band\b\s+/i));
      } else {
        clauses.push(rawClause);
      }
    }
    const sourceKept: string[] = [];
    const unlabeledClauses: string[] = [];
    let hasPendingRequested = false;
    let hasConcreteRequested = false;
    for (const clause of clauses) {
      const segQualifiers = qualifiersInText(clause);
      if (segQualifiers.size === 0) {
        if (!sourceNameMismatched) {
          unlabeledClauses.push(clause);
        }
        continue;
      }
      const matchingQualifiers = [...segQualifiers].filter((q) =>
        requestedQualifiers.has(q),
      );
      const conflictingQualifiers = [...segQualifiers].filter(
        (q) => !requestedQualifiers.has(q),
      );
      if (matchingQualifiers.length === 0) {
        continue;
      }
      if (conflictingQualifiers.length > 0) {
        const spans = extractMatchingQualifierSpans(
          clause,
          requestedQualifiers,
        );
        if (spans.sawPendingRequested) hasPendingRequested = true;
        if (spans.sawConcreteRequested) hasConcreteRequested = true;
        sourceKept.push(...spans.kept);
        continue;
      }
      if (PENDING_VALUE_RE.test(clause)) {
        hasPendingRequested = true;
        continue;
      }
      if (extractTypedFactualFigures(clause).size > 0) {
        hasConcreteRequested = true;
      }
      sourceKept.push(clause);
    }
    kept.push(...sourceKept);
    // If the source explicitly marked the requested qualifier as pending/TBD
    // without providing a concrete figure for it, do not let unlabeled figures
    // elsewhere in the source stand in for the missing fact.
    if (!(hasPendingRequested && !hasConcreteRequested)) {
      kept.push(...unlabeledClauses);
    }
  }
  return kept.join("\n");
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

function hasBlockingIncompleteSource(input: {
  incompleteSources: readonly {
    tool: string;
    target?: string;
    targetName?: string;
  }[];
  completeSources: readonly CmoSourceReadExcerpt[];
  ownerMessage: string;
  allNewFiguresDirectlyStated: boolean;
}): boolean {
  if (input.incompleteSources.length === 0) return false;
  const ownerRefs = extractExplicitOwnerSourceRefs(input.ownerMessage);
  const hasNamedCompleteSource = input.completeSources.some((source) =>
    ownerMatchesSource(source, input.ownerMessage, ownerRefs),
  );
  for (const incomplete of input.incompleteSources) {
    // 1. Owner explicitly named this exact truncated source (by fileId, display
    //    name like `handbook.md`, or exact full URL/path): fail closed unless
    //    every changed figure was stated directly by the owner.
    if (ownerMatchesSource(incomplete, input.ownerMessage, ownerRefs)) {
      if (!input.allNewFiguresDirectlyStated) return true;
      continue;
    }
    // 2. Generic tool-category cue (e.g. "from the attached doc"): block when
    //    the owner neither stated the changed figures directly nor matched a
    //    specific complete source (an unrelated complete file never clears an
    //    unmatched clipped file read).
    if (
      !input.allNewFiguresDirectlyStated &&
      !hasNamedCompleteSource &&
      INCOMPLETE_SOURCE_CUES[incomplete.tool]?.test(input.ownerMessage)
    ) {
      return true;
    }
  }
  return false;
}

const CANDIDATE_AUTH_QUESTIONS = {
  candidateMatchesOwnerRequest: {
    type: "boolean" as const,
    instructions:
      "Default to yes whenever candidateSummary (the post ops and strategy/calendar diff Core will apply) faithfully executes what ownerMessage asked, using previousAssistantReply, sourceExcerpts, persistedBaseContext, and currentDate and timeZone when supplied (ignore any room speaker prefix). Normal execution of a brief request should be answered yes: updating affected entries, shifting or adding pre-launch teaser/launch-day/follow-up posts around a requested launch date, carrying forward and updating entries or campaigns from persistedBaseContext.priorPendingDraft when ownerMessage (with previousAssistantReply) refers to modifying or building on that pending proposal (such as moving a pending launch date or adding support around it), moving posts off a requested quiet day and updating day-specific titles/briefs, updating channel cadences/splits and replacing or materializing drafts on the target channel when asked to shift posts between channels, updating already-existing planned calendar entries (including an existing planned unlaunched ad draft) without raising budget or launching ads, adding or updating drafts on existing or already-drafted workspace social channels from verified sourceExcerpts, and resetting rewritten posts to draft. Answer no ONLY if candidateSummary clearly violates the owner's request: contradicts an explicit number, price, date, channel, or constraint in ownerMessage or sourceExcerpts; adds unrequested paid ads, budget, or new channels (beyond already-existing planned unlaunched ad drafts or already-drafted workspace social channels); smuggles in unrelated entries from persistedBaseContext.priorPendingDraft that ownerMessage did not refer to; cancels, removes, or skips unrelated posts or drops channels the owner did not ask to change; or changes channel cadences the owner did not ask to change or edits unrelated off-topic posts.",
  },
  candidateFactsGrounded: {
    type: "boolean" as const,
    instructions:
      "Default to yes if every newly added or changed concrete factual claim (price, dollar amount, percentage, statistic, metric, award, or quote) in candidateSummary is supported by ownerMessage, previousAssistantReply, a complete (truncated !== true) item in sourceExcerpts, or already-persisted project facts, URLs, offers, budgets, and campaigns present in persistedBaseContext (when not contradicted or replaced by a newer external source in sourceExcerpts or ownerMessage), or if no new concrete factual claims were introduced. Ignore old replaced values before '->' or in 'from', unchanged text, dates, times, schedules, channel cadences, post counts, IDs, formats, and normal marketing phrasing; an unrelated truncated or paginated source does not disqualify facts stated directly in ownerMessage or previousAssistantReply. Answer no ONLY if a newly added or changed factual claim contradicts ownerMessage or sourceExcerpts, or invents a specific price, percentage, metric, or factual claim from a referenced source that is absent, marked truncated: true, or lacks that fact.",
  },
};

export interface OwnerCandidateAuthInput {
  ownerMessage: string;
  previousAssistantReply?: string | null;
  sourceExcerpts?: readonly CmoSourceReadExcerpt[];
  sourceExcerptsTruncated?: boolean;
  /** Bounded read-only snapshot of already-persisted approved base strategy facts and any prior pending draft. */
  persistedBaseContext?: CmoPersistedBaseContext;
  /** Project-local current date with weekday (e.g. `2026-11-29 (Sunday)`) for resolving relative dates. */
  currentDate?: string;
  /** Project IANA timezone (e.g. `America/Los_Angeles`). */
  timeZone?: string;
  candidateSummary: CmoCandidateChangesSummary;
}

/**
 * Post-generation, pre-apply fail-closed verification of the ACTUAL saved
 * candidate and concrete post operations (with exact changed values) against
 * the owner's complete chat message. Any truncation, extra cancellation,
 * unrequested or mismatched value edit, or Jev failure leaves the candidate
 * pending for explicit approval.
 */
export async function ownerChatAuthorizesCandidate(
  input: OwnerCandidateAuthInput,
  evaluate: typeof evaluateWithJev = evaluateWithJev,
): Promise<OwnerChangeIntentResult> {
  const ownerMessage = input.ownerMessage.trim();
  if (!ownerMessage) {
    return {
      approved: false,
      costUsd: 0,
      reason: "the owner's message did not authorize applying this candidate",
    };
  }
  if (ownerMessage.length > MAX_OWNER_CHAT_MESSAGE_CHARS) {
    return {
      approved: false,
      costUsd: 0,
      reason:
        "the owner's message is too long to verify automatically; it waits for their approval",
    };
  }
  if (input.candidateSummary.truncated) {
    return {
      approved: false,
      costUsd: 0,
      reason:
        "the saved candidate changes are too large to verify automatically; it waits for their approval",
    };
  }
  if (input.sourceExcerptsTruncated) {
    return {
      approved: false,
      costUsd: 0,
      reason:
        "the referenced source material is too large to verify automatically; it waits for their approval",
    };
  }
  const sourceExcerpts = input.sourceExcerpts ?? [];
  if (sourceExcerpts.length > MAX_SOURCE_EXCERPTS) {
    return {
      approved: false,
      costUsd: 0,
      reason:
        "the referenced source material is too large to verify automatically; it waits for their approval",
    };
  }
  let totalSourceChars = 0;
  for (const excerpt of sourceExcerpts) {
    totalSourceChars += excerpt.content.length;
    if (
      excerpt.content.length > MAX_SOURCE_EXCERPT_CHARS ||
      totalSourceChars > MAX_TOTAL_SOURCE_EXCERPTS_CHARS
    ) {
      return {
        approved: false,
        costUsd: 0,
        reason:
          "the referenced source material is too large to verify automatically; it waits for their approval",
      };
    }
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
  const completeTargetKeys = new Set<string>();
  const completeSources: CmoSourceReadExcerpt[] = [];
  for (const rawExcerpt of sourceExcerpts) {
    const targetName =
      rawExcerpt.targetName ??
      inferTargetNameFromContent(rawExcerpt.content, rawExcerpt.target);
    const excerpt: CmoSourceReadExcerpt =
      targetName && !rawExcerpt.targetName
        ? { ...rawExcerpt, targetName }
        : rawExcerpt;
    if (excerpt.truncated !== true) {
      completeSources.push(excerpt);
      const canonical = sourceCanonicalKey(excerpt);
      if (canonical) completeTargetKeys.add(canonical);
    }
  }
  const incompleteSources: Array<{
    tool: string;
    target?: string;
    targetName?: string;
    truncated: true;
  }> = [];
  for (const rawExcerpt of sourceExcerpts) {
    if (rawExcerpt.truncated !== true) continue;
    const targetName =
      rawExcerpt.targetName ??
      inferTargetNameFromContent(rawExcerpt.content, rawExcerpt.target);
    const canonical = sourceCanonicalKey({
      tool: rawExcerpt.tool,
      target: rawExcerpt.target,
      targetName,
    });
    if (canonical && completeTargetKeys.has(canonical)) {
      continue;
    }
    incompleteSources.push({
      tool: rawExcerpt.tool,
      ...(rawExcerpt.target ? { target: rawExcerpt.target } : {}),
      ...(targetName ? { targetName } : {}),
      truncated: true,
    });
  }
  // Deterministic fail-closed grounding guard:
  // 1) Scope complete source evidence to the source(s) the owner actually named
  //    (when named) and to lines matching the requested pricing qualifier so an
  //    unrelated file (e.g. shipping.pdf) or unrelated fee never grounds a
  //    requested fact (e.g. wholesale price from price-list.pdf).
  // 2) Never approve newly introduced concrete currency/percentage figures
  //    that are absent (with matching unit) from the owner's message, previous
  //    assistant reply, scoped complete source receipts, or direction-matched
  //    exact-cent arithmetic derived from actual typed operands therein.
  // 3) Never approve a candidate when a specific source the owner actually
  //    relied on was clipped/incomplete without a complete replacement read.
  const ownerRefs = extractExplicitOwnerSourceRefs(ownerMessage);
  const completeExternalSources = completeSources.filter(
    (source) => !CMO_CONTEXT_READ_SET.has(source.tool),
  );
  const matchedCompleteSources = completeExternalSources.filter((source) =>
    ownerMatchesSource(source, ownerMessage, ownerRefs),
  );
  const ownerNamedAnySource =
    ownerRefs.hasAny ||
    matchedCompleteSources.length > 0 ||
    incompleteSources.some((source) =>
      ownerMatchesSource(source, ownerMessage, ownerRefs),
    );
  const ownerReferencedExternal =
    ownerNamedAnySource || ownerReferencesExternalSource(ownerMessage);
  // When the owner explicitly asks to use an external source (e.g. an attached
  // price sheet or webpage), never let internal CMO context reads (such as old
  // posts or strategy snapshots) ground new currency/percentage figures.
  const groundingSources = ownerNamedAnySource
    ? matchedCompleteSources
    : ownerReferencedExternal
      ? completeExternalSources
      : completeSources;
  const scopedSourceText = extractScopedSourceEvidenceText(
    groundingSources,
    ownerMessage,
  );
  const newFigures =
    input.candidateSummary.newFactualFigures ??
    fallbackNewFactualFigures(input.candidateSummary);
  const directOwnerFigures = extractTypedFactualFigures(
    [ownerMessage, previousAssistantReply ?? ""].join("\n"),
  );
  const scopedSourceFigures = extractTypedFactualFigures(scopedSourceText);
  const trustedFigures = extractTypedFactualFigures(
    [ownerMessage, previousAssistantReply ?? "", scopedSourceText].join("\n"),
  );
  const baseFigures = extractBaseFiguresFromSummary(input.candidateSummary);
  // When the owner explicitly selects an external source (e.g. "Apply a 10%
  // discount to the wholesale price in tiers.pdf"), bind arithmetic base
  // operands strictly to that scoped source rather than pooling stale caption
  // prices or stale conversation figures from ownerMessage / previousAssistantReply.
  const arithmeticTrustedFigures = ownerReferencedExternal
    ? scopedSourceFigures
    : trustedFigures;
  const arithmeticBaseFigures = ownerReferencedExternal
    ? new Set<string>()
    : baseFigures;
  const allNewFiguresDirectlyStated =
    newFigures.length > 0 &&
    newFigures.every(
      (fig) =>
        directOwnerFigures.has(fig) ||
        (!ownerReferencedExternal &&
          isDerivedCurrencyFigure({
            token: fig,
            ownerMessage,
            previousAssistantReply,
            trustedFigures: directOwnerFigures,
            directOwnerFigures,
            baseFigures: arithmeticBaseFigures,
          })),
    );
  const hasMathCue =
    DECREASE_MATH_CUE_RE.test(ownerMessage) ||
    INCREASE_MATH_CUE_RE.test(ownerMessage) ||
    /\b(?:double(?:d|s|ing)?|half|halve(?:d|s|ing)?|triple(?:d|s|ing)?)\b/i.test(
      ownerMessage,
    ) ||
    /\b\d[\d,]*(?:\.\d+)?\s*(?:%|percent\b)/i.test(ownerMessage);
  const hasCompleteExternalSource = completeExternalSources.length > 0;
  const requiresDeterministicFigureCheck =
    incompleteSources.length > 0 ||
    hasCompleteExternalSource ||
    ownerReferencedExternal ||
    hasMathCue;
  if (requiresDeterministicFigureCheck && newFigures.length > 0) {
    const hasUngroundedFigure = newFigures.some(
      (fig) =>
        !trustedFigures.has(fig) &&
        !isDerivedCurrencyFigure({
          token: fig,
          ownerMessage,
          previousAssistantReply,
          trustedFigures: arithmeticTrustedFigures,
          directOwnerFigures,
          baseFigures: arithmeticBaseFigures,
        }),
    );
    if (hasUngroundedFigure) {
      return {
        approved: false,
        costUsd: 0,
        reason:
          "could not verify that the candidate's facts or prices match the owner's request or a complete referenced source; it waits for their approval",
      };
    }
    // When the owner explicitly asks to calculate/replace a price (e.g. "Apply
    // a 10% discount to the wholesale price") rather than quoting verbatim
    // promotional copy whose figures are directly stated, reject candidates
    // that only copy the untransformed base figure (e.g. $100 instead of $90).
    const newCurrencyFigures = newFigures.filter(
      (fig) => parseCurrencyToken(fig) !== null,
    );
    if (newCurrencyFigures.length > 0) {
      const transformSpec = extractOwnerTransformSpec({
        ownerMessage,
        previousAssistantReply,
        trustedFigures: arithmeticTrustedFigures,
        directOwnerFigures,
      });
      const nonDeltaNewCurrency = newCurrencyFigures.filter(
        (fig) => !transformSpec.deltaTokens.has(fig),
      );
      const isVerbatimQuoteRequest =
        VERBATIM_QUOTE_CUE_RE.test(ownerMessage) &&
        newFigures.every((fig) => directOwnerFigures.has(fig));
      const requiresComputedDerivedPrice =
        !isVerbatimQuoteRequest &&
        (EXPLICIT_PRICE_CALC_REQUEST_RE.test(ownerMessage) ||
          (ownerReferencedExternal &&
            nonDeltaNewCurrency.some((fig) => !directOwnerFigures.has(fig))));
      if (requiresComputedDerivedPrice && nonDeltaNewCurrency.length > 0) {
        const newCurrencyCodes = new Set(
          nonDeltaNewCurrency
            .map((fig) => parseCurrencyToken(fig)?.code)
            .filter((code): code is string => Boolean(code)),
        );
        if (
          hasComputableDerivedTarget({
            currencyCodes: newCurrencyCodes,
            ownerMessage,
            previousAssistantReply,
            trustedFigures: arithmeticTrustedFigures,
            directOwnerFigures,
            baseFigures: arithmeticBaseFigures,
          }) &&
          !nonDeltaNewCurrency.some((fig) =>
            isDerivedCurrencyFigure({
              token: fig,
              ownerMessage,
              previousAssistantReply,
              trustedFigures: arithmeticTrustedFigures,
              directOwnerFigures,
              baseFigures: arithmeticBaseFigures,
            }),
          )
        ) {
          return {
            approved: false,
            costUsd: 0,
            reason:
              "could not verify that the candidate applied the requested price calculation; it waits for their approval",
          };
        }
      }
    }
  }
  if (
    hasBlockingIncompleteSource({
      incompleteSources,
      completeSources: completeExternalSources,
      ownerMessage,
      allNewFiguresDirectlyStated,
    })
  ) {
    return {
      approved: false,
      costUsd: 0,
      reason:
        "could not verify that the candidate's facts or prices match a complete referenced source because the source read was incomplete; it waits for their approval",
    };
  }
  const sanitizedExcerpts = [...completeSources, ...incompleteSources];
  const persistedBaseContext = input.persistedBaseContext
    ? enforcePersistedBaseContextBudget({
        ...(input.persistedBaseContext.approvedBase
          ? {
              approvedBase: sanitizeApprovedBase(
                input.persistedBaseContext.approvedBase,
              ),
            }
          : {}),
        ...(input.persistedBaseContext.priorPendingDraft
          ? {
              priorPendingDraft: sanitizePriorPendingDraft(
                input.persistedBaseContext.priorPendingDraft,
              ),
            }
          : {}),
      })
    : undefined;
  try {
    const { answers, costUsd } = await evaluate({
      state: {
        ownerMessage,
        ...(previousAssistantReply ? { previousAssistantReply } : {}),
        ...(sanitizedExcerpts.length > 0
          ? { sourceExcerpts: sanitizedExcerpts }
          : {}),
        ...(persistedBaseContext ? { persistedBaseContext } : {}),
        ...(input.currentDate ? { currentDate: input.currentDate } : {}),
        ...(input.timeZone ? { timeZone: input.timeZone } : {}),
        candidateSummary: input.candidateSummary,
      },
      questions: CANDIDATE_AUTH_QUESTIONS,
      timeoutMs: OWNER_CHANGE_JEV_TIMEOUT_MS,
    });
    const match = answers.get("candidateMatchesOwnerRequest");
    const grounded = answers.get("candidateFactsGrounded");
    const matchProb = match?.type === "boolean" ? match.probability : 0;
    const groundedProb =
      grounded?.type === "boolean" ? grounded.probability : 0;
    if (
      matchProb >= MIN_OWNER_SCOPE_CONFIDENCE &&
      groundedProb >= MIN_OWNER_SCOPE_CONFIDENCE
    ) {
      return { approved: true, costUsd };
    }
    return {
      approved: false,
      costUsd,
      reason:
        matchProb < MIN_OWNER_SCOPE_CONFIDENCE
          ? "the saved candidate includes changes beyond what the owner asked; it waits for their approval"
          : "could not verify that the candidate's facts or prices match the owner's request or referenced sources; it waits for their approval",
    };
  } catch {
    return {
      approved: false,
      costUsd: 0,
      reason:
        "could not verify the saved candidate against the owner's request; it waits for their approval",
    };
  }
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

/** Previous assistant answer in the same chat room, for multi-turn option confirmation. */
export async function loadPreviousAssistantReply(
  turnId: string,
): Promise<string | null> {
  const current = await prisma.sokoBotTurn.findUnique({
    where: { id: turnId },
    select: {
      sokoBotId: true,
      destinationRoomId: true,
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
      ...(current.destinationRoomId
        ? { destinationRoomId: current.destinationRoomId }
        : {}),
      createdAt: { lt: current.createdAt },
    },
    orderBy: { createdAt: "desc" },
    select: { finalAnswer: true },
  });
  return previous?.finalAnswer ?? null;
}
