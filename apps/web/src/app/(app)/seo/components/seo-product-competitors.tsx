"use client";

import { ArrowUpRight, BookmarkPlus, Check, Plus } from "lucide-react";
import Link from "next/link";
import { useFormatter, useTranslations } from "next-intl";
import { useState } from "react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { HOLDER_ITEM_CLASS } from "@/components/ui/holder-surface";
import { addCompetitor } from "@/lib/actions/competitors/action";
import { cn } from "@/lib/utils";
import { matchProductCompetitors } from "./seo-competitors-model";
import { SeoRankPill } from "./seo-rank-pill";
import { SEO_ROW_LIST_CLASS, SeoPageLink, SeoSection } from "./seo-shared";
import type { SeoWorkspaceModel } from "./use-seo-workspace";

const PRICE_MODEL_KEY = {
  free: "competitors.priceModelFree",
  freemium: "competitors.priceModelFreemium",
  subscription: "competitors.priceModelSubscription",
  "one-time": "competitors.priceModelOneTime",
} as const;

/**
 * Surfaces direct product competitors discovered by seo-bot and cross-linked with the linked
 * Project's Competitors list, showing verified pricing models, traffic/keyword scale, Google rank,
 * and one-click actions to track in SEO or save to the project's Competitors list.
 */
