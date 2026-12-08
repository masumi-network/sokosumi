"use client";

import { useTranslations } from "next-intl";
import { parseAsStringLiteral, useQueryState } from "nuqs";
import { useState } from "react";
import { flushSync } from "react-dom";
import { PageSearchActions } from "@/components/page-search-actions";
import {
  SEGMENTED_CONTROL_CLASS_NAME,
  SEGMENTED_CONTROL_ITEM_CLASS_NAME,
} from "@/components/ui/segmented-control-classes";
import { cn } from "@/lib/utils";
import { SeoCompetitors } from "./seo-competitors";
import { competitorSites } from "./seo-competitors-model";
import { SeoKeywordMap } from "./seo-keyword-map";
import { seoOpenArticleIdeas } from "./seo-keyword-reach";
import { workspaceKeywordGroups } from "./seo-keyword-rows-model";
import {
  assessKeywordIdeas,
  defaultIdeaFilter,
  filterIdeasByBucket,
  ideaFilterCounts,
  offeredIdeaFilters,
  SEO_IDEA_FILTERS,
  type SeoIdeaFilter,
} from "./seo-keyword-shortlist";
import { SeoKeywords } from "./seo-keywords";
import { SeoMarkets } from "./seo-markets";
import { SeoProductCompetitors } from "./seo-product-competitors";
import { SeoQueryFilter } from "./seo-query-filter";
import { SeoShareOfVoice } from "./seo-share-of-voice";
import { type SeoRankingsSection, seoSectionClass } from "./seo-shared";
import type { SeoWorkspaceModel } from "./use-seo-workspace";

/**
 * The Rankings tab. Keywords, ideas and competitors share one segmented switch with live counts and
 * one unified search filter. Under Variant A, Keywords leads straight into the tracking table (no duplicate
 * scatter chart), Ideas pairs the filtered opportunity map with the ideas list, and Competitors leads with
 * Share of voice before the competitor table.
 */
export function SeoRankings({ model }: { model: SeoWorkspaceModel }) {
  const t = useTranslations("App.Seo");
  const groups = workspaceKeywordGroups(model.data);
  const filtered = workspaceKeywordGroups(model.data, model.filteredKeywords);
  const ideasTotal =
    groups.ideas.length + (model.data.seasonalIdeas?.length ?? 0);
  const competitorTotal = competitorSites(
    model.data.competitors.filter((row) => row.role !== "page"),
  ).sites.length;
  const productCompetitorCount = (model.data.productCompetitors ?? []).filter(
    (item) => item.auditStatus !== "not_product",
  ).length;

  const linked = model.filters.rankings;
  const setSection = (id: SeoRankingsSection) =>
    void model.setFilters({ tab: "rankings", rankings: id });
  const [opening] = useState<SeoRankingsSection>(() =>
    ideasTotal && !groups.checked.length ? "ideas" : "keywords",
  );
  const chosen = linked ?? opening;
  const sections: {
    id: SeoRankingsSection;
    label: string;
    count: number;
  }[] = [
    {
      id: "keywords",
      label: t("keywords.title"),
      count: groups.checked.length,
    },
    ...(ideasTotal
      ? [
          {
            id: "ideas" as const,
            label: t("keywords.ideas.short"),
            count: ideasTotal,
          },
        ]
      : []),
    {
      id: "competitors",
      label: t("competitors.title"),
      count: productCompetitorCount,
    },
    {
      id: "serp",
      label: t("competitors.serpTab"),
      count: competitorTotal,
    },
  ];
  const section = sections.some(({ id }) => id === chosen)
    ? chosen
    : "keywords";

  // Lifted Ideas bucket filter so Opportunity map and Ideas table stay in sync (defaulting to Recommended when split).
  const [ideaFilterParam, setIdeaFilterParam] = useQueryState(
    "ideasFilter",
    parseAsStringLiteral(SEO_IDEA_FILTERS).withOptions({ history: "push" }),
  );
  const filteredIdeaAssessments = assessKeywordIdeas(filtered.ideas);
  const filteredIdeaCounts = ideaFilterCounts(
    filtered.ideas,
    filteredIdeaAssessments,
  );
  const offeredIdeas = offeredIdeaFilters(filteredIdeaCounts);
  const activeIdeaFilter: SeoIdeaFilter =
    ideaFilterParam && offeredIdeas.includes(ideaFilterParam)
      ? ideaFilterParam
      : defaultIdeaFilter(filteredIdeaCounts);
  const mapIdeas = filterIdeasByBucket(
    filtered.ideas,
    filteredIdeaAssessments,
    activeIdeaFilter,
  );

  const filterRows =
    section === "serp"
      ? competitorTotal
      : section === "ideas"
        ? ideasTotal
        : section === "keywords"
          ? groups.checked.length
          : 0;

  return (
    <div className="stagger min-w-0 space-y-6 pb-20">
      <div className="@container/page-toolbar flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
        <fieldset
          className={cn(
            SEGMENTED_CONTROL_CLASS_NAME,
            "min-w-0 overflow-x-auto max-sm:flex max-sm:w-full",
          )}
        >
          <legend className="sr-only">{t("tabs.rankings")}</legend>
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
        <PageSearchActions className="sm:w-auto">
          <SeoQueryFilter
            model={model}
            rows={filterRows}
            mode={section}
            inToolbar
          />
        </PageSearchActions>
      </div>

      {/* Ideas subtab leads with the filtered Opportunity map (defaulting to Recommended so it stays legible). */}
      {section === "ideas" && mapIdeas.length > 0 && (
        <SeoKeywordMap
          key={`ideas:${activeIdeaFilter}`}
          model={model}
          groups={{ checked: [], ideas: mapIdeas }}
          hideTable
        />
      )}

      <SeoKeywords
        model={model}
        // Keep keyword search results out of SERP sites as well as Competitors.
        section={section === "serp" ? "competitors" : section}
        ideaFilter={activeIdeaFilter}
        onIdeaFilterChange={(next) => void setIdeaFilterParam(next)}
        onArticleIdeas={() => {
          flushSync(() => setSection("keywords"));
          seoOpenArticleIdeas();
        }}
      />

      {section === "competitors" && (
        <div className="space-y-6">
          <SeoProductCompetitors model={model} />
          <SeoShareOfVoice
            shareOfVoice={model.data.shareOfVoice}
            productHosts={
              new Set(
                (model.data.productCompetitors ?? []).flatMap((item) => {
                  if (
                    item.auditStatus === "not_product" ||
                    (item.auditStatus !== "product" &&
                      !item.trackedCompetitorId)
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
              )
            }
          />
        </div>
      )}
      <div className={cn("space-y-6", seoSectionClass(section === "serp"))}>
        <SeoCompetitors model={model} hideInlineSearch />
      </div>
      {section === "competitors" && (
        <SeoMarkets data={model.data} pageId={model.filters.pageId} />
      )}
    </div>
  );
}
