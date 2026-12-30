import {
  type SocialPostReviewActor,
  socialPostHumanReviewSchema,
} from "@sokosumi/soko-bot";
import {
  resolveUserUploadContentType,
  SOCIAL_POST_MEDIA_RULES,
  type SocialPostMediaKind,
  type SocialPostMediaRef,
  type SocialPostProvider,
  socialPostAcceptedFormats,
  socialPostMaxBytesForKind,
  socialPostMediaKindForMime,
  socialPostProviderLabel,
  validateSocialPostMedia,
} from "@sokosumi/utils";
import { HTTPException } from "hono/http-exception";

import { cmoPieceFormat } from "@/helpers/cmo-post-plan";
import {
  badRequest,
  conflict,
  notFound,
  payloadTooLarge,
} from "@/helpers/error";
import { jsonInput } from "@/helpers/prisma-json";
import { parseSocialPostMedia } from "@/helpers/social-post-media";
import prisma from "@/lib/db/prisma";
import { driveHead, publicDriveUrl } from "@/lib/drive-blob";
import {
  REVIEW_AGENT_NAME,
  REVIEWABLE_STATUSES,
  reviewedPlanning,
  reviewMediaOf,
} from "@/services/cmo-admin-review.service";
import { LIVE_CUSO_WHERE } from "@/services/cmo-cuso.service";
import { parseSocialPostPlanning } from "@/services/marketing-strategy.service";
import {
  adminSokoBotUploadPathname,
  createAdminSokoBotUpload,
  finalizeAdminSokoBotUpload,
  isAdminSokoBotUploadPathname,
} from "@/services/soko-bot-admin-post.service";

function isProvider(value: string): value is SocialPostProvider {
  return Object.hasOwn(SOCIAL_POST_MEDIA_RULES, value);
}

async function reviewPost(postId: string) {
  const post = await prisma.socialPost.findUnique({
    where: { id: postId },
    select: {
      id: true,
      projectId: true,
      provider: true,
      status: true,
      revision: true,
      media: true,
      planning: true,
    },
  });
  if (!post) throw notFound("Social post not found");
  if (!REVIEWABLE_STATUSES.includes(post.status))
    throw conflict(
      "Only draft, scheduled, or pending-approval posts can take new media",
    );
  if (!isProvider(post.provider))
    throw conflict(`Posts on ${post.provider} take no media`);
  const cuso = await prisma.sokoBot.findFirst({
    where: { ...LIVE_CUSO_WHERE, projectId: post.projectId },
    select: { id: true },
  });
  if (!cuso) throw conflict("This post's Project has no live Cuso");
  return { ...post, provider: post.provider, cusoId: cuso.id };
}

/** The kind the post's format shows: a planned image post takes an image. */
function formatKind(
  provider: string,
  planning: unknown,
): SocialPostMediaKind | null {
  const format = parseSocialPostPlanning(planning)?.format;
  if (!format) return null;
  const flags = cmoPieceFormat({ channel: provider, format });
  if (!flags) return null;
  if (flags.video) return "video";
  return flags.image ? "image" : null;
}

/** Refuses a file the post's network or format cannot carry, before any bytes move. */
function requireAcceptedFile(
  post: { provider: SocialPostProvider; planning: unknown },
  contentType: string,
  size: number,
): SocialPostMediaKind {
  const label = socialPostProviderLabel(post.provider);
  const kind = socialPostMediaKindForMime(contentType);
  const accepted =
    kind !== null &&
    validateSocialPostMedia(post.provider, [
      {
        pathname: "x",
        fileUrl: "https://x",
        name: "x",
        size: 0,
        mimeType: contentType,
        kind,
      },
    ]).ok;
  if (!kind || !accepted)
    throw badRequest(
      `${label} does not accept this file type. It takes ${socialPostAcceptedFormats(post.provider)}`,
    );
  const max = socialPostMaxBytesForKind(post.provider, kind);
  if (size > max)
    throw payloadTooLarge(
      `This ${kind} is too large for ${label}: at most ${max} bytes`,
    );
  const expected = formatKind(post.provider, post.planning);
  if (
    expected &&
    expected !== kind &&
    !(expected === "image" && kind === "gif")
  )
    throw conflict(
      `This is ${expected === "video" ? "a video" : "an image"} post: upload ${expected === "video" ? "a video" : "an image"}, or remake it as another kind first`,
    );
  return kind;
}

/**
 * A direct Blob upload into the Project's Content Studio folder (the one
 * Cuso's own files go to), checked against the post's network first. A file
 * of the same name already there is reused, so a rerun does not upload twice.
 */
