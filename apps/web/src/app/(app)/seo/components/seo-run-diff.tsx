"use client";

import type { ProjectSeoRunDiff } from "@sokosumi/core-client";
import { type ReactNode, useId } from "react";
import {
  useSeoResultFormatter,
  useSeoResultTranslations,
} from "@/i18n/use-seo-result-translations";
import { cn } from "@/lib/utils";
import { pathOf } from "./seo-monitor-change";
import { pageDetailLinkName } from "./seo-overview-model";
import {
  type SeoPageLinkChange,
  type SeoPageLinkCount,
  type SeoRunDiffList,
  seoRunDiffView,
} from "./seo-run-diff-model";
import { SeoEmpty, SeoSeverity } from "./seo-shared";

type LinkReading = SeoPageLinkChange | SeoPageLinkCount;

/**
 * What a check changed against the earlier comparable check: the issues that are new, fixed and still open, and
 * the backlink and linking-site counts of the selected own pages. The lists use fourth-level headings. `titled`
 * adds the third-level heading where no caller names the section. `pageLinks` off leaves the link counts to the
 * card around it, which shows them open.
 */
export function SeoRunDiff({
  diff,
  titled,
  pageLinks = true,
  counts = false,
}: {
  diff: ProjectSeoRunDiff;
  titled?: boolean;
  pageLinks?: boolean;
  /** Lead with the new, fixed and still failing counts, and list only the groups that hold an issue. */
  counts?: boolean;
}) {
  const t = useSeoResultTranslations("App.Seo");
  const view = seoRunDiffView(diff);
  const title = useSeoRunDiffTitle(diff);
  // The counts say "0" already: an empty group under them would only say "None" again.
  const tiles = counts && view.kind !== "notComparable" && view.issues;
  return (
    <section
      lang="en"
      aria-label={titled ? undefined : title}
      className="space-y-3 text-sm"
      data-testid="seo-run-diff"
    >
      {titled ? <h3 className="font-medium">{title}</h3> : null}
      {view.kind === "notComparable" ? (
        <SeoEmpty
          title={t("runDiff.notComparable.title")}
          body={
            view.reason ? t(`runDiff.notComparable.${view.reason}`) : undefined
          }
        />
      ) : (
        <>
          {view.rulebookChange ? (
            <p className="text-muted-foreground">
              {t("runDiff.rulebookChange", view.rulebookChange)}
            </p>
          ) : null}
          {tiles ? <SeoRunDiffCounts lists={view.lists} /> : null}
          {view.issues ? (
            <p className="text-muted-foreground">
              {view.issues.from === null
                ? t("runDiff.issuesNow", { to: view.issues.to })
                : t("runDiff.issues", {
                    from: view.issues.from,
                    to: view.issues.to,
                  })}
            </p>
          ) : null}
          {view.lists
            .filter((list) => !tiles || list.total > 0)
            .map((list) => (
              <DiffList
                key={list.id}
                title={t(`runDiff.${list.id}`, { count: list.total })}
                more={list.more}
                empty={list.total === 0}
              >
                {list.items.map((item) => (
                  <SeoRunDiffIssue
                    key={JSON.stringify([item.pageUrl, item.rowId])}
                    issue={item}
                  />
                ))}
              </DiffList>
            ))}
          {view.notCheckedAgain ? (
            <p className="text-muted-foreground">
              {t("runDiff.notCheckedAgain", { count: view.notCheckedAgain })}
            </p>
          ) : null}
          {view.notCheckedBefore ? (
            <p className="text-muted-foreground">
              {t("runDiff.notCheckedBefore", { count: view.notCheckedBefore })}
            </p>
          ) : null}
          {!view.lists.length && !view.moveCount && !view.pageLinks.length ? (
            <p className="text-muted-foreground">{t("runDiff.noMoves")}</p>
          ) : null}
          {pageLinks && view.pageLinks.length ? (
            <DiffList title={t("runDiff.pageLinks.title")} more={0}>
              <SeoRunLinkRows links={view.pageLinks} />
            </DiffList>
          ) : null}
          {view.moveCount ? (
            <DiffList
              title={t("runDiff.moves", { count: view.moveCount })}
              more={view.moreMoves}
            >
              {view.moves.map((move) => (
                <li
                  key={JSON.stringify([
                    move.pageUrl,
                    move.keyword,
                    move.device,
                  ])}
                  className={cn(
                    "break-words",
                    move.to > move.from && "text-status-destructive",
                  )}
                >
                  {t("monitor.change.move", {
                    keyword: move.keyword,
                    from: move.from,
                    to: move.to,
                  })}{" "}
                  <span className="text-muted-foreground break-all">
                    {pathOf(move.pageUrl)}
                    {move.device
                      ? ` (${t("timeline.device", { device: move.device })})`
                      : null}
                  </span>
                </li>
              ))}
            </DiffList>
          ) : null}
        </>
      )}
    </section>
  );
}

