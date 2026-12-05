"use client";

import type { useFormatter, useTranslations } from "next-intl";
import type { ComponentProps, ReactNode, RefObject } from "react";
import { Button } from "@/components/ui/button";
import { SeoReportFiles } from "./seo-report-files";
import { SeoRunDayHover } from "./seo-run-day";
import type { SeoRunDay } from "./seo-runs-model";
import type { SeoReportFileProps } from "./use-seo-report-files";
import type { SeoWorkspaceModel } from "./use-seo-workspace";

type ReportFileVersion = SeoReportFileProps["versions"][number];
type HoverNodes = ComponentProps<typeof SeoRunDayHover>["nodes"];

/**
 * 1-line summary bar under the inline Checks timeline: surfaces the selected check's result
 * (or date-range label) alongside direct View details and Open report controls.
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
  selectedSummaryParts,
  selectedAuditReport,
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
  selectedSummaryParts: string[];
  selectedAuditReport: ReportFileVersion | null;
  dayOf: (date: Date, formatter?: ReturnType<typeof useFormatter>) => string;
  stopNodes: (day: string) => HoverNodes;
  onChangePreview: (day: string, open: boolean) => void;
  onOpenDetails: (day: string, trigger: HTMLButtonElement | null) => void;
  t: ReturnType<typeof useTranslations<"App.Seo">>;
}) {
  if (!inView && !ranged && !model.invalidDates) return null;
  return (
    <div
      data-testid="seo-runs-selected-bar"
      className="border-border flex flex-wrap items-center justify-between gap-x-3 gap-y-1.5 border-t px-3 py-2 text-xs"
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
                : inView.kind === "audit_full"
                  ? t("runs.fullAuditOf", { day: dayOf(inView.at) })
                  : t("runs.checkOf", { day: dayOf(inView.at) })}
            </span>
            {selectedSummaryParts.length
              ? ` · ${selectedSummaryParts.join(" · ")}`
              : ""}
            {picked ? <> {latest}</> : null}
          </span>
        ) : null}
      </p>
      {hasDetails || selectedAuditReport ? (
        <div className="ms-auto flex flex-wrap items-center gap-1.5">
          {hasDetails && detailsStop ? (
            <Button
              size="sm"
              variant="outline"
              onClick={(event) =>
                onOpenDetails(detailsStop, event.currentTarget)
              }
            >
              {t("runs.viewDetails")}
            </Button>
          ) : null}
          {selectedAuditReport && !ranged ? (
            <SeoReportFiles
              model={model}
              versions={[selectedAuditReport]}
              label={t("runs.batch.openReport")}
            />
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
