"use client";

import { CircleAlert } from "lucide-react";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { useId } from "react";
import { taskHref } from "@/app/tasks/utils/task-href";
import { Button } from "@/components/ui/button";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { SeoReportFiles } from "./seo-report-files";
import type { SeoRunBatch, SeoRunBatchCheck } from "./seo-runs-model";
import { SeoFoldSummary } from "./seo-shared";
import type { SeoReportFileProps } from "./use-seo-report-files";

/** A Task link inside a line that scrolls sideways: the line clips a hit-area outside the link, so the link itself is the target. */
export const SEO_TASK_LINK_CLASS =
  "focus-visible:ring-ring inline-flex min-h-10 items-center rounded-sm px-1 underline underline-offset-4 outline-none focus-visible:ring-2 md:min-h-8";

/**
 * The link to the Task of a check that waits for its owner, named after the check's `site`: a batch can show several.
 * Nothing where the reader cannot see that Task.
 */
function SeoBatchTaskLink({
  check,
  site,
}: {
  check: SeoRunBatchCheck;
  site: string;
}) {
  const seo = useTranslations("App.Seo");
  if (!check.needsAttention || !check.taskId) return null;
  // The space sits with the link, so a status without a link keeps its own text.
  return (
    <>
      {" "}
      <Link
        href={taskHref({ id: check.taskId, identifier: null, name: "" })}
        className={SEO_TASK_LINK_CLASS}
        aria-label={site ? seo("runs.batch.openTaskFor", { site }) : undefined}
      >
        {seo("openTask")}
      </Link>
    </>
  );
}

/**
 * The checks one request started together: a row per full audit with its site, status, issues and report, then the
 * pages the free page check read.
 */
