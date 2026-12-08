"use client";

import type { ProjectSeoWorkspace } from "@sokosumi/core-client";
import { Monitor, Smartphone } from "lucide-react";
import { useTranslations } from "next-intl";
import { Fragment } from "react";
import { Button } from "@/components/ui/button";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { TableCell, TableRow } from "@/components/ui/table";
import { SEO_RESULT_LOCALE } from "@/i18n/seo-result-messages";
import {
  useSeoResultFormatter,
  useSeoResultTranslations,
} from "@/i18n/use-seo-result-translations";
import {
  hasConversionDetails,
  SeoConversionCell,
  SeoConversionDetails,
} from "./seo-keyword-conversion";
import { SeoDifficultyCell } from "./seo-keyword-difficulty";
import { SeoKeywordHistory } from "./seo-keyword-history";
import {
  keywordPositions,
  keywordReadFailed,
  type SeoKeywordGroup,
} from "./seo-keyword-rows-model";
import { SeoKeywordTrendToggle } from "./seo-keyword-trend";
import { seoRankHistory, seoRankSnapshots } from "./seo-rank-history-model";
import { SeoRankPill } from "./seo-rank-pill";
import { SeoRowMenu } from "./seo-row-menu";
import {
  keywordTrend,
  normalizeQuery,
  type searchConsoleIndex,
} from "./seo-search-model";
import { seoSerpMarkers } from "./seo-serp-features-model";
import {
  SeoBarNumber,
  SeoPageText,
  SeoPeriod,
  seoIsOnlyPrimary,
  seoMarketName,
} from "./seo-shared";
import { seoChartMarkers, seoQueryPeriod } from "./seo-statistics-model";
import { SeoKeywordDemand } from "./seo-strategy";
import type { SeoStrategyGroup } from "./seo-strategy-model";
import { SeoTooltip } from "./seo-tooltip";
import type { SeoWorkspaceModel } from "./use-seo-workspace";

