import type { Prisma } from "@sokosumi/database";
import { sharedTable } from "@sokosumi/database/sql-tables";
import { getEnv } from "@/config/env";
import {
  assignExperiment,
  type ExperimentAdapter,
} from "@/lib/experiments/allocation";
import { seoExperimentSchema } from "@/schemas/experiment.schema";
import { SEO_MAX_PACKET_CHARS } from "@/schemas/seo-task-pages.schema";

interface Context {
  tx: Prisma.TransactionClient;
  workspaceId: string;
  environment: string;
}

export const seoPlanExperiment: ExperimentAdapter<Context> = {
  surface: "seo.full.plan.v1",
  control: "baseline",
  releases: seoExperimentSchema.shape.release.options,
  policy: { windowDays: 28, timeLimit: 1.1, costLimit: 1.05 },
  async previous({ tx, workspaceId, environment }, test) {
    // All owners in a workspace share one assignment. Keep the enrollment decision
    // even for nonparticipants so changing the rollout can't move an existing unit.
    const [row] = await tx.$queryRaw<{ assignment: unknown }[]>`
      SELECT request -> 'experimentAssignment' AS assignment
      FROM ${sharedTable("project_seo_analysis")}
      WHERE kind = 'audit_full' AND request #>> '{fullAuditBillingContext,workspaceId}' = ${workspaceId}
        AND request #>> '{experimentAssignment,surface}' = ${this.surface}
        AND request #>> '{experimentAssignment,environment}' = ${environment}
        AND request #>> '{experimentAssignment,test}' = ${test}
      ORDER BY "createdAt", id LIMIT 1
    `;
    return row?.assignment;
  },
};

/** Called only inside admission's serializable transaction after idempotency and price approval. */
export async function planExperiment(
  tx: Prisma.TransactionClient,
  workspaceId: string,
  indexId: string,
  packet: Prisma.InputJsonObject,
) {
  const env = getEnv();
  const environment = env.VERCEL_ENV ?? env.NODE_ENV;
  const assignment = await assignExperiment(
    seoPlanExperiment,
    { tx, workspaceId, environment },
    {
      unit: workspaceId,
      environment,
      indexId,
      key: env.EXPERIMENT_ASSIGNMENT_KEY,
      config: env.EXPERIMENT_ROLLOUTS,
    },
  );
  if (!assignment) return;
  if (assignment.arm === "outside") return { assignment, packet };
  const { test, epoch, arm, release } = assignment;
  const routed = {
    ...packet,
    seoExperiment: seoExperimentSchema.parse({ test, epoch, arm, release }),
  };
  // Adding an optional test cannot displace approved scope or exceed the worker limit.
  if (JSON.stringify(routed).length > SEO_MAX_PACKET_CHARS) {
    // Preserve the first decision even when this particular packet has no room.
    // Previously enrolled workspaces retain their original index and assignment.
    if (assignment.indexId !== indexId) return { assignment, packet };
    return {
      assignment: {
        ...assignment,
        arm: "outside" as const,
        release: seoPlanExperiment.control,
      },
      packet,
    };
  }
  return { assignment, packet: routed };
}
