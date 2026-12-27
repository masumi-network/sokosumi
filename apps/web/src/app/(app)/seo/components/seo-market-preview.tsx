"use client";

import type { SeoBriefSuggestion } from "@sokosumi/core-client";
import { Check, ChevronDown, Globe2, Languages } from "lucide-react";
import { useLocale, useNow, useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
import { cn } from "@/lib/utils";
import { SeoMarketFields } from "./seo-analysis-fields";
import {
  initialSeoAnalysisMarket,
  type SeoMarket,
  seoAnalysisOptionsStorageKey,
} from "./seo-analysis-market-model";
import { seoMarketSuggestions } from "./seo-market-suggestions";
import { useRankingExtras } from "./seo-ranking-extras";
import { SeoGoalHeadline, SeoSetupStatus } from "./seo-setup-review";
import { SeoPageLink, seoMarketName } from "./seo-shared";
import type { useSeoSetupGoal } from "./use-seo-setup-goal";
import type { SeoWorkspaceModel } from "./use-seo-workspace";

type Markets = ReturnType<typeof seoMarketSuggestions>;

/** These are translations of the current page, independent of paid search markets. */
function PageLanguages({ page }: { page: SeoBriefSuggestion }) {
  const t = useTranslations("App.Seo.analysis");
  const locale = useLocale();
  const primary = page.primaryLocale?.split("-")[0];
  const versions = (page.locales ?? []).filter(
    (code) => code.split("-")[0] !== primary,
  );
  const count = new Set(versions.map((code) => code.split("-")[0])).size;
  if (!count) return null;
  return (
    <details className="group min-w-0 text-sm">
      <summary className="text-muted-foreground flex w-fit cursor-pointer list-none items-center gap-2 rounded-sm hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring [&::-webkit-details-marker]:hidden">
        <Languages aria-hidden className="size-4 shrink-0" />
        {t("marketLanguages", { count })}
        <ChevronDown
          aria-hidden
          className="size-3.5 shrink-0 group-open:rotate-180"
        />
      </summary>
      <ul className="mt-1 grid gap-x-4 ps-6 @min-[26rem]:grid-cols-2">
        {versions.map((code) => {
          const label = seoMarketName(locale, "", code);
          const link = page.alternatePages?.find((p) => p.locale === code);
          return (
            <li className="min-w-0 py-1" key={code}>
              {link ? (
                <SeoPageLink label={label} url={link.url} />
              ) : (
                <span className="text-muted-foreground">{label}</span>
              )}
            </li>
          );
        })}
      </ul>
    </details>
  );
}

/** What Google, GA4 or the page itself says for the chosen market. */
export function SeoMarketEvidence({
  markets,
  active,
}: {
  markets: Markets;
  active: SeoMarket;
}) {
  const locale = useLocale();
  const t = useTranslations("App.Seo.analysis");
  const selected = markets.options.find(
    (o) =>
      o.countryCode === active.countryCode &&
      o.languageCode === active.languageCode,
  );
  if (!selected) return null;
  const country = seoMarketName(locale, active.countryCode, null);
  const activity =
    selected.completions && markets.period
      ? t(markets.action === "buy" ? "marketPurchases" : "marketGoals", {
          country,
          count: selected.completions,
          ...markets.period,
        })
      : markets.top?.key === active.countryCode
        ? t("marketTraffic", {
            country,
            count: selected.clicks,
            impressions: selected.impressions,
          })
        : null;
  const demand = selected.volume
    ? t("marketDemand", { count: selected.volume, country })
    : null;
  if (!activity && !selected.ships && !demand) return null;
  return (
    <SeoSetupStatus found>
      {[activity, demand, selected.ships && t("marketShipping", { country })]
        .filter(Boolean)
        .join(" ")}
    </SeoSetupStatus>
  );
}

/** Runs as the first page and the existing Google sync settle. No extra reads or billable tasks. */
export function SeoMarketPreview({
  model,
  connecting = false,
  goal,
  editable = true,
}: {
  model: SeoWorkspaceModel;
  connecting?: boolean;
  goal?: ReturnType<typeof useSeoSetupGoal>;
  editable?: boolean;
}) {
  const goalCopy = useTranslations("App.Seo.setup.goal");
  const actions = useTranslations("App.Seo.brief.actions");
  const t = useTranslations("App.Seo.analysis");
  const locale = useLocale();
  const now = useNow();
  const page = model.data.pages.find((p) => p.id === model.setupGoalPageId);
  const detected =
    page && model.setupGoalSuggestion?.pageId === page.id
      ? model.setupGoalSuggestion
      : null;

  const markets = seoMarketSuggestions(
    model.data,
    detected,
    page?.url,
    now.valueOf(),
    model.statisticsSync?.searchConsolePropertyId,
    model.statisticsSync?.analytics?.propertyId,
    goal?.canEdit ? goal.action : detected?.action,
    !!goal?.canEdit &&
      goal.secondaryAction !==
        model.brief.data?.pages.find((p) => p.pageId === page?.id)
          ?.secondaryAction,
  );
  const preference = model.marketPreference;
  const main = editable
    ? initialSeoAnalysisMarket(
        model.data.keywords,
        markets.origin.market,
        preference?.saved,
      )
    : markets.origin.market;
  const extras = useRankingExtras(
    markets,
    main,
    seoAnalysisOptionsStorageKey(model.viewerKey, model.data),
    page?.id,
  );
  if (!page) return null;
  const suggested = extras.options.filter(
    (m) => !extras.hidden.includes(m.countryCode),
  );
  if (!detected)
    return (
      <>
        {model.inspectingPage && (
          <SeoSetupStatus found={false}>{t("marketDetecting")}</SeoSetupStatus>
        )}
        {model.retryPageRead && (
          <div className="flex min-w-0 flex-wrap items-baseline gap-x-3 text-sm">
            <span className="text-muted-foreground">
              {t("detectionFailed")}
            </span>
            {!connecting && (
              <button
                type="button"
                className="focus-visible:ring-ring cursor-pointer rounded-sm py-1 text-start font-medium underline underline-offset-4 outline-none focus-visible:ring-2"
                onClick={model.retryPageRead}
              >
                {t("retryDetection")}
              </button>
            )}
          </div>
        )}
        <SeoMarketEvidence markets={markets} active={main} />
      </>
    );
  return (
    <div className="grid w-full min-w-0 max-w-md grid-cols-1 gap-2">
      {connecting &&
        goal &&
        !model.brief.data?.revision &&
        detected.action &&
        detected.action !== "none" && (
          <SeoGoalHeadline goal={goal}>
            {goal.suggested || !goal.canEdit
              ? t("suggestedGoal", {
                  goal: actions(detected.action.replaceAll(" ", "_")),
                })
              : goalCopy("selected", {
                  goal: goal.action
                    ? actions(goal.action.replaceAll(" ", "_"))
                    : goalCopy("autoOption"),
                })}
          </SeoGoalHeadline>
        )}
      {editable && preference ? (
        <Collapsible className="min-w-0">
          <CollapsibleTrigger asChild>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              className="group -ms-1.5 h-auto w-fit max-w-full justify-start gap-2 px-1.5 py-1 text-start text-base whitespace-normal pointer-coarse:min-h-12 has-[>svg]:px-1.5"
            >
              <Globe2
                aria-hidden
                className="size-5 shrink-0 text-muted-foreground"
              />
              <span className="flex min-w-0 flex-wrap gap-x-2">
                <span className="text-muted-foreground font-medium">
                  {t("marketSuggested")}
                </span>
                <span className="font-semibold">
                  {seoMarketName(locale, main.countryCode, main.languageCode)}
                </span>
              </span>
              <ChevronDown
                aria-hidden
                className="size-4 shrink-0 text-muted-foreground group-data-[state=open]:rotate-180"
              />
            </Button>
          </CollapsibleTrigger>
          <CollapsibleContent className="pt-2 pb-1">
            <SeoMarketFields
              setup
              locales={detected.locales}
              market={{
                ...main,
                setCountryCode: (countryCode) =>
                  preference.save({ ...main, countryCode }),
                setLanguageCode: (languageCode) =>
                  preference.save({ ...main, languageCode }),
              }}
            />
          </CollapsibleContent>
        </Collapsible>
      ) : (
        markets.origin.source !== "default" && (
          <SeoSetupStatus found={false}>
            {t("marketSuggested")}{" "}
            {seoMarketName(locale, main.countryCode, main.languageCode)}
          </SeoSetupStatus>
        )
      )}
      <SeoMarketEvidence markets={markets} active={main} />
      {suggested.length > 0 && (
        <SeoSetupStatus found={false} suggested>
          {t("extraMarketPreview", {
            markets: new Intl.ListFormat(locale).format(
              suggested.map((m) =>
                seoMarketName(locale, m.countryCode, m.languageCode),
              ),
            ),
          })}
        </SeoSetupStatus>
      )}
      <PageLanguages page={detected} />
      {detected.sitemapUrl && (
        <SeoSetupStatus found>{t("mapDetected")}</SeoSetupStatus>
      )}
    </div>
  );
}

/** Free choices of the main market, each with what speaks for it. */
export function SeoMarketChoices({
  options,
  active,
  choose,
}: {
  options: Markets["options"];
  /** Marks the current market where the list keeps it, so a choice never takes its own button away. */
  active?: SeoMarket;
  choose: (market: SeoMarket) => void;
}) {
  const t = useTranslations("App.Seo.analysis");
  const locale = useLocale();
  return (
    <ul>
      {options.map((option) => {
        const { countryCode, languageCode, clicks, ships } = option;
        const chosen =
          active?.countryCode === countryCode &&
          active.languageCode === languageCode;
        return (
          <li key={countryCode + languageCode}>
            <button
              type="button"
              aria-pressed={active ? chosen : undefined}
              className={cn(
                "flex w-full min-h-9 flex-wrap items-center justify-between gap-x-3 rounded-sm py-1 text-start hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring",
                active && "outline-hidden pointer-coarse:min-h-11",
              )}
              onClick={() => choose({ countryCode, languageCode })}
            >
              <span className="flex min-w-0 items-center gap-1.5 font-medium text-foreground">
                {seoMarketName(locale, countryCode, languageCode)}
                {chosen && <Check aria-hidden className="size-4 shrink-0" />}
              </span>
              <span>
                {option.completions
                  ? t("countryGoals", { count: option.completions })
                  : clicks
                    ? t("countryClicks", { count: clicks })
                    : ships
                      ? t("shipsHere")
                      : t("marketLanguage")}
              </span>
            </button>
          </li>
        );
      })}
    </ul>
  );
}

/** The ranking market is a single choice. The report can still compare other regions. */
export function SeoMarketAlternatives({
  markets,
  active,
  choose,
}: {
  markets: Markets;
  active: SeoMarket;
  choose: (market: SeoMarket) => void;
}) {
  const t = useTranslations("App.Seo.analysis");
  const other = markets.options.filter(
    (o) =>
      o.countryCode !== active.countryCode ||
      o.languageCode !== active.languageCode,
  );
  return (
    <>
      <SeoMarketEvidence markets={markets} active={active} />
      {other.length > 0 && (
        <details className="group text-muted-foreground text-xs">
          <summary className="flex min-h-8 w-fit cursor-pointer list-none items-center gap-2 rounded-sm text-foreground text-sm focus-visible:ring-2 focus-visible:ring-ring [&::-webkit-details-marker]:hidden">
            <Globe2 aria-hidden className="size-4 text-muted-foreground" />
            {t("marketMore")}
            <ChevronDown aria-hidden className="size-4 group-open:rotate-180" />
          </summary>
          <p className="mb-1">{t("marketScope")}</p>
          <SeoMarketChoices options={other} choose={choose} />
        </details>
      )}
    </>
  );
}
