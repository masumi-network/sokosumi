import { randomUUID } from "node:crypto";
import { Prisma, type SocialPostStatus } from "@sokosumi/database";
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
import { isCmoShapedVideoFormat, isCmoTalkingFormat } from "@sokosumi/utils";
import { conflict } from "@/helpers/error";
import { jsonInput } from "@/helpers/prisma-json";
import {
  type FlaggedQuoteAudit,
  type MovedQuoteAudit,
  previewDependentQuotesToFlag,
  previewDependentQuotesToMove,
  QUOTED_POST_CANCELLED,
} from "@/helpers/social-post-quote";
import prisma from "@/lib/db/prisma";
import { evaluateWithJev } from "@/lib/soko-bot/jev";
import { truncateUtf8 } from "@/lib/soko-bot/persisted-value";
import { BACKGROUND_RUN_CLIENT_TURN_PREFIX } from "@/lib/soko-bot/turn-model";
import {
  beginCmoChangeApply,
  candidatePlanDigest,
  cmoApplyLogOf,
  commitCmoChangeApply,
  recordCmoApplyOp,
  runCmoApplyUndoStep,
  setCmoApplyState,
  staleCmoApplies,
} from "@/services/cmo-change-apply.service";
import {
  cmoStrategyStepTurn,
  cmoVideoCopies,
  cusoPostsVideoShapes,
  failedOrMissedPostMatchesEntries,
  isCopyPublishedInDelivery,
  isEntryPublishedInDelivery,
  loadScopedPublishedDelivery,
  mayApproveMarketingStrategy,
  parseMarketingPlan,
  planEntryFormat,
  plannedAt,
  planTimeZone,
  publishedPrimaryKey,
  recordScopedDeliveryRow,
  type ScopedPublishedDelivery,
  socialPostProvider,
  UNPUBLISHED_POST_STATUSES,
  videoCopyId,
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

/** Production and cross-posting fields whose edits also materialize an unlinked entry. */
const PRODUCTION_FIELDS = [
  "visualFileIds",
  "styleReferenceId",
  "pictureKind",
  "presenter",
  "voice",
  "shortFormat",
  "hookLine",
  "languageCode",
  "alsoOn",
] as const satisfies readonly (keyof CmoCalendarEntry)[];

/** An upcoming post of the approved month, as the change reads it. */
export interface CmoApplyPost {
  id: string;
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
      /** Base strategy entry before the owner's change, so update delta-applies only changed fields. */
      baseEntry?: CmoCalendarEntry;
      /** True when wording changed (rewrites caption to draft); false for production-only edits. */
      rewrite?: boolean;
      /** True when promoting an existing editable videoOf copy in place to primary. */
      promoteToPrimary?: boolean;
      /** True when demoting an existing editable primary in place to a non-shaped videoOf copy. */
      demoteToCopy?: boolean;
      /** Optional explicit new caption requested by the owner on this edit. */
      explicitText?: string;
    }
  | {
      kind: "create";
      entryId: string;
      entry: CmoCalendarEntry;
      provider: string;
      /** Preferred active connection id (e.g. preserved from a replaced copy on the same provider). */
      preferredConnectionId?: string | null;
      /** Editable old primary post ID being demoted in place to a copy in the same apply. */
      replacingPrimaryPostId?: string;
    }
  | {
      kind: "swap";
      entryId: string;
      post: CmoApplyPost;
      entry: CmoCalendarEntry;
      provider: string;
      /** Preferred active connection id (e.g. preserved from a same-provider post). */
      preferredConnectionId?: string | null;
    };

function planningOf(post: CmoApplyPost) {
  return socialPostPlanningSchema.safeParse(post.planning).data ?? null;
}

const upcoming = (entry: CmoCalendarEntry, today: string) =>
  entry.date >= today &&
  entry.status !== "published" &&
  entry.status !== "skipped";

function worded(left: CmoCalendarEntry, right: CmoCalendarEntry): boolean {
  return WORDED_FIELDS.some(
    (field) => JSON.stringify(left[field]) !== JSON.stringify(right[field]),
  );
}

function productionChanged(
  left: CmoCalendarEntry,
  right: CmoCalendarEntry,
): boolean {
  return PRODUCTION_FIELDS.some(
    (field) => JSON.stringify(left[field]) !== JSON.stringify(right[field]),
  );
}

function copyProductionChanged(
  left: CmoCalendarEntry,
  right: CmoCalendarEntry,
): boolean {
  return PRODUCTION_FIELDS.some(
    (field) =>
      field !== "alsoOn" &&
      JSON.stringify(left[field]) !== JSON.stringify(right[field]),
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
    worded(old, next) ||
    productionChanged(old, next)
  );
}

function videoCopyKey(videoOf: string, id: string): string {
  return `${videoOf}|${id}`;
}

function buildVideoCopyEntry(
  parent: CmoCalendarEntry,
  parentProvider: string,
  parentFormat: string,
  target: { name: string; channel: string; format: string },
): CmoCalendarEntry {
  return {
    ...parent,
    id: videoCopyId(parent.id, target.name),
    channel: target.channel,
    format: target.format,
    alsoOn: undefined,
    videoOf: parent.id,
    videoOfTalking: isCmoShapedVideoFormat(target.channel, target.format)
      ? isCmoTalkingFormat(parentProvider, parentFormat)
      : undefined,
    draft: undefined,
    socialPostId: undefined,
  };
}

function wantedVideoTargets(
  entry: CmoCalendarEntry,
  provider: string,
  videoShapes: boolean,
) {
  const parentFormat = planEntryFormat({ ...entry, channel: provider });
  const targets = cmoVideoCopies(
    { channel: provider, format: parentFormat, alsoOn: entry.alsoOn },
    videoShapes,
  );
  return { parentFormat, targets };
}

type VideoCopyTarget = ReturnType<typeof cmoVideoCopies>[number];

function matchVideoCopies(
  entryId: string,
  copies: readonly CmoApplyPost[],
  targets: readonly VideoCopyTarget[],
): {
  matched: Array<{ copy: CmoApplyPost; target: VideoCopyTarget }>;
  removed: CmoApplyPost[];
  matchedTargetIds: Set<string>;
} {
  const matchedTargetIds = new Set<string>();
  const matched: Array<{ copy: CmoApplyPost; target: VideoCopyTarget }> = [];
  const removed: CmoApplyPost[] = [];
  for (const copy of copies) {
    const copyPlan = planningOf(copy);
    const target = targets.find((candidate) => {
      const targetId = videoCopyId(entryId, candidate.name);
      if (matchedTargetIds.has(targetId)) return false;
      if (copyPlan?.id === targetId && copy.provider === candidate.channel) {
        return true;
      }
      return (
        copy.provider === candidate.channel &&
        (copyPlan?.format ?? "") === candidate.format
      );
    });
    if (target) {
      matchedTargetIds.add(videoCopyId(entryId, target.name));
      matched.push({ copy, target });
    } else {
      removed.push(copy);
    }
  }
  return { matched, removed, matchedTargetIds };
}

/**
 * What the new calendar changes on the upcoming posts, entry by entry
 * against the approved calendar: an entry gone or skipped cancels its post
 * (and its video's copies on other networks); another network or format
 * swaps it for a new post; another day or time moves it (copies too);
 * added/removed `alsoOn` video destinations create or cancel their copies;
 * other words or production fields update it; a new entry, or an un-skipped
 * or materially changed upcoming entry with no non-canceled post on the
 * approved month, adds a draft (and its video copies). Posts already out, or
 * on no entry of the approved month, are left alone.
 */
export function cmoChangeOps(input: {
  base: CmoCalendarEntry[];
  candidate: CmoCalendarEntry[];
  posts: CmoApplyPost[];
  /** Entry IDs that already have any non-canceled main post on the base strategy. */
  existingEntryIds?: ReadonlySet<string>;
  /** `${videoOf}|${copyId}` keys that already have any non-canceled videoOf copy on the base strategy. */
  existingCopyKeys?: ReadonlySet<string>;
  /** Entry IDs whose target candidate `(provider, normalizedFormat)` is already published in related versions. */
  publishedEntryIds?: ReadonlySet<string>;
  /** Entry IDs whose target candidate `(provider, normalizedFormat)` has an active same-month PUBLISHING lease. */
  inFlightEntryIds?: ReadonlySet<string>;
  /** Whether `base` and `candidate` belong to the same plan month (defaults to true). */
  sameMonth?: boolean;
  /** Whether the Project's live Cuso posts videos in extra shapes (cmo-video-shapes). */
  videoShapes?: boolean;
  timeZone: string;
  now: Date;
}): CmoPlannedOp[] {
  const today = input.now.toISOString().slice(0, 10);
  const videoShapes = Boolean(input.videoShapes);
  const sameMonth = input.sameMonth ?? true;
  const publishedEntryIds = input.publishedEntryIds ?? new Set<string>();
  const inFlightEntryIds = input.inFlightEntryIds ?? new Set<string>();
  const before = new Map(input.base.map((entry) => [entry.id, entry]));
  const after = new Map(input.candidate.map((entry) => [entry.id, entry]));
  const copiesOf = new Map<string, CmoApplyPost[]>();
  const mains: CmoApplyPost[] = [];
  const blockedEntryIds = new Set<string>(input.existingEntryIds);
  const blockedCopyKeys = new Set<string>(input.existingCopyKeys);
  for (const post of input.posts) {
    if (post.status === "CANCELED") continue;
    const planning = planningOf(post);
    if (planning?.videoOf) {
      blockedCopyKeys.add(videoCopyKey(planning.videoOf, planning.id));
      copiesOf.set(planning.videoOf, [
        ...(copiesOf.get(planning.videoOf) ?? []),
        post,
      ]);
    } else {
      if (planning?.id) blockedEntryIds.add(planning.id);
      mains.push(post);
    }
  }
  const ops: CmoPlannedOp[] = [];
  const matchedPrimaryEntryIds = new Set<string>();
  const reconciledCopyEntryIds = new Set<string>();
  for (const post of mains) {
    const entryId = planningOf(post)?.id;
    const old = entryId ? before.get(entryId) : undefined;
    if (!entryId || !old || !upcoming(old, today)) continue;
    matchedPrimaryEntryIds.add(entryId);
    const copies = copiesOf.get(entryId) ?? [];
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
      const oldProvider = socialPostProvider(old.channel) ?? provider;
      const oldWanted = wantedVideoTargets(old, oldProvider, videoShapes);
      const nextWanted = wantedVideoTargets(next, provider, videoShapes);
      const { matched, removed, matchedTargetIds } = matchVideoCopies(
        entryId,
        copies,
        nextWanted.targets,
      );
      const needsWords = worded(old, next);
      const promotedNeedsWords = WORDED_FIELDS.some(
        (field) =>
          field !== "draft" &&
          JSON.stringify(old[field]) !== JSON.stringify(next[field]),
      );
      const at = plannedAt(next, input.timeZone);
      const nextDraft = next.draft?.trim();
      const oldDraft = old.draft?.trim();
      const explicitNewDraft =
        nextDraft && nextDraft !== oldDraft ? nextDraft : undefined;
      const postFormat = planningOf(post)?.format ?? oldWanted.parentFormat;
      const findDemotableTarget = () =>
        !isCmoShapedVideoFormat(post.provider, postFormat)
          ? nextWanted.targets.find((target) => {
              const copyId = videoCopyId(entryId, target.name);
              return (
                !matchedTargetIds.has(copyId) &&
                !blockedCopyKeys.has(videoCopyKey(entryId, copyId)) &&
                target.channel === post.provider &&
                !isCmoShapedVideoFormat(target.channel, target.format) &&
                target.format === postFormat
              );
            })
          : undefined;
      let promotedCopy: CmoApplyPost | undefined;
      let demotedPost = false;
      if (publishedEntryIds.has(entryId) || inFlightEntryIds.has(entryId)) {
        // Target destination is already published or actively PUBLISHING in the
        // same month: preserve the replaced primary in place if it is now kept
        // as an unsent alsoOn copy, otherwise cancel it without duplicating.
        const demotedTarget = findDemotableTarget();
        if (demotedTarget) {
          demotedPost = true;
          const demotedEntry = buildVideoCopyEntry(
            next,
            provider,
            nextWanted.parentFormat,
            demotedTarget,
          );
          matchedTargetIds.add(demotedEntry.id);
          if (at && (next.date !== old.date || next.time !== old.time)) {
            ops.push({ kind: "move", entryId, post, scheduledAt: at });
          }
          ops.push({
            kind: "update",
            entryId: demotedEntry.id,
            post,
            entry: demotedEntry,
            baseEntry: old,
            rewrite: promotedNeedsWords,
            demoteToCopy: true,
          });
        } else {
          ops.push({ kind: "cancel", entryId, post });
        }
      } else {
        promotedCopy =
          provider !== post.provider
            ? removed.find((copy) => {
                const copyPlan = planningOf(copy);
                if (
                  copy.provider !== provider ||
                  copyPlan?.videoOf !== entryId
                ) {
                  return false;
                }
                const copyFormat = copyPlan.format ?? "video";
                if (isCmoShapedVideoFormat(copy.provider, copyFormat)) {
                  return false;
                }
                return (
                  copyFormat === nextWanted.parentFormat ||
                  copyFormat === next.format
                );
              })
            : undefined;
        if (promotedCopy) {
          // Promote the existing editable destination copy in place FIRST so its
          // bound channel, uploaded media, first comment, and authored caption
          // survive a role-only change intact (and any linked-copy respeak runs
          // before a demoted primary joins videoOf === entryId).
          const demotedTarget = findDemotableTarget();
          if (at && (next.date !== old.date || next.time !== old.time)) {
            ops.push({
              kind: "move",
              entryId,
              post: promotedCopy,
              scheduledAt: at,
            });
          }
          ops.push({
            kind: "update",
            entryId,
            post: promotedCopy,
            entry: next,
            baseEntry: old,
            rewrite: promotedNeedsWords && !explicitNewDraft,
            promoteToPrimary: true,
            ...(explicitNewDraft ? { explicitText: explicitNewDraft } : {}),
          });
          if (demotedTarget) {
            demotedPost = true;
            const demotedEntry = buildVideoCopyEntry(
              next,
              provider,
              nextWanted.parentFormat,
              demotedTarget,
            );
            matchedTargetIds.add(demotedEntry.id);
            if (at && (next.date !== old.date || next.time !== old.time)) {
              ops.push({ kind: "move", entryId, post, scheduledAt: at });
            }
            ops.push({
              kind: "update",
              entryId: demotedEntry.id,
              post,
              entry: demotedEntry,
              baseEntry: old,
              rewrite: promotedNeedsWords,
              demoteToCopy: true,
            });
          } else {
            ops.push({ kind: "cancel", entryId, post });
          }
        } else {
          const demotedTarget =
            provider !== post.provider ? findDemotableTarget() : undefined;
          if (demotedTarget) {
            // Preserve the old primary in place as a non-shaped alsoOn copy
            // independently of whether the new primary already had a copy:
            // create the new primary FIRST (excluding `post.id` from the base
            // duplicate check) and then demote `post` in place.
            demotedPost = true;
            const demotedEntry = buildVideoCopyEntry(
              next,
              provider,
              nextWanted.parentFormat,
              demotedTarget,
            );
            matchedTargetIds.add(demotedEntry.id);
            ops.push({
              kind: "create",
              entryId,
              entry: next,
              provider,
              replacingPrimaryPostId: post.id,
            });
            if (at && (next.date !== old.date || next.time !== old.time)) {
              ops.push({ kind: "move", entryId, post, scheduledAt: at });
            }
            ops.push({
              kind: "update",
              entryId: demotedEntry.id,
              post,
              entry: demotedEntry,
              baseEntry: old,
              rewrite: promotedNeedsWords,
              demoteToCopy: true,
            });
          } else {
            const preferredSwapConnectionId =
              provider === post.provider ? post.socialConnectionId : null;
            ops.push({
              kind: "swap",
              entryId,
              post,
              entry: next,
              provider,
              ...(preferredSwapConnectionId
                ? { preferredConnectionId: preferredSwapConnectionId }
                : {}),
            });
          }
        }
      }
      const canceledCopyIds = new Set<string>();
      const canceledConnectionByTarget = new Map<string, string>();
      const canceledConnectionsByProvider = new Map<string, Set<string>>();
      const recordCanceledConnection = (
        copyProvider: string,
        copyFormat: string | undefined,
        connectionId: string | null,
      ) => {
        if (!connectionId) return;
        if (copyFormat) {
          const targetKey = `${copyProvider}|${copyFormat}`;
          if (!canceledConnectionByTarget.has(targetKey)) {
            canceledConnectionByTarget.set(targetKey, connectionId);
          }
        }
        const set =
          canceledConnectionsByProvider.get(copyProvider) ?? new Set();
        set.add(connectionId);
        canceledConnectionsByProvider.set(copyProvider, set);
      };
      for (const copy of removed) {
        if (copy === promotedCopy) continue;
        ops.push({ kind: "cancel", entryId, post: copy });
        const copyPlan = planningOf(copy);
        if (copyPlan?.id) canceledCopyIds.add(copyPlan.id);
        recordCanceledConnection(
          copy.provider,
          copyPlan?.format,
          copy.socialConnectionId,
        );
      }
      if (!demotedPost) {
        recordCanceledConnection(
          post.provider,
          postFormat,
          post.socialConnectionId,
        );
      }
      // Retained cross-post destinations stay on their existing posts so they
      // preserve their bound Social account and authored caption.
      const prodChanged = copyProductionChanged(old, next);
      for (const { copy, target } of matched) {
        if (at && (next.date !== old.date || next.time !== old.time)) {
          ops.push({ kind: "move", entryId, post: copy, scheduledAt: at });
        }
        const nextCopyEntry = buildVideoCopyEntry(
          next,
          provider,
          nextWanted.parentFormat,
          target,
        );
        const matchingOldTarget = oldWanted.targets.find(
          (candidate) =>
            videoCopyId(entryId, candidate.name) === nextCopyEntry.id ||
            (candidate.channel === target.channel &&
              candidate.format === target.format),
        );
        const oldCopyEntry = matchingOldTarget
          ? buildVideoCopyEntry(
              old,
              oldProvider,
              oldWanted.parentFormat,
              matchingOldTarget,
            )
          : undefined;
        const copyMetaChanged =
          oldCopyEntry !== undefined
            ? oldCopyEntry.videoOfTalking !== nextCopyEntry.videoOfTalking ||
              oldCopyEntry.format !== nextCopyEntry.format
            : false;
        if (needsWords || prodChanged || copyMetaChanged) {
          ops.push({
            kind: "update",
            entryId: nextCopyEntry.id,
            post: copy,
            entry: nextCopyEntry,
            baseEntry: oldCopyEntry ?? old,
            rewrite: needsWords,
          });
        }
      }
      for (const target of nextWanted.targets) {
        const copyEntry = buildVideoCopyEntry(
          next,
          provider,
          nextWanted.parentFormat,
          target,
        );
        if (matchedTargetIds.has(copyEntry.id)) continue;
        if (
          !blockedCopyKeys.has(videoCopyKey(entryId, copyEntry.id)) ||
          canceledCopyIds.has(copyEntry.id)
        ) {
          const providerConnections = canceledConnectionsByProvider.get(
            target.channel,
          );
          const preferredConnectionId =
            canceledConnectionByTarget.get(
              `${target.channel}|${target.format}`,
            ) ??
            (providerConnections?.size === 1
              ? [...providerConnections][0]
              : undefined);
          ops.push({
            kind: "create",
            entryId: copyEntry.id,
            entry: copyEntry,
            provider: target.channel,
            ...(preferredConnectionId ? { preferredConnectionId } : {}),
          });
        }
      }
      continue;
    }
    if (!provider) {
      ops.push({ kind: "cancel", entryId, post });
      for (const copy of copies)
        ops.push({ kind: "cancel", entryId, post: copy });
      continue;
    }
    const oldProvider = socialPostProvider(old.channel) ?? provider;
    const oldWanted = wantedVideoTargets(old, oldProvider, videoShapes);
    const nextWanted = wantedVideoTargets(next, provider, videoShapes);
    const targetSignature = (target: {
      name: string;
      channel: string;
      format: string;
    }) =>
      `${videoCopyId(entryId, target.name)}|${target.channel}|${target.format}`;
    const oldWantedSignatures = new Set(oldWanted.targets.map(targetSignature));
    const nextWantedSignatures = new Set(
      nextWanted.targets.map(targetSignature),
    );
    const oldWantedIds = new Set(
      oldWanted.targets.map((target) => videoCopyId(entryId, target.name)),
    );
    const normalizeAlsoOn = (list: readonly string[] | undefined) =>
      [...(list ?? [])]
        .map((name) => name.trim().toLowerCase())
        .filter(Boolean);
    const rawAlsoOnChanged =
      JSON.stringify(normalizeAlsoOn(old.alsoOn)) !==
      JSON.stringify(normalizeAlsoOn(next.alsoOn));
    const alsoOnChanged =
      rawAlsoOnChanged ||
      oldWantedSignatures.size !== nextWantedSignatures.size ||
      [...nextWantedSignatures].some((sig) => !oldWantedSignatures.has(sig));

    let keptCopies = copies;
    const removedCopies: CmoApplyPost[] = [];
    const addedCopyEntries: Array<{
      entry: CmoCalendarEntry;
      provider: string;
    }> = [];
    if (alsoOnChanged) {
      const { matched, removed, matchedTargetIds } = matchVideoCopies(
        entryId,
        copies,
        nextWanted.targets,
      );
      keptCopies = matched.map((item) => item.copy);
      removedCopies.push(...removed);
      for (const target of nextWanted.targets) {
        const copyId = videoCopyId(entryId, target.name);
        if (
          matchedTargetIds.has(copyId) ||
          oldWantedIds.has(copyId) ||
          blockedCopyKeys.has(videoCopyKey(entryId, copyId))
        ) {
          continue;
        }
        addedCopyEntries.push({
          entry: buildVideoCopyEntry(
            next,
            provider,
            nextWanted.parentFormat,
            target,
          ),
          provider: target.channel,
        });
      }
    }
    for (const copy of removedCopies) {
      ops.push({ kind: "cancel", entryId, post: copy });
    }
    const at = plannedAt(next, input.timeZone);
    if (at && (next.date !== old.date || next.time !== old.time)) {
      for (const moved of [post, ...keptCopies])
        ops.push({ kind: "move", entryId, post: moved, scheduledAt: at });
    }
    const needsWords = worded(old, next);
    if (needsWords || productionChanged(old, next)) {
      ops.push({
        kind: "update",
        entryId,
        post,
        entry: next,
        baseEntry: old,
        rewrite: needsWords,
      });
    }
    for (const added of addedCopyEntries) {
      ops.push({
        kind: "create",
        entryId: added.entry.id,
        entry: added.entry,
        provider: added.provider,
      });
    }
  }
  // Reconcile unsent video copies whose parent is already published or
  // otherwise not in `mains`, leaving the published source untouched.
  // Track reconciled-copy entry IDs separately from primary-matched entry IDs
  // so keeping a draft cross-post copy never suppresses creating a replacement
  // primary after the old primary failed on another network/format.
  for (const [entryId, copies] of copiesOf) {
    if (matchedPrimaryEntryIds.has(entryId)) continue;
    const old = before.get(entryId);
    if (!old) continue;
    reconciledCopyEntryIds.add(entryId);
    const next = after.get(entryId);
    if (!next || next.status === "skipped") {
      for (const copy of copies) {
        ops.push({ kind: "cancel", entryId, post: copy });
      }
      continue;
    }
    const provider = socialPostProvider(next.channel);
    if (!provider) {
      for (const copy of copies) {
        ops.push({ kind: "cancel", entryId, post: copy });
      }
      continue;
    }
    const oldProvider = socialPostProvider(old.channel) ?? provider;
    const oldWanted = wantedVideoTargets(old, oldProvider, videoShapes);
    const nextWanted = wantedVideoTargets(next, provider, videoShapes);
    const oldWantedIds = new Set(
      oldWanted.targets.map((target) => videoCopyId(entryId, target.name)),
    );
    const { matched, removed, matchedTargetIds } = matchVideoCopies(
      entryId,
      copies,
      nextWanted.targets,
    );
    for (const copyId of matchedTargetIds) {
      blockedCopyKeys.add(videoCopyKey(entryId, copyId));
    }
    const at = plannedAt(next, input.timeZone);
    const needsWords = worded(old, next);
    const prodChanged = copyProductionChanged(old, next);
    // When the previous primary is absent (e.g. FAILED) and the candidate
    // promotes an editable videoOf copy to become the new primary, swap that
    // copy directly so its selected Social channel and authored caption survive
    // atomically instead of canceling it and creating a blank replacement.
    const oldSamePiecePublished =
      sameMonth &&
      old.status === "published" &&
      oldProvider === provider &&
      publishedPrimaryKey(old.id, oldProvider, old.format) ===
        publishedPrimaryKey(next.id, provider, next.format);
    const canPromoteRemovedCopy =
      upcoming(next, today) &&
      !blockedEntryIds.has(entryId) &&
      !publishedEntryIds.has(entryId) &&
      !oldSamePiecePublished &&
      (!sameMonth || materiallyChanged(old, next)) &&
      provider !== oldProvider;
    const promotedCopy = canPromoteRemovedCopy
      ? removed.find((copy) => {
          const copyPlan = planningOf(copy);
          if (copy.provider !== provider || copyPlan?.videoOf !== entryId) {
            return false;
          }
          const copyFormat = copyPlan.format ?? "video";
          if (isCmoShapedVideoFormat(copy.provider, copyFormat)) {
            return false;
          }
          return (
            copyFormat === nextWanted.parentFormat || copyFormat === next.format
          );
        })
      : undefined;
    if (promotedCopy) {
      matchedPrimaryEntryIds.add(entryId);
      if (at && (next.date !== old.date || next.time !== old.time)) {
        ops.push({
          kind: "move",
          entryId,
          post: promotedCopy,
          scheduledAt: at,
        });
      }
      const nextDraft = next.draft?.trim();
      const oldDraft = old.draft?.trim();
      const explicitNewDraft =
        nextDraft && nextDraft !== oldDraft ? nextDraft : undefined;
      const promotedNeedsWords = WORDED_FIELDS.some(
        (field) =>
          field !== "draft" &&
          JSON.stringify(old[field]) !== JSON.stringify(next[field]),
      );
      ops.push({
        kind: "update",
        entryId,
        post: promotedCopy,
        entry: next,
        baseEntry: old,
        rewrite: promotedNeedsWords && !explicitNewDraft,
        promoteToPrimary: true,
        ...(explicitNewDraft ? { explicitText: explicitNewDraft } : {}),
      });
    }
    for (const copy of removed) {
      if (copy === promotedCopy) continue;
      ops.push({ kind: "cancel", entryId, post: copy });
    }
    for (const { copy, target } of matched) {
      if (at && (next.date !== old.date || next.time !== old.time)) {
        ops.push({ kind: "move", entryId, post: copy, scheduledAt: at });
      }
      const nextCopyEntry = buildVideoCopyEntry(
        next,
        provider,
        nextWanted.parentFormat,
        target,
      );
      const matchingOldTarget = oldWanted.targets.find(
        (candidate) =>
          videoCopyId(entryId, candidate.name) === nextCopyEntry.id ||
          (candidate.channel === target.channel &&
            candidate.format === target.format),
      );
      const oldCopyEntry = matchingOldTarget
        ? buildVideoCopyEntry(
            old,
            oldProvider,
            oldWanted.parentFormat,
            matchingOldTarget,
          )
        : undefined;
      const copyMetaChanged =
        oldCopyEntry !== undefined
          ? oldCopyEntry.videoOfTalking !== nextCopyEntry.videoOfTalking ||
            oldCopyEntry.format !== nextCopyEntry.format
          : false;
      if (needsWords || prodChanged || copyMetaChanged) {
        ops.push({
          kind: "update",
          entryId: nextCopyEntry.id,
          post: copy,
          entry: nextCopyEntry,
          baseEntry: oldCopyEntry ?? old,
          rewrite: needsWords,
        });
      }
    }
    if (next.date >= today) {
      for (const target of nextWanted.targets) {
        const copyId = videoCopyId(entryId, target.name);
        if (
          matchedTargetIds.has(copyId) ||
          oldWantedIds.has(copyId) ||
          blockedCopyKeys.has(videoCopyKey(entryId, copyId))
        ) {
          continue;
        }
        const copyEntry = buildVideoCopyEntry(
          next,
          provider,
          nextWanted.parentFormat,
          target,
        );
        blockedCopyKeys.add(videoCopyKey(entryId, copyEntry.id));
        ops.push({
          kind: "create",
          entryId: copyEntry.id,
          entry: copyEntry,
          provider: target.channel,
        });
      }
    }
  }
  for (const entry of input.candidate) {
    const provider = socialPostProvider(entry.channel);
    if (!provider) continue;
    const old = before.get(entry.id);
    const oldProvider = old ? socialPostProvider(old.channel) : null;
    const oldSamePiecePublished =
      sameMonth &&
      old?.status === "published" &&
      oldProvider === provider &&
      publishedPrimaryKey(old.id, oldProvider, old.format) ===
        publishedPrimaryKey(entry.id, provider, entry.format);
    // Parent already exists as a published/non-editable post with no unsent
    // copies yet: still create any newly added alsoOn destinations without
    // touching the published parent.
    if (
      old &&
      (blockedEntryIds.has(entry.id) || oldSamePiecePublished) &&
      !matchedPrimaryEntryIds.has(entry.id) &&
      !reconciledCopyEntryIds.has(entry.id)
    ) {
      if (entry.date >= today && entry.status !== "skipped") {
        const oldProvider = socialPostProvider(old.channel) ?? provider;
        const oldWantedIds = new Set(
          wantedVideoTargets(old, oldProvider, videoShapes).targets.map(
            (target) => videoCopyId(entry.id, target.name),
          ),
        );
        const nextWanted = wantedVideoTargets(entry, provider, videoShapes);
        for (const target of nextWanted.targets) {
          const copyId = videoCopyId(entry.id, target.name);
          if (
            oldWantedIds.has(copyId) ||
            blockedCopyKeys.has(videoCopyKey(entry.id, copyId))
          ) {
            continue;
          }
          const copyEntry = buildVideoCopyEntry(
            entry,
            provider,
            nextWanted.parentFormat,
            target,
          );
          ops.push({
            kind: "create",
            entryId: copyEntry.id,
            entry: copyEntry,
            provider: target.channel,
          });
        }
      }
      continue;
    }
    if (!upcoming(entry, today)) continue;
    if (
      matchedPrimaryEntryIds.has(entry.id) ||
      blockedEntryIds.has(entry.id) ||
      publishedEntryIds.has(entry.id)
    )
      continue;
    if (
      old &&
      (oldSamePiecePublished || (sameMonth && !materiallyChanged(old, entry)))
    )
      continue;
    matchedPrimaryEntryIds.add(entry.id);
    ops.push({ kind: "create", entryId: entry.id, entry, provider });
    const wanted = wantedVideoTargets(entry, provider, videoShapes);
    for (const target of wanted.targets) {
      const copyEntry = buildVideoCopyEntry(
        entry,
        provider,
        wanted.parentFormat,
        target,
      );
      if (!blockedCopyKeys.has(videoCopyKey(entry.id, copyEntry.id))) {
        ops.push({
          kind: "create",
          entryId: copyEntry.id,
          entry: copyEntry,
          provider: target.channel,
        });
      }
    }
  }
  return ops;
}

