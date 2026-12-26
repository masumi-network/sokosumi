"use client";
import type { CreateProjectSeoMonitorRequest } from "@sokosumi/core-client";
import {
  SEO_FULL_AUDIT_CREDITS,
  SEO_MARKET_MIN_CREDITS,
  seoFullAuditPrice,
} from "@sokosumi/utils";
import { useTranslations } from "next-intl";
import { useState } from "react";
import { toast } from "sonner";
import type { SeoActionError } from "@/lib/actions/seo/action";
import { seoAnalyticsRefused } from "@/lib/seo/analytics-refusal";
import {
  type SearchConsoleWarning,
  type SeoSearchConsolePropertyChoice,
  seoSearchConsoleWarning,
} from "@/lib/seo/search-console-warning";
import { TaskScheduleEndsMode } from "@/lib/types/task-schedule";
import { briefForReview, selectedBriefPages } from "./seo-brief-model";
import {
  seoDefaultFocusPageIds,
  seoFocusPlan,
  seoFocusSite,
  seoSelectedFocusPageIds,
  seoSendsFocusPages,
  seoToggleFocusPage,
} from "./seo-focus-pages-model";
import {
  allowedSeoChecks,
  analysisSeoBody,
  formLines,
  formText,
  SEO_ANALYSIS_MODULES,
  SEO_DEVICES,
  SEO_LIGHT_AUDIT_KIND,
  SEO_LIGHT_AUDIT_MODULES,
  type SeoCheckKind,
  type SeoDevice,
  seoAnalysisRequirements,
  seoPrimaryCheck,
  seoProviderCallsNeeded,
  seoRequestWorkspace,
} from "./seo-form-model";
import {
  seoMonitorRuleOf,
  seoMonitorTooOften,
  seoMonitorWhen,
} from "./seo-monitor-model";
import { useSeoAuditAnalytics } from "./use-seo-audit-analytics";
import type { SeoWorkspaceModel } from "./use-seo-workspace";

const SEO_ANALYSIS_LANGUAGE_PATTERN = /^[a-z]{2,3}(-[A-Z]{2})?$/;

export type SeoAnalysisInvalidField =
  | "language"
  | "keywords"
  | "devices"
  | "modules"
  | "schedule";

