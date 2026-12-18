"use client";

import {
  ChevronRight,
  type LucideIcon,
  MousePointerClick,
  Search,
  TrendingUp,
} from "lucide-react";
import { useLocale, useTranslations } from "next-intl";
import type { ReactNode } from "react";
import {
  useSeoResultFormatter,
  useSeoResultTranslations,
} from "@/i18n/use-seo-result-translations";
import { cn } from "@/lib/utils";
import type { SeoTab } from "../seo-query";
import { SeoPeriod } from "./seo-date";
import type { seoSearchTraffic } from "./seo-statistics-model";
import { seoSummary } from "./seo-summary-model";
import type { SeoWorkspaceModel } from "./use-seo-workspace";

/**
 * The icon of each figure; the chart of the same numbers has it too. Keywords found in Google's results, the
 * searches for them, and the clicks from Google search.
 */
export const SEO_FIGURE_ICON = {
  rankings: Search,
  searches: TrendingUp,
  clicks: MousePointerClick,
} satisfies Record<string, LucideIcon>;

/** One figure: a small tinted chip that opens the tab behind its number. The icon has the colour of its chart, or a
 * neutral colour where that colour does not reach 3:1 on the chip. */
function Figure({
  tint,
  icon: Icon,
  iconClass,
  onOpen,
  title,
  testId,
  children,
}: {
  tint: string;
  icon: LucideIcon;
  iconClass: string;
  onOpen: () => void;
  title?: string;
  testId?: string;
  children: ReactNode;
}) {
  return (
    <li>
      <button
        type="button"
        data-testid={testId}
        title={title}
        className={cn(
          // A figure is about 28px high: the wrap gap keeps two rows of figures apart, with no hit area over the next.
          "focus-visible:ring-ring press inline-flex min-h-10 cursor-pointer items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-medium tabular-nums outline-none hover:brightness-95 focus-visible:ring-2 md:min-h-8 forced-colors:border",
          tint,
        )}
        onClick={onOpen}
      >
        <Icon aria-hidden className={cn("size-3.5 shrink-0", iconClass)} />
        {children}
        <ChevronRight
          aria-hidden
          className="text-muted-foreground size-3 shrink-0"
        />
      </button>
    </li>
  );
}

/**
 * The numbers under the agent's verdict: keywords in Google's top results, the searches for them, and the
 * clicks from Google search. Each opens the tab that lists them.
 */
export function SeoAgentFigures({
  model,
  traffic,
  periodId,
  trafficLead,
}: {
  model: SeoWorkspaceModel;
  traffic: ReturnType<typeof seoSearchTraffic>;
  /** The id of the period of the traffic figure: the verdict names it when the search numbers are its headline. */
  periodId: string;
  /** The search numbers are the verdict: the figure names their period only, so it does not repeat them. */
  trafficLead: boolean;
}) {
  const t = useTranslations("App.Seo");
  const report = useSeoResultTranslations("App.Seo");
  const reportFormat = useSeoResultFormatter();
  const locale = useLocale();
  const { keywords, searches } = seoSummary(model.data);
  if (!keywords && !searches && !traffic) return null;
  // A figure counts every keyword, so the tab it opens drops a search left from a keyword of the picture.
  const open =
    (
      next:
        | { tab: Exclude<SeoTab, "keywords"> }
        | {
            tab: "keywords";
            keywords: "tracked";
            keywordStatus?: "ranked" | "all";
          },
    ) =>
    () => {
      model.setKeywordSearch("");
      void model.setFilters(next);
    };
  const rankingsDepth = keywords?.depth
    ? keywords.depth.min === keywords.depth.max
      ? "same"
      : "range"
    : "none";
  const rankingsTitle =
    keywords && keywords.found > 0 && rankingsDepth !== "none"
      ? report("agent.figures.rankingsDepth", {
          depth: rankingsDepth,
          min: keywords.depth?.min ?? 0,
          max: keywords.depth?.max ?? 0,
        })
      : undefined;
  return (
    <ul
      lang="en"
      role="list"
      aria-label={report("agent.figures.label")}
      className="flex flex-wrap gap-2"
      data-testid="seo-agent-figures"
    >
      {keywords ? (
        <Figure
          // A keyword found is good news; none is no alarm, so it stays neutral.
          tint={keywords.found ? "bg-chart-2-quinary" : "bg-quinary"}
          icon={SEO_FIGURE_ICON.rankings}
          // Persimmon (--chart-2) is 2.7:1 on its own tint in light mode; a graphic needs 3:1, so the icon stays neutral.
          iconClass="text-muted-foreground"
          title={rankingsTitle}
          onOpen={open({
            tab: "keywords",
            keywords: "tracked",
            keywordStatus: keywords.found > 0 ? "ranked" : "all",
          })}
          testId="seo-agent-rankings"
        >
          {/* "0 of 8" is no "not in Google": the count holds for the results the check read, so it names them. */}
          {/* The same pair as the Keywords tab title, which it opens. */}
          {keywords.found > 0
            ? report("keywords.summary", {
                found: keywords.tracked.found,
                read: keywords.tracked.of,
              })
            : report("agent.figures.rankings", {
                found: reportFormat.number(keywords.found),
                read: reportFormat.number(keywords.read),
                // The plural reads the number itself: "1.000" in German would count as one.
                count: keywords.read,
                depth: rankingsDepth,
                min: keywords.depth?.min ?? 0,
                max: keywords.depth?.max ?? 0,
              })}
        </Figure>
      ) : null}
      {searches ? (
        <Figure
          tint="bg-chart-4-quinary"
          icon={SEO_FIGURE_ICON.searches}
          // Sand is 1.7:1 on its own tint in light mode; a graphic needs 3:1, so the icon stays neutral.
          iconClass="text-muted-foreground"
          onOpen={open({
            tab: "keywords",
            keywords: "tracked",
            keywordStatus: "all",
          })}
        >
          {report("agent.figures.searches", {
            // The message formats the numbers itself, so its plural reads the number.
            total: searches.total,
            // Not every checked keyword has a number of searches: the figure says for how many.
            partial: searches.keywords === searches.of ? "no" : "yes",
            keywords: searches.keywords,
            of: searches.of,
          })}
        </Figure>
      ) : null}
      {traffic ? (
        <Figure
          tint="bg-chart-5-quinary"
          icon={SEO_FIGURE_ICON.clicks}
          iconClass="text-chart-5"
          onOpen={open({ tab: "traffic" })}
          testId="seo-agent-traffic"
        >
          {trafficLead
            ? null
            : report("agent.figures.traffic", {
                clicks: traffic.clicks,
                impressions: traffic.impressions,
              })}
          {/* The period is in the figure's name; it shows where it is the figure's only text. There the name
              also says where the figure leads. */}
          {trafficLead ? (
            <span
              lang={locale}
              className="sr-only"
            >{`${t("tabs.traffic")}: `}</span>
          ) : null}
          <span id={periodId} className={cn(!trafficLead && "sr-only")}>
            {trafficLead ? null : ", "}
            <SeoPeriod
              report
              from={traffic.period.from}
              to={traffic.period.to}
            />
          </span>
        </Figure>
      ) : null}
    </ul>
  );
}
