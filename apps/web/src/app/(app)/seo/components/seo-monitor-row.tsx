"use client";

import type { ProjectSeoMonitor } from "@sokosumi/core-client";
import { TriangleAlert } from "lucide-react";
import Link from "next/link";
import { useTranslations } from "next-intl";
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
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import { Button, buttonVariants } from "@/components/ui/button";
import { SeoDate } from "./seo-date";
import { SEO_MAX_MONITOR_RUNS } from "./seo-form-model";
import { SeoMonitorChange } from "./seo-monitor-change";
import { seoMonitorPagesDiffer, seoMonitorRunsLeft } from "./seo-monitor-model";
import { useSeoMonitorPlanText } from "./seo-monitor-text";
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
  const analysis = useTranslations("App.Seo.analysis");
  const tooltips = useTranslations("App.Seo.tooltips");
  const scheduleT = useTranslations("App.Tasks.Schedules");
  const planText = useSeoMonitorPlanText();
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
  return (
    <li
      className="space-y-2 py-3 first:pt-0 last:pb-0"
      data-testid="seo-monitor"
      id={`seo-monitor-${monitor.id}`}
    >
      <div className="flex flex-wrap items-start justify-between gap-x-3 gap-y-1">
        <div className="min-w-0 max-w-prose space-y-0.5 text-sm wrap-anywhere">
          <p>{plan}</p>
          <p className="text-muted-foreground text-xs">
            {savedPages.join(" · ")}
          </p>
        </div>
        <SeoState tooltip={stateTooltip}>
          {scheduleT.has(`state.${monitor.state}`)
            ? scheduleT(`state.${monitor.state}`)
            : monitor.state}
        </SeoState>
      </div>
      <dl className="text-muted-foreground grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5 text-xs">
        {ended ? null : (
          <>
            <dt>{t("next")}</dt>
            <dd>
              {monitor.state === "PAUSED" ? (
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
        <dt>{t("last")}</dt>
        <dd>
          {monitor.lastRun ? (
            <>
              {t(`lastStatus.${monitor.lastRun.status}`)},{" "}
              <SeoDate
                value={monitor.lastRun.at}
                timeZone={monitor.rule.timezone}
              />
            </>
          ) : (
            t("noRunYet")
          )}
        </dd>
        <dt>{t("left")}</dt>
        <dd>
          {runsLeft !== null ? (
            t("leftCount", { count: runsLeft })
          ) : monitor.rule.endsOn ? (
            <>
              {t("leftUntil")}{" "}
              <SeoDate
                value={monitor.rule.endsOn}
                timeZone={monitor.rule.timezone}
              />
            </>
          ) : (
            t("leftUntilStopped")
          )}
        </dd>
      </dl>
      <SeoMonitorChange change={monitor.change} />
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
              {monitor.isOwner ? (
                <Button
                  size="sm"
                  variant="outline"
                  loading={row.busy === "runNow"}
                  disabled={row.pending && row.busy !== "runNow"}
                  onClick={() => void row.runNow()}
                >
                  {t("runNow")}{" "}
                  {/* A press starts the check at once, so its least price stands on the button. */}
                  {monitor.minimumCredits ? (
                    <span className="text-muted-foreground font-normal">
                      {analysis("fromCredits", {
                        credits: monitor.minimumCredits,
                      })}
                    </span>
                  ) : null}
                </Button>
              ) : null}
              <Button
                size="sm"
                variant="ghost"
                loading={row.busy === "pause" || row.busy === "resume"}
                disabled={
                  row.pending && row.busy !== "pause" && row.busy !== "resume"
                }
                onClick={() =>
                  void row.changeState(
                    monitor.state === "PAUSED" ? "resume" : "pause",
                  )
                }
              >
                {t(monitor.state === "PAUSED" ? "resume" : "pause")}
              </Button>
              {monitor.isOwner ? (
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={row.pending}
                  onClick={row.startEdit}
                >
                  {t("edit")}
                </Button>
              ) : null}
              <AlertDialog>
                <AlertDialogTrigger asChild>
                  <Button
                    size="sm"
                    variant="ghost"
                    loading={row.busy === "end"}
                    disabled={row.pending && row.busy !== "end"}
                  >
                    {t("end")}
                  </Button>
                </AlertDialogTrigger>
                <AlertDialogContent className="max-h-[90dvh] overflow-y-auto overscroll-contain">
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
          ) : null}
          <Link
            href={`/schedules/${encodeURIComponent(monitor.id)}`}
            className="text-muted-foreground hover:text-foreground focus-visible:ring-ring focus-visible:ring-offset-background rounded-sm py-1 text-xs underline underline-offset-4 outline-none focus-visible:ring-2 focus-visible:ring-offset-2"
          >
            {t("manage")}
          </Link>
        </div>
      )}
    </li>
  );
}
