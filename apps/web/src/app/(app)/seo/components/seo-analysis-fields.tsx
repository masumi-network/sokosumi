"use client";
import { useLocale, useTranslations } from "next-intl";
import { type RefObject, useId } from "react";
import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { useFocusWhen } from "@/hooks/effects/use-focus-when";
import { localeMarket } from "./seo-analysis-market-model";
import { SeoField, seoFieldHelpId } from "./seo-form-fields";
import { SEO_DEVICES } from "./seo-form-model";
import { seoCountryOptions, seoLanguageOptions } from "./seo-market-options";
import { SeoMarketSelect } from "./seo-market-select";
import type { useSeoAnalysisForm } from "./use-seo-analysis";
import type { useSeoAnalysisMarket } from "./use-seo-analysis-market";
export function useSeoAnalysisFields(
  form: ReturnType<typeof useSeoAnalysisForm>,
  market: ReturnType<typeof useSeoAnalysisMarket>,
  validationErrorId: string,
  locales?: string[],
  /** One line for both market fields, in place of the language field's own. */
  marketHelp?: string,
) {
  const t = useTranslations("App.Seo");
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
    <SeoMarketFields
      market={market}
      locales={locales}
      help={marketHelp}
      invalid={form.invalidField === "language"}
      validationErrorId={form.validationError ? validationErrorId : undefined}
      clearError={form.clearValidationError}
    />
  );
  return { marketFields, keywordsField, competitorsField, devicesField };
}

export function SeoMarketFields({
  market,
  locales,
  setup = false,
  help,
  invalid,
  validationErrorId,
  clearError,
}: {
  market: Pick<
    ReturnType<typeof useSeoAnalysisMarket>,
    "countryCode" | "languageCode" | "setCountryCode" | "setLanguageCode"
  > & { countryPending?: boolean; languagePending?: boolean };
  locales?: string[];
  setup?: boolean;
  help?: string;
  invalid?: boolean;
  validationErrorId?: string;
  clearError?: () => void;
}) {
  const t = useTranslations("App.Seo");
  const countryId = setup ? "seo-setup-country" : "seo-analysis-country";
  const languageId = setup ? "seo-setup-language" : "seo-analysis-language";
  const helpId = useId();
  const locale = useLocale();
  const found = [
    ...new Set(locales?.map((code) => localeMarket(code).market.languageCode)),
  ];
  const languageHelp = !setup && !help && found.length > 1;
  const fields = (
    <div
      className={
        setup
          ? "grid min-w-0 grid-cols-1 gap-3 @min-[26rem]:grid-cols-2"
          : "grid grid-cols-1 gap-3 sm:grid-cols-2"
      }
    >
      <SeoField id={countryId} label={t("analysis.country")}>
        <SeoMarketSelect
          id={countryId}
          name="countryCode"
          label={t("analysis.country")}
          value={market.countryCode}
          options={seoCountryOptions(locale, market.countryCode)}
          searchLabel={t("analysis.countrySearch")}
          emptyLabel={t("analysis.countryEmpty")}
          pendingLabel={
            market.countryPending ? t("analysis.marketDetecting") : undefined
          }
          aria-describedby={help ? helpId : undefined}
          onValueChange={market.setCountryCode}
        />
      </SeoField>
      <SeoField
        id={languageId}
        label={t("analysis.language")}
        help={languageHelp ? t("setup.goal.compare") : undefined}
      >
        <SeoMarketSelect
          id={languageId}
          name="languageCode"
          label={t("analysis.language")}
          value={market.languageCode}
          options={seoLanguageOptions(locale, market.languageCode)}
          found={found}
          foundLabel={t("analysis.languageFound")}
          searchLabel={t("analysis.languageSearch")}
          emptyLabel={t("analysis.languageEmpty")}
          pendingLabel={
            market.languagePending ? t("analysis.marketDetecting") : undefined
          }
          aria-invalid={invalid || undefined}
          aria-describedby={
            [
              help && helpId,
              languageHelp && seoFieldHelpId(languageId),
              invalid && validationErrorId,
            ]
              .filter(Boolean)
              .join(" ") || undefined
          }
          onValueChange={(value) => {
            clearError?.();
            market.setLanguageCode(value);
          }}
        />
      </SeoField>
    </div>
  );
  if (!help) return fields;
  return (
    <div className="space-y-2">
      {fields}
      <p id={helpId} className="text-muted-foreground text-xs leading-relaxed">
        {help}
      </p>
    </div>
  );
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
