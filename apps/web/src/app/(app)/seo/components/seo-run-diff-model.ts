import type {
  ProjectSeoRunDiff,
  ProjectSeoWorkspace,
} from "@sokosumi/core-client";
import { SEO_ISSUE_SEVERITY_NAMES } from "./seo-overview-model";
import { isSeoRuleCheck } from "./seo-runs-model";
import type { SeoStopNode } from "./seo-timeline-model";

type Issue = ProjectSeoRunDiff["new"][number];
/** Two distinct reads of the backlinks and the linking sites of one selected own page. */
export type SeoPageLinkChange = NonNullable<
  ProjectSeoRunDiff["numbers"]["pageLinks"]
>[number];
/** The link counts one read stored for a selected own page. Null where it read no count: that is no zero. */
export type SeoPageLinkCount = {
  pageUrl: string;
  backlinks: number | null;
  referringDomains: number | null;
};

export interface SeoRunDiffList {
  id: "new" | "fixed" | "stillOpen";
  items: Issue[];
  /** All issues of this kind. Core sends only the first rows of a long list. */
  total: number;
  /** The issues the list does not name. */
  more: number;
}

export type SeoRunDiffView =
  | {
      kind: "notComparable";
      reason: NonNullable<ProjectSeoRunDiff["reason"]> | null;
    }
  | {
      kind: "compared";
      lists: SeoRunDiffList[];
      notCheckedAgain: number;
      notCheckedBefore: number;
      /** Null where the newer check has no issue count. `from` is null where only the earlier check has none. */
      issues: { from: number | null; to: number } | null;
      moves: ProjectSeoRunDiff["numbers"]["moves"];
      moveCount: number;
      moreMoves: number;
      /** Set where the rulebook changed: only the rules both checks tested are compared. */
      rulebookChange: NonNullable<ProjectSeoRunDiff["rulebookChange"]> | null;
      /** Set where the two checks did not both read every selected page: only these pages are compared. */
      pages: NonNullable<ProjectSeoRunDiff["pages"]> | null;
      /** The selected own pages both checks read: empty where the earlier check read none of them. */
      pageLinks: SeoPageLinkChange[];
    };

/** What the check with this id changed against the earlier comparable check. The first check of a kind has none. */
export function seoRunDiffOf(
  workspace: Pick<ProjectSeoWorkspace, "runs">,
  observationId: string | undefined,
): ProjectSeoRunDiff | null {
  if (!observationId) return null;
  return (
    workspace.runs?.find((run) => run.observationId === observationId)
      ?.runDiff ?? null
  );
}

/** An issue disappearing from the comparison is not proof that the action passed its recheck. */
export function seoRunActionChange(
  workspace: Pick<ProjectSeoWorkspace, "runs">,
  observationId: string | undefined,
) {
  if (!observationId) return null;
  const run = workspace.runs?.find(
    (row) => row.observationId === observationId,
  );
  const diff = run?.runDiff;
  const newCount = diff?.comparable ? (diff.actions?.newCount ?? 0) : 0;
  const solvedCount = run?.recheck?.actions.passed ?? 0;
  return newCount || solvedCount ? { newCount, solvedCount } : null;
}

/** The failed test to fix first: the worst that is new or still failing, a new one before one that stays. */
export function seoRunDiffPriority(
  diff: ProjectSeoRunDiff,
): { issue: Issue; reason: "new" | "stillOpen" } | null {
  const rank = (issue: Issue) =>
    SEO_ISSUE_SEVERITY_NAMES.indexOf(issue.severity);
  const worst = (issues: Issue[]) =>
    issues.reduce((lead, issue) => (rank(issue) < rank(lead) ? issue : lead));
  const added = diff.new.length ? worst(diff.new) : null;
  const open = diff.stillOpen.length ? worst(diff.stillOpen) : null;
  if (added && open)
    return rank(added) <= rank(open)
      ? { issue: added, reason: "new" }
      : { issue: open, reason: "stillOpen" };
  return added
    ? { issue: added, reason: "new" }
    : open
      ? { issue: open, reason: "stillOpen" }
      : null;
}

/**
 * The link counts the check with this id read for the selected own pages: the baseline of the next comparison.
 * Null where it read none, and where a newer read replaced every row of it.
 */
export function seoLinkBaseline(
  workspace: Pick<ProjectSeoWorkspace, "competitors">,
  observationId: string | undefined,
): SeoPageLinkCount[] | null {
  if (!observationId) return null;
  const rows = workspace.competitors.filter(
    (row) =>
      row.role === "page" &&
      row.observationId === observationId &&
      (row.backlinks !== null || row.referringDomains !== null),
  );
  return rows.length
    ? rows.map(({ url, backlinks, referringDomains }) => ({
        pageUrl: url,
        backlinks,
        referringDomains,
      }))
    : null;
}

/** The newest page check of a stop's events, as the day counts: a ranking check there may be an older one. */
export function seoStopCheckId(nodes: SeoStopNode[]): string | undefined {
  return nodes.find(
    ({ observation }) => observation && isSeoRuleCheck(observation.kind),
  )?.observation?.id;
}

export function seoRunDiffView(diff: ProjectSeoRunDiff): SeoRunDiffView {
  if (!diff.comparable)
    return { kind: "notComparable", reason: diff.reason ?? null };
  const list = (
    id: SeoRunDiffList["id"],
    items: Issue[],
    total: number,
  ): SeoRunDiffList => ({
    id,
    items,
    total,
    more: Math.max(0, total - items.length),
  });
  const { issues, moves, moveCount, pageLinks } = diff.numbers;
  // Two checks that read only rankings have no issues to list: their moves say what changed, or that none moved.
  const ranksOnly = issues.from === null && issues.to === null;
  return {
    kind: "compared",
    lists: ranksOnly
      ? []
      : [
          list("new", diff.new, diff.newCount),
          list("fixed", diff.fixed, diff.fixedCount),
          list("stillOpen", diff.stillOpen, diff.stillOpenCount),
        ],
    notCheckedAgain: diff.notCheckedAgain,
    notCheckedBefore: diff.notCheckedBefore,
    issues: issues.to === null ? null : { from: issues.from, to: issues.to },
    moves,
    moveCount,
    moreMoves: Math.max(0, moveCount - moves.length),
    rulebookChange: diff.rulebookChange ?? null,
    pages: diff.pages ?? null,
    pageLinks: pageLinks ?? [],
  };
}
