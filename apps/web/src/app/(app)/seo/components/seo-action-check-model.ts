import type {
  ProjectSeoAction,
  ProjectSeoPage,
  ProjectSeoWorkspace,
} from "@sokosumi/core-client";
import { SEO_COUNTRIES } from "./seo-form-model";
import { seoPageKey } from "./seo-serp-features-model";

/**
 * The rules the free page check reads from a page's raw HTML, as the SEO worker declares them (`RAW_ROWS` in
 * seo-bot `agent/lib/analysis-run.ts`). A fix of any other rule needs a rendered or a paid check, so a free check of
 * its page says nothing about it. Core answers a fix only from the rules its findings name.
 */
export const SEO_HTML_CHECK_ROWS: ReadonlySet<string> = new Set([
  "AC-01",
  "AC-05",
  "AC-07",
  "AC-08",
  "AC-09",
  "AC-10",
  "AC-11",
  "AC-12",
  "O-02",
  "O-06",
  "O-07",
  "O-09",
  "O-10",
  "O-15",
  "SD-01",
]);

const CLOSED_STATUSES: ReadonlySet<ProjectSeoAction["status"]> = new Set([
  "canceled",
  "failed",
]);

/** The page a free check reads, in the market of the check that found the fix. */
export interface SeoFixCheckTarget {
  page: ProjectSeoPage;
  countryCode: string;
  languageCode: string;
}

export type SeoFixCheck =
  | ({ ok: true } & SeoFixCheckTarget)
  | { ok: false; reason: "kind" | "closed" | "page" | "rules" | "market" };

/**
 * What a free check of a fix needs, when that check can answer the fix: a fix that is still open, on a page of the
 * workspace, whose findings all name rules the free check reads on that page, in the market of its own check. Core
 * keys an issue by page, rule, device and market, so without that check's market no later check can match it.
 */
export function seoFixCheckTarget(
  action: ProjectSeoAction,
  workspace: Pick<ProjectSeoWorkspace, "pages" | "findings" | "observations">,
): SeoFixCheck {
  if (action.kind !== "fix") return { ok: false, reason: "kind" };
  if (CLOSED_STATUSES.has(action.status))
    return { ok: false, reason: "closed" };
  const pageKey = seoPageKey(action.pageUrl);
  const page = workspace.pages.find((item) => seoPageKey(item.url) === pageKey);
  if (!page) return { ok: false, reason: "page" };
  const findings = workspace.findings.filter(
    (finding) =>
      finding.observationId === action.observationId &&
      action.findingIds.includes(finding.id),
  );
  if (
    !findings.length ||
    action.findingIds.some(
      (id) => !findings.some((finding) => finding.id === id),
    ) ||
    findings.some(
      (finding) =>
        seoPageKey(finding.pageUrl) !== pageKey ||
        !SEO_HTML_CHECK_ROWS.has(finding.rowId),
    )
  )
    return { ok: false, reason: "rules" };
  const source = workspace.observations.find(
    (row) => row.id === action.observationId,
  );
  if (
    !source?.countryCode ||
    !source.languageCode ||
    !/^[a-z]{2}$/.test(source.languageCode) ||
    !SEO_COUNTRIES.some((country) => country === source.countryCode)
  )
    return { ok: false, reason: "market" };
  return {
    ok: true,
    page,
    countryCode: source.countryCode,
    languageCode: source.languageCode,
  };
}

type Observation = ProjectSeoWorkspace["observations"][number];
type Analyses = ProjectSeoWorkspace["analyses"];

function selectionKey(workspace: ProjectSeoWorkspace): string {
  const { id, version, pageIds, from, to } = workspace.scope;
  return JSON.stringify([
    workspace.projectId,
    workspace.auditId,
    id,
    version,
    pageIds,
    from,
    to,
  ]);
}

function readsPage(pageIds: string[], pageId: string): boolean {
  return pageIds.length === 1 && pageIds[0] === pageId;
}

export interface SeoFixCheckReceipt {
  action: Pick<ProjectSeoAction, "id" | "observationId" | "title">;
  findings: Pick<
    ProjectSeoWorkspace["findings"][number],
    "pageUrl" | "rowId" | "device"
  >[];
  source: Observation;
  selection: string;
  pageId: string;
  analysis: Analyses[number];
}

