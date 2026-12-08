"use client";

import type { ProjectSeoRunDiff } from "@sokosumi/core-client";
import { GitCompareArrows } from "lucide-react";
import { useTranslations } from "next-intl";
import { useSeoResultTranslations } from "@/i18n/use-seo-result-translations";
import { cn } from "@/lib/utils";
import {
  SeoRunDiff,
  SeoRunDiffIssue,
  SeoRunDiffLabelledList,
  SeoRunLinkRows,
  useSeoRunDiffTitle,
} from "./seo-run-diff";
import {
  type SeoPageLinkCount,
  seoRunDiffPriority,
  seoRunDiffView,
} from "./seo-run-diff-model";
import { SeoFoldSummary, SeoTooltip } from "./seo-shared";

const CARD_CLASS = "border-border mt-1 space-y-3 border-t pt-3 text-sm";

/**
 * What the newest check changed, open on the Agent tab: how many failed tests are new, fixed and still failing, the
 * backlink and linking-site counts of the selected pages as both checks read them, the failed test to fix first,
 * the first move of the previous plan where the earlier check wrote one, and every change in a fold. A comparison
 * with no issue counts stays in its fold.
 */
export function SeoRunDiffCard({ diff }: { diff: ProjectSeoRunDiff }) {
  const t = useSeoResultTranslations("App.Seo");
  const ui = useTranslations("App.Seo");
  // Test results, not the actions of the headline: the headline counts the list under the card.
  const title = useSeoRunDiffTitle(diff, "runDiff.cardTitle");
  const view = seoRunDiffView(diff);
  const foldBadge =
    view.kind === "notComparable" ? t("runDiff.notComparableBadge") : null;
  const fold = (label: string, pageLinks: boolean) => (
    <details
      data-testid="seo-agent-run-diff"
      className="bg-senary border-border rounded-lg border px-3.5 py-2.5"
    >
      <SeoFoldSummary className="text-foreground flex w-full items-center justify-between gap-2 text-xs font-medium">
        <span className="flex min-w-0 items-center gap-2">
          <GitCompareArrows
            aria-hidden
            className="text-muted-foreground size-3.5 shrink-0"
          />
          <span lang="en" className="truncate">
            {label}
          </span>
        </span>
        {foldBadge ? (
          <SeoTooltip content={ui("tooltips.runNotComparable")}>
            <span
              lang="en"
              className="bg-background border-border text-muted-foreground text-2xs ms-auto shrink-0 rounded-full border px-2 py-0.5 font-normal"
            >
              {foldBadge}
            </span>
          </SeoTooltip>
        ) : null}
      </SeoFoldSummary>
      <div className="border-border mt-2.5 border-t pt-2.5">
        {/* The open card shows the link counts itself: its fold leaves them out. */}
        <SeoRunDiff diff={diff} pageLinks={pageLinks} />
      </div>
    </details>
  );
  // The first move of the plan the earlier check wrote: only where it had one.
  const previous = diff.previousPlan ? (
    <SeoRunDiffPreviousPlan plan={diff.previousPlan} />
  ) : null;
  // Not comparable, or a check with no issue total, such as a ranking check: three counts would claim a scope it lacks.
  if (view.kind === "notComparable" || !view.issues)
    return previous ? (
      <div lang="en" className={CARD_CLASS}>
        {previous}
        {fold(t("runDiff.open"), true)}
      </div>
    ) : (
      fold(t("runDiff.open"), true)
    );
  const priority = seoRunDiffPriority(diff);
  return (
    // No region of its own: the full comparison in its fold already is one, under the same name.
    <div lang="en" className={CARD_CLASS} data-testid="seo-agent-run-diff-card">
      <div>
        <h4 className="font-medium">{title}</h4>
        {/* Before and now, or now alone after a check with no issue count: the counts under it add up to it. */}
        <p className="text-muted-foreground text-xs">
          {view.issues.from === null
            ? t("runDiff.issuesNow", { to: view.issues.to })
            : t("runDiff.issues", {
                from: view.issues.from,
                to: view.issues.to,
              })}
        </p>
      </div>
      <dl className="grid grid-cols-3 gap-2">
        {view.lists.map((list) => (
          <div key={list.id} className="bg-muted rounded-md px-3 py-2">
            <dt className="text-muted-foreground text-xs">
              {t(`runDiff.count.${list.id}`)}
            </dt>
            <dd
              className={cn(
                "text-lg font-semibold tabular-nums",
                list.total > 0 &&
                  list.id === "new" &&
                  "text-status-destructive",
                list.total > 0 && list.id === "fixed" && "text-status-success",
              )}
            >
              {list.total}
            </dd>
          </div>
        ))}
      </dl>
      {view.rulebookChange || view.notCheckedAgain || view.notCheckedBefore ? (
        <div className="text-muted-foreground space-y-1 text-xs">
          {/* The counts cover only the rules both checks ran: say so beside them, not only in the fold. */}
          {view.rulebookChange ? (
            <p>{t("runDiff.rulebookChange", view.rulebookChange)}</p>
          ) : null}
          {/* Issues with no clear result in one check are outside the counts: say so beside them. */}
          {view.notCheckedAgain ? (
            <p>
              {t("runDiff.notCheckedAgain", { count: view.notCheckedAgain })}
            </p>
          ) : null}
          {view.notCheckedBefore ? (
            <p>
              {t("runDiff.notCheckedBefore", {
                count: view.notCheckedBefore,
              })}
            </p>
          ) : null}
        </div>
      ) : null}
      {previous}
      {priority ? (
        <div className="space-y-1">
          <SeoRunDiffLabelledList label={t("runDiff.priority.label")}>
            <SeoRunDiffIssue issue={priority.issue} />
          </SeoRunDiffLabelledList>
          {/* Why this one leads: it is new, or it was failing before the check too. */}
          <p className="text-muted-foreground">
            {t(`runDiff.priority.${priority.reason}`)}
          </p>
        </div>
      ) : null}
      {view.pageLinks.length ? (
        <SeoRunDiffLabelledList label={t("runDiff.pageLinks.title")}>
          <SeoRunLinkRows links={view.pageLinks} />
        </SeoRunDiffLabelledList>
      ) : null}
      {fold(t("runDiff.all"), false)}
    </div>
  );
}

