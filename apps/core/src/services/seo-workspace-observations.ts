import type { ProjectSeoObservation } from "@sokosumi/database";
import { reportObject } from "@/helpers/project-seo-public-report";
import {
  publicSeoPayloadSchema,
  type SeoReportRow,
} from "@/helpers/project-seo-report";
import prisma from "@/lib/db/prisma";
import {
  seoGoogleDataOwnerId,
  seoVisibilityFor,
} from "@/lib/seo/data-visibility";
import type { SeoActor } from "@/schemas/project-seo.schema";
import { loadSeoRunDiffBaselines } from "./project-seo-run-diff-baselines";
import {
  SEO_EVIDENCE_ORDER,
  SEO_WORKSPACE_EVIDENCE_LIMIT,
  seoOwnerWhere,
} from "./project-seo-store";
import { projectLegacyIndexingProvenance } from "./seo-indexing-provenance";
import { PRIVATE_AUDIT_KINDS } from "./seo-site-search-console";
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
  const { baselines: diffBaselines, reports: baselineReports } =
    await loadSeoRunDiffBaselines(
      where,
      evidence,
      SEO_WORKSPACE_EVIDENCE_LIMIT,
    );
  const taskIds = evidence.flatMap((row) =>
    row.kind === "audit_full" && row.sourceTaskId ? [row.sourceTaskId] : [],
  );
  // One newest private assessment per loaded audit. Unrelated syncs cannot evict its Console findings.
  // In an organization Workspace any member's assessment counts, so `distinct` keeps the newest one (ADR 0095).
  const indexing =
    privateMetricsAllowed && includePrivateIndexing && taskIds.length
      ? await prisma.projectSeoObservation.findMany({
          where: {
            ...where,
            kind: { in: [...PRIVATE_AUDIT_KINDS] },
            ownerId: seoGoogleDataOwnerId(actor),
            visibility: "PRIVATE",
            sourceTaskId: { in: taskIds },
          },
          orderBy: [
            { observedAt: "desc" },
            { createdAt: "desc" },
            { id: "desc" },
          ],
          distinct: ["sourceTaskId", "kind"],
          take: SEO_WORKSPACE_EVIDENCE_LIMIT * 4,
        })
      : [];
  const plans: Awaited<ReturnType<typeof loadTaskSearchPlans>> =
    includeTaskPlans && !actor.sokoBotId
      ? await loadTaskSearchPlans(
          actor,
          [...evidence, ...diffBaselines],
          pageIds,
          prisma,
          includeTaskPlans !== "shared_chat",
        )
      : new Map();
  // Each public Report is parsed here once: the projection, index, site evidence and action verification read it.
  const parseStarted = performance.now();
  const reports = evidence.map((row): ProjectSeoObservation & SeoReportRow => {
    const plan = plans.get(row.id)?.plan;
    const read = plan
      ? { ...row, payload: { ...reportObject(row.payload), plan } }
      : row;
    return row.kind === "page_change" ||
      row.kind === "metrics" ||
      PRIVATE_AUDIT_KINDS.has(row.kind)
      ? read
      : {
          ...read,
          report: publicSeoPayloadSchema.safeParse(read.payload).data ?? null,
        };
  });
  const parseMs = performance.now() - parseStarted;
  const observations: Array<ProjectSeoObservation & SeoReportRow> = [
    ...reports,
    ...metrics,
    ...(await projectLegacyIndexingProvenance(actor, indexing)),
  ].sort((a, b) => b.observedAt.getTime() - a.observedAt.getTime());
  return {
    taskPlans: plans,
    parseMs,
    baselineReports,
    observations,
    historyLimited:
      evidence.length >= SEO_WORKSPACE_EVIDENCE_LIMIT ||
      metrics.length >= SEO_WORKSPACE_METRICS_LIMIT,
    evidenceLimited: evidence.length >= SEO_WORKSPACE_EVIDENCE_LIMIT,
    diffBaselines: diffBaselines.map((row) => {
      const plan = plans.get(row.id)?.plan;
      return plan ? { ...row, payload: { ...row.payload, plan } } : row;
    }),
  };
}
