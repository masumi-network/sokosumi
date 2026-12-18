"use client";

import type {
  ProjectSeoAction,
  ProjectSeoCompetitor,
  ProjectSeoKeyword,
  ProjectSeoWorkspace,
  SetProjectSeoReviewDismissedRequest,
} from "@sokosumi/core-client";
import { CORE_API_ERROR_KINDS } from "@sokosumi/utils";
import { useQuery } from "@tanstack/react-query";
import { useTranslations } from "next-intl";
import { useRef, useState } from "react";
import { toast } from "sonner";
import {
  SeoWorkspaceLoadError,
  seoLoadErrorStatus,
  seoLoadRecovery,
  shouldRetrySeoLoad,
} from "@/app/seo/seo-load-error-model";
import { useLatestRef } from "@/hooks/effects/use-latest-ref";
import { useSeoFixCheckResults } from "@/hooks/effects/use-seo-fix-check-results";
import { useSeoWorkspaceSessionGuard } from "@/hooks/effects/use-seo-workspace-session-guard";
import { CommonErrorCode } from "@/lib/actions/errors/error-codes/common";
import { mutateSeo, type SeoActionError } from "@/lib/actions/seo/action";
import { type SeoCommand, seoReviewIdentity } from "@/lib/actions/seo/types";
import { useSession } from "@/lib/auth/auth.client";
import {
  seoOwnerApiPath,
  seoViewerHeaders,
  seoWorkspaceOwner,
} from "@/lib/seo/owner";
import { seoSearchConsoleWarning } from "@/lib/seo/search-console-warning";
import { canSetBriefPage, type SeoSetupGoalChoice } from "./seo-brief-model";
import { competitorMatchesSearch } from "./seo-competitors-model";
import { type SeoCheckKind, seoKeywordTargetPageId } from "./seo-form-model";
import {
  type SeoReviewTarget,
  seoReviewDismissals,
  seoReviewView,
} from "./seo-review-dismissals";
import {
  seoCheckRunning,
  seoSetup,
  seoWorkspacePolls,
} from "./seo-setup-model";
import { type SeoStatisticsProvider } from "./seo-statistics-model";
import { seoSameSelection } from "./seo-workspace-selection";
import { useSeoAutopilot } from "./use-seo-autopilot";
import { useSeoBrief, useSeoGoalSuggestion } from "./use-seo-brief";
import { useSeoChatState } from "./use-seo-chat-state";
import { useSeoConnectionStatus } from "./use-seo-connection";
import { SEO_FILTER_RESETS, useSeoFilters } from "./use-seo-filters";
import { useSeoPlanPick } from "./use-seo-plan-pick";
import { useSeoProgress } from "./use-seo-progress";

const SEO_RUNNING_REFRESH_MS = 15_000;

export type SeoDialog =
  | "brief"
  | "page"
  | "scope"
  | "edit_scope"
  | "analysis"
  | "monitor"
  | "page_change"
  | "statistics"
  | "keyword"
  | "edit_keyword"
  | "competitor"
  | "improve"
  | null;

