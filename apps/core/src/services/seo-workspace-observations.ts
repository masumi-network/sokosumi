import { reportObject } from "@/helpers/project-seo-public-report";
import prisma from "@/lib/db/prisma";
import { seoVisibilityFor } from "@/lib/seo/data-visibility";
import type { SeoActor } from "@/schemas/project-seo.schema";
import type { SeoAuditPlan } from "@/schemas/seo-audit-plan.schema";
import { loadSeoRunDiffBaselines } from "./project-seo-run-diff-baselines";
import {
  SEO_EVIDENCE_ORDER,
  SEO_WORKSPACE_EVIDENCE_LIMIT,
  seoOwnerWhere,
} from "./project-seo-store";
import { projectLegacyIndexingProvenance } from "./seo-indexing-provenance";
import { loadTaskSearchPlans } from "./seo-task-search-plan";

/** Native metric snapshots: the newest syncs the workspace shows. */
const SEO_WORKSPACE_METRICS_LIMIT = 100;

/**
 * Loads public evidence and private metric snapshots with separate caps, so
 * frequent syncs never push an audit out of the bounded history. Rows come
 * newest first, as the projection expects.
 */
export async function loadSeoWorkspaceObservations(
  actor: SeoActor,
  pageIds: string[],
  privateMetricsAllowed: boolean,
  includePrivateIndexing: boolean,
  includeTaskPlans: boolean | "shared_chat",
) {
  // Settings rows cover no page, so the page filter keeps them out.
  const where = { ...seoOwnerWhere(actor), pageIds: { hasSome: pageIds } };
  const [evidence, metrics] = await Promise.all([
    prisma.projectSeoObservation.findMany({
      where: { ...where, ownerId: null },
      orderBy: SEO_EVIDENCE_ORDER,
      take: SEO_WORKSPACE_EVIDENCE_LIMIT,
    }),
    privateMetricsAllowed
      ? prisma.projectSeoObservation.findMany({
          where: {
            ...where,
            kind: "metrics",
            visibility: seoVisibilityFor(actor),
            ...(actor.organizationId
              ? { ownerId: { not: null } }
              : { ownerId: actor.userId }),
          },
          orderBy: { observedAt: "desc" },
          take: SEO_WORKSPACE_METRICS_LIMIT,
        })
      : [],
  ]);
  const diffBaselines = await loadSeoRunDiffBaselines(
    where,
    evidence,
    SEO_WORKSPACE_EVIDENCE_LIMIT,
  );
  const taskIds = evidence.flatMap((row) =>
    row.kind === "audit_full" && row.sourceTaskId ? [row.sourceTaskId] : [],
  );
  // One newest private assessment per loaded audit. Unrelated syncs cannot evict its Console findings.
  const indexing =
    privateMetricsAllowed && includePrivateIndexing && taskIds.length
      ? await prisma.projectSeoObservation.findMany({
          where: {
            ...where,
            kind: { in: ["index_triage", "site_evidence", "index_inspection"] },
            ownerId: actor.userId,
            visibility: "PRIVATE",
            sourceTaskId: { in: taskIds },
          },
          orderBy: [
            { observedAt: "desc" },
            { createdAt: "desc" },
            { id: "desc" },
          ],
          distinct: ["sourceTaskId", "kind"],
          take: SEO_WORKSPACE_EVIDENCE_LIMIT * 3,
        })
      : [];
  const plans =
    includeTaskPlans && !actor.sokoBotId
      ? await loadTaskSearchPlans(
          actor,
          [...evidence, ...diffBaselines],
          pageIds,
          prisma,
          includeTaskPlans !== "shared_chat",
        )
      : new Map<string, SeoAuditPlan>();
  return {
    taskPlanIds: new Set(plans.keys()),
    observations: [
      ...evidence.map((row) => {
        const plan = plans.get(row.id);
        return plan
          ? { ...row, payload: { ...reportObject(row.payload), plan } }
          : row;
      }),
      ...metrics,
      ...(await projectLegacyIndexingProvenance(actor, indexing)),
    ].sort((a, b) => b.observedAt.getTime() - a.observedAt.getTime()),
    historyLimited:
      evidence.length >= SEO_WORKSPACE_EVIDENCE_LIMIT ||
      metrics.length >= SEO_WORKSPACE_METRICS_LIMIT,
    evidenceLimited: evidence.length >= SEO_WORKSPACE_EVIDENCE_LIMIT,
    diffBaselines: diffBaselines.map((row) => {
      const plan = plans.get(row.id);
      return plan ? { ...row, payload: { ...row.payload, plan } } : row;
    }),
  };
}
