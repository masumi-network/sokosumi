import type { Prisma } from "@sokosumi/database";
import { seoIssueKey } from "@sokosumi/utils";
import { z } from "zod";
import { notFound } from "@/helpers/error";
import prisma from "@/lib/db/prisma";
import { serializableTransaction } from "@/lib/db/transaction";
import {
  readsSeoGoogleDataOf,
  seoGoogleDataOwnerId,
} from "@/lib/seo/data-visibility";
import type { SeoActor } from "@/schemas/project-seo.schema";
import {
  type SeoReviewTarget,
  seoReviewDismissalSchema,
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
import { seoFindingFingerprint } from "./seo-finding-fingerprint";
import {
  type SeoReviewCandidate,
  type SeoReviewWorkspace,
  seoReviewTargets,
} from "./seo-review-targets";

import { loadTaskSearchPlans } from "./seo-task-search-plan";

export const REVIEW_DISMISSAL_KIND = "review_dismissal";
/** The stored receipt also carries a fingerprint that is not part of the response. */
export const storedDismissalSchema = seoReviewDismissalSchema.extend({
  fingerprint: z.string().optional(),
  sourceObservedAt: z.iso.datetime().optional(),
});
const receiptSource = (observationId: string) =>
  `${REVIEW_DISMISSAL_KIND}:${observationId}`;
const targetKey = ({ kind, observationId, targetId }: SeoReviewTarget) =>
  JSON.stringify([kind, observationId, targetId]);

function receiptScope(actor: SeoActor, { target, source }: SeoReviewCandidate) {
  const ownerId =
    source.kind === "public" ||
    (source.kind === "task_plan" && actor.organizationId)
      ? null
      : actor.userId;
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
  const findings = publicFindingKeys(workspace);
  const source = { in: [...new Set(observationIds.map(receiptSource))] };
  const fingerprints = [
    ...new Set(Array.from(findings.values(), (item) => item.fingerprint)),
  ];
  const receipts = await prisma.projectSeoObservation.findMany({
    where: {
      ...seoOwnerWhere(actor),
      kind: REVIEW_DISMISSAL_KIND,
      OR: [
        {
          ownerId: null,
          visibility: "SHARED",
          OR: [{ source }, { artifactHash: { in: fingerprints } }],
        },
        ...(!actor.sokoBotId
          ? [{ ownerId: actor.userId, visibility: "PRIVATE", source }]
          : []),
      ],
    },
    orderBy: [{ observedAt: "desc" }, { id: "desc" }],
    select: { sourceKey: true, ownerId: true, visibility: true, payload: true },
  });
  if (!receipts.length) return {};
  const carried = carriedFindingDismissals(receipts);
  const bySourceKey = new Map(receipts.map((row) => [row.sourceKey, row]));
  const reviewDismissals = seoReviewTargets(workspace).flatMap((candidate) => {
    if (actor.sokoBotId && candidate.source.kind !== "public") return [];
    const scope = receiptScope(actor, candidate);
    const receipt = bySourceKey.get(scope.sourceKey);
    const direct =
      receipt &&
      receipt.ownerId === scope.ownerId &&
      receipt.visibility === scope.visibility
        ? storedDismissalSchema.safeParse(receipt.payload).data
        : undefined;
    if (direct && targetKey(direct) === targetKey(candidate.target))
      return [
        {
          ...candidate.target,
          ...(direct.reason && { reason: direct.reason }),
        },
      ];
    const finding =
      candidate.target.kind === "finding" && candidate.source.kind === "public"
        ? findings.get(candidate.target.targetId)
        : undefined;
    const earlier =
      finding &&
      carried
        .get(finding.fingerprint)
        ?.find((item) => item.sourceObservedAt < finding.sourceObservedAt);
    return earlier
      ? [
          {
            ...candidate.target,
            ...(earlier.reason && { reason: earlier.reason }),
          },
        ]
      : [];
  });
  return reviewDismissals.length ? { reviewDismissals } : {};
}

function publicFindingKeys(workspace: SeoReviewWorkspace) {
  const observations = new Map(
    workspace.observations.map((row) => [row.id, row]),
  );
  const keys = new Map<
    string,
    { fingerprint: string; sourceObservedAt: string }
  >();
  for (const finding of workspace.findings) {
    if (finding.visibility === "PRIVATE") continue;
    const observation = observations.get(finding.observationId);
    const fingerprint = seoFindingFingerprint(finding, observation);
    if (fingerprint && observation)
      keys.set(finding.id, {
        fingerprint,
        sourceObservedAt: observation.observedAt,
      });
  }
  return keys;
}

/**
 * Shared finding dismissals of this audit or project, by fingerprint. Only public findings are
 * ever stored under the shared scope, so a private source cannot leak through here.
 */
function carriedFindingDismissals(
  receipts: { ownerId: string | null; visibility: string; payload: unknown }[],
) {
  const carried = new Map<
    string,
    { reason?: string; sourceObservedAt: string }[]
  >();
  for (const { ownerId, visibility, payload } of receipts) {
    if (ownerId !== null || visibility !== "SHARED") continue;
    const stored = storedDismissalSchema.safeParse(payload).data;
    if (
      !stored?.fingerprint ||
      !stored.sourceObservedAt ||
      stored.kind !== "finding"
    )
      continue;
    const matches = carried.get(stored.fingerprint) ?? [];
    matches.push({
      reason: stored.reason,
      sourceObservedAt: stored.sourceObservedAt,
    });
    carried.set(stored.fingerprint, matches);
  }
  return carried;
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
      id: true,
      sourceFileId: true,
      artifactHash: true,
      pageIds: true,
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
  if (source.kind === "task_plan") {
    const plans = await loadTaskSearchPlans(
      actor,
      [observation],
      observation.pageIds,
      tx,
    );
    if (!plans.has(observation.id)) throw missing();
    return;
  }
  if (source.kind === "index") {
    if (observation.ownerId !== null || observation.kind !== "audit_full")
      throw missing();
    const assessment = await tx.projectSeoObservation.findFirst({
      where: {
        ...owner,
        kind: "index_triage",
        source: "seo_worker",
        ownerId: seoGoogleDataOwnerId(actor),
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
      !readsSeoGoogleDataOf(actor, observation.ownerId) ||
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
    reason,
    additionalFindingIds,
    ...target
  }: z.infer<typeof setSeoReviewDismissedSchema>,
) {
  const workspace = await getProjectSeoWorkspace(actor, view, {
    includePrivateReviews: target.kind === "plan_step",
    includeTaskPlans: target.kind === "plan_step",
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
  const findings = publicFindingKeys(workspace);
  await serializableTransaction(async (tx) => {
    await requireLockedSeoOwner(tx, actor);
    for (const candidate of candidates) {
      await requireReviewSource(tx, actor, candidate);
      const finding =
        candidate.target.kind === "finding" &&
        candidate.source.kind === "public"
          ? findings.get(candidate.target.targetId)
          : undefined;
      const carriedWhere = finding && {
        ...seoOwnerWhere(actor),
        kind: REVIEW_DISMISSAL_KIND,
        ownerId: null,
        visibility: "SHARED",
        artifactHash: finding.fingerprint,
        payload: { path: ["sourceObservedAt"], lt: finding.sourceObservedAt },
      };
      const where = {
        ...seoOwnerWhere(actor),
        ...receiptScope(actor, candidate),
        kind: REVIEW_DISMISSAL_KIND,
      };
      if (!dismissed) {
        await tx.projectSeoObservation.deleteMany({ where });
        // Restoring also clears the earlier check's matching dismissal, or the finding would stay hidden.
        if (carriedWhere)
          await tx.projectSeoObservation.deleteMany({ where: carriedWhere });
      } else {
        // Retrying a carried decision without a note keeps the shared reason.
        if (
          carriedWhere &&
          !reason &&
          (await tx.projectSeoObservation.findFirst({
            where: carriedWhere,
            select: { id: true },
          }))
        )
          continue;
        await tx.projectSeoObservation.createMany({
          skipDuplicates: true,
          data: {
            ...where,
            source: receiptSource(target.observationId),
            pageIds: [],
            artifactHash: finding?.fingerprint ?? where.sourceKey,
            payload: {
              ...candidate.target,
              ...(reason && { reason }),
              ...finding,
            },
            observedAt: new Date(),
          },
        });
        // A repeat dismissal with a new reason replaces the stored one.
        if (reason)
          await tx.projectSeoObservation.updateMany({
            where,
            data: {
              payload: {
                ...candidate.target,
                reason,
                ...finding,
              },
            },
          });
      }
    }
  }, "The SEO evidence changed. Please retry.");
}
