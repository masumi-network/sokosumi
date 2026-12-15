import { z } from "@hono/zod-openapi";
import type {
  Prisma,
  ProjectSeoActionTask,
  ProjectSeoObservation,
} from "@sokosumi/database";
import { jsonInput } from "@/helpers/prisma-json";
import { reportObject } from "@/helpers/project-seo-public-report";
import prisma from "@/lib/db/prisma";
import { seoGoogleDataOwnerId } from "@/lib/seo/data-visibility";
import { gscPropertyCovers } from "@/lib/seo/native-gsc-property";
import { isAuditPageUrl } from "@/lib/seo/search-console-task-read";
import type {
  ProjectSeoWorkspace,
  SeoActor,
} from "@/schemas/project-seo.schema";
import {
  SITE_INDEX_ACTION_PREFIX,
  type StoredSiteSearchConsole,
  storedSiteSearchConsoleSchema,
} from "@/schemas/seo-site-search-console.schema";
import type { seoAuditSearchConsoleAccessSchema } from "@/schemas/seo-task-indexing.schema";
import { canReadPrivateSeoMetrics, seoOwnerWhere } from "./project-seo-store";

export const SITE_SEARCH_CONSOLE_KIND = "site_search_console";
/**
 * The owner-private rows of one audit Task: the workspace loads them per audit and skips them as public evidence.
 * Every human reader of an organization report reads them back; they stay PRIVATE so shared chat context, public
 * reports and Soko Bots skip them. See
 * docs/adr/0095-seo-google-data-shares-the-report-readers.md.
 */
export const PRIVATE_AUDIT_KINDS: ReadonlySet<string> = new Set([
  "index_triage",
  "site_evidence",
  "index_inspection",
  SITE_SEARCH_CONSOLE_KIND,
]);
const SOURCE = "search_console";
const sourceKey = (id: string) => `${SITE_SEARCH_CONSOLE_KIND}:${id}`;

const approvedRequest = z.object({ pageUrls: z.array(z.string()) });
/** The audit's frozen seed pages from its approved request, or none. */
export function approvedAuditPageUrls(request: unknown): readonly string[] {
  return approvedRequest.safeParse(request).data?.pageUrls ?? [];
}

/**
 * The Search Console sections of a site report approved with Search Console, before the public parse drops them. A
 * section about another property, naming a URL the property does not cover, or naming a page outside what the owner
 * approved for the audit is left out: the same scope as the audit's live reads.
 */
export function readSiteSearchConsole(
  raw: unknown,
  access: z.infer<typeof seoAuditSearchConsoleAccessSchema> | undefined,
  pageUrls: readonly string[],
): StoredSiteSearchConsole | undefined {
  const site = reportObject(raw);
  const property = access?.propertyId;
  if (!access || !property || site?.kind !== "site") return;
  const parsed = storedSiteSearchConsoleSchema.parse(site);
  // A URL outside the audited pages needs page discovery; a page list from property-wide queries also needs totals.
  const allowed = (urls: string[], propertyWide: boolean) =>
    !urls.length ||
    (gscPropertyCovers(property, urls) &&
      (urls.every((url) => isAuditPageUrl(url, pageUrls)) ||
        (access.includePageDiscovery === true &&
          (!propertyWide || access.includePropertyTotals === true))));
  const index = parsed.indexCoverage;
  const indexCoverage =
    index &&
    index.property === property &&
    allowed(
      [
        ...index.rows.map((row) => row.url),
        ...(index.action?.urls.map((row) => row.url) ?? []),
      ],
      false,
    )
      ? index
      : undefined;
  const refreshQueue =
    parsed.refreshQueue &&
    allowed(
      parsed.refreshQueue.rows.map((row) => row.url),
      true,
    )
      ? parsed.refreshQueue
      : undefined;
  // A query's total and each page's share count every page of the property, shown or not: both approvals, always.
  const cannibalization =
    parsed.cannibalization &&
    access.includePageDiscovery === true &&
    access.includePropertyTotals === true &&
    allowed(
      parsed.cannibalization.queries.flatMap((q) => q.pages.map((p) => p.url)),
      true,
    )
      ? parsed.cannibalization
      : undefined;
  if (!indexCoverage && !refreshQueue && !cannibalization) return;
  return { indexCoverage, refreshQueue, cannibalization };
}

