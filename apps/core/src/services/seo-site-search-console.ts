import type {
  Prisma,
  ProjectSeoActionTask,
  ProjectSeoObservation,
} from "@sokosumi/database";
import { jsonInput } from "@/helpers/prisma-json";
import { reportObject } from "@/helpers/project-seo-public-report";
import { gscPropertyCovers } from "@/lib/seo/native-gsc-property";
import type {
  ProjectSeoWorkspace,
  SeoActor,
} from "@/schemas/project-seo.schema";
import {
  SITE_INDEX_ACTION_PREFIX,
  type StoredSiteSearchConsole,
  storedSiteSearchConsoleSchema,
} from "@/schemas/seo-site-search-console.schema";
import { canReadPrivateSeoMetrics, seoOwnerWhere } from "./project-seo-store";

export const SITE_SEARCH_CONSOLE_KIND = "site_search_console";
/** The owner-private rows of one audit Task: the workspace loads them per audit and skips them as public evidence. */
export const PRIVATE_AUDIT_KINDS: ReadonlySet<string> = new Set([
  "index_triage",
  "site_evidence",
  "index_inspection",
  SITE_SEARCH_CONSOLE_KIND,
]);
const SOURCE = "search_console";
const sourceKey = (id: string) => `${SITE_SEARCH_CONSOLE_KIND}:${id}`;

/**
 * The Search Console sections of a site report approved with Search Console, before the public parse drops them. A
 * section about another property, or naming a URL the property does not cover, is left out.
 */
export function readSiteSearchConsole(
  raw: unknown,
  property: string | undefined,
): StoredSiteSearchConsole | undefined {
  const site = reportObject(raw);
  if (!property || site?.kind !== "site") return;
  const parsed = storedSiteSearchConsoleSchema.parse(site);
  const covered = (urls: string[]) =>
    !urls.length || gscPropertyCovers(property, urls);
  const index = parsed.indexCoverage;
  const indexCoverage =
    index &&
    index.property === property &&
    covered([
      ...index.rows.map((row) => row.url),
      ...(index.action?.urls.map((row) => row.url) ?? []),
    ])
      ? index
      : undefined;
  const refreshQueue =
    parsed.refreshQueue &&
    covered(parsed.refreshQueue.rows.map((row) => row.url))
      ? parsed.refreshQueue
      : undefined;
  const cannibalization =
    parsed.cannibalization &&
    covered(
      parsed.cannibalization.queries.flatMap((q) => q.pages.map((p) => p.url)),
    )
      ? parsed.cannibalization
      : undefined;
  if (!indexCoverage && !refreshQueue && !cannibalization) return;
  return { indexCoverage, refreshQueue, cannibalization };
}

/** Owner-private, like the audit's index assessment: only the requester reads it back. */
export async function saveSiteSearchConsole(
  tx: Prisma.TransactionClient,
  actor: SeoActor,
  sections: StoredSiteSearchConsole,
  observation: Pick<
    ProjectSeoObservation,
    | "id"
    | "sourceTaskId"
    | "sourceFileId"
    | "pageIds"
    | "scopeVersion"
    | "artifactHash"
    | "observedAt"
  >,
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
      kind: SITE_SEARCH_CONSOLE_KIND,
      source: SOURCE,
      sourceKey: sourceKey(observation.id),
      ownerId: actor.userId,
      visibility: "PRIVATE",
      payload: jsonInput(sections),
    },
  });
}

/** The private sections stored for this audit, read only from the viewer's own row. */
function auditSections(
  privateRows: ProjectSeoObservation[],
  audit: ProjectSeoObservation,
) {
  const row = privateRows.find(
    (r) =>
      r.kind === SITE_SEARCH_CONSOLE_KIND &&
      r.source === SOURCE &&
      r.visibility === "PRIVATE" &&
      r.ownerId &&
      r.sourceKey === sourceKey(audit.id) &&
      r.sourceTaskId === audit.sourceTaskId,
  );
  const parsed = row && storedSiteSearchConsoleSchema.safeParse(row.payload);
  return parsed?.success ? parsed.data : null;
}

/**
 * The newest site audit's private sections in the period, from audits newest first. The site index Action takes the
 * newest Task linked to its id from any audit, as the Google index fixes do.
 */
export function siteSearchConsole(
  privateRows: ProjectSeoObservation[],
  audits: ProjectSeoObservation[],
  links: {
    actionTasks: ProjectSeoActionTask[];
    taskStatuses: Map<string, string>;
  },
): ProjectSeoWorkspace["siteSearchConsole"] {
  for (const audit of audits) {
    if (audit.kind !== "audit_full" || !audit.sourceTaskId) continue;
    const sections = auditSections(privateRows, audit);
    if (!sections) continue;
    const { indexCoverage, refreshQueue, cannibalization } = sections;
    const action = indexCoverage?.action;
    const link = action
      ? links.actionTasks
          .filter((row) => row.actionId === action.id)
          .sort((x, y) => y.createdAt.getTime() - x.createdAt.getTime())[0]
      : undefined;
    return {
      observationId: audit.id,
      observedAt: audit.observedAt.toISOString(),
      ...(indexCoverage && {
        indexCoverage: {
          ...indexCoverage,
          action: action && {
            ...action,
            taskId: link?.taskId ?? null,
            status: !link
              ? ("recommended" as const)
              : links.taskStatuses.get(link.taskId) === "COMPLETED"
                ? ("implemented" as const)
                : ("task_created" as const),
          },
        },
      }),
      ...(refreshQueue && { refreshQueue }),
      ...(cannibalization && { cannibalization }),
    };
  }
  return null;
}

/**
 * The site index Action of a public audit, for a Task. It comes from this viewer's own private sections of the audit,
 * never another's. The Task names the site's property; the start page never stands in for it.
 */
export async function resolveSiteIndexAction(
  tx: Prisma.TransactionClient,
  actor: SeoActor,
  observation: ProjectSeoObservation,
  actionId: string,
) {
  if (
    !actionId.startsWith(SITE_INDEX_ACTION_PREFIX) ||
    observation.kind !== "audit_full" ||
    !observation.sourceTaskId ||
    !(await canReadPrivateSeoMetrics(actor, tx))
  )
    return null;
  const row = await tx.projectSeoObservation.findFirst({
    where: {
      ...seoOwnerWhere(actor),
      kind: SITE_SEARCH_CONSOLE_KIND,
      source: SOURCE,
      ownerId: actor.userId,
      visibility: "PRIVATE",
      sourceKey: sourceKey(observation.id),
      sourceTaskId: observation.sourceTaskId,
    },
  });
  const sections = row && auditSections([row], observation);
  const index = sections?.indexCoverage;
  const found = index?.action?.id === actionId ? index.action : undefined;
  if (!index || !found) return null;
  return {
    property: index.property,
    action: {
      id: found.id,
      title: found.action,
      why: [found.why, ...found.steps.map((step) => `- ${step}`)].join("\n"),
      expectedEffect: found.expectedEffect,
      edit: null,
      evidence: found.urls.map(
        (row) =>
          `${row.url}: ${row.coverageState ?? "no coverage reason returned"}`,
      ),
    },
  };
}
