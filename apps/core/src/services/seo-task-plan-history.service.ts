import type { Prisma } from "@sokosumi/database";
import { conflict, forbidden } from "@/helpers/error";
import { serializableTransaction } from "@/lib/db/transaction";
import { isEvalWorkspaceNow } from "@/lib/evals/eval-guard";
import { isConfiguredSeoExecutor } from "@/lib/seo/analysis-executor-config";
import {
  type AuthenticationContext,
  requireCoworkerAuthContext,
} from "@/middleware/auth";
import {
  SEO_PLAN_HISTORY_LIMITS,
  type SeoTaskPlanHistory,
} from "@/schemas/seo-task-plan-history.schema";
import type { TaskWorkerContext } from "@/schemas/task-worker-context.schema";
import { requireSeoTaskAuditContext } from "./seo-task-audit-context";
import { seoHistorySiteKey } from "./seo-task-plan-history-projection";
import {
  readPreviousSeoPlan,
  readSeoImpactVerdicts,
} from "./seo-task-plan-history-store";

export async function readSeoTaskPlanHistory(
  auth: AuthenticationContext,
  taskId: string,
  expected: TaskWorkerContext,
): Promise<SeoTaskPlanHistory> {
  const coworker = requireCoworkerAuthContext(auth);
  if (!isConfiguredSeoExecutor(coworker, expected))
    throw forbidden("Only the configured SEO worker can read plan history");

  return serializableTransaction(async (tx) => {
    const { task, pageUrls } = await requireSeoTaskAuditContext(
      auth,
      taskId,
      expected,
      tx,
    );
    if (task.status !== "RUNNING")
      throw conflict("Plan history is read for a running audit Task");
    const siteKey = seoHistorySiteKey(pageUrls[0]);
    if (!siteKey) throw conflict("The approved SEO site is unavailable");

    const history: SeoTaskPlanHistory = {
      version: 1,
      taskId,
      siteKey,
      previousPlan: null,
      impactVerdicts: [],
    };
    const { organizationId, workspaceId } = expected;
    if (organizationId === null || (await isEvalWorkspaceNow(tx, workspaceId)))
      return history;

    // Resolve project tenancy through Workspace. Project lifecycle uses closingAt and closedAt.
    const project = {
      workspaceId,
      workspace: { organizationId },
      closingAt: null,
      closedAt: null,
      testCopyOfProjectId: null,
    } satisfies Prisma.ProjectWhereInput;
    history.previousPlan = await readPreviousSeoPlan(tx, {
      organizationId,
      workspaceId,
      taskId,
      siteKey,
      project,
    });
    history.impactVerdicts = await readSeoImpactVerdicts(
      tx,
      project,
      siteKey,
      SEO_PLAN_HISTORY_LIMITS.verdicts,
    );
    return history;
  }, "Plan history changed while it was read. Try again.");
}
