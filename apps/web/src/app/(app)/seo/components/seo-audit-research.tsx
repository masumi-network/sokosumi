import type { ProjectSeoWorkspace } from "@sokosumi/core-client";
import {
  ClipboardList,
  Gauge,
  Link2,
  ListChecks,
  type LucideIcon,
  MonitorSmartphone,
} from "lucide-react";
import type { ReactNode } from "react";
import { useSeoResultTranslations } from "@/i18n/use-seo-result-translations";
import { type SeoResearchRow, seoResearchRows } from "./seo-advanced-model";
import { SeoResearchStatus } from "./seo-audit-coverage";
import { SeoDiscoveryActions } from "./seo-audit-discovery";
import { SeoCrawlerComparison } from "./seo-crawler-comparison";
import { SeoDate } from "./seo-date";
import { pageSpeedSummary, SeoPageSpeed } from "./seo-page-speed";
import { SEO_ROW_LIST_CLASS, SeoFoldSummary, SeoSection } from "./seo-shared";
import { SeoSiteEvidence } from "./seo-site-evidence";
import { seoSpeedOutsideTable } from "./seo-speed-model";
import { lastAuditResearch } from "./seo-summary-model";

function ResearchRow({
  icon: Icon,
  title,
  summary,
  open,
  children,
}: {
  icon: LucideIcon;
  title: string;
  summary: ReactNode;
  /** Starts open: the row the reader came for. */
  open?: boolean;
  children: ReactNode;
}) {
  return (
    <li>
      <details open={open}>
        <SeoFoldSummary className="min-h-14 gap-3 px-4 py-3 sm:px-5 text-sm hover:bg-accent">
          <Icon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
          <span className="flex min-w-0 flex-1 flex-col gap-x-3 sm:flex-row sm:items-baseline sm:justify-between">
            <span className="font-medium">{title}</span>
            <span className="line-clamp-2 min-w-0 break-words text-xs text-muted-foreground sm:max-w-3/5 sm:text-end">
              {summary}
            </span>
          </span>
        </SeoFoldSummary>
        <div className="min-w-0 space-y-4 border-t px-4 py-5 text-sm sm:px-6">
          {children}
        </div>
      </details>
    </li>
  );
}

export function SeoAuditResearch({
  workspace,
  discovery,
  rows,
}: {
  workspace: ProjectSeoWorkspace;
  discovery?: NonNullable<
    ProjectSeoWorkspace["auditSearchConsole"]
  >[number]["discovery"];
  /** The rows to show: each Advanced sub tab shows the rows of its subject. All rows when left out. */
  rows?: readonly SeoResearchRow[];
}) {
  const t = useSeoResultTranslations("App.Seo");
  const audit = lastAuditResearch(workspace);
  const research = audit?.checklistBreakdown?.research;
  const full = workspace.observations.find((row) => row.kind === "audit_full");
  // The site speed table on Overview shows its pages; the row keeps each measurement of the audit that the table lacks.
  const speed = seoSpeedOutsideTable(
    full?.pageSpeed,
    workspace.siteSpeed?.observationId === full?.id
      ? workspace.siteSpeed
      : null,
  );
  const site = workspace.siteEvidence;
  const shown = seoResearchRows(workspace, discovery);
  const show = (row: SeoResearchRow) =>
    shown.has(row) && (!rows || rows.includes(row));
  if (!(["checks", "speed", "site", "console"] as const).some(show))
    return null;
  const pages =
    research?.filter(
      (row) => row.scope === "page" && row.crawlerViews?.length,
    ) ?? [];
  const partial = research
    ?.flatMap((entry) => entry.stages)
    .find((stage) => stage.status === "partial");
  const dates = [
    show("checks") ? audit?.observedAt : null,
    show("speed") ? full?.observedAt : null,
    show("site") ? site?.observedAt : null,
    show("console") ? discovery?.checkedAt : null,
  ].flatMap((value) => (value ? [new Date(value).getTime()] : []));
  return (
    <SeoSection
      lang="en"
      title={t("summary.researchTitle")}
      actions={
        dates.length > 0 && (
          <span className="self-center text-xs text-muted-foreground">
            {t("research.latest")}{" "}
            <SeoDate report day value={new Date(Math.max(...dates))} />
          </span>
        )
      }
    >
      <ul className={SEO_ROW_LIST_CLASS}>
        {pages.length && show("checks") ? (
          <ResearchRow
            icon={MonitorSmartphone}
            title={t("research.botView")}
            summary={t("research.botPages", { count: pages.length })}
          >
            <p className="text-muted-foreground">{t("research.botIntro")}</p>
            {pages.map((page) => (
              <SeoCrawlerComparison key={page.pageUrl} page={page} />
            ))}
          </ResearchRow>
        ) : null}
        {audit && research?.length && show("checks") ? (
          <ResearchRow
            icon={ClipboardList}
            title={t("research.checks")}
            open
            summary={
              partial
                ? t("research.incomplete", {
                    stage: t(`summary.stage.${partial.name}`),
                  })
                : t("research.checkCount", {
                    count: research.reduce(
                      (count, row) => count + row.stages.length,
                      0,
                    ),
                  })
            }
          >
            <SeoResearchStatus data={research} observedAt={audit.observedAt} />
          </ResearchRow>
        ) : null}
        {full && speed?.length && show("speed") ? (
          <ResearchRow
            icon={Gauge}
            title={t("pageSpeed.title")}
            summary={pageSpeedSummary(speed, t)}
          >
            <SeoPageSpeed rows={speed} at={full.observedAt} />
          </ResearchRow>
        ) : null}
        {site && show("site") && (
          <ResearchRow
            icon={Link2}
            title={t("siteEvidence.heading")}
            summary={
              site.coverage
                ? t("research.coverage", {
                    verified:
                      site.coverage.discovered - site.coverage.deferredCount,
                    total: site.coverage.discovered,
                    deferred: site.coverage.deferredCount,
                  })
                : t("research.targets", { count: site.targets.length })
            }
          >
            <SeoSiteEvidence embedded evidence={site} />
          </ResearchRow>
        )}
        {discovery && show("console") && (
          <ResearchRow
            icon={ListChecks}
            title={t("discovery.actionsHeading")}
            summary={t("research.console", {
              actions: discovery.actions.length,
              changes: discovery.changes.length,
            })}
          >
            <SeoDiscoveryActions embedded evidence={discovery} />
          </ResearchRow>
        )}
      </ul>
    </SeoSection>
  );
}
