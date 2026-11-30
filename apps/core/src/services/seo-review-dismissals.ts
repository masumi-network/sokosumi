import type { Prisma } from "@sokosumi/database";
import { seoIssueKey } from "@sokosumi/utils";
import type { z } from "zod";
import { notFound } from "@/helpers/error";
import prisma from "@/lib/db/prisma";
import { serializableTransaction } from "@/lib/db/transaction";
import type { SeoActor } from "@/schemas/project-seo.schema";
import {
  type SeoReviewTarget,
  seoReviewTargetSchema,
} from "@/schemas/project-seo-review-dismissal.schema";
import { AUDIT_PERFORMANCE_KIND } from "@/schemas/seo-audit-performance.schema";
import type { setSeoReviewDismissedSchema } from "@/schemas/seo-review-request.schema";
import { storedSeoAuditSearchConsoleSchema } from "@/schemas/seo-task-indexing.schema";
import { getProjectSeoWorkspace } from "./project-seo.service";
import {
  requireLockedSeoOwner,
  seoLinkedTaskWhere,
  seoOwnerWhere,
  sha256,
} from "./project-seo-store";
import {
  type SeoReviewCandidate,
  type SeoReviewWorkspace,
  seoReviewTargets,
} from "./seo-review-targets";

const REVIEW_DISMISSAL_KIND = "review_dismissal";
const receiptSource = (observationId: string) =>
  `${REVIEW_DISMISSAL_KIND}:${observationId}`;
const targetKey = ({ kind, observationId, targetId }: SeoReviewTarget) =>
  JSON.stringify([kind, observationId, targetId]);

function receiptScope(actor: SeoActor, { target, source }: SeoReviewCandidate) {
  const ownerId = source.kind === "public" ? null : actor.userId;
  return {
    ownerId,
    visibility: ownerId ? "PRIVATE" : "SHARED",
    sourceKey: `${REVIEW_DISMISSAL_KIND}:${sha256(
      JSON.stringify([
        target.kind,
        target.observationId,
        target.targetId,
        ownerId,
        source.kind === "index" ? source.receiptHash : null,
      ]),
    )}`,
  };
}

export async function readSeoReviewDismissals(
  actor: SeoActor,
  workspace: SeoReviewWorkspace,
) {
  const observationIds = [
    ...workspace.observations.map((row) => row.id),
    ...(workspace.auditSearchConsole ?? []).flatMap(
      (row) => row.observationId ?? [],
    ),
    workspace.siteEvidence?.observationId,
  ].filter((id) => id !== undefined);
  if (!observationIds.length) return {};
  const receipts = await prisma.projectSeoObservation.findMany({
    where: {
      ...seoOwnerWhere(actor),
      kind: REVIEW_DISMISSAL_KIND,
      source: { in: [...new Set(observationIds.map(receiptSource))] },
      OR: [
        { ownerId: null, visibility: "SHARED" },
        ...(!actor.sokoBotId
          ? [{ ownerId: actor.userId, visibility: "PRIVATE" }]
          : []),
      ],
    },
    select: { sourceKey: true, ownerId: true, visibility: true, payload: true },
  });
  if (!receipts.length) return {};
  const bySourceKey = new Map(receipts.map((row) => [row.sourceKey, row]));
  const wanted = new Set(
    receipts.flatMap((row) => {
      const target = seoReviewTargetSchema.safeParse(row.payload).data;
      return target ? [targetKey(target)] : [];
    }),
  );
  const reviewDismissals = seoReviewTargets(workspace).flatMap((candidate) => {
    const key = targetKey(candidate.target);
    if (
      !wanted.has(key) ||
      (actor.sokoBotId && candidate.source.kind !== "public")
    )
      return [];
    const scope = receiptScope(actor, candidate);
    const receipt = bySourceKey.get(scope.sourceKey);
    if (
      receipt?.ownerId !== scope.ownerId ||
      receipt.visibility !== scope.visibility
    )
      return [];
    wanted.delete(key);
    return [candidate.target];
  });
  return reviewDismissals.length ? { reviewDismissals } : {};
}

