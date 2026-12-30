"use client";

import type { ProjectSeoWorkspace } from "@sokosumi/core-client";
import {
  ArrowRight,
  ChevronDown,
  CircleAlert,
  Loader2,
  Play,
  Plus,
  RotateCw,
} from "lucide-react";
import Link from "next/link";
import { useFormatter, useNow, useTranslations } from "next-intl";
import { taskHref } from "@/app/tasks/utils/task-href";
import { StatusBadge } from "@/components/soko-bot/status-badge";
import { Button } from "@/components/ui/button";
import {
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
import { HOLDER_ITEM_CLASS } from "@/components/ui/holder-surface";
import { Progress } from "@/components/ui/progress";
import { getEnvPublicConfig } from "@/config/env.public";
import { cn } from "@/lib/utils";
import { SeoGoogleConnection } from "./seo-google-connection";
import { SeoMarketPreview } from "./seo-market-preview";
import { SeoSetupGoal } from "./seo-setup-goal";
import {
  SEO_DISPATCH_PAUSED_ID,
  type SeoSetup,
  type SeoSetupState,
  seoCheckAttentionNote,
  seoRunAction,
  seoRunningCheck,
  seoRunProgress,
  seoSetupPages,
} from "./seo-setup-model";
import { SEO_GHOST_EDGE_CLASS, SeoPageLink } from "./seo-shared";
import { SeoStep, SeoStepList, type SeoStepMark } from "./seo-steps";
import { useSeoSetupCheck } from "./use-seo-setup-detection";
import { useSeoSetupGoal } from "./use-seo-setup-goal";
import type { SeoWorkspaceModel } from "./use-seo-workspace";

const TITLE_ID = "seo-setup-title";
const MINUTE_MS = 60_000;
const MARK: Record<SeoSetupState, SeoStepMark> = {
  done: "done",
  next: "active",
  running: "busy",
  waiting: "todo",
};

/**
 * Use the worker's current stage and estimated finish when available. Queued and
 * paused Tasks have no countdown.
 */
export function SeoCheckRunning({
  workspace,
}: {
  workspace: ProjectSeoWorkspace;
}) {
  const t = useTranslations("App.Seo");
  const format = useFormatter();
  const now = useNow({ updateInterval: MINUTE_MS });
  const check = seoRunningCheck(workspace);
  const progress = seoRunProgress(workspace, now);
  if (!check || !progress) return null;
  const started = new Date(check.createdAt);
  // The Task waits for its owner (credits, an input, an approval, a sign-in): the check goes on only from there.
  if (check.needsAttention)
    return (
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        {/* The words after it say the same for a screen reader. */}
        <span aria-hidden>
          <StatusBadge tone="warning">
            {t("setup.checkAttentionBadge")}
          </StatusBadge>
        </span>
        <span className="text-muted-foreground text-sm">
          {now.getTime() - started.getTime() < MINUTE_MS
            ? t("setup.checkRequestedNow")
            : t("setup.checkRequested", {
                when: format.relativeTime(started, now),
              })}{" "}
          {/* A rejected report leaves its Task open: only that Task's end frees the slot. */}
          {t(seoCheckAttentionNote(check))}
        </span>
        {check.taskId ? (
          <Link
            href={taskHref({ id: check.taskId, identifier: null, name: "" })}
            className="focus-visible:ring-ring hit-area rounded-sm text-sm underline underline-offset-4 outline-none focus-visible:ring-2"
          >
            {t("openTask")}
          </Link>
        ) : null}
      </div>
    );
  return (
    <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
      {/* The agent panel announces a running check; this badge is its picture. */}
      <span aria-hidden>
        {"starting" in progress && progress.starting ? (
          <span className="inline-flex items-center gap-1.5 text-sm font-medium">
            <Loader2 className="size-4 animate-spin motion-reduce:animate-none" />
            {t("analysis.starting")}
          </span>
        ) : (
          <StatusBadge
            tone={progress.queued ? "neutral" : "working"}
            live={!progress.queued}
          >
            {progress.queued ? t("runs.queued") : t("setup.checkRunningBadge")}
          </StatusBadge>
        )}
      </span>
      <span className="text-muted-foreground text-sm">
        {progress.stage && progress.share !== null ? (
          <span className="text-foreground font-medium tabular-nums">
            {Math.round(progress.share * 100)}% ·{" "}
            {t(`setup.stage.${progress.stage}`)}
          </span>
        ) : now.getTime() - started.getTime() < MINUTE_MS ? (
          t(
            progress.queued
              ? "setup.checkRequestedNow"
              : "setup.checkStartedNow",
          )
        ) : (
          t(progress.queued ? "setup.checkRequested" : "setup.checkStarted", {
            when: format.relativeTime(started, now),
          })
        )}
        {progress.stage ? (
          <span className="whitespace-nowrap">
            {progress.minutesLeft
              ? ` · ${t("runs.left", { minutes: progress.minutesLeft })}`
              : progress.late
                ? ` · ${t("runs.late")}`
                : null}
          </span>
        ) : progress.minutesLeft ? (
          ` ${t("setup.checkLeft", { minutes: progress.minutesLeft })}`
        ) : progress.late ? (
          ` ${t("setup.checkLate")}`
        ) : null}
      </span>
      {/* A long wait needs a place to look: the Task shows what the agent does now. */}
      {check.taskId && (progress.late || progress.stage === "checkingCost") ? (
        <Link
          href={taskHref({ id: check.taskId, identifier: null, name: "" })}
          className="focus-visible:ring-ring hit-area rounded-sm text-sm underline underline-offset-4 outline-none focus-visible:ring-2"
        >
          {t("openTask")}
        </Link>
      ) : null}
      {progress.share === null ? null : (
        // A line of its own under the words, as wide as a short sentence.
        <Progress
          aria-label={t("setup.checkProgress")}
          value={Math.round(progress.share * 100)}
          className="h-1 max-w-64 basis-full"
        />
      )}
    </div>
  );
}

/** First run of an Audit: add a page, then run the first check. One step has the primary button. */
export function SeoSetupCard({
  model,
  setup,
}: {
  model: SeoWorkspaceModel;
  setup: SeoSetup;
}) {
  const t = useTranslations("App.Seo");
  const pages = seoSetupPages(model.data);
  const checking = useSeoSetupCheck(model);
  // The widest check this workspace can run on these pages: the first result is the full one where it can be.
  const run = seoRunAction(model.data);
  const full = run?.kind === "audit_full";
  const pausedReason =
    // A paused dispatch blocks a new check while one runs, too: the disabled button keeps its reason.
    (setup.check === "next" || setup.check === "running") &&
    !model.data.availableActions.canRequestAnalysis
      ? t(
          getEnvPublicConfig().NEXT_PUBLIC_VERCEL_ENV === "preview"
            ? "setup.pausedPreviewReason"
            : "setup.pausedReason",
        )
      : null;
  const goalPage = model.data.pages.find(
    (page) => page.id === model.setupGoalPageId,
  );
  const goal = useSeoSetupGoal(model, goalPage?.id ?? "", full);
  const addPage = (
    <Button
      size="sm"
      variant={setup.page === "done" ? "ghost" : "default"}
      className={setup.page === "done" ? SEO_GHOST_EDGE_CLASS : undefined}
      onClick={() => model.setDialog("page")}
    >
      <Plus />
      {t("addPage")}
    </Button>
  );
  return (
    <section
      aria-labelledby={TITLE_ID}
      // The same inset as the rows under it, so both columns of marks line up.
      className={cn(HOLDER_ITEM_CLASS, "content-rise space-y-6 p-4")}
      data-testid="seo-setup"
    >
      <h3 id={TITLE_ID} className="text-lg font-semibold">
        {t("setup.title")}
      </h3>
      <SeoStepList label={t("setup.steps")}>
        <SeoStep
          index={1}
          heading="h4"
          // No rail below the first step while neither later step shows.
          last={setup.page !== "done" && setup.check === "waiting"}
          mark={MARK[setup.page]}
          doneLabel={t("setup.done")}
          expandable={setup.page === "done"}
          title={
            setup.page === "done" ? (
              <CollapsibleTrigger asChild>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className={cn(
                    SEO_GHOST_EDGE_CLASS,
                    "group -my-1 h-auto min-h-10 max-w-full text-start text-base font-medium whitespace-normal wrap-anywhere",
                  )}
                >
                  {t("setup.pageCount", { count: pages.length })}
                  <ChevronDown
                    aria-hidden
                    className="size-3.5 group-data-[state=open]:rotate-180"
                  />
                </Button>
              </CollapsibleTrigger>
            ) : (
              t("setup.page")
            )
          }
          body={
            setup.page === "done" ? (
              <CollapsibleContent>
                <ul className="space-y-1.5 py-1">
                  {pages.map((page) => (
                    <li key={page.id}>
                      <SeoPageLink url={page.url} />
                    </li>
                  ))}
                </ul>
                {addPage}
              </CollapsibleContent>
            ) : (
              t("setup.pageBody")
            )
          }
        >
          {setup.page !== "done" && addPage}
        </SeoStep>
        {setup.page === "done" ? (
          <SeoStep
            index={2}
            heading="h4"
            last={setup.check === "waiting"}
            // One current step: a check that waits for its owner is it, and the optional Google step waits beside it.
            mark={
              (setup.connection === "done" && !model.googleConnected) ||
              (run?.needsAttention && setup.connection === "next")
                ? "todo"
                : MARK[setup.connection]
            }
            doneLabel={t("setup.done")}
            title={t(
              setup.connection === "done"
                ? "statistics.title"
                : "setup.googleTitle",
            )}
            body={
              setup.connection === "next" ? t("setup.googleBody") : undefined
            }
          >
            {setup.connection === "waiting" ? null : (
              <div className="@container flex min-w-0 flex-col gap-3 max-sm:-ms-12">
                <div
                  className="flex min-w-0 flex-col items-start gap-1"
                  hidden={checking === "connections.checking"}
                >
                  <SeoGoogleConnection
                    onSettings={() => model.openStatistics("search_console")}
                  />
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    className={cn(SEO_GHOST_EDGE_CLASS, "max-md:min-h-10")}
                    onClick={() => model.openStatistics()}
                  >
                    {t("webAnalytics.connect")}
                  </Button>
                  {setup.check === "waiting" && goalPage && !checking ? (
                    <SeoMarketPreview
                      model={model}
                      connecting
                      editable={full}
                      goal={goal}
                    />
                  ) : null}
                </div>
                {checking && (
                  <div className="grid w-full max-w-sm gap-2">
                    <p role="status" className="text-muted-foreground text-sm">
                      {t(checking)}
                    </p>
                    <Progress
                      aria-label={t(checking)}
                      value={null}
                      className="bg-muted h-1"
                      indicatorClassName="animate-button-loading-sweep w-2/5 rounded-full motion-reduce:animate-none motion-reduce:transform-none!"
                    />
                  </div>
                )}
                {setup.connection === "next" ? (
                  <div className="flex flex-col gap-2 @min-[26rem]:flex-row @min-[26rem]:flex-wrap">
                    {!checking &&
                    setup.check === "waiting" &&
                    goalPage &&
                    model.retryPageRead ? (
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        className="h-auto min-h-10 max-w-full py-1.5 whitespace-normal @min-[26rem]:min-h-8"
                        onClick={model.retryPageRead}
                      >
                        <RotateCw aria-hidden />
                        {t("analysis.retryDetection")}
                      </Button>
                    ) : null}
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      className="h-auto min-h-10 max-w-full py-1.5 whitespace-normal @min-[26rem]:min-h-8"
                      disabled={Boolean(checking)}
                      onClick={model.skipGoogleSetup}
                    >
                      {t("setup.skipGoogle")}
                      <ArrowRight aria-hidden className="rtl:rotate-180" />
                    </Button>
                  </div>
                ) : null}
              </div>
            )}
          </SeoStep>
        ) : null}
        {setup.check !== "waiting" ? (
          <SeoStep
            index={3}
            heading="h4"
            last
            mark={
              run?.needsAttention
                ? "active"
                : run?.queued && !full
                  ? "todo"
                  : MARK[setup.check]
            }
            title={t(full ? "setup.audit" : "setup.check")}
            body={
              setup.failed ? (
                // The failure sits on the step whose button runs the check again.
                <span className="text-destructive flex items-start gap-1.5">
                  <CircleAlert className="mt-0.5 size-4 shrink-0" />
                  {t("setup.checkFailed")}
                </span>
              ) : // The line under the button says the Task waits for its owner: the step says it once.
              run?.needsAttention ? null : (
                // A step that waits is a title only: the step before it has the action.
                // Waiting steps are now hidden until the preceding step completes.
                t(
                  run?.queued
                    ? full
                      ? "analysis.confirmed"
                      : "setup.checkQueued"
                    : setup.check === "running"
                      ? "setup.checkRunning"
                      : full
                        ? "setup.auditBody"
                        : "setup.checkBody",
                )
              )
            }
          >
            {/* Core saves a page goal for a full audit or a page check only: the Light audit runs from the button. */}
            {goalPage && !run?.running && run?.kind !== "audit_light" ? (
              <SeoSetupGoal
                key={`${model.setupScopeKey}:${run?.kind ?? "paused"}`}
                model={model}
                goal={goal}
                page={goalPage}
                full={full}
              />
            ) : !run ? null : (
              <div className="flex flex-wrap items-center gap-2">
                {/* The button stays while its check runs, so keyboard focus stays too. A check in flight does not hold back
                    another, so the button names the check it starts; the badge beside it says what runs. A paused
                    dispatch disables it in place and points to the reason, so focus stays on a pause as well. */}
                <Button
                  size="sm"
                  variant={setup.check === "next" ? "primary" : "outline"}
                  // Not the disabled attribute: that drops focus from the button.
                  aria-disabled={!run.ready || undefined}
                  aria-describedby={
                    pausedReason ? SEO_DISPATCH_PAUSED_ID : undefined
                  }
                  className="h-auto min-h-8 max-w-full py-1.5 whitespace-normal wrap-anywhere aria-disabled:cursor-not-allowed aria-disabled:opacity-50"
                  onClick={() => {
                    if (run.ready) model.openAnalysis(run.kind);
                  }}
                >
                  {setup.failed ? <RotateCw /> : <Play />}
                  {t(run.label)}
                </Button>
                <SeoCheckRunning workspace={model.data} />
              </div>
            )}
            {/* The free first check failed: the full audit is the primary, and the free retry stays beside it. */}
            {run?.ready && run.retriesFreeFirstCheck ? (
              <Button
                size="sm"
                variant="outline"
                onClick={() => model.openAnalysis("page_check")}
              >
                <RotateCw />
                {t("retryPageCheck")}
              </Button>
            ) : null}
            {pausedReason ? (
              // The reason sits right above the button it blocks; its description is the same text.
              <div className="space-y-2">
                <p
                  id={SEO_DISPATCH_PAUSED_ID}
                  role="status"
                  className="text-muted-foreground max-w-prose text-sm"
                >
                  {pausedReason}
                </p>
                {/* A check in flight keeps its run button above, disabled in place: no second start. */}
                {run ? null : (
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    aria-disabled="true"
                    aria-describedby={SEO_DISPATCH_PAUSED_ID}
                    className="bg-muted text-muted-foreground hover:bg-muted hover:text-muted-foreground cursor-not-allowed"
                  >
                    <Play />
                    {t("setup.pausedStart")}
                  </Button>
                )}
              </div>
            ) : null}
          </SeoStep>
        ) : null}
      </SeoStepList>
    </section>
  );
}
