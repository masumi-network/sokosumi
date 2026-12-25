"use client";

import { KeyRound, ScanSearch } from "lucide-react";
import { useTranslations } from "next-intl";
import { useId, useState } from "react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import type { SearchConsoleWarning } from "@/lib/seo/search-console-warning";
import { SeoStatisticsDialog } from "./seo-statistics-dialog";
import { useSeoStatisticsProperties } from "./use-seo-statistics-properties";
import type { SeoWorkspaceModel } from "./use-seo-workspace";

export function SeoSearchConsoleWarning({
  reason,
  mode,
  model,
  price,
  selectingProperty = false,
  disabled = false,
  propertyChoice,
  onClose,
  onRetry,
  onLimited,
  onReviewed,
}: {
  reason: SearchConsoleWarning;
  mode: "audit" | "monitor" | "manualRun";
  model: SeoWorkspaceModel;
  price?: string | null;
  selectingProperty?: boolean;
  disabled?: boolean;
  /**
   * A batch audit names the site that needs its own property: the reader picks one of the properties that cover it.
   * Where none covers it, the reader reviews the Google connections first.
   */
  propertyChoice?: { site: string; propertyIds: string[] };
  onClose: () => void;
  onRetry: (propertyId?: string) => void;
  onLimited: () => void;
  /** The reader closed the Google connections. */
  onReviewed?: () => void;
}) {
  const t = useTranslations("App.Seo");
  const [repairing, setRepairing] = useState(false);
  const [reviewedConnection, setReviewedConnection] = useState(false);
  const [focusProperty, setFocusProperty] = useState<string>();
  const choiceId = useId();
  const choices = propertyChoice?.propertyIds ?? [];
  // A choice made for an earlier refusal counts only where Core offers it again.
  const picked =
    focusProperty && choices.includes(focusProperty)
      ? focusProperty
      : undefined;
  // A manual Run repairs its frozen pages for this Run alone.
  const [selectionContext] = useState(() =>
    mode === "manualRun" ? crypto.randomUUID() : undefined,
  );
  const selection = useSeoStatisticsProperties(
    model.data,
    "search_console",
    false,
    selectionContext,
  );
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !model.pending) onClose();
      }}
    >
      <DialogContent>
        <DialogHeader className="text-start [&_[data-slot=dialog-title]]:pe-5">
          <DialogTitle>{t("analysis.coverage.title")}</DialogTitle>
          <DialogDescription>
            {t(`analysis.coverage.${mode}`)}
            {price ? (
              <span className="text-foreground mt-2 block font-medium">
                {price}
              </span>
            ) : null}
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-4">
          <section className="space-y-2">
            <h3 className="flex items-center gap-2 text-sm font-semibold">
              <KeyRound aria-hidden className="size-4" />
              {t("analysis.coverage.withSearch")}
            </h3>
            <p
              id={choiceId}
              className="text-muted-foreground text-sm"
              role="alert"
            >
              {propertyChoice
                ? t("analysis.coverage.focusProperty", {
                    site: propertyChoice.site,
                  })
                : t(`analysis.coverage.${reason}`)}
            </p>
            {choices.length ? (
              <RadioGroup
                aria-labelledby={choiceId}
                value={picked ?? ""}
                onValueChange={setFocusProperty}
                className="gap-2"
              >
                {choices.map((id, index) => (
                  <div key={id} className="flex items-center gap-2">
                    <RadioGroupItem value={id} id={`${choiceId}-${index}`} />
                    <Label
                      htmlFor={`${choiceId}-${index}`}
                      className="font-normal break-all"
                    >
                      {id}
                    </Label>
                  </div>
                ))}
              </RadioGroup>
            ) : null}
            <p className="text-muted-foreground text-sm">
              {t("analysis.coverage.privateConnection")}
            </p>
            <div className="flex flex-wrap gap-2">
              {propertyChoice && (choices.length || reviewedConnection) ? (
                <Button
                  type="button"
                  loading={model.pending || selectingProperty}
                  disabled={
                    model.pending ||
                    selectingProperty ||
                    disabled ||
                    (!picked && !reviewedConnection)
                  }
                  onClick={() => onRetry(picked)}
                >
                  {t("analysis.coverage.retry")}
                </Button>
              ) : null}
              <Button
                type="button"
                disabled={model.pending || selectingProperty}
                variant={
                  choices.length ||
                  reason === "unavailable" ||
                  reviewedConnection
                    ? "outline"
                    : "primary"
                }
                onClick={() => {
                  setRepairing(true);
                  void model.statisticsSync.refreshSearchConsoleAccess();
                }}
              >
                {t("statistics.title")}
              </Button>
              {!propertyChoice &&
              (reason === "unavailable" || reviewedConnection) ? (
                <Button
                  type="button"
                  loading={model.pending || selectingProperty}
                  disabled={model.pending || selectingProperty || disabled}
                  onClick={() => onRetry(selection.selectedPropertyId)}
                >
                  {t(
                    mode === "monitor"
                      ? "analysis.coverage.retryMonitor"
                      : "analysis.coverage.retry",
                  )}
                </Button>
              ) : null}
            </div>
          </section>
          <section className="space-y-2 border-t pt-4">
            <h3 className="flex items-center gap-2 text-sm font-semibold">
              <ScanSearch aria-hidden className="size-4" />
              {t("analysis.coverage.withoutSearch")}
            </h3>
            <p className="text-muted-foreground text-sm">
              {t("analysis.coverage.limitedScope")}
            </p>
          </section>
        </div>
        <DialogFooter>
          <Button
            type="button"
            variant="ghost"
            disabled={model.pending}
            onClick={onClose}
          >
            {t("cancel")}
          </Button>
          <Button
            type="button"
            variant="outline"
            disabled={model.pending || selectingProperty || disabled}
            onClick={onLimited}
          >
            {t(
              mode === "monitor"
                ? "analysis.coverage.limitedMonitor"
                : "analysis.coverage.limited",
            )}
          </Button>
        </DialogFooter>
        {repairing ? (
          <SeoStatisticsDialog
            model={model}
            source="search_console"
            chooseSearchProperty={mode === "manualRun" || reason === "property"}
            selectionContext={selectionContext}
            onClose={() => {
              setRepairing(false);
              setReviewedConnection(true);
              // A property picked before the review may no longer be the one, as in the form.
              setFocusProperty(undefined);
              onReviewed?.();
            }}
          />
        ) : null}
      </DialogContent>
    </Dialog>
  );
}
