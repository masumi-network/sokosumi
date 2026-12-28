"use client";

import { useTranslations } from "next-intl";
import { Badge } from "@/components/ui/badge";
import { TableCell } from "@/components/ui/table";

import { cn } from "@/lib/utils";
import { SeoDate } from "./seo-date";
import type { SeoKeywordGroup } from "./seo-keyword-rows-model";
import { SeoTooltip } from "./seo-tooltip";

/** Preserve authored feature names. Some older assessments used a format code instead. */
export function useSeoFeatureLabel(feature: SeoKeywordGroup["feature"]) {
  const t = useTranslations("App.Seo.keywords.conversion");
  return feature === "comparison_table" ? t("comparisonTable") : feature;
}

const CONVERSION_TOOLTIP_KEY = {
  high: "tooltips.conversionHigh",
  medium: "tooltips.conversionMedium",
  low: "tooltips.conversionLow",
} as const;

type ConversionProps = Pick<
  SeoKeywordGroup,
  "conversion" | "feature" | "estimateAt" | "intentClass" | "fit"
>;

export function hasConversionDetails({
  feature,
  estimateAt,
  intentClass,
  fit,
}: ConversionProps) {
  return Boolean((intentClass && fit) || feature || estimateAt);
}

/**
 * Compact conversion estimate cell: one scannable badge/label in the row so table rows stay compact and
 * never clip horizontally; full intent, fit, feature and check date live in SeoConversionDetails on expand
 * (and in the native title tooltip for quick hover inspection).
 */
export function SeoConversionCell({
  conversion,
  feature: rawFeature,
  estimateAt,
  intentClass,
  fit,
}: ConversionProps) {
  const feature = useSeoFeatureLabel(rawFeature);
  const t = useTranslations("App.Seo");
  const tooltipParts = conversion
    ? [
        intentClass && fit
          ? t("keywords.conversion.reason", {
              intent: t(`keywords.conversion.intent.${intentClass}`),
              fit: t(`keywords.conversion.fit.${fit}`),
            })
          : null,
        feature ? `${t("keywords.conversion.featureLabel")}: ${feature}` : null,
      ].filter((part): part is string => part !== null)
    : [];
  const hint = tooltipParts.length ? tooltipParts.join(" · ") : undefined;
  const fallbackHint = conversion
    ? t(CONVERSION_TOOLTIP_KEY[conversion])
    : undefined;
  return (
    <TableCell
      // An estimate the check did not make shows nothing: the cell is empty on a desktop, and a phone row hides
      // an empty cell. "Not available" was a line without information, on one viewport only.
      className="max-sm:whitespace-normal"
    >
      {conversion ? (
        <SeoTooltip content={hint ?? fallbackHint}>
          <span className="inline-flex cursor-default items-center">
            <span className="max-sm:hidden">
              {conversion === "low" ? (
                <span className="text-muted-foreground text-xs">
                  {t(`keywords.conversion.${conversion}`)}
                </span>
              ) : (
                <Badge
                  variant={conversion === "high" ? "secondary" : "outline"}
                  className={cn(
                    "text-xs font-medium",
                    conversion === "high" && "text-foreground",
                  )}
                >
                  {t(`keywords.conversion.${conversion}`)}
                </Badge>
              )}
            </span>
            <span
              className={cn(
                "sm:hidden",
                conversion === "low" && "text-muted-foreground",
              )}
            >
              {t(`keywords.conversion.phrase.${conversion}`)}
            </span>
          </span>
        </SeoTooltip>
      ) : null}
    </TableCell>
  );
}

/** Full intent, product-fit, feature and check-date context shown inside an expanded keyword row. */
export function SeoConversionDetails({
  conversion,
  feature: rawFeature,
  estimateAt,
  intentClass,
  fit,
}: ConversionProps) {
  const feature = useSeoFeatureLabel(rawFeature);
  const t = useTranslations("App.Seo");
  if (
    !conversion ||
    !hasConversionDetails({ conversion, feature, estimateAt, intentClass, fit })
  ) {
    return null;
  }
  return (
    <div className="text-muted-foreground flex flex-wrap items-baseline gap-x-4 gap-y-1 text-xs">
      {intentClass && fit ? (
        <span className="text-foreground">
          {t("keywords.conversion.reason", {
            intent: t(`keywords.conversion.intent.${intentClass}`),
            fit: t(`keywords.conversion.fit.${fit}`),
          })}
        </span>
      ) : null}
      {feature ? (
        <span className="break-words">
          {t.rich("keywords.conversion.feature", {
            feature: () => <bdi className="text-foreground">{feature}</bdi>,
          })}
        </span>
      ) : null}
      {estimateAt ? (
        <span>
          {t.rich("keywords.conversion.checkedOn", {
            date: () => <SeoDate value={estimateAt} day />,
          })}
        </span>
      ) : null}
    </div>
  );
}

/** Under a table that shows the estimate, once: it is a judgement of the check, not a measured rate. */
export function SeoConversionNote() {
  const t = useTranslations("App.Seo");
  return (
    <p className="text-muted-foreground border-t px-4 py-2 text-xs">
      {t("keywords.conversion.note")}
    </p>
  );
}
