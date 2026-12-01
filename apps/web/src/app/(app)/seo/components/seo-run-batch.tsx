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
  const titleId = useId();
  const issuesOf = (check: SeoRunBatchCheck) =>
    check.issues === null
      ? t("noResult")
      : t("issueCount", { count: check.issues });
  const { pageCheck } = batch;
  return (
    <section
      aria-labelledby={titleId}
      className="bg-background basis-full space-y-3 rounded-lg p-3"
    >
      <h4 id={titleId} className="text-sm font-medium">
        {t("title", { count: batch.audits.length })}
        <span className="text-muted-foreground font-normal">
          {" · "}
          {t(`state.${batch.state}`)}
        </span>
      </h4>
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
          {batch.audits.map((audit) => {
            const site = audit.host ?? audit.pageUrls[0] ?? "";
            return (
              <TableRow key={audit.analysisId}>
                <TableCell className="max-w-48 truncate" title={site}>
                  {site}
                </TableCell>
                <TableCell>{t(`checkStatus.${audit.status}`)}</TableCell>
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
      {pageCheck ? (
        <Table>
          <caption className="text-muted-foreground px-2 pb-1 text-start text-xs">
            {[
              t("pageCheck"),
              t(`checkStatus.${pageCheck.status}`),
              issuesOf(pageCheck),
            ].join(" · ")}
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
