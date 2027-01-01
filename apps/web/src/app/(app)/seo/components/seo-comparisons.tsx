"use client";

import { ChevronRight, GitCompareArrows } from "lucide-react";
import { useTranslations } from "next-intl";
import { useId, useState } from "react";
import { HOLDER_ITEM_CLASS } from "@/components/ui/holder-surface";
import {
  useSeoResultFormatter,
  useSeoResultTranslations,
} from "@/i18n/use-seo-result-translations";
import type { seoComparisons } from "./seo-advanced-model";
import { SeoField, SeoSelect } from "./seo-form-fields";
import { SeoRecheck } from "./seo-recheck";
import { seoActionChangeLabel } from "./seo-run-change-label";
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
    <button
      type="button"
      onClick={onCompare}
      className="border-border group/compare focus-visible:ring-ring flex w-full min-w-0 flex-wrap items-center justify-between gap-x-3 gap-y-1 border-t pt-2 text-start text-sm focus-visible:ring-2"
    >
      {view?.kind === "compared" && view.issues && diff ? (
        <span className="min-w-0">
          <span className="block">
            {t("runMenu.diff", {
              still: diff.stillOpenCount,
              fixed: diff.fixedCount,
              added: diff.newCount,
            })}
          </span>
          <span className="text-muted-foreground block text-xs">
            {[
              view.pages && t("runs.partialPages", view.pages),
              view.notCheckedAgain
                ? t("runMenu.unverified", { count: view.notCheckedAgain })
                : null,
            ]
              .filter(Boolean)
              .join(" · ")}
          </span>
        </span>
      ) : null}
      <span className="inline-flex min-h-9 items-center gap-1.5 font-medium underline-offset-4 group-hover/compare:underline">
        <GitCompareArrows aria-hidden className="size-4" />
        {t("runMenu.compare")}
        <ChevronRight aria-hidden className="size-4" />
      </span>
    </button>
  );
}

export function SeoComparisons({
  model,
  runs,
  jumpId,
}: {
  model: SeoWorkspaceModel;
  runs: Runs;
  jumpId?: string;
}) {
  const t = useTranslations("App.Seo");
  const result = useSeoResultTranslations("App.Seo");
  const format = useSeoResultFormatter();
  const selector = useId();
  const selected = useSelectedSeoPlan(model);
  // A timeline jump overrides an older manual selection without changing the report in chat.
  const [picked, setPicked] = useState(jumpId);
  if (jumpId && picked !== jumpId) setPicked(jumpId);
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
  const actions = seoActionChangeLabel(model.data, run.observationId, t);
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
        {actions && <p className="text-sm font-medium">{actions}</p>}
        {diff && !diff.comparable ? <SeoRunDiff diff={diff} /> : null}
        {diff ? <SeoRunDiffCard diff={diff} /> : null}
        <SeoRecheck workspace={model.data} observationId={run.observationId} />
      </div>
    </section>
  );
}
