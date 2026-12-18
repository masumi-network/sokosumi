"use client";

import {
  ArrowUpRight,
  BookmarkPlus,
  Check,
  MessageSquare,
  Plus,
} from "lucide-react";
import Link from "next/link";
import { useFormatter, useTranslations } from "next-intl";
import { Fragment, useState } from "react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { HOLDER_ITEM_CLASS } from "@/components/ui/holder-surface";
import { addCompetitor } from "@/lib/actions/competitors/action";
import { cn } from "@/lib/utils";
import {
  buildProductCompetitorComparison,
  matchProductCompetitors,
} from "./seo-competitors-model";
import { SeoRankPill } from "./seo-rank-pill";
import {
  SEO_ROW_LIST_CLASS,
  SeoPageLink,
  SeoSection,
  SeoTooltip,
} from "./seo-shared";
import type { SeoWorkspaceModel } from "./use-seo-workspace";

const PRICE_MODEL_KEY = {
  free: "competitors.priceModelFree",
  freemium: "competitors.priceModelFreemium",
  subscription: "competitors.priceModelSubscription",
  "one-time": "competitors.priceModelOneTime",
} as const;

const MIN_SHARE_BAR_PERCENT = 2;

/**
 * Surfaces direct product competitors discovered by seo-bot and cross-linked with the linked
 * Project's Competitors list, showing verified pricing models, traffic/keyword scale, search market share,
 * Google rank, and one-click actions to track in SEO, save to Competitors, or compare with the SEO agent.
 */
