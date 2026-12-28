"use client";

import {
  type ProjectSocialConnection,
  type ProjectSocialProvider as ProjectSocialProviderValue,
  type SocialPost,
  type SocialPostStatus,
  type SocialQueueSlot,
} from "@sokosumi/core-client";
import {
  isValidTimezone,
  SOCIAL_POST_MIN_SCHEDULE_LEAD_MS,
} from "@sokosumi/utils";
import {
  AlertTriangle,
  Check,
  ExternalLink,
  Eye,
  FileText,
  Link2,
  MoreHorizontal,
  RefreshCw,
  RotateCcw,
} from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useFormatter, useTimeZone, useTranslations } from "next-intl";
import { parseAsString, parseAsStringEnum, useQueryState } from "nuqs";
import { type ReactNode, useRef, useState } from "react";
import { toast } from "sonner";
import { ProjectSocialAccounts } from "@/app/projects/components/project-social-accounts";
import { SocialLoadError } from "@/app/projects/components/social-posts/social-load-error";
import { SocialPostAlexaBadge } from "@/app/projects/components/social-posts/social-post-alexa-badge";
import type { SocialPostComposerMode } from "@/app/projects/components/social-posts/social-post-composer-dialog";
import { SocialPostComposerDialog } from "@/app/projects/components/social-posts/social-post-composer-dialog";
import { SocialPostStatusBadge } from "@/app/projects/components/social-posts/social-post-status-badge";
import { useSocialCompose } from "@/app/social/components/social-compose-context";
import { PageEmpty } from "@/components/common/page-empty";
import { PageHeader } from "@/components/page-header";
import { SearchablePageContent } from "@/components/searchable-page-content";
import {
  SOCIAL_POST_PROVIDERS,
  SocialPlatformFilter,
} from "@/components/social-platform-filter";
import { SocialPostProviderIcon } from "@/components/social-post-provider-icon";
import { TimezoneLabel } from "@/components/timezone-label";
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
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { LIST_BOX_CLASS } from "@/components/ui/holder-surface";
import {
  SEGMENTED_TABS_LIST_CLASS_NAME,
  Tabs,
  TabsContent,
  TabsList,
} from "@/components/ui/tabs";
import { useSocialProviderAvailability } from "@/contexts/social-provider-availability-context";
import { useSocialMissingPostToast } from "@/hooks/effects/use-social-missing-post-toast";
import { DEFAULT_TIME_ZONE } from "@/i18n/time-zone";
import type { ActionResultDto } from "@/lib/actions/action-result";
import {
  type ActionError,
  toActionRejectionError,
} from "@/lib/actions/errors/action-error";
import { CommonErrorCode } from "@/lib/actions/errors/error-codes/common";
import {
  approveProjectSocialPost,
  cancelProjectSocialPost,
  duplicateProjectSocialPost,
  publishProjectSocialPost,
  resumeProjectSocialPostThread,
  updateProjectSocialPost,
} from "@/lib/actions/project/action";
import { getDefaultTimezone } from "@/lib/schedules/timezones";
import {
  clearSocialComposePrefill,
  peekSocialComposePrefill,
} from "@/lib/social-compose-prefill";
import { cn } from "@/lib/utils";
import { loadMoreSocialPosts } from "./actions";
import {
  SECTION_ORDER,
  SECTION_STATUSES,
  type SectionKey,
  SOCIAL_TABS,
  type SocialTab,
} from "./constants";
import {
  accountChipLabel,
  formatComposerHandle,
} from "./social-post-account-chip-label";
import { socialPostCreatorLabel } from "./social-post-creator-label";
import {
  calendarDateParam,
  isBrowserOffline,
  isRevisionConflict,
  isTimeoutRejection,
  postsInSection,
  searchSocialPosts,
  sectionOf,
  upsertPost,
  withoutActions,
} from "./social-post-list";
import {
  SocialPostNoMatches,
  SocialPostRowSkeleton,
} from "./social-post-list-feedback";
import { SocialPostMediaThumb } from "./social-post-media-thumb";
import { SocialPostMetrics } from "./social-post-metrics";
import { SocialPostPreview } from "./social-post-preview";
import { SocialPostPreviewDialog } from "./social-post-preview-dialog";
import { SocialPostPreviewFailure } from "./social-post-preview-failure";
import { publishFailureCopy } from "./social-post-publish-failure";
import {
  SocialPostQuoteBadge,
  socialPostQuoteAttentionCopy,
  useReportMovedSocialPostQuotes,
} from "./social-post-quote";
import { SocialPostStatistics } from "./social-post-statistics";
import { SocialPostThreadBadge } from "./social-post-thread-badge";
import { getSocialReconnections } from "./social-reconnection";
import { SocialTabTrigger, useSocialTab } from "./social-tab-trigger";

interface ProjectSocialPostsProps {
  sectionCounts?: Record<SectionKey, number>;
  searchQuery?: string;
  searchField?: ReactNode;
  queueSlots?: SocialQueueSlot[];
  /** Social's calendar, shown as the first tab when given. */
  calendar?: ReactNode;
  /** The project's Social accounts, shown as the last tab when given. */
  accounts?: ReactNode;
  /** The page's heading. The preview alone has none. */
  title?: string;
  /** Page actions (New post) in the header. */
  actions?: ReactNode;
  /** Active connections only; drives the account picker. */
  connections: ProjectSocialConnection[];
  /**
   * Managed accounts on the Accounts tab (active, pending, reconnect).
   * Defaults to `connections.length` when the page only loaded actives.
   */
  accountCount?: number;
  /** Closing or closed projects cannot reconnect accounts. */
  connectDisabled?: boolean;
  managedConnections?: ProjectSocialConnection[];
  affectedPosts?: SocialPost[];
  /** The Accounts first page failed, so do not pretend there are none. */
  accountsFailed?: boolean;
  /** The Calendar first page failed, so do not pretend there are no posts. */
  calendarFailed?: boolean;
  posts: SocialPost[];
  /** List tabs whose first page failed to load. */
  failedSections?: readonly SectionKey[];
  nextCursors?: Partial<Record<SectionKey, string | null>>;
  projectId: string;
  /** Render only the post dialog and its actions for an unscoped calendar. */
  previewOnly?: boolean;
  /**
   * A CMO Project: CMO writes and schedules its posts, so they can be read
   * and previewed here but not changed (ADR 0066).
   */
  readOnly?: boolean;
  returnFocus?: () => void;
  /**
   * The post a link names (`?postId=`), opened in a preview without changing tabs.
   */
  selectedPostId?: string;
  /** The same `?postId=` even when that post is gone, so the page can say so. */
  requestedPostId?: string;
  /** The named post request failed, so do not pretend the link is gone. */
  selectedPostFailed?: boolean;
}

/** Statuses whose previous attempt already ran, so the publish action reads as a retry. */
const RETRY_STATUSES: readonly SocialPostStatus[] = ["FAILED", "MISSED"];

function retryLabel(post: SocialPost): string {
  const text = post.text.trim();
  if (text) return text.length > 48 ? `${text.slice(0, 47)}…` : text;
  return post.socialConnection?.externalHandle ?? post.provider;
}

interface BulkResult {
  postId: string;
  label: string;
  ok: boolean;
  /** What happened when it worked; Retry's reads "Published". */
  done?: string;
  error?: string;
}

type BulkAction = "retry" | "approve";

/** Core schedules an approved post whose time is still far enough ahead, and keeps any other as a draft. */
function approvalSchedules(post: SocialPost): boolean {
  return (
    post.scheduledAt != null &&
    new Date(post.scheduledAt).getTime() >=
      Date.now() + SOCIAL_POST_MIN_SCHEDULE_LEAD_MS
  );
}
type LoadMoreErrorKind = "offline" | "timeout" | "failed";

const LOAD_MORE_ERROR_COPY = {
  offline: "loadMoreOffline",
  timeout: "loadMoreTimeout",
  failed: "loadMoreError",
} as const;

function actionSubject(post: SocialPost, untitled: string): string {
  const handle = formatComposerHandle(
    post.socialConnection?.externalHandle ?? null,
  );
  if (handle) return handle;
  const name = post.socialConnection?.displayName?.trim();
  if (name) return name;
  return untitled;
}

