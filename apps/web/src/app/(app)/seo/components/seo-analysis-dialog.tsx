"use client";

import {
  SEO_FULL_AUDIT_CREDITS,
  SEO_LIGHT_AUDIT_MIN_CREDITS,
} from "@sokosumi/utils";
import {
  CalendarClock,
  ChevronDown,
  Loader2,
  Play,
  Search,
} from "lucide-react";
import { useNow, useTranslations } from "next-intl";
import { useId, useRef, useState } from "react";
import { TaskScheduleWhen } from "@/app/tasks/components/task-schedule-when";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";

import { TaskScheduleEndsMode } from "@/lib/types/task-schedule";
import { cn } from "@/lib/utils";
import { useAnalysisFocus, useSeoAnalysisFields } from "./seo-analysis-fields";
import {
  seoAnalysisOptionsStorageKey,
  seoFreeAnalysisMarket,
} from "./seo-analysis-market-model";
import {
  type SeoAnalysisLimits,
  SeoAnalysisPrice,
  SeoAnalysisSummary,
  SeoFullAuditOptionsButton,
  SeoFullAuditScopeNote,
} from "./seo-analysis-summary";
import { SeoAuditAnalyticsField } from "./seo-audit-analytics";
import { SeoBriefDialog } from "./seo-brief-dialog";
import { SeoBriefControl, SeoBriefDetails } from "./seo-brief-summary";
import { SeoFocusPages } from "./seo-focus-pages";
import { SeoField, SeoSelect } from "./seo-form-fields";
import {
  SEO_ANALYSIS_MODULES,
  SEO_DEVICES,
  SEO_MAX_MONITOR_RUNS,
  SEO_MAX_PAGES,
  seoAnalysisMaxCredits,
  seoScopePage,
} from "./seo-form-model";
import { SeoMarketAlternatives } from "./seo-market-preview";
import { seoMarketSuggestions } from "./seo-market-suggestions";
import { RankingExtras, useRankingExtras } from "./seo-ranking-extras";
import {
  revealFocused,
  SEO_SCROLL_DIALOG_BODY_CLASS,
  SEO_SCROLL_DIALOG_CLASS,
  SEO_SCROLL_DIALOG_FOOTER_CLASS,
} from "./seo-scroll-dialog";
import { SeoSearchConsoleWarning } from "./seo-search-console-warning";
import { SeoMarketStatus } from "./seo-setup-review";
import { SeoSitemapInput } from "./seo-sitemap-input";
import { useSeoAnalysisForm } from "./use-seo-analysis";
import { useSeoAnalysisMarket } from "./use-seo-analysis-market";
import { useSeoSetupDetection } from "./use-seo-setup-detection";
import type { SeoWorkspaceModel } from "./use-seo-workspace";

