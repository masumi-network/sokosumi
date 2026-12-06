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
import { SeoCompetitors } from "./seo-competitors";
import { SeoKeywordMap } from "./seo-keyword-map";
import { seoOpenArticleIdeas } from "./seo-keyword-reach";
import { workspaceKeywordGroups } from "./seo-keyword-rows-model";
import { SeoKeywords } from "./seo-keywords";
import { SeoMarkets } from "./seo-markets";
import { SeoQueryFilter } from "./seo-query-filter";
import { SeoShareOfVoice } from "./seo-share-of-voice";
import {
  SEO_RANKINGS_SECTIONS,
  type SeoRankingsSection,
  seoSectionClass,
} from "./seo-shared";
import type { SeoWorkspaceModel } from "./use-seo-workspace";

/**
 * The Rankings tab. Keywords, ideas and competitors one under the other are
 * three screens of rows, so a switch shows one list at a time.
 */
export function SeoRankings({ model }: { model: SeoWorkspaceModel }) {
  const t = useTranslations("App.Seo");
  const groups = workspaceKeywordGroups(model.data);
  const filtered = workspaceKeywordGroups(model.data, model.filteredKeywords);
  const ideas = groups.ideas.length + (model.data.seasonalIdeas?.length ?? 0);
  // The section lives in the URL, so a shared link to sorted ideas opens on the ideas.
  const [linked, setSection] = useQueryState(
    "rankings",
    parseAsStringLiteral(SEO_RANKINGS_SECTIONS).withOptions({
      history: "push",
    }),
  );
  // Without a link, a list of ideas and no checked keyword opens on the ideas: the Keywords list is empty. The
  // choice is made once, so tracking the first idea does not move the reader to Keywords.
  const [opening] = useState<SeoRankingsSection>(() =>
    ideas && !groups.checked.length ? "ideas" : "keywords",
  );
  const chosen = linked ?? opening;
  const sections: { id: SeoRankingsSection; label: string }[] = [
    { id: "keywords", label: t("keywords.title") },
    ...(ideas
      ? [{ id: "ideas" as const, label: t("keywords.ideas.short") }]
      : []),
    { id: "competitors", label: t("competitors.title") },
  ];
  // The last idea can leave the list while it shows: then the keywords show, not an empty tab.
  const section = sections.some(({ id }) => id === chosen)
    ? chosen
    : "keywords";
  return (
    <div className="stagger min-w-0 space-y-6">
      {/* The switch and the filter of its list share one line; on a phone the filter is the line under it. */}
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        {/* One control with three parts: three framed buttons read as three things. The look is the app's
            segmented control; the parts stay buttons with a pressed state, so a hidden list is not a hidden panel. */}
        <fieldset
          className={cn(
            SEGMENTED_CONTROL_CLASS_NAME,
            "max-sm:flex max-sm:w-full",
          )}
        >
          <legend className="sr-only">{t("tabs.rankings")}</legend>
          {sections.map(({ id, label }) => (
            <button
              key={id}
              type="button"
              aria-pressed={section === id}
              data-state={section === id ? "on" : "off"}
              // 40 px for a finger on a phone, as the other controls of the tab.
              className={cn(
                SEGMENTED_CONTROL_ITEM_CLASS_NAME,
                "max-sm:h-10 sm:flex-none sm:px-4",
              )}
              onClick={() => setSection(id)}
            >
              {label}
            </button>
          ))}
        </fieldset>
        {/* One filter for keywords and ideas: the lists show a keyword once, so it counts keywords, not device rows. */}
        <div
          className={cn(
            "w-full empty:hidden sm:ms-auto sm:w-72",
            seoSectionClass(section !== "competitors"),
          )}
        >
          <SeoQueryFilter
            model={model}
            // The list in view decides: 16 keywords need no filter box, 71 ideas do.
            rows={section === "ideas" ? ideas : groups.checked.length}
          />
        </div>
      </div>
      {/* Over the list, the map of the list in view: which keywords are worth the work, at one look (owner,
          after pass 59). The competitors list has no use for the map. */}
      {section === "ideas" && (
        <SeoKeywordMap
          key="ideas"
          model={model}
          groups={{ checked: [], ideas: filtered.ideas }}
        />
      )}
      {section === "keywords" && (
        <SeoKeywordMap
          key="keywords"
          model={model}
          groups={{ checked: filtered.checked, ideas: [] }}
        />
      )}
      <SeoKeywords
        model={model}
        section={section}
        // The article ideas sit under the Keywords list: it shows first, so the fold can take the focus.
        onArticleIdeas={() => {
          flushSync(() => setSection("keywords"));
          seoOpenArticleIdeas();
        }}
      />
      <div
        className={cn("space-y-6", seoSectionClass(section === "competitors"))}
      >
        <SeoCompetitors model={model} />
        {/* The site against its confirmed competitors over the tracked keywords: no use on the list of ideas. */}
        {section === "competitors" && (
          <SeoShareOfVoice shareOfVoice={model.data.shareOfVoice} />
        )}
      </div>
      {section === "competitors" && (
        <SeoMarkets data={model.data} pageId={model.filters.pageId} />
      )}
    </div>
  );
}
