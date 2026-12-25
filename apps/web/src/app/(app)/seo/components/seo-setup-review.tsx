"use client";

import { Lightbulb, Target } from "lucide-react";
import { useLocale, useTranslations } from "next-intl";
import type { ReactNode } from "react";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
} from "@/components/ui/select";
import { MARKER_ICONS, StatusMarker } from "@/components/ui/status-marker";
import {
  localeMarket,
  type SeoMarketDefault,
} from "./seo-analysis-market-model";
import { SEO_BRIEF_ACTIONS } from "./seo-brief-model";
import { SeoSecondaryGoal } from "./seo-secondary-goal";
import { seoMarketName } from "./seo-shared";
import type { useSeoSetupGoal } from "./use-seo-setup-goal";

export function SeoGoalHeadline({
  children,
  goal,
}: {
  children: string;
  goal?: ReturnType<typeof useSeoSetupGoal>;
}) {
  const t = useTranslations("App.Seo");
  const content = (
    <>
      <Target aria-hidden className="size-5 shrink-0" />
      <span className="min-w-0 text-start text-base font-semibold wrap-anywhere whitespace-normal">
        {children}
      </span>
    </>
  );
  if (!goal?.canEdit)
    return <p className="flex items-center gap-2">{content}</p>;
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
      <Select
        value={goal.action ?? "automatic"}
        onValueChange={(value) =>
          goal.choose(
            SEO_BRIEF_ACTIONS.find((action) => action === value) ?? null,
          )
        }
      >
        <SelectTrigger
          size="sm"
          aria-label={children}
          className="-ms-1.5 max-w-full cursor-pointer justify-start border-transparent px-1.5 py-1 hover:bg-accent dark:bg-transparent dark:hover:bg-accent data-[size=sm]:h-auto pointer-coarse:min-h-12"
        >
          {content}
        </SelectTrigger>
        <SelectContent align="start">
          <SelectItem value="automatic">
            {t("setup.goal.autoOption")}
          </SelectItem>
          {SEO_BRIEF_ACTIONS.map((action) => (
            <SelectItem key={action} value={action}>
              {t(`brief.actions.${action.replaceAll(" ", "_")}`)}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      {goal.chooseSecondary && (
        <SeoSecondaryGoal page={goal} onChange={goal.chooseSecondary} />
      )}
    </div>
  );
}

/** One quiet line of the setup review: a check only where the page itself gave the value. */
export function SeoSetupStatus({
  found,
  suggested = false,
  children,
}: {
  found: boolean;
  suggested?: boolean;
  children: ReactNode;
}) {
  return (
    <div
      role="status"
      className="text-muted-foreground flex min-w-0 items-start gap-1.5 text-sm"
    >
      {suggested ? (
        <span className="flex h-lh w-3.5 shrink-0 items-center">
          <Lightbulb aria-hidden className="size-3.5" />
        </span>
      ) : found ? (
        <span className="flex h-lh shrink-0 items-center">
          <StatusMarker
            spec={{
              tone: { hue: "resolved", weight: "filled" },
              icon: MARKER_ICONS.completed,
            }}
          />
        </span>
      ) : null}
      <span className="min-w-0 break-words">{children}</span>
    </div>
  );
}

/**
 * Where the market of a full audit comes from, while the reader has not chosen it. A page in another language than
 * the search is named for every market, also a chosen or saved one, and never gets a check.
 */
export function SeoMarketStatus({
  detecting,
  chosen,
  origin,
  languageCode,
  pageLocale,
}: {
  detecting: boolean;
  chosen: boolean;
  origin: SeoMarketDefault;
  /** The language the audit searches in. */
  languageCode: string;
  /** What the one audited page says about its own language. */
  pageLocale?: string;
}) {
  const t = useTranslations("App.Seo.analysis");
  const locale = useLocale();
  if (detecting)
    return (
      <SeoSetupStatus found={false}>{t("marketDetecting")}</SeoSetupStatus>
    );
  const pageLanguage =
    pageLocale && localeMarket(pageLocale).market.languageCode;
  if (
    pageLanguage &&
    pageLanguage !== localeMarket(languageCode).market.languageCode
  )
    return (
      <SeoSetupStatus found={false}>
        {t("marketOtherLanguage", {
          page: seoMarketName(locale, "", pageLanguage),
          search: seoMarketName(locale, "", languageCode),
        })}
      </SeoSetupStatus>
    );
  if (chosen || (origin.source !== "page" && origin.source !== "default"))
    return null;
  return (
    <SeoSetupStatus found={origin.source === "page"}>
      {origin.source === "page"
        ? t(origin.countryGuessed ? "marketCheckCountry" : "marketDetected", {
            language: seoMarketName(locale, "", origin.market.languageCode),
          })
        : t("marketDefault")}
    </SeoSetupStatus>
  );
}
