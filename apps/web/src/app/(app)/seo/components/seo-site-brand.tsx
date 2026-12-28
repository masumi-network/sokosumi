"use client";
import type { SeoSiteTrafficReport } from "@sokosumi/core-client";
import { useFormatter, useTranslations } from "next-intl";
import {
  SEGMENTED_CONTROL_CLASS_NAME,
  SEGMENTED_CONTROL_ITEM_CLASS_NAME,
} from "@/components/ui/segmented-control-classes";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";
import {
  SEO_BRAND_BUCKETS,
  type SeoBrandBucket,
  seoBrandSuggestion,
  type seoSiteBrandSplit,
} from "./seo-brand-model";
import { SeoBrandTermsEditor } from "./seo-brand-terms";
import type { SeoWorkspaceModel } from "./use-seo-workspace";

/** The part of the search traffic the chart shows: all of it, or one side of the brand split. */
export type SeoSiteBrandChoice = "all" | SeoBrandBucket;
type SiteBrandSplit = NonNullable<ReturnType<typeof seoSiteBrandSplit>>;

/**
 * The brand split as a filter of the Search traffic chart: All, then each part with its share.
 * The third part is traffic that Google lists under no query.
 */
export function SeoSiteBrandFilter({
  split,
  choice,
  onChoice,
  loading = false,
}: {
  split: SiteBrandSplit | null;
  choice: SeoSiteBrandChoice;
  onChoice: (choice: SeoSiteBrandChoice) => void;
  /** The split of a new term list is on its way: the report has none yet. */
  loading?: boolean;
}) {
  const t = useTranslations("App.Seo");
  const format = useFormatter();
  if (!split)
    return loading ? (
      // The filter row as a bone while the split loads; the status text is for a screen reader.
      <div role="status">
        <p className="sr-only">{t("siteTraffic.brandLoading")}</p>
        <Skeleton className="h-8 w-72 max-w-full" />
      </div>
    ) : null;
  const share = (value: number) =>
    split.all
      ? format.number(value / split.all, {
          style: "percent",
          maximumFractionDigits: 0,
        })
      : format.number(value);
  return (
    <div
      role="group"
      aria-label={t("traffic.brandSplit")}
      className={cn(
        SEGMENTED_CONTROL_CLASS_NAME,
        "scroll-edge-x max-w-full overflow-x-auto",
      )}
    >
      {(["all", ...SEO_BRAND_BUCKETS] as const).map((key) => {
        const value = key === "all" ? null : split.totals[key];
        if (key !== "all" && value === null) return null;
        return (
          <button
            key={key}
            type="button"
            aria-pressed={choice === key}
            data-state={choice === key ? "on" : "off"}
            className={cn(
              SEGMENTED_CONTROL_ITEM_CLASS_NAME,
              "flex-none max-sm:h-10",
            )}
            onClick={() => onChoice(key)}
          >
            {t(`siteTraffic.brandBuckets.${key}`)}
            {/* The space keeps the label and its share two words for a screen reader. */}
            {value === null ? null : " "}
            {value === null ? null : (
              <span className="text-muted-foreground text-xs tabular-nums">
                {share(value)}
              </span>
            )}
          </button>
        );
      })}
    </div>
  );
}

/** What a part of the split counts. Only a chosen part needs it. */
export function SeoSiteBrandNote({ split }: { split: SiteBrandSplit }) {
  const t = useTranslations("App.Seo.siteTraffic");
  return (
    <p className="text-muted-foreground text-xs">
      {t(
        split.limited
          ? "brandLimited"
          : split.totals.unlisted === null
            ? "brandListedOnly"
            : "brandUnlistedNote",
      )}
    </p>
  );
}

/**
 * The brand terms under the chart: the list, where it comes from, and a way to change it.
 * Without terms an editor is asked to add some.
 */
export function SeoSiteBrandTerms({
  model,
  report,
  unavailable,
}: {
  model: SeoWorkspaceModel;
  report: Pick<SeoSiteTrafficReport, "site">;
  /** The terms are there, but the report could not split the queries by them. */
  unavailable: boolean;
}) {
  const t = useTranslations("App.Seo");
  const terms = model.data.brandTerms ?? [];
  const canEdit = model.data.availableActions.canEdit;
  if (!terms.length && !canEdit) return null;
  return (
    <div className="text-muted-foreground flex flex-wrap items-center gap-x-2 gap-y-2 text-xs">
      {terms.length ? (
        <p>
          {t("traffic.brandTerms")}:{" "}
          <bdi className="text-foreground">{terms.join(", ")}</bdi>
          {model.data.brandTermsSource === "detected"
            ? ` · ${t("siteTraffic.brandDetected")}`
            : null}
          {unavailable ? ` · ${t("siteTraffic.brandUnavailable")}` : null}
        </p>
      ) : (
        <p>{t("siteTraffic.brandEmpty")}</p>
      )}
      <SeoBrandTermsEditor
        // A save from the other term editor on the page closes this draft.
        key={terms.join("\n")}
        model={model}
        suggestion={seoBrandSuggestion(report.site)}
      />
    </div>
  );
}
