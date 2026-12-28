import type { Prisma, ProjectSeoSuggestion } from "@sokosumi/database";
import { getEnv } from "@/config/env";
import { requireWrittenRow } from "@/helpers/prisma";
import prisma from "@/lib/db/prisma";

type TrackedSuggestion = Pick<
  ProjectSeoSuggestion,
  "id" | "projectId" | "kind" | "title" | "status" | "pageUrl" | "doneAt"
>;

interface TrackedProject {
  workspaceId: string;
  testCopyOfProjectId: string | null;
}

const TRACKED_STATUSES = new Set(["done", "verified"]);

/** Between which two times a change nobody marked done went live. */
export interface FoundLive {
  earliest: Date;
  latest: Date;
}

/**
 * The tracked change row for a done page change, or null when the suggestion
 * is not one. A test copy is no customer, so it gets none; the callers skip
 * eval projects. A change the audit found live with no done time is tracked
 * like an audit recheck: from the two times it went live between.
 */
export function trackedSeoChange(
  suggestion: TrackedSuggestion,
  project: TrackedProject,
  foundLive?: FoundLive,
): Prisma.ProjectSeoImpactVerdictCreateManyInput | null {
  const { doneAt, pageUrl } = suggestion;
  if (
    suggestion.kind !== "page_change" ||
    !TRACKED_STATUSES.has(suggestion.status) ||
    !pageUrl ||
    project.testCopyOfProjectId
  )
    return null;
  if (!doneAt) {
    if (!foundLive || suggestion.status !== "verified") return null;
    return {
      projectId: suggestion.projectId,
      changeSource: "audit_recheck",
      suggestionId: suggestion.id,
      changedAt: foundLive.earliest,
      changeEarliest: foundLive.earliest,
      changeLatest: foundLive.latest,
      pageUrl,
      title: suggestion.title,
      kind: suggestion.kind,
    };
  }
  return {
    projectId: suggestion.projectId,
    changeSource: "cuso_done",
    suggestionId: suggestion.id,
    changedAt: doneAt,
    pageUrl,
    title: suggestion.title,
    kind: suggestion.kind,
  };
}

/**
 * Every suggestion status write goes through here: while impact tracking is
 * on, a transition to done or verified records its change in the same
 * transaction, so a reopen and a second done before the daily sync keep both.
 * A caller that writes more rows with it passes its transaction.
 */
export async function updateSeoSuggestion(
  args: {
    where: Prisma.ProjectSeoSuggestionWhereUniqueInput;
    data: Prisma.ProjectSeoSuggestionUpdateInput;
  },
  tx?: Prisma.TransactionClient,
  foundLive?: FoundLive,
): Promise<ProjectSeoSuggestion> {
  if (!getEnv().SEO_IMPACT_TRACKING_ENABLED)
    return requireWrittenRow(
      await (tx ?? prisma).projectSeoSuggestion.update(args),
    );
  if (!tx)
    return await prisma.$transaction((own) =>
      updateSeoSuggestion(args, own, foundLive),
    );
  const suggestion = requireWrittenRow(
    await tx.projectSeoSuggestion.update({
      ...args,
      include: {
        project: { select: { workspaceId: true, testCopyOfProjectId: true } },
      },
    }),
  );
  const { project, ...row } = suggestion;
  const change = trackedSeoChange(row, project, foundLive);
  if (!change) return row;
  // An eval project is no customer. Read on this transaction's connection:
  // the global client would ask the pool for a second one per status write.
  const evalLanes = await tx.evalLane.count({
    where: {
      OR: [
        { workspaceId: project.workspaceId },
        { cusoProjectId: row.projectId },
      ],
    },
  });
  if (evalLanes > 0) return row;
  // The audit recheck can have tracked this page for the same weeks: that
  // row becomes this change's, so the page is not measured twice. Only one
  // inside these weeks: an earlier one measured another change.
  if (!row.doneAt && foundLive) {
    const { count } = await tx.projectSeoImpactVerdict.updateMany({
      where: {
        projectId: row.projectId,
        changeSource: "audit_recheck",
        suggestionId: null,
        pageUrl: change.pageUrl,
        changeEarliest: { gte: foundLive.earliest },
        changeLatest: { lte: foundLive.latest },
      },
      data: { suggestionId: row.id, title: row.title, kind: row.kind },
    });
    if (count > 0) return row;
  }
  // The cron backfill can have recorded this change already.
  await tx.projectSeoImpactVerdict.createMany({
    data: [change],
    skipDuplicates: true,
  });
  return row;
}