export async function createAdminCmoReviewMediaUpload(input: {
  postId: string;
  filename: string;
  contentType: string;
  size: number;
}) {
  const post = await reviewPost(input.postId);
  const contentType = resolveUserUploadContentType(
    input.filename,
    input.contentType,
  );
  if (!contentType) throw badRequest("Unsupported content type");
  requireAcceptedFile(post, contentType, input.size);
  const pathname = await adminSokoBotUploadPathname(
    post.cusoId,
    input.filename,
  );
  if (await driveHead(pathname)) return { pathname, upload: null };
  const grant = await createAdminSokoBotUpload({
    sokoBotId: post.cusoId,
    filename: input.filename,
    contentType,
    size: input.size,
  });
  return { pathname: grant.pathname, upload: grant };
}

function isNotFound(error: unknown): boolean {
  return error instanceof HTTPException && error.status === 404;
}

const REPLACED_DURING_REMAKE =
  "The media was replaced while a remake was running; check it before approving.";

function regenVersionOf(planning: Record<string, unknown>): number {
  const version = planning.mediaRegenVersion;
  return typeof version === "number" && Number.isInteger(version) && version > 0
    ? version
    : 0;
}

/**
 * New media was never passed: an approval stands only when a person put it
 * there, and then as theirs. A pending remake is superseded and the post
 * waits for review, still held where it stood before the remake.
 */
export function reviewAfterMediaReplace(
  current: unknown,
  change: { actor: SocialPostReviewActor; reason: string | null; at: string },
): unknown {
  const review = socialPostHumanReviewSchema.safeParse(current).data;
  if (!review) return current ?? null;
  if (review.status === "approved")
    return change.actor.kind === "person"
      ? {
          ...review,
          reviewedAt: change.at,
          reviewedBy: change.actor,
          reason: change.reason,
        }
      : null;
  if (review.status === "regenerating")
    return {
      ...review,
      status: "flagged",
      findings: [REPLACED_DURING_REMAKE],
    };
  return review;
}

/**
 * Puts an uploaded file on the post in place of its media (or of one item
 * of it), and records the change on the review history.
 */
export async function replaceAdminCmoReviewMedia(input: {
  postId: string;
  pathname: string;
  index?: number;
  reason?: string;
  actor?: SocialPostReviewActor;
  now?: Date;
}) {
  const now = input.now ?? new Date();
  const actor = input.actor ?? { kind: "agent", name: REVIEW_AGENT_NAME };
  const post = await reviewPost(input.postId);
  try {
    await finalizeAdminSokoBotUpload({
      sokoBotId: post.cusoId,
      pathname: input.pathname,
    });
  } catch (error) {
    // A file finalized by an earlier run is already active in the folder.
    if (
      !isNotFound(error) ||
      !(await isAdminSokoBotUploadPathname(post.cusoId, input.pathname))
    )
      throw error;
  }
  const [head, fileUrl] = await Promise.all([
    driveHead(input.pathname),
    publicDriveUrl(input.pathname).catch(() => null),
  ]);
  if (!head) throw notFound("No uploaded file at that path");
  if (!fileUrl) throw conflict("This file cannot be posted publicly");
  const mimeType = (head.contentType ?? "").split(";")[0].trim().toLowerCase();
  const kind = requireAcceptedFile(post, mimeType, head.size);
  const ref: SocialPostMediaRef = {
    pathname: input.pathname,
    fileUrl,
    name: input.pathname.split("/").pop() ?? input.pathname,
    size: head.size,
    mimeType,
    kind,
  };
  const before = parseSocialPostMedia(post.media, post.id);
  if (input.index !== undefined && input.index >= before.length)
    throw badRequest(`The post has ${before.length} media items`);
  const after =
    input.index === undefined
      ? [ref]
      : before.map((item, index) => (index === input.index ? ref : item));
  const validation = validateSocialPostMedia(post.provider, after);
  if (!validation.ok)
    throw badRequest(
      `${socialPostProviderLabel(post.provider)} cannot post this media mix (${validation.reason})`,
    );
  const reason = input.reason?.trim().slice(0, 400) || null;
  const reviewed = reviewedPlanning(post.planning, {
    action: "media_replaced",
    at: now.toISOString(),
    by: actor,
    reason,
    mediaBefore: reviewMediaOf(before),
    mediaAfter: reviewMediaOf(after),
  });
  const planning = {
    ...reviewed,
    humanReview: reviewAfterMediaReplace(reviewed.humanReview, {
      actor,
      reason,
      at: now.toISOString(),
    }),
    reviewMediaRegenVersion: regenVersionOf(reviewed),
  };
  const updated = await prisma.socialPost.updateMany({
    where: {
      id: post.id,
      revision: post.revision,
      status: { in: [...REVIEWABLE_STATUSES] },
    },
    data: {
      media: after.map((item) => ({ ...item })),
      planning: jsonInput(planning),
      revision: { increment: 1 },
    },
  });
  if (updated.count === 0)
    throw conflict("Social post changed concurrently. Refresh and try again.");
  return {
    id: post.id,
    approved:
      socialPostHumanReviewSchema.safeParse(planning.humanReview).data
        ?.status === "approved",
    media: after.map((item) => ({
      url: item.fileUrl,
      mimeType: item.mimeType,
      kind: item.kind,
    })),
  };
}
