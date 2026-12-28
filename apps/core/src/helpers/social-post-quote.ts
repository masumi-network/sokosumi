import type { Prisma, SocialPostStatus } from "@sokosumi/database";
import { CORE_API_ERROR_KINDS } from "@sokosumi/utils";
import { requireCompleteCmoPostMedia } from "@/helpers/cmo-post-plan";
import { badRequest, conflict } from "@/helpers/error";
import {
  socialPostConnectionSelect,
  socialPostConnectionSummary,
} from "@/helpers/project-social-connection-summary";
import { parseSocialPostMedia } from "@/helpers/social-post-media";

export const SOCIAL_POST_QUOTE_BACKOFF_MS = 60_000;
export const SOCIAL_POST_QUOTE_MAX_BACKOFF_MS = 5 * 60_000;
export const QUOTED_POST_CANCELLED = "The quoted post was cancelled";
export const QUOTED_POST_FAILED = "The post it quotes failed to publish";

export const socialPostQuoteSelect = {
  id: true,
  projectId: true,
  workspaceId: true,
  provider: true,
  status: true,
  scheduledAt: true,
  timezone: true,
  publishedExternalId: true,
  publishedUrl: true,
  text: true,
  media: true,
  quotedPostId: true,
  socialConnection: { select: socialPostConnectionSelect },
} satisfies Prisma.SocialPostSelect;

type QuotedPostRecord = Prisma.SocialPostGetPayload<{
  select: typeof socialPostQuoteSelect;
}>;

export function mapSocialPostQuote(post: QuotedPostRecord) {
  return {
    id: post.id,
    provider: post.provider,
    status: post.status,
    scheduledAt: post.scheduledAt,
    timezone: post.timezone,
    publishedExternalId: post.publishedExternalId,
    publishedUrl: post.publishedUrl,
    account: socialPostConnectionSummary(post.socialConnection),
    text: post.text,
    media: parseSocialPostMedia(post.media, post.id).slice(0, 1),
  };
}

interface QuoteScope {
  projectId: string;
  workspaceId: string;
  postId?: string;
  provider: string;
  quotedPostId: string | null;
  needsAttentionReason?: string | null;
  scheduledAt?: Date | null;
  publishNow?: boolean;
}

/** Validates edits and every path that schedules/dispatches a post, inside its transaction. */
export async function requireSocialPostQuote(
  input: QuoteScope,
  tx: Prisma.TransactionClient,
): Promise<void> {
  if (!input.quotedPostId) {
    if (input.needsAttentionReason)
      throw badRequest(input.needsAttentionReason);
    return;
  }
  if (input.provider !== "x") {
    throw badRequest("Only X posts can quote another post");
  }
  if (input.quotedPostId === input.postId) {
    throw badRequest("A post cannot quote itself");
  }
  const quoted = await tx.socialPost.findFirst({
    where: {
      id: input.quotedPostId,
      projectId: input.projectId,
      workspaceId: input.workspaceId,
    },
    select: socialPostQuoteSelect,
  });
  if (!quoted) {
    throw badRequest("The quoted post must belong to the same project");
  }
  if (quoted.provider !== "x") {
    throw badRequest("The quoted post must target X");
  }
  const visited = new Set(input.postId ? [input.postId] : []);
  let ancestor: { id: string; quotedPostId: string | null } | null = quoted;
  while (ancestor) {
    if (visited.has(ancestor.id)) {
      throw badRequest("Posts cannot form a quote cycle");
    }
    visited.add(ancestor.id);
    ancestor = ancestor.quotedPostId
      ? await tx.socialPost.findFirst({
          where: {
            id: ancestor.quotedPostId,
            projectId: input.projectId,
            workspaceId: input.workspaceId,
          },
          select: { id: true, quotedPostId: true },
        })
      : null;
  }

  if (input.needsAttentionReason === QUOTED_POST_CANCELLED) {
    throw badRequest(QUOTED_POST_CANCELLED);
  }
  if (quoted.status === "CANCELED") throw badRequest(QUOTED_POST_CANCELLED);
  // A failed thread with a confirmed head is still a valid quote target.
  if (quoted.publishedExternalId) return;
  if (["FAILED", "MISSED", "PUBLISHED"].includes(quoted.status)) {
    throw badRequest(QUOTED_POST_FAILED);
  }
  if (input.publishNow) {
    throw badRequest(
      "This post cannot be published now because the quoted post is not live yet. Schedule it after the quoted post.",
    );
  }
  // Drafts/duplicates may keep a reference before either schedule is chosen.
  if (!input.scheduledAt) return;
  if (!quoted.scheduledAt) {
    throw badRequest("Schedule the quoted post before scheduling this quote");
  }
  if (input.scheduledAt.getTime() <= quoted.scheduledAt.getTime()) {
    throw badRequest(
      `This quote must be scheduled strictly after the quoted post at ${quoted.scheduledAt.toISOString()}`,
    );
  }
}

