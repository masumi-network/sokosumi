"use client";

import { useTranslations } from "next-intl";
import { useId } from "react";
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
import type { SeoReportFileProps } from "./use-seo-report-files";

/**
 * The checks one request started together: a row per full audit with its site, status, issues and report, then the
 * pages the free page check read.
 */
export function SeoRunBatchSummary({
  batch,
  model,
  versions,
}: {
  batch: SeoRunBatch;
  model: SeoReportFileProps["model"];
  versions: SeoReportFileProps["versions"];
}) {
  const t = useTranslations("App.Seo.runs.batch");
  const setup = useTranslations("App.Seo.setup");
  const titleId = useId();
  const issuesOf = (check: SeoRunBatchCheck) =>
    check.issues !== null
      ? t("issueCount", { count: check.issues })
      : check.status === "requested" || check.status === "running"
        ? t("noResultYet")
        : t("noResult");
  // Core still waits for a late check: it keeps its status and the card says it takes long.
  const statusOf = (check: SeoRunBatchCheck) =>
    [
      t(`checkStatus.${check.status}`),
      ...(check.late ? [setup("checkLate")] : []),
    ].join(" · ");
  const { audits, pageCheck } = batch;
  return (
    <section
      aria-labelledby={titleId}
      className="bg-background basis-full space-y-3 rounded-lg p-3"
    >
      <h4 id={titleId} className="text-sm font-medium">
        {audits.length ? t("title", { count: audits.length }) : t("pageCheck")}
        <span className="text-muted-foreground font-normal">
          {" · "}
          {/* Spanish agrees the state with the title: one audit or a page check, or several audits. */}
          {t(`state.${batch.state}`, {
            count: batch.failed,
            audits: audits.length || 1,
          })}
        </span>
      </h4>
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
                  <TableCell className="max-w-48 truncate" title={site}>
                    {site}
                  </TableCell>
                  <TableCell>{statusOf(audit)}</TableCell>
                  <TableCell>{issuesOf(audit)}</TableCell>
                  <TableCell className="text-end">
                    <SeoReportFiles
                      model={model}
                      versions={versions.filter(
                        (version) => version.taskId === audit.taskId,
                      )}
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
        <Table className="caption-top">
          <caption className="text-muted-foreground px-2 pb-1 text-start text-xs">
            {[t("pageCheck"), statusOf(pageCheck), issuesOf(pageCheck)].join(
              " · ",
            )}
          </caption>
          <TableHeader>
            <TableRow>
              <TableHead>{t("page")}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {pageCheck.pageUrls.map((url) => (
              <TableRow key={url}>
                <TableCell
                  className="max-w-64 truncate sm:max-w-md"
                  title={url}
                >
                  {url}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      ) : null}
    </section>
  );
}