/**
 * The priority of the plan the earlier check wrote, what this check found on it, and the one next action. The counts
 * and lists around it are the evidence, so this names none: it says what the check read, not that the move caused it.
 */
function SeoRunDiffPreviousPlan({
  plan,
}: {
  plan: NonNullable<ProjectSeoRunDiff["previousPlan"]>;
}) {
  const t = useSeoResultTranslations("App.Seo");
  return (
    <div className="space-y-1">
      <p className="text-muted-foreground text-xs font-medium">
        {t("runDiff.previousPlan.label")}
      </p>
      <p>{plan.action}</p>
      {/* A move this check did not measure has no result yet: the plan's own check says what to measure. */}
      <p className="text-muted-foreground">
        {t(`runDiff.previousPlan.status.${plan.status}`)}
      </p>
      {plan.status === "unmeasured" ? <p>{plan.nextCheck}</p> : null}
    </div>
  );
}

/** The link counts of a first read of the selected own pages: the baseline the next comparable check changes. */
export function SeoRunDiffBaseline({ links }: { links: SeoPageLinkCount[] }) {
  const t = useSeoResultTranslations("App.Seo");
  return (
    <div
      lang="en"
      className="border-border mt-1 space-y-2 border-t pt-3 text-sm"
      data-testid="seo-agent-link-baseline"
    >
      <SeoRunDiffLabelledList label={t("runDiff.pageLinks.title")}>
        <SeoRunLinkRows links={links} />
      </SeoRunDiffLabelledList>
      <p className="text-muted-foreground">{t("runDiff.baseline")}</p>
    </div>
  );
}
