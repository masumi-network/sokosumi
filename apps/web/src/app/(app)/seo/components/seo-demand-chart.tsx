"use client";

import { SEO_RESULT_LOCALE } from "@/i18n/seo-result-messages";
import {
  useSeoResultFormatter,
  useSeoResultTranslations,
} from "@/i18n/use-seo-result-translations";
import { cn } from "@/lib/utils";
import { seoMarketName } from "./seo-shared";
import { seoDemandAxis, type seoKeywordDemand } from "./seo-summary-model";

/** A bar keeps this share of the scale, so a small count still shows. */
const BAR_MIN_PERCENT = 1;
/**
 * Label and plot share one row from this width up; under it the label stands over its bar.
 * Half each: with two fifths, a keyword of five words was cut on a desktop.
 */
const ROW_CLASS = "sm:grid sm:grid-cols-2 sm:items-center sm:gap-x-4";
/** The plot keeps room on the right for the number after the longest bar. */
const PLOT_CLASS = "relative mr-14";

/**
 * Horizontal bars: the checked keywords by their monthly searches, on one
 * scale with a round axis. Every bar has its number, so no legend and no
 * hover is needed to read it; the row's title repeats it in one sentence.
 */
export function SeoDemandChart({
  demand,
  onOpenKeyword,
  compact = false,
}: {
  demand: ReturnType<typeof seoKeywordDemand>;
  /** Opens the keyword where its results are listed. */
  onOpenKeyword: (keyword: string) => void;
  /** Tighter spacing and row height when shown inline beside summary figures. */
  compact?: boolean;
}) {
  const t = useSeoResultTranslations("App.Seo");
  const format = useSeoResultFormatter();
  const axis = seoDemandAxis(demand.max);
  const percent = (value: number) => (value / axis.top) * 100;
  // The scale lines of one row. Rows touch, so the lines read as one grid.
  const lines = (
    <span aria-hidden>
      {axis.ticks.map((tick) => (
        <span
          key={tick}
          className={cn(
            "absolute inset-y-0 border-l",
            tick ? "border-border" : "border-tertiary",
          )}
          style={{ left: `${percent(tick)}%` }}
        />
      ))}
    </span>
  );
  return (
    <figure
      lang="en"
      // The card around it belongs to the Agent tab's pictures.
      className={compact ? "space-y-1.5" : "space-y-3"}
      data-testid="seo-demand-chart"
    >
      <figcaption
        className={
          compact
            ? "flex flex-wrap items-baseline justify-between gap-x-2"
            : "space-y-0.5"
        }
      >
        <span
          className={
            compact ? "block text-xs font-medium" : "block text-sm font-medium"
          }
        >
          {t("agent.demand.title")}
        </span>
        <span className="text-muted-foreground block text-xs">
          {t("agent.demand.unit")}
        </span>
      </figcaption>
      <div>
        {/* A phone shows the three most searched keywords: five bars were one screen before the first step. */}
        <ol
          role="list"
          // The rows come in one by one, each bar growing from the axis after its row.
          className="stagger max-sm:[&>li:nth-child(n+4)]:hidden [--stagger-step:50ms]"
        >
          {demand.rows.map((row) => {
            const volume = format.number(row.volume);
            const position =
              row.best === null
                ? null
                : t("agent.demand.position", { position: row.best });
            return (
              <li
                key={JSON.stringify([
                  row.keyword,
                  row.countryCode,
                  row.languageCode,
                ])}
                className={cn(ROW_CLASS, "text-sm")}
                title={[
                  `${row.keyword}: ${volume} ${t("keywords.volumeUnit", { count: row.volume })}`,
                  position,
                ]
                  .filter(Boolean)
                  .join(" · ")}
              >
                <p className="flex items-baseline justify-between gap-x-2 max-sm:pt-1.5">
                  <span className="flex min-w-0 items-baseline gap-1">
                    {/* The name truncates in its own box, so a ring around it would be cut: focus shows as a
                        thick underline. The market stays beside the name. */}
                    <button
                      type="button"
                      className="min-w-0 cursor-pointer truncate text-left underline-offset-4 outline-none hover:underline focus-visible:underline focus-visible:decoration-2"
                      onClick={() => onOpenKeyword(row.keyword)}
                    >
                      <bdi lang={row.languageCode ?? ""}>{row.keyword}</bdi>
                    </button>
                    {demand.manyMarkets ? (
                      <span className="text-muted-foreground shrink-0 text-xs">
                        {seoMarketName(
                          SEO_RESULT_LOCALE,
                          row.countryCode,
                          row.languageCode,
                        )}
                      </span>
                    ) : null}
                  </span>
                  {/* The position shows only where the check found the page: the figure under the verdict counts the rest. */}
                  {position ? (
                    <span className="text-muted-foreground shrink-0 text-xs tabular-nums">
                      {position}
                    </span>
                  ) : null}
                </p>
                <div className={cn(PLOT_CLASS, compact ? "h-6" : "h-7")}>
                  {lines}
                  <span
                    aria-hidden
                    data-testid="seo-demand-bar"
                    // Sand, as every count of searches: demand has one colour. Orange is for impact.
                    className="bg-chart-4 bar-grow stagger-delay absolute inset-y-2 left-0 rounded-r-sm"
                    style={{
                      width: `${Math.max(BAR_MIN_PERCENT, percent(row.volume))}%`,
                    }}
                  />
                  <span
                    // The number stands on the surface of the card: a scale line behind it would cross its digits.
                    className="bg-background absolute top-1/2 -translate-y-1/2 pr-1 pl-1.5 text-xs whitespace-nowrap tabular-nums"
                    style={{
                      left: `${Math.max(BAR_MIN_PERCENT, percent(row.volume))}%`,
                    }}
                  >
                    {volume}
                    <span className="sr-only">
                      {" "}
                      {t("keywords.volumeUnit", { count: row.volume })}
                    </span>
                  </span>
                </div>
              </li>
            );
          })}
        </ol>
        {/* The axis: the same columns as a row, so each number stands under its line. */}
        <div aria-hidden className={ROW_CLASS}>
          <span />
          <div
            className={cn(
              PLOT_CLASS,
              "text-muted-foreground h-5 text-xs tabular-nums",
            )}
          >
            {axis.ticks.map((tick) => (
              <span
                key={tick}
                className={cn(
                  "absolute top-1",
                  // The first number starts at its line: centered, it would leave the plot.
                  tick ? "-translate-x-1/2" : null,
                )}
                style={{ left: `${percent(tick)}%` }}
              >
                {format.number(tick, { notation: "compact" })}
              </span>
            ))}
          </div>
        </div>
      </div>
    </figure>
  );
}