const CORE_PLANNING_META_KEYS = new Set([
  "id",
  "applyOpId",
  "applyCreateOpId",
  "textAuthored",
  "videoOf",
  "videoOfTalking",
]);

/**
 * The plan a post takes from its changed entry: when `baseEntry` is supplied,
 * delta-applies ONLY the fields that actually changed between `baseEntry` and
 * `entry` (including explicit removals) onto live `stored` planning so
 * unrelated production work on Social (e.g. presenter/voice) is preserved.
 * Core-owned tracking and copy-link metadata stay intact either way.
 */
function entryPlanning(
  entry: CmoCalendarEntry,
  stored: unknown,
  baseEntry?: CmoCalendarEntry,
  roleChange?: "promoteToPrimary" | "demoteToCopy",
) {
  const kept = socialPostPlanningSchema.safeParse(stored).data;
  const format = entry.videoOf
    ? entry.format
    : planEntryFormat({
        ...entry,
        channel: socialPostProvider(entry.channel) ?? entry.channel,
      });
  const parsed = socialPostPlanningSchema.parse({
    ...entry,
    format,
  });
  if (baseEntry && kept) {
    const baseFormat = baseEntry.videoOf
      ? baseEntry.format
      : planEntryFormat({
          ...baseEntry,
          channel: socialPostProvider(baseEntry.channel) ?? baseEntry.channel,
        });
    const baseParsed = socialPostPlanningSchema.parse({
      ...baseEntry,
      format: baseFormat,
    });
    const merged: Record<string, unknown> = { ...kept };
    const nextRecord = parsed as Record<string, unknown>;
    const baseRecord = baseParsed as Record<string, unknown>;
    const keys = new Set([
      ...Object.keys(baseRecord),
      ...Object.keys(nextRecord),
    ]);
    for (const key of keys) {
      if (CORE_PLANNING_META_KEYS.has(key)) continue;
      if (JSON.stringify(baseRecord[key]) !== JSON.stringify(nextRecord[key])) {
        if (nextRecord[key] === undefined) {
          delete merged[key];
        } else {
          merged[key] = nextRecord[key];
        }
      }
    }
    if (roleChange === "promoteToPrimary") {
      delete merged.videoOf;
      delete merged.videoOfTalking;
      merged.format = parsed.format;
      if (parsed.alsoOn === undefined) {
        delete merged.alsoOn;
      } else {
        merged.alsoOn = parsed.alsoOn;
      }
    } else if (roleChange === "demoteToCopy") {
      delete merged.alsoOn;
      merged.format = parsed.format;
      merged.videoOf = parsed.videoOf;
      if (parsed.videoOfTalking === undefined) {
        delete merged.videoOfTalking;
      } else {
        merged.videoOfTalking = parsed.videoOfTalking;
      }
    } else if (baseParsed.videoOfTalking !== parsed.videoOfTalking) {
      if (parsed.videoOfTalking === undefined) {
        delete merged.videoOfTalking;
      } else {
        merged.videoOfTalking = parsed.videoOfTalking;
      }
    }
    const nextVideoOf =
      roleChange === "promoteToPrimary"
        ? undefined
        : roleChange === "demoteToCopy"
          ? parsed.videoOf
          : kept.videoOf;
    return {
      ...(merged as typeof parsed),
      id: roleChange ? entry.id : (kept.id ?? entry.id),
      ...(kept.applyOpId !== undefined ? { applyOpId: kept.applyOpId } : {}),
      ...(kept.applyCreateOpId !== undefined
        ? { applyCreateOpId: kept.applyCreateOpId }
        : {}),
      ...(kept.textAuthored !== undefined
        ? { textAuthored: kept.textAuthored }
        : {}),
      ...(nextVideoOf !== undefined ? { videoOf: nextVideoOf } : {}),
    };
  }
  const fresh = Object.fromEntries(
    Object.entries(parsed).filter(([, value]) => value !== undefined),
  ) as typeof parsed;
  const fallbackVideoOf =
    roleChange === "promoteToPrimary"
      ? undefined
      : (fresh.videoOf ?? kept?.videoOf);
  const fallbackVideoOfTalking =
    roleChange === "promoteToPrimary"
      ? undefined
      : (fresh.videoOfTalking ?? kept?.videoOfTalking);
  return {
    ...fresh,
    id: roleChange ? entry.id : (kept?.id ?? entry.id),
    ...(kept?.applyOpId !== undefined ? { applyOpId: kept.applyOpId } : {}),
    ...(kept?.applyCreateOpId !== undefined
      ? { applyCreateOpId: kept.applyCreateOpId }
      : {}),
    ...(kept?.textAuthored !== undefined
      ? { textAuthored: kept.textAuthored }
      : {}),
    ...(fallbackVideoOf !== undefined ? { videoOf: fallbackVideoOf } : {}),
    ...(fallbackVideoOfTalking !== undefined
      ? { videoOfTalking: fallbackVideoOfTalking }
      : {}),
  };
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
      return op.rewrite === false
        ? `Updated the ${network} post "${title}" (post ${op.post.id}) for the new plan`
        : `Rewrote the ${network} post "${title}" (post ${op.post.id}) for the new plan; it is a draft again until its words are written`;
    case "create":
      return `Added a ${network} draft "${title}" (${createdPostId ? `post ${createdPostId}` : `entry ${op.entry.id}`}, for ${op.entry.date})`;
    case "swap":
      return `Replaced the ${op.post.provider} post "${title}" (post ${op.post.id}) with a ${network} ${op.entry.format} draft${createdPostId ? ` (post ${createdPostId})` : ""}`;
  }
}

