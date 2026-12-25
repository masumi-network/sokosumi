"use client";

import { ExternalLink, Files } from "lucide-react";
import { useTranslations } from "next-intl";
import { useId } from "react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { SEO_RESULT_LOCALE } from "@/i18n/seo-result-messages";
import { seoWorkspaceOwner } from "@/lib/seo/owner";
import { SeoAuditSearchConsole } from "./seo-audit-search-console";
import { SeoConsoleExports } from "./seo-console-exports";
import { SeoField, SeoSelect } from "./seo-form-fields";
import { SeoFoldSummary } from "./seo-shared";
import { SeoSiteEvidence } from "./seo-site-evidence";
import {
  type SeoReportFileProps,
  useSeoReportFiles,
} from "./use-seo-report-files";

export function SeoReportFiles({
  model,
  versions,
  label,
  ariaLabel,
}: SeoReportFileProps & {
  /** The trigger text where the button opens the report of one check. */
  label?: string;
  ariaLabel?: string;
}) {
  const t = useTranslations("App.Seo.reportFiles");
  const title = t("title");
  const trigger = (
    <Button
      size="sm"
      variant="ghost"
      disabled={!versions.length}
      aria-label={ariaLabel}
    >
      <Files aria-hidden />
      {label ?? title}
    </Button>
  );
  if (!versions.length) return trigger;
  return (
    <Dialog>
      <DialogTrigger asChild>{trigger}</DialogTrigger>
      <DialogContent className="max-h-[85dvh] grid-cols-1 overflow-y-auto">
        <DialogHeader className="text-start [&_[data-slot=dialog-title]]:pe-5">
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{t("description")}</DialogDescription>
        </DialogHeader>
        <SeoReportFileSelection model={model} versions={versions} />
      </DialogContent>
    </Dialog>
  );
}

export function SeoReportFileSelection({
  model,
  versions,
  view = "files",
}: SeoReportFileProps & { view?: "files" | "console" }) {
  const t = useTranslations("App.Seo");
  const fileText = useTranslations("Components.DocumentViewer");
  const id = useId();
  const newTabId = useId();
  const {
    taskId,
    options,
    setPicked,
    files,
    error,
    retry,
    refreshing,
    importReport,
    recoverMarkets,
    recoverPageSpeed,
    evidence,
    siteEvidence,
    fullAudit,
    recoverSearch,
    loadProperty,
    recovering,
    recoveryError,
  } = useSeoReportFiles({ model, versions }, view === "files");
  return (
    <>
      {options.length > 1 ? (
        <SeoField id={id} label={t("reportFiles.run")}>
          <SeoSelect
            lang={SEO_RESULT_LOCALE}
            id={id}
            options={options}
            value={taskId}
            onValueChange={setPicked}
          />
        </SeoField>
      ) : (
        <p lang={SEO_RESULT_LOCALE} className="text-muted-foreground text-sm">
          {options[0].label}
        </p>
      )}
      {(model.data.history.evidenceLimited ?? model.data.history.limited) && (
        <p className="text-muted-foreground text-sm">
          {t("reportFiles.historyLimit")}
        </p>
      )}
      {view === "files" ? (
        <>
          {error ? (
            <div role="alert" className="space-y-2">
              <p className="text-muted-foreground text-sm">
                {t(`reportFiles.${error}`)}
              </p>
              {retry ? (
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => void retry()}
                >
                  {t("retry")}
                </Button>
              ) : null}
            </div>
          ) : !files ? (
            <p role="status" className="text-muted-foreground text-sm">
              {t("reportFiles.loading")}
            </p>
          ) : files.length ? (
            <div>
              <span className="sr-only" id={newTabId}>
                {fileText("openInNewTab")}
              </span>
              <ul className="flex flex-wrap gap-2">
                {files.map((file, index) => (
                  <li key={file.id}>
                    <Button
                      size="sm"
                      variant={
                        !importReport && index === 0 ? "default" : "outline"
                      }
                      asChild
                    >
                      <a
                        href={file.url}
                        aria-describedby={newTabId}
                        target="_blank"
                        rel="noopener noreferrer"
                      >
                        {t(`reportFiles.${file.format}`)}
                        <ExternalLink aria-hidden />
                      </a>
                    </Button>
                  </li>
                ))}
              </ul>
            </div>
          ) : (
            <p role="status" className="text-muted-foreground text-sm">
              {t("reportFiles.empty")}
            </p>
          )}
          {!error &&
          files &&
          files.every((file) => file.format === "json") &&
          retry ? (
            <Button
              size="sm"
              variant="outline"
              loading={refreshing}
              onClick={() => void retry()}
            >
              {t("reportFiles.refresh")}
            </Button>
          ) : null}
          {siteEvidence && (
            <details key={taskId} className="min-w-0 rounded-lg border">
              <SeoFoldSummary className="min-h-11 justify-between px-3 py-2 text-sm font-medium">
                {t("reportFiles.crawlDetails")}
              </SeoFoldSummary>
              <div className="border-t p-3">
                <SeoSiteEvidence evidence={siteEvidence} />
              </div>
            </details>
          )}
          {recoverPageSpeed && (
            <Button
              type="button"
              size="sm"
              variant="outline"
              loading={model.pending}
              onClick={() => void recoverPageSpeed()}
            >
              {t("reportFiles.recoverPageSpeed")}
            </Button>
          )}
          {recoverMarkets && (
            <div className="space-y-2">
              <p className="text-muted-foreground text-sm">
                {t("reportFiles.recoverMarketsHelp")}
              </p>
              <Button
                size="sm"
                variant="outline"
                loading={model.pending}
                onClick={() => void recoverMarkets()}
              >
                {t("reportFiles.recoverMarkets")}
              </Button>
            </div>
          )}
          {importReport ? (
            <div className="space-y-2">
              <p className="text-muted-foreground text-sm">
                {t("reportFiles.importHelp")}
              </p>
              <Button
                size="sm"
                loading={model.pending}
                onClick={() => void importReport()}
              >
                {t("reportFiles.import")}
              </Button>
            </div>
          ) : null}
        </>
      ) : (
        <>
          {evidence ? (
            <>
              <SeoAuditSearchConsole evidence={evidence} />
              {evidence.propertyDataExpired && (
                <p className="text-sm text-muted-foreground">
                  {t("reportFiles.propertyDataExpired")}
                </p>
              )}
              {loadProperty && (
                <Button
                  size="sm"
                  variant="outline"
                  loading={recovering}
                  onClick={loadProperty}
                >
                  {t("reportFiles.loadPropertyTotals")}
                </Button>
              )}
              <SeoConsoleExports
                owner={seoWorkspaceOwner(model.data)}
                taskId={taskId}
              />
            </>
          ) : fullAudit || recoverSearch ? (
            <p className="text-muted-foreground text-sm">
              {t("reportFiles.missingSearchConsole")}
            </p>
          ) : null}
          {recoverSearch && (
            <div className="space-y-2">
              <Button
                type="button"
                size="sm"
                variant="outline"
                loading={recovering}
                onClick={recoverSearch}
              >
                {t("reportFiles.recoverSearch")}
              </Button>
            </div>
          )}
          {recoveryError && (
            <p role="alert" className="text-destructive text-sm">
              {t(`reportFiles.${recoveryError}`)}
            </p>
          )}
        </>
      )}
    </>
  );
}
