"use client";

import type { ProjectSeoWorkspace } from "@sokosumi/core-client";
import { seoIndexReviewState } from "@sokosumi/utils";
import { useTranslations } from "next-intl";
import type { ReactNode } from "react";
import { useSeoResultTranslations } from "@/i18n/use-seo-result-translations";
import { cn } from "@/lib/utils";
import { SeoDate } from "./seo-date";
import { seoIndexEvidence } from "./seo-index-triage-model";
import {
  SeoFoldSummary,
  SeoMetaLine,
  SeoPageLink,
  SeoState,
} from "./seo-shared";

type IndexAssessment = NonNullable<
  ProjectSeoWorkspace["indexTriage"]
>["assessments"][number];

const utcDay = (value: string | Date) =>
  new Date(value).toISOString().slice(0, 10);

/**
 * The agent's review note of one page in the Google index list: what it could verify, then the next step.
 * Non-issue notes complement the audit findings. Under the page's Google status the note leaves out its state
 * unless the page's notes differ in state, and Google's reason and last crawl, which the status line already gives;
 * alone, it names its page and gives them itself.
 */
export function SeoIndexNote({
  assessment,
  alone,
  badge = false,
  statusReadAt,
}: {
  assessment: IndexAssessment;
  /** No Google status stands over the note: it names its page, its state and Google's own words. */
  alone: boolean;
  /** Notes of the page differ in state: each note carries its own, as the verdict line cannot pair them. */
  badge?: boolean;
  /** When Google's status over the note was read. */
  statusReadAt?: string | Date | null;
}) {
  const tooltips = useTranslations("App.Seo.tooltips");
  const result = useSeoResultTranslations("App.Seo.indexReview");
  const tIndex = useSeoResultTranslations("App.Seo.index");
  const state = seoIndexReviewState(assessment);
  const google = seoIndexEvidence(assessment);
  // Google's status was read on a later day than the review: the day says the note may describe an older result.
  // Calendar days in UTC: a sync seconds after the review comes from another writer and is not a newer result.
  const older =
    statusReadAt != null && utcDay(assessment.checkedAt) < utcDay(statusReadAt);
  return (
    <div className="space-y-2 text-sm">
      {alone || badge || older ? (
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          {alone || badge ? (
            <SeoState
              tooltip={
                state === "review"
                  ? tooltips("indexReview")
                  : state === "expected_exclusion"
                    ? tooltips("indexExpectedExclusion")
                    : state === "unknown"
                      ? tooltips("indexUnknown")
                      : undefined
              }
            >
              {state === "unknown"
                ? tIndex("state.unknown")
                : result(`state.${state}`)}
            </SeoState>
          ) : null}
          {alone ? <SeoPageLink url={assessment.pageUrl} /> : null}
          {older ? (
            <span className="text-muted-foreground text-xs">
              {result("checked")}{" "}
              <SeoDate report value={assessment.checkedAt} day />
            </span>
          ) : null}
        </div>
      ) : null}
      {assessment.auditPageUrl &&
      assessment.auditPageUrl !== assessment.pageUrl ? (
        <p className="text-muted-foreground text-xs">
          {result("auditPage")}{" "}
          <SeoPageLink url={assessment.auditPageUrl} quiet />
        </p>
      ) : null}
      <SeoIndexReason
        reason={assessment.reason}
        suggestedFix={state !== "unknown" ? assessment.suggestedFix : null}
        quiet={assessment.status === "expected_exclusion"}
        details={google.more}
        meta={
          <>
            {/* Google's own words for the page and when it last looked: a result older than a fix says why it differs. */}
            {alone ? (
              <SeoMetaLine
                className="text-xs"
                items={[
                  [
                    "reason",
                    google.reason
                      ? result("googleReason", { reason: google.reason })
                      : null,
                  ],
                  [
                    "crawled",
                    google.crawledAt ? (
                      <>
                        {result("lastCrawled")}{" "}
                        <SeoDate report value={google.crawledAt} day />
                      </>
                    ) : null,
                  ],
                ]}
              />
            ) : null}
          </>
        }
      />
    </div>
  );
}

/**
 * The SEO bot's reason and next step for a page's index state, then the evidence lines it says are worth showing.
 * Shared by the review note and a synced verdict the bot assessed.
 */
export function SeoIndexReason({
  reason,
  suggestedFix,
  quiet,
  details,
  meta,
}: {
  reason: string;
  suggestedFix: string | null;
  /** Nothing to do: the reason stays muted. */
  quiet: boolean;
  details: readonly string[];
  /** Lines between the reason and the evidence. */
  meta?: ReactNode;
}) {
  const t = useTranslations("App.Seo.indexReview");
  return (
    <>
      {/* The next step follows the reason. An expected exclusion needs nothing, so it stays quiet. */}
      <p className={cn("break-words", quiet && "text-muted-foreground")}>
        <span>{reason}</span>
        {suggestedFix ? (
          <>
            {" "}
            <span>{suggestedFix}</span>
          </>
        ) : null}
      </p>
      {meta}
      {/* The lines that say more than the reason: a state that is not fine, a robots.txt line. */}
      {details.length ? (
        <details className="text-muted-foreground">
          <SeoFoldSummary>{t("evidence")}</SeoFoldSummary>
          <ul className="list-disc space-y-1 ps-4 pt-2">
            {details.map((line, index) => (
              <li key={`${index}:${line}`} className="break-words">
                {line}
              </li>
            ))}
          </ul>
        </details>
      ) : null}
    </>
  );
}
