"use client";

import type { ProjectSeoWorkspace } from "@sokosumi/core-client";
import { ChevronRight } from "lucide-react";
import { useTranslations } from "next-intl";
import { useSeoResultTranslations } from "@/i18n/use-seo-result-translations";
import { cn } from "@/lib/utils";
import { WORKLIST_RAIL } from "./seo-action-worklist-rows";
import {
  type SeoCrawlActionItem,
  type SeoResearchActionItem,
  type SeoSiteHealthJumpTarget,
  seoQueueRowBucket,
} from "./seo-actions-queue-model";
import {
  SEO_ROW_ARROW_CLASS,
  SEO_ROW_BUTTON_CLASS,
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

/** One row that is one button: a severity rail, the title, one short meta line and a chevron to Advanced. */
function SeoSiteActionRow({
  rail,
  title,
  titleLang,
  meta,
  onOpen,
}: {
  rail: string;
  title: string;
  titleLang?: string;
  meta: string;
  onOpen: () => void;
}) {
  const ui = useTranslations("App.Seo");
  return (
    <li>
      <button
        type="button"
        onClick={onOpen}
        className={cn(
          SEO_ROW_BUTTON_CLASS,
          "items-stretch px-3 py-2.5 text-sm [overflow-wrap:anywhere]",
        )}
      >
        <span
          aria-hidden
          className={cn(
            "w-1 shrink-0 rounded-full forced-colors:bg-[CanvasText]",
            rail,
          )}
        />
        <span className="min-w-0 flex-1 space-y-0.5">
          <span lang={titleLang} className="block font-medium break-words">
            {title}
          </span>
          <span className="text-muted-foreground block text-xs tabular-nums break-words">
            {meta}
          </span>
        </span>
        <span className="sr-only">{ui("actions.queue.viewInSiteHealth")}</span>
        <ChevronRight
          aria-hidden
          className={cn(SEO_ROW_ARROW_CLASS, "self-center")}
        />
      </button>
    </li>
  );
}

/** The site address, and the short page names of a few sample URLs with a "+N" for the rest. */
function useSampleNames(workspace: ProjectSeoWorkspace) {
  const ui = useTranslations("App.Seo");
  const site = seoSiteUrl(workspace);
  const homeLabel = ui("pages.home");
  return (samples: readonly string[], more: number) => {
    const names = samples
      .map((sample) =>
        URL.canParse(sample) ? seoPageName(sample, site, homeLabel) : sample,
      )
      .join(", ");
    return more > 0 ? `${names} +${more}` : names;
  };
}

const metaLine = (parts: (string | number | null | undefined | false)[]) =>
  parts.filter((part) => part || part === 0).join(" · ");

/** A Site crawl problem in Fixes & actions: the row opens the Crawl sub tab of Advanced. */
export function SeoCrawlActionRow({
  workspace,
  item,
  onOpenSiteHealth,
}: {
  workspace: ProjectSeoWorkspace;
  item: SeoCrawlActionItem;
  onOpenSiteHealth: (target: SeoSiteHealthJumpTarget) => void;
}) {
  const ui = useTranslations("App.Seo");
  const crawlT = useSeoResultTranslations("App.Seo.siteCrawl");
  const sampleNames = useSampleNames(workspace);
  const remainingCount = Math.max(0, item.total - item.sampleLabels.length);
  return (
    <SeoSiteActionRow
      rail={WORKLIST_RAIL[seoQueueRowBucket.crawl(item)]}
      title={crawlT(`checks.${item.check}`)}
      titleLang="en"
      // The order of every row of the list: the pages first, the kind last.
      meta={metaLine([
        item.sampleLabels.length > 0 &&
          sampleNames(item.sampleLabels, remainingCount),
        ui(`severity.${item.severity}`),
        ui("actions.promotion.groupPages", { count: item.total }),
        ui("actions.queue.crawlBadge"),
      ])}
      onOpen={() => onOpenSiteHealth(item.target)}
    />
  );
}

/** An open item of the audit's research in Fixes & actions: the row opens its sub tab of Advanced. */
export function SeoResearchActionRow({
  workspace,
  item,
  onOpenSiteHealth,
}: {
  workspace: ProjectSeoWorkspace;
  item: SeoResearchActionItem;
  onOpenSiteHealth: (target: SeoSiteHealthJumpTarget) => void;
}) {
  const ui = useTranslations("App.Seo");
  const resultT = useSeoResultTranslations("App.Seo");
  const sampleNames = useSampleNames(workspace);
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
    <SeoSiteActionRow
      rail={WORKLIST_RAIL[seoQueueRowBucket.research()]}
      title={title}
      meta={metaLine([
        sampleUrls.length > 0 &&
          sampleNames(sampleUrls, item.urls.length - sampleUrls.length),
        item.kind === "search_console_actions" &&
          item.title &&
          ui("actions.queue.searchConsoleAction", { count: item.count }),
        ui("actions.queue.researchBadge"),
      ])}
      onOpen={() => onOpenSiteHealth(item.target)}
    />
  );
}
