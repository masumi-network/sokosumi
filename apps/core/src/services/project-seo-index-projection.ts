import { createHash } from "node:crypto";

import type {
  ProjectSeoActionTask,
  ProjectSeoObservation,
} from "@sokosumi/database";

import { publicSeoPayloadSchema } from "@/helpers/project-seo-report";
import {
  type ProjectSeoWorkspace,
  SEO_MAX_INDEX_ASSESSMENTS,
  type SeoWorkspaceQuery,
} from "@/schemas/project-seo.schema";
import {
  type SeoTaskIndexingResult,
  seoTaskIndexingResultSchema,
} from "@/schemas/seo-task-indexing.schema";
import { SEO_ISSUE_SEVERITIES } from "./project-seo-check-identity";
import type { SeoMetricsProjection } from "./project-seo-metrics-projection";
import { matchesSeoPeriod, normalizeSeoUrl } from "./project-seo-store";
import { siteSearchConsole } from "./seo-site-search-console";

const INDEXING_ROW_ID = "AC-20";
/** Older assessments carry no rating of their own. */
const LEGACY_TITLE = "Google Search Console indexing";
const LEGACY_SEVERITY = "major";
export const GOOGLE_INDEX_ACTION = "google-index:";

type IndexAssessment = SeoTaskIndexingResult["assessments"][number];

/** One URL's fix of one fault is the same work across audits, so its Task carries over; another fault is new work. */
const googleIndexActionId = (url: string, code: string) =>
  `${GOOGLE_INDEX_ACTION}${createHash("sha256")
    .update(`${code} ${normalizeSeoUrl(url)}`)
    .digest("hex")
    .slice(0, 16)}`;

/** The Action of an issue the SEO bot rated. It decides every word; Core binds it to its audit and finding. */
function googleIndexAction(
  observationId: string,
  findingId: string,
  pageUrl: string,
  assessment: IndexAssessment,
): ProjectSeoWorkspace["actions"][number] | null {
  const { issue } = assessment;
  if (!issue) return null;
  const related =
    normalizeSeoUrl(assessment.pageUrl) !== pageUrl
      ? `${assessment.pageUrl}: `
      : "";
  return {
    id: googleIndexActionId(assessment.pageUrl, issue.code),
    observationId,
    pageUrl,
    findingIds: [findingId],
    title: issue.action,
    why: [`${related}${assessment.reason}`, assessment.suggestedFix]
      .filter(Boolean)
      .join(" "),
    effort: issue.effort,
    expectedEffect: issue.expectedEffect,
    edit: null,
    kind: "fix",
    evidence: assessment.evidence,
    taskId: null,
    status: "recommended",
  };
}

/** The newest verdict per selected page; observations arrive newest first. */
export function newestIndexStatus(
  sources: SeoMetricsProjection["indexSources"],
  selectedUrls: Set<string>,
): ProjectSeoWorkspace["indexStatus"] {
  const pages = new Map<
    string,
    SeoMetricsProjection["indexSources"][number]["pages"][number] & {
      checkedAt: string;
    }
  >();
  for (const source of sources.toSorted(
    (a, b) => b.at.getTime() - a.at.getTime(),
  ))
    for (const page of source.pages) {
      const url = normalizeSeoUrl(page.pageUrl);
      if (selectedUrls.has(url) && !pages.has(url))
        pages.set(url, { ...page, checkedAt: source.at.toISOString() });
    }
  return pages.size ? { pages: [...pages.values()] } : null;
}

/** A related URL belongs to this Task's audited parent, never to an unrelated selected page. */
function assessmentParent(
  pageUrl: string,
  auditPageUrl: string | undefined,
  auditedUrls: ReadonlySet<string>,
) {
  const url = normalizeSeoUrl(pageUrl);
  if (auditedUrls.has(url)) return url;
  if (!auditPageUrl) return null;
  const parent = normalizeSeoUrl(auditPageUrl);
  return auditedUrls.has(parent) && new URL(url).host === new URL(parent).host
    ? parent
    : null;
}

/** The pages whose public report already names a Google indexing issue: the private issue there counts once. */
export function indexingIssuePages(
  findings: { rowId: string; severity: string; pageUrl: string }[],
) {
  return new Set(
    findings.flatMap((finding) =>
      finding.rowId === INDEXING_ROW_ID &&
      SEO_ISSUE_SEVERITIES.has(finding.severity)
        ? [normalizeSeoUrl(finding.pageUrl)]
        : [],
    ),
  );
}

/** This viewer's readable Search Console result of one audit Task, or null. */
function taskIndexing(privateRows: ProjectSeoObservation[], taskId: string) {
  const source = privateRows.find(
    (row) =>
      row.kind === "index_triage" &&
      row.source === "seo_worker" &&
      row.visibility === "PRIVATE" &&
      row.ownerId &&
      row.sourceTaskId === taskId,
  );
  const triage =
    source && seoTaskIndexingResultSchema.safeParse(source.payload);
  return triage?.success && triage.data.taskId === taskId ? triage.data : null;
}

