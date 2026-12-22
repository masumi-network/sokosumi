import type { Prisma, SocialPostStatus } from "@sokosumi/database";
import { badRequest } from "@/helpers/error";
import { isOrganizationOwnerOrAdmin } from "@/helpers/organization-role";
import { toLocalDateKey } from "@/helpers/task-schedule";
import prisma from "@/lib/db/prisma";
import {
  CmoConflictError,
  CmoForbiddenError,
  CmoNotFoundError,
  findCusoOverviewForMember,
} from "@/services/cmo-cuso.service";
import { planTimeZone } from "@/services/marketing-strategy.service";

/** Who puts the month's posts on the networks. */
export type CmoPostingMode = "cuso" | "self";

/** The hosts a post's own link may point at, per network. */
const POST_HOSTS: Record<string, readonly string[]> = {
  x: ["x.com", "twitter.com"],
  linkedin: ["linkedin.com", "lnkd.in"],
  instagram: ["instagram.com"],
  facebook: ["facebook.com", "fb.com", "fb.watch"],
  youtube: ["youtube.com", "youtu.be"],
  tiktok: ["tiktok.com"],
};

/** Statuses a post still waits in, so the owner may mark it posted. */
const UNSENT: readonly SocialPostStatus[] = [
  "DRAFT",
  "NEEDS_APPROVAL",
  "FAILED",
  "MISSED",
];

/**
 * The link of a post the owner made himself, when it points at the post's
 * own network; null otherwise.
 */
