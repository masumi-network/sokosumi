import type { Prisma } from "@sokosumi/database";
import { reportObject } from "@/helpers/project-seo-public-report";
import {
  type HistoryVerdictRow,
  projectPreviousSeoPlan,
  projectSeoHistoryVerdict,
  seoHistorySiteKey,
} from "./seo-task-plan-history-projection";

const AUDIT_PAGE_SIZE = 50;

function primaryUrl(value: unknown): unknown {
  const urls = reportObject(value)?.pageUrls;
  return Array.isArray(urls) ? urls[0] : undefined;
}

export async function readPreviousSeoPlan(
  tx: Prisma.TransactionClient,
  scope: {
    organizationId: string;
    workspaceId: string;
    taskId: string;
    siteKey: string;
    project: Prisma.ProjectWhereInput;
  },
) {
  const { organizationId, workspaceId, taskId, siteKey, project } = scope;
  const where: Prisma.ProjectSeoObservationWhereInput = {
    kind: "audit_full",
    ownerId: null,
    sourceTaskId: { not: taskId },
    sourceFileId: { not: null },
    OR: [
      { auditId: null, project },
      {
        projectId: null,
        audit: {
          workspaceId,
          deletedAt: null,
          archivedAt: null,
          OR: [{ projectId: null }, { project }],
        },
      },
    ],
  };

  let cursor: string | undefined;
  while (true) {
    const observations = await tx.projectSeoObservation.findMany({
      where,
      orderBy: [{ observedAt: "desc" }, { id: "desc" }],
      take: AUDIT_PAGE_SIZE,
      ...(cursor && { cursor: { id: cursor }, skip: 1 }),
      select: {
        id: true,
        sourceTaskId: true,
        sourceFileId: true,
        auditId: true,
        projectId: true,
        artifactHash: true,
        observedAt: true,
        payload: true,
      },
    });
    if (!observations.length) return null;
    const files = await tx.taskFile.findMany({
      where: {
        id: { in: observations.flatMap((row) => row.sourceFileId ?? []) },
        status: "READY",
        task: {
          organizationId,
          workspaceId,
          status: "COMPLETED",
          visibility: "PUBLIC",
          archivedAt: null,
          id: { not: taskId },
          OR: [{ projectId: null }, { project }],
        },
      },
      select: { id: true, taskId: true },
    });
    const byId = new Map(files.map((file) => [file.id, file.taskId]));
    for (const row of observations) {
      if (
        !row.sourceTaskId ||
        !row.sourceFileId ||
        byId.get(row.sourceFileId) !== row.sourceTaskId
      )
        continue;

      let site = seoHistorySiteKey(primaryUrl(row.payload));
      if (!site) {
        const analysis = await tx.projectSeoAnalysis.findUnique({
          where: {
            taskId: row.sourceTaskId,
            kind: "audit_full",
            auditId: row.auditId,
            projectId: row.projectId,
          },
          select: { request: true },
        });
        site = seoHistorySiteKey(primaryUrl(analysis?.request));
      }
      if (site !== siteKey) continue;

      const shared = await tx.projectSeoObservation.findFirst({
        where: {
          auditId: row.auditId,
          projectId: row.projectId,
          kind: "task_search_plan",
          source: { in: ["search_console", "ga4"] },
          visibility: "SHARED",
          sourceKey: `task_search_plan:${row.id}`,
          sourceTaskId: row.sourceTaskId,
          sourceFileId: row.sourceFileId,
          artifactHash: row.artifactHash,
        },
        select: { payload: true, source: true },
      });
      return projectPreviousSeoPlan(
        reportObject(row.payload)?.plan,
        shared?.payload,
        siteKey,
        row.observedAt,
        shared?.source === "ga4" ? "ga4" : "search_console",
      );
    }
    if (observations.length < AUDIT_PAGE_SIZE) return null;
    cursor = observations.at(-1)?.id;
  }
}

export async function readSeoImpactVerdicts(
  tx: Prisma.TransactionClient,
  project: Prisma.ProjectWhereInput,
  siteKey: string,
  limit: number,
) {
  const metadata = await tx.projectSeoImpactVerdict.findMany({
    where: { project, state: { in: ["measured", "not_measurable"] } },
    select: { id: true, pageUrl: true, verdictAt: true, updatedAt: true },
  });
  const selected = metadata
    .filter((row) => seoHistorySiteKey(row.pageUrl) === siteKey)
    .sort(
      (a, b) =>
        (b.verdictAt ?? b.updatedAt).getTime() -
          (a.verdictAt ?? a.updatedAt).getTime() ||
        (a.id < b.id ? 1 : a.id > b.id ? -1 : 0),
    )
    .slice(0, limit);
  if (!selected.length) return [];

  const rows = await tx.projectSeoImpactVerdict.findMany({
    where: { id: { in: selected.map((row) => row.id) } },
    select: {
      id: true,
      pageUrl: true,
      changeSource: true,
      changedAt: true,
      verdictAt: true,
      updatedAt: true,
      windowStart: true,
      windowEnd: true,
      state: true,
      verdict: true,
      reason: true,
      title: true,
      kind: true,
    } satisfies Record<keyof HistoryVerdictRow, true>,
  });
  const byId = new Map(rows.map((row) => [row.id, row]));
  return selected.flatMap(({ id }) => {
    const row = byId.get(id);
    const verdict = row && projectSeoHistoryVerdict(row, siteKey);
    return verdict ? [verdict] : [];
  });
}
