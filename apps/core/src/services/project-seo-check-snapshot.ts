import { Prisma, type ProjectSeoObservation } from "@sokosumi/database";
import prisma from "@/lib/db/prisma";
import type { SeoActor } from "@/schemas/project-seo.schema";
import { loadSeoAnalysisBatches } from "./project-seo-analysis-batches";
import { activeSeoAnalyses } from "./project-seo-analysis-concurrency";
import { seoLinkedTaskWhere, seoOwnerWhere } from "./project-seo-store";

/** The snapshot reads every check of a batch and may read report payloads: more than the default 5 s. */
const SEO_CHECK_SNAPSHOT_TIMEOUT_MS = 20_000;

/**
 * The workspace's checks as of one moment: the owner's check slot, the checks in view, their Tasks and the checks of
 * their batches. A report or a Task that changes during the read changes all of them or none, so the active check,
 * the check rows and the batch rows never disagree. Repeatable Read gives the transaction one snapshot; it only
 * reads, so it cannot fail on a concurrent write.
 */
export async function readSeoCheckSnapshot(
  actor: SeoActor,
  view: {
    pageIds: string[];
    /** The Tasks the workspace reads besides those of its checks. */
    taskIds: string[];
    observations: ProjectSeoObservation[];
    pages: { id: string; url: string }[];
    privateMetricsAllowed: boolean;
    includeActiveCheck: boolean;
    includePrivateIndexing: boolean;
  },
) {
  return prisma.$transaction(
    async (tx) => {
      // The slot read comes first: it fixes the snapshot every later read sees.
      const slots = view.includeActiveCheck
        ? await activeSeoAnalyses(tx, actor)
        : undefined;
      const analyses = await tx.projectSeoAnalysis.findMany({
        where: { ...seoOwnerWhere(actor), pageIds: { hasSome: view.pageIds } },
        orderBy: { createdAt: "desc" },
        take: 50,
      });
      const taskIds = [
        ...new Set([
          ...view.taskIds,
          ...analyses.flatMap((item) => (item.taskId ? [item.taskId] : [])),
        ]),
      ];
      const snapshotTaskIds = [
        ...new Set([...taskIds, ...(slots ?? []).map((slot) => slot.taskId)]),
      ];
      const tasks = snapshotTaskIds.length
        ? await tx.task.findMany({
            where: {
              id: { in: snapshotTaskIds },
              ...seoLinkedTaskWhere(actor, view.privateMetricsAllowed),
            },
            select: {
              id: true,
              status: true,
              ownerId: true,
              projectId: true,
              assigneeId: true,
              visibility: true,
              archivedAt: true,
              events: {
                where: { status: "COMPLETED" },
                orderBy: { createdAt: "desc" },
                take: 1,
                select: { createdAt: true },
              },
            },
          })
        : [];
      const terminalTaskIds = tasks
        .filter(
          (task) => task.status === "FAILED" || task.status === "CANCELED",
        )
        .map((task) => task.id);
      const terminalEvents = terminalTaskIds.length
        ? await tx.taskEvent.findMany({
            where: {
              taskId: { in: terminalTaskIds },
              status: { in: ["FAILED", "CANCELED"] },
            },
            orderBy: [{ taskId: "asc" }, { createdAt: "desc" }, { id: "desc" }],
            distinct: ["taskId"],
            select: { taskId: true, status: true, comment: true },
          })
        : [];
      const terminalEventByTaskId = new Map(
        terminalEvents.map((event) => [event.taskId, event]),
      );
      const tasksWithFailureDetail = tasks.map((task) => {
        const latestEvent = terminalEventByTaskId.get(task.id);
        return {
          ...task,
          failureDetail:
            latestEvent && latestEvent.status === task.status
              ? (latestEvent.comment ?? null)
              : null,
        };
      });
      const batches = await loadSeoAnalysisBatches(
        tx,
        actor,
        analyses,
        view.observations,
        view.pages,
        view.privateMetricsAllowed,
        view.includePrivateIndexing,
        {
          ids: new Set(snapshotTaskIds),
          tasks: tasksWithFailureDetail,
          slotTaskIds: new Set((slots ?? []).map((slot) => slot.taskId)),
        },
      );
      return {
        slots,
        analyses,
        taskIds,
        tasks: tasksWithFailureDetail,
        batches,
      };
    },
    {
      isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead,
      timeout: SEO_CHECK_SNAPSHOT_TIMEOUT_MS,
    },
  );
}
