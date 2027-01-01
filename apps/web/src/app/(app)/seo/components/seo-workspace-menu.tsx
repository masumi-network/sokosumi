"use client";

import {
  Archive,
  ChartNoAxesCombined,
  Files,
  FileText,
  Lightbulb,
  ListPlus,
  MoreHorizontal,
  PencilLine,
  Plus,
  Settings2,
} from "lucide-react";
import { useSearchParams } from "next/navigation";
import { useTranslations } from "next-intl";
import { useId, useRef, useState } from "react";
import { PersonalGithubDialog } from "@/components/personal-github-dialog";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button, buttonVariants } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { useConnectionReturn } from "@/hooks/effects/use-connection-return";
import { SeoGithubDialog } from "./seo-github-dialog";
import { SEO_MENU_ATTRIBUTE, SeoGithubMenuItem } from "./seo-github-suggestion";
import { SeoReportFileSelection } from "./seo-report-files";
import { defaultPlanReport, seoPlanReports } from "./seo-report-plan-model";
import { MIN_PAGES_FOR_SELECTIONS } from "./seo-traffic-overview-model";
import { useArchiveSeoAudit } from "./use-archive-seo-audit";
import {
  type SeoReportFileProps,
  useSeoReportFiles,
} from "./use-seo-report-files";
import type { SeoWorkspaceModel } from "./use-seo-workspace";

/**
 * The PDF of the audit whose plan is in view, as one item of the menu. It mounts with the open menu, so its files
 * load only then. While they load the item waits; a check without a PDF says so. A failed load shows nothing:
 * Report files, above it, offers the retry.
 */
function SeoAuditPdfMenuItem({
  model,
  taskId,
  observedAt,
}: {
  model: SeoReportFileProps["model"];
  taskId: string;
  observedAt: Date;
}) {
  const t = useTranslations("App.Seo");
  const fileText = useTranslations("Components.DocumentViewer");
  const newTabId = useId();
  const { files, error } = useSeoReportFiles(
    {
      model,
      versions: [
        {
          taskId,
          at: observedAt,
          kind: "audit_full",
          canRecover: false,
        },
      ],
    },
    true,
  );
  if (error) return null;
  const pdf = files?.find((file) => file.format === "pdf");
  if (!pdf)
    return (
      <DropdownMenuItem disabled>
        <FileText aria-hidden />
        {files ? t("planMessage.pdfMissing") : t("chat.openPdfShort")}
      </DropdownMenuItem>
    );
  return (
    <>
      <span className="sr-only" id={newTabId}>
        {fileText("openInNewTab")}
      </span>
      <DropdownMenuItem asChild>
        <a
          href={pdf.url}
          aria-describedby={newTabId}
          target="_blank"
          rel="noopener noreferrer"
        >
          <FileText aria-hidden />
          {t("chat.openPdfShort")}
        </a>
      </DropdownMenuItem>
    </>
  );
}

interface SeoArchiveAuditDialogProps {
  auditId: string;
  name: string;
  projectId: string | null;
  onClose: () => void;
  onReturnFocus: () => void;
}

function SeoArchiveAuditDialog({
  auditId,
  name,
  projectId,
  onClose,
  onReturnFocus,
}: SeoArchiveAuditDialogProps) {
  const t = useTranslations("App.Seo");
  const archive = useArchiveSeoAudit(auditId, projectId);
  return (
    <AlertDialog
      open
      onOpenChange={(open) => {
        if (!open && !archive.pending) onClose();
      }}
    >
      <AlertDialogContent
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          onReturnFocus();
        }}
      >
        <AlertDialogHeader className="min-w-0">
          <AlertDialogTitle className="min-w-0 [overflow-wrap:anywhere]">
            {t("audits.archiveTitle", { name })}
          </AlertDialogTitle>
          <AlertDialogDescription>
            {t("audits.archiveDescription")}
          </AlertDialogDescription>
        </AlertDialogHeader>
        {archive.error ? (
          <p role="alert" className="text-destructive text-sm">
            {t(`audits.${archive.error}`)}
          </p>
        ) : null}
        <AlertDialogFooter>
          <AlertDialogCancel disabled={archive.pending}>
            {t("cancel")}
          </AlertDialogCancel>
          <AlertDialogAction
            // Archiving takes the audit off the list: the confirm wears the destructive look, not Cancel's.
            className={buttonVariants({ variant: "destructive" })}
            disabled={archive.error === "archiveUnavailable"}
            loading={archive.pending}
            onClick={(event) => {
              event.preventDefault();
              archive.confirm();
            }}
          >
            {t("audits.archive")}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