export interface MovedSocialPostQuote {
  id: string;
  scheduledAt: Date;
}

export interface MovedQuoteAudit {
  postId: string;
  prior: {
    scheduledAt: Date | null;
    nextAttemptAt: Date | null;
    revision: number;
  };
  targetScheduledAt: Date;
  revision: number;
}

/**
 * Computes every dependent quoting post that `moveSocialPostQuotes` would shift
 * when `post` moves later, without writing anything. Used by CMO change apply
 * to log prior states and pin revisions before calling Social.
 */
export async function previewDependentQuotesToMove(
  post: {
    id: string;
    projectId: string;
    workspaceId: string;
    publishedExternalId?: string | null;
    scheduledAt: Date | null;
  },
  change: { provider: string; scheduledAt: Date | null },
  tx: Prisma.TransactionClient,
): Promise<MovedQuoteAudit[]> {
  if (post.publishedExternalId || change.provider !== "x") return [];
  if (
    !change.scheduledAt ||
    (post.scheduledAt && change.scheduledAt <= post.scheduledAt)
  ) {
    return [];
  }
  const planned: MovedQuoteAudit[] = [];
  const pending = [
    { id: post.id, oldTime: post.scheduledAt, newTime: change.scheduledAt },
  ];
  const visited = new Set([post.id]);
  for (let index = 0; index < pending.length; index++) {
    const parent = pending[index];
    const quotes = await tx.socialPost.findMany({
      where: {
        quotedPostId: parent.id,
        projectId: post.projectId,
        workspaceId: post.workspaceId,
        publishedExternalId: null,
        status: { notIn: ["PUBLISHED", "CANCELED"] },
        scheduledAt: { lte: parent.newTime },
      },
      select: {
        id: true,
        scheduledAt: true,
        nextAttemptAt: true,
        revision: true,
      },
      orderBy: [{ scheduledAt: "asc" }, { id: "asc" }],
    });
    for (const quote of quotes) {
      if (visited.has(quote.id) || !quote.scheduledAt) continue;
      visited.add(quote.id);
      const gap = parent.oldTime
        ? quote.scheduledAt.getTime() - parent.oldTime.getTime()
        : 0;
      const scheduledAt = new Date(
        parent.newTime.getTime() + (gap > 0 ? gap : 60_000),
      );
      planned.push({
        postId: quote.id,
        prior: {
          scheduledAt: quote.scheduledAt,
          nextAttemptAt: quote.nextAttemptAt,
          revision: quote.revision,
        },
        targetScheduledAt: scheduledAt,
        revision: quote.revision + 1,
      });
      pending.push({
        id: quote.id,
        oldTime: quote.scheduledAt,
        newTime: scheduledAt,
      });
    }
  }
  return planned;
}

export class DisallowedMovedQuoteStatusError extends Error {
  constructor(
    readonly quote: { id: string; status: SocialPostStatus },
    message = `Cannot move planned time because quoting post ${quote.id} has status ${quote.status}; use schedule_social_post to reschedule a post with non-draft quotes.`,
  ) {
    super(message);
    this.name = "DisallowedMovedQuoteStatusError";
  }
}