export function SeoProductCompetitors({ model }: { model: SeoWorkspaceModel }) {
  const t = useTranslations("App.Seo");
  const format = useFormatter();
  const [savingId, setSavingId] = useState<string | null>(null);
  const raw = model.data.productCompetitors ?? [];
  const projectId = model.data.projectId;
  const competitorsHref = projectId
    ? `/competitors?projectId=${encodeURIComponent(projectId)}`
    : "/competitors";
  const matched = matchProductCompetitors(raw, model.data.competitors);
  const canEdit = model.data.availableActions.canEdit;
  const priceConflict = model.data.strategy?.business?.conflict ?? null;

  async function saveToProjectCompetitors(competitor: (typeof raw)[number]) {
    if (!projectId || savingId) return;
    setSavingId(competitor.id);
    try {
      const result = await addCompetitor({
        projectId,
        name: competitor.name.slice(0, 80),
        websiteUrl: competitor.websiteUrl,
        pricingUrl: competitor.pricingUrl,
      });
      if (!result.ok) {
        toast.error(result.error.message || t("competitors.productSaveError"));
        return;
      }
      toast.success(
        t("competitors.productSavedToast", { name: competitor.name }),
      );
      await model.refresh();
    } finally {
      setSavingId(null);
    }
  }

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
      {priceConflict ? (
        <p
          data-testid="seo-product-price-conflict"
          className={cn(
            HOLDER_ITEM_CLASS,
            "text-muted-foreground px-4 py-2.5 text-xs leading-relaxed",
          )}
        >
          {priceConflict}
        </p>
      ) : null}
      {matched.length > 0 ? (
        <ul
          data-testid="seo-product-competitors-list"
          className={SEO_ROW_LIST_CLASS}
        >
          {matched.map(
            ({ competitor, host, trackedInSeo, existingVersion, bestRank }) => {
              const priceModelKey =
                competitor.priceModel && competitor.priceModel !== "unknown"
                  ? PRICE_MODEL_KEY[competitor.priceModel]
                  : null;
              const metaParts: string[] = [];
              if (
                competitor.estimatedMonthlyVisits !== null &&
                competitor.estimatedMonthlyVisits !== undefined
              ) {
                metaParts.push(
                  t("competitors.productVisitsPerMonth", {
                    count: format.number(competitor.estimatedMonthlyVisits),
                  }),
                );
              }
              if (
                competitor.keywordCount !== null &&
                competitor.keywordCount !== undefined
              ) {
                metaParts.push(
                  t("competitors.productKeywordCount", {
                    count: format.number(competitor.keywordCount),
                  }),
                );
              }
              const canSaveToProject =
                Boolean(projectId) &&
                canEdit &&
                !competitor.trackedCompetitorId &&
                competitor.auditStatus === "product";
              const nameMatchesHost =
                Boolean(host) &&
                competitor.name.trim().toLowerCase() === host?.toLowerCase();
              const showWebsiteSublink =
                Boolean(competitor.websiteUrl) && !nameMatchesHost;
              const showMetaRow =
                showWebsiteSublink ||
                !competitor.websiteUrl ||
                Boolean(competitor.pricingUrl) ||
                metaParts.length > 0;
              return (
                <li
                  key={competitor.id}
                  className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 px-4 py-3"
                >
                  <div className="min-w-0 space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      {nameMatchesHost && competitor.websiteUrl ? (
                        <span className="text-foreground font-medium">
                          <SeoPageLink
                            url={competitor.websiteUrl}
                            label={competitor.name}
                          />
                        </span>
                      ) : (
                        <span className="text-foreground text-sm font-medium">
                          {competitor.name}
                        </span>
                      )}
                      {bestRank !== null ? (
                        <SeoRankPill position={bestRank} />
                      ) : null}
                      {priceModelKey ? (
                        <Badge
                          variant="outline"
                          className="text-xs font-normal"
                        >
                          {t(priceModelKey)}
                        </Badge>
                      ) : null}
                      {competitor.trackedCompetitorId ? (
                        <Badge
                          variant="secondary"
                          className="text-xs font-normal"
                        >
                          {t("competitors.productInCompetitors")}
                        </Badge>
                      ) : null}
                      {competitor.auditStatus === "not_product" ? (
                        <Badge
                          variant="outline"
                          className="text-muted-foreground text-xs font-normal"
                        >
                          {t("competitors.productNotDirectRival")}
                        </Badge>
                      ) : competitor.auditStatus === "unchecked" ? (
                        <Badge
                          variant="outline"
                          className="text-muted-foreground text-xs font-normal"
                        >
                          {t("competitors.productNotYetAudited")}
                        </Badge>
                      ) : null}
                    </div>
                    {showMetaRow ? (
                      <div className="text-muted-foreground flex flex-wrap items-center gap-x-3 gap-y-0.5 text-xs">
                        {showWebsiteSublink && competitor.websiteUrl ? (
                          <SeoPageLink
                            url={competitor.websiteUrl}
                            label={host ?? competitor.websiteUrl}
                            quiet
                          />
                        ) : !competitor.websiteUrl ? (
                          <span>{t("competitors.productNoWebsite")}</span>
                        ) : null}
                        {competitor.pricingUrl ? (
                          <SeoPageLink
                            url={competitor.pricingUrl}
                            label={t("competitors.productPricing")}
                            quiet
                          />
                        ) : null}
                        {metaParts.length > 0 ? (
                          <span className="tabular-nums">
                            {metaParts.join(" · ")}
                          </span>
                        ) : null}
                      </div>
                    ) : null}
                    {competitor.priceQuote ? (
                      <p className="text-muted-foreground line-clamp-1 text-xs">
                        {competitor.priceQuote}
                      </p>
                    ) : null}
                  </div>
                  <div className="flex shrink-0 flex-wrap items-center gap-2">
                    {canSaveToProject ? (
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        disabled={savingId !== null}
                        onClick={() => {
                          void saveToProjectCompetitors(competitor);
                        }}
                      >
                        <BookmarkPlus className="size-3.5" aria-hidden />
                        {t("competitors.productSaveToCompetitors")}
                      </Button>
                    ) : null}
                    {trackedInSeo ? (
                      <Badge
                        variant="secondary"
                        className="gap-1 text-xs font-normal"
                      >
                        <Check className="size-3" aria-hidden />
                        {t("competitors.productTrackedInSeo")}
                      </Badge>
                    ) : competitor.websiteUrl &&
                      canEdit &&
                      competitor.auditStatus !== "not_product" ? (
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
              );
            },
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
