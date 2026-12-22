import type { Prisma, SocialPostStatus } from "@sokosumi/database";
import { badRequest } from "@/helpers/error";
import { isOrganizationOwnerOrAdmin } from "@/helpers/organization-role";
import prisma from "@/lib/db/prisma";
import {
  CmoConflictError,
  CmoForbiddenError,
  CmoNotFoundError,
  findCusoOverviewForMember,
} from "@/services/cmo-cuso.service";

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

/**
 * Who posts, as the owner sees it: by hand while he chose to and no social
 * account is connected; the first connected account hands posting to Cuso.
 */
export function cmoPostingMode(
  postsByHandSince: Date | null | undefined,
  channels: readonly { status: string }[],
): CmoPostingMode {
  return postsByHandSince &&
    !channels.some((channel) => channel.status.toUpperCase() === "ACTIVE")
    ? "self"
    : "cuso";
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
 * networks himself, made in full for every unconnected network of the plan;
 * `cuso` hands posting back. Connecting a social account hands it back too.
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
  // A second choice keeps the first day, so the month reads the same.
  await prisma.project.updateMany({
    where: { id: cuso.projectId, cmoPostsByHandSince: null },
    data: { cmoPostsByHandSince: new Date() },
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
          planning: { ...planning, postedBy: "owner" },
          lastError: null,
          needsAttentionReason: null,
        };
  } else {
    if (!byOwner)
      throw new CmoConflictError("This post was not marked as posted.");
    const { postedBy: _postedBy, ...rest } = planning;
    data = {
      status: "DRAFT",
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