/** Move dependent schedules in the same transaction, leaving approval and ownership intact. */
export async function moveSocialPostQuotes(
  post: {
    id: string;
    projectId: string;
    workspaceId: string;
    publishedExternalId: string | null;
    scheduledAt: Date | null;
  },
  change: { provider: string; scheduledAt: Date | null },
  tx: Prisma.TransactionClient,
  options?: {
    expectedQuoteRevisions?: Readonly<Record<string, number>>;
    onMoved?: (audit: MovedQuoteAudit) => void;
    allowedStatuses?: ReadonlySet<SocialPostStatus>;
  },
): Promise<MovedSocialPostQuote[]> {
  if (post.publishedExternalId) return [];
  if (change.provider !== "x") {
    const dependents = await tx.socialPost.findMany({
      where: {
        quotedPostId: post.id,
        projectId: post.projectId,
        workspaceId: post.workspaceId,
        status: { notIn: ["PUBLISHED", "CANCELED"] },
      },
      select: { id: true },
    });
    if (dependents.length > 0)
      throw badRequest("This post must target X because other posts quote it");
    return [];
  }
  if (
    !change.scheduledAt ||
    (post.scheduledAt && change.scheduledAt <= post.scheduledAt)
  )
    return [];

  const planned: {
    id: string;
    status: SocialPostStatus;
    scheduledAt: Date;
    priorScheduledAt: Date;
    priorNextAttemptAt: Date | null;
    revision: number;
  }[] = [];
  const pending = [
    { id: post.id, oldTime: post.scheduledAt, newTime: change.scheduledAt },
  ];
  const visited = new Set([post.id]);
  for (let index = 0; index < pending.length; index++) {
    const parent = pending[index];
    const quotes = await tx.socialPost.findMany({
      where: {
        quotedPostId: parent.id,
        projectId: post.projectId,
        workspaceId: post.workspaceId,
        publishedExternalId: null,
        status: { notIn: ["PUBLISHED", "CANCELED"] },
        scheduledAt: { lte: parent.newTime },
      },
      select: {
        id: true,
        status: true,
        scheduledAt: true,
        nextAttemptAt: true,
        revision: true,
        provider: true,
        planning: true,
        marketingStrategyId: true,
        media: true,
      },
      orderBy: [{ scheduledAt: "asc" }, { id: "asc" }],
    });
    for (const quote of quotes) {
      if (visited.has(quote.id) || !quote.scheduledAt) continue;
      visited.add(quote.id);
      if (quote.status === "SCHEDULED" && quote.planning)
        requireCompleteCmoPostMedia(
          quote,
          parseSocialPostMedia(quote.media, quote.id),
        );
      if (options?.expectedQuoteRevisions) {
        const expectedRev = options.expectedQuoteRevisions[quote.id];
        if (expectedRev === undefined || quote.revision !== expectedRev) {
          throw conflict(
            "Dependent quoting post changed; reload before updating",
            {
              kind: CORE_API_ERROR_KINDS.SOCIAL_POST_REVISION_CONFLICT,
            },
          );
        }
      }
      const gap = parent.oldTime
        ? quote.scheduledAt.getTime() - parent.oldTime.getTime()
        : 0;
      const scheduledAt = new Date(
        parent.newTime.getTime() + (gap > 0 ? gap : 60_000),
      );
      planned.push({
        id: quote.id,
        status: quote.status,
        scheduledAt,
        priorScheduledAt: quote.scheduledAt,
        priorNextAttemptAt: quote.nextAttemptAt,
        revision: quote.revision,
      });
      pending.push({
        id: quote.id,
        oldTime: quote.scheduledAt,
        newTime: scheduledAt,
      });
    }
  }
  if (options?.allowedStatuses) {
    const disallowed = planned.find(
      (quote) => !options.allowedStatuses?.has(quote.status),
    );
    if (disallowed) {
      throw new DisallowedMovedQuoteStatusError({
        id: disallowed.id,
        status: disallowed.status,
      });
    }
  }
  const moved: MovedSocialPostQuote[] = [];
  for (const quote of planned) {
    const written = await tx.socialPost.updateMany({
      where: { id: quote.id, revision: quote.revision },
      data: {
        scheduledAt: quote.scheduledAt,
        nextAttemptAt: null,
        revision: { increment: 1 },
      },
    });
    if (written.count !== 1) {
      throw conflict("Dependent quoting post changed; reload before updating", {
        kind: CORE_API_ERROR_KINDS.SOCIAL_POST_REVISION_CONFLICT,
      });
    }
    moved.push({ id: quote.id, scheduledAt: quote.scheduledAt });
    options?.onMoved?.({
      postId: quote.id,
      prior: {
        scheduledAt: quote.priorScheduledAt,
        nextAttemptAt: quote.priorNextAttemptAt,
        revision: quote.revision,
      },
      targetScheduledAt: quote.scheduledAt,
      revision: quote.revision + 1,
    });
  }
  return moved;
}

