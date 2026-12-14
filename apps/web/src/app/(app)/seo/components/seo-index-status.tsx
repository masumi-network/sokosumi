"use client";

import type {
  ProjectSeoIndexedPage,
  ProjectSeoWorkspace,
} from "@sokosumi/core-client";
import { seoIndexReviewState } from "@sokosumi/utils";
import { CircleAlert, CircleCheck, CircleHelp } from "lucide-react";
import { useTranslations } from "next-intl";
import { HOLDER_ITEM_CLASS } from "@/components/ui/holder-surface";
import { useSeoResultTranslations } from "@/i18n/use-seo-result-translations";
import { cn } from "@/lib/utils";
import { SeoDate } from "./seo-date";
import { SeoIndexNote, SeoIndexReason } from "./seo-index-triage";
import {
  seoIndexEvidence,
  seoIndexStatusView,
  seoUtcDay,
} from "./seo-index-triage-model";
import {
  SeoFoldSummary,
  SeoPageLink,
  SeoSection,
  SeoState,
} from "./seo-shared";

type Verdict = ProjectSeoIndexedPage["verdict"];
/** Google's verdicts, as one plain state each. NEUTRAL means Google left the page out. */
const STATE: Record<
  Verdict,
  "indexed" | "warnings" | "notIndexed" | "unknown"
> = {
  PASS: "indexed",
  PARTIAL: "warnings",
  FAIL: "notIndexed",
  NEUTRAL: "notIndexed",
  VERDICT_UNSPECIFIED: "unknown",
};
const ICON = {
  fine: CircleCheck,
  warnings: CircleAlert,
  notIndexed: CircleAlert,
  unknown: CircleHelp,
};

/** The canonical Google chose, when it is not the one the page asks for. */
export function seoOtherCanonical(page: ProjectSeoIndexedPage) {
  const chosen = page.googleCanonical;
  if (!chosen) return null;
  return chosen === (page.userCanonical ?? page.pageUrl) ? null : chosen;
}

type IndexStatusView = ReturnType<typeof seoIndexStatusView>;

/**
 * seo-bot's own answer on a synced verdict. Audit notes from the day of Google's read or later decide instead, as
 * seo-bot never sees them. Notes from an earlier day describe an older result, so they do not hide the answer.
 * Every audit assessment of the page counts here, issues included: the notes list leaves issues out.
 */
export function seoIndexDerived(
  page: IndexStatusView["pages"][number],
  pageAssessments: IndexStatusView["assessments"],
) {
  if (!("derived" in page) || !page.derived) return undefined;
  const readOn = seoUtcDay(page.checkedAt);
  return pageAssessments.every((note) => seoUtcDay(note.checkedAt) < readOn)
    ? page.derived
    : undefined;
}

/** Whether a page's index verdict reads as fine. */
export function seoIndexPageFine(
  page: IndexStatusView["pages"][number],
  pageNotes: IndexStatusView["notes"],
  pageAssessments: IndexStatusView["assessments"],
) {
  const state = STATE[page.verdict];
  // Google's verdict "Indexed" reads as fine, even beside the badge of a note that asks for a check. A page Google left out
  // reads as fine only when every review expects the exclusion for the reason Google gives now: a note about an
  // earlier reason says nothing about the current one.
  // A synced verdict seo-bot assessed carries its own answer, unless the audit reviewed the page on or after Google's
  // read: seo-bot never sees those notes, so the rule above still decides.
  const derived = seoIndexDerived(page, pageAssessments);
  if (derived) return derived.fine;
  // Legacy: reports from before seo-bot index_inspection (masumi-network/seo-bot#680). Remove when no shown report predates it.
  return (
    state === "indexed" ||
    (state === "notIndexed" &&
      page.coverageState != null &&
      pageNotes.length > 0 &&
      pageNotes.every((note) =>
        note.inspection
          ? note.fine === true &&
            note.inspection.coverageState === page.coverageState
          : // Legacy: reports from before seo-bot fine and inspection (https://github.com/masumi-network/seo-bot/pull/674). Remove when no shown report predates it.
            note.status === "expected_exclusion" &&
            seoIndexEvidence(note).reason === page.coverageState,
      ))
  );
}

/**
 * Google's index verdict per page from the newest Search Console sync that inspected them, with the agent's review
 * notes of the page under it. A note of a URL without a verdict, such as a related URL, is a row of its own.
 */
