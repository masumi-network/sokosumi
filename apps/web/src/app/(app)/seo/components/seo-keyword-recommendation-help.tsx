import { useLocale, useTranslations } from "next-intl";
import { Badge } from "@/components/ui/badge";
import { useSeoResultTranslations } from "@/i18n/use-seo-result-translations";
import { MEDIUM_DIFFICULTY_FROM } from "./seo-keyword-recommendations";
import { SeoFoldSummary } from "./seo-shared";

/**
 * The one place that says how ideas are recommended and ordered. A row's own details give its reason only, so
 * the market medians are not repeated on every idea.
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
          <li>{result("keywords.shortlist.help.gain")}</li>
          <li>{result("keywords.shortlist.help.lift")}</li>
        </ul>
        <p>{result("keywords.shortlist.help.medians")}</p>
        <p>{result("keywords.shortlist.help.order")}</p>
      </div>
    </details>
  );
}

/** Marks a recommended idea where it stands: in the list and in the map. Grey text alone was missed. */
export function SeoRecommendedBadge() {
  const t = useTranslations("App.Seo.keywords.shortlist");
  // The label follows the app language inside English result text.
  return (
    <Badge variant="secondary" lang={useLocale()}>
      {t("label")}
    </Badge>
  );
}
