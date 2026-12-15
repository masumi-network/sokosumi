import type { Prisma, ProjectSeoObservation } from "@sokosumi/database";
import { conflict } from "@/helpers/error";
import { seoGoogleDataOwnerId } from "@/lib/seo/data-visibility";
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
/** Later indexing results read per query while none of them inspected the URL. */
const LATER_PAGE = 200;

/**
 * A Google indexing fix of a public audit, for a Task. It comes from the private result of the audit's Task that this
 * viewer reads, and only while none of the later indexing results this viewer reads inspected its URL, so a stale view
 * cannot file a fix Google's newer verdict replaced. In an organization Workspace both are every member's results of
 * the report (ADR 0095).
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
    ownerId: seoGoogleDataOwnerId(actor),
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
  // Every member's later audits count, so page through them: newer audits of other pages cannot fill one read.
  let cursor: string | undefined;
  for (;;) {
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
          // Two members' results can share both timestamps; NEWEST_FIRST then counts the larger id as later.
          {
            observedAt: indexing.observedAt,
            createdAt: indexing.createdAt,
            id: { gt: indexing.id },
          },
        ],
      },
      orderBy: NEWEST_FIRST,
      take: LATER_PAGE,
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
    });
    if (laterIndexingInspected(later, found.inspectedUrl))
      throw conflict(
        "A newer audit changed this page's Google indexing. Open the current recommendation to create a Task.",
      );
    if (later.length < LATER_PAGE) return found;
    cursor = later.at(-1)?.id;
  }
}