export function useSeoAnalysisForm(model: SeoWorkspaceModel, monitor = false) {
  const t = useTranslations("App.Seo");
  const [original] = useState(() => model.data);
  const workspace = seoRequestWorkspace(original);
  const [chosenModules, setModules] = useState<string[]>(["page.inspect"]);
  const canUsePaidSearchData =
    model.data.availableActions.canUsePaidSearchData === true;
  const checks = allowedSeoChecks(canUsePaidSearchData, workspace, monitor);
  const [chosenKind, setChosenKind] = useState<SeoCheckKind | null>(
    model.analysisKind,
  );
  // A schedule opens on the Light audit where paid search data allows it; the full audit stays the default of a one-off run.
  const kind: SeoCheckKind =
    chosenKind ??
    (monitor
      ? checks.includes(SEO_LIGHT_AUDIT_KIND)
        ? SEO_LIGHT_AUDIT_KIND
        : "page_check"
      : seoPrimaryCheck(checks));
  const light = kind === SEO_LIGHT_AUDIT_KIND;
  const [chosenFocus, setFocusPageIds] = useState(() =>
    seoDefaultFocusPageIds(workspace),
  );
  const focusPageIds = seoSelectedFocusPageIds(workspace, chosenFocus);
  // A one-off full audit runs one audit per focus page; a schedule repeats one audit of one host.
  const focusPlan =
    !monitor && kind === "audit_full"
      ? seoFocusPlan(workspace, focusPageIds)
      : null;
  const sendsFocus =
    focusPlan !== null && seoSendsFocusPages(workspace, focusPageIds);
  const analytics = useSeoAuditAnalytics(workspace, {
    enabled: kind === "audit_full",
    pageIds: focusPlan ? focusPageIds : workspace.scope.pageIds,
    viewerKey: model.viewerKey,
  });
  // An opener names its check and the form keeps it: a check these pages or this service cannot run is refused.
  const refused = chosenKind !== null && !checks.includes(chosenKind);
  const modules = light
    ? [...SEO_LIGHT_AUDIT_MODULES]
    : canUsePaidSearchData
      ? chosenModules
      : ["page.inspect"];
  const [competitorUrls, setCompetitorUrls] = useState(() =>
    workspace.competitors
      .filter((row) => row.confirmed)
      .map((row) => row.url)
      .join("\n"),
  );
  // A new monitor starts weekly on Mondays at 09:00 in the reader's time zone.
  const [when, setWhen] = useState(() =>
    seoMonitorWhen(null, Intl.DateTimeFormat().resolvedOptions().timeZone),
  );
  const rule = seoMonitorRuleOf(when);
  const tooOften = seoMonitorTooOften(when);
  const [validation, setValidation] = useState<{
    message: string;
    field: SeoAnalysisInvalidField | null;
    attempt: number;
  } | null>(null);
  function clearValidationError() {
    setValidation(null);
  }
  function toggleModule(module: string, checked: boolean) {
    if (!canUsePaidSearchData) return;
    if (!SEO_ANALYSIS_MODULES.some((value) => value === module)) return;
    setValidation(null);
    setModules((previous) =>
      checked
        ? [...new Set([...previous, module])]
        : previous.filter((value) => value !== module),
    );
  }
  // The full audit and the focused checks start on their defaults: the fields show when the reader asks, or when a
  // value is refused. A schedule decides only when it runs.
  const [optionsOpen, setOptionsOpen] = useState(false);
  const [devices, setDevices] = useState<readonly SeoDevice[]>(SEO_DEVICES);
  function toggleDevice(device: SeoDevice, checked: boolean) {
    setValidation(null);
    setDevices((previous) =>
      SEO_DEVICES.filter((value) =>
        value === device ? checked : previous.includes(value),
      ),
    );
  }
  const choice =
    !monitor && (kind === "audit_full" || kind === "page_check")
      ? model.reviewGoal
      : null;
  const brief = model.brief?.data;
  const staleGoal = Boolean(
    choice &&
      choice.revision !== brief?.revision &&
      (choice.changed || kind === "audit_full"),
  );
  const reviewGoal =
    choice && choice.revision === brief?.revision ? choice : null;
  const reviewBrief = briefForReview(brief, reviewGoal);
  const serviceAvailable = monitor
    ? model.data.availableActions.canCreateMonitor === true
    : model.data.availableActions.canRequestAnalysis;
  const [warning, setWarning] = useState<{
    operationId: string;
    reason: SearchConsoleWarning;
    choice?: SeoSearchConsolePropertyChoice;
    /** The request Core refused, as it was sent: a retry sends it again, whatever the form says now. */
    form: FormData;
    focusPageIds: readonly string[];
    /** Its Google Analytics property: the key of a limited retry must stay the key Core refused. */
    analyticsPropertyId?: string;
    /** The audits of the refused request and their price: a retry runs those. */
    focusPlan: ReturnType<typeof seoFocusPlan> | null;
    /** Counts the refusals: each one asks afresh, also for the same focus page. */
    refusal: number;
  } | null>(null);
  // The Search Console property the reader chose for the full audit of a focus page, kept across retries.
  const [focusProperties, setFocusProperties] = useState<
    { pageId: string; propertyId: string }[]
  >([]);
  const selectingProperty =
    kind === "audit_full" && model.statisticsSync?.selectingSearchProperty;
  async function submit(
    form: FormData,
    allowLimited = false,
    /** The property chosen for the focus page that Core named in its refusal. */
    focusProperty?: string,
    /** The focus pages of the request: a retry keeps those of the request Core refused. */
    focus: readonly string[] = focusPageIds,
  ) {
    if (staleGoal || (selectingProperty && !allowLimited)) return;
    // Google Analytics changed under the warning, or the reader has not decided yet: the form asks.
    if (!allowLimited && !analytics.settled) {
      setWarning(null);
      return;
    }
    // A full audit with no focus page left has nothing to audit.
    if (focusPlan !== null && !focus.length) return;
    setValidation(null);
    const sends = focusPlan !== null && seoSendsFocusPages(workspace, focus);
    if (!serviceAvailable) {
      toast.error(
        t(monitor ? "monitor.unavailable" : "analysis.serviceUnavailable"),
      );
      return;
    }
    const languageCode = formText(form, "languageCode");
    if (!SEO_ANALYSIS_LANGUAGE_PATTERN.test(languageCode)) {
      setOptionsOpen(true);
      const message = t("analysis.invalid");
      setValidation((previous) => ({
        message,
        field: "language",
        attempt: (previous?.attempt ?? 0) + 1,
      }));
      toast.error(message);
      return;
    }
    if (monitor && !rule) {
      if (!tooOften) setOptionsOpen(true);
      const message = t(tooOften ? "monitor.onceADay" : "analysis.invalid");
      setValidation((previous) => ({
        message,
        field: "schedule",
        attempt: (previous?.attempt ?? 0) + 1,
      }));
      toast.error(message);
      return;
    }
    try {
      const body = analysisSeoBody(
        form,
        { ...workspace, availableActions: model.data.availableActions },
        monitor,
      );
      const sharedBrief =
        !monitor && kind === "audit_full"
          ? selectedBriefPages(form, reviewBrief, workspace.scope.pageIds)
          : undefined;
      const markets = form.getAll("rankingMarket").map((value) => {
        const [countryCode, languageCode] = String(value).split("-");
        return { countryCode, languageCode };
      });
      const request = {
        ...body,
        ...(kind === "audit_full" &&
          !monitor &&
          markets.length > 0 && {
            fullAuditPrice: {
              ...seoFullAuditPrice(),
              version: 2 as const,
              marketMinimumCredits: SEO_MARKET_MIN_CREDITS,
              markets,
            } as const,
          }),
        ...(light && { lightAudit: true as const }),
        ...(sends && { primaryPageIds: [...focus] }),
        ...(reviewGoal?.changed && {
          setupGoal: {
            pageId: reviewGoal.pageId,
            expectedRevision: reviewGoal.revision,
            action: reviewGoal.action,
            ...(reviewGoal.secondaryAction && {
              secondaryAction: reviewGoal.secondaryAction,
            }),
          },
        }),
        ...(sharedBrief && { sharedBrief }),
      };
      // One choice covers the Google data a full audit adds to its report; a limited audit adds none.
      const includeGoogle = kind === "audit_full";
      const analyticsPropertyId = allowLimited
        ? warning?.analyticsPropertyId
        : analytics.propertyId;
      const scope = model.setupScopeKey;
      const analysisKey = model.operationKey(
        JSON.stringify([
          monitor ? "monitor-analysis" : "analysis",
          scope,
          request,
          ...(includeGoogle
            ? [
                "includePropertyTotals",
                "includePageDiscovery",
                "includeSitemaps",
                analyticsPropertyId ?? "withoutAnalytics",
              ]
            : []),
        ]),
      );
      const operationId = monitor
        ? model.operationKey(JSON.stringify(["monitor", rule, analysisKey]))
        : analysisKey;
      let refused = false;
      const handleRefusal = ({
        kind,
        propertyChoice: choice,
      }: SeoActionError) => {
        // Any answer that refuses the retry (credits, a conflict) keeps the warning and its request.
        refused = true;
        if (seoAnalyticsRefused(kind)) {
          setWarning(null);
          analytics.refuse();
          toast.error(t("analysis.analytics.refused"));
          return true;
        }
        const reason = seoSearchConsoleWarning(kind);
        if (!reason) return false;
        // A property chosen for a focus page answers only Core's question about that property.
        if (reason !== "property") setFocusProperties([]);
        setWarning((previous) => ({
          refusal: (previous?.refusal ?? 0) + 1,
          operationId,
          reason,
          choice,
          form,
          focusPageIds: focus,
          analyticsPropertyId,
          focusPlan: focusPlan && seoFocusPlan(workspace, focus),
        }));
        return true;
      };
      const named = warning?.choice;
      const chosen = [
        ...focusProperties.filter(
          (entry) => entry.pageId !== named?.focusPageId,
        ),
        ...(named && focusProperty
          ? [{ pageId: named.focusPageId, propertyId: focusProperty }]
          : []),
      ].filter((entry) => focus.includes(entry.pageId));
      if (focusProperty) setFocusProperties(chosen);
      const property = model.statisticsSync?.searchConsolePropertyId;
      const analysis = {
        ...request,
        idempotencyKey: analysisKey,
        ...(!allowLimited &&
          includeGoogle && {
            includePropertyTotals: true as const,
            includePageDiscovery: true as const,
            includeSitemaps: true as const,
          }),
        ...(kind === "audit_full" &&
          property && { searchConsolePropertyId: property }),
        // The property the form names. Core refuses the request when it cannot read it, so no audit drops it unseen.
        ...(!allowLimited &&
          includeGoogle &&
          analyticsPropertyId && {
            analyticsPropertyId,
            requireAnalytics: true as const,
          }),
        ...(!allowLimited &&
          sends &&
          chosen.length > 0 && { focusSearchConsoleProperties: chosen }),
        ...(kind === "audit_full" &&
          allowLimited &&
          warning?.operationId === operationId && {
            allowLimitedAudit: true as const,
          }),
      };
      // The warning stays while the retry runs: it goes only when Core does not refuse the request.
      if (monitor) {
        if (!rule) throw new Error("Invalid SEO monitor rule");
        const body: CreateProjectSeoMonitorRequest = {
          rule,
          analysis,
          operationId,
        };
        await model.execute(
          { kind: "create_monitor", body },
          t("monitor.created"),
          handleRefusal,
        );
      } else {
        await model.execute(
          { kind: "request_analysis", body: analysis },
          t(kind === "audit_full" ? "analysis.confirmed" : "analysis.queued"),
          handleRefusal,
        );
      }
      if (!refused) setWarning(null);
    } catch (error) {
      // The refused value is in a field: show the fields with the message.
      setOptionsOpen(true);
      const message = t(
        error instanceof RangeError
          ? "analysis.budgetTooLow"
          : "analysis.invalid",
      );
      const field: SeoAnalysisInvalidField | null =
        error instanceof RangeError
          ? "keywords"
          : !devices.length
            ? "devices"
            : kind === "audit_lite" && modules.length === 0
              ? "modules"
              : requirements.wantsKeywords && kind !== "audit_full"
                ? "keywords"
                : null;
      setValidation((previous) => ({
        message,
        field,
        attempt: (previous?.attempt ?? 0) + 1,
      }));
      toast.error(message);
    }
  }
  // The Light audit is Core's audit_lite with its fixed modules, so it reads its requirements the same way.
  const requirements = seoAnalysisRequirements(
    light ? "audit_lite" : kind,
    modules,
  );
  return {
    kind,
    setKind: setChosenKind,
    scheduleChecks: checks.filter(
      (check) =>
        check === kind ||
        check === "audit_full" ||
        check === SEO_LIGHT_AUDIT_KIND ||
        check === "audit_lite",
    ),
    light,
    refused,
    focusPageIds,
    toggleFocusPage: (pageId: string, checked: boolean) =>
      setFocusPageIds(() => seoToggleFocusPage(focusPageIds, pageId, checked)),
    focusPlan,
    sendsFocus,
    reviewBrief,
    reviewGoal,
    staleGoal,
    warning: warning?.reason,
    warningMinimum: warning?.form.has("rankingMarket")
      ? SEO_FULL_AUDIT_CREDITS +
        warning.form.getAll("rankingMarket").length * SEO_MARKET_MIN_CREDITS
      : undefined,
    warningFocusPlan: warning?.focusPlan ?? null,
    refusal: warning?.refusal,
    /**
     * The focus page of the refused request whose full audit needs its own Search Console property, the name of its
     * site, and the properties that cover it.
     */
    propertyChoice: (() => {
      const choice = warning?.choice;
      if (!choice || !warning.focusPageIds.includes(choice.focusPageId))
        return undefined;
      const urlOf = (id: string) =>
        workspace.pages.find((item) => item.id === id)?.url;
      const url = urlOf(choice.focusPageId);
      return url
        ? {
            focusPageId: choice.focusPageId,
            site: seoFocusSite(
              url,
              warning.focusPageIds.flatMap((id) => urlOf(id) ?? []),
            ),
            propertyIds: choice.propertyIds,
          }
        : undefined;
    })(),
    /** Sends the refused request again, with the property chosen for the focus page Core named. */
    retry: (focusProperty?: string) =>
      warning &&
      submit(warning.form, false, focusProperty, warning.focusPageIds),
    /** Sends the refused request again as a limited audit. */
    retryLimited: () =>
      warning && submit(warning.form, true, undefined, warning.focusPageIds),
    /** The reader reviewed the Google connections: a property chosen before may no longer be the one. */
    reviewedConnection: () => setFocusProperties([]),
    serviceAvailable,
    selectingProperty,
    analytics,
    canUsePaidSearchData,
    submit,
    allPageCount:
      model.filters.scopeId || model.filters.pageId
        ? null
        : original.scope.pageIds.length,
    workspace,
    modules,
    toggleModule,
    ...requirements,
    when,
    setWhen: (next: typeof when) => {
      setValidation(null);
      setWhen(next);
    },
    rule,
    tooOften,
    validationError: validation?.message ?? null,
    invalidField: validation?.field ?? null,
    validationAttempt: validation?.attempt ?? 0,
    clearValidationError,
    competitorUrls,
    setCompetitorUrls,
    optionsOpen,
    setOptionsOpen,
    devices,
    toggleDevice,
    /** The data requests of one run of these keywords: a monitor that runs until stopped has no total. The Light audit reads the selected pages alone. */
    providerCallsFor: (keywords: string) =>
      light
        ? workspace.scope.pageIds.length
        : seoProviderCallsNeeded(
            requirements,
            formLines(keywords).length,
            devices.length,
            workspace.scope.pageIds.length,
            formLines(competitorUrls).length,
          ),
    /** The runs a new schedule plans, or null while it runs until someone stops it. */
    runsPlanned:
      when.endsMode === TaskScheduleEndsMode.AFTER
        ? when.endAfterOccurrences
        : null,
  };
}