/** Every Search Console assessment of one audited page and its related URLs, by normalized URL. */
function pageAssessments(
  valid: ReturnType<typeof taskIndexing>,
  audited: ReadonlySet<string>,
  normalized: string,
) {
  return new Map(
    (valid?.assessments ?? [])
      .filter(
        (page) =>
          assessmentParent(page.pageUrl, valid?.auditPageUrl, audited) ===
          normalized,
      )
      .map((page) => [normalizeSeoUrl(page.pageUrl), page]),
  );
}

/** The Search Console issues of one audited page and its related URLs that the public report does not name. */
function pageIndexIssues(
  valid: ReturnType<typeof taskIndexing>,
  audited: ReadonlySet<string>,
  normalized: string,
  named: boolean,
) {
  return [...pageAssessments(valid, audited, normalized)].filter(
    ([url, page]) =>
      page.report && page.status === "issue" && !(named && url === normalized),
  );
}

/** The Search Console issues one audit Task adds on `scope`, as indexAuditFindings counts them, without its payload. */
export function auditIndexIssueCount(
  privateRows: ProjectSeoObservation[],
  taskId: string,
  audited: ReadonlySet<string>,
  scope: ReadonlySet<string>,
  named: ReadonlySet<string>,
) {
  const valid = taskIndexing(privateRows, taskId);
  if (!valid) return 0;
  let count = 0;
  for (const url of audited)
    if (scope.has(url))
      count += pageIndexIssues(valid, audited, url, named.has(url)).length;
  return count;
}

/**
 * The workspace service loads the private rows this viewer reads. In an organization Workspace those are every
 * member's rows of the report, newest per audit Task (ADR 0095).
 */
export function newestIndexTriage(
  observations: ProjectSeoObservation[],
  selectedUrls: Set<string>,
  taskForPage?: ReadonlyMap<string, string>,
  auditedPagesForTask?: ReadonlyMap<string, ReadonlySet<string>>,
): ProjectSeoWorkspace["indexTriage"] {
  const newest = new Map<
    string,
    NonNullable<ProjectSeoWorkspace["indexTriage"]>["assessments"][number]
  >();
  for (const row of observations) {
    if (
      row.kind !== "index_triage" ||
      row.source !== "seo_worker" ||
      row.visibility !== "PRIVATE" ||
      !row.ownerId
    )
      continue;
    const parsed = seoTaskIndexingResultSchema.safeParse(row.payload);
    if (!parsed.success || parsed.data.taskId !== row.sourceTaskId) continue;
    const audited = auditedPagesForTask?.get(parsed.data.taskId);
    for (const page of parsed.data.assessments) {
      const url = normalizeSeoUrl(page.pageUrl);
      // A parent association is usable only after the matching public audit established its exact scope.
      const parent = audited
        ? assessmentParent(url, parsed.data.auditPageUrl, audited)
        : selectedUrls.has(url)
          ? url
          : null;
      if (
        !parent ||
        !selectedUrls.has(parent) ||
        (taskForPage && taskForPage.get(parent) !== parsed.data.taskId)
      )
        continue;
      const key = JSON.stringify([parent, url]);
      if (newest.has(key)) continue;
      newest.set(key, {
        ...page,
        ...(parent !== url ? { auditPageUrl: parent } : {}),
        taskId: parsed.data.taskId,
        checkedAt: page.checkedAt ?? parsed.data.checkedAt,
      });
    }
  }
  return newest.size
    ? { assessments: [...newest.values()].slice(0, SEO_MAX_INDEX_ASSESSMENTS) }
    : null;
}

