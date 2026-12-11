import { useLocale, useTranslations } from "next-intl";
import { Badge } from "@/components/ui/badge";
import { useSeoResultTranslations } from "@/i18n/use-seo-result-translations";
import { MEDIUM_DIFFICULTY_FROM } from "./seo-keyword-recommendations";
import { MIN_GAIN_AT_3 } from "./seo-keyword-shortlist";
import { SeoFoldSummary } from "./seo-shared";
import { SeoTooltip } from "./seo-tooltip";

/**
 * The one place that says how ideas are recommended and ordered. A row's own details give its reason only, so
 * the criteria are not repeated on every idea.
 */
export function SeoKeywordRecommendationHelp() {
  const result = useSeoResultTranslations("App.Seo");
  return (
    <details lang="en" className="min-w-0 flex-1 text-sm">
      <SeoFoldSummary className="text-muted-foreground w-fit py-1 text-xs">
        {result("keywords.shortlist.help.title")}
      </SeoFoldSummary>
      <div className="text-muted-foreground max-w-prose space-y-2 pt-2 text-xs">
        <p>{result("keywords.shortlist.help.criteria")}</p>
        <ul className="list-disc space-y-1 ps-5">
          <li>{result("keywords.shortlist.help.fit")}</li>
          <li>
            {result("keywords.shortlist.help.difficulty", {
              limit: MEDIUM_DIFFICULTY_FROM,
            })}
          </li>
          <li>
            {result("keywords.shortlist.help.gain", { min: MIN_GAIN_AT_3 })}
          </li>
        </ul>
        <p>{result("keywords.shortlist.help.order")}</p>
      </div>
    </details>
  );
}

/** Marks a recommended idea where it stands: in the list and in the map. Grey text alone was missed. */
export function SeoRecommendedBadge() {
  const t = useTranslations("App.Seo");
  const locale = useLocale();
  // The label follows the app language inside English result text.
  return (
    <SeoTooltip content={t("tooltips.recommended")} lang={locale}>
      <Badge
        data-slot="badge"
        variant="muted"
        lang={locale}
        className="cursor-default"
      >
        {t("keywords.shortlist.label")}
      </Badge>
    </SeoTooltip>
  );
}
