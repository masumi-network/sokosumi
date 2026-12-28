import type { Prisma } from "@sokosumi/database";
import { PrismaRaw } from "@sokosumi/database/client";
import { sharedTable } from "@sokosumi/database/sql-tables";
import { z } from "zod";
import { assignmentSchema } from "@/lib/experiments/allocation";
import { compareExperiment } from "@/lib/experiments/comparison";
import { seoPlanExperiment } from "@/lib/seo/experiment";
import type { ActionRecheck, RecheckAudit } from "./project-seo-audit-recheck";

const windowDays = seoPlanExperiment.policy.windowDays;

/** Preserve the first comparable observation and verified fix before mutable status is replaced.
 * Only index requests in their window qualify. Never change task/billing fields or updatedAt. */
export async function saveSeoExperimentResults(
  tx: Prisma.TransactionClient,
  next: { id: string; observedAt: Date },
  changed: ActionRecheck[],
  earlier: RecheckAudit[],
) {
  // Match a measured material issue on the index audit. A partial action can
  // contain a verified fix. Earlier stored pairs never earn credit on a new date.
  const compared = new Map<
    string,
    { action: string; row: string; verified: boolean }
  >();
  const material = new Map(
    earlier.map(({ id, payload }) => [
      id,
      new Set(
        payload.findings
          .filter((f) => f.severity === "major" || f.severity === "critical")
          .map((f) => JSON.stringify([f.pageUrl, f.device, f.rowId])),
      ),
    ]),
  );
  for (const { actionId, observationId, pairs } of changed) {
    for (const pair of pairs) {
      if (
        pair.checkedObservationId !== next.id ||
        pair.outcome === "not_compared" ||
        !material
          .get(observationId)
          ?.has(JSON.stringify([pair.pageUrl, pair.device, pair.rowId])) ||
        compared.get(observationId)?.verified
      )
        continue;
      compared.set(observationId, {
        action: actionId,
        row: pair.rowId,
        verified: pair.outcome === "closed",
      });
    }
  }
  if (!compared.size) return;
  const ids = [...compared.keys()];
  const done = ids.filter((id) => compared.get(id)?.verified);
  const evidence = PrismaRaw.sql`jsonb_build_object('baseline',o.id,'check',${next.id}::uuid,'at',${next.observedAt}::timestamp) || (${JSON.stringify(Object.fromEntries(compared))}::jsonb -> o.id::text)`;
  await tx.$executeRaw`
    UPDATE ${sharedTable("project_seo_analysis")} a
    SET request = a.request
      || CASE WHEN a.request ? 'experimentObserved' THEN '{}'::jsonb
            ELSE jsonb_build_object('experimentObserved', ${evidence}) END
      || CASE WHEN o.id = ANY(${done}::uuid[]) THEN jsonb_build_object('experimentVerified', ${evidence})
            ELSE '{}'::jsonb END
    FROM ${sharedTable("project_seo_observation")} o
    WHERE o.id = ANY(${ids}::uuid[]) AND o."sourceTaskId" = a."taskId"
      AND o."projectId" IS NOT DISTINCT FROM a."projectId" AND o."auditId" IS NOT DISTINCT FROM a."auditId"
      AND o.source = 'seo_coworker' AND o.kind = 'audit_full'
      AND a.request #>> '{experimentAssignment,indexId}' = a.id::text
      AND a.request #>> '{experimentAssignment,surface}' = ${seoPlanExperiment.surface}
      AND a.request ? 'seoExperiment' AND NOT (a.request ? 'experimentVerified')
      AND (NOT (a.request ? 'experimentObserved') OR o.id = ANY(${done}::uuid[]))
      AND ${next.observedAt}::timestamp BETWEEN a."createdAt" AND a."createdAt" + make_interval(days => ${windowDays}::int)
  `;
}

// Keep the comparison independent of billing sort, page, period and success status.
// Only the first assigned run for each workspace can contribute an observation.
export const seoExperimentRows = () => PrismaRaw.sql`(
  SELECT jsonb_agg(jsonb_build_object(
    'assignment',r.request -> 'experimentAssignment',
    -- priced_runs carries no timeline, so its spans come from the stored run.
    'exposureConfirmed',coalesce((
      SELECT a.request #> '{fullAuditCostDetail,timeline,spans}' FROM ${sharedTable("project_seo_analysis")} a WHERE a.id = r.run) @>
      jsonb_build_array(jsonb_build_object('step','plan.release.' || (r.request #>> '{experimentAssignment,release}'))),false),
    'mature',r."createdAt" + make_interval(days => ${windowDays}::int) <= (now() AT TIME ZONE 'UTC'),
    'elapsedMs',extract(epoch FROM reported.at - r."createdAt") * 1000,
    'failed',coalesce(r.status='failed' OR r.task_status IN ('FAILED','CANCELED'),false),
    'observed',r.request ? 'experimentObserved',
    'verified',r.request ? 'experimentVerified',
    'costMicroUsd',CASE WHEN r.billing_status='settled' THEN
      (r.cost ->> 'gatewayMicroUsd')::numeric + (r.cost ->> 'directModelMicroUsd')::numeric +
      (r.cost ->> 'dataForSeoMicroUsd')::numeric + (r.cost ->> 'otherApiMicroUsd')::numeric END
  ) ORDER BY r."createdAt" DESC, r.run)
  FROM priced_runs r
  LEFT JOIN LATERAL (
    SELECT min(o."createdAt") AS at
    FROM ${sharedTable("project_seo_observation")} o
    WHERE o."sourceTaskId" = r."taskId" AND o.source = 'seo_coworker' AND o.kind = 'audit_full'
      AND o."auditId" IS NOT DISTINCT FROM r."auditId" AND o."projectId" IS NOT DISTINCT FROM r."projectId"
  ) reported ON true
  WHERE r.metered AND r.kind = 'audit_full' AND r.request ? 'seoExperiment'
    AND r.request #>> '{experimentAssignment,indexId}' = r.run::text
)`;

const sample = z.object({
  assignment: assignmentSchema,
  elapsedMs: z.number().nonnegative().nullable(),
  mature: z.boolean(),
  exposureConfirmed: z.boolean(),
  failed: z.boolean(),
  observed: z.boolean(),
  verified: z.boolean(),
  costMicroUsd: z.number().nonnegative().nullable(),
});
export function seoExperimentSummaries(rows: unknown) {
  const parsed = z.array(sample).safeParse(rows);
  // Never drop just the malformed members of a cohort.
  return parsed.success
    ? compareExperiment(seoPlanExperiment, parsed.data)
    : undefined;
}
