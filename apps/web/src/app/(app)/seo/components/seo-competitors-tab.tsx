"use client";

import { useTranslations } from "next-intl";
import { useState } from "react";
import {
  SEGMENTED_CONTROL_CLASS_NAME,
  SEGMENTED_CONTROL_ITEM_CLASS_NAME,
} from "@/components/ui/segmented-control-classes";
import { cn } from "@/lib/utils";
import { SeoCompetitors } from "./seo-competitors";
import { competitorSites } from "./seo-competitors-model";
import { SeoMarkets } from "./seo-markets";
import { SeoProductCompetitors } from "./seo-product-competitors";
import { SeoShareOfVoice } from "./seo-share-of-voice";
import { type SeoCompetitorSection, seoSectionClass } from "./seo-shared";
import type { SeoWorkspaceModel } from "./use-seo-workspace";

function productCompetitorHosts(model: SeoWorkspaceModel) {
  return new Set(
    (model.data.productCompetitors ?? []).flatMap((item) => {
      if (
        item.auditStatus === "not_product" ||
        (item.auditStatus !== "product" && !item.trackedCompetitorId)
      ) {
        return [];
      }
      const host =
        item.host ??
        (item.websiteUrl
          ? (() => {
              try {
                return new URL(item.websiteUrl).hostname;
              } catch {
                return null;
              }
            })()
          : null);
      return host ? [host.toLowerCase().replace(/^www\./, "")] : [];
    }),
  );
}

/**
 * The Competitors tab: direct product rivals (with share of voice and market evidence)
 * alongside SERP keyword-result sites under a 2-option segmented switch.
 */
export function SeoCompetitorsTab({ model }: { model: SeoWorkspaceModel }) {
  const t = useTranslations("App.Seo");
  const competitorTotal = competitorSites(
    model.data.competitors.filter((row) => row.role !== "page"),
  ).sites.length;
  const productCompetitorCount = (model.data.productCompetitors ?? []).filter(
    (item) => item.auditStatus !== "not_product",
  ).length;
  const hasProductData =
    productCompetitorCount > 0 ||
    (model.data.productCompetitors?.length ?? 0) > 0 ||
    Boolean(model.data.shareOfVoice);

  const linked = model.filters.competitors;
  const setSection = (id: SeoCompetitorSection) =>
    void model.setFilters({ tab: "competitors", competitors: id });
  const [opening] = useState<SeoCompetitorSection>(() =>
    hasProductData ? "product" : "serp",
  );
  const section = linked ?? opening;
  const sections: {
    id: SeoCompetitorSection;
    label: string;
    count: number;
  }[] = [
    {
      id: "product",
      label: t("competitors.productTab"),
      count: productCompetitorCount,
    },
    {
      id: "serp",
      label: t("competitors.serpTab"),
      count: competitorTotal,
    },
  ];

  return (
    <div className="stagger min-w-0 space-y-6 pb-20">
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
        <fieldset
          className={cn(
            SEGMENTED_CONTROL_CLASS_NAME,
            "min-w-0 overflow-x-auto max-sm:flex max-sm:w-full",
          )}
        >
          <legend className="sr-only">{t("tabs.competitors")}</legend>
          {sections.map(({ id, label, count }) => (
            <button
              key={id}
              type="button"
              aria-pressed={section === id}
              data-state={section === id ? "on" : "off"}
              className={cn(
                SEGMENTED_CONTROL_ITEM_CLASS_NAME,
                "max-sm:h-10 max-sm:gap-1 max-sm:px-2 sm:flex-none sm:px-4",
              )}
              onClick={() => setSection(id)}
            >
              <span>{label}</span>
              {count > 0 ? (
                <span
                  aria-hidden
                  className="text-muted-foreground text-xs tabular-nums"
                >
                  {count}
                </span>
              ) : null}
            </button>
          ))}
        </fieldset>
      </div>

      {section === "product" && (
        <div className="space-y-6">
          <SeoProductCompetitors model={model} />
          <SeoShareOfVoice
            shareOfVoice={model.data.shareOfVoice}
            productHosts={productCompetitorHosts(model)}
          />
          <SeoMarkets data={model.data} pageId={model.filters.pageId} />
        </div>
      )}

      {/* Keep Ranking sites mounted while switching sub-tabs so filter and search state persist. */}
      <div className={cn("space-y-6", seoSectionClass(section === "serp"))}>
        <SeoCompetitors model={model} />
      </div>
    </div>
  );
}