export function SeoKeywordRow({
  group,
  model,
  shown,
  columns,
  manyPages,
  mostSearched,
  skipPrimary,
  newestObservationId,
  newestObservedDay,
  newestObservedYear,
  dayOf,
  queries,
  averages,
  strategyGroup,
  isOpen,
  onToggleOpen,
}: {
  group: SeoKeywordGroup;
  model: SeoWorkspaceModel;
  shown: {
    volume: boolean;
    difficulty: boolean;
    conversion: boolean;
    position: boolean;
    market: boolean;
    priority: boolean;
  };
  columns: number;
  manyPages: boolean;
  mostSearched: number;
  skipPrimary: boolean;
  newestObservationId: string | null;
  newestObservedDay: string;
  newestObservedYear: number | null;
  dayOf: (value: string | Date | null) => string;
  queries: ProjectSeoWorkspace["searchQueries"];
  averages: ReturnType<typeof searchConsoleIndex> | null;
  strategyGroup: SeoStrategyGroup | undefined;
  isOpen: boolean;
  onToggleOpen: () => void;
}) {
  const t = useTranslations("App.Seo");
  const result = useSeoResultTranslations("App.Seo");
  const format = useSeoResultFormatter();
  const { lead: row, reads, volume, sources } = group;

  const lastRead = reads.at(0);
  const olderDay =
    lastRead?.observedAt &&
    lastRead.observationId !== newestObservationId &&
    dayOf(lastRead.observedAt) !== newestObservedDay
      ? lastRead.observedAt
      : null;
  const target = model.data.pages.find((page) => page.id === row.targetPageId);
  const pageNamed =
    !!row.pageUrl &&
    !(skipPrimary && seoIsOnlyPrimary(model.data, row.pageUrl));
  const average = reads.length
    ? undefined
    : averages?.get(normalizeQuery(row.keyword));
  const read = row.saved
    ? keywordTrend(queries, row.keyword, row.countryCode)
    : ({ state: "absent" } as const);
  const trend =
    read.state !== "measured" &&
    row.version === 0 &&
    !(read.state === "empty" && read.truncated)
      ? ({ state: "absent" } as const)
      : read;
  const trendId = `seo-keyword-trend-${row.id}`;
  const history = seoRankHistory(group.rows, queries?.timeZone);
  const snapshots = seoRankSnapshots(group.rows, queries?.timeZone);
  const marks = seoSerpMarkers(model.data.serpHistory, group.rows);
  const hasHistory = history.length > 0 || marks.length > 0;
  const hasSnapshots = snapshots.some((item) =>
    item.points.some((point) => point.value !== null),
  );
  const hasDetails = shown.conversion && hasConversionDetails(group);
  const canExpand =
    hasHistory || hasSnapshots || trend.state === "measured" || hasDetails;
  // Compact same-year check date (e.g. "Nov 28") avoids 2-line wrapping while keeping the full date in the tooltip.
  // Formatted in the same timezone as `dayOf` so the visible date and its tooltip always agree.
  const compactOlderDay = olderDay
    ? (() => {
        const date = new Date(olderDay);
        const sameYear =
          newestObservedYear !== null &&
          date.getFullYear() === newestObservedYear;
        return format.dateTime(
          date,
          sameYear
            ? { month: "short", day: "numeric" }
            : { dateStyle: "medium" },
        );
      })()
    : null;
  // Lead with ranked devices first so the user's eye lands on the actual Google position immediately.
  const positionLines = reads.length
    ? keywordPositions(reads).toSorted(
        (left, right) =>
          Number(left.position === null) - Number(right.position === null),
      )
    : [];
  const cellSaysEmpty =
    read.state === "empty" &&
    !read.truncated &&
    !reads.length &&
    Boolean(queries) &&
    !average?.averagePosition;

  return (
    <Fragment>
      <TableRow>
        <TableCell className="min-w-40 whitespace-normal">
          <p className="font-medium break-words">
            <bdi lang={row.languageCode ?? ""}>{row.keyword}</bdi>
          </p>
          {row.pageUrl ? (
            manyPages ? (
              <SeoPageText
                url={row.pageUrl}
                workspace={model.data}
                skipPrimary={skipPrimary}
                oneLine
              />
            ) : null
          ) : (
            <span className="text-muted-foreground text-xs">
              {result("keywords.anyPage")}
            </span>
          )}
          {row.version > 0 &&
          manyPages &&
          (target ? target.url !== row.pageUrl || !pageNamed : row.pageUrl) ? (
            <p className="text-muted-foreground mt-0.5 text-xs">
              {result("keywords.target")}:{" "}
              {target?.label || target?.url || result("keywords.anyPage")}
            </p>
          ) : null}
          <SeoKeywordDemand group={strategyGroup} keyword={row.keyword} />
          <SeoKeywordTrendToggle
            trend={cellSaysEmpty ? { state: "absent" } : trend}
            history={hasHistory}
            snapshots={hasSnapshots}
            details={hasDetails}
            open={isOpen}
            controls={trendId}
            onToggle={onToggleOpen}
          />
        </TableCell>
        {shown.market ? (
          <TableCell data-label={t("keywords.market")}>
            {seoMarketName(
              SEO_RESULT_LOCALE,
              row.countryCode,
              row.languageCode,
            )}
          </TableCell>
        ) : null}
        {shown.position ? (
          <TableCell
            className="whitespace-normal tabular-nums"
            data-label={t("keywords.position")}
          >
            {reads.length ? (
              <div className="space-y-1">
                <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
                  {positionLines.map((line) => {
                    const deviceLabel = line.device
                      ? result(`analysis.${line.device}`)
                      : null;
                    const outsideText = line.checkedResults
                      ? result("keywords.notInTop", {
                          depth: line.checkedResults,
                        })
                      : result("keywords.notFound");
                    const tooltip = deviceLabel
                      ? line.position !== null
                        ? `${deviceLabel}: #${format.number(line.position)}`
                        : `${deviceLabel}: ${outsideText}`
                      : undefined;
                    const notInTopTooltip =
                      tooltip ??
                      (line.checkedResults
                        ? t("tooltips.rankNotInTop", {
                            checked: line.checkedResults,
                          })
                        : undefined);
                    const DeviceIcon =
                      line.device === "mobile" ? Smartphone : Monitor;
                    return (
                      <span
                        key={line.device ?? "all"}
                        className="inline-flex items-center gap-1 whitespace-nowrap"
                      >
                        {line.device ? (
                          <>
                            <DeviceIcon
                              aria-hidden
                              className="text-muted-foreground size-3 shrink-0"
                            />
                            <span className="sr-only">{deviceLabel}: </span>
                          </>
                        ) : null}
                        {line.position !== null ? (
                          <SeoRankPill
                            position={line.position}
                            tooltip={tooltip}
                          />
                        ) : line.device ? (
                          <SeoTooltip content={notInTopTooltip}>
                            <span className="text-muted-foreground cursor-default text-xs">
                              <span className="sr-only">{outsideText}</span>
                              <span aria-hidden>
                                {line.checkedResults
                                  ? `>${line.checkedResults}`
                                  : "—"}
                              </span>
                            </span>
                          </SeoTooltip>
                        ) : (
                          <SeoTooltip content={notInTopTooltip}>
                            <span className="text-muted-foreground cursor-default text-xs">
                              {outsideText}
                            </span>
                          </SeoTooltip>
                        )}
                      </span>
                    );
                  })}
                </div>
                {olderDay && compactOlderDay ? (
                  <SeoTooltip
                    content={`${result("observed")}: ${dayOf(olderDay)}`}
                  >
                    <p className="text-muted-foreground w-fit cursor-default text-xs whitespace-nowrap">
                      <span className="sr-only">{result("observed")}: </span>
                      <time dateTime={new Date(olderDay).toISOString()}>
                        {compactOlderDay}
                      </time>
                    </p>
                  </SeoTooltip>
                ) : null}
              </div>
            ) : queries && average?.averagePosition ? (
              <>
                <p>
                  {result("keywords.searchConsoleAverage", {
                    position: format.number(average.averagePosition, {
                      minimumFractionDigits: 1,
                      maximumFractionDigits: 1,
                    }),
                    count: average.impressions,
                  })}
                </p>
                <p className="text-muted-foreground text-xs">
                  {result("keywords.searchConsoleNote")} ·{" "}
                  <SeoPeriod
                    report
                    {...seoQueryPeriod(queries, model.data.metrics)}
                  />
                  {queries.truncated
                    ? ` · ${result("queries.truncated", { count: queries.rowLimit })}`
                    : null}
                </p>
              </>
            ) : queries ? (
              <>
                <p>
                  {cellSaysEmpty
                    ? result("keywords.trendEmpty")
                    : queries.truncated
                      ? result("keywords.notInKeptRows", {
                          count: queries.rowLimit,
                        })
                      : result("keywords.notListed")}
                </p>
                <p className="text-muted-foreground text-xs">
                  <SeoPeriod
                    report
                    {...seoQueryPeriod(queries, model.data.metrics)}
                  />
                </p>
              </>
            ) : (
              result(
                keywordReadFailed({ reads, sources })
                  ? "keywords.readFailed"
                  : "keywords.unavailable",
              )
            )}
          </TableCell>
        ) : null}
        {shown.volume ? (
          <TableCell
            className="text-right tabular-nums"
            data-label={t("keywords.volume")}
          >
            {volume === null ? (
              <span lang="en" className="text-muted-foreground">
                {result("none")}
              </span>
            ) : (
              <SeoBarNumber value={volume} max={mostSearched} />
            )}
          </TableCell>
        ) : null}
        {shown.difficulty ? (
          <SeoDifficultyCell
            difficulty={group.difficulty}
            className="sm:ps-2.5!"
          />
        ) : null}
        {shown.conversion ? <SeoConversionCell {...group} /> : null}
        {shown.priority ? (
          <TableCell data-label={t("keywords.priority")}>
            {t(`priority.${row.priority}`)}
          </TableCell>
        ) : null}
        <TableCell className="w-10">
          {model.data.availableActions.canEdit ? (
            <div className="flex justify-end">
              {row.saved ? (
                <SeoRowMenu
                  label={t("keywords.rowActions", {
                    keyword: row.keyword,
                  })}
                >
                  <DropdownMenuItem
                    disabled={model.pending}
                    onSelect={() => model.openKeywordEdit(row)}
                  >
                    {t("edit")}
                  </DropdownMenuItem>
                  <DropdownMenuItem
                    disabled={model.pending}
                    onSelect={() => {
                      void model.toggleKeyword(row);
                    }}
                  >
                    {t("keywords.unsave")}
                  </DropdownMenuItem>
                </SeoRowMenu>
              ) : (
                <Button
                  variant="ghost"
                  size="sm"
                  disabled={model.pending}
                  onClick={() => {
                    void model.toggleKeyword(row);
                  }}
                >
                  {t("keywords.save")}
                </Button>
              )}
            </div>
          ) : null}
        </TableCell>
      </TableRow>
      {isOpen && canExpand ? (
        <TableRow id={trendId} className="bg-muted hover:bg-muted">
          <TableCell colSpan={columns} className="whitespace-normal">
            <div className="space-y-3">
              {hasDetails ? <SeoConversionDetails {...group} /> : null}
              {hasHistory || hasSnapshots || trend.state === "measured" ? (
                <SeoKeywordHistory
                  keyword={row.keyword}
                  trend={trend}
                  series={history}
                  snapshots={snapshots}
                  marks={marks}
                  markers={seoChartMarkers(model.data, "UTC")}
                />
              ) : null}
            </div>
          </TableCell>
        </TableRow>
      ) : null}
    </Fragment>
  );
}
