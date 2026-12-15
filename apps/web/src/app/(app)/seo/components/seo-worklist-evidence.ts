import type {
  ProjectSeoAction,
  ProjectSeoStrategy,
  ProjectSeoWorkspace,
} from "@sokosumi/core-client";
import type { useSeoResultTranslations } from "@/i18n/use-seo-result-translations";
import type { currentDiscoveryResult } from "./seo-audit-discovery";
import type { SeoActionBucket } from "./seo-overview-model";
import {
  type SeoPlace,
  seoPlaces,
  seoStrategyReview,
} from "./seo-places-model";
import type { SeoPropertyPageFactsProps } from "./seo-property-page-discovery";
import {
  type SeoReviewDismissals,
  type SeoReviewTarget,
  seoReviewTargetId,
} from "./seo-review-dismissals";
import { seoPageKey } from "./seo-serp-features-model";
import { SEO_VITAL_LIMITS } from "./seo-speed-model";

type StrategyAction = ProjectSeoStrategy["actions"][number];
export interface SeoEvidenceAction {
  key: string;
  kind: "evidence";
  bucket: SeoActionBucket;
  title: string;
  url?: string;
  facts: string[];
  strategy?: StrategyAction;
  place?: SeoPlace;
  property?: SeoPropertyPageFactsProps;
  /** What a Dismiss of this row names at Core; absent where the row's check cannot carry a decision. */
  review?: SeoReviewTarget;
}

// Legacy: reports from before seo-bot recommendation (masumi-network/seo-bot#676). Remove when no shown report predates it.
// A generic not_checked status also covers captures with no field record. Only replay
// a public lab recommendation when the audit explicitly recorded the CrUX skip.
const PUBLIC_FIELD_SKIP =
  /Chrome UX Report field data was not collected by this public audit|did not check whether Google has real-user data for this URL|CrUX\) are excluded from this public audit worker|public worker excludes CrUX/i;
const ACCESS_ROWS = new Set(["AC-01", "AC-03", "AC-05", "AC-06"]);
/** One key per page for a join: a home page with and without its root slash is one page. A row shows the URL as written. */
const page = (url?: string | null) =>
  url && URL.canParse(url) ? seoPageKey(url) : (url ?? "");

type SeoSpeedObservation = ProjectSeoWorkspace["observations"][number];
type SeoSpeedMeasurement = NonNullable<
  SeoSpeedObservation["pageSpeed"]
>[number];

// Legacy: reports from before seo-bot recommendation (masumi-network/seo-bot#676). Remove when no shown report predates it.
/** The lab recommendation of a device, read from the audit as the SEO bot did before it gave its own. */
function legacySpeedRecommendation(
  workspace: ProjectSeoWorkspace,
  speed: SeoSpeedObservation | undefined,
  measurement: SeoSpeedMeasurement,
): SeoSpeedMeasurement["recommendation"] {
  const { lab, device, pageUrl } = measurement;
  const measured = page(pageUrl);
  if (
    workspace.findings.some(
      (f) =>
        f.observationId === speed?.id &&
        page(f.pageUrl) === measured &&
        ACCESS_ROWS.has(f.rowId),
    ) ||
    measurement.field.status !== "not_checked" ||
    lab.status !== "measured" ||
    lab.median.lcp == null ||
    lab.median.lcp <= SEO_VITAL_LIMITS.lcp.good
  )
    return undefined;
  const skipped = speed?.checklistBreakdown?.gaps.some(
    (gap) =>
      page(gap.pageUrl) === measured &&
      gap.device === device &&
      ["EX-01", "EX-02", "EX-14"].includes(gap.rowId) &&
      PUBLIC_FIELD_SKIP.test(gap.reason),
  );
  const slowFinding = workspace.findings.some(
    (f) =>
      f.observationId === speed?.id &&
      page(f.pageUrl) === measured &&
      f.device === device &&
      f.rowId === "EX-14" &&
      f.evidence.some((line) => PUBLIC_FIELD_SKIP.test(line)),
  );
  const confirmed = Boolean(lab.pageSpeed && (skipped || slowFinding));
  const insight = lab.pageSpeed?.insights.find(
    (i) => i.id === "lcp-breakdown-insight",
  );
  return {
    action: confirmed ? "fixLcp" : "retest",
    priority: !confirmed
      ? "suggestion"
      : lab.median.lcp > SEO_VITAL_LIMITS.lcp.poor
        ? "high"
        : "low",
    labLcpMs: lab.median.lcp,
    insight: insight
      ? { detail: insight.detail, action: insight.action }
      : null,
  };
}

/**
 * Every recommendation the checks saved that is not a saved action, each with the target a Dismiss names. The
 * lists that show them and the fold of dismissed ones read the same rows, so a dismissal hides a row here and
 * shows it there, and a row whose evidence a later check took away leaves both.
 */