export function useSeoWorkspace(initialData: ProjectSeoWorkspace) {
  const t = useTranslations("App.Seo");
  const { data: session } = useSession();
  const owner = seoWorkspaceOwner(initialData);
  const { filters, setFilters, query, invalidDates } = useSeoFilters(() => {
    setShownAction(null);
    setHighlightedAction(null);
    setShownStrategy(false);
  });
  const { pickedPlanId, setPickedPlanId } = useSeoPlanPick(filters.to);
  const initialQuery = useRef(query.toString());
  const identity = JSON.stringify([
    session?.session.activeOrganizationId,
    session?.user.id,
  ]);
  // The server rendered for the first viewer this page sees; the session can arrive after the first render.
  const [initialIdentity, setInitialIdentity] = useState(
    session ? identity : null,
  );
  if (initialIdentity === null && session) setInitialIdentity(identity);
  const waitingForSession =
    initialIdentity === null && query.toString() === initialQuery.current;
  // A read without the viewer is refused (409); after a save, the read waits for the session.
  const viewerId = useLatestRef(session?.user.id);
  async function refetchForViewer() {
    if (viewerId.current) await result.refetch();
  }
  const key = [
    "seo-workspace",
    session?.session.activeOrganizationId,
    session?.user.id,
    owner.kind,
    owner.id,
    query.toString(),
  ];
  async function readWorkspace(search: string, signal: AbortSignal) {
    const response = await fetch(`${seoOwnerApiPath(owner)}?${search}`, {
      signal,
      credentials: "same-origin",
      cache: "no-store",
      headers: seoViewerHeaders(
        session?.user.id,
        session?.session.activeOrganizationId,
      ),
    });
    if (!response.ok) throw new SeoWorkspaceLoadError(response.status);
    return response.json();
  }
  const result = useQuery<ProjectSeoWorkspace>({
    queryKey: key,
    retry: shouldRetrySeoLoad,
    queryFn: ({ signal }) => readWorkspace(query.toString(), signal),
    initialData:
      !!session?.user.id &&
      query.toString() === initialQuery.current &&
      identity === initialIdentity
        ? initialData
        : undefined,
    // Server data seeded after a late session is not fresh enough to skip the read.
    initialDataUpdatedAt: 0,
    // Another day of the same selection keeps the page in view while it loads: no jump back to the first
    // read and forward again. Another page, scope or channel reads afresh.
    // Dates that cannot be read show no old read under them.
    placeholderData: (previous, previousQuery) =>
      !invalidDates &&
      previousQuery &&
      seoSameSelection(previousQuery.queryKey, key)
        ? previous
        : undefined,
    // Always read once after mount; fresh server or cached data would skip it.
    refetchOnMount: "always",
    enabled: !invalidDates && !!session?.user.id,
    refetchOnWindowFocus: false,
    refetchInterval: (state) =>
      !seoLoadRecovery({ status: seoLoadErrorStatus(state.state.error) })
        .contextual &&
      state.state.data &&
      seoWorkspacePolls(state.state.data, new Date())
        ? SEO_RUNNING_REFRESH_MS
        : false,
  });
  const data = useSeoProgress(result, initialData, identity);
  const reviewDismissals = seoReviewDismissals(data);
  const google = useSeoConnectionStatus("search_console").status;
  const setupIdentity = JSON.stringify([identity, owner.kind, owner.id]);
  const sessionKey = JSON.stringify([setupIdentity, session?.session.id]);
  const trackFixCheck = useSeoFixCheckResults(
    result.isPlaceholderData ? undefined : result.data,
    sessionKey,
  );
  const [googleSkippedFor, setGoogleSkippedFor] = useState<string | null>(null);
  const accountChosen =
    google.data?.status === "connected" || googleSkippedFor === setupIdentity;
  // A page/date filter can hide a previous check. Reuse the whole-Audit cache before deciding it is first-run.
  const needsSetupChoice =
    data.availableActions.canEdit && !seoCheckRunning(data);
  const needsSetupHistory =
    needsSetupChoice &&
    Boolean(query.toString()) &&
    !accountChosen &&
    !data.observations.length &&
    !data.runs?.length &&
    !data.analyses.some((check) => check.status === "completed");
  const setupHistory = useQuery<ProjectSeoWorkspace>({
    queryKey: [...key.slice(0, -1), ""],
    queryFn: ({ signal }) => readWorkspace("", signal),
    enabled: needsSetupHistory && !invalidDates && Boolean(session?.user.id),
    retry: shouldRetrySeoLoad,
    refetchOnWindowFocus: false,
  });
  const setupWorkspace = needsSetupHistory ? setupHistory.data : data;
  const hasPreviousCheck = Boolean(
    setupWorkspace &&
      (setupWorkspace.observations.length ||
        setupWorkspace.runs?.length ||
        setupWorkspace.analyses.some((check) => check.status === "completed")),
  );
  const googleReady = hasPreviousCheck || accountChosen;
  const setup = seoSetup(data, filters, googleReady);
  // Filtered views cannot bypass the first-run choice. Already completed checks need no new consent.
  const waitingForGoogle =
    needsSetupChoice &&
    !googleReady &&
    (!setupWorkspace ||
      seoSetup(setupWorkspace, undefined, googleReady)?.connection === "next");
  function skipGoogleSetup() {
    setGoogleSkippedFor(setupIdentity);
  }
  function requireGoogleSetup() {
    if (!waitingForGoogle) return false;
    if (!setupWorkspace) return true;
    void setFilters(SEO_FILTER_RESETS.setup, { history: "replace" });
    return true;
  }
  const [keywordSearch, setKeywordSearch] = useState("");
  const [competitorSearch, setCompetitorSearch] = useState("");
  const [dialog, setDialogState] = useState<SeoDialog>(null);
  const [statisticsSource, setStatisticsSource] =
    useState<SeoStatisticsProvider>();
  const [keywordDraft, setKeywordDraft] = useState<{
    keyword: string;
    pageId: string | null;
  } | null>(null);
  const [analysisKind, setAnalysisKind] = useState<SeoCheckKind | null>(null);
  const setupScopeKey = JSON.stringify([
    setupIdentity,
    session?.session.id,
    data.scope.id,
    data.scope.version,
    data.scope.pageIds,
  ]);
  const [reviewGoal, setReviewGoal] = useState<
    (SeoSetupGoalChoice & { scopeKey: string }) | null
  >(null);
  // Returning to an earlier page selection must not restore consent from a closed review.
  if (reviewGoal && reviewGoal.scopeKey !== setupScopeKey) {
    setReviewGoal(null);
    if (dialog === "analysis") setDialogState(null);
  }
  function setDialog(value: SeoDialog) {
    if (value === "analysis" && requireGoogleSetup()) return;
    setStatisticsSource(undefined);
    setKeywordDraft(null);
    setAnalysisKind(null);
    setReviewGoal(null);
    setDialogState(value);
  }
  /** Opens the schedule form on the schedule's default check: the Light audit where paid search data allows it. */
  function openMonitor() {
    setDialog("monitor");
  }
  /** Opens the check form on one check; the form keeps it and refuses it where it cannot run. */
  function openAnalysis(kind: SeoCheckKind, choice?: SeoSetupGoalChoice) {
    if (requireGoogleSetup()) return;
    setReviewGoal(choice ? { ...choice, scopeKey: setupScopeKey } : null);
    setAnalysisKind(kind);
    setDialogState("analysis");
  }
  function openStatistics(source?: SeoStatisticsProvider) {
    setStatisticsSource(source);
    setDialogState("statistics");
  }
  const [editingKeyword, setEditingKeyword] =
    useState<ProjectSeoKeyword | null>(null);
  const [pending, setPending] = useState(false);
  const pendingRef = useRef(false);
  // One browser request keeps its key after an uncertain acknowledgement.
  const operationKeys = useRef(new Map<string, string>());
  function operationKey(input: string) {
    let value = operationKeys.current.get(input);
    if (!value) {
      value = crypto.randomUUID();
      operationKeys.current.set(input, value);
    }
    return value;
  }
  const activeSessionKey = useRef<string | null>(sessionKey);
  const unconfirmed = useRef<{
    toastId: string;
    key: string;
    command: SeoCommand;
    success: string;
  } | null>(null);
  useSeoWorkspaceSessionGuard(sessionKey, activeSessionKey, unconfirmed);
  async function execute(
    command: SeoCommand,
    success = t("saved"),
    handleRefusal?: (error: SeoActionError) => boolean,
    onAnalysisAccepted?: (analyses: ProjectSeoWorkspace["analyses"]) => void,
  ) {
    if (pendingRef.current || activeSessionKey.current !== sessionKey)
      return false;
    const key = seoLaunchKey(command);
    const previous = unconfirmed.current;
    function offerReplay(attempt: NonNullable<typeof unconfirmed.current>) {
      toast.error(t("analysis.unconfirmed"), {
        id: attempt.toastId,
        closeButton: true,
        duration: Infinity,
        action: {
          label: t("analysis.retryPrevious"),
          onClick: () => {
            // The toast can outlive the form. Its refusal must never offer consent on another form.
            if (unconfirmed.current === attempt)
              void execute(attempt.command, attempt.success);
          },
        },
      });
    }
    if (key && previous) {
      if (previous.key !== key) {
        offerReplay(previous);
        return false;
      }
      command = previous.command;
      success = previous.success;
    }
    function rememberLaunch() {
      if (!key || seoReviewIdentity(command) !== "session") return false;
      const attempt = {
        toastId: previous?.toastId ?? crypto.randomUUID(),
        key,
        command,
        success,
      };
      unconfirmed.current = attempt;
      offerReplay(attempt);
      return true;
    }
    let received = false;
    pendingRef.current = true;
    setPending(true);
    try {
      const response = await mutateSeo({
        owner,
        command,
        ...(seoReviewIdentity(command) && session?.user.id
          ? {
              briefViewer: {
                userId: session.user.id,
                sessionId: session.session.id,
                organizationId: session.session.activeOrganizationId ?? null,
              },
            }
          : {}),
      });
      received = true;
      if (activeSessionKey.current !== sessionKey) return false;
      if (
        !response.ok &&
        ((response.error.status ?? 0) >= 500 ||
          (!response.error.status &&
            response.error.code === CommonErrorCode.INTERNAL_SERVER_ERROR)) &&
        rememberLaunch()
      )
        return false;
      if (key && unconfirmed.current?.key === key) {
        toast.dismiss?.(unconfirmed.current.toastId);
        unconfirmed.current = null;
      }
      if (!response.ok) {
        if (handleRefusal?.(response.error)) return false;
        const reason = seoSearchConsoleWarning(response.error.kind);
        if (reason) {
          toast.error(t(`analysis.coverage.${reason}`));
          return false;
        }
        toast.error(
          response.error.kind === CORE_API_ERROR_KINDS.INSUFFICIENT_BALANCE
            ? t("notEnoughCredits")
            : response.error.status === 409
              ? t("conflict")
              : t("saveFailed"),
        );
        // A conflict means this view is stale: read the current revision so the next try can land.
        if (response.error.status === 409) {
          if (
            command.kind === "request_analysis" &&
            (command.body.sharedBrief || command.body.setupGoal)
          )
            await brief.reload();
          await refetchForViewer();
        }
        return false;
      }
      if (
        command.kind === "request_analysis" ||
        command.kind === "create_monitor"
      ) {
        for (const [key, value] of operationKeys.current)
          if (
            value ===
            (command.kind === "request_analysis"
              ? command.body.idempotencyKey
              : command.body.operationId)
          )
            operationKeys.current.delete(key);
      }
      if (
        command.kind === "record_page_change" ||
        command.kind === "sync_statistics" ||
        command.kind === "import_audit" ||
        (command.kind === "request_analysis" && command.body.setupGoal)
      )
        await brief.invalidate();
      toast.success(success);
      if (response.value) onAnalysisAccepted?.(response.value);
      setDialog(null);
      await refetchForViewer();
      return true;
    } catch {
      if (activeSessionKey.current !== sessionKey) return false;
      if (!received && rememberLaunch()) return false;
      toast.error(t("saveFailed"));
      return false;
    } finally {
      pendingRef.current = false;
      setPending(false);
    }
  }
  // A row that names the strategy actions (Agent tab, Competitors list) leads to their group. The group opens in
  // full and takes the focus once. A count of other actions (the plan) leads to the top of the list and opens no group.
  const [shownStrategy, setShownStrategy] = useState<
    false | "strategy" | "list"
  >(false);
  function showStrategy() {
    setShownStrategy("strategy");
    void setFilters({ ...SEO_FILTER_RESETS.actions, actions: null });
  }
  function showActions() {
    setShownStrategy("list");
    void setFilters({ ...SEO_FILTER_RESETS.actions, actions: null });
  }
  // The lead of the Agent tab opens its action on the Actions tab, in the list with the other actions.
  const [shownAction, setShownAction] = useState<string | null>(null);
  const [highlightedAction, setHighlightedAction] = useState<string | null>(
    null,
  );
  const [prevTab, setPrevTab] = useState(filters.tab);
  const hasActionKey = (key: string) =>
    data.actions.some((action) => seoActionKey(action) === key);
  if (prevTab !== filters.tab) {
    setPrevTab(filters.tab);
    if (prevTab === "actions") {
      if (shownAction !== null) setShownAction(null);
      if (highlightedAction !== null) setHighlightedAction(null);
      if (shownStrategy !== false) setShownStrategy(false);
    }
  } else if (filters.tab === "actions") {
    // Clear the request when the action leaves the list (even if it was the last action and the list unmounts).
    if (shownAction !== null && !hasActionKey(shownAction))
      setShownAction(null);
    if (highlightedAction !== null && !hasActionKey(highlightedAction))
      setHighlightedAction(null);
  }
  const showAction = (key: string) => {
    setHighlightedAction(null);
    setShownAction(key);
    void setFilters(SEO_FILTER_RESETS.actions);
  };
  const highlightAction = (key: string) => {
    setShownAction(null);
    setHighlightedAction(key);
    void setFilters(SEO_FILTER_RESETS.actions);
  };
  const chatIdentity = JSON.stringify([
    session?.session.activeOrganizationId,
    session?.user.id,
    data.auditId,
  ]);
  const {
    chatOpen,
    setChatOpen,
    chatDraft,
    setChatDraft,
    chatQuestion,
    setChatQuestion,
    setChatSending,
    openChat,
  } = useSeoChatState(chatIdentity);
  const filteredKeywords = data.keywords.filter((row) =>
    row.keyword.toLocaleLowerCase().includes(keywordSearch.toLocaleLowerCase()),
  );
  const filteredQueries = (data.searchQueries?.rows ?? []).filter((row) =>
    row.query.toLocaleLowerCase().includes(keywordSearch.toLocaleLowerCase()),
  );
  /** Saving a measured query as a tracked keyword still needs a chosen Market. */
  function trackQuery(row: { query: string; pageUrl: string }) {
    setDialog("keyword");
    setKeywordDraft({
      keyword: row.query,
      pageId: data.pages.find((page) => page.url === row.pageUrl)?.id ?? null,
    });
  }
  const filteredCompetitors = data.competitors.filter((row) =>
    competitorMatchesSearch(row, competitorSearch),
  );
  function toggleKeyword(row: ProjectSeoKeyword) {
    return execute({
      kind: "save_keyword",
      body: {
        keyword: row.keyword,
        countryCode: row.countryCode,
        languageCode: row.languageCode,
        pageId: seoKeywordTargetPageId(row, data.pages),
        priority: row.priority,
        saved: !row.saved,
        ...(row.version > 0 ? { expectedVersion: row.version } : {}),
      },
    });
  }
  function openKeywordEdit(row: ProjectSeoKeyword) {
    setEditingKeyword(row);
    setDialog("edit_keyword");
  }
  function toggleCompetitor(row: ProjectSeoCompetitor) {
    return execute({
      kind: "save_competitor",
      body: {
        url: row.url,
        confirmed: !row.confirmed,
        ...(row.version > 0 ? { expectedVersion: row.version } : {}),
      },
    });
  }
  function acknowledgeReview(action: ProjectSeoAction) {
    const review = action.followUpReview;
    const page = data.pages.find((p) => p.url === action.pageUrl);
    if (!review || !page) return;
    return execute({
      kind: "acknowledge_review",
      body: {
        pageId: page.id,
        view: seoReviewView(data.scope, filters.pageId ? page.id : null),
        actionId: action.id,
        kind: review.kind,
        period: review.period,
        baselineObservationId: review.baselineObservationId,
        observationId: review.observationId,
      },
    });
  }
  /** Dismissed hides an action from the worklists; its findings, evidence and verifications stay. */
  function setActionDismissed(
    action: Pick<ProjectSeoAction, "observationId" | "id">,
    dismissed: boolean,
    reason?: string,
  ) {
    return execute(
      {
        kind: "set_action_dismissed",
        observationId: action.observationId,
        actionId: action.id,
        dismissed,
        reason,
      },
      reason
        ? t("actions.dismissed.reasonSaved")
        : dismissed
          ? t("actions.dismissed.saved")
          : t("actions.dismissed.restored"),
    );
  }
  /**
   * Dismissed hides a finding, a plan step or a recommendation from its lists; the evidence stays. Core reads the
   * current view to find the item, as the lists did that show it.
   */
  function setReviewDismissed(
    target: SeoReviewTarget &
      Pick<SetProjectSeoReviewDismissedRequest, "additionalFindingIds">,
    dismissed: boolean,
    success = dismissed
      ? t("actions.dismissed.reviewSaved")
      : t("actions.dismissed.reviewRestored"),
    reason?: string,
  ) {
    return execute(
      {
        kind: "set_review_dismissed",
        body: {
          ...target,
          dismissed,
          reason,
          view: seoReviewView(data.scope, filters.pageId),
        },
      },
      success,
    );
  }
  function createActionTask(
    action: Pick<ProjectSeoAction, "observationId" | "id">,
  ) {
    return execute({
      kind: "create_action_task",
      body: {
        observationId: action.observationId,
        actionId: action.id,
        idempotencyKey: operationKey(
          `action:${action.observationId}:${action.id}`,
        ),
      },
    });
  }
  const setupGoalPageId =
    setup?.check === "next" &&
    !hasPreviousCheck &&
    !data.analyses.length &&
    filters.tab === "agent"
      ? data.scope.pageIds[0]
      : undefined;
  const [advancedScope, setAdvancedScope] = useState<string | null>(null);
  const setupGoalAdvanced =
    Boolean(setupGoalPageId) && advancedScope === setupScopeKey;
  if (advancedScope !== null && !setupGoalAdvanced) setAdvancedScope(null);
  function setSetupGoalAdvanced(open: boolean) {
    setAdvancedScope(open && setupGoalPageId ? setupScopeKey : null);
  }
  const brief = useSeoBrief(
    owner,
    session?.user.id,
    session?.session.activeOrganizationId ?? null,
    setupGoalAdvanced ||
      dialog === "brief" ||
      dialog === "analysis" ||
      filters.tab === "actions" ||
      filters.tab === "health" ||
      (filters.tab === "agent" &&
        (data.actions.length > 0 ||
          data.observations.some((row) => row.planCandidates?.length))),
  );
  const setupGoalSuggestion = useSeoGoalSuggestion(
    owner,
    session?.user.id,
    session?.session.activeOrganizationId ?? null,
    setupGoalAdvanced &&
      setupGoalPageId &&
      brief.data &&
      Number.isInteger(brief.data.revision) &&
      canSetBriefPage(brief.data.pages, setupGoalPageId) &&
      !brief.data.pages.some(
        (page) => page.pageId === setupGoalPageId && page.action,
      )
      ? setupGoalPageId
      : undefined,
  );
  const statisticsSync = useSeoAutopilot({
    data,
    refreshBrief: brief.invalidate,
    viewerKey: identity,
    enabled:
      Boolean(session?.user.id) &&
      Boolean(result.data) &&
      !invalidDates &&
      data.scope.pageIds.length > 0 &&
      data.availableActions.canSyncMetrics,
    channel: filters.channel,
    searchType: filters.searchType,
  });
  return {
    data,
    reviewDismissals,
    brief,
    setupGoalAdvanced,
    setSetupGoalAdvanced,
    setupGoalPageId,
    setupGoalSuggestion,
    setupScopeKey,
    reviewGoal: reviewGoal?.scopeKey === setupScopeKey ? reviewGoal : null,
    statisticsSync,
    setup,
    waitingForGoogle,
    googleConnected: google.data?.status === "connected",
    setupHistoryError:
      needsSetupHistory && setupHistory.isError && !setupHistory.data,
    retrySetupHistory: () => setupHistory.refetch(),
    refresh: refetchForViewer,
    skipGoogleSetup,
    viewerKey: identity,
    openChat,
    shownStrategy,
    setShownStrategy,
    showStrategy,
    showActions,
    shownAction,
    setShownAction,
    showAction,
    highlightedAction,
    setHighlightedAction,
    highlightAction,
    chatDraft,
    setChatDraft,
    chatQuestion,
    setChatQuestion,
    setChatSending,
    chatOpen,
    setChatOpen,
    pickedPlanId,
    setPickedPlanId,
    owner,
    filteredKeywords,
    filteredQueries,
    trackQuery,
    keywordDraft,
    analysisKind,
    openAnalysis,
    openMonitor,
    trackFixCheck,
    filteredCompetitors,
    toggleKeyword,
    openKeywordEdit,
    editingKeyword,
    toggleCompetitor,
    createActionTask,
    acknowledgeReview,
    setActionDismissed,
    setReviewDismissed,
    loadingScope: !result.data && !waitingForSession,
    /** The page shows the read of other dates while the read of the picked ones loads. */
    updating: result.isPlaceholderData,
    waitingForSession,
    waitingForContext:
      !result.data && initialIdentity !== null && identity !== initialIdentity,
    filters,
    setFilters,
    result,
    invalidDates,
    dialog,
    setDialog,
    statisticsSource,
    openStatistics,
    pending,
    execute,
    operationKey,
    keywordSearch,
    setKeywordSearch,
    competitorSearch,
    setCompetitorSearch,
  };
}

export type SeoWorkspaceModel = ReturnType<typeof useSeoWorkspace>;

/** One action of one check; action ids repeat across checks. */
export function seoActionKey(action: { observationId: string; id: string }) {
  return `${action.observationId}:${action.id}`;
}

/** A manual Run uses the frozen schedule revision. Other launches use their Core idempotency key. */
function seoLaunchKey(command: SeoCommand) {
  if (command.kind === "request_analysis") return command.body.idempotencyKey;
  if (command.kind === "create_monitor") return command.body.operationId;
  if (command.kind === "monitor_run_now")
    return `run:${command.monitorId}:${command.expectedRevision}`;
  if (command.kind === "continue_crawl") return command.idempotencyKey;
  return null;
}