/** Private Console issues join the associated audit, not an unrelated check or a separate public artifact. */
export function indexAuditFindings(
  privateRows: ProjectSeoObservation[],
  auditRows: ProjectSeoObservation[],
  selectedUrls: Set<string>,
  query: SeoWorkspaceQuery,
  links: {
    actionTasks: ProjectSeoActionTask[];
    taskStatuses: Map<string, string>;
  } = {
    actionTasks: [],
    taskStatuses: new Map(),
  },
) {
  const findings: ProjectSeoWorkspace["findings"] = [];
  const actions: ProjectSeoWorkspace["actions"] = [];
  const counts = new Map<string, number>();
  const latestPage = new Map<string, string>();
  // URLs a newer audit already inspected: an older audit's verdict on them offers no fix.
  const inspected = new Set<string>();
  const auditedPagesForTask = new Map<string, ReadonlySet<string>>();
  for (const audit of auditRows) {
    if (audit.kind !== "audit_full" || !audit.sourceTaskId) continue;
    const payload = publicSeoPayloadSchema.safeParse(audit.payload);
    if (!payload.success) continue;
    const audited = new Set(payload.data.pageUrls.map(normalizeSeoUrl));
    auditedPagesForTask.set(audit.sourceTaskId, audited);
    const valid = taskIndexing(privateRows, audit.sourceTaskId);
    const named = indexingIssuePages(payload.data.findings);
    const visibleDate = matchesSeoPeriod(audit.observedAt, query);
    for (const normalized of audited) {
      if (!selectedUrls.has(normalized)) continue;
      const issues = pageIndexIssues(
        valid,
        audited,
        normalized,
        named.has(normalized),
      );
      if (issues.length)
        counts.set(audit.id, (counts.get(audit.id) ?? 0) + issues.length);
      if (!visibleDate || latestPage.has(normalized)) continue;
      // A newer audit without a Console issue must never inherit an older audit's Console finding.
      latestPage.set(normalized, audit.sourceTaskId);
      if (!valid) continue;
      for (const [url, assessment] of issues) {
        const id = `${audit.id}:google-index:${url}`;
        const action = inspected.has(url)
          ? null
          : googleIndexAction(audit.id, id, normalized, assessment);
        // The newest Task of the same URL's fix, from any audit, is this Action's Task.
        const link = action
          ? links.actionTasks
              .filter((row) => row.actionId === action.id)
              .sort((x, y) => y.createdAt.getTime() - x.createdAt.getTime())[0]
          : undefined;
        if (action) {
          actions.push(
            link
              ? {
                  ...action,
                  taskId: link.taskId,
                  status:
                    links.taskStatuses.get(link.taskId) === "COMPLETED"
                      ? "implemented"
                      : "task_created",
                }
              : action,
          );
        }
        findings.push({
          id,
          observationId: audit.id,
          pageUrl: normalized,
          ...(url !== normalized ? { relatedPageUrl: assessment.pageUrl } : {}),
          device: null,
          rowId: INDEXING_ROW_ID,
          title: assessment.issue?.title ?? LEGACY_TITLE,
          severity: assessment.issue?.severity ?? LEGACY_SEVERITY,
          evidence: [
            assessment.reason,
            ...assessment.evidence,
            `Google indexing status checked at ${assessment.checkedAt ?? valid.checkedAt}.`,
          ],
          suggestedFix: assessment.suggestedFix,
          visibility: "PRIVATE",
          sourceRef: valid.receiptHash,
          observedAt: assessment.checkedAt ?? valid.checkedAt,
        });
      }
      for (const url of pageAssessments(valid, audited, normalized).keys())
        inspected.add(url);
    }
  }
  return {
    findings,
    actions,
    counts,
    triage: newestIndexTriage(
      privateRows,
      selectedUrls,
      latestPage,
      auditedPagesForTask,
    ),
    siteSearchConsole: siteSearchConsole(
      privateRows,
      auditRows.filter((audit) => matchesSeoPeriod(audit.observedAt, query)),
      links,
    ),
  };
}

/** The same private issues count once in that viewer's audit summary and timeline. */
export function withIndexIssueCounts<
  T extends { id?: string; observationId?: string; issues: number | null },
>(rows: T[], counts: Map<string, number>): T[] {
  return rows.map((row) =>
    row.issues === null
      ? row
      : {
          ...row,
          issues:
            row.issues + (counts.get(row.id ?? row.observationId ?? "") ?? 0),
        },
  );
}

/**
 * The rated indexing Actions of one audit from the private result this viewer reads, for a Task. The caller loads the
 * newest such row of that audit's Task: until 2026-12-12 only the viewer's own, now any member's in an organization
 * Workspace (ADR 0095).
 */
export function auditIndexActions(
  audit: ProjectSeoObservation,
  privateRow: ProjectSeoObservation,
) {
  if (audit.kind !== "audit_full" || !audit.sourceTaskId) return [];
  const payload = publicSeoPayloadSchema.safeParse(audit.payload);
  const valid = taskIndexing([privateRow], audit.sourceTaskId);
  if (!payload.success || !valid) return [];
  const audited = new Set(payload.data.pageUrls.map(normalizeSeoUrl));
  const named = indexingIssuePages(payload.data.findings);
  return [...audited].flatMap((normalized) =>
    pageIndexIssues(valid, audited, normalized, named.has(normalized)).flatMap(
      ([url, assessment]) => {
        const action = googleIndexAction(
          audit.id,
          `${audit.id}:google-index:${url}`,
          normalized,
          assessment,
        );
        // The Task names the URL to fix; the Action keeps the audited page its finding joins.
        return action ? [{ action, inspectedUrl: assessment.pageUrl }] : [];
      },
    ),
  );
}

/**
 * Whether any later private indexing result this viewer reads inspected this URL (in an organization Workspace, any
 * member's since 2026-12-12, ADR 0095). A newer Google verdict on the URL replaces an older audit's fix of it, whatever
 * the viewer's page selection or date range.
 */
export function laterIndexingInspected(
  laterRows: ProjectSeoObservation[],
  pageUrl: string,
) {
  const url = normalizeSeoUrl(pageUrl);
  return laterRows.some((row) => {
    const triage = row.sourceTaskId && taskIndexing([row], row.sourceTaskId);
    return triage
      ? triage.assessments.some(
          // An unavailable assessment holds no Google answer, so it supersedes nothing.
          (assessment) =>
            assessment.status !== "unavailable" &&
            normalizeSeoUrl(assessment.pageUrl) === url,
        )
      : false;
  });
}
