"use client";

import { ChevronRight, GitCompareArrows } from "lucide-react";
import { useTranslations } from "next-intl";
import { useId, useState } from "react";
import { Button } from "@/components/ui/button";
import { HOLDER_ITEM_CLASS } from "@/components/ui/holder-surface";
import {
  useSeoResultFormatter,
  useSeoResultTranslations,
} from "@/i18n/use-seo-result-translations";
import type { seoComparisons } from "./seo-advanced-model";
import { SeoField, SeoSelect } from "./seo-form-fields";
import { SeoRecheck } from "./seo-recheck";
import { SeoRunDiff } from "./seo-run-diff";
import { SeoRunDiffCard } from "./seo-run-diff-card";
import { seoRunDiffView } from "./seo-run-diff-model";
import { lastRuleCheck } from "./seo-summary-model";
import { useSelectedSeoPlan } from "./use-selected-seo-plan";
import type { SeoWorkspaceModel } from "./use-seo-workspace";

type Runs = ReturnType<typeof seoComparisons>;

export function SeoComparisonLink({
  run,
  onCompare,
}: {
  run: Runs[number];
  onCompare: () => void;
}) {
  const t = useTranslations("App.Seo");
  const view = run.runDiff && seoRunDiffView(run.runDiff);
  const diff = run.runDiff;
  return (
    <div className="border-border flex min-w-0 flex-wrap items-center justify-between gap-x-3 gap-y-1 border-t pt-2 text-sm">
      {view?.kind === "compared" && view.issues && diff ? (
        <div className="min-w-0">
          <p>
            {t("runMenu.diff", {
              still: diff.stillOpenCount,
              fixed: diff.fixedCount,
              added: diff.newCount,
            })}
          </p>
          <p className="text-muted-foreground text-xs">
            {[
              view.pages && t("runs.partialPages", view.pages),
              view.notCheckedAgain
                ? t("runMenu.unverified", { count: view.notCheckedAgain })
                : null,
            ]
              .filter(Boolean)
              .join(" · ")}
          </p>
        </div>
      ) : null}
      <Button size="sm" variant="ghost" onClick={onCompare}>
        <GitCompareArrows aria-hidden />
        {t("runMenu.compare")}
        <ChevronRight aria-hidden />
      </Button>
    </div>
  );
}

export function SeoComparisons({
  model,
  runs,
}: {
  model: SeoWorkspaceModel;
  runs: Runs;
}) {
  const t = useTranslations("App.Seo");
  const result = useSeoResultTranslations("App.Seo");
  const format = useSeoResultFormatter();
  const selector = useId();
  const selected = useSelectedSeoPlan(model);
  const [picked, setPicked] = useState<string>();
  const origin = picked ?? selected.report?.id ?? lastRuleCheck(model.data)?.id;
  const run = runs.find((row) => row.observationId === origin) ?? runs[0];
  if (!run) return null;
  const options = runs.map((row) => ({
    value: row.observationId,
    label: result("reportFiles.version", {
      checkType: result.has(`analysis.${row.kind}`)
        ? result(`analysis.${row.kind}`)
        : result("timeline.checkRun"),
      date: format.dateTime(new Date(row.observedAt), "dateTimeWithYear", {
        timeZone: "UTC",
        timeZoneName: "short",
      }),
    }),
  }));
  const diff = run.runDiff;
  return (
    <section className={HOLDER_ITEM_CLASS + " min-w-0 space-y-3 p-4"}>
      <h3 className="font-semibold">{t("runMenu.compare")}</h3>
      {options.length > 1 ? (
        <SeoField id={selector} label={t("reportFiles.run")}>
          <SeoSelect
            lang="en"
            id={selector}
            options={options}
            value={run.observationId}
            onValueChange={setPicked}
          />
        </SeoField>
      ) : (
        <p lang="en" className="text-muted-foreground text-sm">
          {options[0]?.label}
        </p>
      )}
      <div key={run.observationId} className="space-y-3">
        {diff && !diff.comparable ? <SeoRunDiff diff={diff} /> : null}
        {diff ? <SeoRunDiffCard diff={diff} /> : null}
        <SeoRecheck workspace={model.data} observationId={run.observationId} />
      </div>
    </section>
  );
}
