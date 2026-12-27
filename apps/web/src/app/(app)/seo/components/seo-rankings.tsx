"use client";

import { useTranslations } from "next-intl";
import { parseAsStringLiteral, useQueryState } from "nuqs";
import { useState } from "react";
import { flushSync } from "react-dom";
import {
  SEGMENTED_CONTROL_CLASS_NAME,
  SEGMENTED_CONTROL_ITEM_CLASS_NAME,
} from "@/components/ui/segmented-control-classes";
import { cn } from "@/lib/utils";
import { SeoKeywordMap } from "./seo-keyword-map";
import { seoOpenArticleIdeas } from "./seo-keyword-reach";
import { workspaceKeywordGroups } from "./seo-keyword-rows-model";
import {
  activeSeasonalStatusByKeyword,
  assessKeywordIdeas,
  defaultIdeaFilter,
  ideaFilterCounts,
  offeredIdeaFilters,
  SEO_IDEA_FILTERS,
  type SeoIdeaFilter,
  seoIdeaMovesSummary,
} from "./seo-keyword-shortlist";
import { SeoKeywords } from "./seo-keywords";
import {
  seasonalIdeaTiming,
  useSeasonalClock,
} from "./seo-seasonal-ideas-model";
import type { SeoKeywordSection } from "./seo-shared";
import type { SeoWorkspaceModel } from "./use-seo-workspace";

/**
 * The Keywords tab. Tracked keywords and keyword ideas share a 2-option segmented switch with live counts.
 * Tracked leads straight into the tracking table (no duplicate scatter chart), and Ideas pairs the opportunity
 * map with the ideas list.
 */
export function SeoRankings({ model }: { model: SeoWorkspaceModel }) {
  const t = useTranslations("App.Seo");
  const groups = workspaceKeywordGroups(model.data);
  const filtered = workspaceKeywordGroups(model.data, model.filteredKeywords);
  const seasonalNow = useSeasonalClock(
    Boolean(model.data.seasonalIdeas?.length),
  );
  const activeSeasonalCount = (model.data.seasonalIdeas ?? []).filter(
    (item) => !seasonalIdeaTiming(item, seasonalNow).passed,
  ).length;
  const ideasTotal = groups.ideas.length + activeSeasonalCount;

  const linked = model.filters.keywords;
  const setSection = (id: SeoKeywordSection) =>
    void model.setFilters({ tab: "keywords", keywords: id });
  const [opening] = useState<SeoKeywordSection>(() =>
    ideasTotal && !groups.checked.length ? "ideas" : "tracked",
  );
  const chosen = linked ?? opening;
  const sections: {
    id: SeoKeywordSection;
    label: string;
    count: number;
  }[] = [
    {
      id: "tracked",
      label: t("keywords.trackedTab"),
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
  ];
  const section = sections.some(({ id }) => id === chosen) ? chosen : "tracked";

  // Lifted Ideas bucket filter so Opportunity map and Ideas table stay in sync (defaulting to Recommended when split).
  const [ideaFilterParam, setIdeaFilterParam] = useQueryState(
    "ideasFilter",
    parseAsStringLiteral(SEO_IDEA_FILTERS).withOptions({ history: "push" }),
  );
  const seasonalKeywords = new Set(
    activeSeasonalStatusByKeyword(model.data.seasonalIdeas, seasonalNow).keys(),
  );
  const filteredIdeaAssessments = assessKeywordIdeas(
    filtered.ideas,
    seasonalKeywords,
  );
  const filteredIdeaCounts = ideaFilterCounts(
    filtered.ideas,
    filteredIdeaAssessments,
    seoIdeaMovesSummary(filtered.ideas, model.data.seasonalIdeas, seasonalNow)
      .actionLeadIds,
  );
  const offeredIdeas = offeredIdeaFilters(filteredIdeaCounts);
  const activeIdeaFilter: SeoIdeaFilter =
    ideaFilterParam && offeredIdeas.includes(ideaFilterParam)
      ? ideaFilterParam
      : defaultIdeaFilter(filteredIdeaCounts);

  return (
    <div className="stagger min-w-0 space-y-5 pb-20">
      {(sections.length > 1 || groups.checked.length > 0) && (
        <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
          <fieldset
            className={cn(
              SEGMENTED_CONTROL_CLASS_NAME,
              "min-w-0 overflow-x-auto max-sm:flex max-sm:w-full",
            )}
          >
            <legend className="sr-only">{t("tabs.keywords")}</legend>
            {sections.map(({ id, label, count }) => (
              <button
                key={id}
                type="button"
                aria-pressed={section === id}
                data-state={section === id ? "on" : "off"}
                className={cn(
                  SEGMENTED_CONTROL_ITEM_CLASS_NAME,
                  "max-sm:h-auto max-sm:min-h-10 max-sm:gap-1 max-sm:px-2 max-sm:whitespace-normal sm:flex-none sm:px-4",
                )}
                onClick={() => setSection(id)}
              >
                <span className="min-w-0 wrap-anywhere">{label}</span>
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
      )}

      {section === "ideas" && activeSeasonalCount > 0 ? (
        <p className="text-muted-foreground text-xs">
          {t("keywords.ideas.totalBreakdown", {
            keywords: groups.ideas.length,
            seasonal: activeSeasonalCount,
          })}
        </p>
      ) : null}
      {/* Ideas subtab passes all filtered ideas so the Opportunity map can compare recommended vs. all ideas. */}
      {section === "ideas" && filtered.ideas.length > 0 && (
        <SeoKeywordMap
          key="ideas"
          model={model}
          groups={{ checked: [], ideas: filtered.ideas }}
        />
      )}

      <SeoKeywords
        model={model}
        section={section === "ideas" ? "ideas" : "keywords"}
        ideaFilter={activeIdeaFilter}
        onIdeaFilterChange={(next) => void setIdeaFilterParam(next)}
        onArticleIdeas={() => {
          flushSync(() => setSection("tracked"));
          seoOpenArticleIdeas();
        }}
      />
    </div>
  );
}