const OPTIONS_ID = "seo-analysis-options";
/** The repeats of a new schedule of checks. */
const SEO_MONITOR_REPEATS = ["weekly", "monthly"] as const;
/** The ends of a new schedule: after its runs (the default), or never. */
const SEO_MONITOR_ENDS = [
  TaskScheduleEndsMode.AFTER,
  TaskScheduleEndsMode.NEVER,
] as const;
export function SeoAnalysisDialog({
  model,
  monitor = false,
}: {
  model: SeoWorkspaceModel;
  monitor?: boolean;
}) {
  const t = useTranslations("App.Seo");
  const form = useSeoAnalysisForm(model, monitor);
  const formElement = useRef<HTMLFormElement>(null);
  const scheduleElement = useRef<HTMLDivElement>(null);
  const formId = useId();
  const validationErrorId = useId();
  useAnalysisFocus(form, formElement, scheduleElement);
  const [editingBrief, setEditingBrief] = useState(false);
  const optionsKey = seoAnalysisOptionsStorageKey(
    model.viewerKey,
    form.workspace,
  );

  const full = form.kind === "audit_full";
  const oneOffFull = full && !monitor;
  const light = form.light;
  const custom = form.kind === "audit_lite";
  const focused = form.kind === "rankings" || form.kind === "links";
  const picksDevices = (focused || custom) && form.wantsKeywords;
  const wantsMarket = focused || full || picksDevices;
  const noService = !form.serviceAvailable;
  // An opener named a check these pages or this service cannot run: the form says so and sends nothing.
  const blocked = noService || form.refused;
  const auditedPage = form.focusPlan
    ? form.workspace.pages.find((page) => page.id === form.focusPageIds[0])
    : seoScopePage(form.workspace);
  // A request that names focus pages runs an audit per site, so no one sitemap fits it.
  const sitemapSeed =
    full &&
    !form.sendsFocus &&
    form.workspace.scope.pageIds.length < SEO_MAX_PAGES
      ? auditedPage?.url
      : undefined;
  const hasOptions = wantsMarket || Boolean(sitemapSeed) || monitor;
  const { detected, detecting } = useSeoSetupDetection(
    model,
    full ? auditedPage?.id : undefined,
  );
  const now = useNow();
  const pageGoal =
    form.reviewGoal?.pageId === auditedPage?.id ? form.reviewGoal : null;
  const markets = seoMarketSuggestions(
    form.workspace,
    detected,
    auditedPage?.url,
    now.valueOf(),
    model.statisticsSync?.searchConsolePropertyId,
    form.analytics.propertyId,
    pageGoal ? pageGoal.action : detected?.action,
    !!pageGoal &&
      pageGoal.secondaryAction !==
        model.brief?.data?.pages.find((p) => p.pageId === auditedPage?.id)
          ?.secondaryAction,
  );
  const defaultMarket = markets.origin;
  const [freeMarket] = useState(() =>
    seoFreeAnalysisMarket(form.workspace.keywords, defaultMarket.market),
  );
  const market = useSeoAnalysisMarket(
    form.workspace.keywords,
    undefined,
    defaultMarket.market,
    model.marketPreference,
    detecting && defaultMarket.source !== "check",
  );
  const limits: SeoAnalysisLimits = form.usesPaidData
    ? { kind: "requests", count: form.providerCallsFor(market.keywords) }
    : { kind: "free" };
  const maxCredits = full ? null : seoAnalysisMaxCredits(limits);
  const extras = useRankingExtras(
    markets,
    market,
    optionsKey,
    oneOffFull && !market.detecting && form.focusPageIds.length === 1
      ? auditedPage?.id
      : undefined,
  );
  const audits = form.focusPlan?.audits.length || 1;
  const otherPrice = full
    ? t("analysis.fullAuditCreditsPerRun", {
        credits: SEO_FULL_AUDIT_CREDITS,
      })
    : light
      ? t(monitor ? "analysis.lightCreditsPerRun" : "analysis.lightCredits", {
          credits: SEO_LIGHT_AUDIT_MIN_CREDITS,
        })
      : !form.usesPaidData
        ? t(monitor ? "analysis.freePricePerRun" : "analysis.freePrice")
        : maxCredits
          ? t(monitor ? "analysis.maxCreditsPerRun" : "analysis.maxCredits", {
              credits: maxCredits,
            })
          : null;
  const priceOf = (focusPlan: typeof form.focusPlan) =>
    focusPlan
      ? focusPlan.audits.length
        ? t("analysis.fullAuditsPrice", {
            count: focusPlan.audits.length,
            credits: focusPlan.credits,
          })
        : null
      : otherPrice;
  const price = priceOf(form.focusPlan);
  const title = monitor
    ? t(`monitor.schedule.${form.kind}`)
    : full
      ? t("analysis.runFullAudits", { count: audits })
      : t(`analysis.${form.kind}`);
  const { marketFields, keywordsField, competitorsField, devicesField } =
    useSeoAnalysisFields(form, market, validationErrorId, detected?.locales);
  const setupReview = full ? (
    <div className="space-y-2">
      <SeoMarketStatus
        detecting={market.detecting}
        chosen={market.chosen}
        origin={defaultMarket}
        languageCode={market.languageCode}
        pageLocale={
          form.focusPlan && form.focusPageIds.length !== 1
            ? undefined
            : detected?.primaryLocale
        }
      />
      {!market.detecting &&
        (!form.focusPlan || form.focusPageIds.length === 1) && (
          <SeoMarketAlternatives
            markets={markets}
            active={market}
            choose={market.setMarket}
          />
        )}
      <RankingExtras extras={extras} />
      {sitemapSeed ? (
        <SeoSitemapInput
          key={sitemapSeed}
          seed={sitemapSeed}
          detected={detected?.sitemapUrl}
          searching={detecting}
          checked={Boolean(detected)}
        />
      ) : null}
      {full && model.googleDisconnected && (
        <div className="text-muted-foreground flex items-start gap-2 text-sm">
          <Search aria-hidden className="mt-0.5 size-4 shrink-0" />
          <p>
            {t("analysis.googleUnavailable")}{" "}
            {model.googleAvailable && t("analysis.googlePermission")}{" "}
            {model.googleAvailable && (
              <button
                className="text-foreground underline underline-offset-2"
                type="button"
                disabled={model.pending}
                onClick={() => model.openStatistics("search_console")}
              >
                {t("connections.connectGoogle")}
              </button>
            )}
          </p>
        </div>
      )}
      <SeoAuditAnalyticsField
        analytics={form.analytics}
        disabled={model.pending}
        onConnections={() => model.openStatistics("ga4")}
      />
    </div>
  ) : null;
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !model.pending) model.setDialog(null);
      }}
    >
      <DialogContent
        // A margin round the dialog, and the buttons pinned at its foot: with the options open, the run button
        // stayed under the screen's edge.
        className={SEO_SCROLL_DIALOG_CLASS}
        onFocus={revealFocused}
        // The dialog itself, not "Change options": a ring on the fold outshone the submit. Tab goes on from here.
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          (event.currentTarget as HTMLElement | null)?.focus();
        }}
      >
        <DialogHeader className="text-start [&_[data-slot=dialog-title]]:pe-5">
          <DialogTitle>{title}</DialogTitle>
          {oneOffFull ? (
            <SeoAnalysisSummary
              pages={form.workspace.scope.pageIds.length}
              scopeName={
                model.filters.scopeId ? form.workspace.scope.name : null
              }
              allPageCount={form.allPageCount}
              market={null}
              devices={[]}
              keywords={null}
              className={
                form.workspace.scope.pageIds.length === 1 &&
                !model.filters.scopeId
                  ? "sr-only"
                  : "text-muted-foreground text-sm break-words"
              }
            />
          ) : null}
          {/* For screen readers: on screen the title and the one summary line say it. */}
          <DialogDescription className="sr-only">
            {t(monitor ? "monitor.description" : "analysis.description")}
          </DialogDescription>
        </DialogHeader>
        <form
          ref={formElement}
          id={formId}
          className={cn(
            SEO_SCROLL_DIALOG_BODY_CLASS,
            oneOffFull ? "space-y-4" : "space-y-6",
          )}
          onInvalidCapture={(event) => {
            form.setOptionsOpen(true);
            const target = event.target;
            if (
              target instanceof HTMLElement &&
              target === event.currentTarget.querySelector(":invalid")
            ) {
              requestAnimationFrame(() => target.focus());
            }
          }}
          onSubmit={(event) => {
            event.preventDefault();
            if (market.detecting) return;
            void form.submit(new FormData(event.currentTarget));
          }}
        >
          {oneOffFull ? (
            <>
              {form.focusPlan ? (
                <SeoFocusPages
                  workspace={form.workspace}
                  focus={form.focusPageIds}
                  plan={form.focusPlan}
                  onToggle={form.toggleFocusPage}
                />
              ) : null}
              {hasOptions || model.brief ? (
                <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
                  {hasOptions ? (
                    <SeoFullAuditOptionsButton
                      controlsId={OPTIONS_ID}
                      open={form.optionsOpen}
                      onToggle={() => form.setOptionsOpen((open) => !open)}
                      countryCode={market.countryCode}
                      languageCode={market.languageCode}
                      detecting={market.detecting}
                    />
                  ) : null}
                  {model.brief ? (
                    <SeoBriefControl
                      brief={form.reviewBrief}
                      model={model}
                      edit={() => setEditingBrief(true)}
                    />
                  ) : null}
                </div>
              ) : null}
              {model.brief && (
                <SeoBriefDetails
                  workspace={form.workspace}
                  brief={form.reviewBrief}
                  model={model}
                />
              )}
              {setupReview}
              {form.reviewGoal?.changed && !form.reviewGoal.action ? (
                <p className="text-muted-foreground text-xs">
                  {t("setup.goal.private", {
                    goal: t("setup.goal.autoOption"),
                  })}
                </p>
              ) : null}
            </>
          ) : (
            /* What runs, in one card: the pages, and the market and devices of a check that lets the reader set them. */
            <div className="bg-muted space-y-2 rounded-lg px-4 pt-4 pb-2">
              <SeoAnalysisSummary
                pages={form.workspace.scope.pageIds.length}
                scopeName={
                  model.filters.scopeId ? form.workspace.scope.name : null
                }
                allPageCount={form.allPageCount}
                market={
                  wantsMarket && !market.detecting
                    ? {
                        countryCode: market.countryCode,
                        languageCode: market.languageCode,
                      }
                    : null
                }
                devices={picksDevices ? form.devices : []}
                keywords={form.wantsKeywords && !full ? market.keywords : null}
              />
              {/* A schedule's commitment once: its runs and the price of one. */}
              {monitor ? (
                <p
                  className="text-muted-foreground text-sm"
                  aria-live="polite"
                  data-testid="seo-schedule-commitment"
                >
                  {form.runsPlanned === null
                    ? t("monitor.untilStopped")
                    : t("monitor.runsPlanned", { count: form.runsPlanned })}
                  {price ? `\u00a0·\u00a0${price}` : ""}
                </p>
              ) : null}
              {form.reviewGoal?.changed &&
              (!full || !form.reviewGoal.action) ? (
                <p className="text-muted-foreground text-sm">
                  {t("setup.goal.private", {
                    goal: form.reviewGoal.action
                      ? t(
                          `brief.actions.${form.reviewGoal.action.replaceAll(" ", "_")}`,
                        )
                      : t("setup.goal.autoOption"),
                  })}
                </p>
              ) : null}
              {!monitor &&
              model.reviewGoal?.changed &&
              !full &&
              form.kind !== "page_check" ? (
                <p className="text-muted-foreground text-sm" role="status">
                  {t("setup.goal.unsupportedCheck")}
                </p>
              ) : null}
              {light ? (
                <p className="text-muted-foreground text-sm">
                  {t("analysis.lightOnly")}
                </p>
              ) : null}
              {hasOptions ? (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="text-muted-foreground -ms-2"
                  aria-expanded={form.optionsOpen}
                  aria-controls={OPTIONS_ID}
                  onClick={() => form.setOptionsOpen((open) => !open)}
                >
                  <ChevronDown
                    className={cn(
                      "transition-transform duration-150 ease-out motion-reduce:transition-none",
                      form.optionsOpen && "rotate-180",
                    )}
                  />
                  {t("analysis.options")}
                </Button>
              ) : null}
            </div>
          )}
          {monitor ? setupReview : null}
          {/* What limits or stops the check shows with the fields closed too: it explains the button. */}
          {form.refused ? (
            <p role="alert" className="text-destructive text-sm">
              {t("analysis.paidUnavailable")}
            </p>
          ) : null}
          {form.serviceAvailable && !form.canUsePaidSearchData ? (
            <p role="status" className="text-muted-foreground text-sm">
              {t("analysis.htmlService")}
            </p>
          ) : null}
          {form.canUsePaidSearchData &&
          !form.scheduleChecks.includes("audit_full") ? (
            <p role="status" className="text-muted-foreground text-sm">
              {t("analysis.fullNeedsOneHost")}
            </p>
          ) : null}
          {/* What the free check reads and costs, with the fields closed too: it is the whole check. */}
          {!full && !form.usesPaidData ? (
            <p className="text-muted-foreground text-sm">
              {t("analysis.htmlOnly")}
            </p>
          ) : null}
          {form.workspace.scope.pageIds.length > SEO_MAX_PAGES ? (
            <p role="alert" className="text-destructive text-sm">
              {t("analysis.scopeTooLarge", { count: SEO_MAX_PAGES })}
            </p>
          ) : null}
          {/* Closed fields stay in the form, so the check starts with their values. The form opens on one check and
              does not change it, so its kind is sent unchanged too. */}
          <input type="hidden" name="kind" value={form.kind} />
          <div
            id={OPTIONS_ID}
            hidden={!form.optionsOpen}
            className={cn(
              "space-y-4",
              oneOffFull && "border-border rounded-lg border p-3.5",
            )}
          >
            {/* A schedule names the check it repeats: the full audit is a choice with its price, never the default. */}
            {monitor && form.scheduleChecks.length > 1 ? (
              <SeoField id="seo-analysis-check" label={t("monitor.check")}>
                <SeoSelect
                  id="seo-analysis-check"
                  value={form.kind}
                  onValueChange={(value) =>
                    form.setKind(
                      form.scheduleChecks.find((check) => check === value) ??
                        form.kind,
                    )
                  }
                  options={form.scheduleChecks.map((check) => ({
                    value: check,
                    label: t(`analysis.${check}`),
                  }))}
                />
              </SeoField>
            ) : null}
            {wantsMarket ? (
              <>
                {marketFields}
                {focused && form.wantsKeywords ? keywordsField : null}
                {focused ? competitorsField : null}
              </>
            ) : null}
            {picksDevices ? devicesField : null}
          </div>
          {/* The custom check is its choice: which checks run, and the lists the paid ones read. The market and the
              devices stay at their defaults, as with every check that does not ask for them. */}
          {custom && form.canUsePaidSearchData ? (
            <fieldset className="space-y-3">
              <legend className="mb-2 text-sm font-medium">
                {t("analysis.modules")}
              </legend>
              {SEO_ANALYSIS_MODULES.map((module) => (
                <div className="flex items-center gap-2" key={module}>
                  <Checkbox
                    name="analyses"
                    value={module}
                    id={`seo-module-${module}`}
                    checked={form.modules.includes(module)}
                    onCheckedChange={(checked) =>
                      form.toggleModule(module, checked === true)
                    }
                  />
                  <Label htmlFor={`seo-module-${module}`}>
                    {t(`analysis.moduleNames.${module.replace(".", "_")}`)}
                  </Label>
                </div>
              ))}
            </fieldset>
          ) : custom ? (
            <input type="hidden" name="analyses" value="page.inspect" />
          ) : null}
          {custom ? (
            <>
              {form.wantsKeywords ? keywordsField : null}
              {competitorsField}
            </>
          ) : null}
          {/* Core requires a market and both devices in every request. A check that lets the reader set none of them
              sends the defaults unchanged: the fields the reader cannot use are not shown. */}
          {wantsMarket ? null : (
            <>
              <input
                type="hidden"
                name="countryCode"
                value={freeMarket.countryCode}
              />
              <input
                type="hidden"
                name="languageCode"
                value={freeMarket.languageCode}
              />
            </>
          )}
          {picksDevices
            ? null
            : SEO_DEVICES.map((device) => (
                <input
                  type="hidden"
                  name="devices"
                  value={device}
                  key={device}
                />
              ))}
          {monitor ? (
            <div ref={scheduleElement} className="space-y-4">
              <TaskScheduleWhen
                value={form.when}
                onChange={form.setWhen}
                maxRunCount={SEO_MAX_MONITOR_RUNS}
                repeats={SEO_MONITOR_REPEATS}
                endsModes={SEO_MONITOR_ENDS}
                showEnds={form.optionsOpen}
                className="space-y-5"
              />
              {form.tooOften ? (
                <p
                  id={
                    form.invalidField === "schedule"
                      ? validationErrorId
                      : undefined
                  }
                  role="alert"
                  className="text-destructive text-xs"
                >
                  {t("monitor.onceADay")}
                </p>
              ) : null}
            </div>
          ) : null}
          {noService ? (
            <div className="space-y-2">
              <p role="status" className="text-muted-foreground text-sm">
                {t(
                  monitor
                    ? "monitor.unavailable"
                    : "analysis.serviceUnavailable",
                )}
              </p>
            </div>
          ) : null}
          {full ? (
            <SeoFullAuditScopeNote
              extraMarkets={extras.selected.length}
              sendsFocus={form.sendsFocus}
              selectedPageCount={form.workspace.scope.pageIds.length}
            />
          ) : null}
          {form.selectingProperty ? (
            <p role="status" className="text-muted-foreground text-sm">
              {t("statistics.propertiesLoading")}
            </p>
          ) : null}
          {form.focusPlan?.audits.length === 0 ? (
            <p role="status" className="text-muted-foreground text-sm">
              {t("selectPagesLimit", { count: SEO_MAX_PAGES })}
            </p>
          ) : null}
          {form.validationError &&
          !(monitor && form.tooOften && form.invalidField === "schedule") ? (
            <p
              id={validationErrorId}
              role="alert"
              className="text-destructive text-sm"
            >
              {form.validationError}
            </p>
          ) : null}
          {form.staleGoal ? (
            <p role="alert" className="text-destructive text-sm">
              {t("setup.goal.reviewChanged")}
            </p>
          ) : null}
        </form>
        {/* Insets start inside the dialog padding, so the negative margins set the footer on the dialog edge. */}
        {/* Below the scrolling form, not over it: a sticky footer covered the focused field under it. */}
        <DialogFooter
          className={cn(
            SEO_SCROLL_DIALOG_FOOTER_CLASS,
            "flex-col gap-3 text-start sm:flex-row sm:flex-wrap sm:items-center sm:justify-between",
          )}
        >
          <div className="min-w-0">
            {extras.selected.length ? (
              <p
                className="text-sm font-semibold tabular-nums"
                aria-live="polite"
              >
                {t("analysis.marketTotal", { credits: extras.minimum })}
              </p>
            ) : (
              <SeoAnalysisPrice
                monitor={monitor}
                oneOffFull={oneOffFull}
                focusPlan={form.focusPlan}
                pages={form.workspace.pages}
                fallbackPrice={price}
              />
            )}
            {oneOffFull && (
              <p className="text-muted-foreground text-xs">
                {t(
                  model.organizationCredits
                    ? "analysis.workspaceCredits"
                    : "analysis.personalCredits",
                )}
              </p>
            )}
          </div>
          <div className="flex flex-col-reverse gap-2 sm:ms-auto sm:flex-row sm:items-center">
            {blocked || form.staleGoal ? (
              <Button
                type="button"
                variant="ghost"
                disabled={model.pending}
                onClick={() => model.setDialog(null)}
              >
                {t("analysis.returnToAudit")}
              </Button>
            ) : null}
            <Button
              type="submit"
              form={formId}
              variant="primary"
              loading={model.pending || form.selectingProperty}
              disabled={
                blocked ||
                market.detecting ||
                !form.analytics.settled ||
                form.staleGoal ||
                form.focusPlan?.audits.length === 0 ||
                !form.workspace.scope.pageIds.length ||
                form.workspace.scope.pageIds.length > SEO_MAX_PAGES
              }
            >
              {model.pending && oneOffFull ? (
                <Loader2
                  aria-hidden
                  className="animate-spin motion-reduce:animate-none"
                />
              ) : monitor ? (
                <CalendarClock />
              ) : (
                <Play />
              )}
              {/* The kind is in the button's name: "Run 2 full audits", or "Schedule full audit" for a schedule. */}
              {model.pending && oneOffFull
                ? t("analysis.starting")
                : monitor
                  ? t(`monitor.schedule.${form.kind}`)
                  : full
                    ? title
                    : t(`analysis.start.${form.kind}`)}
            </Button>
          </div>
        </DialogFooter>
        {form.warning ? (
          <SeoSearchConsoleWarning
            key={form.refusal}
            reason={form.warning}
            model={model}
            mode={monitor ? "monitor" : "audit"}
            price={
              form.warningMinimum
                ? t("analysis.marketTotal", { credits: form.warningMinimum })
                : priceOf(form.warningFocusPlan)
            }
            selectingProperty={form.selectingProperty}
            disabled={form.staleGoal}
            propertyChoice={form.propertyChoice}
            onClose={() => model.setDialog(null)}
            onRetry={(propertyId) =>
              void form.retry(form.propertyChoice ? propertyId : undefined)
            }
            onLimited={() => void form.retryLimited()}
            onReviewed={form.reviewedConnection}
          />
        ) : null}
        {editingBrief ? (
          <SeoBriefDialog
            key={model.viewerKey}
            model={model}
            onClose={() => setEditingBrief(false)}
          />
        ) : null}
      </DialogContent>
    </Dialog>
  );
}
