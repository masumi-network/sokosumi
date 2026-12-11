"use client";

import { useTranslations } from "next-intl";
import { HOLDER_ITEM_CLASS } from "@/components/ui/holder-surface";
import { cn } from "@/lib/utils";
import { SeoActionTaskButton } from "./seo-action-finding";
import { SeoFoldSummary, SeoPageLink, SeoSection } from "./seo-shared";
import type { SeoWorkspaceModel } from "./use-seo-workspace";

/**
 * The SEO bot's one site-level Action for the sitemap URLs Google should index and has not, from the viewer's private
 * Search Console read of the newest site audit. It names the site, never the start page; its Task keeps the Action's id.
 */
export function SeoSiteIndexAction({ model }: { model: SeoWorkspaceModel }) {
  const t = useTranslations("App.Seo.index.siteAction");
  const read = model.data.siteSearchConsole;
  const action = read?.indexCoverage?.action;
  if (!read || !action) return null;
  return (
    <SeoSection
      title={action.title}
      description={action.why}
      actions={
        <SeoActionTaskButton
          action={{ ...action, observationId: read.observationId }}
          model={model}
        />
      }
    >
      <div className={cn(HOLDER_ITEM_CLASS, "space-y-3 p-4 text-sm")}>
        <p className="font-medium">{action.action}</p>
        {action.steps.length ? (
          <ol className="list-decimal space-y-1 ps-5">
            {action.steps.map((step) => (
              <li key={step}>{step}</li>
            ))}
          </ol>
        ) : null}
        <p className="text-muted-foreground">{action.expectedEffect}</p>
        <details>
          <SeoFoldSummary className="min-h-9 text-muted-foreground">
            {t("urls", { count: action.urls.length })}
          </SeoFoldSummary>
          <ul className="mt-2 space-y-2">
            {action.urls.map((row) => (
              <li key={row.url} className="space-y-0.5">
                <SeoPageLink url={row.url} />
                {row.coverageState ? (
                  <p className="text-muted-foreground text-xs">
                    {t("reason", { reason: row.coverageState })}
                  </p>
                ) : null}
              </li>
            ))}
          </ul>
        </details>
      </div>
    </SeoSection>
  );
}
