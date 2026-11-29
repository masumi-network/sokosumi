import { randomUUID } from "node:crypto";
import {
  type CmoApplyOp,
  type CmoCalendarEntry,
  socialPostPlanningSchema,
} from "@sokosumi/soko-bot";
import prisma from "@/lib/db/prisma";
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
  text: string;
  planning: unknown;
  socialConnectionId: string | null;
  revision: number;
}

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
    text: post.text,
    planning: post.planning == null ? null : JSON.stringify(post.planning),
    socialConnectionId: post.socialConnectionId,
    revision: post.revision,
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
      return { revision: post.revision, postId: null };
    }
    case "create": {
      const post = await create(op.entry, op.provider);
      return { revision: null, postId: post.id };
    }
    case "swap": {
      const made = await create(op.entry, op.provider);
      const old = await cancelSocialPost({
        ...base,
        postId: op.post.id,
        revision: op.post.revision,
      });
      return { revision: old.revision, postId: made.id };
    }
  }
}

/** A post the op changed, back as it was, only if nothing else wrote it since. */
async function undoOp(scope: ApplyScope, op: CmoApplyOp): Promise<void> {
  const base = {
    projectId: scope.projectId,
    workspaceId: scope.workspaceId,
    userId: scope.userId,
  };
  const made = op.after?.postId;
  if (made) {
    const post = await prisma.socialPost.findUnique({
      where: { id: made },
      select: { revision: true, status: true },
    });
    if (post && post.status !== "CANCELED")
      await cancelSocialPost({
        ...base,
        postId: made,
        revision: post.revision,
      });
  }
  if (!op.postId || !op.prior) return;
  const current = await prisma.socialPost.findUnique({
    where: { id: op.postId },
    select: { revision: true, status: true },
  });
  const written = op.after?.revision ?? null;
  if (!current || current.revision === op.prior.revision) return;
  if (written !== null && current.revision !== written) return;
  if (current.status === "CANCELED") {
    await restoreCanceledSocialPost({
      ...base,
      organizationId: scope.organizationId,
      postId: op.postId,
      revision: current.revision,
      status: op.prior.status as "DRAFT" | "NEEDS_APPROVAL" | "SCHEDULED",
      scheduledAt: op.prior.scheduledAt ? new Date(op.prior.scheduledAt) : null,
    });
    return;
  }
  await prisma.socialPost.updateMany({
    where: { id: op.postId, revision: current.revision },
    data: {
      status: op.prior.status as "DRAFT" | "NEEDS_APPROVAL" | "SCHEDULED",
      scheduledAt: op.prior.scheduledAt ? new Date(op.prior.scheduledAt) : null,
      text: op.prior.text,
      planning: op.prior.planning ? JSON.parse(op.prior.planning) : undefined,
      socialConnectionId: op.prior.socialConnectionId,
      revision: { increment: 1 },
    },
  });
}

async function rollBack(scope: ApplyScope, candidateId: string): Promise<void> {
  await setCmoApplyState(candidateId, "undoing");
  const version = await prisma.marketingStrategy.findUnique({
    where: { id: candidateId },
    select: { plan: true },
  });
  const ops = cmoApplyLogOf(version?.plan)?.ops ?? [];
  for (const op of [...ops].reverse())
    if (op.state !== "refused") await undoOp(scope, op);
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
  const base = await prisma.marketingStrategy.findFirst({
    where: { projectId: candidate.projectId, approvedAt: { not: null } },
    select: { id: true, plan: true, updatedAt: true },
  });
  const basePlan = parseMarketingPlan(base?.plan);
  const nextPlan = parseMarketingPlan(candidate.plan);
  if (!base || !basePlan || !nextPlan)
    return { applied: false, reason: "no approved month to change" };
  const started = await beginCmoChangeApply({
    candidateId: input.candidateId,
    baseVersionId: base.id,
    baseUpdatedAt: base.updatedAt.toISOString(),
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
    select: {
      id: true,
      status: true,
      provider: true,
      scheduledAt: true,
      text: true,
      planning: true,
      socialConnectionId: true,
      revision: true,
    },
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
    // A post moved and rewritten is read again before its second op.
    const revisions = new Map<string, number>();
    for (const planned of ops) {
      const op =
        "post" in planned
          ? {
              ...planned,
              post: {
                ...planned.post,
                revision:
                  revisions.get(planned.post.id) ?? planned.post.revision,
              },
            }
          : planned;
      const logged: CmoApplyOp = {
        opId: randomUUID(),
        entryId: op.entryId,
        kind: LOG_KIND[op.kind],
        postId: "post" in op ? op.post.id : null,
        prior: "post" in op ? prior(op.post) : null,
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
        if ("post" in op && after?.revision != null)
          revisions.set(op.post.id, after.revision);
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
            workspace: { select: { id: true, organizationId: true } },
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
    if (!base?.approvedByUserId) continue;
    await rollBack(
      {
        projectId: version.projectId,
        workspaceId: version.project.workspace.id,
        organizationId: version.project.workspace.organizationId,
        userId: base.approvedByUserId,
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
 * Whether a turn's change is the owner's approval: the owner's or an
 * admin's own chat message, never a background turn, a strategy turn or a
 * teammate. Every other change keeps the approval step.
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
      requestedByUserId: true,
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
    cmoStrategyStepTurn(row.clientTurnId) ||
    row.requestedByUserId !== turn.actingUserId
  )
    return false;
  return mayApproveMarketingStrategy(turn.actingUserId, workspace);
}