export function cmoPostUrlOnNetwork(
  provider: string,
  url: string,
): string | null {
  const hosts = POST_HOSTS[provider.toLowerCase()];
  if (!hosts) return null;
  let parsed: URL;
  try {
    parsed = new URL(url.trim());
  } catch {
    return null;
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return null;
  const host = parsed.hostname.toLowerCase();
  if (!hosts.some((name) => host === name || host.endsWith(`.${name}`)))
    return null;
  parsed.protocol = "https:";
  return parsed.toString();
}

/** The first week is always made; after it, only while the owner posts. */
export const CMO_POSTS_BY_HAND_GRACE_MS = 7 * 24 * 60 * 60_000;

/** What sits on a post today's connect handed back to the owner. */
export const CMO_ALREADY_POSTED_QUESTION = "Did you already post this?";

/**
 * Who posts: by hand while the owner's choice is on the Project. Only his
 * choice or a successful connect changes it; an account whose sign-in
 * expired never does.
 */
export function cmoPostingMode(
  postsByHandSince: Date | null | undefined,
): CmoPostingMode {
  return postsByHandSince ? "self" : "cuso";
}

/**
 * Whether making new posts by hand is paused: the first week since the
 * owner's choice (or his Resume) is over and he marked nothing posted in the
 * last seven days. The posts already made stay.
 */
export async function cmoPostsByHandPaused(
  projectId: string,
  postsByHandSince: Date | null | undefined,
  now: Date,
): Promise<boolean> {
  if (
    !postsByHandSince ||
    now.getTime() - postsByHandSince.getTime() < CMO_POSTS_BY_HAND_GRACE_MS
  )
    return false;
  const posted = await prisma.socialPost.findFirst({
    where: {
      projectId,
      status: "PUBLISHED",
      publishedAt: {
        gte: new Date(now.getTime() - CMO_POSTS_BY_HAND_GRACE_MS),
      },
      planning: { path: ["postedBy"], equals: "owner" },
    },
    select: { id: true },
  });
  return posted === null;
}

/**
 * A social account was connected: Cuso posts from now on. The owner's
 * unmarked posts of today wait for his answer instead of going out, since he
 * may have posted them already; earlier days' are missed, like any stale
 * post. Later days schedule as usual.
 */
export async function endCmoPostsByHand(
  tx: Prisma.TransactionClient,
  projectId: string,
  now: Date,
): Promise<void> {
  const ended = await tx.project.updateMany({
    where: { id: projectId, cmoPostsByHandSince: { not: null } },
    data: { cmoPostsByHandSince: null },
  });
  if (ended.count === 0) return;
  const timeZone = await planTimeZone(projectId, tx);
  const today = toLocalDateKey(now, timeZone);
  const unmarked = await tx.socialPost.findMany({
    where: {
      projectId,
      status: { in: ["DRAFT", "NEEDS_APPROVAL"] },
      scheduledAt: { lt: new Date(now.getTime() + 36 * 60 * 60_000) },
    },
    select: { id: true, scheduledAt: true },
  });
  const day = (post: { scheduledAt: Date | null }) =>
    post.scheduledAt ? toLocalDateKey(post.scheduledAt, timeZone) : null;
  const todays = unmarked.filter((post) => day(post) === today);
  const earlier = unmarked.filter((post) => {
    const key = day(post);
    return key !== null && key < today;
  });
  const unsent = { in: ["DRAFT", "NEEDS_APPROVAL"] as SocialPostStatus[] };
  if (todays.length)
    await tx.socialPost.updateMany({
      where: { id: { in: todays.map((post) => post.id) }, status: unsent },
      data: {
        status: "NEEDS_APPROVAL",
        needsAttentionReason: CMO_ALREADY_POSTED_QUESTION,
        revision: { increment: 1 },
      },
    });
  if (earlier.length)
    await tx.socialPost.updateMany({
      where: { id: { in: earlier.map((post) => post.id) }, status: unsent },
      data: {
        status: "MISSED",
        lastError: "Missed: its day passed while you posted by hand",
        revision: { increment: 1 },
      },
    });
}

async function requireManager(input: { userId: string; projectId: string }) {
  const found = await findCusoOverviewForMember(input);
  if (!found) throw new CmoNotFoundError("Cuso is not hired yet");
  if (!isOrganizationOwnerOrAdmin(found.memberRole))
    throw new CmoForbiddenError(
      "Only an owner or admin can change how posts go out.",
    );
  return found.cuso;
}

/**
 * Sets who posts: `self` keeps the month's posts for the owner to put on the
 * networks himself, made in full for every social network of the plan;
 * `cuso` hands posting back. Connecting a social account hands it back too.
 * `self` while paused is Resume: a new first week starts.
 */
export async function setCmoPostingMode(input: {
  userId: string;
  projectId: string;
  mode: CmoPostingMode;
}): Promise<void> {
  const cuso = await requireManager(input);
  if (input.mode === "cuso") {
    await prisma.project.update({
      where: { id: cuso.projectId },
      data: { cmoPostsByHandSince: null },
    });
    return;
  }
  const connected = await prisma.projectSocialConnection.count({
    where: { projectId: cuso.projectId, status: "active" },
  });
  if (connected > 0)
    throw new CmoConflictError(
      "An account is connected, so Cuso posts. Disconnect it to post by hand.",
    );
  const now = new Date();
  const resume = await cmoPostsByHandPaused(
    cuso.projectId,
    cuso.postsByHandSince,
    now,
  );
  // A second choice keeps the first day, so the month reads the same.
  await prisma.project.updateMany({
    where: {
      id: cuso.projectId,
      ...(resume ? {} : { cmoPostsByHandSince: null }),
    },
    data: { cmoPostsByHandSince: now },
  });
  const { kickCmoProduction } = await import(
    "@/services/cmo-production.service"
  );
  await kickCmoProduction(cuso.sokoBotId);
}

function planningObject(value: Prisma.JsonValue | null): Prisma.JsonObject {
  return value && typeof value === "object" && !Array.isArray(value)
    ? value
    : {};
}

/**
 * The owner posted a post himself (`posted`) or takes that back. A ticked
 * post reads as published, with the link he pasted when it is on the post's
 * network; Core never sends it. Undo puts it back where it waited. A post
 * Cuso sent or is about to send is refused.
 */
export async function setCmoPostPosted(input: {
  userId: string;
  projectId: string;
  postId: string;
  posted: boolean;
  url?: string | null | undefined;
}): Promise<void> {
  const cuso = await requireManager(input);
  const post = await prisma.socialPost.findFirst({
    where: {
      id: input.postId,
      projectId: cuso.projectId,
      workspaceId: cuso.workspaceId,
    },
    select: {
      id: true,
      provider: true,
      status: true,
      revision: true,
      planning: true,
    },
  });
  if (!post) throw new CmoNotFoundError("No such post");
  const planning = planningObject(post.planning);
  const byOwner = post.status === "PUBLISHED" && planning.postedBy === "owner";
  const url = input.url?.trim() ? input.url.trim() : null;
  const publishedUrl = url ? cmoPostUrlOnNetwork(post.provider, url) : null;
  if (url && !publishedUrl)
    throw badRequest("Paste the link of the post itself, from its network.");

  let data: Prisma.SocialPostUpdateManyMutationInput;
  if (input.posted) {
    if (!byOwner && !UNSENT.includes(post.status))
      throw new CmoConflictError(
        "Cuso posts this one, so there is nothing to mark.",
      );
    data = byOwner
      ? { publishedUrl }
      : {
          status: "PUBLISHED",
          publishedAt: new Date(),
          publishedUrl,
          planning: { ...planning, postedBy: "owner", postedFrom: post.status },
          lastError: null,
          needsAttentionReason: null,
        };
  } else {
    if (!byOwner)
      throw new CmoConflictError("This post was not marked as posted.");
    const { postedBy: _postedBy, postedFrom, ...rest } = planning;
    data = {
      status:
        UNSENT.find((status) => status === postedFrom) ?? ("DRAFT" as const),
      publishedAt: null,
      publishedUrl: null,
      planning: rest,
    };
  }
  const result = await prisma.socialPost.updateMany({
    where: { id: post.id, status: post.status, revision: post.revision },
    data: { ...data, revision: { increment: 1 } },
  });
  if (result.count === 0)
    throw new CmoConflictError("This post changed. Look at it again.");
}
