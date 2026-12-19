import type { ProjectSeoWorkspace } from "@sokosumi/core-client";
import { useSeoResultTranslations } from "@/i18n/use-seo-result-translations";
import { SeoDate } from "./seo-date";
import { SeoPageListPopover } from "./seo-page-list-popover";
import { SeoResearchDetails } from "./seo-research-details";
import { SeoFoldSummary } from "./seo-shared";

type Breakdown = NonNullable<
  ProjectSeoWorkspace["observations"][number]["checklistBreakdown"]
>;

export function SeoChecklistDetails({ data }: { data?: Breakdown | null }) {
  const t = useSeoResultTranslations("App.Seo");
  if (!data || data.passed === null || data.flagged === null)
    return (
      <details lang="en" className="mt-1">
        <SeoFoldSummary>{t("timeline.viewResults")}</SeoFoldSummary>
        <p className="mt-2">{t("summary.totalsOnly")}</p>
      </details>
    );
  // By page, with a count: the rule ids and the audit's own reasons stay out of the page.
  const pages = Array.from(
    Map.groupBy(data.gaps, (gap) => gap.pageUrl),
    ([url, gaps]) => ({
      url,
      note: t("summary.noVerdictCount", { count: gaps.length }),
    }),
  );
  return (
    <details lang="en" className="mt-1">
      <SeoFoldSummary>{t("timeline.viewResults")}</SeoFoldSummary>
      <p className="mt-2">
        {t("summary.verdictCounts", {
          passed: data.passed,
          flagged: data.flagged,
          missing: data.gaps.length,
        })}
      </p>
      {pages.length > 0 && (
        <p className="mt-1 max-w-prose leading-relaxed">
          {t("summary.noVerdictHelp")}{" "}
          <SeoPageListPopover title={t("summary.noVerdictTitle")} rows={pages}>
            {t("summary.noVerdictPages", { count: pages.length })}
          </SeoPageListPopover>
        </p>
      )}
    </details>
  );
}

export function SeoResearchStatus({
  data,
  observedAt,
}: {
  data: Breakdown["research"];
  observedAt: ProjectSeoWorkspace["observations"][number]["observedAt"];
}) {
  const t = useSeoResultTranslations("App.Seo");
  if (!data.length) return null;
  const showScope = data.length > 1;
  return (
    <section
      lang="en"
      aria-label={t("research.checks")}
      className="min-w-0 space-y-3"
    >
      <p className="text-xs text-muted-foreground">
        <SeoDate report day value={observedAt} />
      </p>
      {data.map(({ scope, pageUrl, stages, firstScreen, trends }) => (
        <div key={scope + pageUrl}>
          {showScope && (
            <p className="break-all text-xs text-muted-foreground">
              {scope === "site" ? t("summary.wholeSite") : pageUrl}
            </p>
          )}
          <dl className="divide-y text-sm">
            {stages.map((stage) => (
              <div
                key={stage.name}
                className="grid items-baseline gap-x-5 gap-y-1 py-3 sm:grid-cols-[minmax(10rem,1fr)_2fr]"
              >
                <dt className="font-medium">
                  {t(`summary.stage.${stage.name}`)}
                </dt>
                <dd className="text-muted-foreground">
                  {t(`summary.progress.${stage.status}`)}
                  {stage.reason && (
                    <span className="mt-1 block max-w-prose text-xs leading-relaxed">
                      {stage.reason}
                    </span>
                  )}
                </dd>
              </div>
            ))}
          </dl>
          <SeoResearchDetails firstScreen={firstScreen} trends={trends} />
        </div>
      ))}
    </section>
  );
}