/** The heading of a comparison: the UTC day of the earlier check, as the runs row names its days. */
export function useSeoRunDiffTitle(
  diff: ProjectSeoRunDiff,
  key: "runDiff.title" | "runDiff.cardTitle" = "runDiff.title",
) {
  const t = useSeoResultTranslations("App.Seo");
  const format = useSeoResultFormatter();
  return t(key, {
    // The workspace reaches the page as JSON, so the date is a string.
    day: format.dateTime(new Date(diff.from), {
      dateStyle: "medium",
      timeZone: "UTC",
    }),
  });
}

/** One issue of a comparison: its rule, its page and device, and its severity. */
export function SeoRunDiffIssue({
  issue,
}: {
  issue: ProjectSeoRunDiff["new"][number];
}) {
  const t = useSeoResultTranslations("App.Seo");
  return (
    // The rule first, its page and device under it, the impact at the end of the row.
    <li className="flex items-start justify-between gap-3">
      <div className="min-w-0">
        <p className="break-words">{issue.title}</p>
        <p className="text-muted-foreground text-xs break-all">
          {pathOf(issue.pageUrl)}
          {issue.device
            ? ` (${t("timeline.device", { device: issue.device })})`
            : null}
        </p>
      </div>
      <SeoSeverity severity={issue.severity} />
    </li>
  );
}

/** How many failed tests are new, fixed and still failing, as three figures side by side. */
export function SeoRunDiffCounts({
  lists,
}: {
  lists: Pick<SeoRunDiffList, "id" | "total">[];
}) {
  const t = useSeoResultTranslations("App.Seo");
  return (
    <dl className="grid grid-cols-3 gap-2">
      {lists.map((list) => (
        <div key={list.id} className="bg-muted rounded-md px-3 py-2">
          <dt className="text-muted-foreground text-xs">
            {t(`runDiff.count.${list.id}`)}
          </dt>
          <dd
            className={cn(
              "text-lg font-semibold tabular-nums",
              list.total > 0 && list.id === "new" && "text-status-destructive",
              list.total > 0 && list.id === "fixed" && "text-status-success",
            )}
          >
            {list.total}
          </dd>
        </div>
      ))}
    </dl>
  );
}

/** A list under its small label, as the card names its lists: the label is the list's accessible name. */
export function SeoRunDiffLabelledList({
  label,
  children,
}: {
  label: string;
  children: ReactNode;
}) {
  const id = useId();
  return (
    <div className="space-y-1">
      <p id={id} className="text-muted-foreground text-xs font-medium">
        {label}
      </p>
      {/* Safari drops the list role of a list without markers. */}
      <ul role="list" aria-labelledby={id} className="space-y-1">
        {children}
      </ul>
    </div>
  );
}

/** One page with its link counts: the page's path, then each count in the words of the competitor rows. */
export function SeoRunLinkRows({ links }: { links: LinkReading[] }) {
  const t = useSeoResultTranslations("App.Seo");
  const hosts = new Set(
    links.map(({ pageUrl }) =>
      URL.canParse(pageUrl) ? new URL(pageUrl).host : null,
    ),
  );
  const commonSite = hosts.size === 1 ? (links[0]?.pageUrl ?? "") : "";
  function fact(metric: string, reading: LinkReading["backlinks"]) {
    if (reading === null) return t("runDiff.pageLinks.unmeasured", { metric });
    /** The backlinks and the linking sites of one page, as the one read that stored them measured them. */
    if (typeof reading === "number")
      return t("runDiff.pageLinks.count", { metric, count: reading });
    /** The backlinks and the linking sites of one page, as two reads measured them. A count one read lacks says so: it is no zero. */
    return t("runDiff.pageLinks.change", {
      metric,
      from: reading.from,
      to: reading.to,
    });
  }
  return links.map((link) => (
    <li key={link.pageUrl} className="flex flex-wrap items-baseline gap-x-2">
      <span className="text-muted-foreground min-w-0 break-all">
        {pageDetailLinkName(link.pageUrl, commonSite)}
      </span>
      <span className="tabular-nums">
        {fact(t("competitors.backlinks"), link.backlinks)}
      </span>
      <span className="tabular-nums">
        {fact(t("competitors.domainsShort"), link.referringDomains)}
      </span>
    </li>
  ));
}

function DiffList({
  title,
  more,
  empty,
  children,
}: {
  title: string;
  more: number;
  empty?: boolean;
  children: ReactNode;
}) {
  const t = useSeoResultTranslations("App.Seo");
  return (
    <div className="space-y-1">
      <h4 className="font-medium">{title}</h4>
      {empty ? (
        <p className="text-muted-foreground">{t("runDiff.none")}</p>
      ) : (
        // Safari drops the list role of a list without markers.
        <ul role="list" className="space-y-2">
          {children}
        </ul>
      )}
      {more ? (
        <p className="text-muted-foreground">
          {t("runDiff.more", { count: more })}
        </p>
      ) : null}
    </div>
  );
}
