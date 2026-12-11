"use client";

import { Bot, PencilLine } from "lucide-react";
import { useTranslations } from "next-intl";
import { useOptionalNewTaskWizard } from "@/app/components/new-task-wizard-provider";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { HOLDER_ITEM_CLASS } from "@/components/ui/holder-surface";
import { SEO_RESULT_LOCALE, seoResultFormat } from "@/i18n/seo-result-messages";
import { useSeoResultTranslations } from "@/i18n/use-seo-result-translations";
import { cn } from "@/lib/utils";
import { contentPlanningIdeas } from "./seo-content-planning-model";
import { seoKeywordBriefSite } from "./seo-keyword-map-model";
import {
  type SeoKeywordGroup,
  seoDifficultyBand,
} from "./seo-keyword-rows-model";
import { SeoFoldSummary, SeoPageText, seoMarketName } from "./seo-shared";
import { SeoTooltip } from "./seo-tooltip";
import type { SeoWorkspaceModel } from "./use-seo-workspace";

type ContentPlan = ReturnType<typeof contentPlanningIdeas>[number];

export function SeoContentPlanning({
  groups,
  model,
}: {
  groups: SeoKeywordGroup[];
  model: SeoWorkspaceModel;
}) {
  const ui = useTranslations("App.Seo");
  const result = useSeoResultTranslations("App.Seo");
  const wizard = useOptionalNewTaskWizard();
  const plans = contentPlanningIdeas(groups);
  if (!plans.length) return null;

  const [lead, ...rest] = plans;

  const renderPlan = ({ idea, gap, related }: ContentPlan, compact = false) => {
    const band = seoDifficultyBand(idea.difficulty);
    const facts = {
      measured: idea.volume !== null && band ? "yes" : "no",
      keyword: idea.keyword,
      volume: idea.volume ?? "",
      market: seoMarketName(
        SEO_RESULT_LOCALE,
        idea.countryCode,
        idea.languageCode,
      ),
      difficulty: band
        ? result(`keywords.difficulty.${band}`).toLocaleLowerCase(
            SEO_RESULT_LOCALE,
          )
        : "",
      value: idea.difficulty === null ? "" : Math.round(idea.difficulty),
      site: seoKeywordBriefSite(idea.pageUrl, model.data),
      feature: idea.feature ?? "none",
    };

    return (
      <div
        key={idea.id}
        lang="en"
        className={cn(
          "min-w-0 space-y-2.5 text-sm [overflow-wrap:anywhere]",
          compact ? "pt-3" : cn(HOLDER_ITEM_CLASS, "p-4"),
        )}
      >
        <div className="flex flex-wrap items-center gap-2">
          {!compact ? (
            <span className="text-muted-foreground text-xs font-medium">
              {ui("keywords.planning.heading")}
            </span>
          ) : null}
          <SeoTooltip
            content={ui(
              gap ? "tooltips.contentGap" : "tooltips.contentRelated",
            )}
          >
            <Badge
              data-slot="badge"
              variant={gap ? "secondary" : "outline"}
              className="cursor-default text-xs"
            >
              {ui(
                gap
                  ? "keywords.planning.badge.gap"
                  : "keywords.planning.badge.idea",
              )}
            </Badge>
          </SeoTooltip>
          <span className="text-muted-foreground text-xs tabular-nums">
            {result("keywords.planning.basis", {
              volume: idea.volume!,
              market: seoMarketName(
                SEO_RESULT_LOCALE,
                idea.countryCode,
                idea.languageCode,
              ),
            })}
          </span>
        </div>

        <div className="space-y-1">
          <p className="font-medium">
            {idea.editorial?.angle?.nextStep ??
              result(gap ? "keywords.planning.gap" : "keywords.planning.idea", {
                keyword: idea.keyword,
                feature: idea.feature!,
              })}
          </p>
          <div className="text-muted-foreground flex flex-wrap items-baseline gap-x-2 gap-y-0.5 text-xs">
            {idea.editorial?.angle ? (
              <bdi
                lang={idea.languageCode}
                className="text-foreground font-medium"
              >
                {idea.keyword}
              </bdi>
            ) : null}
            {idea.pageUrl ? (
              <SeoPageText url={idea.pageUrl} workspace={model.data} />
            ) : null}
          </div>
          {related.length > 0 ? (
            <p className="text-muted-foreground text-xs">
              {result("keywords.planning.related", {
                queries: seoResultFormat.list(related),
              })}
            </p>
          ) : null}
        </div>

        <div className="flex flex-wrap items-center gap-2 pt-0.5">
          {wizard ? (
            <Button
              size="sm"
              onClick={() => {
                wizard.openNewTaskWizard({
                  prompt: result("keywords.map.brief", facts),
                  projectId: model.data.projectId ?? null,
                });
              }}
            >
              <PencilLine />
              {ui("keywords.map.contentTask")}
            </Button>
          ) : null}
          <Button
            size="sm"
            variant="outline"
            onClick={() => {
              model.openChat(result("keywords.map.question", facts));
            }}
          >
            <Bot />
            {ui("keywords.map.ask")}
          </Button>
        </div>
      </div>
    );
  };

  return (
    <div className="space-y-2">
      {renderPlan(lead)}
      {rest.length > 0 ? (
        <details className={cn(HOLDER_ITEM_CLASS, "px-4 py-2 text-sm")}>
          <SeoFoldSummary className="text-muted-foreground py-1 text-xs font-medium">
            {ui("keywords.planning.morePlans", { count: rest.length })}
          </SeoFoldSummary>
          <div className="divide-y pb-2">
            {rest.map((plan) => renderPlan(plan, true))}
          </div>
        </details>
      ) : null}
    </div>
  );
}
