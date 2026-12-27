"use client";

import type { ProjectSeoMonitor } from "@sokosumi/core-client";
import { TriangleAlert } from "lucide-react";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { useRef, useState } from "react";
import { TaskScheduleWhen } from "@/app/tasks/components/task-schedule-when";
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
  DropdownMenuItem,
  DropdownMenuSeparator,
} from "@/components/ui/dropdown-menu";
import { SeoDate } from "./seo-date";
import { SEO_MAX_MONITOR_RUNS } from "./seo-form-model";
import { SeoMonitorChange } from "./seo-monitor-change";
import { seoMonitorPagesDiffer, seoMonitorRunsLeft } from "./seo-monitor-model";
import {
  useSeoMonitorPlanText,
  useSeoMonitorWhenText,
} from "./seo-monitor-text";
import { SeoRowMenu } from "./seo-row-menu";
import { SeoSearchConsoleWarning } from "./seo-search-console-warning";
import { SeoState } from "./seo-shared";
import { savedSeoStatistics } from "./seo-statistics-model";
import { useSeoMonitor } from "./use-seo-monitor";
import type { SeoWorkspaceModel } from "./use-seo-workspace";

/** One monitor: its plan, its last result, what changed, and the commands the reader may give it. */
export function SeoMonitorRow({
  model,
  monitor,
}: {
  model: SeoWorkspaceModel;
  monitor: ProjectSeoMonitor;
}) {
  const t = useTranslations("App.Seo.monitor");
  const seo = useTranslations("App.Seo");
  const tooltips = useTranslations("App.Seo.tooltips");
  const scheduleT = useTranslations("App.Tasks.Schedules");
  const planText = useSeoMonitorPlanText();
  const whenText = useSeoMonitorWhenText();
  const [ending, setEnding] = useState(false);
  const menu = useRef<HTMLButtonElement>(null);
  const savedPages = monitor.pageIds.map(
    (id) =>
      model.data.pages.find((page) => page.id === id)?.url ??
      t("pageUnavailable"),
  );
  const plan = planText(monitor);
  const row = useSeoMonitor(model, monitor);
  const canEdit = model.data.availableActions.canEdit;
  const ended = monitor.state === "ENDED";
  const runsLeft = seoMonitorRunsLeft(monitor);
  const paused = monitor.state === "PAUSED";
  const { endsOn } = monitor.rule;
  // Core stores a light audit as a custom check; only the audit has a least price.
  const title =
    monitor.kind === "audit_lite" && monitor.minimumCredits
      ? seo("runMenu.lightAudit")
      : seo(`analysis.${monitor.kind}`);
  const pagesDiffer =
    !ended && seoMonitorPagesDiffer(monitor, model.data.scope.pageIds);
  const stateTooltip =
    monitor.state === "ACTIVE"
      ? tooltips("monitorActive")
      : monitor.state === "PAUSED"
        ? tooltips("monitorPaused")
        : monitor.state === "ENDED"
          ? tooltips("monitorEnded")
          : undefined;
  const taskSchedule = `/schedules/${encodeURIComponent(monitor.id)}`;
  return (
    <li
      className="space-y-2 py-3 first:pt-0 last:pb-0"
      data-testid="seo-monitor"
      id={`seo-monitor-${monitor.id}`}
    >
      <div className="flex items-start justify-between gap-x-3">
        <div className="min-w-0 max-w-prose space-y-0.5 text-sm wrap-anywhere">
          <h4 className="font-medium">{title}</h4>
          <p className="first-letter:uppercase">{whenText(monitor.rule)}</p>
          <p className="text-muted-foreground text-xs">
            {savedPages.join(" · ")}
          </p>
        </div>
        <div className="flex items-center gap-1">
          <SeoState tooltip={stateTooltip}>
            {scheduleT.has(`state.${monitor.state}`)
              ? scheduleT(`state.${monitor.state}`)
              : monitor.state}
          </SeoState>
          {canEdit && !ended && !row.editing ? (
            <SeoRowMenu
              label={t("more")}
              triggerRef={menu}
              loading={row.busy === "pause" || row.busy === "end"}
            >
              {paused ? null : (
                <DropdownMenuItem
                  disabled={row.pending}
                  onSelect={() => void row.changeState("pause")}
                >
                  {t("pause")}
                </DropdownMenuItem>
              )}
              <DropdownMenuItem asChild>
                <Link href={taskSchedule}>{t("manage")}</Link>
              </DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuItem
                variant="destructive"
                disabled={row.pending}
                onSelect={() => setEnding(true)}
              >
                {t("end")}
              </DropdownMenuItem>
            </SeoRowMenu>
          ) : null}
        </div>
      </div>
      <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-xs [&_dt]:text-muted-foreground">
        {ended ? null : (
          <>
            <dt>{t("next")}</dt>
            <dd>
              {paused ? (
                t("pausedNext")
              ) : (
                <SeoDate
                  value={monitor.nextRunAt}
                  timeZone={monitor.rule.timezone}
                />
              )}
            </dd>
          </>
        )}
        {monitor.lastRun ? (
          <>
            <dt>{t("last")}</dt>
            <dd>
              {t(`lastStatus.${monitor.lastRun.status}`)},{" "}
              <SeoDate
                value={monitor.lastRun.at}
                timeZone={monitor.rule.timezone}
              />
            </dd>
          </>
        ) : null}
        {/* A schedule without an end needs no line: the menu ends it. */}
        {!ended && runsLeft !== null ? (
          <>
            <dt>{t("left")}</dt>
            <dd>{t("leftCount", { count: runsLeft })}</dd>
          </>
        ) : !ended && endsOn ? (
          <>
            <dt>{t("endsOn")}</dt>
            <dd>
              <SeoDate value={endsOn} timeZone={monitor.rule.timezone} day />
            </dd>
          </>
        ) : null}
        {!ended && monitor.minimumCredits ? (
          <>
            <dt>{t("price")}</dt>
            <dd>
              {seo("analysis.fromCredits", { credits: monitor.minimumCredits })}
            </dd>
          </>
        ) : null}
      </dl>
      {monitor.lastRun ? <SeoMonitorChange change={monitor.change} /> : null}
      {row.warning && monitor.isOwner && !ended && canEdit ? (
        <SeoSearchConsoleWarning
          reason={row.warning}
          mode="manualRun"
          model={{
            ...model,
            data: {
              ...model.data,
              searchConsolePropertyId: undefined,
              scope: {
                ...model.data.scope,
                id: null,
                version: monitor.scopeVersion,
                pageIds: monitor.pageIds,
              },
            },
          }}
          onClose={row.cancelRun}
          onRetry={(id) => {
            const analyticsPropertyId = savedSeoStatistics(
              model.data.metrics,
              "ga4",
            )?.propertyId;
            void row.runNow(
              id
                ? {
                    searchConsolePropertyId: id,
                    ...(analyticsPropertyId && { analyticsPropertyId }),
                  }
                : undefined,
            );
          }}
          onLimited={() => void row.runNow({ allowLimitedAudit: true })}
        />
      ) : null}
      {pagesDiffer ? (
        <p className="flex items-start gap-1.5 text-xs">
          <TriangleAlert
            aria-hidden
            className="text-status-warning mt-0.5 size-3.5 shrink-0"
          />
          {t("pagesDiffer", { count: monitor.pageIds.length })}
        </p>
      ) : null}
      {row.editing && row.when && !ended ? (
        <div className="bg-muted space-y-3 rounded-lg p-3">
          <TaskScheduleWhen
            value={row.when}
            onChange={row.setWhen}
            storedCron={monitor.rule.expr}
            maxRunCount={SEO_MAX_MONITOR_RUNS}
          />
          {row.tooOften ? (
            <p role="alert" className="text-destructive text-xs">
              {t("onceADay")}
            </p>
          ) : null}
          {row.belowReleased ? (
            <p role="alert" className="text-destructive text-xs">
              {t("belowReleased", { count: monitor.releasedCount })}
            </p>
          ) : null}
          <div className="flex flex-wrap gap-2">
            <Button
              size="sm"
              loading={row.busy === "save"}
              disabled={!row.canSave || (row.pending && row.busy !== "save")}
              onClick={() => void row.save()}
            >
              {t("saveRule")}
            </Button>
            <Button
              size="sm"
              variant="ghost"
              disabled={row.pending}
              onClick={row.cancelEdit}
            >
              {t("cancel")}
            </Button>
          </div>
        </div>
      ) : (
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          {canEdit && !ended ? (
            <>
              {/* Pausing is rare and sits in the menu; a paused schedule asks to be resumed. */}
              {paused ? (
                <Button
                  size="sm"
                  variant="outline"
                  loading={row.busy === "resume"}
                  disabled={row.pending && row.busy !== "resume"}
                  onClick={() => void row.changeState("resume")}
                >
                  {t("resume")}
                </Button>
              ) : null}
              {monitor.isOwner ? (
                <>
                  <Button
                    size="sm"
                    variant={paused ? "ghost" : "outline"}
                    loading={row.busy === "runNow"}
                    disabled={row.pending && row.busy !== "runNow"}
                    onClick={() => void row.runNow()}
                  >
                    {t("runNow")}
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={row.pending}
                    onClick={row.startEdit}
                  >
                    {t("edit")}
                  </Button>
                </>
              ) : null}
              <AlertDialog open={ending} onOpenChange={setEnding}>
                <AlertDialogContent
                  className="max-h-[90dvh] overflow-y-auto overscroll-contain"
                  onCloseAutoFocus={(event) => {
                    event.preventDefault();
                    menu.current?.focus();
                  }}
                >
                  <AlertDialogHeader className="text-start">
                    <AlertDialogTitle>{t("endTitle")}</AlertDialogTitle>
                    <AlertDialogDescription asChild>
                      <div className="space-y-2 wrap-anywhere">
                        <p>{plan}</p>
                        <p className="max-h-[25dvh] overflow-y-auto overscroll-contain">
                          {savedPages.join(" · ")}
                        </p>
                        <p className="text-foreground">{t("endBody")}</p>
                      </div>
                    </AlertDialogDescription>
                  </AlertDialogHeader>
                  <AlertDialogFooter>
                    <AlertDialogCancel>{t("cancel")}</AlertDialogCancel>
                    <AlertDialogAction
                      loading={row.busy === "end"}
                      className={buttonVariants({ variant: "destructive" })}
                      onClick={() => void row.changeState("end")}
                    >
                      {t("endConfirm")}
                    </AlertDialogAction>
                  </AlertDialogFooter>
                </AlertDialogContent>
              </AlertDialog>
            </>
          ) : (
            <Link
              href={taskSchedule}
              className="text-muted-foreground hover:text-foreground focus-visible:ring-ring focus-visible:ring-offset-background rounded-sm py-1 text-xs underline underline-offset-4 outline-none focus-visible:ring-2 focus-visible:ring-offset-2"
            >
              {t("manage")}
            </Link>
          )}
        </div>
      )}
    </li>
  );
}