export type CmoApplyOutcome =
  | { applied: true; receipts: string[]; refused: string[]; costUsd?: number }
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
  baseVersionId: string,
  sameMonth: boolean,
  op: CmoPlannedOp,
  opId: string,
  timeZone: string,
  expectedCopyRevisions?: Readonly<Record<string, number>>,
  expectedQuoteRevisions?: Readonly<Record<string, number>>,
  expectedFlaggedQuoteRevisions?: Readonly<Record<string, number>>,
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
    excludeBasePostId?: string,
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
            ...(excludeBasePostId ? { excludeBasePostId } : {}),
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
      const roleChange = op.promoteToPrimary
        ? "promoteToPrimary"
        : op.demoteToCopy
          ? "demoteToCopy"
          : undefined;
      const post = await planSocialPost({
        projectId,
        workspaceId,
        postId: op.post.id,
        revision: op.post.revision,
        planning: entryPlanning(
          op.entry,
          op.post.planning,
          op.baseEntry,
          roleChange,
        ),
        applyOpId: opId,
        rewrite: op.rewrite ?? true,
        ...(op.explicitText ? { text: op.explicitText } : {}),
        expectedCopyRevisions: expectedCopyRevisions ?? {},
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
        op.preferredConnectionId ?? null,
      );
      const post = await create(
        op.entry,
        op.provider,
        connectionId,
        baseVersionId,
        op.replacingPrimaryPostId,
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
        op.preferredConnectionId ??
          (op.provider === op.post.provider
            ? op.post.socialConnectionId
            : null),
      );
      if (
        !connectionId &&
        (op.provider !== op.post.provider ||
          op.post.socialConnectionId !== null)
      ) {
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
  const rewrite = op.kind === "update" ? String(op.rewrite ?? true) : "";
  const role =
    op.kind === "update"
      ? op.promoteToPrimary
        ? "promote"
        : op.demoteToCopy
          ? "demote"
          : ""
      : "";
  const explicitText = op.kind === "update" ? (op.explicitText ?? "") : "";
  const replacing =
    op.kind === "create" ? (op.replacingPrimaryPostId ?? "") : "";
  return `${op.kind}|${op.entryId}|${postId}|${revision}|${scheduledAt}|${provider}|${format}|${rewrite}|${role}|${explicitText}|${replacing}`;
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
  truncated: boolean;
};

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
    }
  }
  for (const [id, next] of nextById) {
    if (!baseById.has(id) && next.status !== "skipped") {
      added.push(`${label(next)} [${formatEntrySnapshot(next, state)}]`);
    }
  }
  const allTopKeys = [
    ...new Set([
      ...Object.keys(input.basePlan),
      ...Object.keys(input.candidatePlan),
    ]),
  ].filter((key) => !IGNORED_STRATEGY_DIFF_KEYS.has(key));
  const strategyFieldsChanged = allTopKeys.filter(
    (key) =>
      JSON.stringify((input.basePlan as Record<string, unknown>)[key]) !==
      JSON.stringify((input.candidatePlan as Record<string, unknown>)[key]),
  );
  const strategyFieldUpdates: Record<string, CmoSummaryFieldDiff> =
    Object.fromEntries(
      strategyFieldsChanged.map((key) => [
        key,
        {
          from: serializeSummaryValue(
            (input.basePlan as Record<string, unknown>)[key],
            state,
          ),
          to: serializeSummaryValue(
            (input.candidatePlan as Record<string, unknown>)[key],
            state,
          ),
        },
      ]),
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

async function loadEditableVideoCopies(
  marketingStrategyId: string,
  entryId: string,
  excludePostId?: string,
): Promise<CmoApplyPost[]> {
  return prisma.socialPost.findMany({
    where: {
      marketingStrategyId,
      ...(excludePostId ? { id: { not: excludePostId } } : {}),
      planning: { path: ["videoOf"], equals: entryId },
      status: { in: [...EDITABLE_SOCIAL_POST_STATUSES] },
      leaseToken: null,
    },
    orderBy: [{ id: "asc" }],
    select: APPLY_POST_SELECT,
  });
}

async function loadBaseStrategyAncestorIds(
  projectId: string,
  marketingStrategyId: string,
  targetMonth?: string,
): Promise<string[]> {
  const ancestors: string[] = [];
  const visited = new Set<string>([marketingStrategyId]);
  let currentId: string | null = marketingStrategyId;
  for (let depth = 0; depth < 50 && currentId; depth += 1) {
    const version: { plan: unknown } | null =
      await prisma.marketingStrategy.findFirst({
        where: { id: currentId, projectId },
        select: { plan: true },
      });
    const baseVersionId: string | undefined = cmoApplyLogOf(
      version?.plan,
    )?.baseVersionId;
    if (!baseVersionId || visited.has(baseVersionId)) break;
    visited.add(baseVersionId);
    if (targetMonth) {
      const ancestor = await prisma.marketingStrategy.findFirst({
        where: { id: baseVersionId, projectId },
        select: { plan: true },
      });
      const ancestorMonth = parseMarketingPlan(ancestor?.plan)?.month;
      if (ancestorMonth && ancestorMonth !== targetMonth) {
        break;
      }
    }
    ancestors.push(baseVersionId);
    currentId = baseVersionId;
  }
  return ancestors;
}

async function loadNonCanceledBasePostKeys(
  projectId: string,
  marketingStrategyId: string,
  candidateId: string,
  candidatePlan: MarketingStrategyPlan,
  basePlan: MarketingStrategyPlan,
  videoShapes: boolean,
): Promise<{
  entryIds: Set<string>;
  copyKeys: Set<string>;
  publishedEntryIds: Set<string>;
  inFlightEntryIds: Set<string>;
}> {
  const sameMonth =
    !basePlan.month ||
    !candidatePlan.month ||
    basePlan.month === candidatePlan.month;
  const ancestorIds = sameMonth
    ? await loadBaseStrategyAncestorIds(
        projectId,
        marketingStrategyId,
        candidatePlan.month || basePlan.month,
      )
    : [];
  const [rows, publishedDelivery] = await Promise.all([
    prisma.socialPost.findMany({
      where: {
        projectId,
        OR: [
          {
            marketingStrategyId,
            status: { notIn: ["CANCELED", "PUBLISHED"] },
          },
          ...(ancestorIds.length > 0
            ? [
                {
                  marketingStrategyId: { in: ancestorIds },
                  status: "PUBLISHING" as SocialPostStatus,
                },
              ]
            : []),
        ],
      },
      select: { status: true, provider: true, planning: true },
    }),
    loadScopedPublishedDelivery(prisma, {
      projectId,
      targetStrategyId: candidateId,
      targetPlan: candidatePlan,
      replacedStrategy: { id: marketingStrategyId, plan: basePlan },
    }),
  ]);
  const activeCandidateEntries = candidatePlan.calendar.filter(
    (entry) => entry.status !== "skipped",
  );
  const entryIds = new Set<string>();
  const copyKeys = new Set<string>();
  const publishedEntryIds = new Set<string>();
  const inFlightEntryIds = new Set<string>();
  const inFlightDelivery: ScopedPublishedDelivery = {
    primaryKeys: new Set<string>(),
    copyKeys: new Set<string>(),
  };
  for (const row of rows) {
    if (!sameMonth && row.status === "PUBLISHING") {
      continue;
    }
    if (
      (row.status === "FAILED" || row.status === "MISSED") &&
      (!sameMonth ||
        !failedOrMissedPostMatchesEntries(
          row,
          activeCandidateEntries,
          videoShapes,
        ))
    ) {
      continue;
    }
    const planning = socialPostPlanningSchema.safeParse(row.planning).data;
    if (!planning) continue;
    if (sameMonth && row.status === "PUBLISHING") {
      recordScopedDeliveryRow(inFlightDelivery, row);
    }
    if (planning.videoOf) {
      copyKeys.add(videoCopyKey(planning.videoOf, planning.id));
    } else {
      entryIds.add(planning.id);
    }
  }
  for (const entry of activeCandidateEntries) {
    const provider = socialPostProvider(entry.channel);
    if (!provider) continue;
    if (isEntryPublishedInDelivery(entry, publishedDelivery)) {
      entryIds.add(entry.id);
      publishedEntryIds.add(entry.id);
    } else if (isEntryPublishedInDelivery(entry, inFlightDelivery)) {
      entryIds.add(entry.id);
      inFlightEntryIds.add(entry.id);
    }
    const wanted = wantedVideoTargets(entry, provider, videoShapes);
    for (const target of wanted.targets) {
      const copyId = videoCopyId(entry.id, target.name);
      if (
        isCopyPublishedInDelivery(
          entry.id,
          copyId,
          target.channel,
          target.format,
          publishedDelivery,
        ) ||
        isCopyPublishedInDelivery(
          entry.id,
          copyId,
          target.channel,
          target.format,
          inFlightDelivery,
        )
      ) {
        copyKeys.add(videoCopyKey(entry.id, copyId));
      }
    }
  }
  return { entryIds, copyKeys, publishedEntryIds, inFlightEntryIds };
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
    previousAssistantReply?: string | null;
    /** Completed source reads from this turn (files, URLs, videos, emails) for grounding candidate values. */
    sourceExcerpts?: readonly CmoSourceReadExcerpt[];
    /** True when turn source reads could not be loaded or exceeded the verifier budget; fails closed. */
    sourceExcerptsTruncated?: boolean;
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
  const videoShapes = [...basePlan.calendar, ...nextPlan.calendar].some(
    (entry) => (entry.alsoOn?.length ?? 0) > 0,
  )
    ? await cusoPostsVideoShapes(candidate.projectId)
    : false;
  const candidateDigest = candidatePlanDigest(nextPlan);
  let authorizationCostUsd = 0;
  let authorizedOpKeys: string[] | null = null;
  let verifiedPostRevisions: Map<string, number> | null = null;
  let verifiedCopyRevisions: Map<string, Map<string, number>> | null = null;
  let verifiedQuoteRevisions: Map<string, Map<string, number>> | null = null;
  let verifiedFlaggedQuoteRevisions: Map<string, Map<string, number>> | null =
    null;
  if (input.ownerAuthorization) {
    const previewPosts = await prisma.socialPost.findMany({
      where: {
        marketingStrategyId: base.id,
        status: { in: [...UNPUBLISHED_POST_STATUSES] },
        leaseToken: null,
        OR: [{ scheduledAt: null }, { scheduledAt: { gte: now } }],
      },
      orderBy: [{ scheduledAt: "asc" }, { id: "asc" }],
      select: APPLY_POST_SELECT,
    });
    const previewExisting = await loadNonCanceledBasePostKeys(
      candidate.projectId,
      base.id,
      input.candidateId,
      nextPlan,
      basePlan,
      videoShapes,
    );
    const previewOps = cmoChangeOps({
      base: basePlan.calendar,
      candidate: nextPlan.calendar,
      posts: previewPosts,
      existingEntryIds: previewExisting.entryIds,
      existingCopyKeys: previewExisting.copyKeys,
      publishedEntryIds: previewExisting.publishedEntryIds,
      inFlightEntryIds: previewExisting.inFlightEntryIds,
      sameMonth,
      videoShapes,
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
        const copies = await loadEditableVideoCopies(
          base.id,
          previewOp.entryId,
          previewOp.post.id,
        );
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
    const verdict = await (
      input.ownerAuthorization.verify ?? ownerChatAuthorizesCandidate
    )({
      ownerMessage: input.ownerAuthorization.ownerMessage,
      previousAssistantReply: input.ownerAuthorization.previousAssistantReply,
      sourceExcerpts: input.ownerAuthorization.sourceExcerpts,
      sourceExcerptsTruncated: input.ownerAuthorization.sourceExcerptsTruncated,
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
  const posts = await prisma.socialPost.findMany({
    where: {
      marketingStrategyId: base.id,
      status: { in: [...UNPUBLISHED_POST_STATUSES] },
      leaseToken: null,
      OR: [{ scheduledAt: null }, { scheduledAt: { gte: now } }],
    },
    orderBy: [{ scheduledAt: "asc" }, { id: "asc" }],
    select: APPLY_POST_SELECT,
  });
  const existing = await loadNonCanceledBasePostKeys(
    candidate.projectId,
    base.id,
    input.candidateId,
    nextPlan,
    basePlan,
    videoShapes,
  );
  const ops = cmoChangeOps({
    base: basePlan.calendar,
    candidate: nextPlan.calendar,
    posts,
    existingEntryIds: existing.entryIds,
    existingCopyKeys: existing.copyKeys,
    publishedEntryIds: existing.publishedEntryIds,
    inFlightEntryIds: existing.inFlightEntryIds,
    sameMonth,
    videoShapes,
    timeZone,
    now,
  });
  const receipts: string[] = [];
  const refused: string[] = [];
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
        const copies = await loadEditableVideoCopies(
          base.id,
          planned.entryId,
          planned.post.id,
        );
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
    // If a swap, primary promotion, or main create op is refused (e.g.
    // disconnected target network or invalid text), never cancel/demote the
    // paired source primary or touch its linked videoOf copies either. A
    // refused role-change prerequisite leaves the source intact and rolls back
    // so the unfulfilled candidate stays pending instead of approving half-done.
    const refusedSwapEntryIds = new Set<string>();
    const refusedCreateEntryIds = new Set<string>();
    let refusedPrerequisiteReason: string | null = null;
    const recordPrimaryRefusal = (op: CmoPlannedOp, reason: string) => {
      if (op.kind === "swap") {
        refusedSwapEntryIds.add(op.entryId);
      } else if (op.kind === "update" && op.promoteToPrimary) {
        refusedSwapEntryIds.add(op.entryId);
        refusedPrerequisiteReason ??= reason;
      } else if (op.kind === "update" && op.demoteToCopy) {
        refusedPrerequisiteReason ??= reason;
      } else if (op.kind === "create" && !op.entry.videoOf) {
        refusedCreateEntryIds.add(op.entryId);
        if (op.replacingPrimaryPostId) {
          refusedPrerequisiteReason ??= reason;
        }
      }
    };
    for (const planned of ops) {
      const linkedParentId =
        "post" in planned ? planningOf(planned.post)?.videoOf : undefined;
      if (
        linkedParentId &&
        (planned.kind === "cancel" ||
          planned.kind === "move" ||
          planned.kind === "update") &&
        (refusedSwapEntryIds.has(linkedParentId) ||
          refusedCreateEntryIds.has(linkedParentId))
      ) {
        const reason = refusedSwapEntryIds.has(linkedParentId)
          ? "the main post swap was refused"
          : "the main post create was refused";
        refused.push(
          `${cmoApplyReceipt(planned, timeZone)}: not done, ${reason}`,
        );
        continue;
      }
      const pairedPrimaryRootId =
        "post" in planned && !linkedParentId
          ? (planningOf(planned.post)?.id ??
            (planned.kind === "update" && planned.demoteToCopy
              ? planned.entry.videoOf
              : planned.entryId))
          : undefined;
      if (
        pairedPrimaryRootId &&
        (planned.kind === "cancel" ||
          planned.kind === "move" ||
          (planned.kind === "update" && planned.demoteToCopy)) &&
        (refusedSwapEntryIds.has(pairedPrimaryRootId) ||
          refusedCreateEntryIds.has(pairedPrimaryRootId))
      ) {
        const reason = refusedSwapEntryIds.has(pairedPrimaryRootId)
          ? "the replacement primary promotion was refused"
          : "the replacement primary create was refused";
        refused.push(
          `${cmoApplyReceipt(planned, timeZone)}: not done, ${reason}`,
        );
        continue;
      }
      if (
        planned.kind === "create" &&
        planned.entry.videoOf &&
        (refusedSwapEntryIds.has(planned.entry.videoOf) ||
          refusedCreateEntryIds.has(planned.entry.videoOf))
      ) {
        const reason = refusedSwapEntryIds.has(planned.entry.videoOf)
          ? "the main post swap was refused"
          : "the main post create was refused";
        refused.push(
          `${cmoApplyReceipt(planned, timeZone)}: not done, ${reason}`,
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
              await loadEditableVideoCopies(base.id, op.entryId, op.post.id)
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
        recordPrimaryRefusal(op, oversizeReason);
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
        recordPrimaryRefusal(op, reason);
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
          op,
          logged.opId,
          timeZone,
          expectedCopyRevisions,
          expectedQuoteRevisions,
          expectedFlaggedQuoteRevisions,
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
        receipts.push(cmoApplyReceipt(op, timeZone, after?.postId));
      } catch (error) {
        if (!isRefusal(error)) throw error;
        const reason = error instanceof Error ? error.message : "refused";
        recordPrimaryRefusal(op, reason);
        await recordCmoApplyOp(input.candidateId, {
          ...logged,
          state: "refused",
          reason: reason.slice(0, 400),
        });
        refused.push(`${cmoApplyReceipt(op, timeZone)}: not done, ${reason}`);
      }
    }
    if (refusedPrerequisiteReason) {
      throw new Error(refusedPrerequisiteReason);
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
  return {
    applied: true,
    receipts,
    refused,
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
  if (
    !row ||
    !workspace ||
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

const MIN_OWNER_CHANGE_CONFIDENCE = 0.8;
const OWNER_CHANGE_JEV_TIMEOUT_MS = 4_000;
/** Matches `startTurn` CHAT message limit so no valid owner constraint is ever silently dropped. */
const MAX_OWNER_CHAT_MESSAGE_CHARS = 20_000;
const MAX_PROPOSED_CHANGE_CHARS = 4_000;
/** Matches persisted `SokoBotTurn.finalAnswer` limit (50,000 chars); fail closed instead of clipping. */
const MAX_PREVIOUS_ASSISTANT_REPLY_CHARS = 50_000;

const OWNER_CHANGE_QUESTIONS = {
  asksToApplyChange: {
    type: "boolean" as const,
    instructions:
      "Read ownerMessage (and previousAssistantReply if present, when ownerMessage refers back to options or a proposal the assistant just presented). Answer yes ONLY if ownerMessage clearly instructs, asks, or confirms the assistant to make or apply a change to the marketing strategy, calendar, schedule, or upcoming posts now. Answer no if ownerMessage is only asking for ideas, options, suggestions, advice, feedback, a status check, a report, or a draft/proposal to review before anything changes.",
  },
  matchesOwnerRequest: {
    type: "boolean" as const,
    instructions:
      "Compare proposedChange against what ownerMessage (together with previousAssistantReply if ownerMessage picks an offered option) actually asked to change. Answer yes ONLY if proposedChange carries out what the owner asked to change without adding major unrequested changes or changing things the owner asked to leave alone or only asked about. Answer no if proposedChange goes materially beyond what the owner asked or initiates an unrequested change.",
  },
};

export interface OwnerChangeIntentInput {
  ownerMessage: string;
  proposedChange: string;
  previousAssistantReply?: string | null;
}

export interface OwnerChangeIntentResult {
  approved: boolean;
  costUsd: number;
  reason?: string;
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
  try {
    const { answers, costUsd } = await evaluate({
      state: {
        ownerMessage,
        proposedChange,
        ...(previousAssistantReply ? { previousAssistantReply } : {}),
      },
      questions: OWNER_CHANGE_QUESTIONS,
      timeoutMs: OWNER_CHANGE_JEV_TIMEOUT_MS,
    });
    const asks = answers.get("asksToApplyChange");
    const matches = answers.get("matchesOwnerRequest");
    const asksProb = asks?.type === "boolean" ? asks.probability : 0;
    const matchesProb = matches?.type === "boolean" ? matches.probability : 0;
    if (
      asksProb >= MIN_OWNER_CHANGE_CONFIDENCE &&
      matchesProb >= MIN_OWNER_CHANGE_CONFIDENCE
    ) {
      return { approved: true, costUsd };
    }
    return {
      approved: false,
      costUsd,
      reason:
        asksProb < MIN_OWNER_CHANGE_CONFIDENCE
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

const MAX_SOURCE_EXCERPTS = 12;
const MAX_SOURCE_EXCERPT_CHARS = 24_000;
const MAX_TOTAL_SOURCE_EXCERPTS_CHARS = 40_000;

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

export type CmoSourceReadExcerpt = {
  tool: string;
  target?: string;
  content: string;
};

export type CmoTurnSourceExcerpts = {
  excerpts: CmoSourceReadExcerpt[];
  truncated: boolean;
};

const CANDIDATE_AUTH_QUESTIONS = {
  candidateMatchesOwnerRequest: {
    type: "boolean" as const,
    instructions:
      "Compare ownerMessage (plus previousAssistantReply if confirming an offered option, and sourceExcerpts if sources were read) against candidateSummary, which lists the post operations and calendar/strategy diffs Core will apply. Answer yes if candidateSummary stays within what ownerMessage asked for, with no unrequested removals, contradicted constraints, or off-topic edits. Authorized actions include: updating only the affected strategy fields and upcoming posts (even if the source lists other details or the owner used plural wording); adding drafts or updating posts on active channels with reasonable upcoming dates, times, and copy to fulfill a video, link, launch, or proof request (treat a chosen calendar date as matching a relative day/week unless it contradicts an explicit calendar date); and resetting rewritten posts to draft. Answer no ONLY if candidateSummary: contradicts an explicit number, price, calendar date, channel, or constraint stated in ownerMessage or sourceExcerpts; cancels, removes, or skips an existing post or drops a channel the owner did not ask to remove; changes channel cadences or edits unrelated off-topic posts or fields; or makes major unrequested changes outside the owner's topic.",
  },
  candidateFactsGrounded: {
    type: "boolean" as const,
    instructions:
      "Check ONLY concrete factual figures and claims (prices, dollar amounts, percentages, statistics, metrics, quotes) newly added or changed in candidateSummary. Ignore unchanged existing text kept from 'from', old replaced 'from' values, dates, times, schedules, IDs, formats, channels, and normal marketing copy phrasing. When ownerMessage states the changed fact directly without referencing an external URL, video, or file, no sourceExcerpts are needed. Answer yes if every newly added or changed price, percentage, statistic, metric, or factual claim in candidateSummary is stated in ownerMessage, confirmed from previousAssistantReply, or supported in substance by sourceExcerpts (or if candidateSummary introduces no new prices, percentages, metrics, or factual claims). Answer no ONLY if candidateSummary changes or introduces a specific price, percentage, statistic, metric, or factual claim that contradicts ownerMessage or sourceExcerpts, or supplies a specific price, percentage, or metric for a URL, video, or file referenced in ownerMessage when sourceExcerpts is absent or does not contain that value.",
  },
};

export interface OwnerCandidateAuthInput {
  ownerMessage: string;
  previousAssistantReply?: string | null;
  sourceExcerpts?: readonly CmoSourceReadExcerpt[];
  sourceExcerptsTruncated?: boolean;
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
        "the referenced source material could not be verified automatically; it waits for their approval",
    };
  }
  const sourceExcerpts = (input.sourceExcerpts ?? []).filter(
    (item) => item.content.trim().length > 0,
  );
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
    if (excerpt.content.length > MAX_SOURCE_EXCERPT_CHARS) {
      return {
        approved: false,
        costUsd: 0,
        reason:
          "the referenced source material is too large to verify automatically; it waits for their approval",
      };
    }
    totalSourceChars += excerpt.content.length;
    if (totalSourceChars > MAX_TOTAL_SOURCE_EXCERPTS_CHARS) {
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
  try {
    const { answers, costUsd } = await evaluate({
      state: {
        ownerMessage,
        ...(previousAssistantReply ? { previousAssistantReply } : {}),
        ...(sourceExcerpts.length > 0 ? { sourceExcerpts } : {}),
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
      matchProb >= MIN_OWNER_CHANGE_CONFIDENCE &&
      groundedProb >= MIN_OWNER_CHANGE_CONFIDENCE
    ) {
      return { approved: true, costUsd };
    }
    return {
      approved: false,
      costUsd,
      reason:
        matchProb < MIN_OWNER_CHANGE_CONFIDENCE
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
      "query",
    ]) {
      const value = record[key];
      if (typeof value === "string" && value.trim()) {
        return value.trim().slice(0, 300);
      }
    }
  }
  if (result && typeof result === "object" && !Array.isArray(result)) {
    const sources = (result as { sources?: unknown }).sources;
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
 * Completed source reads (files, webpages, videos, emails, tables, chats)
 * fetched in the current turn so candidate verification can check concrete
 * values against the actual referenced source instead of trusting them blindly.
 */
export async function loadTurnSourceExcerpts(
  turnId: string,
): Promise<CmoTurnSourceExcerpts> {
  const rows = await prisma.sokoBotToolCall.findMany({
    where: {
      turnId,
      status: "COMPLETED",
      capability: { in: [...CMO_SOURCE_READ_CAPABILITIES] },
    },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    select: {
      capability: true,
      input: true,
      result: true,
    },
  });
  const excerpts: CmoSourceReadExcerpt[] = [];
  let totalChars = 0;
  let truncated = false;
  for (const row of rows) {
    if (hasSourceResultTruncation(row.result)) {
      truncated = true;
      break;
    }
    const content = sourceReadContent(row.result);
    if (!content) continue;
    if (
      excerpts.length >= MAX_SOURCE_EXCERPTS ||
      content.length > MAX_SOURCE_EXCERPT_CHARS ||
      totalChars + content.length > MAX_TOTAL_SOURCE_EXCERPTS_CHARS
    ) {
      truncated = true;
      break;
    }
    const target = sourceReadTarget(row.input, row.result);
    excerpts.push({
      tool: row.capability,
      ...(target ? { target } : {}),
      content,
    });
    totalChars += content.length;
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
