"use client";

import type { ProjectSeoWorkspace } from "@sokosumi/core-client";
import { ArrowRight } from "lucide-react";
import { useTranslations } from "next-intl";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { useSeoResultTranslations } from "@/i18n/use-seo-result-translations";
import { cn } from "@/lib/utils";
import type {
  SeoCrawlActionItem,
  SeoResearchActionItem,
  SeoSiteHealthJumpTarget,
} from "./seo-actions-queue-model";
import {
  SEO_ROW_LIST_CLASS,
  SEO_SEVERITY_MARK_CLASS,
  SeoPageLink,
  seoPageName,
  seoSiteUrl,
} from "./seo-shared";

const KNOWN_RESEARCH_STAGES = new Set([
  "seasonal",
  "editorial",
  "exploration",
] as const);

type KnownResearchStage = "seasonal" | "editorial" | "exploration";

function isKnownResearchStage(
  stage: string | undefined,
): stage is KnownResearchStage {
  return (
    stage !== undefined &&
    KNOWN_RESEARCH_STAGES.has(stage as KnownResearchStage)
  );
}

const MAX_RESEARCH_URLS = 3;

export interface SeoSiteActionRowsProps {
  workspace: ProjectSeoWorkspace;
  crawlItems: SeoCrawlActionItem[];
  researchItems: SeoResearchActionItem[];
  onOpenSiteHealth: (target: SeoSiteHealthJumpTarget) => void;
  embedded?: boolean;
}

/**
 * Slim unified action rows for Site crawl issues and actionable Audit research items
 * inside Fixes & actions, each linking directly to the relevant section in Site health.
 */
export function SeoSiteActionRows({
  workspace,
  crawlItems,
  researchItems,
  onOpenSiteHealth,
  embedded = false,
}: SeoSiteActionRowsProps) {
  const ui = useTranslations("App.Seo");
  const crawlT = useSeoResultTranslations("App.Seo.siteCrawl");
  const resultT = useSeoResultTranslations("App.Seo");

  if (!crawlItems.length && !researchItems.length) return null;

  const site = seoSiteUrl(workspace);
  const homeLabel = ui("pages.home");

  return (
    <ul
      role="list"
      data-testid="seo-site-action-rows"
      aria-label={ui("actions.queue.categories.site")}
      className={cn(embedded ? "divide-y" : SEO_ROW_LIST_CLASS)}
    >
      {crawlItems.map((item) => {
        const rail =
          item.severity === "major"
            ? SEO_SEVERITY_MARK_CLASS.major
            : SEO_SEVERITY_MARK_CLASS.minor;
        const remainingCount = Math.max(
          0,
          item.total - item.sampleLabels.length,
        );

        return (
          <li
            key={item.id}
            className="flex items-stretch gap-3 px-3 py-3 text-sm [overflow-wrap:anywhere]"
          >
            <span
              aria-hidden
              className={cn(
                "w-1 shrink-0 rounded-full forced-colors:bg-[CanvasText]",
                rail,
              )}
            />
            <div className="flex min-w-0 flex-1 flex-wrap items-center justify-between gap-2">
              <div className="min-w-0 flex-1 space-y-1">
                <div className="flex flex-wrap items-center gap-2">
                  <p lang="en" className="font-medium break-words">
                    {crawlT(`checks.${item.check}`)}
                  </p>
                  <span className="text-muted-foreground text-xs tabular-nums">
                    {item.total}
                  </span>
                  <Badge variant="outline" className="text-xs font-normal">
                    {ui("actions.queue.crawlBadge")}
                  </Badge>
                </div>
                {item.sampleLabels.length > 0 ? (
                  <div className="text-muted-foreground flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs">
                    {item.sampleLabels.map((label) =>
                      URL.canParse(label) ? (
                        <SeoPageLink
                          key={label}
                          url={label}
                          site={site}
                          label={seoPageName(label, site, homeLabel)}
                          quiet
                        />
                      ) : (
                        <span key={label} className="font-mono text-xs">
                          {label}
                        </span>
                      ),
                    )}
                    {remainingCount > 0 ? (
                      <span className="tabular-nums">+{remainingCount}</span>
                    ) : null}
                  </div>
                ) : null}
              </div>
              <Button
                type="button"
                size="sm"
                variant="ghost"
                className="shrink-0 max-sm:min-h-11"
                onClick={() => onOpenSiteHealth(item.target)}
              >
                {ui("actions.queue.viewInSiteHealth")}
                <ArrowRight aria-hidden className="size-3.5" />
              </Button>
            </div>
          </li>
        );
      })}

      {researchItems.map((item) => {
        const stageLabel = isKnownResearchStage(item.stageName)
          ? resultT(`summary.stage.${item.stageName}`)
          : (item.stageName ?? "");
        const title =
          item.kind === "search_console_actions"
            ? (item.title ??
              ui("actions.queue.searchConsoleAction", { count: item.count }))
            : ui("actions.queue.partialResearch", { stage: stageLabel });
        const sampleUrls = item.urls.slice(0, MAX_RESEARCH_URLS);

        return (
          <li
            key={item.id}
            className="flex items-stretch gap-3 px-3 py-3 text-sm [overflow-wrap:anywhere]"
          >
            <span
              aria-hidden
              className={cn(
                "w-1 shrink-0 rounded-full forced-colors:bg-[CanvasText]",
                SEO_SEVERITY_MARK_CLASS.minor,
              )}
            />
            <div className="flex min-w-0 flex-1 flex-wrap items-center justify-between gap-2">
              <div className="min-w-0 flex-1 space-y-1">
                <div className="flex flex-wrap items-center gap-2">
                  <p className="font-medium break-words">{title}</p>
                  <Badge variant="outline" className="text-xs font-normal">
                    {ui("actions.queue.researchBadge")}
                  </Badge>
                </div>
                {item.kind === "search_console_actions" && item.title ? (
                  <p className="text-muted-foreground text-xs">
                    {ui("actions.queue.searchConsoleAction", {
                      count: item.count,
                    })}
                  </p>
                ) : null}
                {sampleUrls.length > 0 ? (
                  <div className="text-muted-foreground flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs">
                    {sampleUrls.map((url) =>
                      URL.canParse(url) ? (
                        <SeoPageLink
                          key={url}
                          url={url}
                          site={site}
                          label={seoPageName(url, site, homeLabel)}
                          quiet
                        />
                      ) : (
                        <span key={url} className="font-mono text-xs">
                          {url}
                        </span>
                      ),
                    )}
                  </div>
                ) : null}
              </div>
              <Button
                type="button"
                size="sm"
                variant="ghost"
                className="shrink-0 max-sm:min-h-11"
                onClick={() => onOpenSiteHealth(item.target)}
              >
                {ui("actions.queue.viewInSiteHealth")}
                <ArrowRight aria-hidden className="size-3.5" />
              </Button>
            </div>
          </li>
        );
      })}
    </ul>
  );
}