function previewAccountFor(
  post: SocialPost,
  connections: ProjectSocialConnection[],
) {
  const connection = post.socialConnection;
  if (!connection) return null;
  return {
    handle: connection.externalHandle,
    displayName: connection.displayName,
    avatarUrl:
      connections.find((candidate) => candidate.id === connection.id)
        ?.avatarUrl ?? connection.avatarUrl,
  };
}

export function ProjectSocialPosts({
  accounts,
  sectionCounts,
  searchQuery = "",
  searchField,
  accountCount,
  connectDisabled = false,
  managedConnections,
  affectedPosts = [],
  accountsFailed = false,
  title,
  actions,
  calendar,
  calendarFailed = false,
  connections,
  posts: initialPosts,
  queueSlots,
  failedSections = [],
  nextCursors,
  projectId,
  selectedPostId,
  requestedPostId,
  selectedPostFailed = false,
  previewOnly = false,
  readOnly = false,
  returnFocus,
}: ProjectSocialPostsProps) {
  const { enabledProviders, isProviderEnabled } =
    useSocialProviderAvailability();
  /** The one check for the approve checkbox, toolbar and submit; CMO Projects stay read-only. */
  function canBulkApprove(post: SocialPost): boolean {
    return !readOnly && post.canApprove && post.status === "NEEDS_APPROVAL";
  }
  function canRetryPost(post: SocialPost): boolean {
    return (
      !readOnly &&
      isProviderEnabled(post.provider) &&
      RETRY_STATUSES.includes(post.status) &&
      post.canPublishNow
    );
  }

  const router = useRouter();
  const accountsHref = `/social?projectId=${encodeURIComponent(projectId)}&tab=accounts`;
  const t = useTranslations("App.Projects.SocialPosts");
  const tSearch = useTranslations("App.PageSearch");
  const reportMovedQuotes = useReportMovedSocialPostQuotes();
  const formatter = useFormatter();
  const displayTimezone = useTimeZone() ?? DEFAULT_TIME_ZONE;
  const [syncedPosts, setSyncedPosts] = useState(initialPosts);
  const [posts, setPosts] = useState(initialPosts);
  const [cursors, setCursors] = useState(nextCursors ?? {});
  const [loadingSection, setLoadingSection] = useState<SectionKey | null>(null);
  const [loadMoreError, setLoadMoreError] = useState<{
    section: SectionKey;
    kind: LoadMoreErrorKind;
  } | null>(null);
  const [tabParam, setTabParam] = useSocialTab();
  const [provider, setProvider] = useQueryState(
    "provider",
    parseAsStringEnum<ProjectSocialProviderValue>(SOCIAL_POST_PROVIDERS),
  );
  const [timezone] = useQueryState("timezone", parseAsString);
  const [, setDate] = useQueryState("date", parseAsString);
  const sourceRef = useRef(initialPosts);
  sourceRef.current = initialPosts;
  // Posts shown ahead of a write that has not answered. A fresh server list
  // arrives with every answer and does not know them yet.
  const [unanswered, setUnanswered] = useState<readonly SocialPost[]>([]);
  if (syncedPosts !== initialPosts) {
    setSyncedPosts(initialPosts);
    setPosts(unanswered.reduce(upsertPost, initialPosts));
    setCursors(nextCursors ?? {});
    setLoadMoreError(null);
  }
  const [composer, setComposer] = useState<SocialPostComposerMode | null>(null);
  // Social's top-level New post menu opens a fresh composer through context.
  const compose = useSocialCompose();
  const studioPrefill = compose?.open
    ? peekSocialComposePrefill(projectId)
    : null;
  const composerMode: SocialPostComposerMode | null = readOnly
    ? null
    : (composer ??
      (compose?.open
        ? ({
            kind: "create",
            ...peekSocialComposePrefill(projectId),
            scheduledAt: compose.scheduledAt ?? undefined,
            ...studioPrefill,
            source: studioPrefill ? "studio" : undefined,
          } satisfies SocialPostComposerMode)
        : null));
  const [cancelTarget, setCancelTarget] = useState<SocialPost | null>(null);
  const [publishTarget, setPublishTarget] = useState<SocialPost | null>(null);
  const [publishPending, setPublishPending] = useState(false);
  const [actionPendingPostId, setActionPendingPostId] = useState<string | null>(
    null,
  );
  const [duplicatePending, setDuplicatePending] = useState(false);
  const [selectedRetryIds, setSelectedRetryIds] = useState<ReadonlySet<string>>(
    new Set(),
  );
  const [bulkOpen, setBulkOpen] = useState(false);
  // Outlives `bulkOpen` so the dialog keeps its copy while it animates closed.
  const [bulkKind, setBulkKind] = useState<BulkAction>("retry");
  // Post id to the revision the person saw when they picked it.
  const [selectedApprovals, setSelectedApprovals] = useState<
    ReadonlyMap<string, number>
  >(new Map());
  const [bulkPending, setBulkPending] = useState(false);
  const [bulkResults, setBulkResults] = useState<BulkResult[] | null>(null);
  // The target outlives `previewOpen` so the dialog keeps its content while it
  // animates closed.
  const [previewTarget, setPreviewTarget] = useState<SocialPost | null>(
    initialPosts.find((post) => post.id === selectedPostId) ?? null,
  );
  const [previewOpen, setPreviewOpen] = useState(Boolean(selectedPostId));
  const [linkedPostId, setLinkedPostId] = useState(selectedPostId);
  if (linkedPostId !== selectedPostId) {
    setLinkedPostId(selectedPostId);
    const linkedPost =
      initialPosts.find((post) => post.id === selectedPostId) ?? null;
    setPreviewTarget(linkedPost);
    setPreviewOpen(Boolean(linkedPost));
  }

  useSocialMissingPostToast({
    requestedPostId,
    selectedPostId,
    selectedPostFailed,
    t,
  });

  const bulkApproveBarRef = useRef<HTMLDivElement>(null);
  const sectionRef = useRef<HTMLElement>(null);

  function handleCloseAutoFocus(event: Event) {
    if (!returnFocus) return;
    event.preventDefault();
    if (!composerMode && !cancelTarget && !publishTarget && !bulkOpen)
      returnFocus();
  }

  const [reconnectedAccounts, setReconnectedAccounts] = useState<
    ProjectSocialConnection[]
  >([]);
  const [retryPosts, setRetryPosts] = useState<SocialPost[]>([]);
  const [retryPending, setRetryPending] = useState(false);
  const managed = (managedConnections ?? connections).map(
    (connection) =>
      reconnectedAccounts.find((next) => next.id === connection.id) ??
      connection,
  );
  const allAffectedPosts = posts.reduce(upsertPost, affectedPosts);
  const reconnections = readOnly
    ? []
    : getSocialReconnections(managed, allAffectedPosts);

  function handleReconnected(connection: ProjectSocialConnection): void {
    const failedPosts =
      reconnections
        .find((item) => item.connection.id === connection.id)
        ?.affectedPosts.filter((post) => post.status === "FAILED") ?? [];
    setReconnectedAccounts((current) => [
      ...current.filter((item) => item.id !== connection.id),
      connection,
    ]);
    setRetryPosts(failedPosts);
  }

  async function handleRetryReconnected(): Promise<void> {
    if (retryPending) return;
    setRetryPending(true);
    const remaining: SocialPost[] = [];
    try {
      for (const target of retryPosts) {
        try {
          const result = await publishProjectSocialPost({
            projectId,
            postId: target.id,
            revision: target.revision,
          });
          if (!result.ok) {
            handleActionError(result.error);
            remaining.push(target);
          } else {
            setPosts((current) => upsertPost(current, result.value));
            reportMovedQuotes(result.value);
            if (result.value.status !== "PUBLISHED") {
              remaining.push(result.value);
              toast.error(
                t("toasts.publishFailed", {
                  error: publishFailureCopy(
                    result.value,
                    t,
                    (values) => formatter.list(values, { type: "conjunction" }),
                    enabledProviders,
                  ),
                }),
              );
            }
          }
        } catch (error) {
          handleActionError(toActionRejectionError(error), error);
          remaining.push(target);
        }
      }
      setRetryPosts(remaining);
      router.refresh();
    } finally {
      setRetryPending(false);
    }
  }

  // Needs attention is a tab only while something needs it. Once the last
  // post in it is dealt with, the page goes back to its first tab.
  const hasCalendar = calendar !== undefined || calendarFailed;
  const tabs: SocialTab[] = SOCIAL_TABS.filter((candidate) => {
    if (candidate === "calendar") return hasCalendar;
    if (candidate === "accounts") return accounts !== undefined;
    return (
      candidate !== "attention" ||
      (sectionCounts?.[candidate] ?? postsInSection(posts, candidate).length) >
        0 ||
      (Boolean(searchQuery) && tabParam === candidate) ||
      reconnections.length > 0 ||
      Boolean(cursors[candidate]) ||
      failedSections.includes(candidate)
    );
  });
  const tab: SocialTab =
    tabParam && tabs.includes(tabParam) ? tabParam : tabs[0];
  const listedAccountCount = accountCount ?? connections.length;
  const accountPrompt =
    readOnly || accounts === undefined || tab === "accounts" || accountsFailed
      ? null
      : listedAccountCount === 0
        ? "connect"
        : connections.length === 0 &&
            !(tab === "attention" && reconnections.length > 0)
          ? "reconnect"
          : null;
  const retryablePosts = searchSocialPosts(
    postsInSection(posts, "attention"),
    searchQuery,
  ).filter(
    (post) =>
      canRetryPost(post) && (provider === null || post.provider === provider),
  );
  const selectedRetryablePosts = retryablePosts.filter((post) =>
    selectedRetryIds.has(post.id),
  );
  const allRetryableSelected =
    retryablePosts.length > 0 &&
    selectedRetryablePosts.length === retryablePosts.length;
  const someRetryableSelected = selectedRetryablePosts.length > 0;
  // No select-all: each approval is a choice made on a post the person saw.
  const approvablePosts = searchSocialPosts(
    postsInSection(posts, "drafts"),
    searchQuery,
  ).filter(
    (post) =>
      canBulkApprove(post) && (provider === null || post.provider === provider),
  );
  const selectedApprovablePosts = approvablePosts.filter((post) =>
    selectedApprovals.has(post.id),
  );
  const approving = bulkKind === "approve";

  function showTab(next: SocialTab | null): void {
    void setTabParam(next);
  }

  function handleActionError(error: ActionError, cause?: unknown): void {
    if (error.code === CommonErrorCode.UNAUTHENTICATED) {
      toast.error(t("toasts.unauthenticated"), {
        action: {
          label: t("toasts.unauthenticatedAction"),
          onClick: () => router.push("/signin"),
        },
      });
      return;
    }
    if (isRevisionConflict(error)) {
      setPublishTarget(null);
      toast.error(t("toasts.conflict"));
      setComposer(null);
      compose?.setOpen(false);
      setCancelTarget(null);
      router.refresh();
      return;
    }
    if (isBrowserOffline()) {
      toast.error(t("toasts.offline"));
      return;
    }
    if (isTimeoutRejection(cause)) {
      toast.error(t("toasts.timeout"));
      return;
    }
    if (error.status === 409) {
      toast.error(error.message || t("toasts.failed"), {
        duration: Infinity,
        closeButton: true,
      });
      return;
    }
    toast.error(error.message || t("toasts.failed"));
  }

  async function handleLoadMore(section: SectionKey): Promise<void> {
    const cursor = cursors[section];
    if (!cursor || loadingSection) return;
    const source = initialPosts;
    setLoadingSection(section);
    setLoadMoreError(null);
    try {
      const page = await loadMoreSocialPosts({ projectId, section, cursor });
      if (sourceRef.current !== source) return;
      setPosts((current) => page.posts.reduce(upsertPost, current));
      setCursors((current) => ({ ...current, [section]: page.nextCursor }));
    } catch (error) {
      setLoadMoreError({
        section,
        kind: isBrowserOffline()
          ? "offline"
          : isTimeoutRejection(error)
            ? "timeout"
            : "failed",
      });
    } finally {
      setLoadingSection(null);
    }
  }

  function showPost(post: SocialPost): void {
    setPreviewTarget((current) => (current?.id === post.id ? post : current));
    setPosts((current) => upsertPost(current, post));
  }

  /**
   * Shows `shown` the way a saved post shows, before Core answers. A failed
   * write puts `post` and the tab back, and reports the error.
   */
  async function saveShowing(
    post: SocialPost,
    shown: SocialPost,
    write: () => Promise<ActionResultDto<SocialPost, ActionError>>,
  ): Promise<SocialPost | null> {
    const tabBefore = tabParam;
    shown = withoutActions(shown);
    handleSaved(shown);
    setUnanswered((current) => [...current, shown]);
    function putBack(): void {
      showPost(post);
      void setTabParam(tabBefore);
    }
    try {
      const result = await write();
      if (!result.ok) {
        putBack();
        // The reader has moved on by now: a conflict here must not close a
        // composer or dialog they opened since.
        if (isRevisionConflict(result.error)) {
          toast.error(t("toasts.conflict"));
          router.refresh();
        } else handleActionError(result.error);
        return null;
      }
      // Core decides the status. Where it differs from the one shown, the
      // post may belong on another tab.
      if (result.value.status === shown.status) showPost(result.value);
      else handleSaved(result.value);
      return result.value;
    } catch (error) {
      putBack();
      handleActionError(toActionRejectionError(error), error);
      return null;
    } finally {
      setUnanswered((current) => current.filter((held) => held !== shown));
    }
  }

  function handleSaved(post: SocialPost): void {
    showPost(post);
    // Follow the post to the list that still shows it. A failed or missed
    // post that just left that list should not yank the page to the calendar
    // while other posts still need attention.
    // Calendar entries are server-rendered. Every save is an action that
    // revalidates, so its response carries them: no router.refresh() here.
    const nextSection = sectionOf(post);
    const previous = posts.find((candidate) => candidate.id === post.id);
    const attentionRemains = posts.some(
      (candidate) =>
        candidate.id !== post.id &&
        SECTION_STATUSES.attention.includes(candidate.status),
    );
    const stayOnAttention =
      previous !== undefined &&
      RETRY_STATUSES.includes(previous.status) &&
      attentionRemains;
    const openCalendar =
      nextSection === undefined &&
      (previewOnly || (hasCalendar && !stayOnAttention));
    if (openCalendar && post.scheduledAt) {
      const zone =
        timezone && isValidTimezone(timezone) ? timezone : getDefaultTimezone();
      void setDate(calendarDateParam(post.scheduledAt, zone));
    }
    if (previewOnly) {
      return;
    }
    if (nextSection) {
      showTab(nextSection);
      return;
    }
    if (stayOnAttention) {
      return;
    }
    showTab(hasCalendar ? "calendar" : null);
  }

  async function handleDuplicate(post: SocialPost): Promise<void> {
    if (duplicatePending) return;
    setDuplicatePending(true);
    try {
      const result = await duplicateProjectSocialPost({
        projectId,
        postId: post.id,
      });
      if (!result.ok) {
        handleActionError(result.error);
        return;
      }
      handleSaved(result.value);
      toast.success(t("toasts.duplicated"));
    } catch (error) {
      handleActionError(toActionRejectionError(error), error);
    } finally {
      setDuplicatePending(false);
    }
  }

  async function handleConfirmCancel(): Promise<void> {
    const target = cancelTarget;
    if (!target) return;
    setCancelTarget(null);
    const canceled = await saveShowing(
      target,
      { ...target, status: "CANCELED" },
      () =>
        cancelProjectSocialPost({
          projectId,
          postId: target.id,
          revision: target.revision,
        }),
    );
    if (!canceled) return;
    toast.success(
      t(
        RETRY_STATUSES.includes(target.status)
          ? "toasts.dismissed"
          : "toasts.canceled",
      ),
    );
  }

  async function handleConfirmPublish(
    confirmedTarget?: SocialPost,
  ): Promise<void> {
    const target = confirmedTarget ?? publishTarget;
    if (!target || publishPending) return;
    setPublishPending(true);
    try {
      const result = await publishProjectSocialPost({
        projectId,
        postId: target.id,
        revision: target.revision,
      });
      if (!result.ok) {
        handleActionError(result.error);
        return;
      }
      const post = result.value;
      handleSaved(post);
      reportMovedQuotes(post);
      if (post.status === "PUBLISHED") {
        toast.success(t("toasts.published"));
      } else if (post.lastError || post.lastAttempt?.errorKind) {
        const error =
          publishFailureCopy(
            post,
            t,
            (values) => formatter.list(values, { type: "conjunction" }),
            enabledProviders,
          ) ?? t("toasts.failed");
        toast.error(t("toasts.publishFailed", { error }));
      } else {
        toast.error(t("toasts.failed"));
      }
    } catch (error) {
      handleActionError(toActionRejectionError(error), error);
    } finally {
      setPublishPending(false);
      setPublishTarget(null);
    }
  }

  function toggleRetrySelection(postId: string, selected: boolean): void {
    setSelectedRetryIds((current) => {
      const next = new Set(current);
      if (selected) next.add(postId);
      else next.delete(postId);
      return next;
    });
  }

  function toggleRetryAll(selected: boolean): void {
    setSelectedRetryIds(
      selected ? new Set(retryablePosts.map((post) => post.id)) : new Set(),
    );
  }

  async function handleConfirmBulkRetry(): Promise<void> {
    const targets = selectedRetryablePosts;
    if (targets.length === 0 || bulkPending) return;
    setBulkPending(true);
    const results: BulkResult[] = [];
    const updated: SocialPost[] = [];
    let sawConflict = false;
    for (const post of targets) {
      try {
        const result = await publishProjectSocialPost({
          projectId,
          postId: post.id,
          revision: post.revision,
        });
        if (!result.ok) {
          if (result.error.code === CommonErrorCode.UNAUTHENTICATED) {
            handleActionError(result.error);
            break;
          }
          if (isRevisionConflict(result.error)) {
            sawConflict = true;
            results.push({
              postId: post.id,
              label: retryLabel(post),
              ok: false,
              error: t("toasts.conflict"),
            });
            continue;
          }
          results.push({
            postId: post.id,
            label: retryLabel(post),
            ok: false,
            error: result.error.message || t("toasts.failed"),
          });
          continue;
        }
        const next = result.value;
        updated.push(next);
        if (next.status === "PUBLISHED") {
          results.push({
            postId: post.id,
            label: retryLabel(post),
            ok: true,
          });
          continue;
        }
        results.push({
          postId: post.id,
          label: retryLabel(post),
          ok: false,
          error:
            publishFailureCopy(
              next,
              t,
              (values) => formatter.list(values, { type: "conjunction" }),
              enabledProviders,
            ) ?? t("toasts.failed"),
        });
      } catch (error) {
        const actionError = toActionRejectionError(error);
        if (actionError.code === CommonErrorCode.UNAUTHENTICATED) {
          handleActionError(actionError);
          break;
        }
        results.push({
          postId: post.id,
          label: retryLabel(post),
          ok: false,
          error: actionError.message || t("toasts.failed"),
        });
      }
    }
    if (updated.length > 0) {
      setPosts((current) => updated.reduce(upsertPost, current));
    }
    setSelectedRetryIds(new Set());
    setBulkResults(results);
    setBulkPending(false);
    const movedQuotes = updated.flatMap((post) => post.movedQuotes ?? []);
    reportMovedQuotes({ movedQuotes });
    if (sawConflict || movedQuotes.length > 0) router.refresh();
  }

  function toggleApproveSelection(post: SocialPost, selected: boolean): void {
    setSelectedApprovals((current) => {
      const next = new Map(current);
      if (selected) next.set(post.id, post.revision);
      else next.delete(post.id);
      return next;
    });
  }

  /**
   * Only the bulk approve dialog lands here. Its button may be disabled or
   * gone once posts are approved, so focus goes to the approve bar, or to the
   * open tab when no post is left waiting.
   */
  function handleBulkCloseAutoFocus(event: Event) {
    if (bulkKind !== "approve") {
      handleCloseAutoFocus(event);
      return;
    }
    const target = bulkApproveBarRef.current?.isConnected
      ? bulkApproveBarRef.current
      : sectionRef.current?.querySelector<HTMLElement>(
          '[role="tab"][aria-selected="true"]',
        );
    if (!target) return;
    event.preventDefault();
    target.focus();
  }

  /** Core decides with its own clock, so any dated post reads as a condition. */
  function approvalPlan(post: SocialPost): string {
    return post.scheduledAt
      ? t("bulkApprove.willSchedule", {
          date: formatter.dateTime(post.scheduledAt, "dateTime"),
        })
      : t("bulkApprove.willDraft");
  }

  /** Approves each picked post at the revision on screen; a post changed since is left for another look. */
  async function handleConfirmBulkApprove(): Promise<void> {
    const targets = selectedApprovablePosts;
    if (targets.length === 0 || bulkPending) return;
    setBulkPending(true);
    const results: BulkResult[] = [];
    const updated: SocialPost[] = [];
    // Picked again after sign-in: posts the session ended on or before.
    const keep = new Map<string, number>();
    let signedOut: ActionError | null = null;
    let sawConflict = false;
    // One at a time, like bulk Retry: a session that ends stops the rest.
    for (const post of targets) {
      const label = retryLabel(post);
      const revision = selectedApprovals.get(post.id) ?? post.revision;
      if (signedOut) {
        keep.set(post.id, revision);
        results.push({
          postId: post.id,
          label,
          ok: false,
          error: t("bulkApprove.skipped"),
        });
        continue;
      }
      let error: ActionError;
      try {
        const result = await approveProjectSocialPost({
          projectId,
          postId: post.id,
          revision,
        });
        if (result.ok) {
          const next = result.value;
          updated.push(next);
          results.push({
            postId: post.id,
            label,
            ok: true,
            done:
              next.status === "SCHEDULED" && next.scheduledAt
                ? t("bulkApprove.scheduled", {
                    date: formatter.dateTime(next.scheduledAt, "dateTime"),
                  })
                : t("bulkApprove.drafted"),
          });
          continue;
        }
        error = result.error;
      } catch (rejection) {
        error = toActionRejectionError(rejection);
      }
      if (error.code === CommonErrorCode.UNAUTHENTICATED) {
        signedOut = error;
        keep.set(post.id, revision);
        results.push({
          postId: post.id,
          label,
          ok: false,
          error: t("bulkApprove.signedOut"),
        });
        continue;
      }
      const conflict = isRevisionConflict(error);
      sawConflict ||= conflict;
      results.push({
        postId: post.id,
        label,
        ok: false,
        error: conflict
          ? t("bulkApprove.conflict")
          : error.message || t("toasts.failed"),
      });
    }
    if (updated.length > 0) {
      setPosts((current) => updated.reduce(upsertPost, current));
    }
    setSelectedApprovals(keep);
    setBulkResults(results);
    setBulkPending(false);
    // Offers sign-in, after the results that show what did go through.
    if (signedOut) handleActionError(signedOut);
    if (sawConflict) router.refresh();
  }

  async function handleApprove(post: SocialPost): Promise<void> {
    const approved = await saveShowing(
      post,
      { ...post, status: approvalSchedules(post) ? "SCHEDULED" : "DRAFT" },
      () =>
        approveProjectSocialPost({
          projectId,
          postId: post.id,
          revision: post.revision,
        }),
    );
    if (approved) toast.success(t("toasts.approved"));
  }

  async function handleResume(post: SocialPost): Promise<void> {
    if (actionPendingPostId || publishPending) return;
    setActionPendingPostId(post.id);
    try {
      const result = await resumeProjectSocialPostThread({
        projectId,
        postId: post.id,
        revision: post.revision,
        confirmedNotPosted: true,
      });
      if (!result.ok) {
        handleActionError(result.error);
        return;
      }
      handleSaved(result.value);
      await handleConfirmPublish(result.value);
    } catch (error) {
      handleActionError(toActionRejectionError(error), error);
    } finally {
      setActionPendingPostId(null);
    }
  }

  async function handleRemoveQuote(post: SocialPost): Promise<void> {
    const updated = await saveShowing(
      post,
      {
        ...post,
        quotedPostId: null,
        quotedPost: null,
        needsAttentionReason: null,
        lastError: null,
      },
      () =>
        updateProjectSocialPost({
          projectId,
          postId: post.id,
          quotedPostId: null,
          revision: post.revision,
        }),
    );
    if (updated) toast.success(t("toasts.updated"));
  }

  function renderPostActions(target: SocialPost, preview = false) {
    const post = readOnly ? withoutActions(target) : target;
    const providerEnabled = isProviderEnabled(post.provider);
    const isRetry = RETRY_STATUSES.includes(post.status);
    // A post that failed or missed its time has one thing left to do, so
    // Retry sits on the row, the way Reconnect does on a Social account.
    const canRetry = providerEnabled && isRetry && post.canPublishNow;
    const canPublishNow = providerEnabled && !isRetry && post.canPublishNow;
    // Preview footer already has Edit and Schedule. Keep the menu for
    // Publish now and Cancel, and hide it when those are gone.
    const showComposeInMenu = !preview;
    const hasMenu =
      canPublishNow ||
      (showComposeInMenu && post.canEdit) ||
      (showComposeInMenu && post.canSchedule) ||
      post.canCancel ||
      post.canDuplicate;
    const subject = actionSubject(post, t("thisDraft"));
    return (
      <div
        className="ms-auto flex flex-wrap items-center gap-2"
        data-testid={preview ? `social-post-${post.id}` : undefined}
      >
        {post.needsAttentionReason && post.canEdit ? (
          <>
            <Button
              type="button"
              variant="outline"
              className="h-auto min-h-11 whitespace-normal md:min-h-10"
              disabled={Boolean(actionPendingPostId)}
              onClick={() => {
                if (preview) setPreviewOpen(false);
                setComposer({ kind: "edit", post, chooseQuote: true });
              }}
            >
              {t("quote.change")}
            </Button>
            <Button
              type="button"
              variant="outline"
              className="min-h-11 md:min-h-10"
              disabled={Boolean(actionPendingPostId)}
              onClick={() => void handleRemoveQuote(post)}
            >
              {t("quote.remove")}
            </Button>
          </>
        ) : null}
        {!preview ? (
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="size-11 md:size-10"
            aria-label={t("preview.openNamed", { handle: subject })}
            data-testid={`social-post-preview-open-${post.id}`}
            onClick={() => {
              setPreviewTarget(post);
              setPreviewOpen(true);
            }}
          >
            <Eye className="size-4" aria-hidden />
          </Button>
        ) : null}
        {post.canApprove ? (
          <Button
            type="button"
            variant="primary"
            className="min-h-11 md:min-h-10"
            disabled={Boolean(actionPendingPostId)}
            onClick={() => void handleApprove(post)}
          >
            {t("actions.approve")}
          </Button>
        ) : null}
        {!readOnly &&
        preview &&
        post.status === "FAILED" &&
        post.publishingThreadPartPosition != null ? (
          <Button
            type="button"
            variant="primary"
            className="h-auto min-h-11 whitespace-normal md:min-h-10"
            disabled={Boolean(actionPendingPostId) || publishPending}
            loading={actionPendingPostId === post.id}
            onClick={() => void handleResume(post)}
          >
            {t("thread.confirmNotPosted")}
          </Button>
        ) : null}
        {canRetry ? (
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="h-11 md:h-8"
            onClick={() => {
              if (preview) setPreviewOpen(false);
              setPublishTarget(post);
            }}
          >
            <RotateCcw className="size-4" aria-hidden />
            {t(post.threadPartCount > 1 ? "thread.retry" : "actions.retry")}
          </Button>
        ) : null}
        {hasMenu ? (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                type="button"
                variant="ghost"
                size="icon"
                className="size-11 md:size-10"
                aria-label={t("moreActionsNamed", { handle: subject })}
              >
                <MoreHorizontal className="size-4" aria-hidden />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              {canPublishNow ? (
                <DropdownMenuItem
                  className="min-h-11"
                  onSelect={() => {
                    if (preview) setPreviewOpen(false);
                    setPublishTarget(post);
                  }}
                >
                  {t("actions.publishNow")}
                </DropdownMenuItem>
              ) : null}
              {showComposeInMenu && post.canEdit ? (
                <DropdownMenuItem
                  className="min-h-11"
                  onSelect={() => {
                    setComposer({ kind: "edit", post });
                  }}
                >
                  {t("composer.edit")}
                </DropdownMenuItem>
              ) : null}
              {providerEnabled && showComposeInMenu && post.canSchedule ? (
                <DropdownMenuItem
                  className="min-h-11"
                  onSelect={() => {
                    setComposer({ kind: "schedule", post });
                  }}
                >
                  {post.status === "SCHEDULED" || isRetry
                    ? t("composer.reschedule")
                    : t("composer.schedule")}
                </DropdownMenuItem>
              ) : null}
              {providerEnabled && post.canDuplicate ? (
                <DropdownMenuItem
                  className="min-h-11"
                  onSelect={() => {
                    if (preview) setPreviewOpen(false);
                    void handleDuplicate(post);
                  }}
                >
                  {t("actions.duplicate")}
                </DropdownMenuItem>
              ) : null}
              {post.canCancel ? (
                <DropdownMenuItem
                  className="min-h-11"
                  variant="destructive"
                  onSelect={() => {
                    if (preview) setPreviewOpen(false);
                    setCancelTarget(post);
                  }}
                >
                  {isRetry ? t("actions.dismiss") : t("composer.cancel")}
                </DropdownMenuItem>
              ) : null}
            </DropdownMenuContent>
          </DropdownMenu>
        ) : null}
      </div>
    );
  }

  const publishCopy =
    publishTarget && RETRY_STATUSES.includes(publishTarget.status)
      ? "retryDialog"
      : "publishDialog";
  const isThreadRetry =
    publishCopy === "retryDialog" && (publishTarget?.threadPartCount ?? 1) > 1;
  const cancelCopy =
    cancelTarget && RETRY_STATUSES.includes(cancelTarget.status)
      ? "dismissDialog"
      : "cancelDialog";

  function renderReconnectWarning(post: SocialPost) {
    if (!post.connectionNeedsReconnect) return null;
    return (
      <p
        className="text-foreground flex flex-wrap items-center gap-x-2 gap-y-1 text-xs"
        data-testid="social-post-needs-reconnect"
        role="status"
      >
        <span className="inline-flex items-center gap-1">
          <AlertTriangle className="size-3" aria-hidden />
          {t("needsReconnect")}
        </span>
        {accounts !== undefined ? (
          <button
            className="font-medium underline-offset-4 hover:underline"
            onClick={() => showTab("accounts")}
            type="button"
          >
            {t("needsReconnectLink")}
          </button>
        ) : (
          <Link
            className="font-medium underline-offset-4 hover:underline"
            href={accountsHref}
          >
            {t("needsReconnectLink")}
          </Link>
        )}
      </p>
    );
  }

  function renderDraft(post: SocialPost) {
    const showStatus =
      post.waitingForQuotedPost ||
      post.status === "PUBLISHING" ||
      post.status === "NEEDS_APPROVAL";
    // The time a draft keeps until someone schedules it.
    const plannedAt = post.status === "PUBLISHING" ? null : post.scheduledAt;

    function openPreview() {
      setPreviewTarget(post);
      setPreviewOpen(true);
    }

    return (
      <li
        key={post.id}
        id={`social-post-${post.id}`}
        className="flex h-full min-w-0 flex-col gap-2"
        data-testid={`social-post-${post.id}`}
      >
        <SocialPostPreview
          account={previewAccountFor(post, connections)}
          compact
          edit={
            !readOnly && post.canEdit
              ? {
                  label: t("editNamed", {
                    handle: actionSubject(post, t("thisDraft")),
                  }),
                  onSelect: () => setComposer({ kind: "edit", post }),
                }
              : undefined
          }
          media={post.media}
          quotedPost={post.quotedPost}
          onSeeMore={openPreview}
          provider={post.provider}
          text={post.text}
          timestamp={plannedAt}
        />
        {plannedAt ? (
          <p
            className="text-muted-foreground text-xs"
            data-testid={`social-post-planned-${post.id}`}
          >
            <time dateTime={plannedAt.toISOString()}>
              {t("plannedFor", {
                date: formatter.dateTime(plannedAt, "dateTime"),
              })}{" "}
              <TimezoneLabel
                timeZone={displayTimezone}
                at={plannedAt}
                variant="short"
              />
            </time>
          </p>
        ) : null}
        {post.threadPartCount > 1 ||
        post.quotedPostId ||
        showStatus ||
        post.planning?.humanReview?.status === "approved" ? (
          <div className="flex flex-wrap items-center gap-2">
            {canBulkApprove(post) ? (
              // A 24px box on phones and tablets; the label pads the tap area.
              <label className="-m-1 flex min-h-11 cursor-pointer items-center p-1 lg:min-h-6">
                <Checkbox
                  // The position tells apart posts with the same text or account.
                  aria-label={t("bulkApprove.selectPost", {
                    post: retryLabel(post),
                    position:
                      approvablePosts.findIndex(({ id }) => id === post.id) + 1,
                    count: approvablePosts.length,
                  })}
                  checked={selectedApprovals.has(post.id)}
                  className="max-lg:size-6"
                  data-testid={`social-post-select-${post.id}`}
                  onCheckedChange={(value) =>
                    toggleApproveSelection(post, value === true)
                  }
                />
              </label>
            ) : null}
            {showStatus ? (
              <SocialPostStatusBadge
                label={t(
                  post.waitingForQuotedPost
                    ? "quote.waiting"
                    : `status.${post.status}`,
                )}
                waitingForQuotedPost={post.waitingForQuotedPost}
                status={post.status}
              />
            ) : null}
            <SocialPostThreadBadge count={post.threadPartCount} />
            <SocialPostQuoteBadge quotedPostId={post.quotedPostId} />
            <SocialPostAlexaBadge planning={post.planning} />
          </div>
        ) : null}
        {renderReconnectWarning(post)}
        {post.needsAttentionReason ? (
          <SocialPostPreviewFailure post={post} />
        ) : null}
        <div className="mt-auto">{renderPostActions(post)}</div>
      </li>
    );
  }

  function renderPost(post: SocialPost) {
    const accountLabel = accountChipLabel(
      post.socialConnection,
      t("noAccount"),
    );
    const creatorLabel = socialPostCreatorLabel(
      post.creator,
      t(`creator.${post.creator.kind}`),
    );
    const failedAt = post.lastAttempt?.finishedAt ?? null;
    const leadingAt =
      post.status === "FAILED" && failedAt ? failedAt : post.scheduledAt;
    const failureReason = post.needsAttentionReason
      ? socialPostQuoteAttentionCopy(post.needsAttentionReason, t)
      : post.status === "FAILED" || post.status === "MISSED"
        ? publishFailureCopy(
            post,
            t,
            (values) => formatter.list(values, { type: "conjunction" }),
            enabledProviders,
          )
        : null;

    const retryable = canRetryPost(post);
    return (
      <li
        key={post.id}
        id={`social-post-${post.id}`}
        // The Task board's card: one border weight, the primary border on
        // hover, and the status badge leading like a task's.
        className="bg-background border-border flex flex-wrap items-start gap-3 rounded-lg border p-3 transition-[border-color,box-shadow] hover:border-foreground hover:shadow-sm"
        data-testid={`social-post-${post.id}`}
      >
        {retryable ? (
          <Checkbox
            aria-label={t("bulkRetry.selectPost")}
            checked={selectedRetryIds.has(post.id)}
            className="mt-2.5"
            data-testid={`social-post-select-${post.id}`}
            onCheckedChange={(value) =>
              toggleRetrySelection(post.id, value === true)
            }
          />
        ) : null}
        <span
          aria-hidden
          className="bg-background flex size-9 shrink-0 items-center justify-center rounded-md border"
        >
          <SocialPostProviderIcon provider={post.provider} className="size-5" />
        </span>
        <div className="min-w-48 flex-1 space-y-1.5">
          <p className="text-muted-foreground flex min-h-9 flex-wrap items-center gap-x-2 gap-y-1 text-sm">
            <SocialPostStatusBadge
              label={t(
                post.partiallyPublished
                  ? "thread.partlyPosted"
                  : post.waitingForQuotedPost
                    ? "quote.waiting"
                    : `status.${post.status}`,
              )}
              partiallyPublished={post.partiallyPublished}
              waitingForQuotedPost={post.waitingForQuotedPost}
              status={post.status}
            />
            <SocialPostThreadBadge count={post.threadPartCount} />
            <SocialPostQuoteBadge quotedPostId={post.quotedPostId} />
            <SocialPostAlexaBadge planning={post.planning} />
            {leadingAt ? (
              <time
                className="text-foreground font-medium whitespace-nowrap tabular-nums"
                dateTime={leadingAt.toISOString()}
              >
                {/* Named, so a reader in another zone does not misread it. */}
                {formatter.dateTime(leadingAt, "dateTime")}{" "}
                <TimezoneLabel
                  timeZone={displayTimezone}
                  at={leadingAt}
                  variant="short"
                />
              </time>
            ) : null}
            <span className="min-w-0 truncate">{accountLabel}</span>
          </p>
          <p className="text-sm whitespace-pre-wrap break-words">{post.text}</p>
          {post.media.length > 0 ? (
            <div
              className="flex flex-wrap items-center gap-1.5 pt-0.5"
              data-testid={`social-post-media-${post.id}`}
            >
              {post.media.map((ref) => (
                <SocialPostMediaThumb key={ref.pathname} media={ref} />
              ))}
            </div>
          ) : null}
          <p className="text-muted-foreground flex flex-wrap gap-x-3 gap-y-1 text-xs">
            <span>{creatorLabel}</span>
            {post.attemptCount > 0 ? (
              <span>{t("attempts", { count: post.attemptCount })}</span>
            ) : null}
          </p>
          {renderReconnectWarning(post)}
          {post.status === "PUBLISHED" ? (
            <SocialPostMetrics statistics={post.statistics} compact />
          ) : null}
          {post.status === "PUBLISHED" ? (
            <div className="text-muted-foreground flex flex-wrap items-center gap-x-3 gap-y-1 text-xs">
              {post.publishedAt ? (
                <time dateTime={post.publishedAt.toISOString()}>
                  {t("publishedAt", {
                    date: formatter.dateTime(post.publishedAt, "dateTime"),
                  })}
                </time>
              ) : null}
              {post.publishedUrl ? (
                <a
                  className="text-foreground inline-flex items-center gap-1 font-medium underline-offset-4 underline"
                  href={post.publishedUrl}
                  rel="noreferrer"
                  target="_blank"
                >
                  {t("viewPost")}
                  <ExternalLink className="size-3" aria-hidden />
                </a>
              ) : null}
            </div>
          ) : null}
          {(post.needsAttentionReason ||
            post.status === "FAILED" ||
            post.status === "MISSED") &&
          (failureReason || failedAt) ? (
            <div className="space-y-0.5 text-xs">
              {failureReason ? (
                <p
                  className={
                    post.status === "FAILED"
                      ? "text-destructive"
                      : "text-muted-foreground"
                  }
                >
                  {failureReason}
                </p>
              ) : null}
              {post.status === "MISSED" && failedAt ? (
                <time
                  className="text-muted-foreground"
                  dateTime={failedAt.toISOString()}
                >
                  {t("failedAt", {
                    date: formatter.dateTime(failedAt, "dateTime"),
                  })}
                </time>
              ) : null}
            </div>
          ) : null}
        </div>
        {renderPostActions(post)}
      </li>
    );
  }

  // A section with nothing in it has nothing to search or filter.
  const canFind =
    tab === "calendar" ||
    SECTION_ORDER.some(
      (section) =>
        section === tab &&
        (Boolean(searchQuery) ||
          provider !== null ||
          postsInSection(posts, section).length > 0 ||
          Boolean(cursors[section]) ||
          (section === "attention" && reconnections.length > 0)),
    );

  return (
    <section
      ref={sectionRef}
      className="space-y-4"
      data-testid="project-social-posts"
    >
      <AlertDialog
        open={retryPosts.length > 0}
        onOpenChange={(open) => {
          if (!open && !retryPending) setRetryPosts([]);
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t("reconnection.retryTitle")}</AlertDialogTitle>
            <AlertDialogDescription>
              {t("reconnection.retryDescription", { count: retryPosts.length })}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={retryPending}>
              {t("reconnection.later")}
            </AlertDialogCancel>
            <AlertDialogAction
              loading={retryPending}
              onClick={(event) => {
                event.preventDefault();
                void handleRetryReconnected();
              }}
            >
              {t("actions.retry")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
      {!previewOnly ? (
        <Tabs
          className="gap-4"
          value={tab}
          onValueChange={(value) => {
            const next = tabs.find((candidate) => candidate === value);
            // The first tab is the default, so it keeps the URL clean.
            if (next) {
              showTab(next === tabs[0] ? null : next);
            }
          }}
        >
          <PageHeader
            // The tabs below keep their own gap.
            className="pb-0"
            title={title}
            tabs={
              <TabsList
                aria-label={t("title")}
                className={SEGMENTED_TABS_LIST_CLASS_NAME}
              >
                {tabs.map((candidate) => {
                  const count =
                    candidate === "drafts" || candidate === "attention"
                      ? (sectionCounts?.[candidate] ??
                          postsInSection(posts, candidate).length) +
                        (candidate === "attention" ? reconnections.length : 0)
                      : candidate === "accounts"
                        ? listedAccountCount
                        : 0;
                  return (
                    <SocialTabTrigger
                      alert={candidate === "attention"}
                      count={
                        count > 0
                          ? candidate !== "calendar" &&
                            candidate !== "accounts" &&
                            candidate !== "statistics" &&
                            cursors[candidate]
                            ? `${count}+`
                            : String(count)
                          : null
                      }
                      key={candidate}
                      label={t(`sections.${candidate}`)}
                      tab={candidate}
                    />
                  );
                })}
              </TabsList>
            }
            actions={actions}
            search={canFind ? searchField : null}
            filters={
              canFind && tab !== "calendar" ? (
                <SocialPlatformFilter
                  value={provider}
                  onChange={(next) => {
                    void setProvider(next);
                  }}
                />
              ) : null
            }
          />

          {accountPrompt ? (
            <div
              className={cn(
                LIST_BOX_CLASS,
                "flex flex-col gap-3 p-4 sm:flex-row sm:items-center sm:justify-between",
              )}
              data-testid={
                accountPrompt === "reconnect"
                  ? "social-reconnect-prompt"
                  : "social-connect-prompt"
              }
            >
              <div className="space-y-1">
                <p className="text-sm font-medium">
                  {accountPrompt === "reconnect"
                    ? t("reconnectPrompt.title")
                    : t("connectPrompt.title")}
                </p>
                <p className="text-muted-foreground text-sm text-pretty">
                  {accountPrompt === "reconnect"
                    ? t("reconnectPrompt.body")
                    : t("connectPrompt.body")}
                </p>
              </div>
              <Button
                className="h-11 shrink-0 md:h-8"
                onClick={() => showTab("accounts")}
                size="sm"
                type="button"
              >
                {accountPrompt === "reconnect" ? (
                  <RefreshCw className="size-4" aria-hidden />
                ) : (
                  <Link2 className="size-4" aria-hidden />
                )}
                {accountPrompt === "reconnect"
                  ? t("reconnectPrompt.action")
                  : t("connectPrompt.action")}
              </Button>
            </div>
          ) : null}

          {/* A slim line, not a card: the tabs below still work. */}
          {selectedPostFailed ? (
            <SocialLoadError
              data-testid="social-selected-post-load-error"
              kind="post"
              variant="banner"
            />
          ) : null}

          {hasCalendar ? (
            <TabsContent
              data-testid="social-posts-section-calendar"
              value="calendar"
            >
              {calendarFailed ? (
                <SocialLoadError
                  data-testid="social-calendar-load-error"
                  kind="calendar"
                />
              ) : (
                calendar
              )}
            </TabsContent>
          ) : null}

          {SECTION_ORDER.filter((section) => tabs.includes(section)).map(
            (section) => {
              const sectionPosts = searchSocialPosts(
                postsInSection(posts, section),
                searchQuery,
              ).filter(
                (post) => provider === null || post.provider === provider,
              );
              const sectionReconnections =
                section === "attention" && !searchQuery
                  ? reconnections.filter(
                      ({ connection }) =>
                        provider === null || connection.provider === provider,
                    )
                  : [];
              const cursor = cursors[section];
              return (
                <TabsContent
                  key={section}
                  className="space-y-3"
                  data-testid={`social-posts-section-${section}`}
                  value={section}
                >
                  {sectionReconnections.length > 0 ? (
                    <ProjectSocialAccounts
                      connections={managed}
                      connectDisabled={connectDisabled}
                      projectId={projectId}
                      reconnections={sectionReconnections}
                      onReconnected={handleReconnected}
                    />
                  ) : null}
                  {section === "attention" && retryablePosts.length > 0 ? (
                    <div
                      className="flex flex-wrap items-center gap-3"
                      data-testid="social-bulk-retry"
                    >
                      <Checkbox
                        aria-label={t("bulkRetry.selectAll")}
                        checked={
                          allRetryableSelected
                            ? true
                            : someRetryableSelected
                              ? "indeterminate"
                              : false
                        }
                        data-testid="social-bulk-retry-select-all"
                        onCheckedChange={(value) =>
                          toggleRetryAll(value === true)
                        }
                      />
                      <span className="text-muted-foreground text-sm tabular-nums">
                        {t("bulkRetry.selected", {
                          count: selectedRetryablePosts.length,
                        })}
                      </span>
                      <Button
                        className="ms-auto"
                        disabled={
                          selectedRetryablePosts.length === 0 || bulkPending
                        }
                        size="sm"
                        type="button"
                        variant="outline"
                        onClick={() => {
                          setBulkResults(null);
                          setBulkKind("retry");
                          setBulkOpen(true);
                        }}
                      >
                        <RotateCcw className="size-4" aria-hidden />
                        {t("bulkRetry.retrySelected")}
                      </Button>
                    </div>
                  ) : null}
                  {section === "drafts" && approvablePosts.length > 0 ? (
                    <div
                      ref={bulkApproveBarRef}
                      className="flex flex-wrap items-center gap-3 rounded-md outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background"
                      data-testid="social-bulk-approve"
                      tabIndex={-1}
                    >
                      <span className="text-muted-foreground text-sm tabular-nums">
                        {t("bulkRetry.selected", {
                          count: selectedApprovablePosts.length,
                        })}
                      </span>
                      <Button
                        className="ms-auto"
                        disabled={
                          selectedApprovablePosts.length === 0 || bulkPending
                        }
                        size="sm"
                        type="button"
                        variant="outline"
                        onClick={() => {
                          setBulkResults(null);
                          setBulkKind("approve");
                          setBulkOpen(true);
                        }}
                      >
                        <Check className="size-4" aria-hidden />
                        {t("bulkApprove.approveSelected")}
                      </Button>
                    </div>
                  ) : null}
                  {/* A linked post can still show while its list failed:
                      keep the retry, as a slim line above it. */}
                  {failedSections.includes(section) &&
                  sectionPosts.length > 0 ? (
                    <SocialLoadError
                      data-testid={`social-posts-load-error-${section}`}
                      kind={section}
                      variant="banner"
                    />
                  ) : null}
                  {failedSections.includes(section) &&
                  sectionPosts.length === 0 ? (
                    <SocialLoadError
                      data-testid={`social-posts-load-error-${section}`}
                      kind={section}
                    />
                  ) : sectionPosts.length > 0 || loadingSection === section ? (
                    <ul
                      className={
                        section === "drafts"
                          ? "grid items-stretch gap-4 sm:grid-cols-2 xl:grid-cols-3"
                          : "grid gap-2"
                      }
                      data-testid={
                        section === "drafts"
                          ? "social-posts-drafts-grid"
                          : undefined
                      }
                    >
                      {sectionPosts.map(
                        section === "drafts" ? renderDraft : renderPost,
                      )}
                      {loadingSection === section ? (
                        <>
                          <SocialPostRowSkeleton />
                          <SocialPostRowSkeleton />
                        </>
                      ) : null}
                    </ul>
                  ) : searchQuery ? (
                    <SocialPostNoMatches />
                  ) : cursor ||
                    sectionReconnections.length > 0 ? null : provider !==
                    null ? (
                    <PageEmpty
                      kind="none"
                      title={tSearch("noMatches")}
                      description={t("filterEmpty.description")}
                      action={
                        <Button
                          type="button"
                          variant="outline"
                          onClick={() => void setProvider(null)}
                        >
                          {t("filterEmpty.clear")}
                        </Button>
                      }
                    />
                  ) : (
                    <PageEmpty
                      kind="first"
                      description={t(`emptyHint.${section}`)}
                      icon={FileText}
                      title={t(`empty.${section}`)}
                    />
                  )}
                  {sectionPosts.length === 0 && cursor ? (
                    <p className="text-muted-foreground text-sm">
                      {t("empty.more")}
                    </p>
                  ) : null}
                  {cursor ? (
                    <div className="space-y-2">
                      {loadMoreError?.section === section ? (
                        <p
                          className="text-destructive text-sm"
                          data-testid="social-load-more-error"
                          role="alert"
                        >
                          {t(LOAD_MORE_ERROR_COPY[loadMoreError.kind])}
                        </p>
                      ) : null}
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        className="h-11 md:h-8"
                        disabled={
                          loadingSection !== null && loadingSection !== section
                        }
                        loading={loadingSection === section}
                        onClick={() => {
                          void handleLoadMore(section);
                        }}
                      >
                        {t("loadMore")}
                      </Button>
                    </div>
                  ) : null}
                </TabsContent>
              );
            },
          )}

          <TabsContent
            value="statistics"
            data-testid="social-posts-section-statistics"
          >
            {tab === "statistics" ? (
              <SearchablePageContent>
                <SocialPostStatistics key={projectId} projectId={projectId} />
              </SearchablePageContent>
            ) : null}
          </TabsContent>

          {accounts !== undefined ? (
            <TabsContent
              data-testid="social-posts-section-accounts"
              value="accounts"
            >
              {accountsFailed ? (
                <SocialLoadError
                  data-testid="social-accounts-load-error"
                  kind="accounts"
                />
              ) : (
                accounts
              )}
            </TabsContent>
          ) : null}
        </Tabs>
      ) : null}

      {composerMode ? (
        <SocialPostComposerDialog
          connections={managed}
          connectDisabled={connectDisabled}
          queueSlots={queueSlots}
          mode={composerMode}
          onConnectAccount={() => {
            setComposer(null);
            compose?.setOpen(false);
            if (accounts !== undefined) {
              showTab("accounts");
              return;
            }
            router.push(accountsHref);
          }}
          onCloseAutoFocus={handleCloseAutoFocus}
          onError={handleActionError}
          onOpenChange={(open) => {
            if (open) return;
            setComposer(null);
            compose?.setOpen(false);
            clearSocialComposePrefill(projectId);
          }}
          onSaved={handleSaved}
          open
          projectId={projectId}
        />
      ) : null}

      <SocialPostPreviewDialog
        post={
          previewTarget
            ? {
                ...(readOnly ? withoutActions(previewTarget) : previewTarget),
                socialConnection: previewTarget.socialConnection
                  ? {
                      ...previewTarget.socialConnection,
                      avatarUrl:
                        connections.find(
                          (connection) =>
                            connection.id ===
                            previewTarget.socialConnection?.id,
                        )?.avatarUrl ??
                        previewTarget.socialConnection.avatarUrl,
                    }
                  : null,
              }
            : null
        }
        onCloseAutoFocus={handleCloseAutoFocus}
        open={previewOpen}
        onOpenChange={(open) => {
          setPreviewOpen(open);
        }}
        actions={
          previewTarget ? renderPostActions(previewTarget, true) : undefined
        }
        onCompose={setComposer}
      />

      <AlertDialog
        open={cancelTarget !== null}
        onOpenChange={(open) => {
          if (!open) setCancelTarget(null);
        }}
      >
        <AlertDialogContent onCloseAutoFocus={handleCloseAutoFocus}>
          <AlertDialogHeader>
            <AlertDialogTitle>{t(`${cancelCopy}.title`)}</AlertDialogTitle>
            <AlertDialogDescription>
              {t(`${cancelCopy}.description`)}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t("composer.close")}</AlertDialogCancel>
            <AlertDialogAction
              onClick={(event) => {
                event.preventDefault();
                void handleConfirmCancel();
              }}
            >
              {t(`${cancelCopy}.confirm`)}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog
        open={publishTarget !== null}
        onOpenChange={(open) => {
          if (!open && !publishPending) setPublishTarget(null);
        }}
      >
        <AlertDialogContent onCloseAutoFocus={handleCloseAutoFocus}>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {t(isThreadRetry ? "thread.retry" : `${publishCopy}.title`)}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {t(
                isThreadRetry
                  ? "thread.retryDescription"
                  : `${publishCopy}.description`,
              )}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={publishPending}>
              {t("composer.close")}
            </AlertDialogCancel>
            <AlertDialogAction
              loading={publishPending}
              onClick={(event) => {
                event.preventDefault();
                void handleConfirmPublish();
              }}
            >
              {t(isThreadRetry ? "thread.retry" : `${publishCopy}.confirm`)}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog
        open={bulkOpen}
        onOpenChange={(open) => {
          if (!open && !bulkPending) {
            setBulkOpen(false);
            setBulkResults(null);
          }
        }}
      >
        <AlertDialogContent
          className="max-h-[min(40rem,calc(100dvh-2rem))] overflow-y-auto overscroll-contain"
          onCloseAutoFocus={handleBulkCloseAutoFocus}
        >
          {bulkResults ? (
            <>
              <AlertDialogHeader>
                <AlertDialogTitle>
                  {t(
                    approving
                      ? "bulkApprove.resultsTitle"
                      : "bulkRetry.resultsTitle",
                  )}
                </AlertDialogTitle>
                <AlertDialogDescription>
                  {approving
                    ? t("bulkApprove.description")
                    : t("bulkRetry.description")}
                </AlertDialogDescription>
              </AlertDialogHeader>
              <ul
                className="grid min-w-0 grid-cols-1 gap-2 text-sm"
                data-testid={`social-bulk-${bulkKind}-results`}
              >
                {bulkResults.map((result) => (
                  <li
                    key={result.postId}
                    className="flex flex-col gap-0.5"
                    data-testid={`social-bulk-${bulkKind}-result-${result.postId}`}
                  >
                    <span className="text-foreground min-w-0 truncate">
                      {result.label}
                    </span>
                    <span
                      className={
                        result.ok ? "text-muted-foreground" : "text-destructive"
                      }
                    >
                      {result.ok
                        ? (result.done ?? t("bulkRetry.published"))
                        : (result.error ?? t("toasts.failed"))}
                    </span>
                  </li>
                ))}
              </ul>
              <AlertDialogFooter>
                <AlertDialogCancel>{t("composer.close")}</AlertDialogCancel>
              </AlertDialogFooter>
            </>
          ) : (
            <>
              <AlertDialogHeader>
                <AlertDialogTitle>
                  {approving
                    ? t("bulkApprove.title", {
                        count: selectedApprovablePosts.length,
                      })
                    : t("bulkRetry.title")}
                </AlertDialogTitle>
                <AlertDialogDescription>
                  {approving
                    ? t("bulkApprove.description")
                    : t("bulkRetry.description")}
                </AlertDialogDescription>
              </AlertDialogHeader>
              {approving ? (
                <ul className="grid min-w-0 grid-cols-1 gap-2 text-sm">
                  {selectedApprovablePosts.map((post) => (
                    <li
                      key={post.id}
                      className="flex flex-col gap-0.5"
                      data-testid={`social-bulk-approve-plan-${post.id}`}
                    >
                      <span className="text-foreground min-w-0 truncate">
                        {retryLabel(post)}
                      </span>
                      <span className="text-muted-foreground">
                        {approvalPlan(post)}
                      </span>
                    </li>
                  ))}
                </ul>
              ) : null}
              <AlertDialogFooter>
                <AlertDialogCancel disabled={bulkPending}>
                  {t("composer.close")}
                </AlertDialogCancel>
                <AlertDialogAction
                  loading={bulkPending}
                  onClick={(event) => {
                    event.preventDefault();
                    void (approving
                      ? handleConfirmBulkApprove()
                      : handleConfirmBulkRetry());
                  }}
                >
                  {approving
                    ? t("bulkApprove.approveSelected")
                    : t("bulkRetry.confirm")}
                </AlertDialogAction>
              </AlertDialogFooter>
            </>
          )}
        </AlertDialogContent>
      </AlertDialog>
    </section>
  );
}
