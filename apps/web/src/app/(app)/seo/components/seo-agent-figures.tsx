"use client";

import {
  ChevronRight,
  type LucideIcon,
  MousePointerClick,
  Search,
  TrendingUp,
} from "lucide-react";
import { useFormatter, useLocale, useTranslations } from "next-intl";
import type { ReactNode } from "react";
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
  tile,
  children,
}: {
  tint: string;
  icon: LucideIcon;
  iconClass: string;
  onOpen: () => void;
  title?: string;
  testId?: string;
  /** A tile in a grid: the icon over the text, the whole cell one target. */
  tile: boolean;
  children: ReactNode;
}) {
  return (
    <li>
      <button
        type="button"
        data-testid={testId}
        title={title}
        className={cn(
          // A figure is about 28px high: keep the painted pill compact while `hit-area` meets the touch target.
          "focus-visible:ring-ring press cursor-pointer font-medium tabular-nums outline-none hover:brightness-95 focus-visible:ring-2 forced-colors:border",
          tile
            ? // One quiet surface for every tile: in the summary the colour of a chart says nothing.
              "bg-senary relative flex size-full flex-col items-start gap-2 rounded-xl px-3.5 py-3 pe-8 text-start text-xs leading-snug"
            : "hit-area inline-flex min-h-7 items-center gap-1.5 rounded-full px-2.5 py-1 text-xs",
          !tile && tint,
        )}
        onClick={onOpen}
      >
        <Icon
          aria-hidden
          className={cn(
            "size-3.5 shrink-0",
            tile ? "text-muted-foreground" : iconClass,
          )}
        />
        {tile ? <span className="min-w-0">{children}</span> : children}
        <ChevronRight
          aria-hidden
          className={cn(
            "text-muted-foreground size-3 shrink-0",
            tile && "absolute top-3 right-2.5",
          )}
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
  propertyTotal = false,
  periodId,
  trafficLead,
  layout = "row",
}: {
  model: SeoWorkspaceModel;
  propertyTotal?: boolean;
  traffic: ReturnType<typeof seoSearchTraffic>;
  /** The id of the period of the traffic figure: the verdict names it when the search numbers are its headline. */
  periodId: string;
  /** The search numbers are the verdict: the figure names their period only, so it does not repeat them. */
  trafficLead: boolean;
  /** A row of chips, or a grid of tiles in the executive summary. */
  layout?: "row" | "tiles";
}) {
  const t = useTranslations("App.Seo");
  const reportFormat = useFormatter();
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
      void model.setFilters(
        next.tab === "traffic"
          ? {
              ...next,
              trafficView: null,
              trafficScope: propertyTotal ? null : "audit",
              channel: null,
              searchType: null,
              trafficFrom: traffic?.period.from,
              trafficTo: traffic?.period.to,
            }
          : { ...next, rankings: null },
      );
    };
  const rankingsDepth = keywords?.depth
    ? keywords.depth.min === keywords.depth.max
      ? "same"
      : "range"
    : "none";
  const rankingsTitle =
    keywords && keywords.found > 0 && rankingsDepth !== "none"
      ? t("agent.figures.rankingsDepth", {
          depth: rankingsDepth,
          min: keywords.depth?.min ?? 0,
          max: keywords.depth?.max ?? 0,
        })
      : undefined;
  return (
    <ul
      lang={locale}
      role="list"
      aria-label={t("agent.figures.label")}
      className={cn(
        layout === "tiles"
          ? "grid gap-2 sm:grid-cols-[repeat(auto-fit,minmax(9rem,1fr))]"
          : "flex flex-wrap gap-2",
      )}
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
          tile={layout === "tiles"}
        >
          {/* "0 of 8" is no "not in Google": the count holds for the results the check read, so it names them. */}
          {/* The same pair as the Keywords tab title, which it opens. */}
          {keywords.found > 0
            ? t("keywords.summary", {
                found: keywords.tracked.found,
                read: keywords.tracked.of,
              })
            : t("agent.figures.rankings", {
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
          tile={layout === "tiles"}
          onOpen={open({
            tab: "keywords",
            keywords: "tracked",
            keywordStatus: "all",
          })}
        >
          {t("agent.figures.searches", {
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
          tile={layout === "tiles"}
        >
          {trafficLead
            ? null
            : t("agent.figures.traffic", {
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
          <span id={periodId} className="text-muted-foreground">
            {trafficLead ? null : " · "}
            <SeoPeriod from={traffic.period.from} to={traffic.period.to} />
          </span>
        </Figure>
      ) : null}
    </ul>
  );
}
