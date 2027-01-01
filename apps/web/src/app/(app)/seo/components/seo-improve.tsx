"use client";

import { ListChecks, Play, Plug, Settings2 } from "lucide-react";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  type SeoAuditGapFix,
  seoHelpContext,
  seoViewNarrowed,
} from "./seo-improve-model";
import { seoCheckRunning, seoRunAction } from "./seo-setup-model";
import { SEO_ROW_LIST_CLASS, SeoFoldSummary } from "./seo-shared";
import { useSeoKeySources } from "./use-seo-connection";
import type { SeoWorkspaceModel } from "./use-seo-workspace";

const FIX_ICONS = {
  connect_search_console: Plug,
  connect_ga4: Plug,
  sync: Settings2,
  run_check: Play,
} as const;

/**
 * A short customer-facing summary of agent limits and missing audit data.
 * The model groups the details; the view forwards setup or check intent.
 */
export function SeoImproveDialog({ model }: { model: SeoWorkspaceModel }) {
  const t = useTranslations("App.Seo.improve");
  const tSeo = useTranslations("App.Seo");
  // Only a reader who can sync statistics has connections to read.
  const { canSyncMetrics } = model.data.availableActions;
  const { connected: keySource } = useSeoKeySources(canSyncMetrics);
  const { coverage, gaps, running } = seoHelpContext(
    model.data,
    seoViewNarrowed(model.filters),
    seoCheckRunning(model.data),
    canSyncMetrics ? keySource : false,
  );
  // A run fix takes the header's words, so one run has one name.
  const run = seoRunAction(model.data);
  const fixLabel = (fix: SeoAuditGapFix) =>
    fix === "run_check" && run ? tSeo(run.label) : t(`fix.${fix}`);
  function takeFix(fix: SeoAuditGapFix) {
    if (fix === "connect_search_console")
      model.openStatistics("search_console");
    else if (fix === "connect_ga4" || fix === "sync") model.openStatistics();
    else model.setDialog("analysis");
  }
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) model.setDialog(null);
      }}
    >
      <DialogContent className="max-h-[85dvh] overflow-y-auto sm:max-w-xl">
        <DialogHeader className="text-start [&_[data-slot=dialog-title]]:pe-5">
          <DialogTitle>
            {t(coverage ? "catalog.auditTitle" : "catalog.title")}
          </DialogTitle>
          <DialogDescription>
            {running
              ? t("catalog.running")
              : coverage
                ? t("catalog.result", { count: coverage.checked })
                : t("catalog.help")}
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-4">
          <section className="space-y-2">
            <h3 className="font-semibold text-sm">
              {t(coverage ? "catalog.next" : "catalog.checks")}
            </h3>
            <p className="text-sm text-muted-foreground">
              {t(coverage ? "catalog.after" : "catalog.audit")}
            </p>
            {coverage ? (
              <Button
                size="sm"
                variant="outline"
                onClick={() => {
                  model.setDialog(null);
                  void model.setFilters({ tab: "actions" });
                }}
              >
                <ListChecks className="size-4" />
                {t("catalog.openActions")}
              </Button>
            ) : null}
          </section>
          {gaps.length ? (
            <details className="border-t" open={Boolean(coverage)}>
              <SeoFoldSummary className="min-h-11 justify-between text-sm font-medium">
                {t("gaps.title")}
              </SeoFoldSummary>
              <ul className={SEO_ROW_LIST_CLASS}>
                {gaps.map((gap) => (
                  <li
                    key={gap.message}
                    className="flex flex-wrap items-center gap-3 px-4 py-3 text-sm"
                  >
                    {/* The text keeps a readable width: on a phone the fix wraps below it. */}
                    <p className="min-w-0 basis-48 flex-1">
                      {t(`gaps.${gap.message}`, {
                        count: gap.count ?? 0,
                        limit: gap.count ?? 0,
                      })}
                    </p>
                    {gap.fix ? (
                      <FixButton
                        fix={gap.fix}
                        label={fixLabel(gap.fix)}
                        onClick={() => takeFix(gap.fix as SeoAuditGapFix)}
                      />
                    ) : null}
                  </li>
                ))}
              </ul>
            </details>
          ) : null}
          <details className="border-t">
            <SeoFoldSummary className="min-h-11 justify-between text-sm font-medium">
              {t("summary.title")}
            </SeoFoldSummary>
            <div className="text-muted-foreground space-y-2 text-sm">
              <p>{t("summary.publishing")}</p>
              <p>{t("catalog.traffic")}</p>
            </div>
          </details>
        </div>
      </DialogContent>
    </Dialog>
  );
}

function FixButton({
  fix,
  label,
  onClick,
}: {
  fix: SeoAuditGapFix;
  label: string;
  onClick: () => void;
}) {
  const Icon = FIX_ICONS[fix];
  return (
    <Button size="sm" variant="outline" onClick={onClick}>
      <Icon className="size-4" />
      {label}
    </Button>
  );
}
