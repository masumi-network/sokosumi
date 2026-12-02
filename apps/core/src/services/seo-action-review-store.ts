import { z } from "@hono/zod-openapi";
import {
  isPrivateReview,
  recommendationEpisodeKey,
} from "@/helpers/seo-review-episode";
import prisma from "@/lib/db/prisma";
import type {
  ProjectSeoWorkspace,
  SeoActor,
} from "@/schemas/project-seo.schema";
import { seoDismissalReasonSchema } from "@/schemas/project-seo-review-dismissal.schema";
import { seoOwnerWhere, sha256 } from "./project-seo-store";
import type { PrivateRecommendationReviews } from "./seo-private-recommendation-reviews";

export const dismissalKind = "action_dismissal";
export function dismissalKey(observationId: string, actionId: string) {
  return `${dismissalKind}:${sha256(JSON.stringify([observationId, actionId]))}`;
}

const dismissalPayloadSchema = z.object({
  reason: seoDismissalReasonSchema.optional(),
});
const dismissalReason = (payload: unknown) =>
  dismissalPayloadSchema.safeParse(payload).data?.reason;

export const reviewKind = "recommendation_review";
export const pageSource = (pageId: string) => `reviewed-page:${pageId}`;

export const reviewSourceKey = (
  pageId: string,
  key: string,
  ownerId?: string | null,
) =>
  ownerId
    ? `${reviewKind}:${pageId}:${ownerId}:${key}`
    : `${reviewKind}:${pageId}:${key}`;

/** Read only receipts for episodes this view could reopen, using the scoped unique source key. */
export async function readSeoActionState(
  actor: SeoActor,
  workspace: Pick<ProjectSeoWorkspace, "actions" | "pages">,
  personal?: PrivateRecommendationReviews,
) {
  if (!workspace.actions.length) return workspace.actions;
  const pages = new Map(workspace.pages.map((p) => [p.url, p.id]));
  const keys: string[] = [];
  const privateKeys: string[] = [];
  for (const action of workspace.actions) {
    const page = pages.get(action.pageUrl);
    if (!page || !action.followUpReview) continue;
    const alternate = personal?.candidates.get(
      JSON.stringify([action.id, action.observationId]),
    );
    for (const review of [action.followUpReview, alternate]) {
      if (!review) continue;
      const ownerOnly = isPrivateReview(review.kind);
      const list = ownerOnly ? privateKeys : keys;
      list.push(
        reviewSourceKey(
          page,
          recommendationEpisodeKey(action.id, review),
          ownerOnly ? actor.userId : null,
        ),
      );
    }
  }
  const receipts = await prisma.projectSeoObservation.findMany({
    where: {
      ...seoOwnerWhere(actor),
      OR: [
        {
          kind: dismissalKind,
          OR: [
            { ownerId: null },
            { ownerId: actor.userId, visibility: "PRIVATE" },
          ],
          sourceKey: {
            in: workspace.actions.map((a) =>
              dismissalKey(a.observationId, a.id),
            ),
          },
        },
        { kind: reviewKind, ownerId: null, sourceKey: { in: keys } },
        {
          kind: reviewKind,
          ownerId: actor.userId,
          visibility: "PRIVATE",
          sourceKey: { in: privateKeys },
        },
      ],
    },
    select: {
      kind: true,
      sourceKey: true,
      artifactHash: true,
      payload: true,
    },
  });
  if (!receipts.length) return workspace.actions;
  const reviewed = new Set(
    receipts.filter((r) => r.kind === reviewKind).map((r) => r.artifactHash),
  );
  const dismissed = new Map(
    receipts
      .filter((r) => r.kind === dismissalKind)
      .map((r) => [r.sourceKey, dismissalReason(r.payload)] as const),
  );
  // Resolve only the selected episode. Looking for another candidate here can resurrect older evidence.
  return workspace.actions.flatMap((row) => {
    const key = dismissalKey(row.observationId, row.id);
    const reason = dismissed.get(key);
    const action = dismissed.has(key)
      ? { ...row, dismissed: true, ...(reason && { dismissedReason: reason }) }
      : row;
    const { followUpReview, ...original } = action;
    if (
      !followUpReview ||
      !reviewed.has(recommendationEpisodeKey(action.id, followUpReview))
    )
      return [action];
    // A public and a private measurement can reopen the same original recommendation independently.
    const alternate = personal?.candidates.get(
      JSON.stringify([action.id, action.observationId]),
    );
    if (
      alternate &&
      !reviewed.has(recommendationEpisodeKey(action.id, alternate))
    )
      return [{ ...original, followUpReview: alternate }];
    return action.status === "needs_review" ? [] : [original];
  });
}