export function SeoRunBatchSummary({
  batch,
  model,
}: {
  batch: SeoRunBatch;
  model: SeoReportFileProps["model"];
}) {
  const t = useTranslations("App.Seo.runs.batch");
  const runs = useTranslations("App.Seo.runs");
  const setup = useTranslations("App.Seo.setup");
  const titleId = useId();
  const issuesOf = (check: SeoRunBatchCheck) =>
    check.issues !== null
      ? t("issueCount", { count: check.issues })
      : check.status === "requested" || check.status === "running"
        ? t("noResultYet")
        : t("noResult");
  // Core still waits for a late check: it keeps its status and the card says it takes long. A check whose Task waits
  // for its owner says so instead: the owner moves it on. A failed check keeps its status: its open Task can still deliver.
  const statusOf = (check: SeoRunBatchCheck) =>
    check.needsAttention
      ? [
          ...(check.status === "failed" ? [t("checkStatus.failed")] : []),
          setup("checkAttentionBadge"),
        ].join(" · ")
      : [
          t(`checkStatus.${check.status}`),
          ...(check.late ? [setup("checkLate")] : []),
        ].join(" · ");
  const { audits, pageCheck } = batch;
  return (
    <section
      aria-labelledby={titleId}
      className="bg-background basis-full space-y-3 rounded-lg p-3"
    >
      <h3 id={titleId} className="text-sm font-medium">
        {audits.length ? t("title", { count: audits.length }) : t("pageCheck")}
        <span className="text-muted-foreground font-normal">
          {" · "}
          {/* Spanish agrees the state with the title: one audit or a page check, or several audits. */}
          {t(`state.${batch.state}`, {
            count: batch.failed,
            audits: audits.length || 1,
          })}
        </span>
      </h3>
      {audits.length ? (
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>{t("site")}</TableHead>
              <TableHead>{t("status")}</TableHead>
              <TableHead>{t("issues")}</TableHead>
              <TableHead>
                <span className="sr-only">{t("report")}</span>
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {audits.map((audit) => {
              const { site } = audit;
              return (
                <TableRow key={audit.analysisId}>
                  <TableCell className="max-w-48 whitespace-normal [overflow-wrap:anywhere]">
                    {site}
                  </TableCell>
                  <TableCell>
                    {statusOf(audit)}
                    <SeoBatchTaskLink check={audit} site={site} />
                  </TableCell>
                  <TableCell className="tabular-nums">
                    {issuesOf(audit)}
                  </TableCell>
                  <TableCell className="text-end">
                    <SeoReportFiles
                      model={model}
                      versions={audit.report ? [audit.report] : []}
                      label={t("openReport")}
                      ariaLabel={t("openReportFor", { site })}
                    />
                  </TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      ) : null}
      {pageCheck ? (
        <div className="space-y-1.5">
          <p className="text-muted-foreground text-xs">
            {[t("pageCheck"), statusOf(pageCheck), issuesOf(pageCheck)].join(
              " · ",
            )}
            <SeoBatchTaskLink check={pageCheck} site={t("pageCheck")} />
          </p>
          {pageCheck.pageUrls.length ? (
            <details className="group border-border rounded-md border text-xs">
              <SeoFoldSummary className="text-muted-foreground hover:text-foreground min-h-10 justify-between px-2.5 py-2 font-medium md:min-h-8">
                <span>
                  {runs("pagesChecked", { count: pageCheck.pageUrls.length })}
                </span>
              </SeoFoldSummary>
              <ul className="text-muted-foreground border-border space-y-1 border-t px-2.5 py-2 break-all">
                {pageCheck.pageUrls.map((url) => (
                  <li key={url} title={url}>
                    {url}
                  </li>
                ))}
              </ul>
            </details>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}

/**
 * Compact 1-line inline status/alert strip shown above the tabs ONLY when a batch needs attention,
 * runs multiple sites in parallel, runs late, or failed before the first timeline stop.
 */
export function SeoRunBatchAlertLine({
  batch,
  day,
  onDetails,
}: {
  batch: SeoRunBatch;
  /** The batch's start, when more than one alert shows. */
  day?: string;
  onDetails?: (trigger: HTMLButtonElement) => void;
}) {
  const t = useTranslations("App.Seo.runs.batch");
  const runs = useTranslations("App.Seo.runs");
  const setup = useTranslations("App.Seo.setup");
  const titleId = useId();
  const { audits, pageCheck } = batch;
  const statusOf = (check: SeoRunBatchCheck) =>
    check.needsAttention
      ? [
          ...(check.status === "failed" ? [t("checkStatus.failed")] : []),
          setup("checkAttentionBadge"),
        ].join(" · ")
      : [
          t(`checkStatus.${check.status}`),
          ...(check.late ? [setup("checkLate")] : []),
        ].join(" · ");
  const hasAttention = [...audits, ...(pageCheck ? [pageCheck] : [])].some(
    (check) => check.needsAttention || check.status === "failed",
  );
  return (
    <section
      aria-labelledby={titleId}
      data-testid="seo-run-batch-alert"
      className="flex min-w-0 flex-wrap items-center justify-between gap-x-3 gap-y-1.5 px-3 py-2 text-xs"
    >
      <div className="flex min-w-0 flex-wrap items-center gap-x-2.5 gap-y-1">
        {hasAttention ? (
          <CircleAlert
            aria-hidden
            className="bg-semantic-warning text-semantic-warning-foreground size-4 shrink-0 rounded-full"
          />
        ) : null}
        <h3 id={titleId} className="text-foreground font-medium">
          {day ? `${day} · ` : null}
          {audits.length
            ? t("title", { count: audits.length })
            : t("pageCheck")}
          <span className="text-muted-foreground font-normal">
            {" · "}
            {t(`state.${batch.state}`, {
              count: batch.failed,
              audits: audits.length || 1,
            })}
          </span>
        </h3>
        {audits.map((audit) => (
          <span
            key={audit.analysisId}
            className="text-muted-foreground inline-flex flex-wrap items-center gap-1"
          >
            <span className="text-foreground font-medium">{audit.site}</span>
            {/* The title already states the state of a batch with one audit. */}
            {audits.length > 1 ? <span>· {statusOf(audit)}</span> : null}
            {audit.issues !== null ? (
              <span className="tabular-nums">
                · {t("issueCount", { count: audit.issues })}
              </span>
            ) : null}
            <SeoBatchTaskLink check={audit} site={audit.site} />
          </span>
        ))}
        {pageCheck &&
        (pageCheck.needsAttention ||
          pageCheck.status === "failed" ||
          pageCheck.late ||
          audits.length === 0) ? (
          <span className="text-muted-foreground inline-flex flex-wrap items-center gap-1">
            <span>
              {[
                t("pageCheck"),
                statusOf(pageCheck),
                pageCheck.issues !== null
                  ? t("issueCount", { count: pageCheck.issues })
                  : null,
              ]
                .filter(Boolean)
                .join(" · ")}
            </span>
            <SeoBatchTaskLink check={pageCheck} site={t("pageCheck")} />
          </span>
        ) : null}
      </div>
      {onDetails ? (
        <Button
          size="sm"
          variant="ghost"
          onClick={(event) => onDetails(event.currentTarget)}
        >
          {runs("viewDetails")}
        </Button>
      ) : null}
    </section>
  );
}