export interface FlaggedQuoteAudit {
  postId: string;
  prior: {
    status: SocialPostStatus;
    nextAttemptAt: Date | null;
    lastError: string | null;
    needsAttentionReason: string | null;
    revision: number;
  };
  revision: number;
}

/**
 * Lists every dependent quoting post that `flagSocialPostQuotes` would flag or
 * fail when `quotedPostId` is canceled, without mutating anything. Used by CMO
 * change apply to verify, snapshot prior state, and bind revisions before cancel.
 */
export async function previewDependentQuotesToFlag(
  quotedPostId: string,
  tx: Prisma.TransactionClient,
): Promise<FlaggedQuoteAudit[]> {
  const dependents = await tx.socialPost.findMany({
    where: {
      quotedPostId,
      publishedExternalId: null,
      status: { notIn: ["PUBLISHED", "CANCELED"] },
    },
    select: {
      id: true,
      status: true,
      nextAttemptAt: true,
      lastError: true,
      needsAttentionReason: true,
      revision: true,
    },
    orderBy: [{ scheduledAt: "asc" }, { id: "asc" }],
  });
  return dependents.map((post) => ({
    postId: post.id,
    prior: {
      status: post.status,
      nextAttemptAt: post.nextAttemptAt,
      lastError: post.lastError,
      needsAttentionReason: post.needsAttentionReason,
      revision: post.revision,
    },
    revision: post.revision + 1,
  }));
}

/** Drafts keep approval ownership; queued dependents stop and require a human retry. */
export async function flagSocialPostQuotes(
  quotedPostId: string,
  reason: string,
  tx: Prisma.TransactionClient,
  options?: {
    expectedQuoteRevisions?: Readonly<Record<string, number>>;
    onFlagged?: (audit: FlaggedQuoteAudit) => void;
  },
): Promise<void> {
  const where = {
    quotedPostId,
    publishedExternalId: null,
  };
  const dependents = await tx.socialPost.findMany({
    where: { ...where, status: { notIn: ["PUBLISHED", "CANCELED"] } },
    select: {
      id: true,
      status: true,
      nextAttemptAt: true,
      lastError: true,
      needsAttentionReason: true,
      revision: true,
    },
    orderBy: [{ scheduledAt: "asc" }, { id: "asc" }],
  });
  if (options?.expectedQuoteRevisions || options?.onFlagged) {
    if (options.expectedQuoteRevisions) {
      for (const dep of dependents) {
        const expectedRev = options.expectedQuoteRevisions[dep.id];
        if (expectedRev === undefined || dep.revision !== expectedRev) {
          throw conflict(
            "Dependent quoting post changed; reload before canceling",
            {
              kind: CORE_API_ERROR_KINDS.SOCIAL_POST_REVISION_CONFLICT,
            },
          );
        }
      }
    }
    const baseData = {
      needsAttentionReason: reason,
      lastError: reason,
      nextAttemptAt: null,
      leaseToken: null,
      leaseExpiresAt: null,
      revision: { increment: 1 },
    };
    for (const dep of dependents) {
      const isDraft = ["DRAFT", "NEEDS_APPROVAL"].includes(dep.status);
      const written = await tx.socialPost.updateMany({
        where: {
          ...where,
          id: dep.id,
          revision: dep.revision,
          status: dep.status,
        },
        data: isDraft ? baseData : { ...baseData, status: "FAILED" },
      });
      if (written.count !== 1) {
        throw conflict(
          "Dependent quoting post changed; reload before canceling",
          {
            kind: CORE_API_ERROR_KINDS.SOCIAL_POST_REVISION_CONFLICT,
          },
        );
      }
      options.onFlagged?.({
        postId: dep.id,
        prior: {
          status: dep.status,
          nextAttemptAt: dep.nextAttemptAt,
          lastError: dep.lastError,
          needsAttentionReason: dep.needsAttentionReason,
          revision: dep.revision,
        },
        revision: dep.revision + 1,
      });
    }
    return;
  }
  const drafts = dependents.filter((post) =>
    ["DRAFT", "NEEDS_APPROVAL"].includes(post.status),
  );
  const queued = dependents.filter(
    (post) => !["DRAFT", "NEEDS_APPROVAL"].includes(post.status),
  );
  const data = {
    needsAttentionReason: reason,
    lastError: reason,
    nextAttemptAt: null,
    leaseToken: null,
    leaseExpiresAt: null,
    revision: { increment: 1 },
  };
  if (drafts.length > 0)
    await tx.socialPost.updateMany({
      where: {
        ...where,
        id: { in: drafts.map((post) => post.id) },
        status: { in: ["DRAFT", "NEEDS_APPROVAL"] },
      },
      data,
    });
  if (queued.length > 0)
    await tx.socialPost.updateMany({
      where: {
        ...where,
        id: { in: queued.map((post) => post.id) },
        status: { in: ["SCHEDULED", "PUBLISHING", "FAILED", "MISSED"] },
      },
      data: { ...data, status: "FAILED" },
    });
}

