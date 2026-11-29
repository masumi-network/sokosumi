import { randomUUID } from "node:crypto";
import { Prisma } from "@sokosumi/database";
import {
  type CmoApplyOp,
  type CmoCalendarEntry,
  socialPostPlanningSchema,
} from "@sokosumi/soko-bot";
import { jsonInput } from "@/helpers/prisma-json";
import prisma from "@/lib/db/prisma";
import { evaluateWithJev } from "@/lib/soko-bot/jev";
import { BACKGROUND_RUN_CLIENT_TURN_PREFIX } from "@/lib/soko-bot/turn-model";
import {
  beginCmoChangeApply,
  cmoApplyLogOf,
  commitCmoChangeApply,
  recordCmoApplyOp,
  setCmoApplyState,
  staleCmoApplies,
} from "@/services/cmo-change-apply.service";
import {
  cmoStrategyStepTurn,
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
  status: string;
  provider: string;
  scheduledAt: Date | null;
  timezone?: string | null;
  text: string;
  media?: unknown;
  planning: unknown;
  socialConnectionId: string | null;
  scheduledByUserId?: string | null;
  scheduledByCoworkerId?: string | null;
  nextAttemptAt?: Date | null;
  revision: number;
}

const APPLY_POST_SELECT = {
  id: true,
  status: true,
  provider: true,
  scheduledAt: true,
  timezone: true,
  text: true,
  media: true,
  planning: true,
  socialConnectionId: true,
  scheduledByUserId: true,
  scheduledByCoworkerId: true,
  nextAttemptAt: true,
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

function worded(left: CmoCalendarEntry, right: CmoCalendarEntry): boolean {
  return WORDED_FIELDS.some(
    (field) => JSON.stringify(left[field]) !== JSON.stringify(right[field]),
  );
}

/**
 * What the new calendar changes on the upcoming posts, entry by entry
 * against the approved calendar: an entry gone or skipped cancels its post
 * (and its video's copies on other networks); another network or format
 * swaps it for a new post; another day or time moves it (copies too);
 * other words rewrite it; a new entry on a social network adds a draft.
 * Posts already out, or on no entry of the approved month, are left alone.
 */
export function cmoChangeOps(input: {
  base: CmoCalendarEntry[];
  candidate: CmoCalendarEntry[];
  posts: CmoApplyPost[];
  timeZone: string;
  now: Date;
}): CmoPlannedOp[] {
  const today = input.now.toISOString().slice(0, 10);
  const before = new Map(input.base.map((entry) => [entry.id, entry]));
  const after = new Map(input.candidate.map((entry) => [entry.id, entry]));
  const copiesOf = new Map<string, CmoApplyPost[]>();
  const mains: CmoApplyPost[] = [];
  for (const post of input.posts) {
    const planning = planningOf(post);
    if (planning?.videoOf)
      copiesOf.set(planning.videoOf, [
        ...(copiesOf.get(planning.videoOf) ?? []),
        post,
      ]);
    else mains.push(post);
  }
  const ops: CmoPlannedOp[] = [];
  for (const post of mains) {
    const entryId = planningOf(post)?.id;
    const old = entryId ? before.get(entryId) : undefined;
    if (!entryId || !old || !upcoming(old, today)) continue;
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
  for (const entry of input.candidate) {
    const provider = socialPostProvider(entry.channel);
    if (before.has(entry.id) || !provider || !upcoming(entry, today)) continue;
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

/** The owner-facing line for one applied op: what Core did, never more. */
export function cmoApplyReceipt(op: CmoPlannedOp, timeZone: string): string {
  const network = "provider" in op ? op.provider : op.post.provider;
  const title =
    "entry" in op
      ? op.entry.title
      : (planningOf(op.post)?.title ?? op.post.text.slice(0, 60));
  switch (op.kind) {
    case "cancel":
      return `Canceled the ${network} post "${title}" (${dayOf(op.post.scheduledAt, timeZone)})`;
    case "move":
      return `Moved the ${network} post "${title}" from ${dayOf(op.post.scheduledAt, timeZone)} to ${dayOf(op.scheduledAt, timeZone)}`;
    case "update":
      return `Rewrote the ${network} post "${title}" for the new plan; it is a draft again until its words are written`;
    case "create":
      return `Added a ${network} draft "${title}" for ${op.entry.date}`;
    case "swap":
      return `Replaced the ${op.post.provider} post "${title}" with a ${network} ${op.entry.format} draft`;
  }
}

export type CmoApplyOutcome =
  | { applied: true; receipts: string[]; refused: string[] }
  | { applied: false; reason: string };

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
  });
}

async function runOp(
  scope: ApplyScope,
  candidateId: string,
  op: CmoPlannedOp,
  opId: string,
  timeZone: string,
): Promise<CmoApplyOp["after"]> {
  const { projectId, workspaceId, userId, organizationId } = scope;
  const base = { projectId, workspaceId, userId };
  const create = async (entry: CmoCalendarEntry, provider: string) => {
    const connection = await prisma.projectSocialConnection.findFirst({
      where: { projectId, provider, status: "active" },
      orderBy: { createdAt: "asc" },
      select: { id: true },
    });
    const at = plannedAt(entry, timeZone);
    if (!at) throw new Error(`${entry.id} has no time to plan at`);
    return createPlannedSocialPost({
      ...base,
      organizationId,
      marketingStrategyId: candidateId,
      provider,
      socialConnectionId: connection?.id ?? null,
      plannedAt: at,
      timezone: timeZone,
      planning: entryPlanning(entry, null),
      applyOpId: opId,
    });
  };
  switch (op.kind) {
    case "cancel": {
      const post = await cancelSocialPost({
        ...base,
        postId: op.post.id,
        revision: op.post.revision,
      });
      return { revision: post.revision, postId: null };
    }
    case "move": {
      const post =
        op.post.status === "SCHEDULED"
          ? await scheduleSocialPost({
              ...base,
              organizationId,
              postId: op.post.id,
              scheduledAt: op.scheduledAt,
              revision: op.post.revision,
            })
          : await updateSocialPost({
              ...base,
              organizationId,
              postId: op.post.id,
              scheduledAt: op.scheduledAt,
              revision: op.post.revision,
            });
      return { revision: post.revision, postId: null };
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
                  revision: copy.prior.revision,
                },
                revision: copy.revision,
              })),
            }
          : {}),
      };
    }
    case "create": {
      const post = await create(op.entry, op.provider);
      return {
        revision: null,
        postId: post.id,
        createdRevision: post.revision,
      };
    }
    case "swap": {
      const made = await create(op.entry, op.provider);
      try {
        const old = await cancelSocialPost({
          ...base,
          postId: op.post.id,
          revision: op.post.revision,
        });
        return {
          revision: old.revision,
          postId: made.id,
          createdRevision: made.revision,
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
}

function planningApplyOpId(planning: unknown): string | null {
  return socialPostPlanningSchema.safeParse(planning).data?.applyOpId ?? null;
}

async function restoreCopyState(
  postId: string,
  expectedRevision: number,
  priorState: {
    status: string;
    media: string;
    planning: string | null;
    scheduledByUserId: string | null;
    scheduledByCoworkerId: string | null;
    nextAttemptAt: string | null;
    revision: number;
  },
  requireOpId: string | null,
): Promise<number | null> {
  const current = await prisma.socialPost.findUnique({
    where: { id: postId },
    select: { revision: true, planning: true },
  });
  if (!current || current.revision !== expectedRevision) return null;
  if (requireOpId && planningApplyOpId(current.planning) !== requireOpId) {
    return null;
  }
  const updated = await prisma.socialPost.updateMany({
    where: { id: postId, revision: current.revision },
    data: {
      status: priorState.status as "DRAFT" | "NEEDS_APPROVAL" | "SCHEDULED",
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
      revision: { increment: 1 },
    },
  });
  return updated.count === 1 ? current.revision + 1 : null;
}

/** A post the op changed, back as it was, only if nothing else wrote it since. */
async function undoOp(
  scope: RollbackScope,
  op: CmoApplyOp,
  chained: Map<string, ChainedRevision>,
): Promise<NonNullable<CmoApplyOp["undone"]>> {
  const undoneCopies: { postId: string; revision: number }[] = [];

  // 1. Cancel any created replacement/new draft (resolved by after.postId or durable applyCreateOpId),
  //    strictly at its initial created revision so a later owner edit is never canceled.
  if (op.kind === "create" || op.kind === "swap") {
    const madePost = op.after?.postId
      ? await prisma.socialPost.findUnique({
          where: { id: op.after.postId },
          select: { id: true, revision: true, status: true },
        })
      : await prisma.socialPost.findFirst({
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
      if (scope.userId) {
        await cancelSocialPost({
          projectId: scope.projectId,
          workspaceId: scope.workspaceId,
          userId: scope.userId,
          postId: madePost.id,
          revision: expectedCreatedRev,
        });
      } else {
        await prisma.socialPost.updateMany({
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
          copy.postId,
          expectedCopyRev,
          copy.prior,
          null,
        );
        if (restoredCopyRev !== null) {
          chained.set(copy.postId, {
            fromPrior: copy.prior.revision,
            current: restoredCopyRev,
          });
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
          copyPrior.postId,
          expectedCopyRev,
          copyPrior,
          op.opId,
        );
        if (restoredCopyRev !== null) {
          chained.set(copyPrior.postId, {
            fromPrior: copyPrior.revision,
            current: restoredCopyRev,
          });
          undoneCopies.push({
            postId: copyPrior.postId,
            revision: restoredCopyRev,
          });
        }
      }
    }
  }

  // 3. Restore the main post if this op touched one and nothing external wrote it since.
  if (!op.postId || !op.prior) {
    return {
      revision: null,
      ...(undoneCopies.length > 0 ? { copies: undoneCopies } : {}),
    };
  }
  const current = await prisma.socialPost.findUnique({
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
    return {
      revision: null,
      ...(undoneCopies.length > 0 ? { copies: undoneCopies } : {}),
    };
  }

  const written = op.after?.revision ?? null;
  if (written !== null) {
    const expectedRev = expectedLiveRevision(op.postId, written, chained);
    if (current.revision !== expectedRev) {
      return {
        revision: null,
        ...(undoneCopies.length > 0 ? { copies: undoneCopies } : {}),
      };
    }
  } else {
    // Unsettled "intent" crash: prove this op owns the single revision increment
    // so recovery never clobbers a later human edit.
    const expectedIntentRev = expectedLiveRevision(
      op.postId,
      op.prior.revision + 1,
      chained,
    );
    if (current.revision !== expectedIntentRev) {
      return {
        revision: null,
        ...(undoneCopies.length > 0 ? { copies: undoneCopies } : {}),
      };
    }
    const ownedByOp =
      op.kind === "update"
        ? planningApplyOpId(current.planning) === op.opId
        : op.kind === "move"
          ? Boolean(op.targetScheduledAt) &&
            current.scheduledAt?.toISOString() === op.targetScheduledAt &&
            current.text === op.prior.text &&
            current.status === op.prior.status
          : op.kind === "cancel" || op.kind === "swap"
            ? current.status === "CANCELED"
            : false;
    if (!ownedByOp) {
      return {
        revision: null,
        ...(undoneCopies.length > 0 ? { copies: undoneCopies } : {}),
      };
    }
  }

  let restoredRevision: number | null = null;
  if (current.status === "CANCELED") {
    if (scope.userId) {
      try {
        const restored = await restoreCanceledSocialPost({
          projectId: scope.projectId,
          workspaceId: scope.workspaceId,
          organizationId: scope.organizationId,
          userId: scope.userId,
          postId: op.postId,
          revision: current.revision,
          status: op.prior.status as "DRAFT" | "NEEDS_APPROVAL" | "SCHEDULED",
          scheduledAt: op.prior.scheduledAt
            ? new Date(op.prior.scheduledAt)
            : null,
          ...(op.prior.timezone ? { timezone: op.prior.timezone } : {}),
        });
        restoredRevision = restored.revision;
      } catch (error) {
        // If a scheduled slot passed (400) or a connection disconnected (409/422) while
        // crashed, restore as a DRAFT instead of leaving the post canceled and wedging recovery.
        const status = (error as { status?: unknown } | null)?.status;
        if (
          op.prior.status !== "SCHEDULED" ||
          (status !== 400 && status !== 409 && status !== 422)
        )
          throw error;
        const restored = await restoreCanceledSocialPost({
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
        });
        restoredRevision = restored.revision;
      }
    } else {
      const updated = await prisma.socialPost.updateMany({
        where: { id: op.postId, revision: current.revision },
        data: {
          status: op.prior.status as "DRAFT" | "NEEDS_APPROVAL" | "SCHEDULED",
          canceledAt: null,
          scheduledAt: op.prior.scheduledAt
            ? new Date(op.prior.scheduledAt)
            : null,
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
      planning:
        op.prior.planning !== null
          ? jsonInput(JSON.parse(op.prior.planning))
          : Prisma.DbNull,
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
    const updated = await prisma.socialPost.updateMany({
      where: { id: op.postId, revision: current.revision },
      data,
    });
    if (updated.count === 1) restoredRevision = current.revision + 1;
  }

  if (restoredRevision !== null) {
    chained.set(op.postId, {
      fromPrior: op.prior.revision,
      current: restoredRevision,
    });
  }
  return {
    revision: restoredRevision,
    ...(undoneCopies.length > 0 ? { copies: undoneCopies } : {}),
  };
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
    const undone = await undoOp(scope, op, chained);
    await recordCmoApplyOp(candidateId, { ...op, undone });
  }
  await setCmoApplyState(candidateId, "undone");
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
  const started = await beginCmoChangeApply({
    candidateId: input.candidateId,
    baseVersionId: input.expectedBase?.versionId ?? base.id,
    baseUpdatedAt:
      input.expectedBase?.updatedAt ?? base.updatedAt.toISOString(),
    actorUserId: input.userId,
    now,
  });
  if (!started.started) return { applied: false, reason: started.reason };
  const scope: ApplyScope = {
    projectId: candidate.projectId,
    workspaceId: workspace.id,
    organizationId: workspace.organizationId,
    userId: input.userId,
  };
  const timeZone = await planTimeZone(candidate.projectId);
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
  const ops = cmoChangeOps({
    base: basePlan.calendar,
    candidate: nextPlan.calendar,
    posts,
    timeZone,
    now,
  });
  const receipts: string[] = [];
  const refused: string[] = [];
  try {
    // A post touched by an earlier op (e.g. move then rewrite) is re-read whole
    // before its next op so prior captures its exact post-move fields and revision.
    const touchedPostIds = new Set<string>();
    for (const planned of ops) {
      let op = planned;
      if ("post" in planned && touchedPostIds.has(planned.post.id)) {
        const fresh = await prisma.socialPost.findUnique({
          where: { id: planned.post.id },
          select: APPLY_POST_SELECT,
        });
        if (fresh) {
          op = { ...planned, post: fresh };
        }
      }
      const copyPriors =
        op.kind === "update"
          ? (
              await prisma.socialPost.findMany({
                where: {
                  marketingStrategyId: base.id,
                  planning: { path: ["videoOf"], equals: op.entryId },
                  status: { in: [...UNPUBLISHED_POST_STATUSES] },
                  leaseToken: null,
                },
                select: APPLY_POST_SELECT,
              })
            ).map(copyPriorOf)
          : [];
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
        state: "intent",
      };
      await recordCmoApplyOp(input.candidateId, logged);
      try {
        const after = await runOp(
          scope,
          input.candidateId,
          op,
          logged.opId,
          timeZone,
        );
        if ("post" in op) touchedPostIds.add(op.post.id);
        for (const copy of after?.copies ?? []) touchedPostIds.add(copy.postId);
        await recordCmoApplyOp(input.candidateId, {
          ...logged,
          state: "done",
          after,
        });
        receipts.push(cmoApplyReceipt(op, timeZone));
      } catch (error) {
        if (!isRefusal(error)) throw error;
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
    };
  }
  return { applied: true, receipts, refused };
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
 * Jev failure or low confidence fails closed and leaves the change pending.
 */
export async function ownerChatRequestsChange(
  input: OwnerChangeIntentInput,
  evaluate: typeof evaluateWithJev = evaluateWithJev,
): Promise<OwnerChangeIntentResult> {
  const ownerMessage = input.ownerMessage.trim().slice(0, 2_000);
  const proposedChange = input.proposedChange.trim().slice(0, 1_000);
  if (!ownerMessage || !proposedChange) {
    return {
      approved: false,
      costUsd: 0,
      reason: "the owner's message did not ask to apply a change",
    };
  }
  const previousAssistantReply =
    input.previousAssistantReply?.trim().slice(0, 1_500) || null;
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
