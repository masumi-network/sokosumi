"use client";

import type { useFormatter, useTranslations } from "next-intl";
import type { ComponentProps, ReactNode, RefObject } from "react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { SeoRunDayHover } from "./seo-run-day";
import type { SeoRunDay } from "./seo-runs-model";
import type { SeoWorkspaceModel } from "./use-seo-workspace";

type HoverNodes = ComponentProps<typeof SeoRunDayHover>["nodes"];

/** One part of the summary; a wideOnly part is hidden on a phone. */
export type SeoRunSummaryPart = { text: string; wideOnly?: boolean };

/**
 * 1-line summary bar under the inline Checks timeline: surfaces the selected check's result
 * (or date-range label) alongside direct View details and Open report controls. Under the timeline it adds only
 * what the selected stop does not say; with the timeline closed it is the whole summary.
 */
export function SeoRunSelectedBar({
  className,
  model,
  inView,
  ranged,
  picked,
  stopShown,
  latest,
  rangeText,
  rangeLabel,
  wholeKey,
  detailsStop,
  hasDetails,
  previewDay,
  detailsOpen,
  rangeTrigger,
  selectedSummaryParts,
  dayOf,
  stopNodes,
  onChangePreview,
  onOpenDetails,
  t,
}: {
  className?: string;
  model: SeoWorkspaceModel;
  inView: SeoRunDay | undefined;
  ranged: boolean;
  picked: boolean;
  /** The stop of the check is in view: its day needs no second mention. */
  stopShown: boolean;
  latest: ReactNode;
  rangeText: string | null;
  rangeLabel: string | null;
  wholeKey: string;
  detailsStop: string | undefined;
  hasDetails: boolean;
  previewDay: string | null;
  detailsOpen: boolean;
  rangeTrigger: RefObject<HTMLButtonElement | null>;
  selectedSummaryParts: SeoRunSummaryPart[];
  dayOf: (date: Date, formatter?: ReturnType<typeof useFormatter>) => string;
  stopNodes: (day: string) => HoverNodes;
  onChangePreview: (day: string, open: boolean) => void;
  onOpenDetails: (day: string, trigger: HTMLButtonElement | null) => void;
  t: ReturnType<typeof useTranslations<"App.Seo">>;
}) {
  if (!inView && !ranged && !model.invalidDates) return null;
  const details = hasDetails && detailsStop ? detailsStop : null;
  return (
    <div
      data-testid="seo-runs-selected-bar"
      className={cn(
        "border-border flex flex-wrap items-center justify-between gap-x-3 gap-y-1.5 border-t px-3 py-2 text-xs",
        className,
      )}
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
          <span className="content-in">
            <span className="text-foreground font-medium">
              {picked
                ? t("runs.earlier", { day: dayOf(inView.at) })
                : stopShown
                  ? t("runs.stopKind", { kind: inView.kind })
                  : inView.kind === "audit_full"
                    ? t("runs.fullAuditOf", { day: dayOf(inView.at) })
                    : t("runs.checkOf", { day: dayOf(inView.at) })}
            </span>
            {selectedSummaryParts.map(({ text, wideOnly }) => (
              <span key={text} className={cn(wideOnly && "max-sm:hidden")}>
                {` · ${text}`}
              </span>
            ))}
            {picked ? <> {latest}</> : null}
          </span>
        ) : null}
        {/* On the one line of the card the details are a link in the text: a button apart would wrap onto a row of
            its own on a phone. */}
        {details && !stopShown ? (
          <>
            {" · "}
            <button
              type="button"
              className="text-foreground hit-area focus-visible:ring-ring rounded-sm underline underline-offset-4 outline-none focus-visible:ring-2"
              onClick={(event) => onOpenDetails(details, event.currentTarget)}
            >
              {t("runs.viewDetails")}
            </button>
          </>
        ) : null}
      </p>
      {details && stopShown ? (
        <div className="ms-auto flex flex-wrap items-center gap-1.5">
          <Button
            size="sm"
            variant="ghost"
            onClick={(event) => onOpenDetails(details, event.currentTarget)}
          >
            {t("runs.viewDetails")}
          </Button>
        </div>
      ) : null}
    </div>
  );
}
