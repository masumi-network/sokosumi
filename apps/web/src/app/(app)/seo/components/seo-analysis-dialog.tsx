"use client";

import {
  SEO_FULL_AUDIT_CREDITS,
  SEO_LIGHT_AUDIT_MIN_CREDITS,
  seoFullAuditAutoPages,
} from "@sokosumi/utils";
import { CalendarClock, ChevronDown, Play } from "lucide-react";
import { useTranslations } from "next-intl";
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
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { useFocusWhen } from "@/hooks/effects/use-focus-when";
import { TaskScheduleEndsMode } from "@/lib/types/task-schedule";
import { cn } from "@/lib/utils";
import {
  seoAnalysisOptionsStorageKey,
  seoDefaultMarket,
  seoFreeAnalysisMarket,
} from "./seo-analysis-market-model";
import {
  type SeoAnalysisLimits,
  SeoAnalysisPrice,
  SeoAnalysisSummary,
  SeoFullAuditOptionsButton,
  SeoFullAuditScopeNote,
} from "./seo-analysis-summary";
import { SeoBriefDialog } from "./seo-brief-dialog";
import { SeoBriefControl, SeoBriefDetails } from "./seo-brief-summary";
import { SeoFocusPages } from "./seo-focus-pages";
import { SeoField, SeoSelect, seoFieldHelpId } from "./seo-form-fields";
import {
  SEO_ANALYSIS_MODULES,
  SEO_COUNTRIES,
  SEO_DEVICES,
  SEO_MAX_MONITOR_RUNS,
  SEO_MAX_PAGES,
  seoAnalysisMaxCredits,
  seoScopePage,
} from "./seo-form-model";
import {
  revealFocused,
  SEO_SCROLL_DIALOG_BODY_CLASS,
  SEO_SCROLL_DIALOG_CLASS,
  SEO_SCROLL_DIALOG_FOOTER_CLASS,
} from "./seo-scroll-dialog";
import { SeoSearchConsoleWarning } from "./seo-search-console-warning";
import { SeoSitemapInput } from "./seo-sitemap-input";
import { useSeoAnalysisForm } from "./use-seo-analysis";
import {
  useSeoAnalysisMarket,
  useSeoIncludeGoogle,
} from "./use-seo-analysis-market";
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
  useFocusWhen(
    () => {
      if (form.invalidField === "language") {
        return formElement.current?.querySelector<HTMLElement>(
          "#seo-analysis-language",
        );
      }
      if (form.invalidField === "keywords") {
        return formElement.current?.querySelector<HTMLElement>(
          "#seo-analysis-keywords",
        );
      }
      if (form.invalidField === "devices") {
        return formElement.current?.querySelector<HTMLElement>(
          "#seo-device-mobile",
        );
      }
      if (form.invalidField === "modules") {
        return formElement.current?.querySelector<HTMLElement>(
          '[id^="seo-module-"]',
        );
      }
      if (form.invalidField === "schedule") {
        return scheduleElement.current?.querySelector<HTMLElement>(
          'input:not([type="hidden"]):not(:disabled), button:not(:disabled), [role="radio"]:not([aria-disabled="true"])',
        );
      }
      return null;
    },
    Boolean(form.validationError && form.invalidField),
    { deferToFrame: true, resetKey: form.validationAttempt },
  );
  const [editingBrief, setEditingBrief] = useState(false);
  // The share box of the brief summary unticks once; the dialog holds no way to put the consent back.
  const [keepSetupSelection, setKeepSetupSelection] = useState(true);
  // The Google data of a full audit is in unless the reader takes it out; choices are remembered per SEO project.
  const optionsKey = seoAnalysisOptionsStorageKey(
    model.viewerKey,
    form.workspace,
  );
  const [includeGoogle, setIncludeGoogle] = useSeoIncludeGoogle(optionsKey);
  const full = form.kind === "audit_full";
  const oneOffFull = full && !monitor;
  const light = form.light;
  // The custom check is its choice of checks and lists: they show outright, and the rest keeps its defaults.
  const custom = form.kind === "audit_lite";
  // A focused check is the one check that lets the reader set its market.
  const focused = form.kind === "rankings" || form.kind === "links";
  // The market and the devices matter where a check reads keyword positions: the Light audit's backlinks and page
  // inspection read none, so it asks for neither.
  const picksDevices = (focused || custom) && form.wantsKeywords;
  const wantsMarket = focused || full || picksDevices;
  const noService = !form.serviceAvailable;
  // An opener named a check these pages or this service cannot run: the form says so and sends nothing.
  const blocked = noService || form.refused;
  // A request that names focus pages runs an audit per site, so no one sitemap fits it.
  const sitemapSeed =
    full &&
    !form.sendsFocus &&
    form.workspace.scope.pageIds.length < SEO_MAX_PAGES
      ? seoScopePage(form.workspace)?.url
      : undefined;
  // The fold holds what a check can change: the sitemap of a full audit, the market of a check that reads one, the
  // Google data of a full audit, and the end of a schedule.
  const hasOptions = wantsMarket || Boolean(sitemapSeed) || monitor;
  const defaultMarket = seoDefaultMarket(form.workspace);
  const [freeMarket] = useState(() =>
    seoFreeAnalysisMarket(form.workspace.keywords, defaultMarket),
  );
  const market = useSeoAnalysisMarket(
    form.workspace.keywords,
    undefined,
    defaultMarket,
    optionsKey,
  );
  const limits: SeoAnalysisLimits = form.usesPaidData
    ? { kind: "requests", count: form.providerCallsFor(market.keywords) }
    : { kind: "free" };
  const maxCredits = full ? null : seoAnalysisMaxCredits(limits);
  // A full audit has no maximum, so its line never says "up to"; the Light audit names its floor and a focused check
  // its ceiling. The free HTML check says its price too: 0 credits, so the line never stays empty where a reader
  // looks for one.
  // A one-off full audit runs one audit per focus page, each at least the full audit's price.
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
  // With no focus page left there is no audit to price.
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
  // The title names the check that starts, or the check that gets a schedule.
  const title = monitor
    ? t(`monitor.schedule.${form.kind}`)
    : full
      ? t("analysis.runFullAudits", { count: audits })
      : t(`analysis.${form.kind}`);
  // The keyword list of a check that reads one: a focused check keeps it under its fold, the custom check shows it.
  const keywordsField = (
    <SeoField
      id="seo-analysis-keywords"
      label={t("analysis.keywords")}
      help={t("analysis.keywordsHelp")}
    >
      <Textarea
        id="seo-analysis-keywords"
        name="keywords"
        rows={3}
        aria-invalid={form.invalidField === "keywords" || undefined}
        aria-describedby={
          form.invalidField === "keywords" && form.validationError
            ? `${seoFieldHelpId("seo-analysis-keywords")} ${validationErrorId}`
            : seoFieldHelpId("seo-analysis-keywords")
        }
        value={market.keywords}
        onChange={(event) => {
          form.clearValidationError();
          market.setKeywords(event.target.value);
        }}
      />
    </SeoField>
  );
  const competitorsField = form.wantsCompetitors ? (
    <SeoField id="seo-analysis-competitors" label={t("analysis.competitors")}>
      <Textarea
        id="seo-analysis-competitors"
        name="competitorUrls"
        rows={3}
        value={form.competitorUrls}
        onChange={(event) => form.setCompetitorUrls(event.target.value)}
      />
    </SeoField>
  ) : null;
  const devicesField = (
    <fieldset>
      <legend className="mb-2 text-sm font-medium">
        {t("analysis.devices")}
      </legend>
      <div className="flex flex-wrap gap-4">
        {SEO_DEVICES.map((device) => (
          <div className="flex items-center gap-2" key={device}>
            <Checkbox
              id={`seo-device-${device}`}
              name="devices"
              value={device}
              checked={form.devices.includes(device)}
              onCheckedChange={(checked) =>
                form.toggleDevice(device, checked === true)
              }
            />
            <Label htmlFor={`seo-device-${device}`}>
              {t(`analysis.${device}`)}
            </Label>
          </div>
        ))}
      </div>
    </fieldset>
  );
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
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          {oneOffFull ? (
            <SeoAnalysisSummary
              pages={form.workspace.scope.pageIds.length}
              scopeName={
                model.filters.scopeId ? form.workspace.scope.name : null
              }
              allPages={!model.filters.scopeId && !model.filters.pageId}
              market={null}
              devices={[]}
              keywords={null}
              className="text-muted-foreground text-sm break-words"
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
            oneOffFull ? "space-y-3" : "space-y-6",
          )}
          // A closed field the browser refuses cannot take focus: open the fields so its message shows.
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
                <div className="flex flex-wrap items-center justify-between gap-2">
                  {hasOptions ? (
                    <SeoFullAuditOptionsButton
                      controlsId={OPTIONS_ID}
                      open={form.optionsOpen}
                      onToggle={() => form.setOptionsOpen((open) => !open)}
                      countryCode={market.countryCode}
                      languageCode={market.languageCode}
                      googleConnected={model.googleConnected}
                      includeGoogle={includeGoogle}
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
                // The page picker's own choice: "All N pages" when nothing is picked, else the group's name.
                scopeName={
                  model.filters.scopeId ? form.workspace.scope.name : null
                }
                allPages={!model.filters.scopeId && !model.filters.pageId}
                // The full audit, the light audit and the custom check send their market and devices unchanged, so
                // the line says none: a value the reader cannot set is not a choice to review.
                market={
                  wantsMarket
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
              {full && !form.sendsFocus ? (
                <p className="text-muted-foreground text-sm">
                  {t("analysis.relatedPages", {
                    count: SEO_MAX_PAGES,
                    added: seoFullAuditAutoPages(
                      form.workspace.scope.pageIds.length,
                    ),
                  })}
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
              {/* Who sees the Google data a full audit adds, only while it is in and a Google account is connected. */}
              {full && includeGoogle && model.googleConnected ? (
                <p className="text-muted-foreground text-sm">
                  {t("analysis.googleShared")}
                </p>
              ) : null}
            </div>
          )}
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
            {sitemapSeed && (
              <SeoSitemapInput key={sitemapSeed} seed={sitemapSeed} />
            )}
            {wantsMarket ? (
              <>
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <SeoField
                    id="seo-analysis-country"
                    label={t("analysis.country")}
                  >
                    <SeoSelect
                      id="seo-analysis-country"
                      name="countryCode"
                      value={market.countryCode}
                      onValueChange={market.setCountryCode}
                      required
                      options={SEO_COUNTRIES.map((value) => ({
                        value,
                        label: value,
                      }))}
                    />
                  </SeoField>
                  <SeoField
                    id="seo-analysis-language"
                    label={t("analysis.language")}
                  >
                    <Input
                      id="seo-analysis-language"
                      name="languageCode"
                      aria-invalid={
                        form.invalidField === "language" || undefined
                      }
                      aria-describedby={
                        form.invalidField === "language" && form.validationError
                          ? validationErrorId
                          : undefined
                      }
                      value={market.languageCode}
                      onChange={(event) => {
                        form.clearValidationError();
                        market.setLanguageCode(event.target.value);
                      }}
                      required
                      pattern="[a-z]{2,3}(-[A-Z]{2})?"
                      maxLength={6}
                    />
                  </SeoField>
                </div>
                {focused && form.wantsKeywords ? keywordsField : null}
                {focused ? competitorsField : null}
              </>
            ) : null}
            {picksDevices ? devicesField : null}
            {full ? (
              <div className="flex items-start gap-2">
                <Checkbox
                  id="seo-include-google"
                  name="includeGoogleData"
                  checked={includeGoogle}
                  onCheckedChange={(checked) =>
                    setIncludeGoogle(checked === true)
                  }
                />
                <div className="grid gap-0.5">
                  <Label htmlFor="seo-include-google">
                    {t("analysis.includeGoogle")}
                  </Label>
                  {oneOffFull &&
                  form.optionsOpen &&
                  includeGoogle &&
                  model.googleConnected ? (
                    <p className="text-muted-foreground text-xs">
                      {t("analysis.googleShared")}
                    </p>
                  ) : null}
                </div>
              </div>
            ) : null}
          </div>
          {oneOffFull && model.brief ? (
            <SeoBriefDetails
              brief={form.reviewBrief}
              setupGoal={
                keepSetupSelection && form.reviewGoal?.share
                  ? form.reviewGoal
                  : null
              }
              onShareChange={() => setKeepSetupSelection(false)}
              model={model}
            />
          ) : null}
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
                // A site changes by the week: weekly or monthly is the whole choice, and a schedule ends after
                // its runs or never. Every day, weekdays, a day count, a cron and an end date added choices
                // a site owner does not need (owner, after pass 59).
                repeats={SEO_MONITOR_REPEATS}
                endsModes={SEO_MONITOR_ENDS}
                // The end of a schedule is a choice under "Change options": the plan and its runs lead.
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
              oneOffFull={oneOffFull}
              includeGoogle={includeGoogle}
              googleConnected={model.googleConnected}
              optionsOpen={form.optionsOpen}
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
            "flex-col sm:flex-row sm:items-center sm:justify-between",
          )}
        >
          {/* The price once, by the one button it is for: no label, no total, no fine print. A schedule says its
                runs and its price in the summary card, so the footer stays empty there. Last in the markup so the
                reversed phone column puts it over the button; first in the row from sm. Always mounted, so a price
                that appears is spoken. */}
          <SeoAnalysisPrice
            monitor={monitor}
            oneOffFull={oneOffFull}
            focusPlan={form.focusPlan}
            pages={form.workspace.pages}
            fallbackPrice={price}
          />
          <div className="flex flex-col-reverse gap-2 sm:ms-auto sm:flex-row sm:items-center">
            {/* The close button and Escape leave the form; a Cancel beside the submit said it twice. */}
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
            {/* The one commit of the dialog wears the one brand fill, as every Sokosumi form's submit. */}
            <Button
              type="submit"
              form={formId}
              variant="primary"
              loading={model.pending || form.selectingProperty}
              disabled={
                blocked ||
                form.staleGoal ||
                form.focusPlan?.audits.length === 0 ||
                !form.workspace.scope.pageIds.length ||
                form.workspace.scope.pageIds.length > SEO_MAX_PAGES
              }
            >
              {monitor ? <CalendarClock /> : <Play />}
              {/* The kind is in the button's name: "Run 2 full audits", or "Schedule full audit" for a schedule. */}
              {monitor
                ? t(`monitor.schedule.${form.kind}`)
                : full
                  ? title
                  : t(`analysis.start.${form.kind}`)}
            </Button>
          </div>
        </DialogFooter>
        {form.warning ? (
          <SeoSearchConsoleWarning
            // Each refusal asks afresh: its choice starts empty, also for the same focus page.
            key={form.refusal}
            reason={form.warning}
            model={model}
            mode={monitor ? "monitor" : "audit"}
            // The retry runs the audits of the refused request, so the warning names their price.
            price={priceOf(form.warningFocusPlan)}
            selectingProperty={form.selectingProperty}
            disabled={form.staleGoal}
            propertyChoice={form.propertyChoice}
            onClose={() => model.setDialog(null)}
            // A retry sends the request Core refused; a focus page's property goes with it.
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
