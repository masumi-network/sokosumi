"use client";
import { useLocale, useTranslations } from "next-intl";
import type { RefObject } from "react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { useFocusWhen } from "@/hooks/effects/use-focus-when";
import { seoDefaultMarket } from "./seo-analysis-market-model";
import { SeoField, SeoSelect, seoFieldHelpId } from "./seo-form-fields";
import { SEO_COUNTRIES, SEO_DEVICES } from "./seo-form-model";
import type { useSeoAnalysisForm } from "./use-seo-analysis";
import type { useSeoAnalysisMarket } from "./use-seo-analysis-market";
export function useSeoAnalysisFields(
  form: ReturnType<typeof useSeoAnalysisForm>,
  market: ReturnType<typeof useSeoAnalysisMarket>,
  validationErrorId: string,
  locales?: string[],
) {
  const t = useTranslations("App.Seo");
  const lang = new Intl.DisplayNames([useLocale()], { type: "language" });
  // The keyword list of a check that reads one: a focused check keeps it under its fold, the custom check shows it.
  const keywordsField = (
    <SeoField
      id="seo-analysis-keywords"
      label={t("analysis.keywords")}
      help={t("analysis.keywordsHelp")}
    >
      <Textarea
        id="seo-analysis-keywords"
        name="keywords"
        rows={3}
        aria-invalid={form.invalidField === "keywords" || undefined}
        aria-describedby={
          form.invalidField === "keywords" && form.validationError
            ? `${seoFieldHelpId("seo-analysis-keywords")} ${validationErrorId}`
            : seoFieldHelpId("seo-analysis-keywords")
        }
        value={market.keywords}
        onChange={(event) => {
          form.clearValidationError();
          market.setKeywords(event.target.value);
        }}
      />
    </SeoField>
  );
  const competitorsField = form.wantsCompetitors ? (
    <SeoField id="seo-analysis-competitors" label={t("analysis.competitors")}>
      <Textarea
        id="seo-analysis-competitors"
        name="competitorUrls"
        rows={3}
        value={form.competitorUrls}
        onChange={(event) => form.setCompetitorUrls(event.target.value)}
      />
    </SeoField>
  ) : null;
  const devicesField = (
    <fieldset>
      <legend className="mb-2 text-sm font-medium">
        {t("analysis.devices")}
      </legend>
      <div className="flex flex-wrap gap-4">
        {SEO_DEVICES.map((device) => (
          <div className="flex items-center gap-2" key={device}>
            <Checkbox
              id={`seo-device-${device}`}
              name="devices"
              value={device}
              checked={form.devices.includes(device)}
              onCheckedChange={(checked) =>
                form.toggleDevice(device, checked === true)
              }
            />
            <Label htmlFor={`seo-device-${device}`}>
              {t(`analysis.${device}`)}
            </Label>
          </div>
        ))}
      </div>
    </fieldset>
  );
  const marketFields = (
    <>
      {locales && locales.length > 0 && (
        <div className="space-y-1">
          <p className="text-sm font-medium">
            {t("setup.goal.primaryLanguage")}
          </p>
          <div className="flex flex-wrap gap-1">
            {locales.map((code) => {
              const next = seoDefaultMarket(
                { ...form.workspace, observations: [] },
                code,
              );
              const selected =
                next.languageCode === market.languageCode &&
                (!code.includes("-") ||
                  next.countryCode === market.countryCode);
              return (
                <Button
                  key={code}
                  type="button"
                  aria-pressed={selected}
                  size="sm"
                  variant={selected ? "secondary" : "outline"}
                  onClick={() => {
                    form.clearValidationError();
                    market.setMarket(next);
                  }}
                >
                  {lang.of(code)}
                </Button>
              );
            })}
          </div>
          <p className="text-muted-foreground text-xs">
            {t("setup.goal.compare")}
          </p>
        </div>
      )}
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <SeoField id="seo-analysis-country" label={t("analysis.country")}>
          <SeoSelect
            id="seo-analysis-country"
            name="countryCode"
            value={market.countryCode}
            onValueChange={market.setCountryCode}
            required
            options={SEO_COUNTRIES.map((value) => ({
              value,
              label: value,
            }))}
          />
        </SeoField>
        <SeoField id="seo-analysis-language" label={t("analysis.language")}>
          <Input
            id="seo-analysis-language"
            name="languageCode"
            aria-invalid={form.invalidField === "language" || undefined}
            aria-describedby={
              form.invalidField === "language" && form.validationError
                ? validationErrorId
                : undefined
            }
            value={market.languageCode}
            onChange={(event) => {
              form.clearValidationError();
              market.setLanguageCode(event.target.value);
            }}
            required
            pattern="[a-z]{2,3}(-[A-Z]{2})?"
            maxLength={6}
          />
        </SeoField>
      </div>
    </>
  );
  return { marketFields, keywordsField, competitorsField, devicesField };
}

export function useAnalysisFocus(
  form: ReturnType<typeof useSeoAnalysisForm>,
  formElement: RefObject<HTMLFormElement | null>,
  scheduleElement: RefObject<HTMLDivElement | null>,
) {
  useFocusWhen(
    () => {
      if (form.invalidField === "language") {
        return formElement.current?.querySelector<HTMLElement>(
          "#seo-analysis-language",
        );
      }
      if (form.invalidField === "keywords") {
        return formElement.current?.querySelector<HTMLElement>(
          "#seo-analysis-keywords",
        );
      }
      if (form.invalidField === "devices") {
        return formElement.current?.querySelector<HTMLElement>(
          "#seo-device-mobile",
        );
      }
      if (form.invalidField === "modules") {
        return formElement.current?.querySelector<HTMLElement>(
          '[id^="seo-module-"]',
        );
      }
      if (form.invalidField === "schedule") {
        return scheduleElement.current?.querySelector<HTMLElement>(
          'input:not([type="hidden"]):not(:disabled), button:not(:disabled), [role="radio"]:not([aria-disabled="true"])',
        );
      }
      return null;
    },
    Boolean(form.validationError && form.invalidField),
    { deferToFrame: true, resetKey: form.validationAttempt },
  );
}
