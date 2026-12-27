"use client";

import { useTranslations } from "next-intl";
import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import { SEO_ANALYSIS_MODULES } from "./seo-form-model";
import type { useSeoAnalysisForm } from "./use-seo-analysis";

/** The choice of a custom check: which checks run, what each one reads, and which ones use credits. */
export function SeoAnalysisModules({
  form,
}: {
  form: Pick<ReturnType<typeof useSeoAnalysisForm>, "modules" | "toggleModule">;
}) {
  const t = useTranslations("App.Seo.analysis");
  return (
    <fieldset className="space-y-3">
      <legend className="mb-2 text-sm font-medium">{t("modules")}</legend>
      {SEO_ANALYSIS_MODULES.map((module) => {
        const id = `seo-module-${module}`;
        const key = module.replace(".", "_");
        return (
          <div className="flex items-start gap-2" key={module}>
            <Checkbox
              name="analyses"
              value={module}
              id={id}
              aria-describedby={`${id}-help`}
              checked={form.modules.includes(module)}
              onCheckedChange={(checked) =>
                form.toggleModule(module, checked === true)
              }
            />
            <div className="min-w-0 space-y-1">
              <Label htmlFor={id}>{t(`moduleNames.${key}`)}</Label>
              <p id={`${id}-help`} className="text-muted-foreground text-xs">
                {t(`moduleHelp.${key}`)}
              </p>
            </div>
          </div>
        );
      })}
    </fieldset>
  );
}