export function SeoIndexStatus({
  workspace,
}: {
  workspace: ProjectSeoWorkspace;
}) {
  const t = useTranslations("App.Seo");
  const result = useSeoResultTranslations("App.Seo");
  const { inView, pages, notes, assessments, alone, unanswered } =
    seoIndexStatusView(workspace);
  const notesOf = (pageUrl: string) =>
    notes.filter((note) => note.pageUrl === pageUrl);
  const assessmentsOf = (pageUrl: string) =>
    assessments.filter((assessment) => assessment.pageUrl === pageUrl);
  if (!pages.length && !alone.length) return null;
  return (
    <SeoSection
      title={t("index.title")}
      description={
        unanswered > 0
          ? result("index.unanswered", { count: unanswered })
          : null
      }
    >
      <ul className={cn(HOLDER_ITEM_CLASS, "divide-y")}>
        {pages.map((page) => {
          const state = STATE[page.verdict];
          const canonical = seoOtherCanonical(page);
          const pageNotes = notesOf(page.pageUrl);
          const pageAssessments = assessmentsOf(page.pageUrl);
          const fine = seoIndexPageFine(page, pageNotes, pageAssessments);
          // The SEO bot's own words on a synced verdict, unless the audit's notes below answer the same Google read.
          const derived = seoIndexDerived(page, pageAssessments);
          const icon = fine || state === "indexed" ? "fine" : state;
          const Icon = ICON[icon];
          // Notes of one state share a badge on the verdict line; notes of different states each carry their own.
          const noteStates = [
            ...new Set(pageNotes.map((note) => seoIndexReviewState(note))),
          ];
          // Under seo-bot's answer, older notes each carry their own state: the verdict line states the current one.
          const shared = noteStates.length === 1 && !derived;
          const hasUnavailableInspection = noteStates.includes("unavailable");
          return (
            <li key={page.pageUrl} className="space-y-2 p-4 sm:p-5">
              <p className="flex flex-wrap items-center gap-x-2 gap-y-1">
                <span className="flex items-center gap-2 font-medium">
                  <Icon
                    aria-hidden
                    data-icon={icon}
                    className={cn(
                      "size-4 shrink-0",
                      !fine && "text-muted-foreground",
                    )}
                  />
                  {result(`index.state.${state}`)}
                </span>
                {page.coverageState ? (
                  <>
                    {/* A mark for the eye, not a word to read out. */}
                    <span aria-hidden className="text-muted-foreground">
                      ·
                    </span>
                    <span className="text-muted-foreground">
                      {result("indexReview.googleReason", {
                        reason: page.coverageState,
                      })}
                    </span>
                  </>
                ) : null}
                {shared &&
                noteStates[0] !== "unavailable" &&
                !(state === "unknown" && noteStates[0] === "unknown") ? (
                  <SeoState
                    tooltip={
                      noteStates[0] === "review"
                        ? t("tooltips.indexReview")
                        : noteStates[0] === "expected_exclusion"
                          ? t("tooltips.indexExpectedExclusion")
                          : noteStates[0] === "unknown"
                            ? t("tooltips.indexUnknown")
                            : undefined
                    }
                  >
                    {noteStates[0] === "unknown"
                      ? result("index.state.unknown")
                      : result(`indexReview.state.${noteStates[0]}`)}
                  </SeoState>
                ) : null}
              </p>
              {hasUnavailableInspection && (
                <p className="text-xs text-muted-foreground">
                  {result("index.resultDate")}{" "}
                  <SeoDate report day value={page.checkedAt} />
                </p>
              )}
              {/* Beside a note row that names its URL, every row names its own. */}
              {inView.size > 1 || alone.length || hasUnavailableInspection ? (
                <SeoPageLink url={page.pageUrl} />
              ) : null}
              <p className="text-muted-foreground text-sm">
                {result("index.lastCrawl")}{" "}
                <SeoDate report value={page.lastCrawlTime} day />
              </p>
              {canonical ? (
                <p className="text-sm">
                  {result("index.otherCanonical")}{" "}
                  <SeoPageLink url={canonical} />
                </p>
              ) : null}
              {derived ? (
                <div className="space-y-2 text-sm">
                  <SeoIndexReason
                    reason={derived.reason}
                    suggestedFix={derived.suggestedFix}
                    quiet={derived.fine}
                    details={derived.details}
                  />
                </div>
              ) : null}
              {/* Notes of one page can come from different audited URLs: a line parts them. */}
              {pageNotes.map((note, index) => (
                <div
                  key={JSON.stringify([
                    note.auditPageUrl ?? note.pageUrl,
                    note.pageUrl,
                  ])}
                  className={cn(
                    index > 0 && "border-border mt-3 border-t pt-3",
                  )}
                >
                  {state !== "unknown" &&
                  seoIndexReviewState(note) === "unavailable" ? (
                    <details>
                      <SeoFoldSummary className="min-h-9 text-xs text-muted-foreground">
                        {result("planning.inspectionHistory")} ·{" "}
                        <SeoDate report day value={note.checkedAt} />
                      </SeoFoldSummary>
                      <div className="mt-2">
                        <SeoIndexNote assessment={note} alone={false} />
                      </div>
                    </details>
                  ) : (
                    <SeoIndexNote
                      assessment={note}
                      alone={false}
                      badge={!shared && note.status !== "unavailable"}
                      statusReadAt={page.checkedAt}
                    />
                  )}
                </div>
              ))}
            </li>
          );
        })}
        {alone.map((note) => (
          <li
            key={JSON.stringify([
              note.auditPageUrl ?? note.pageUrl,
              note.pageUrl,
            ])}
            className="p-4"
          >
            <SeoIndexNote assessment={note} alone />
          </li>
        ))}
      </ul>
    </SeoSection>
  );
}
