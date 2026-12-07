"use client";

import { ArrowUpRight, Check, Plus } from "lucide-react";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { HOLDER_ITEM_CLASS } from "@/components/ui/holder-surface";
import { cn } from "@/lib/utils";
import { matchProductCompetitors } from "./seo-competitors-model";
import { SeoRankPill } from "./seo-rank-pill";
import { SEO_ROW_LIST_CLASS, SeoPageLink, SeoSection } from "./seo-shared";
import type { SeoWorkspaceModel } from "./use-seo-workspace";

/**
 * Surfaces the linked Project's tracked Product Competitors watch list above Search Competitors,
 * clarifying direct business rivals vs SERP keyword-overlap sites and allowing one-click SEO tracking.
 */
export function SeoProductCompetitors({ model }: { model: SeoWorkspaceModel }) {
  const t = useTranslations("App.Seo");
  const raw = model.data.productCompetitors ?? [];
  const projectId = model.data.projectId;
  const competitorsHref = projectId
    ? `/competitors?projectId=${encodeURIComponent(projectId)}`
    : "/competitors";
  const matched = matchProductCompetitors(raw, model.data.competitors);
  const canEdit = model.data.availableActions.canEdit;

  return (
    <SeoSection
      title={t("competitors.productTitle")}
      description={t("competitors.productHelp")}
      strong
      actions={
        matched.length > 0 ? (
          <Button
            asChild
            variant="ghost"
            size="sm"
            className="text-muted-foreground hover:text-foreground"
          >
            <Link href={competitorsHref}>
              <span>{t("competitors.manageProduct")}</span>
              <ArrowUpRight className="size-3.5" aria-hidden />
            </Link>
          </Button>
        ) : undefined
      }
    >
      {matched.length > 0 ? (
        <ul
          data-testid="seo-product-competitors-list"
          className={SEO_ROW_LIST_CLASS}
        >
          {matched.map(
            ({ competitor, host, trackedInSeo, existingVersion, bestRank }) => (
              <li
                key={competitor.id}
                className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 px-4 py-3"
              >
                <div className="min-w-0 space-y-0.5">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-foreground text-sm font-medium">
                      {competitor.name}
                    </span>
                    {bestRank !== null ? (
                      <SeoRankPill position={bestRank} />
                    ) : null}
                  </div>
                  <div className="text-muted-foreground flex flex-wrap items-center gap-x-3 gap-y-0.5 text-xs">
                    {competitor.websiteUrl ? (
                      <SeoPageLink
                        url={competitor.websiteUrl}
                        label={host ?? competitor.websiteUrl}
                        quiet
                      />
                    ) : (
                      <span>{t("competitors.productNoWebsite")}</span>
                    )}
                    {competitor.pricingUrl ? (
                      <SeoPageLink
                        url={competitor.pricingUrl}
                        label={t("competitors.productPricing")}
                        quiet
                      />
                    ) : null}
                  </div>
                </div>
                <div className="flex shrink-0 items-center gap-2">
                  {trackedInSeo ? (
                    <Badge
                      variant="secondary"
                      className="gap-1 text-xs font-normal"
                    >
                      <Check className="size-3" aria-hidden />
                      {t("competitors.productTrackedInSeo")}
                    </Badge>
                  ) : competitor.websiteUrl && canEdit ? (
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      disabled={model.pending}
                      onClick={() => {
                        if (!competitor.websiteUrl) return;
                        void model.execute({
                          kind: "save_competitor",
                          body: {
                            url: competitor.websiteUrl,
                            confirmed: true,
                            ...(existingVersion !== null
                              ? { expectedVersion: existingVersion }
                              : {}),
                          },
                        });
                      }}
                    >
                      <Plus className="size-3.5" aria-hidden />
                      {t("competitors.productTrackInSeo")}
                    </Button>
                  ) : null}
                </div>
              </li>
            ),
          )}
        </ul>
      ) : (
        <div
          data-testid="seo-product-competitors-empty"
          className={cn(
            HOLDER_ITEM_CLASS,
            "flex flex-col items-start gap-3 px-4 py-3 text-sm sm:flex-row sm:items-center sm:justify-between",
          )}
        >
          <p className="text-muted-foreground min-w-0 text-sm sm:flex-1">
            {t("competitors.productEmpty")}
          </p>
          <Button asChild variant="outline" size="sm" className="shrink-0">
            <Link href={competitorsHref}>
              <span>{t("competitors.openProduct")}</span>
              <ArrowUpRight className="size-3.5" aria-hidden />
            </Link>
          </Button>
        </div>
      )}
    </SeoSection>
  );
}
