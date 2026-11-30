import { z } from "@hono/zod-openapi";
import type { Prisma, ProjectSeoObservation } from "@sokosumi/database";
import { jsonInput } from "@/helpers/prisma-json";
import { reportObject } from "@/helpers/project-seo-public-report";
import type { PublicSeoPayload } from "@/helpers/project-seo-report";
import { readAuditPlan } from "@/helpers/seo-audit-plan";
import prisma from "@/lib/db/prisma";
import { seoVisibilityFor } from "@/lib/seo/data-visibility";
import { gscPropertyCovers } from "@/lib/seo/native-gsc-property";
import type { SeoActor } from "@/schemas/project-seo.schema";
import {
  type SeoAuditPlan,
  seoAuditPlanSchema,
} from "@/schemas/seo-audit-plan.schema";
import { seoLinkedTaskWhere, seoOwnerWhere } from "./project-seo-store";

const KIND = "task_search_plan";
const sourceKey = (id: string) => `${KIND}:${id}`;
type PlanReport = Pick<
  ProjectSeoObservation,
  "id" | "kind" | "sourceTaskId" | "sourceFileId" | "pageIds" | "artifactHash"
>;
const evidence = z
  .array(
    z.object({
      url: z.url(),
      property: z.string(),
      startDate: z.iso.date(),
      endDate: z.iso.date(),
      clicks: z.number().int().nonnegative(),
      impressions: z.number().int().nonnegative(),
    }),
  )
  .min(1);

/** Keep the Task plan separate from the public report even when both contain the same first step. */
export function readTaskSearchPlan(
  raw: unknown,
  payload: PublicSeoPayload,
  property: string | undefined,
) {
  const site = reportObject(raw);
  if (!property || site?.kind !== "site" || !Array.isArray(site.pages)) return;
  const first = reportObject(
    reportObject(site.pages[0])?.report ?? site.pages[0],
  );
  const field = reportObject(first?.searchConsolePlan);
  if (!field) return;
  const rows = evidence.safeParse(field.evidence);
  if (
    !rows.success ||
    !rows.data.every(
      (row) =>
        row.property === property &&
        payload.pageUrls.includes(row.url) &&
        gscPropertyCovers(property, [row.url]) &&
        row.startDate <= row.endDate &&
        row.clicks <= row.impressions,
    )
  )
    return;
  return readAuditPlan({ ...site, recommendedPlan: field.plan }, payload);
}

export async function saveTaskSearchPlan(
  tx: Prisma.TransactionClient,
  actor: SeoActor,
  plan: SeoAuditPlan,
  observation: PlanReport &
    Pick<ProjectSeoObservation, "scopeVersion" | "observedAt">,
) {
  await tx.projectSeoObservation.create({
    data: {
      ...seoOwnerWhere(actor),
      sourceTaskId: observation.sourceTaskId,
      sourceFileId: observation.sourceFileId,
      pageIds: observation.pageIds,
      scopeVersion: observation.scopeVersion,
      artifactHash: observation.artifactHash,
      observedAt: observation.observedAt,
      kind: KIND,
      source: "search_console",
      sourceKey: sourceKey(observation.id),
      ownerId: actor.userId,
      visibility: seoVisibilityFor(actor),
      payload: jsonInput(plan),
    },
  });
}

export async function loadTaskSearchPlans(
  actor: SeoActor,
  reports: PlanReport[],
  pageIds: string[],
  db: Pick<
    Prisma.TransactionClient,
    "taskFile" | "projectSeoObservation"
  > = prisma,
  allowPrivateTasks = true,
) {
  const plans = new Map<
    string,
    { plan: SeoAuditPlan; chatAvailable: boolean }
  >();
  const full = reports.filter(
    (r) =>
      r.kind === "audit_full" &&
      r.sourceTaskId &&
      r.sourceFileId &&
      r.pageIds.length &&
      r.pageIds.every((id) => pageIds.includes(id)),
  );
  if (!full.length || actor.sokoBotId) return plans;
  const byKey = new Map(full.map((r) => [sourceKey(r.id), r]));
  const saved = await db.projectSeoObservation.findMany({
    where: {
      ...seoOwnerWhere(actor),
      kind: KIND,
      source: "search_console",
      visibility: seoVisibilityFor(actor),
      ownerId: actor.organizationId ? { not: null } : actor.userId,
      sourceKey: { in: [...byKey.keys()] },
    },
    select: {
      sourceKey: true,
      sourceTaskId: true,
      sourceFileId: true,
      artifactHash: true,
      payload: true,
    },
  });
  if (!saved.length) return plans;
  const files = await db.taskFile.findMany({
    where: {
      id: { in: saved.flatMap((row) => row.sourceFileId ?? []) },
      status: "READY",
      task: {
        ...seoLinkedTaskWhere(actor, allowPrivateTasks),
        archivedAt: null,
      },
    },
    select: { id: true, taskId: true, task: { select: { visibility: true } } },
  });
  const active = new Map(files.map((f) => [f.id, f]));
  for (const row of saved) {
    const source = byKey.get(row.sourceKey);
    const file = row.sourceFileId && active.get(row.sourceFileId);
    if (
      !source ||
      !file ||
      !row.sourceFileId ||
      !row.sourceTaskId ||
      file.taskId !== row.sourceTaskId ||
      source.sourceFileId !== row.sourceFileId ||
      source.sourceTaskId !== row.sourceTaskId ||
      source.artifactHash !== row.artifactHash
    )
      continue;
    const plan = seoAuditPlanSchema.safeParse(row.payload);
    if (plan.success)
      plans.set(source.id, {
        plan: plan.data,
        chatAvailable:
          actor.organizationId === null || file.task.visibility === "PUBLIC",
      });
  }
  return plans;
}