/**
 * Owner-private, like the audit's index assessment: the row records whose Google read produced it. In an organization
 * Workspace every human reader of the report reads it back (ADR 0095).
 */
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

/**
 * The private sections stored for this audit. In an organization Workspace they come from the row of the member whose
 * read produced them, not only the viewer's own (ADR 0095).
 */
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

/** The property of each audit's own stored index read, by the audit's observation id. */
function linkedProperties(rows: ProjectSeoObservation[]) {
  const properties = new Map<string, string>();
  for (const row of rows) {
    if (row.kind !== SITE_SEARCH_CONSOLE_KIND || row.source !== SOURCE)
      continue;
    const property = storedSiteSearchConsoleSchema.safeParse(row.payload).data
      ?.indexCoverage?.property;
    if (property && row.sourceKey?.startsWith(`${SITE_SEARCH_CONSOLE_KIND}:`))
      properties.set(
        row.sourceKey.slice(SITE_SEARCH_CONSOLE_KIND.length + 1),
        property,
      );
  }
  return properties;
}

/**
 * The site index Action's id names no property, so a Task of an audit that read another property is another
 * Action's work. A link whose audit read is not known here, such as another viewer's private read in a personal or
 * Soko Bot scope, stays.
 */
function samePropertyLink(
  linked: string | undefined,
  index: { property: string } | undefined,
) {
  return linked === undefined || linked === index?.property;
}

/**
 * The index reads of the audits the site index Action's Tasks came from, when the workspace history did not load
 * them: without them a Task of another property's audit would read as this property's. In an organization Workspace
 * any member's read counts (ADR 0095).
 */
export async function loadSiteIndexLinkRows(
  actor: SeoActor,
  actionTasks: ProjectSeoActionTask[],
  loaded: ProjectSeoObservation[],
  allowed: boolean,
) {
  const have = new Set(
    loaded.flatMap((row) =>
      row.kind === SITE_SEARCH_CONSOLE_KIND && row.sourceKey
        ? [row.sourceKey]
        : [],
    ),
  );
  const missing = [
    ...new Set(
      actionTasks
        .filter((link) => link.actionId.startsWith(SITE_INDEX_ACTION_PREFIX))
        .map((link) => sourceKey(link.observationId)),
    ),
  ].filter((key) => !have.has(key));
  if (!allowed || !missing.length) return [];
  return prisma.projectSeoObservation.findMany({
    where: {
      ...seoOwnerWhere(actor),
      kind: SITE_SEARCH_CONSOLE_KIND,
      source: SOURCE,
      ownerId: seoGoogleDataOwnerId(actor),
      visibility: "PRIVATE",
      sourceKey: { in: missing },
    },
  });
}

/**
 * The newest Task link of a site index Action for this property, newest first, for a Task that already covers it.
 */
export async function sameSiteIndexLink(
  tx: Prisma.TransactionClient,
  actor: SeoActor,
  actionId: string,
  property: string,
) {
  const links = await tx.projectSeoActionTask.findMany({
    where: { ...seoOwnerWhere(actor), actionId },
    orderBy: { createdAt: "desc" },
  });
  if (!links.length) return null;
  const rows = await tx.projectSeoObservation.findMany({
    where: {
      ...seoOwnerWhere(actor),
      kind: SITE_SEARCH_CONSOLE_KIND,
      source: SOURCE,
      ownerId: seoGoogleDataOwnerId(actor),
      visibility: "PRIVATE",
      sourceKey: { in: links.map((link) => sourceKey(link.observationId)) },
    },
  });
  const linked = linkedProperties(rows);
  return (
    links.find((link) =>
      samePropertyLink(linked.get(link.observationId), { property }),
    ) ?? null
  );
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
    const linked = linkedProperties(privateRows);
    const link = action
      ? links.actionTasks
          .filter(
            (row) =>
              row.actionId === action.id &&
              samePropertyLink(linked.get(row.observationId), indexCoverage),
          )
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
 * The site index Action of a public audit, for a Task. It comes from the audit's private sections that this viewer
 * reads: until 2026-12-12 only the viewer's own, now any member's in an organization Workspace (ADR 0095). The Task
 * names the site's property; the start page never stands in for it.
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
      ownerId: seoGoogleDataOwnerId(actor),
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
