"use client";

import type { ProjectSeoWorkspace } from "@sokosumi/core-client";
import { useState } from "react";
import { HOLDER_ITEM_CLASS } from "@/components/ui/holder-surface";
import { seoResultFormat } from "@/i18n/seo-result-messages";
import { useSeoResultTranslations } from "@/i18n/use-seo-result-translations";
import { cn } from "@/lib/utils";
import {
  SeoFoldSummary,
  SeoMetaLine,
  SeoPageLink,
  SeoSection,
  SeoShowMore,
  seoSiteUrl,
} from "./seo-shared";

type SiteSearchConsole = NonNullable<ProjectSeoWorkspace["siteSearchConsole"]>;
type RefreshCause = NonNullable<
  SiteSearchConsole["refreshQueue"]
>["rows"][number]["cause"];

/** Rows a list shows before its show-more button. */
const FIRST_ROWS = 10;
const CAUSE: Record<
  RefreshCause,
  "fewerImpressions" | "lowerPosition" | "fewerClicksPerImpression"
> = {
  "fewer impressions": "fewerImpressions",
  "lower position": "lowerPosition",
  "fewer clicks per impression": "fewerClicksPerImpression",
};

// The client reads each calendar day as midnight UTC.
const period = ({ first, last }: { first: Date; last: Date }) =>
  seoResultFormat.dateTimeRange(new Date(first), new Date(last), {
    dateStyle: "medium",
    timeZone: "UTC",
  });
const number = (value: number) => seoResultFormat.number(value);

function useFirstRows<T>(rows: readonly T[]) {
  const [expanded, setExpanded] = useState(false);
  return {
    shown: expanded ? rows : rows.slice(0, FIRST_ROWS),
    more: rows.length - FIRST_ROWS,
    expanded,
    toggle: () => setExpanded((value) => !value),
  };
}

/** The SEO bot's notes on what its reads could not cover. */
function CoverageLines({ lines }: { lines: readonly string[] }) {
  return lines.length ? (
    <div className="text-muted-foreground space-y-1 px-2 text-xs">
      {lines.map((line, index) => (
        <p key={`${index}:${line}`} className="break-words">
          {line}
        </p>
      ))}
    </div>
  ) : null;
}

/**
 * The SEO bot's content refresh queue from the newest site audit: pages that lost Search Console clicks, the cause it
 * names and the step it gives. An order to check, not a finding.
 */
export function SeoRefreshQueue({
  workspace,
}: {
  workspace: ProjectSeoWorkspace;
}) {
  const t = useSeoResultTranslations("App.Seo.siteSearch.refreshQueue");
  const queue = workspace.siteSearchConsole?.refreshQueue;
  const list = useFirstRows(queue?.rows ?? []);
  // seo-bot's report keeps the section when no page qualifies: its coverage lines say why.
  if (!queue?.rows.length && !queue?.coverage.length) return null;
  const site = seoSiteUrl(workspace);
  return (
    <SeoSection
      lang="en"
      title={t("title")}
      description={t("description", {
        after: period(queue.after),
        before: period(queue.before),
        yearAfter: period(queue.yearAfter),
      })}
    >
      {list.shown.length ? (
        <ul className={cn(HOLDER_ITEM_CLASS, "divide-y")}>
          {list.shown.map((row) => (
            <li key={row.url} className="space-y-1 p-4 text-sm">
              <SeoPageLink url={row.url} site={site} />
              <SeoMetaLine
                items={[
                  ["cause", t(`cause.${CAUSE[row.cause]}`)],
                  [
                    "clicks",
                    <span className="tabular-nums">
                      {t("clicks", {
                        before: number(row.clicks.before),
                        after: number(row.clicks.after),
                        yearAfter: number(row.clicks.yearAfter),
                      })}
                    </span>,
                  ],
                ]}
              />
              <p className="break-words">{row.step}</p>
              {row.explanations.length ? (
                <details className="text-muted-foreground">
                  <SeoFoldSummary className="min-h-10 md:min-h-9">
                    {t("explanations")}
                  </SeoFoldSummary>
                  <ul className="list-disc space-y-1 ps-4 pt-2">
                    {row.explanations.map((line, index) => (
                      <li key={`${index}:${line}`} className="break-words">
                        {line}
                      </li>
                    ))}
                  </ul>
                </details>
              ) : null}
            </li>
          ))}
        </ul>
      ) : null}
      {list.more > 0 ? (
        <SeoShowMore
          more={t("more", { count: list.more })}
          expanded={list.expanded}
          onToggle={list.toggle}
        />
      ) : null}
      <CoverageLines lines={queue.coverage} />
    </SeoSection>
  );
}

/**
 * The SEO bot's queries that two or more pages share in the newest site audit, each with the pages and their share of
 * the query's impressions. Search context to pick one page per intent, not a finding.
 */
export function SeoCannibalization({
  workspace,
}: {
  workspace: ProjectSeoWorkspace;
}) {
  const t = useSeoResultTranslations("App.Seo.siteSearch.cannibalization");
  const shared = workspace.siteSearchConsole?.cannibalization;
  const list = useFirstRows(shared?.queries ?? []);
  if (!shared?.queries.length && !shared?.coverage.length) return null;
  const site = seoSiteUrl(workspace);
  return (
    <SeoSection
      lang="en"
      title={t("title")}
      description={t("description", { period: period(shared.period) })}
    >
      {list.shown.length ? (
        <ul className={cn(HOLDER_ITEM_CLASS, "divide-y")}>
          {list.shown.map((query) => (
            <li key={query.query} className="space-y-2 p-4 text-sm">
              <p className="flex flex-wrap items-baseline gap-x-2">
                <bdi lang="" className="font-medium break-words">
                  {query.query}
                </bdi>
                <span className="text-muted-foreground tabular-nums">
                  {t("impressions", { count: query.impressions })}
                </span>
              </p>
              <ul className="space-y-1">
                {query.pages.map((page) => (
                  <li key={page.url} className="space-y-0.5">
                    <SeoPageLink url={page.url} site={site} />
                    <SeoMetaLine
                      className="text-xs tabular-nums"
                      items={[
                        [
                          "share",
                          t("share", {
                            share: seoResultFormat.number(page.share, {
                              style: "percent",
                              maximumFractionDigits: 1,
                            }),
                          }),
                        ],
                        ["clicks", t("clicks", { count: page.clicks })],
                      ]}
                    />
                  </li>
                ))}
              </ul>
            </li>
          ))}
        </ul>
      ) : null}
      {list.more > 0 ? (
        <SeoShowMore
          more={t("more", { count: list.more })}
          expanded={list.expanded}
          onToggle={list.toggle}
        />
      ) : null}
      <CoverageLines lines={shared.coverage} />
    </SeoSection>
  );
}
