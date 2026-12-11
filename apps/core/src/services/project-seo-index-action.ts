import type { Prisma, ProjectSeoObservation } from "@sokosumi/database";
import { conflict } from "@/helpers/error";
import type { SeoActor } from "@/schemas/project-seo.schema";
import {
  auditIndexActions,
  laterIndexingInspected,
} from "./project-seo-index-projection";
import { canReadPrivateSeoMetrics, seoOwnerWhere } from "./project-seo-store";

const NEWEST_FIRST: Prisma.ProjectSeoObservationOrderByWithRelationInput[] = [
  { observedAt: "desc" },
  { createdAt: "desc" },
  { id: "desc" },
];

/**
 * A Google indexing fix of a public audit, for a Task. It comes from this viewer's own private result of the audit's
 * Task, never another's, and only while none of the viewer's later indexing results inspected its URL, so a stale view
 * cannot file a fix Google's newer verdict replaced.
 */
export async function resolveGoogleIndexAction(
  tx: Prisma.TransactionClient,
  actor: SeoActor,
  observation: ProjectSeoObservation,
  actionId: string,
) {
  if (!observation.sourceTaskId || !(await canReadPrivateSeoMetrics(actor, tx)))
    return null;
  const triage = {
    ...seoOwnerWhere(actor),
    kind: "index_triage",
    source: "seo_worker" as const,
    ownerId: actor.userId,
    visibility: "PRIVATE" as const,
  };
  const indexing = await tx.projectSeoObservation.findFirst({
    where: { ...triage, sourceTaskId: observation.sourceTaskId },
    orderBy: NEWEST_FIRST,
  });
  const found =
    indexing &&
    auditIndexActions(observation, indexing).find(
      (row) => row.action.id === actionId,
    );
  if (!indexing || !found) return null;
  const later = await tx.projectSeoObservation.findMany({
    where: {
      ...triage,
      sourceTaskId: { not: observation.sourceTaskId },
      OR: [
        { observedAt: { gt: indexing.observedAt } },
        {
          observedAt: indexing.observedAt,
          createdAt: { gt: indexing.createdAt },
        },
      ],
    },
    orderBy: NEWEST_FIRST,
    take: 200,
  });
  if (laterIndexingInspected(later, found.inspectedUrl))
    throw conflict(
      "A newer audit changed this page's Google indexing. Open the current recommendation to create a Task.",
    );
  return found;
}