function seoEvidenceRows(
  workspace: ProjectSeoWorkspace,
  report: ReturnType<typeof currentDiscoveryResult>,
  saved: ProjectSeoAction[],
  t: ReturnType<typeof useSeoResultTranslations<"App.Seo">>,
  options?: { includePlaces?: boolean },
) {
  const rows: SeoEvidenceAction[] = [];
  const keyOf = (title: string, url?: string) =>
    JSON.stringify([title.trim().toLowerCase(), page(url)]);
  const seen = new Set(saved.map((a) => keyOf(a.title, a.pageUrl)));
  function add(
    title: string,
    url: string | undefined,
    bucket: SeoActionBucket,
    facts: string[],
    extra?: Pick<
      SeoEvidenceAction,
      "strategy" | "place" | "property" | "review"
    >,
  ) {
    const key = keyOf(title, url);
    if (seen.has(key)) return;
    seen.add(key);
    rows.push({ key, kind: "evidence", bucket, title, url, facts, ...extra });
  }
  const speed = workspace.observations.find((row) => row.kind === "audit_full");
  for (const measurement of speed?.pageSpeed ?? []) {
    const { device, pageUrl } = measurement;
    const measured = page(pageUrl);
    const recommendation = measurement.verdict
      ? measurement.recommendation
      : legacySpeedRecommendation(workspace, speed, measurement);
    if (!recommendation) continue;
    const cited = new Set(
      saved
        .filter(
          (a) => page(a.pageUrl) === measured && a.observationId === speed?.id,
        )
        .flatMap((a) => a.findingIds),
    );
    if (
      workspace.findings.some(
        (f) =>
          page(f.pageUrl) === measured &&
          cited.has(f.id) &&
          f.rowId === "EX-14" &&
          (f.device === device ||
            (f.device === null &&
              f.evidence.some((line) => line.toLowerCase().includes(device)))),
      )
    )
      continue;
    const { action, priority, labLcpMs, insight } = recommendation;
    add(
      action === "fixLcp"
        ? t("planning.paint", { device: t(`breakdown.devices.${device}`) })
        : t(
            device === "mobile"
              ? "planning.retestMobile"
              : "planning.retestDesktop",
          ),
      pageUrl,
      priority === "suggestion" ? "suggestions" : priority,
      [
        t("planning.labLcp", { seconds: labLcpMs / 1000 }),
        ...(insight ? [insight.detail, insight.action] : [t("planning.trace")]),
        t("planning.retest", { device: t(`breakdown.devices.${device}`) }),
      ],
      speed
        ? {
            review: {
              kind: "page_speed",
              observationId: speed.id,
              targetId: seoReviewTargetId.pageSpeed(pageUrl, device),
            },
          }
        : undefined,
    );
  }
  const search = report?.observationId;
  for (const item of report?.discovery?.actions ?? [])
    add(item.action, item.url, "suggestions", [item.evidence], {
      ...(search && {
        review: {
          kind: "discovery_action",
          observationId: search,
          targetId: seoReviewTargetId.discoveryAction(item.url, item.action),
        },
      }),
    });
  if (report?.pageDiscovery)
    for (const page of report.pageDiscovery.pages) {
      if (page.suggestion)
        add(page.suggestion, page.pageUrl, "suggestions", [], {
          property: { report, page },
          ...(search && {
            review: {
              kind: "property_suggestion",
              observationId: search,
              targetId: seoReviewTargetId.propertySuggestion(page.pageUrl),
            },
          }),
        });
    }
  const site = workspace.siteEvidence;
  for (const item of site?.targets ?? [])
    if (item.status !== "observed")
      add(
        item.action,
        item.targetUrl,
        item.status === "fix_link" ? "high" : "suggestions",
        [
          item.httpStatus == null
            ? t("siteEvidence.unverified")
            : t("siteEvidence.response", { status: item.httpStatus }),
          ...(item.finalUrl && item.finalUrl !== item.targetUrl
            ? [item.finalUrl]
            : []),
        ],
        site?.observationId
          ? {
              review: {
                kind: "site_target",
                observationId: site.observationId,
                targetId: seoReviewTargetId.siteTarget(item.targetUrl),
              },
            }
          : undefined,
      );
  const strategy = workspace.strategy;
  const { rest, places } = seoPlaces(strategy?.actions ?? []);
  for (const action of rest)
    add(action.title, undefined, "suggestions", [], {
      strategy: action,
      review: seoStrategyReview(
        strategy,
        strategy?.actions.indexOf(action) ?? -1,
      ),
    });
  if (options?.includePlaces ?? true) {
    for (const place of places)
      add(
        place.task
          ? t(`strategy.links.task.${place.task}`, { site: place.name })
          : place.name,
        place.action.place?.url ?? place.action.targets[0]?.url,
        "suggestions",
        [],
        {
          strategy: place.action,
          place,
          review: seoStrategyReview(strategy, place.index, place.targetUrl),
        },
      );
  }
  return rows;
}

/**
 * The recommendations the lists show: the ones this reader did not dismiss. Without the dismissals every row
 * shows, as on a workspace read before them.
 */
export function seoWorklistEvidence(
  workspace: ProjectSeoWorkspace,
  report: ReturnType<typeof currentDiscoveryResult>,
  saved: ProjectSeoAction[],
  t: ReturnType<typeof useSeoResultTranslations<"App.Seo">>,
  dismissals?: SeoReviewDismissals,
  options?: { includePlaces?: boolean },
) {
  const rows = seoEvidenceRows(workspace, report, saved, t, options);
  return dismissals
    ? rows.filter((row) => !(row.review && dismissals.has(row.review)))
    : rows;
}

/**
 * The recommendations this reader dismissed, for the fold that offers their Restore: the same rows as the lists
 * read, so a row whose evidence a later check took away leaves the fold too.
 */
export function seoDismissedEvidence(
  workspace: ProjectSeoWorkspace,
  report: ReturnType<typeof currentDiscoveryResult>,
  saved: ProjectSeoAction[],
  t: ReturnType<typeof useSeoResultTranslations<"App.Seo">>,
  dismissals: SeoReviewDismissals,
  options?: { includePlaces?: boolean },
) {
  return seoEvidenceRows(workspace, report, saved, t, options).filter(
    (row) => row.review && dismissals.has(row.review),
  );
}
