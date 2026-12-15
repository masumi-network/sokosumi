import type { PublicSeoPayload } from "@/helpers/project-seo-report";
import type { SeoRunDiff } from "@/schemas/project-seo-run-diff.schema";

import { SEO_ISSUE_SEVERITIES } from "./project-seo-check-identity";
import { issueKey, type Selected } from "./project-seo-run-diff";

type Issue = SeoRunDiff["fixed"][number];

/**
 * The issues each action on the selected pages cites. An action that cites no issue has no identity and is left out.
 * So is an action that cites a finding the comparison does not read (a rule only one check ran): judged on the rest of
 * its issues, it could count as solved while the later check never read the missing one.
 */
function citedIssues(payload: PublicSeoPayload, selected: Selected) {
  const findings = new Map(payload.findings.map((row) => [row.id, row]));
  return payload.actions
    .filter(
      (action) =>
        selected(action.pageUrl) &&
        action.findingIds.every((id) => findings.has(id)),
    )
    .map(
      (action) =>
        new Set(
          action.findingIds.flatMap((id) => {
            const finding = findings.get(id);
            return finding &&
              SEO_ISSUE_SEVERITIES.has(finding.severity) &&
              selected(finding.pageUrl)
              ? [issueKey(payload, finding)]
              : [];
          }),
        ),
    )
    .filter((issues) => issues.size > 0);
}

/**
 * New: a later action whose every issue is new, that is the earlier check read it clear. An earlier check that stored no
 * action therefore turns no open issue into a new action. Solved: an earlier action whose every issue the later check
 * found fixed.
 */
export function seoRunActionChange(
  earlier: PublicSeoPayload,
  later: PublicSeoPayload,
  selected: Selected,
  diff: { added: Issue[]; fixed: Issue[] },
): NonNullable<SeoRunDiff["actions"]> {
  const appeared = new Set(diff.added.map((row) => issueKey(later, row)));
  const resolved = new Set(diff.fixed.map((row) => issueKey(earlier, row)));
  return {
    newCount: citedIssues(later, selected).filter((issues) =>
      [...issues].every((key) => appeared.has(key)),
    ).length,
    solvedCount: citedIssues(earlier, selected).filter((issues) =>
      [...issues].every((key) => resolved.has(key)),
    ).length,
  };
}