interface QuoteDependency {
  status: SocialPostStatus;
  publishedExternalId: string | null;
}

type QuotePublishDecision =
  | { kind: "ready"; externalId?: string }
  | { kind: "defer"; retryAt: Date }
  | { kind: "blocked"; reason: string };

export function socialPostQuotePublishDecision(
  post: {
    quotedPostId: string | null;
    needsAttentionReason: string | null;
    publishedExternalId: string | null;
    lastAttemptAt?: Date | null;
    nextAttemptAt?: Date | null;
  },
  quoted: QuoteDependency | null,
  now: Date,
): QuotePublishDecision {
  // A resumed thread only posts replies; its quote is already on X.
  if (post.publishedExternalId) return { kind: "ready" };
  if (post.needsAttentionReason === QUOTED_POST_CANCELLED) {
    return { kind: "blocked", reason: QUOTED_POST_CANCELLED };
  }
  if (!post.quotedPostId) {
    return post.needsAttentionReason
      ? { kind: "blocked", reason: post.needsAttentionReason }
      : { kind: "ready" };
  }
  if (!quoted || quoted.status === "CANCELED" || quoted.status === "DRAFT") {
    return { kind: "blocked", reason: QUOTED_POST_CANCELLED };
  }
  if (quoted.publishedExternalId) {
    return { kind: "ready", externalId: quoted.publishedExternalId };
  }
  if (["FAILED", "MISSED", "PUBLISHED"].includes(quoted.status)) {
    return { kind: "blocked", reason: QUOTED_POST_FAILED };
  }
  const previousDelay =
    post.nextAttemptAt && post.lastAttemptAt
      ? post.nextAttemptAt.getTime() - post.lastAttemptAt.getTime()
      : 0;
  const delay = Math.min(
    SOCIAL_POST_QUOTE_MAX_BACKOFF_MS,
    Math.max(SOCIAL_POST_QUOTE_BACKOFF_MS, previousDelay * 2),
  );
  return {
    kind: "defer",
    retryAt: new Date(now.getTime() + delay),
  };
}

export function isSocialPostWaitingForQuote(
  post: Parameters<typeof socialPostQuotePublishDecision>[0] & {
    status: SocialPostStatus;
    scheduledAt: Date | null;
  },
  quoted: QuoteDependency | null,
  now: Date,
): boolean {
  return (
    (post.status === "SCHEDULED" || post.status === "PUBLISHING") &&
    post.scheduledAt !== null &&
    post.scheduledAt <= now &&
    socialPostQuotePublishDecision(post, quoted, now).kind === "defer"
  );
}

/** Posts that have not gone out. */
export const UNPUBLISHED_SOCIAL_POST_STATUSES = [
  "DRAFT",
  "NEEDS_APPROVAL",
  "SCHEDULED",
  "FAILED",
  "MISSED",
] as const satisfies readonly SocialPostStatus[];

/**
 * Cancels the posts `where` picks that have not gone out, as canceling each
 * one by hand would, and returns how many it canceled.
 */
export async function cancelUnpublishedSocialPosts(
  tx: Prisma.TransactionClient,
  where: Prisma.SocialPostWhereInput,
  statuses: readonly SocialPostStatus[] = UNPUBLISHED_SOCIAL_POST_STATUSES,
): Promise<number> {
  const posts = await tx.socialPost.findMany({
    where: { ...where, status: { in: [...statuses] } },
    select: { id: true },
  });
  if (posts.length === 0) return 0;
  await tx.socialPost.updateMany({
    where: { id: { in: posts.map((post) => post.id) } },
    data: {
      status: "CANCELED",
      canceledAt: new Date(),
      revision: { increment: 1 },
    },
  });
  for (const post of posts) {
    await flagSocialPostQuotes(post.id, QUOTED_POST_CANCELLED, tx);
  }
  return posts.length;
}