export function seoFixCheckReceipt(
  action: ProjectSeoAction,
  target: Extract<SeoFixCheck, { ok: true }>,
  workspace: ProjectSeoWorkspace,
  accepted: Analyses,
): SeoFixCheckReceipt | null {
  const source = workspace.observations.find(
    ({ id }) => id === action.observationId,
  );
  if (!source) return null;
  // The mutation returns a workspace. Track the check only if its new Task is unambiguous.
  const previous = new Set(workspace.analyses.map(({ id }) => id));
  const candidates = accepted.filter(
    (analysis) =>
      analysis.kind === "page_check" &&
      readsPage(analysis.pageIds, target.page.id) &&
      !previous.has(analysis.id),
  );
  const [analysis] = candidates;
  if (candidates.length !== 1 || !analysis?.taskId) return null;
  return {
    action,
    findings: workspace.findings.filter(
      (finding) =>
        finding.observationId === source.id &&
        action.findingIds.includes(finding.id),
    ),
    source,
    selection: selectionKey(workspace),
    pageId: target.page.id,
    analysis,
  };
}

type SeoFixCheckOutcome =
  | "waiting"
  | "gone"
  | "completed"
  | "fixed"
  | "failing";

export function seoFixCheckOutcome(
  receipt: SeoFixCheckReceipt,
  workspace: ProjectSeoWorkspace,
): SeoFixCheckOutcome {
  if (selectionKey(workspace) !== receipt.selection) return "gone";
  const { analysis, pageId, source } = receipt;
  const sourceTime = +new Date(source.observedAt);
  const acceptedTime = +new Date(analysis.createdAt);
  const current = workspace.analyses.find(
    (item) =>
      item.id === analysis.id &&
      item.taskId === analysis.taskId &&
      item.kind === "page_check" &&
      readsPage(item.pageIds, pageId),
  );
  if (analysis.status === "failed" || current?.status === "failed")
    return "gone";
  const read = workspace.observations.find(
    (row) =>
      row.kind === "page_check" &&
      row.sourceTaskId === analysis.taskId &&
      readsPage(row.pageIds, pageId) &&
      row.countryCode === source.countryCode &&
      row.languageCode === source.languageCode &&
      +new Date(row.observedAt) >= acceptedTime &&
      +new Date(row.observedAt) > sourceTime,
  );
  // Core commits the report and completes the analysis together. A historical
  // range or the history limit can hide that report from this view.
  if (!read) return current?.status === "completed" ? "completed" : "waiting";
  const readTime = +new Date(read.observedAt);
  const action = workspace.actions.find(
    (item) => item.id === receipt.action.id && item.observationId === source.id,
  );
  if (
    action?.lastCheckAt &&
    +new Date(action.lastCheckAt) === readTime &&
    action.lastCheckResult
  )
    return action.lastCheckResult;

  const diff = workspace.runs?.find(
    (run) => run.observationId === read.id,
  )?.runDiff;
  const uniqueOriginal = workspace.observations.filter(
    (row) =>
      row.kind === source.kind &&
      +new Date(row.observedAt) === sourceTime &&
      row.pageIds.includes(pageId) &&
      row.countryCode === source.countryCode &&
      row.languageCode === source.languageCode &&
      row.rulebookVersion === source.rulebookVersion,
  );
  if (
    diff?.comparable &&
    !diff.rulebookChange &&
    read.kind === source.kind &&
    read.source === source.source &&
    read.rulebookVersion === source.rulebookVersion &&
    +new Date(diff.from) === sourceTime &&
    +new Date(diff.to) === readTime &&
    uniqueOriginal.length === 1 &&
    uniqueOriginal[0].id === source.id &&
    receipt.findings.length > 0 &&
    receipt.findings.every((finding) =>
      diff.fixed.some(
        (issue) =>
          issue.rowId === finding.rowId &&
          issue.device === finding.device &&
          seoPageKey(issue.pageUrl) === seoPageKey(finding.pageUrl),
      ),
    )
  )
    return "fixed";
  return "completed";
}