export function SeoWorkspaceMenu({
  listProjectId = null,
  model,
  unavailable,
  versions,
}: {
  listProjectId?: string | null;
  versions: SeoReportFileProps["versions"];
  model: SeoReportFileProps["model"] &
    Pick<SeoWorkspaceModel, "setDialog"> &
    Partial<Pick<SeoWorkspaceModel, "pickedPlanId">>;
  unavailable: boolean;
}) {
  const t = useTranslations("App.Seo");
  // The report files of the checks, or the Google results of one: both open from here in one dialog.
  const [fileView, setFileView] = useState<"files" | "console" | null>(null);
  const consoleVersions = versions.filter(
    (v) =>
      v.kind === "audit_full" ||
      model.data.auditSearchConsole?.some((e) => e.taskId === v.taskId) ||
      model.data.auditSearchConsoleRetryTaskIds?.includes(v.taskId),
  );
  const fileVersions = fileView === "console" ? consoleVersions : versions;
  if (fileView && !fileVersions.length) setFileView(null);
  const [githubOpen, setGithubOpen] = useState(false);
  const [confirmingArchive, setConfirmingArchive] = useState(false);
  const manageTrigger = useRef<HTMLButtonElement>(null);
  const { auditId, auditName } = model.data;
  const params = useSearchParams();
  useConnectionReturn(params?.get("connected") ?? null, (provider) => {
    if (provider !== "github" || !auditId || params.get("auditId") !== auditId)
      return;
    const url = new URL(window.location.href);
    url.searchParams.delete("connected");
    window.history.replaceState(null, "", url);
    setGithubOpen(true);
  });
  // The audit of the plan in view, as the Agent tab picks it.
  const planReports = seoPlanReports(model.data);
  const planReport =
    planReports.find((report) => report.id === model.pickedPlanId) ??
    defaultPlanReport(planReports);
  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          {/* The trigger shows only its icon: the run leads the checks card under the header. An icon-only
              control is 40 px below md. */}
          <Button
            ref={manageTrigger}
            variant="ghost"
            size="sm"
            title={t("manage")}
            {...{ [SEO_MENU_ATTRIBUTE]: true }}
            className="max-md:min-h-10 max-md:min-w-10"
          >
            <MoreHorizontal className="size-4" />
            <span className="sr-only">{t("manage")}</span>
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent
          align="end"
          onCloseAutoFocus={(event) => {
            if (confirmingArchive || fileView || githubOpen)
              event.preventDefault();
          }}
        >
          <DropdownMenuLabel className="text-xs font-medium text-muted-foreground">
            {t("menu.connections")}
          </DropdownMenuLabel>
          {consoleVersions.length > 0 && (
            <DropdownMenuItem
              disabled={unavailable}
              onSelect={() => setFileView("console")}
            >
              <ChartNoAxesCombined aria-hidden />
              {t("reportFiles.consoleResults")}
            </DropdownMenuItem>
          )}
          {model.data.availableActions.canSyncMetrics ? (
            <DropdownMenuItem
              disabled={unavailable}
              onSelect={() => model.setDialog("statistics")}
            >
              <Settings2 className="size-4" />
              {t("manageStatistics")}
            </DropdownMenuItem>
          ) : null}
          <SeoGithubMenuItem onSelect={() => setGithubOpen(true)} />
          <DropdownMenuSeparator />
          <DropdownMenuLabel className="text-xs font-medium text-muted-foreground">
            {t("menu.audit")}
          </DropdownMenuLabel>
          {model.data.availableActions.canEdit ? (
            <DropdownMenuItem
              disabled={unavailable}
              onSelect={() => model.setDialog("brief")}
            >
              <PencilLine className="size-4" />
              {t("brief.title")}
            </DropdownMenuItem>
          ) : null}
          <DropdownMenuItem
            disabled={unavailable}
            onSelect={() => model.setDialog("improve")}
          >
            <Lightbulb className="size-4" />
            {t("improve.catalog.title")}
          </DropdownMenuItem>
          {versions.length > 0 ? (
            <DropdownMenuItem
              disabled={unavailable}
              onSelect={() => setFileView("files")}
            >
              <Files aria-hidden />
              {t("reportFiles.title")}
            </DropdownMenuItem>
          ) : null}
          {planReport?.sourceTaskId && !unavailable ? (
            <SeoAuditPdfMenuItem
              model={model}
              taskId={planReport.sourceTaskId}
              observedAt={planReport.observedAt}
            />
          ) : null}
          {model.data.availableActions.canEdit ? (
            <>
              <DropdownMenuSeparator />
              <DropdownMenuLabel className="text-xs font-medium text-muted-foreground">
                {t("pages.title")}
              </DropdownMenuLabel>
              <DropdownMenuItem
                disabled={unavailable}
                onSelect={() => model.setDialog("page")}
              >
                <Plus className="size-4" />
                {t("addPage")}
              </DropdownMenuItem>
              {model.data.pages.length >= MIN_PAGES_FOR_SELECTIONS && (
                <DropdownMenuItem
                  disabled={unavailable}
                  onSelect={() => model.setDialog("scope")}
                >
                  <ListPlus className="size-4" />
                  {t("createScope")}
                </DropdownMenuItem>
              )}
              {model.data.scope.pageIds.length > 0 && (
                <DropdownMenuItem
                  disabled={unavailable}
                  onSelect={() => model.setDialog("page_change")}
                >
                  <PencilLine className="size-4" />
                  {t("pageChange.title")}
                </DropdownMenuItem>
              )}
            </>
          ) : null}
          {auditId ? (
            <>
              <DropdownMenuSeparator />
              <DropdownMenuItem
                variant="destructive"
                onSelect={() => setConfirmingArchive(true)}
              >
                <Archive aria-hidden />
                {t("audits.archive")}
              </DropdownMenuItem>
            </>
          ) : null}
        </DropdownMenuContent>
      </DropdownMenu>
      {githubOpen && !auditId && (
        <PersonalGithubDialog onClose={() => setGithubOpen(false)} />
      )}
      {githubOpen && auditId && (
        <SeoGithubDialog
          key={auditId}
          auditId={auditId}
          onClose={() => setGithubOpen(false)}
          restoreFocus={() => manageTrigger.current?.focus()}
        />
      )}
      {fileView && fileVersions.length > 0 && (
        <Dialog
          open
          onOpenChange={(open) => {
            if (!open) setFileView(null);
          }}
        >
          <DialogContent
            // The Google results have no description; the report files keep theirs.
            {...(fileView === "console"
              ? { "aria-describedby": undefined }
              : {})}
            className="max-h-[85dvh] grid-cols-1 overflow-y-auto overscroll-contain"
            onCloseAutoFocus={(event) => {
              event.preventDefault();
              manageTrigger.current?.focus();
            }}
          >
            <DialogHeader className="text-start [&_[data-slot=dialog-title]]:pe-5">
              <DialogTitle>
                {fileView === "console"
                  ? t("reportFiles.consoleResults")
                  : t("reportFiles.title")}
              </DialogTitle>
              {fileView === "files" ? (
                <DialogDescription>
                  {t("reportFiles.description")}
                </DialogDescription>
              ) : null}
            </DialogHeader>
            <SeoReportFileSelection
              key={fileView}
              model={model}
              versions={fileVersions}
              view={fileView}
            />
          </DialogContent>
        </Dialog>
      )}
      {confirmingArchive && auditId ? (
        <SeoArchiveAuditDialog
          auditId={auditId}
          name={auditName ?? ""}
          projectId={listProjectId}
          onClose={() => setConfirmingArchive(false)}
          onReturnFocus={() => manageTrigger.current?.focus()}
        />
      ) : null}
    </>
  );
}
