import { useLocale, useTranslations } from "next-intl";
import { SeoFoldSummary } from "./seo-shared";

export function SeoSearchNotes({ chart = false }: { chart?: boolean }) {
  const t = useTranslations("App.Seo");
  const locale = useLocale();
  return (
    <details lang={locale} className="max-w-prose text-xs">
      <SeoFoldSummary className="min-h-10 gap-2 text-muted-foreground sm:min-h-8">
        {t("keywords.readNumbers")}
      </SeoFoldSummary>
      <div className="space-y-2 pb-2 leading-relaxed">
        {chart && <p>{t("agent.demand.method")}</p>}
        <p>{t("keywords.positionNote")}</p>
        <p>{t("keywords.volumeNote")}</p>
      </div>
    </details>
  );
}
