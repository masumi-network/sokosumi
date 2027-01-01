"use client";

import { ChevronRight } from "lucide-react";
import type { useFormatter, useTranslations } from "next-intl";
import type { ComponentProps, ReactNode, RefObject } from "react";
import { SeoRunDayHover } from "./seo-run-day";
import type { SeoRunDay } from "./seo-runs-model";
import type { SeoWorkspaceModel } from "./use-seo-workspace";

type HoverNodes = ComponentProps<typeof SeoRunDayHover>["nodes"];

/**
 * 1-line summary bar under the inline Checks timeline: surfaces the selected check's result
 * (or date-range label) alongside direct View details and Open report controls. It adds only
 * what the selected stop does not say: the kind of the check and how its count changed.
 */
export function SeoRunSelectedBar({
  model,
  inView,
  ranged,
  picked,
  latest,
  rangeText,
  rangeLabel,
  wholeKey,
  detailsStop,
  hasDetails,
  previewDay,
  detailsOpen,
  rangeTrigger,
  comparison,
  selectedSummaryParts,
  dayOf,
  stopNodes,
  onChangePreview,
  onOpenDetails,
  t,
}: {
  model: SeoWorkspaceModel;
  inView: SeoRunDay | undefined;
  ranged: boolean;
  picked: boolean;
  latest: ReactNode;
  rangeText: string | null;
  rangeLabel: string | null;
  wholeKey: string;
  detailsStop: string | undefined;
  hasDetails: boolean;
  previewDay: string | null;
  detailsOpen: boolean;
  rangeTrigger: RefObject<HTMLButtonElement | null>;
  comparison?: { label: string; open: () => void };
  selectedSummaryParts: string[];
  dayOf: (date: Date, formatter?: ReturnType<typeof useFormatter>) => string;
  stopNodes: (day: string) => HoverNodes;
  onChangePreview: (day: string, open: boolean) => void;
  onOpenDetails: (day: string, trigger: HTMLButtonElement | null) => void;
  t: ReturnType<typeof useTranslations<"App.Seo">>;
}) {
  if (!inView && !ranged && !model.invalidDates) return null;
  const details = hasDetails && detailsStop ? detailsStop : null;
  const kind =
    inView &&
    (picked
      ? t("runs.earlier", { day: dayOf(inView.at) })
      : t("runs.stopKind", { kind: inView.kind }));
  return (
    <div
      data-testid="seo-runs-selected-bar"
      className="border-border flex min-w-0 grow items-center justify-between gap-x-4 border-t pt-3 text-xs @4xl:ms-auto @4xl:grow-0 @4xl:border-s @4xl:border-t-0 @4xl:py-1 @4xl:ps-6"
    >
      <p className="text-muted-foreground min-w-0">
        {model.invalidDates ? (
          latest
        ) : ranged ? (
          <span className="content-in">
            {hasDetails && detailsStop === wholeKey && rangeText ? (
              <SeoRunDayHover
                workspace={model.data}
                day={rangeLabel ?? rangeText}
                nodes={stopNodes(wholeKey)}
                previewLabel={rangeText}
                pinned={previewDay === wholeKey}
                allowHover={!previewDay && !detailsOpen}
                onPinnedChange={(open) => onChangePreview(wholeKey, open)}
                hasComparison={hasDetails}
                onDetails={() => onOpenDetails(wholeKey, rangeTrigger.current)}
              >
                <button
                  type="button"
                  ref={rangeTrigger}
                  className="hit-area focus-visible:ring-ring rounded-sm underline underline-offset-4 focus-visible:ring-2"
                >
                  {rangeText}
                </button>
              </SeoRunDayHover>
            ) : (
              rangeText
            )}{" "}
            {latest}
          </span>
        ) : inView ? (
          // Each part stands alone with air and a hairline between: a row of dots read as one cramped sentence.
          <span className="content-in inline-flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
            {comparison ? (
              <button
                type="button"
                onClick={comparison.open}
                className="text-foreground focus-visible:ring-ring inline-flex max-w-full items-center gap-1 rounded-sm py-1 text-start font-medium underline-offset-4 outline-none hover:underline focus-visible:ring-2 max-sm:min-h-11"
              >
                <span className="text-pretty tabular-nums">
                  <span className="text-muted-foreground block font-normal @lg:inline">
                    {kind}
                    <span className="hidden @lg:inline"> · </span>
                  </span>{" "}
                  {comparison.label}
                  {comparison.label !== t("runMenu.compare") && (
                    <span className="sr-only"> · {t("runMenu.compare")}</span>
                  )}
                </span>
                <ChevronRight className="size-3.5 shrink-0" aria-hidden />
              </button>
            ) : (
              <span className="text-foreground font-medium">{kind}</span>
            )}
            {selectedSummaryParts.map((text) => (
              <span key={text} className="inline-flex items-center gap-x-3">
                <span
                  aria-hidden
                  className="bg-border hidden h-3 w-px @4xl:block"
                />
                <span className="tabular-nums">{text}</span>
              </span>
            ))}
            {picked ? latest : null}
          </span>
        ) : null}
      </p>
      {details ? (
        // A quiet text link at the size of the summary it follows: a button would outweigh the line.
        <button
          type="button"
          onClick={(event) => onOpenDetails(details, event.currentTarget)}
          className="hit-area text-foreground focus-visible:ring-ring inline-flex shrink-0 items-center gap-0.5 rounded-sm font-medium whitespace-nowrap underline-offset-4 outline-none hover:underline focus-visible:ring-2 max-sm:min-h-11"
        >
          {t("runs.viewDetails")}
          <ChevronRight aria-hidden className="size-3.5" />
        </button>
      ) : null}
    </div>
  );
}