export function SeoProductCompetitors({ model }: { model: SeoWorkspaceModel }) {
  const t = useTranslations("App.Seo");
  const format = useFormatter();
  const [savingId, setSavingId] = useState<string | null>(null);
  const [trackingId, setTrackingId] = useState<string | null>(null);
  const raw = model.data.productCompetitors ?? [];
  const projectId = model.data.projectId;
  const competitorsHref = projectId
    ? `/competitors?projectId=${encodeURIComponent(projectId)}`
    : "/competitors";
  const comparison = buildProductCompetitorComparison(model.data);
  const matched = matchProductCompetitors(
    raw,
    model.data.competitors,
    model.data.shareOfVoice,
  );
  const canEdit = model.data.availableActions.canEdit;
  const priceConflict = model.data.strategy?.business?.conflict ?? null;
  const canCompareWithAgent = Boolean(model.data.auditId) && matched.length > 0;
  const percent = (value: number) =>
    format.number(value, { style: "percent", maximumFractionDigits: 1 });
  const sitePriceModelKey =
    comparison?.sitePriceModel && comparison.sitePriceModel !== "unknown"
      ? PRICE_MODEL_KEY[comparison.sitePriceModel]
      : null;
  const siteShare = comparison?.rows.find((row) => row.isSite) ?? null;
  const shareById = new Map(
    (comparison?.rows ?? [])
      .filter((row) => !row.isSite)
      .map((row) => [row.key, row.trafficShare]),
  );
  // Biggest share first, so the bars read like the chart they replace. Unmeasured rivals keep their order at the end.
  const ordered = [...matched].sort(
    (a, b) =>
      (shareById.get(b.competitor.id) ?? -1) -
      (shareById.get(a.competitor.id) ?? -1),
  );
  const shareLabel = (share: number) => ({
    key: "share-of-visits",
    label: t("competitors.productVisitShare", { share: percent(share) }),
    tooltip: t("competitors.productMarketShareNote"),
  });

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
          <div className="flex flex-wrap items-center gap-1">
            {canCompareWithAgent ? (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="text-muted-foreground hover:text-foreground"
                onClick={() =>
                  model.openChat(t("competitors.productComparePrompt"))
                }
              >
                <MessageSquare className="size-3.5" aria-hidden />
                <span>{t("competitors.productCompareAction")}</span>
              </Button>
            ) : null}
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
          </div>
        ) : undefined
      }
    >
      {!siteShare && sitePriceModelKey ? (
        <p
          data-testid="seo-product-site-pricing"
          className={cn(
            HOLDER_ITEM_CLASS,
            "text-muted-foreground px-4 py-2.5 text-xs",
          )}
        >
          {t("competitors.productSitePricing", {
            model: t(sitePriceModelKey),
          })}
        </p>
      ) : null}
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
          {siteShare ? (
            <li
              data-testid="seo-product-site-row"
              className="space-y-2 px-4 py-3"
            >
              <div className="space-y-1">
                <span className="text-foreground text-sm font-medium">
                  {t("competitors.productYourSite")}
                </span>
                <SeoMetaDots
                  items={[
                    shareLabel(siteShare.trafficShare),
                    {
                      key: "visits",
                      label: t("competitors.productVisitsPerMonth", {
                        count: format.number(
                          Math.round(siteShare.estimatedMonthlyVisits),
                        ),
                      }),
                    },
                    ...(sitePriceModelKey
                      ? [
                          {
                            key: "pricing",
                            label: t("competitors.productSitePricing", {
                              model: t(sitePriceModelKey),
                            }),
                          },
                        ]
                      : []),
                  ]}
                />
              </div>
              <SeoShareBar share={siteShare.trafficShare} site />
            </li>
          ) : null}
          {ordered.map(
            ({
              competitor,
              host,
              trackedInSeo,
              existingVersion,
              bestRank,
              searchClickShare,
            }) => {
              const priceModelKey =
                competitor.priceModel && competitor.priceModel !== "unknown"
                  ? PRICE_MODEL_KEY[competitor.priceModel]
                  : null;
              const share = shareById.get(competitor.id);
              const metaItems: SeoMetaItem[] =
                share === undefined ? [] : [shareLabel(share)];
              if (
                competitor.estimatedMonthlyVisits !== null &&
                competitor.estimatedMonthlyVisits !== undefined
              ) {
                metaItems.push({
                  key: "visits",
                  label: t("competitors.productVisitsPerMonth", {
                    count: format.number(competitor.estimatedMonthlyVisits),
                  }),
                  tooltip: t("tooltips.productVisits"),
                });
              }
              if (
                competitor.keywordCount !== null &&
                competitor.keywordCount !== undefined
              ) {
                metaItems.push({
                  key: "keywords",
                  label: t("competitors.productKeywordCount", {
                    count: format.number(competitor.keywordCount),
                  }),
                });
              }
              if (searchClickShare !== null && searchClickShare > 0) {
                metaItems.push({
                  key: "share",
                  label: t("competitors.productClickShare", {
                    share: percent(searchClickShare),
                  }),
                  tooltip: t("tooltips.productClickShare"),
                });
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
                metaItems.length > 0;
              return (
                <li key={competitor.id} className="space-y-2 px-4 py-3">
                  <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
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
                          <SeoRankPill
                            position={bestRank}
                            label={t("competitors.bestPositionOf", {
                              rank: format.number(bestRank),
                            })}
                            tooltip={t("tooltips.rankProduct", {
                              position: format.number(bestRank),
                            })}
                          />
                        ) : null}
                        {priceModelKey ? (
                          <SeoTooltip
                            content={
                              competitor.priceQuote
                                ? t("tooltips.priceModelWithQuote", {
                                    model: t(priceModelKey),
                                    quote: competitor.priceQuote,
                                  })
                                : t("tooltips.priceModel", {
                                    model: t(priceModelKey),
                                  })
                            }
                          >
                            <Badge
                              data-slot="badge"
                              variant="outline"
                              className="text-xs font-normal"
                            >
                              {t(priceModelKey)}
                            </Badge>
                          </SeoTooltip>
                        ) : null}
                        {competitor.trackedCompetitorId ? (
                          <SeoTooltip content={t("tooltips.inCompetitors")}>
                            <Badge
                              data-slot="badge"
                              variant="secondary"
                              className="text-xs font-normal"
                            >
                              {t("competitors.productInCompetitors")}
                            </Badge>
                          </SeoTooltip>
                        ) : null}
                        {competitor.auditStatus === "not_product" ? (
                          <SeoTooltip content={t("tooltips.notDirectRival")}>
                            <Badge
                              data-slot="badge"
                              variant="outline"
                              className="text-muted-foreground text-xs font-normal"
                            >
                              {t("competitors.productNotDirectRival")}
                            </Badge>
                          </SeoTooltip>
                        ) : competitor.auditStatus === "unchecked" ? (
                          <SeoTooltip content={t("tooltips.notYetAudited")}>
                            <Badge
                              data-slot="badge"
                              variant="outline"
                              className="text-muted-foreground text-xs font-normal"
                            >
                              {t("competitors.productNotYetAudited")}
                            </Badge>
                          </SeoTooltip>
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
                          <SeoMetaDots items={metaItems} />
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
                          loading={savingId === competitor.id}
                          disabled={
                            savingId !== null && savingId !== competitor.id
                          }
                          onClick={() => {
                            void saveToProjectCompetitors(competitor);
                          }}
                        >
                          <BookmarkPlus className="size-3.5" aria-hidden />
                          {t("competitors.productSaveToCompetitors")}
                        </Button>
                      ) : null}
                      {trackedInSeo ? (
                        <SeoTooltip content={t("tooltips.trackedInSeo")}>
                          <Badge
                            data-slot="badge"
                            variant="secondary"
                            className="gap-1 text-xs font-normal"
                          >
                            <Check className="size-3" aria-hidden />
                            {t("competitors.productTrackedInSeo")}
                          </Badge>
                        </SeoTooltip>
                      ) : competitor.websiteUrl &&
                        canEdit &&
                        competitor.auditStatus !== "not_product" ? (
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          loading={trackingId === competitor.id}
                          disabled={
                            (model.pending || trackingId !== null) &&
                            trackingId !== competitor.id
                          }
                          onClick={() => {
                            if (!competitor.websiteUrl) return;
                            const url = competitor.websiteUrl;
                            setTrackingId(competitor.id);
                            void Promise.resolve(
                              model.execute({
                                kind: "save_competitor",
                                body: {
                                  url,
                                  confirmed: true,
                                  ...(existingVersion !== null
                                    ? { expectedVersion: existingVersion }
                                    : {}),
                                },
                              }),
                            ).finally(() => setTrackingId(null));
                          }}
                        >
                          <Plus className="size-3.5" aria-hidden />
                          {t("competitors.productTrackInSeo")}
                        </Button>
                      ) : null}
                    </div>
                  </div>
                  {share === undefined ? null : <SeoShareBar share={share} />}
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

type SeoMetaItem = { key: string; label: string; tooltip?: string };

function SeoMetaDots({ items }: { items: readonly SeoMetaItem[] }) {
  if (!items.length) return null;
  return (
    <span className="text-muted-foreground inline-flex flex-wrap items-center gap-x-1.5 text-xs tabular-nums">
      {items.map((item, index) => (
        <Fragment key={item.key}>
          {index > 0 ? (
            <span aria-hidden className="select-none">
              ·
            </span>
          ) : null}
          <SeoTooltip content={item.tooltip}>
            <span className={item.tooltip ? "cursor-default" : undefined}>
              {item.label}
            </span>
          </SeoTooltip>
        </Fragment>
      ))}
    </span>
  );
}

function SeoShareBar({ share, site }: { share: number; site?: boolean }) {
  return (
    <span aria-hidden className="bg-quaternary block h-1 rounded-full">
      <span
        className={cn(
          "block h-1 rounded-full",
          site ? "bg-foreground" : "bg-chart-5",
        )}
        style={{
          width: `${share > 0 ? Math.max(MIN_SHARE_BAR_PERCENT, share * 100) : 0}%`,
        }}
      />
    </span>
  );
}