async function requireReviewSource(
  tx: Prisma.TransactionClient,
  actor: SeoActor,
  { target, source }: SeoReviewCandidate,
) {
  const missing = () => notFound("SEO review evidence not found");
  const owner = seoOwnerWhere(actor);
  const observation = await tx.projectSeoObservation.findFirst({
    where: { ...owner, id: target.observationId },
    select: {
      ownerId: true,
      kind: true,
      source: true,
      sourceTaskId: true,
      visibility: true,
    },
  });
  if (!observation) throw missing();
  if (source.kind === "public") {
    if (observation.ownerId !== null) throw missing();
    return;
  }
  if (actor.sokoBotId || observation.sourceTaskId !== source.taskId)
    throw missing();
  if (source.kind === "index") {
    if (observation.ownerId !== null || observation.kind !== "audit_full")
      throw missing();
    const assessment = await tx.projectSeoObservation.findFirst({
      where: {
        ...owner,
        kind: "index_triage",
        source: "seo_worker",
        ownerId: actor.userId,
        visibility: "PRIVATE",
        sourceTaskId: source.taskId,
        payload: { path: ["receiptHash"], equals: source.receiptHash },
      },
      select: { id: true },
    });
    if (!assessment) throw missing();
    return;
  }
  if (source.kind === "site") {
    if (
      observation.kind !== "site_evidence" ||
      observation.source !== "seo_worker" ||
      observation.ownerId !== actor.userId ||
      observation.visibility !== "PRIVATE"
    )
      throw missing();
    return;
  }
  if (
    observation.kind !== AUDIT_PERFORMANCE_KIND ||
    observation.source !== "search_console" ||
    !observation.ownerId ||
    observation.visibility !== "PRIVATE"
  )
    throw missing();
  const analysis = await tx.projectSeoAnalysis.findFirst({
    where: {
      ...owner,
      kind: "audit_full",
      taskId: source.taskId,
      requestedBy: observation.ownerId,
    },
    select: { request: true },
  });
  const access = storedSeoAuditSearchConsoleSchema.safeParse(analysis?.request)
    .data?.searchConsoleAccess;
  if (
    !access ||
    (target.kind === "discovery_action" && !access.includeSitemaps) ||
    (target.kind === "property_suggestion" &&
      (!access.includePropertyTotals || !access.includePageDiscovery))
  )
    throw missing();
  const visible = await tx.task.findFirst({
    where: {
      ...seoLinkedTaskWhere(actor, true),
      id: source.taskId,
      archivedAt: null,
    },
    select: { id: true },
  });
  if (!visible) throw missing();
}

export async function setSeoReviewDismissed(
  actor: SeoActor,
  {
    view,
    dismissed,
    additionalFindingIds,
    ...target
  }: z.infer<typeof setSeoReviewDismissedSchema>,
) {
  const workspace = await getProjectSeoWorkspace(actor, view, {
    includePrivateReviews: target.kind === "plan_step",
    includeAuditPerformance:
      target.kind === "discovery_action" ||
      target.kind === "property_suggestion",
  });
  const ids = new Set([target.targetId, ...(additionalFindingIds ?? [])]);
  const candidates = seoReviewTargets(workspace).filter(
    ({ target: row }) =>
      row.kind === target.kind &&
      row.observationId === target.observationId &&
      ids.has(row.targetId),
  );
  if (candidates.length !== ids.size)
    throw notFound("SEO review evidence not found");
  if (additionalFindingIds) {
    const findings = workspace.findings.filter(
      (row) => row.observationId === target.observationId && ids.has(row.id),
    );
    if (new Set(findings.map(seoIssueKey)).size !== 1)
      throw notFound("SEO review evidence not found");
  }
  await serializableTransaction(async (tx) => {
    await requireLockedSeoOwner(tx, actor);
    for (const candidate of candidates) {
      await requireReviewSource(tx, actor, candidate);
      const where = {
        ...seoOwnerWhere(actor),
        ...receiptScope(actor, candidate),
        kind: REVIEW_DISMISSAL_KIND,
      };
      if (!dismissed) {
        await tx.projectSeoObservation.deleteMany({ where });
      } else {
        await tx.projectSeoObservation.createMany({
          skipDuplicates: true,
          data: {
            ...where,
            source: receiptSource(target.observationId),
            pageIds: [],
            artifactHash: where.sourceKey,
            payload: candidate.target,
            observedAt: new Date(),
          },
        });
      }
    }
  }, "The SEO evidence changed. Please retry.");
}
