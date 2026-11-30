import type { z } from "zod";
import { conflict, forbidden } from "@/helpers/error";
import {
  isPrivateReview,
  recommendationEpisodeKey,
} from "@/helpers/seo-review-episode";
import { serializableTransaction } from "@/lib/db/transaction";
import type {
  SeoActor,
  setSeoActionDismissedSchema,
} from "@/schemas/project-seo.schema";
import { acknowledgeSeoReviewSchema } from "@/schemas/seo-review-request.schema";
import { getProjectSeoWorkspace } from "./project-seo.service";
import { resolveSeoActionSource } from "./project-seo-operations.service";
import {
  requireLockedSeoOwner,
  requireSeoPages,
  seoOwnerData,
  seoOwnerUnique,
  seoOwnerWhere,
} from "./project-seo-store";
import {
  dismissalKey,
  dismissalKind,
  pageSource,
  reviewKind,
  reviewSourceKey,
} from "./seo-action-review-store";

export async function acknowledgeSeoReview(actor: SeoActor, raw: unknown) {
  const { view, ...input } = acknowledgeSeoReviewSchema.parse(raw);
  const key = recommendationEpisodeKey(input.actionId, input);
  const ownerId = isPrivateReview(input.kind) ? actor.userId : null;
  if (ownerId && actor.sokoBotId)
    throw forbidden("Open your private SEO workspace to review Analytics.");
  const sourceKey = reviewSourceKey(input.pageId, key, ownerId);
  const workspace = await getProjectSeoWorkspace(
    actor,
    view ?? { pageId: input.pageId },
    { includePrivateIndexing: false, includePrivateReviews: !!ownerId },
  );
  const page = workspace.pages.find((p) => p.id === input.pageId);
  const action = workspace.actions.find(
    (a) => a.id === input.actionId && a.pageUrl === page?.url,
  );
  const current =
    !!action?.followUpReview &&
    recommendationEpisodeKey(action.id, action.followUpReview) === key;
  return serializableTransaction(async (tx) => {
    await requireLockedSeoOwner(tx, actor);
    await requireSeoPages(actor, [input.pageId], tx);
    const where = seoOwnerUnique(actor, "sourceKey", { sourceKey });
    const existing = await tx.projectSeoObservation.findUnique({
      where,
      select: { id: true },
    });
    if (existing) return;
    if (!current)
      throw conflict(
        "This recommendation review has changed. Open its latest measurement.",
      );
    // Like workspace settings, acknowledgements cover no evidence pages and never enter the audit feed.
    await tx.projectSeoObservation.createMany({
      skipDuplicates: true,
      data: {
        ...seoOwnerData(actor),
        ...(ownerId && { ownerId, visibility: "PRIVATE" }),
        source: pageSource(input.pageId),
        sourceKey,
        kind: reviewKind,
        artifactHash: key,
        pageIds: [],
        payload: { ...input, recordedBy: actor.userId },
        observedAt: new Date(),
      },
    });
  }, "The recommendation review changed. Please retry.");
}

export async function setSeoActionDismissed(
  actor: SeoActor,
  input: z.infer<typeof setSeoActionDismissedSchema>,
) {
  return serializableTransaction(async (tx) => {
    await requireLockedSeoOwner(tx, actor);
    const { observation } = await resolveSeoActionSource(tx, actor, input);
    const sourceKey = dismissalKey(observation.id, input.actionId);
    const ownerId =
      observation.visibility === "PRIVATE" ? observation.ownerId : null;
    const where = {
      ...seoOwnerWhere(actor),
      kind: dismissalKind,
      ownerId,
      sourceKey,
    };
    if (!input.dismissed) {
      await tx.projectSeoObservation.deleteMany({ where });
      return;
    }
    await tx.projectSeoObservation.createMany({
      skipDuplicates: true,
      data: {
        ...where,
        source: dismissalKind,
        visibility: ownerId ? "PRIVATE" : "SHARED",
        pageIds: [],
        artifactHash: sourceKey,
        payload: input.reason ? { reason: input.reason } : {},
        observedAt: new Date(),
      },
    });
    // A repeat dismissal with a new reason replaces the stored one.
    if (input.reason)
      await tx.projectSeoObservation.updateMany({
        where,
        data: { payload: { reason: input.reason } },
      });
  }, "The SEO action changed. Please retry.");
}
