"use client";

import type {
  DriveFile,
  ProjectSocialConnection,
  SocialPost,
  SocialPostMediaRef,
  SocialQueueSlot,
  TikTokPostSettings,
} from "@sokosumi/core-client";
import {
  isSocialPostWritten,
  SOCIAL_POST_FIRST_COMMENT_MAX,
  SOCIAL_POST_MEDIA_RULES,
  SOCIAL_POST_MIN_SCHEDULE_LEAD_MS,
  type SocialPostMediaValidationReason,
  socialPostFirstCommentLimit,
  socialPostMeetsMediaRequirement,
  socialPostPlaceholderText,
  socialPostProviderLabel,
  socialPostSupportsFirstComment,
  socialPostTextLength,
  socialPostTextLimit,
  validateSocialPostMedia,
} from "@sokosumi/utils";
import {
  type Query,
  useQueries,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { ArrowDown, ArrowUp, Check, Plus } from "lucide-react";
import Link from "next/link";
import { useFormatter, useLocale, useTranslations } from "next-intl";
import { useId, useRef, useState } from "react";
import { toast } from "sonner";
import { RoomFileDropZone } from "@/app/chat/components/room-file-drop-zone";
import { ProjectSocialAccounts } from "@/app/projects/components/project-social-accounts";
import { TaskFormModal } from "@/app/tasks/components/task-form-modal";
import { DriveFilePicker } from "@/components/drive/drive-file-picker";
import { AccountChipMark } from "@/components/social-account-chip-mark";
import { SocialPostProviderIcon } from "@/components/social-post-provider-icon";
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
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { useSocialProviderAvailability } from "@/contexts/social-provider-availability-context";
import { useIsMobile } from "@/hooks/use-mobile";
import {
  type ActionError,
  toActionRejectionError,
} from "@/lib/actions/errors/action-error";
import {
  createProjectSocialPost,
  publishProjectSocialPost,
  queueProjectSocialPost,
  scheduleProjectSocialPost,
  updateProjectSocialPost,
} from "@/lib/actions/project/action";
import { useSession } from "@/lib/auth/auth.client";
import { coreClient } from "@/lib/clients/core.browser.client";
import { formatTimezoneLabel } from "@/lib/schedules/timezones";
import { cn } from "@/lib/utils";
import { driveStoreForActiveWorkspace } from "@/lib/utils/drive-file-list.client";
import {
  isDriveFileUploadDuplicate,
  uploadDriveFile,
} from "@/lib/utils/drive-file-upload.client";
import { invalidateDrive } from "@/queries/drive";
import {
  accountChipLabel,
  formatComposerHandle,
} from "./social-post-account-chip-label";
import {
  initialCreateConnectionIds,
  readRememberedComposerAccounts,
  writeRememberedComposerAccounts,
} from "./social-post-composer-accounts";
import { SocialPostComposerMedia } from "./social-post-composer-media";
import {
  type SocialPostComposerIssue,
  socialPostComposerAccept,
  socialPostComposerDraftIssue,
  socialPostComposerFormat,
  socialPostComposerIssue,
  socialPostComposerProviders,
  socialPostComposerRequirements,
} from "./social-post-composer-rules";
import {
  type SocialPostComposerText,
  socialPostTextFor,
  socialPostTextMetrics,
  socialPostTextWrite,
} from "./social-post-composer-text";
import {
  buildSocialPostMediaRef,
  hasSocialPostMedia,
  sameSocialPostMedia,
  socialPostMediaRefFromDriveFile,
} from "./social-post-media";
import { SocialPostPreview } from "./social-post-preview";
import { publishFailureCopy } from "./social-post-publish-failure";
import { useReportMovedSocialPostQuotes } from "./social-post-quote";
import { SocialPostQuotePicker } from "./social-post-quote-picker";
import {
  SocialPostSchedulePicker,
  toScheduleValue,
} from "./social-post-schedule-picker";

/** Composer entry points: a new post, editing text/account, or only picking a time. */
export type SocialPostComposerMode =
  | {
      kind: "create";
      media?: SocialPostMediaRef[];
      text?: string;
      source?: "studio" | "tiktok-studio";
      /** A local `yyyy-MM-ddTHH:mm` slot, from the calendar's day "+". */
      scheduledAt?: string;
    }
  | { kind: "edit"; post: SocialPost; chooseQuote?: boolean }
  | { kind: "schedule"; post: SocialPost };

interface SocialPostComposerDialogProps {
  /** Undefined when the posting queue is not open to this user. */
  queueSlots?: SocialQueueSlot[];
  connections: ProjectSocialConnection[];
  connectDisabled?: boolean;
  mode: SocialPostComposerMode;
  /** Takes the reader to where accounts are connected; absent, none is offered. */
  onConnectAccount?: () => void;
  onError: (error: ActionError) => void;
  onOpenChange: (open: boolean) => void;
  onCloseAutoFocus?: (event: Event) => void;
  onSaved: (post: SocialPost) => void;
  open: boolean;
  projectId: string;
}

interface ComposerThreadPart {
  id: string;
  text: string;
  media: SocialPostMediaRef[];
}

const MAX_THREAD_PARTS = 25;

type PendingSubmit = "save" | "schedule" | "publish" | "queue" | null;

function accountLabel(connection: ProjectSocialConnection): string {
  return (
    formatComposerHandle(connection.externalHandle) ||
    connection.displayName ||
    socialPostProviderLabel(connection.provider)
  );
}

function resolveTimezone(): string {
  return Intl.DateTimeFormat().resolvedOptions().timeZone;
}

export function SocialPostComposerDialog({
  connections: initialConnections,
  queueSlots,
  connectDisabled = false,
  mode,
  onConnectAccount,
  onError,
  onOpenChange,
  onCloseAutoFocus,
  onSaved: onPostSaved,
  open,
  projectId,
}: SocialPostComposerDialogProps) {
  const { enabledProviders, isProviderEnabled } =
    useSocialProviderAvailability();
  const t = useTranslations("App.Projects.SocialPosts");
  const accountsT = useTranslations("App.Projects.ProjectSocialAccounts");
  const reportMovedQuotes = useReportMovedSocialPostQuotes();
  function handleSaved(post: SocialPost) {
    reportMovedQuotes(post);
    onPostSaved(post);
  }
  const locale = useLocale();
  const formatter = useFormatter();
  const viewerTimezone = resolveTimezone();
  const textId = useId();
  const subscriptionQueryId = useId();
  const firstCommentId = useId();
  const isMobile = useIsMobile();
  const accountsLabelId = useId();
  const scheduledAtId = useId();
  const scheduledAtErrorId = useId();
  const quoteScheduleErrorId = useId();
  const tooLongId = useId();
  const threadLimitId = useId();
  const publishHintId = useId();
  const saveHintId = useId();
  const reconnectHintId = useId();
  const fileInputRef = useRef<HTMLInputElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const quoteButtonRef = useRef<HTMLButtonElement>(null);
  const mediaTargetRef = useRef<string | null>(null);
  const uploadInFlightRef = useRef(false);
  const post = mode.kind === "create" ? null : mode.post;
  const fromStudio = mode.kind === "create" && mode.source === "studio";
  const revisionRef = useRef(post?.revision ?? 0);
  const [reconnectedAccounts, setReconnectedAccounts] = useState<
    Record<string, ProjectSocialConnection>
  >({});
  const knownConnections: ProjectSocialConnection[] = [...initialConnections];
  if (
    post?.socialConnection &&
    !knownConnections.some(
      (connection) => connection.id === post.socialConnection?.id,
    )
  ) {
    knownConnections.push({
      ...post.socialConnection,
      provider: post.provider,
      connectedAt: null,
      disconnectedAt: null,
    });
  }
  const { data: session } = useSession();
  const { data: refreshedConnections } = useQuery({
    queryKey: [
      "social-connections",
      session?.user?.id,
      session?.session.activeOrganizationId ?? null,
      projectId,
    ],
    queryFn: async () =>
      (await coreClient.getProjectsByIdSocialConnections(projectId)).data,
    enabled:
      open &&
      Boolean(session?.user?.id) &&
      initialConnections.some((connection) => !connection.avatarUrl),
    staleTime: 0,
    retry: false,
    refetchOnWindowFocus: false,
  });
  // Cached query data supplies pictures only; status comes from props or completed OAuth.
  const updatedConnections = knownConnections.map((known) => {
    const connection = reconnectedAccounts[known.id] ?? known;
    return {
      ...connection,
      avatarUrl:
        connection.avatarUrl ??
        refreshedConnections?.find(
          (fresh) =>
            fresh.id === connection.id &&
            fresh.provider === connection.provider &&
            fresh.externalHandle === connection.externalHandle,
        )?.avatarUrl ??
        null,
    };
  });
  const allConnections = [
    ...new Map(
      updatedConnections.map((connection) => [connection.id, connection]),
    ).values(),
  ];
  const connections = allConnections.filter(
    (connection) => connection.status === "active",
  );
  const accountOptions = allConnections
    .filter(
      (connection) =>
        connection.status === "active" || connection.status === "pending",
    )
    .sort(
      (a, b) =>
        Number(isProviderEnabled(b.provider)) -
        Number(isProviderEnabled(a.provider)),
    );
  const reconnections = allConnections
    .filter(
      (connection) =>
        connection.status === "reauthorization_required" ||
        connection.status === "disconnected",
    )
    .map((connection) => ({ connection, affectedPosts: [] }));
  const organizationId = session?.session.activeOrganizationId ?? null;
  const enabledConnections = connections.filter((connection) =>
    isProviderEnabled(connection.provider),
  );
  const queryClient = useQueryClient();
  const driveStore = driveStoreForActiveWorkspace(organizationId);

  const [copy, setCopy] = useState<SocialPostComposerText>({
    shared: mode.kind === "create" ? (mode.text ?? "") : (post?.text ?? ""),
    byConnectionId: {},
    lastSharedEditId: null,
  });
  const [textEdited, setTextEdited] = useState(false);
  const [firstComment, setFirstComment] = useState(post?.firstComment ?? "");
  const [quotedPostId, setQuotedPostId] = useState(post?.quotedPostId ?? null);
  const [quotedPost, setQuotedPost] = useState(post?.quotedPost ?? null);
  const [quotePickerOpen, setQuotePickerOpen] = useState(
    mode.kind === "edit" && Boolean(mode.chooseQuote),
  );
  const quoteChanged = quotedPostId !== (post?.quotedPostId ?? null);
  const quotePayload =
    quotedPostId || post?.quotedPostId || post?.needsAttentionReason
      ? { quotedPostId }
      : {};
  const quotePending = Boolean(
    quotedPostId && !quotedPost?.publishedExternalId,
  );
  const quoteTime = quotedPost?.scheduledAt;
  const quoteTimeLabel = quoteTime
    ? `${formatter.dateTime(quoteTime, "dateTimeWithYear", { timeZone: viewerTimezone })} · ${formatTimezoneLabel(viewerTimezone, locale, quoteTime)}`
    : null;
  const [media, setMedia] = useState<SocialPostMediaRef[]>(
    mode.kind === "create"
      ? [...(mode.media ?? [])]
      : post?.media
        ? [...post.media]
        : [],
  );
  const [threadParts, setThreadParts] = useState<ComposerThreadPart[]>(() =>
    (post?.threadParts ?? []).map((part) => ({
      id: part.id,
      text: part.text,
      media: [...part.media],
    })),
  );
  const threadPayload =
    threadParts.length > 0 || (post?.threadParts.length ?? 0) > 0
      ? {
          threadParts: threadParts.map((part) => ({
            text: part.text.trim(),
            media: part.media,
          })),
        }
      : {};
  const threadChanged =
    threadParts.length !== (post?.threadParts.length ?? 0) ||
    threadParts.some((part, index) => {
      const saved = post?.threadParts[index];
      return (
        !saved ||
        part.text !== saved.text ||
        !sameSocialPostMedia(part.media, saved.media)
      );
    });
  // A new post may go to several accounts at once, one post each; an existing
  // post belongs to one account.
  const multiAccount =
    mode.kind === "create" && mode.source !== "tiktok-studio";
  const [connectionIds, setConnectionIds] = useState<string[]>(() => {
    if (mode.kind === "create") {
      if (mode.source === "tiktok-studio") {
        return enabledConnections.length === 1
          ? [enabledConnections[0].id]
          : [];
      }
      if (fromStudio) return [];
      return initialCreateConnectionIds(
        connections,
        readRememberedComposerAccounts(organizationId, projectId),
        enabledProviders,
      );
    }
    if (mode.kind === "edit") {
      return mode.post.socialConnection?.id
        ? [mode.post.socialConnection.id]
        : [];
    }
    const initial =
      post?.socialConnection?.id ??
      (post && !isProviderEnabled(post.provider)
        ? undefined
        : (enabledConnections.find(
            (connection) => connection.provider === post?.provider,
          )?.id ?? enabledConnections[0]?.id));
    return initial ? [initial] : [];
  });
  const xConnections = connections.filter(
    (connection) => connection.provider === "x",
  );
  const subscriptionQueries = useQueries({
    queries: xConnections.map((connection) => ({
      queryKey: [
        "social-subscription",
        subscriptionQueryId,
        session?.user?.id,
        organizationId,
        projectId,
        connection.id,
      ],
      queryFn: async () =>
        (
          await coreClient.getProjectsByIdSocialConnectionsByConnectionIdSubscription(
            projectId,
            connection.id,
          )
        ).data,
      enabled: (query: Pick<Query, "state">) =>
        open &&
        Boolean(session?.user?.id) &&
        connectionIds.includes(connection.id) &&
        query.state.status !== "error",
      staleTime: Infinity,
      gcTime: 0,
      retry: false,
      refetchOnWindowFocus: false,
      refetchOnReconnect: false,
    })),
  });
  const subscriptions = new Map(
    xConnections.map((connection, index) => [
      connection.id,
      subscriptionQueries[index]?.data,
    ]),
  );
  const prefilledScheduledAt =
    mode.kind === "create" ? (mode.scheduledAt ?? "") : "";
  const [scheduledAt, setScheduledAt] = useState<string | null>(() => {
    if (post?.scheduledAt) {
      if (
        post.status !== "SCHEDULED" &&
        post.scheduledAt.getTime() <=
          Date.now() + SOCIAL_POST_MIN_SCHEDULE_LEAD_MS
      ) {
        return "";
      }
      return toScheduleValue(post.scheduledAt);
    }
    return fromStudio ? null : prefilledScheduledAt;
  });
  const suggestedConnectionId =
    connectionIds.length === 1 ? connectionIds[0] : undefined;
  const { data: suggestedTimes } = useQuery({
    queryKey: [
      "social-suggested-times",
      session?.user?.id,
      session?.session.activeOrganizationId ?? null,
      projectId,
      suggestedConnectionId,
      viewerTimezone,
    ],
    queryFn: async () =>
      (
        await coreClient.getProjectsByIdSocialConnectionsByConnectionIdSuggestedTimes(
          projectId,
          suggestedConnectionId!,
          { timezone: viewerTimezone },
        )
      ).data,
    enabled:
      open && Boolean(suggestedConnectionId) && Boolean(session?.user?.id),
    staleTime: 5 * 60_000,
    retry: false,
    refetchOnWindowFocus: false,
  });
  const [pending, setPending] = useState<PendingSubmit>(null);
  const [uploadPending, setUploadPending] = useState(false);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [previewConnectionId, setPreviewConnectionId] = useState<string | null>(
    null,
  );
  const [discardOpen, setDiscardOpen] = useState(false);
  const [initial] = useState(() => ({
    text: post?.text ?? "",
    media: post?.media ?? [],
    scheduledAt,
    connectionId: post?.socialConnection?.id ?? connectionIds[0] ?? "",
  }));

  const isScheduleOnly = mode.kind === "schedule";
  const isBusy = pending !== null || uploadPending;
  const selectedConnections = allConnections
    .filter(
      (connection) =>
        connectionIds.includes(connection.id) &&
        isProviderEnabled(connection.provider),
    )
    .map((connection) => {
      const fresh = subscriptions.get(connection.id);
      return fresh
        ? { ...connection, subscriptionType: fresh.subscriptionType }
        : connection;
    });
  const tikTok = selectedConnections.find(
    (connection) => connection.provider === "tiktok",
  );
  const creator = useQuery({
    queryKey: [
      "tiktok-creator-info",
      session?.user?.id,
      organizationId,
      projectId,
      tikTok?.id,
    ],
    queryFn: async () =>
      (
        await coreClient.getProjectsByIdSocialConnectionsByConnectionIdTiktokCreator(
          projectId,
          tikTok!.id,
        )
      ).data,
    enabled: open && Boolean(tikTok && session?.user?.id),
    staleTime: 0,
    retry: false,
  });
  const [audience, setAudience] = useState<{
    connectionId: string;
    level: TikTokPostSettings["privacyLevel"];
  } | null>(null);
  const [acceptMusic, setAcceptMusic] = useState(false);
  const [disclose, setDisclose] = useState(false);
  const [ownBrand, setOwnBrand] = useState(false);
  const [allowComment, setAllowComment] = useState(false);
  const [allowDuet, setAllowDuet] = useState(false);
  const [allowStitch, setAllowStitch] = useState(false);
  const [videoMetadata, setVideoMetadata] = useState<{
    url: string;
    duration: number;
  } | null>(null);
  const tikTokVideo = media.find((item) => item.kind === "video")?.fileUrl;
  const durationValid =
    !!creator.data &&
    !!videoMetadata &&
    videoMetadata.url === tikTokVideo &&
    videoMetadata.duration > 0 &&
    videoMetadata.duration <= creator.data.max_video_post_duration_sec;
  const tikTokSettings: TikTokPostSettings | undefined =
    tikTok &&
    selectedConnections.length === 1 &&
    audience?.connectionId === tikTok.id &&
    acceptMusic &&
    (!disclose || ownBrand) &&
    durationValid &&
    creator.data?.privacy_level_options.includes(audience.level) &&
    !creator.isError &&
    !creator.isFetching
      ? {
          privacyLevel: audience.level,
          acceptedMusicUsage: true,
          previewConsent: true,
          allowComment,
          allowDuet,
          allowStitch,
          promotesOwnBrand: ownBrand,
        }
      : undefined;
  const selectedAccountsConnected =
    selectedConnections.length > 0 &&
    selectedConnections.every((connection) => connection.status === "active");
  const needsReconnect = reconnections.some(
    ({ connection }) =>
      connectionIds.includes(connection.id) || enabledConnections.length === 0,
  );
  const connectionId = selectedConnections[0]?.id ?? "";
  // One feed at a time: the account the reader picked, else the first still
  // selected, else the post's own account while none is picked.
  const previewConnection =
    selectedConnections.find(
      (connection) => connection.id === previewConnectionId,
    ) ??
    selectedConnections[0] ??
    (post?.socialConnection && connectionIds.includes(post.socialConnection.id)
      ? post.socialConnection
      : null);
  const previewAccount = previewConnection
    ? {
        handle: previewConnection.externalHandle,
        displayName: previewConnection.displayName,
        avatarUrl: previewConnection.avatarUrl,
      }
    : null;
  const providers = socialPostComposerProviders(
    post && isProviderEnabled(post.provider) ? post.provider : undefined,
    selectedConnections.map((connection) => connection.provider),
    post && isProviderEnabled(post.provider)
      ? []
      : threadParts.length > 0
        ? ["x"]
        : enabledConnections.map((connection) => connection.provider),
  );
  const previewProvider =
    selectedConnections.find(
      (connection) => connection.id === previewConnection?.id,
    )?.provider ??
    post?.provider ??
    providers[0];
  const accept = socialPostComposerAccept(providers);
  function textFor(connectionId: string | null | undefined): string {
    return socialPostTextFor(connectionId, copy);
  }
  function setDisplayedText(next: string): void {
    setTextEdited(true);
    setCopy((current) =>
      socialPostTextWrite(
        previewConnection?.id,
        next,
        current,
        multiAccount && selectedConnections.length > 1,
      ),
    );
  }
  const displayedText = textFor(previewConnection?.id);
  const trimmedText = displayedText.trim();
  const editTextChanged =
    mode.kind === "edit" &&
    (textEdited || trimmedText !== mode.post.text.trim());
  const existingPlanning = post?.planning ?? null;
  const untouchedPlaceholder =
    post !== null &&
    !editTextChanged &&
    existingPlanning !== null &&
    post.text.trim() !== "" &&
    !isSocialPostWritten(
      { text: post.text, provider: post.provider },
      existingPlanning,
    );
  const effectiveEditText = (
    targetProvider: SocialPost["provider"],
    rawText: string,
  ): string =>
    untouchedPlaceholder && existingPlanning && targetProvider !== post.provider
      ? socialPostPlaceholderText(
          { brief: existingPlanning.brief, title: existingPlanning.title },
          targetProvider,
        )
      : rawText;
  const isThread = threadParts.length > 0;
  const threadAccountsInvalid =
    isThread && providers.some((candidate) => candidate !== "x");
  const canAddThread = providers.every((candidate) => candidate === "x");
  const quoteAccountsInvalid = Boolean(quotedPostId) && !canAddThread;
  const accountTexts =
    selectedConnections.length > 0
      ? selectedConnections.map((connection) => ({
          provider: connection.provider,
          limit: socialPostTextLimit(
            connection.provider,
            connection.subscriptionType,
          ),
          text: effectiveEditText(connection.provider, textFor(connection.id)),
        }))
      : providers.map((candidate) => ({
          provider: candidate,
          limit: socialPostTextLimit(candidate),
          text: effectiveEditText(candidate, copy.shared),
        }));
  // Media errors still name the strictest selected provider.
  const provider = accountTexts.reduce((strictest, candidate) =>
    candidate.limit < strictest.limit ? candidate : strictest,
  ).provider;
  const displayedProvider = previewConnection ? previewProvider : provider;
  const effectiveDisplayedText = effectiveEditText(
    displayedProvider,
    displayedText,
  );
  const displayedLimit = socialPostTextLimit(
    displayedProvider,
    previewConnection?.subscriptionType,
  );
  const displayedLength = socialPostTextLength(
    displayedProvider,
    effectiveDisplayedText,
  );
  const displayedOverLimit = displayedLength > displayedLimit;
  // Every part follows the main post's per-account X limit.
  const threadSubscriptionType = previewConnection?.subscriptionType;
  const threadPartsValid = threadParts.every(
    (part) =>
      accountTexts.every(
        (account) => socialPostTextLength("x", part.text) <= account.limit,
      ) && socialPostComposerDraftIssue("x", part.text, part.media) === null,
  );
  const issueAccount =
    accountTexts.find(
      (account) =>
        socialPostComposerIssue(account.provider, account.text, media) !== null,
    ) ?? accountTexts[0];
  const composerIssue = issueAccount
    ? socialPostComposerIssue(issueAccount.provider, issueAccount.text, media)
    : null;
  const draftIssueAccount =
    accountTexts.find(
      (account) =>
        socialPostComposerDraftIssue(account.provider, account.text, media) !==
        null,
    ) ?? accountTexts[0];
  const draftIssue = draftIssueAccount
    ? socialPostComposerDraftIssue(
        draftIssueAccount.provider,
        draftIssueAccount.text,
        media,
      )
    : null;
  const requirementHints = socialPostComposerRequirements(accountTexts, media);
  const overLimit = accountTexts.some(
    (account) =>
      socialPostTextLength(account.provider, account.text) > account.limit,
  );
  const trimmedFirstComment = firstComment.trim();
  const commentAccounts = (
    selectedConnections.length > 0
      ? selectedConnections
      : providers.map((provider) => ({ provider, subscriptionType: null }))
  )
    .filter((account) => socialPostSupportsFirstComment(account.provider))
    .map((account) => ({
      limit:
        socialPostFirstCommentLimit(
          account.provider,
          account.subscriptionType,
        ) ?? SOCIAL_POST_FIRST_COMMENT_MAX,
      length: socialPostTextLength(account.provider, firstComment),
    }));
  const showFirstComment = commentAccounts.length > 0;
  const strictestComment = commentAccounts.reduce<
    (typeof commentAccounts)[number] | null
  >(
    (strictest, candidate) =>
      !strictest ||
      candidate.limit - candidate.length < strictest.limit - strictest.length
        ? candidate
        : strictest,
    null,
  );
  const firstCommentLimit =
    strictestComment?.limit ?? SOCIAL_POST_FIRST_COMMENT_MAX;
  const firstCommentLength = strictestComment?.length ?? firstComment.length;
  const overFirstComment = commentAccounts.some(
    (account) => account.length > account.limit,
  );
  const mediaValid = providers.every(
    (candidate) =>
      socialPostMeetsMediaRequirement(candidate, media) &&
      validateSocialPostMedia(candidate, media).ok,
  );
  const textValid =
    !threadAccountsInvalid &&
    !quoteAccountsInvalid &&
    threadPartsValid &&
    (isScheduleOnly ||
      (composerIssue === null && !overLimit && !overFirstComment));
  const draftValid =
    !threadAccountsInvalid &&
    !quoteAccountsInvalid &&
    threadPartsValid &&
    (isScheduleOnly ||
      (draftIssue === null && !overLimit && !overFirstComment));
  const earliestScheduledAt = Date.now() + SOCIAL_POST_MIN_SCHEDULE_LEAD_MS;
  const scheduledDate = scheduledAt ? new Date(scheduledAt) : null;
  const scheduledAtTooSoon =
    scheduledDate !== null &&
    !Number.isNaN(scheduledDate.getTime()) &&
    scheduledDate.getTime() <= earliestScheduledAt;
  const scheduledBeforeQuote =
    quotePending &&
    scheduledDate !== null &&
    (!quoteTime || scheduledDate.getTime() <= quoteTime.getTime());
  const quoteScheduleHint = !quoteTime
    ? t("quote.scheduleTargetFirst")
    : t("quote.scheduleAfter", { time: quoteTimeLabel! });
  const scheduledAtValid =
    scheduledDate !== null &&
    !Number.isNaN(scheduledDate.getTime()) &&
    !scheduledAtTooSoon &&
    !scheduledBeforeQuote;
  const canSchedule =
    !tikTok &&
    textValid &&
    mediaValid &&
    selectedAccountsConnected &&
    scheduledAtValid &&
    !isBusy;
  const canSave =
    draftValid &&
    !isBusy &&
    (!post ||
      isProviderEnabled(post.provider) ||
      selectedConnections.length > 0) &&
    !(
      post?.status === "SCHEDULED" &&
      quotePending &&
      (!quoteTime ||
        !post.scheduledAt ||
        post.scheduledAt.getTime() <= quoteTime.getTime())
    );
  const queueAvailable = queueSlots !== undefined;
  const hasQueueSlots = (queueSlots?.length ?? 0) > 0;
  const canQueue =
    !tikTok &&
    hasQueueSlots &&
    textValid &&
    mediaValid &&
    connectionId !== "" &&
    !isBusy;
  // Posting now is for a new post: the fastest path is open, type, post.
  const canPublishNow =
    (!tikTok || !!tikTokSettings) &&
    mode.kind === "create" &&
    scheduledAt === "" &&
    !quotePending &&
    textValid &&
    mediaValid &&
    selectedAccountsConnected &&
    !isBusy;
  const isReschedule = post?.status === "SCHEDULED";

  function toggleConnection(id: string): void {
    setAudience(null);
    setAcceptMusic(false);
    setOwnBrand(false);
    setDisclose(false);
    setAllowComment(false);
    setAllowDuet(false);
    setAllowStitch(false);
    if (!enabledConnections.some((connection) => connection.id === id)) return;
    setConnectionIds((current) => {
      if (!multiAccount) return [id];
      return current.includes(id)
        ? current.filter((candidate) => candidate !== id)
        : [...current, id];
    });
  }

  function rememberCreateAccounts(): void {
    if (mode.kind !== "create" || mode.source === "tiktok-studio") return;
    const ids = selectedConnections.map((connection) => connection.id);
    if (ids.length === 0) return;
    writeRememberedComposerAccounts(organizationId, projectId, ids);
  }

  const title =
    mode.kind === "create"
      ? t("composer.newTitle")
      : mode.kind === "edit"
        ? t("composer.editTitle")
        : isReschedule
          ? t("composer.rescheduleTitle")
          : t("composer.scheduleTitle");

  function mediaErrorText(
    reason: SocialPostMediaValidationReason,
    rejectedBy: typeof provider,
  ): string {
    return t(`composer.media.errors.${reason}`, {
      provider: socialPostProviderLabel(rejectedBy),
      max: SOCIAL_POST_MEDIA_RULES[rejectedBy].maxImages,
    });
  }

  function partIssueText(issue: SocialPostComposerIssue, part: number): string {
    if (issue === "text_or_media_required" || issue === "text_required")
      return t("thread.empty", { part });
    return t("thread.mediaInvalid", {
      part,
      error:
        issue === "media_required" || issue === "video_required"
          ? t(`composer.requirements.${issue}`, { provider: "X" })
          : mediaErrorText(issue, "x"),
    });
  }

  /** The first selected provider that refuses this media, with its reason. */
  function mediaRejection(
    next: SocialPostMediaRef[],
    partId: string | null = null,
  ): { reason: SocialPostMediaValidationReason; by: typeof provider } | null {
    for (const candidate of partId ? ["x" as const] : providers) {
      const check = validateSocialPostMedia(candidate, next);
      if (!check.ok) return { reason: check.reason, by: candidate };
    }
    return null;
  }

  function attachedMedia(partId: string | null): SocialPostMediaRef[] {
    return partId
      ? (threadParts.find((part) => part.id === partId)?.media ?? [])
      : media;
  }

  function changeMedia(
    partId: string | null,
    change: (current: SocialPostMediaRef[]) => SocialPostMediaRef[],
  ): void {
    if (partId)
      setThreadParts((parts) =>
        parts.map((part) =>
          part.id === partId ? { ...part, media: change(part.media) } : part,
        ),
      );
    else setMedia(change);
  }

  function attachMedia(ref: SocialPostMediaRef): void {
    const partId = mediaTargetRef.current;
    const attached = attachedMedia(partId);
    if (hasSocialPostMedia(attached, ref.pathname)) {
      toast.error(t("composer.media.alreadyAttached"));
      return;
    }
    const rejection = mediaRejection([...attached, ref], partId);
    if (rejection) {
      toast.error(mediaErrorText(rejection.reason, rejection.by));
      return;
    }
    changeMedia(partId, (current) => [...current, ref]);
  }

  function handleSelectDriveFile(file: DriveFile): void {
    const ref = socialPostMediaRefFromDriveFile(file);
    if (!ref) {
      toast.error(
        t("composer.media.unsupported", {
          provider: socialPostProviderLabel(provider),
        }),
      );
      return;
    }
    attachMedia(ref);
  }

  async function uploadOne(
    file: File,
    attached: SocialPostMediaRef[],
    partId: string | null,
    onUploaded?: () => void,
  ): Promise<SocialPostMediaRef | null> {
    const candidate = buildSocialPostMediaRef({
      name: file.name,
      size: file.size,
      pathname: "",
      fileUrl: "",
    });
    if (!candidate) {
      toast.error(
        t("composer.media.unsupported", {
          provider: socialPostProviderLabel(provider),
        }),
      );
      return null;
    }
    const rejection = mediaRejection([...attached, candidate], partId);
    if (rejection) {
      toast.error(mediaErrorText(rejection.reason, rejection.by));
      return null;
    }
    try {
      const uploaded = await uploadDriveFile(file, driveStore);
      onUploaded?.();
      const ref = buildSocialPostMediaRef({
        name: file.name,
        size: file.size,
        pathname: uploaded.pathname,
        fileUrl: uploaded.fileUrl ?? "",
      });
      if (!ref || !uploaded.fileUrl) {
        toast.error(t("composer.media.uploadFailed"));
        return null;
      }
      changeMedia(partId, (current) => [...current, ref]);
      return ref;
    } catch (error) {
      toast.error(
        isDriveFileUploadDuplicate(error)
          ? t("composer.media.uploadDuplicate")
          : t("composer.media.uploadFailed"),
      );
      return null;
    }
  }

  async function handleUploadFiles(
    files: readonly File[],
    partId: string | null = null,
  ): Promise<void> {
    if (files.length === 0 || isBusy || uploadInFlightRef.current) return;
    uploadInFlightRef.current = true;
    mediaTargetRef.current = partId;
    setUploadPending(true);
    let attached = attachedMedia(partId);
    let uploadedAny = false;
    try {
      for (const file of files) {
        const ref = await uploadOne(file, attached, partId, () => {
          uploadedAny = true;
        });
        if (ref) {
          attached = [...attached, ref];
        }
      }
    } finally {
      uploadInFlightRef.current = false;
      setUploadPending(false);
      if (uploadedAny) void invalidateDrive(queryClient, driveStore);
    }
  }

  /**
   * One post per selected account, in the order they were picked; a draft
   * with no account is a single post. Stops at the first failure so the
   * reader sees one error, and returns how many were saved. Accounts saved
   * before a failure leave the selection, so trying again covers only the
   * ones that failed instead of saving a second copy for the others.
   */
  async function createForEachAccount(
    create: (
      socialConnectionId: string | null,
    ) => ReturnType<typeof createProjectSocialPost>,
  ): Promise<number> {
    const targets: (string | null)[] =
      selectedConnections.length > 0
        ? selectedConnections.map((connection) => connection.id)
        : [null];
    let created = 0;
    const saved: string[] = [];
    try {
      for (const socialConnectionId of targets) {
        const result = await create(socialConnectionId);
        if (!result.ok) {
          onError(result.error);
          return 0;
        }
        handleSaved(result.value);
        if (socialConnectionId) saved.push(socialConnectionId);
        created += 1;
      }
      return created;
    } finally {
      if (created < targets.length && saved.length > 0) {
        setConnectionIds((current) =>
          current.filter((id) => !saved.includes(id)),
        );
      }
    }
  }

  function nameIfMany(
    connection: ProjectSocialConnection,
    error: string,
  ): string {
    if (selectedConnections.length <= 1) return error;
    return t("toasts.publishFailedItem", {
      account: accountLabel(connection),
      error,
    });
  }

  /**
   * Creates the post for each picked account and publishes it at once. A
   * post that fails to publish stays in Needs attention to retry, so the
   * reader loses nothing. The toast names every failed account.
   */
  async function handlePublishNow(): Promise<void> {
    if (!canPublishNow) return;
    setPending("publish");
    let published = 0;
    const failures: string[] = [];
    // Accounts whose post now exists, live or in Needs attention. If the run
    // stops early they leave the selection, so Post now again never posts a
    // second copy to them.
    const done: string[] = [];
    try {
      for (const connection of selectedConnections) {
        const created = await createProjectSocialPost({
          projectId,
          text: textFor(connection.id).trim(),
          ...(trimmedFirstComment ? { firstComment: trimmedFirstComment } : {}),
          media,
          ...threadPayload,
          ...quotePayload,
          socialConnectionId: connection.id,
        });
        if (!created.ok) {
          onError({
            ...created.error,
            message: nameIfMany(
              connection,
              created.error.message ?? t("toasts.failed"),
            ),
          });
          return;
        }
        const result = await publishProjectSocialPost({
          projectId,
          postId: created.value.id,
          revision: created.value.revision,
          ...(connection.provider === "tiktok" ? { tikTokSettings } : {}),
        });
        done.push(connection.id);
        if (!result.ok) {
          handleSaved(created.value);
          onError({
            ...result.error,
            message: nameIfMany(
              connection,
              result.error.message ?? t("toasts.failed"),
            ),
          });
          return;
        }
        handleSaved(result.value);
        if (result.value.status === "PUBLISHED") {
          published += 1;
        } else {
          const reason =
            publishFailureCopy(
              result.value,
              t,
              (values) => formatter.list(values, { type: "conjunction" }),
              enabledProviders,
            ) ?? t("toasts.failed");
          failures.push(nameIfMany(connection, reason));
        }
      }
      if (failures.length > 0) {
        toast.error(t("toasts.publishFailed", { error: failures.join("; ") }));
      } else {
        toast.success(t("toasts.publishedMany", { count: published }));
      }
      rememberCreateAccounts();
      onOpenChange(false);
    } catch (error) {
      onError(toActionRejectionError(error));
    } finally {
      setPending(null);
      if (done.length > 0 && done.length < selectedConnections.length) {
        setConnectionIds((current) =>
          current.filter((id) => !done.includes(id)),
        );
      }
    }
  }

  /**
   * The one main action, which follows When: a time schedules, "Now" posts,
   * and an unchosen time or existing post with no time saves. ⌘/Ctrl+Enter
   * runs it. Picking a time is all the schedule dialog does, so it never
   * saves a new draft.
   */
  const canPostNow =
    mode.kind === "create" &&
    (enabledConnections.length > 0 ||
      reconnections.some(({ connection }) =>
        isProviderEnabled(connection.provider),
      ));
  const primaryAction: Exclude<PendingSubmit, "queue" | null> =
    scheduledAt || isScheduleOnly
      ? "schedule"
      : canPostNow && scheduledAt === ""
        ? "publish"
        : "save";
  const primaryEnabled =
    primaryAction === "schedule"
      ? canSchedule
      : primaryAction === "publish"
        ? canPublishNow
        : canSave;
  const saveLabel =
    mode.kind === "edit" && mode.post.status !== "DRAFT"
      ? t("composer.save")
      : t("composer.saveDraft");
  const scheduleLabel =
    scheduledAtValid && scheduledDate
      ? t(isReschedule ? "composer.rescheduleFor" : "composer.scheduleFor", {
          date: formatter.dateTime(scheduledDate, "dateTime"),
        })
      : isReschedule
        ? t("composer.reschedule")
        : t("composer.schedule");
  const primaryLabel =
    primaryAction === "schedule"
      ? scheduleLabel
      : primaryAction === "publish"
        ? t("composer.publishNow")
        : saveLabel;
  const needsAccount =
    !isScheduleOnly &&
    !needsReconnect &&
    primaryAction !== "save" &&
    connections.length > 0 &&
    selectedConnections.length === 0;

  // No account to schedule with: say that Save draft keeps the time.
  const keepsTimeOnDraft =
    !isScheduleOnly &&
    primaryAction === "schedule" &&
    scheduledAtValid &&
    enabledConnections.length === 0;

  function runPrimary(): void {
    if (primaryAction === "schedule") void handleSchedule();
    else if (primaryAction === "publish") void handlePublishNow();
    else void handleSaveDraft();
  }

  async function handleSaveDraft(): Promise<void> {
    if (!canSave) return;
    // A draft keeps the time picked for it. Only Schedule makes it go out.
    const keptTime =
      scheduledAtValid &&
      scheduledDate &&
      (mode.kind === "create" || mode.post.status === "DRAFT")
        ? { scheduledAt: scheduledDate.toISOString(), timezone: viewerTimezone }
        : null;
    setPending("save");
    try {
      if (mode.kind === "edit") {
        // Send caption text only when the owner edited it so comment-only,
        // media-order, account-only, or unchanged saves preserve Core's
        // placeholder authorship state; omit socialConnectionId when unchanged
        // (including null -> null on accountless drafts).
        const nextConnectionId = connectionIds[0] ?? null;
        const connectionChanged =
          nextConnectionId !== (mode.post.socialConnection?.id ?? null);
        const result = await updateProjectSocialPost({
          projectId,
          postId: mode.post.id,
          ...(editTextChanged ? { text: trimmedText } : {}),
          firstComment: trimmedFirstComment,
          media,
          ...threadPayload,
          ...quotePayload,
          ...(connectionChanged
            ? { socialConnectionId: nextConnectionId }
            : {}),
          ...keptTime,
          revision: revisionRef.current,
        });
        if (!result.ok) {
          onError(result.error);
          return;
        }
        toast.success(t("toasts.updated"));
        handleSaved(result.value);
        onOpenChange(false);
        return;
      }

      const created = await createForEachAccount(async (socialConnectionId) => {
        // A time on create schedules, so the draft is saved first and gets
        // its time after, staying a draft.
        const draft = await createProjectSocialPost({
          projectId,
          text: textFor(socialConnectionId).trim(),
          ...(trimmedFirstComment ? { firstComment: trimmedFirstComment } : {}),
          media,
          ...threadPayload,
          ...quotePayload,
          socialConnectionId,
        });
        if (!draft.ok || !keptTime) return draft;
        const timed = await updateProjectSocialPost({
          projectId,
          postId: draft.value.id,
          ...keptTime,
          revision: draft.value.revision,
        }).catch(() => null);
        if (timed?.ok) return timed;
        // The draft exists, so it counts as saved: Save draft again would
        // make a second copy. Say the time is missing; Edit sets it again.
        toast.error(t("toasts.draftTimeNotKept"));
        return draft;
      });
      if (created === 0) return;
      rememberCreateAccounts();
      toast.success(t("toasts.created", { count: created }));
      onOpenChange(false);
    } catch (error) {
      onError(toActionRejectionError(error));
    } finally {
      setPending(null);
    }
  }

  async function handleSchedule(): Promise<void> {
    if (!canSchedule || !scheduledDate) return;
    setPending("schedule");
    const scheduledAtIso = scheduledDate.toISOString();
    const timezone = viewerTimezone;
    try {
      if (mode.kind === "create") {
        const created = await createForEachAccount((socialConnectionId) =>
          createProjectSocialPost({
            projectId,
            text: textFor(socialConnectionId).trim(),
            ...(trimmedFirstComment
              ? { firstComment: trimmedFirstComment }
              : {}),
            media,
            ...threadPayload,
            ...quotePayload,
            socialConnectionId,
            scheduledAt: scheduledAtIso,
            timezone,
          }),
        );
        if (created === 0) return;
        rememberCreateAccounts();
        toast.success(t("toasts.scheduled", { count: created }));
        onOpenChange(false);
        return;
      }

      const postId = mode.post.id;
      async function persistSchedule(): Promise<SocialPost | null> {
        const result = await scheduleProjectSocialPost({
          projectId,
          postId,
          scheduledAt: scheduledAtIso,
          timezone,
          socialConnectionId: connectionId,
          revision: revisionRef.current,
        });
        if (!result.ok) {
          onError(result.error);
          return null;
        }
        revisionRef.current = result.value.revision;
        handleSaved(result.value);
        return result.value;
      }

      // Core validates a new quote against the saved time, so move that time first when needed.
      const scheduleFirst =
        mode.kind === "edit" &&
        quoteChanged &&
        quotePending &&
        mode.post.status === "SCHEDULED" &&
        quoteTime &&
        mode.post.scheduledAt &&
        quoteTime.getTime() >= mode.post.scheduledAt.getTime();
      if (scheduleFirst && !(await persistSchedule())) return;
      const connectionChanged =
        connectionId !== (mode.post.socialConnection?.id ?? "");
      const contentChanged =
        editTextChanged ||
        trimmedFirstComment !== (mode.post.firstComment ?? "").trim() ||
        !sameSocialPostMedia(media, mode.post.media) ||
        threadChanged ||
        quoteChanged ||
        connectionChanged;
      if (mode.kind === "edit" && contentChanged) {
        const updated = await updateProjectSocialPost({
          projectId,
          postId: mode.post.id,
          ...(editTextChanged ? { text: trimmedText } : {}),
          firstComment: trimmedFirstComment,
          media,
          ...threadPayload,
          ...quotePayload,
          ...(connectionChanged
            ? { socialConnectionId: connectionId || null }
            : {}),
          revision: revisionRef.current,
        });
        if (!updated.ok) {
          onError(updated.error);
          return;
        }
        revisionRef.current = updated.value.revision;
        handleSaved(updated.value);
      }

      if (!scheduleFirst && !(await persistSchedule())) return;
      toast.success(t("toasts.scheduled", { count: 1 }));
      onOpenChange(false);
    } catch (error) {
      onError(toActionRejectionError(error));
    } finally {
      setPending(null);
    }
  }

  async function handleQueue(): Promise<void> {
    if (!canQueue) return;
    setPending("queue");
    try {
      if (mode.kind === "create") {
        const created = await createForEachAccount(
          async (socialConnectionId) => {
            const draft = await createProjectSocialPost({
              projectId,
              text: textFor(socialConnectionId).trim(),
              ...(trimmedFirstComment
                ? { firstComment: trimmedFirstComment }
                : {}),
              media,
              ...threadPayload,
              ...quotePayload,
              socialConnectionId,
            });
            if (!draft.ok) return draft;
            const result = await queueProjectSocialPost({
              projectId,
              postId: draft.value.id,
              socialConnectionId,
              revision: draft.value.revision,
            });
            // Keep the saved draft visible when scheduling fails.
            if (!result.ok) handleSaved(draft.value);
            return result;
          },
        );
        if (created === 0) return;
        rememberCreateAccounts();
        toast.success(t("toasts.queued", { count: created }));
        onOpenChange(false);
        return;
      }

      const connectionChanged =
        connectionId !== (mode.post.socialConnection?.id ?? "");
      const contentChanged =
        editTextChanged ||
        trimmedFirstComment !== (mode.post.firstComment ?? "").trim() ||
        !sameSocialPostMedia(media, mode.post.media) ||
        threadChanged ||
        quoteChanged ||
        connectionChanged;
      if (mode.kind === "edit" && contentChanged) {
        const updated = await updateProjectSocialPost({
          projectId,
          postId: mode.post.id,
          ...(editTextChanged ? { text: trimmedText } : {}),
          firstComment: trimmedFirstComment,
          media,
          ...threadPayload,
          ...quotePayload,
          ...(connectionChanged
            ? { socialConnectionId: connectionId || null }
            : {}),
          revision: revisionRef.current,
        });
        if (!updated.ok) {
          onError(updated.error);
          return;
        }
        revisionRef.current = updated.value.revision;
        handleSaved(updated.value);
      }
      const result = await queueProjectSocialPost({
        projectId,
        postId: mode.post.id,
        socialConnectionId: connectionId,
        revision: revisionRef.current,
      });
      if (!result.ok) {
        onError(result.error);
        return;
      }
      toast.success(t("toasts.queued", { count: 1 }));
      revisionRef.current = result.value.revision;
      handleSaved(result.value);
      onOpenChange(false);
    } catch (error) {
      onError(toActionRejectionError(error));
    } finally {
      setPending(null);
    }
  }

  function renderCounter(
    text: string,
    countProvider: typeof provider,
    subscriptionType: string | null | undefined,
    part: number,
    errorId: string,
  ) {
    const metrics = socialPostTextMetrics(
      text,
      countProvider,
      subscriptionType,
    );
    return (
      <span className="ms-auto flex flex-col items-end gap-0.5">
        <span
          aria-live="polite"
          id={`${errorId}-count`}
          className={cn(
            "text-xs tabular-nums",
            metrics.overLimit ? "text-destructive" : "text-muted-foreground",
          )}
          data-testid="social-post-character-count"
        >
          {t("composer.characters", {
            count: metrics.count,
            limit: metrics.limit,
          })}
        </span>
        {metrics.overLimit ? (
          <p
            className="text-destructive text-xs"
            data-testid="social-post-too-long"
            id={errorId}
          >
            {isThread ? t("thread.tooLong", { part }) : t("composer.tooLong")}
          </p>
        ) : null}
      </span>
    );
  }

  function renderMediaControls(
    attached: SocialPostMediaRef[],
    partId: string | null,
    counter: React.ReactNode,
  ) {
    return (
      <SocialPostComposerMedia
        media={attached}
        disabled={isBusy || isScheduleOnly}
        uploading={uploadPending && mediaTargetRef.current === partId}
        onPick={() => {
          mediaTargetRef.current = partId;
          setPickerOpen(true);
        }}
        onUpload={() => {
          mediaTargetRef.current = partId;
          fileInputRef.current?.click();
        }}
        onRemove={(pathname) =>
          changeMedia(partId, (current) =>
            current.filter((ref) => ref.pathname !== pathname),
          )
        }
      >
        {counter}
      </SocialPostComposerMedia>
    );
  }

  function moveThreadPart(index: number, direction: -1 | 1): void {
    setThreadParts((parts) => {
      const next = [...parts];
      const destination = index + direction;
      if (destination < 0 || destination >= parts.length) return parts;
      [next[index], next[destination]] = [next[destination], next[index]];
      return next;
    });
  }

  const hasContent =
    quotedPostId !== null ||
    threadParts.length > 0 ||
    media.length > 0 ||
    accountTexts.some((account) => account.text.trim() !== "");
  const isDirty =
    quoteChanged ||
    (mode.kind === "create"
      ? threadChanged ||
        firstComment.trim() !== "" ||
        copy.shared.trim() !== "" ||
        Object.values(copy.byConnectionId).some((text) => text.trim() !== "") ||
        media.length > 0 ||
        (fromStudio
          ? Boolean(scheduledAt)
          : scheduledAt !== prefilledScheduledAt)
      : threadChanged ||
        firstComment !== (post?.firstComment ?? "") ||
        displayedText !== initial.text ||
        !sameSocialPostMedia(media, initial.media) ||
        scheduledAt !== initial.scheduledAt ||
        (connectionIds[0] ?? "") !== initial.connectionId);

  function handleComposerOpenChange(nextOpen: boolean): void {
    if (!nextOpen && isDirty) {
      setDiscardOpen(true);
      return;
    }
    onOpenChange(nextOpen);
  }

  const footerMessage = scheduledBeforeQuote ? (
    <p className="text-destructive">{quoteScheduleHint}</p>
  ) : quotePending && primaryAction === "publish" ? (
    <p id={`${publishHintId}-quote`}>{t("quote.postNowUnavailable")}</p>
  ) : scheduledAtTooSoon ? (
    <p className="text-destructive">{t("composer.scheduledAtTooSoon")}</p>
  ) : needsAccount ? (
    <p>{t("composer.pickAccount")}</p>
  ) : keepsTimeOnDraft ? (
    <p data-testid="social-post-kept-on-draft">{t("composer.keptOnDraft")}</p>
  ) : overFirstComment ? (
    <p
      className="text-destructive"
      data-testid="social-post-first-comment-too-long"
    >
      {t("composer.firstCommentTooLong")}
    </p>
  ) : null;
  const requirementHintLines = requirementHints.map(
    ({ provider: neededBy, issue }) => ({
      key: `${neededBy}-${issue}`,
      text: t(`composer.requirements.${issue}`, {
        provider: socialPostProviderLabel(neededBy),
      }),
    }),
  );
  // Post now or Schedule is off because the draft still needs text or
  // media. The disabled button ignores pointer events, so the tooltip
  // lives on a focusable wrapper.
  const showRequirementHint =
    (primaryAction === "publish" || primaryAction === "schedule") &&
    !primaryEnabled &&
    requirementHintLines.length > 0;
  // Save draft is off because there is nothing to keep. Instagram still
  // needs media to post, but a caption alone can be a draft.
  const saveHint = t("composer.requirements.text_or_media_required");
  const showSaveRequirementHint =
    !isScheduleOnly &&
    primaryAction !== "save" &&
    !canSave &&
    !isBusy &&
    !overLimit &&
    !hasContent;
  const saveDraftButton = (
    <Button
      type="button"
      variant="ghost"
      disabled={!canSave}
      loading={pending === "save"}
      onClick={() => {
        void handleSaveDraft();
      }}
      aria-describedby={showSaveRequirementHint ? saveHintId : undefined}
    >
      {saveLabel}
    </Button>
  );
  const primaryButton = (
    <Button
      type="button"
      className="min-w-28"
      disabled={!primaryEnabled}
      loading={pending === primaryAction}
      onClick={runPrimary}
      aria-describedby={
        [
          needsReconnect && primaryAction !== "save" ? reconnectHintId : null,
          quotePending && primaryAction === "publish"
            ? `${publishHintId}-quote`
            : null,
          showRequirementHint ? publishHintId : null,
        ]
          .filter(Boolean)
          .join(" ") || undefined
      }
    >
      {primaryLabel}
      {primaryEnabled ? (
        <kbd
          aria-hidden
          className="hidden font-sans text-xs opacity-70 sm:inline"
        >
          ⌘↵
        </kbd>
      ) : null}
    </Button>
  );

  return (
    <TaskFormModal
      open={open}
      onOpenChange={handleComposerOpenChange}
      onCloseAutoFocus={onCloseAutoFocus}
      title={title}
      cancelLabel={t("composer.dismiss")}
      isDismissDisabled={isBusy}
      onOpenAutoFocus={(event) => {
        // Straight to the text on desktop; accounts can be picked afterwards.
        if (isScheduleOnly || isMobile) return;
        event.preventDefault();
        textareaRef.current?.focus();
      }}
    >
      <RoomFileDropZone
        className="flex min-h-0 flex-1 flex-col"
        enabled={!isBusy && !isScheduleOnly}
        label={t("composer.media.drop")}
        onFiles={(files) => {
          void handleUploadFiles(files);
        }}
      >
        <div
          className="flex min-h-0 flex-1 flex-col"
          data-testid="social-post-composer-surface"
          onKeyDown={(event) => {
            if (
              event.key === "Enter" &&
              (event.metaKey || event.ctrlKey) &&
              !event.nativeEvent.isComposing &&
              // Keys bubble through portals: ⌘Enter in the Drive picker or a
              // date or time popover belongs to them, not to this dialog.
              !pickerOpen &&
              event.target instanceof Node &&
              event.currentTarget.contains(event.target)
            ) {
              event.preventDefault();
              runPrimary();
            }
          }}
        >
          <div className="app-scrollbar grid auto-rows-min min-h-0 flex-1 grid-cols-1 overflow-y-auto md:flex md:flex-row md:overflow-hidden">
            <form
              className="contents md:app-scrollbar md:flex md:min-w-0 md:flex-1 md:flex-col md:overflow-y-auto"
              data-testid="social-post-composer"
              onSubmit={(event) => {
                event.preventDefault();
              }}
            >
              <div className="order-first flex flex-wrap items-center gap-x-3 gap-y-2 px-6 py-4 md:order-none md:px-8">
                <span
                  className="text-muted-foreground text-sm font-medium"
                  id={accountsLabelId}
                >
                  {multiAccount
                    ? t("composer.accounts")
                    : t("composer.account")}
                </span>
                {allConnections.length === 0 ? (
                  <div
                    className="flex w-full flex-wrap items-center justify-between gap-3 rounded-lg border border-dashed px-4 py-3"
                    data-testid="social-post-no-accounts"
                  >
                    <div className="min-w-0 space-y-0.5">
                      <p className="text-sm font-medium">
                        {t("composer.noAccountsTitle")}
                      </p>
                      <p className="text-muted-foreground text-xs text-pretty">
                        {t("composer.noAccounts")}
                      </p>
                    </div>
                    {onConnectAccount ? (
                      <Button
                        onClick={onConnectAccount}
                        size="sm"
                        className="h-11 md:h-8"
                        type="button"
                        variant="outline"
                      >
                        <Plus className="size-4" aria-hidden />
                        {t("composer.connectAccount")}
                      </Button>
                    ) : null}
                  </div>
                ) : accountOptions.length > 0 ? (
                  <div
                    aria-invalid={needsAccount || undefined}
                    aria-labelledby={accountsLabelId}
                    className="flex flex-wrap items-center gap-2"
                    data-testid="social-post-accounts"
                    role="group"
                  >
                    {accountOptions.map((connection) => {
                      const selected = connectionIds.includes(connection.id);
                      const handle = accountChipLabel(
                        connection,
                        t("composer.unknownHandle"),
                      );
                      return (
                        <button
                          aria-label={t("composer.accountOption", {
                            provider: socialPostProviderLabel(
                              connection.provider,
                            ),
                            handle,
                          })}
                          aria-pressed={selected}
                          className={cn(
                            "focus-visible:ring-ring inline-flex h-11 shrink-0 items-center gap-2 rounded-full border ps-1 pe-3 text-sm font-medium outline-none transition-colors focus-visible:ring-2 disabled:pointer-events-none disabled:opacity-50 md:h-8",
                            selected
                              ? "border-foreground text-foreground"
                              : "text-muted-foreground hover:bg-accent hover:text-accent-foreground",
                          )}
                          disabled={
                            isBusy ||
                            !isProviderEnabled(connection.provider) ||
                            connection.status !== "active"
                          }
                          key={connection.id}
                          onClick={() => toggleConnection(connection.id)}
                          type="button"
                        >
                          <AccountChipMark
                            avatarUrl={connection.avatarUrl}
                            provider={connection.provider}
                          />
                          <span className="max-w-40 truncate">{handle}</span>
                          {connection.status === "pending" ? (
                            <span>{accountsT("status.pending")}</span>
                          ) : null}
                          {!isProviderEnabled(connection.provider) ? (
                            <Badge variant="secondary">
                              {accountsT("comingSoon")}
                            </Badge>
                          ) : null}
                          {selected ? (
                            <Check className="size-3.5" aria-hidden />
                          ) : null}
                        </button>
                      );
                    })}
                    {needsAccount ? (
                      <p
                        className="text-destructive basis-full text-sm"
                        data-testid="social-post-pick-account"
                      >
                        {t("composer.pickAccount")}
                      </p>
                    ) : null}
                  </div>
                ) : null}
                {reconnections.length > 0 ? (
                  <div className="w-full space-y-2">
                    <ProjectSocialAccounts
                      connections={allConnections}
                      connectDisabled={connectDisabled || isBusy}
                      projectId={projectId}
                      reconnections={reconnections}
                      onReconnected={(connection, previousConnectionId) => {
                        setReconnectedAccounts((current) => ({
                          ...current,
                          [previousConnectionId ?? connection.id]: connection,
                        }));
                        setConnectionIds((current) =>
                          current.length === 0
                            ? [connection.id]
                            : current.map((id) =>
                                id === previousConnectionId
                                  ? connection.id
                                  : id,
                              ),
                        );
                      }}
                    />
                    {needsReconnect ? (
                      <p
                        id={reconnectHintId}
                        className="text-muted-foreground text-xs"
                      >
                        {t("composer.reconnectAccount")}
                      </p>
                    ) : null}
                  </div>
                ) : null}
              </div>

              {isScheduleOnly ? null : (
                <div
                  className="order-1 space-y-3 border-t px-6 py-5 md:order-none md:px-8"
                  data-testid="social-post-composer-editor"
                >
                  {selectedConnections.length > 1 ? (
                    <p
                      className="text-muted-foreground text-xs"
                      data-testid="social-post-text-for-account"
                    >
                      {t("composer.textForAccount")}
                    </p>
                  ) : null}
                  {isThread ? (
                    <span className="text-muted-foreground text-xs tabular-nums">
                      <span className="sr-only">
                        {t("thread.positionLabel", {
                          part: 1,
                          total: threadParts.length + 1,
                        })}
                      </span>
                      <span aria-hidden>
                        {t("thread.position", {
                          part: 1,
                          total: threadParts.length + 1,
                        })}
                      </span>
                    </span>
                  ) : null}
                  <textarea
                    id={textId}
                    aria-describedby={
                      displayedOverLimit
                        ? `${tooLongId}-count ${tooLongId}`
                        : isThread && composerIssue
                          ? `${tooLongId}-count ${textId}-empty`
                          : `${tooLongId}-count`
                    }
                    aria-invalid={
                      displayedOverLimit ||
                      (isThread && composerIssue !== null) ||
                      undefined
                    }
                    aria-label={t("composer.text")}
                    className="placeholder:text-muted-foreground focus-visible:ring-ring focus-visible:ring-offset-background field-sizing-content min-h-40 w-full resize-none rounded-md border-0 bg-transparent px-0 text-base leading-relaxed shadow-none outline-hidden focus-visible:ring-2 focus-visible:ring-offset-2"
                    disabled={isBusy}
                    onChange={(event) => setDisplayedText(event.target.value)}
                    placeholder={t("composer.textPlaceholder")}
                    ref={textareaRef}
                    value={effectiveDisplayedText}
                  />
                  {isThread && composerIssue ? (
                    <p
                      id={`${textId}-empty`}
                      className="text-destructive text-xs"
                    >
                      {partIssueText(composerIssue, 1)}
                    </p>
                  ) : null}
                  {renderMediaControls(
                    media,
                    null,
                    renderCounter(
                      effectiveDisplayedText,
                      displayedProvider,
                      previewConnection?.subscriptionType,
                      1,
                      tooLongId,
                    ),
                  )}
                  {/* One platform: the count above already is its limit. */}
                  {accountTexts.length > 1 ? (
                    <ul
                      aria-label={t("composer.platforms")}
                      className="flex flex-wrap gap-x-4 gap-y-1 text-xs"
                      data-testid="social-post-platforms"
                    >
                      {accountTexts.map((account, index) => {
                        const limit = account.limit;
                        const length = socialPostTextLength(
                          account.provider,
                          account.text,
                        );
                        const over = length > limit;
                        return (
                          <li
                            className={cn(
                              "inline-flex items-center gap-1.5",
                              over
                                ? "text-destructive"
                                : "text-muted-foreground",
                            )}
                            data-testid={`social-post-platform-${account.provider}`}
                            key={`${account.provider}-${index}`}
                          >
                            <SocialPostProviderIcon
                              aria-hidden
                              className="size-3.5"
                              provider={account.provider}
                            />
                            <span>
                              {t("composer.platformLimit", {
                                provider: socialPostProviderLabel(
                                  account.provider,
                                ),
                                format: t(
                                  `composer.formats.${socialPostComposerFormat(account.provider)}`,
                                ),
                                count: length,
                                limit,
                              })}
                            </span>
                          </li>
                        );
                      })}
                    </ul>
                  ) : null}
                  {threadParts.map((part, index) => {
                    const position = index + 2;
                    const fieldId = `${textId}-${part.id}`;
                    const errorId = `${fieldId}-error`;
                    const emptyId = `${fieldId}-empty`;
                    const metrics = socialPostTextMetrics(
                      part.text,
                      "x",
                      threadSubscriptionType,
                    );
                    const issue = socialPostComposerDraftIssue(
                      "x",
                      part.text,
                      part.media,
                    );
                    return (
                      <section
                        key={part.id}
                        className="bg-background space-y-3 rounded-lg border p-4"
                        aria-label={t("thread.part", { part: position })}
                      >
                        <div className="flex flex-wrap items-center gap-2">
                          <label
                            htmlFor={fieldId}
                            className="text-sm font-medium"
                          >
                            {t("thread.part", { part: position })}
                          </label>
                          <span
                            className="text-muted-foreground text-xs tabular-nums"
                            aria-label={t("thread.positionLabel", {
                              part: position,
                              total: threadParts.length + 1,
                            })}
                          >
                            {t("thread.position", {
                              part: position,
                              total: threadParts.length + 1,
                            })}
                          </span>
                          <div className="ms-auto flex flex-wrap items-center gap-1">
                            <Button
                              type="button"
                              variant="ghost"
                              size="icon"
                              className="size-10 md:size-8"
                              aria-label={t("thread.moveUp", {
                                part: position,
                              })}
                              disabled={isBusy || index === 0}
                              onClick={() => moveThreadPart(index, -1)}
                            >
                              <ArrowUp className="size-4" />
                            </Button>
                            <Button
                              type="button"
                              variant="ghost"
                              size="icon"
                              className="size-10 md:size-8"
                              aria-label={t("thread.moveDown", {
                                part: position,
                              })}
                              disabled={
                                isBusy || index === threadParts.length - 1
                              }
                              onClick={() => moveThreadPart(index, 1)}
                            >
                              <ArrowDown className="size-4" />
                            </Button>
                            <Button
                              type="button"
                              variant="ghost"
                              size="sm"
                              className="min-h-10 md:min-h-8"
                              disabled={isBusy}
                              onClick={() =>
                                setThreadParts((parts) =>
                                  parts.filter(
                                    (candidate) => candidate.id !== part.id,
                                  ),
                                )
                              }
                            >
                              {t("thread.remove", { part: position })}
                            </Button>
                          </div>
                        </div>
                        <Textarea
                          id={fieldId}
                          aria-label={t("thread.text", { part: position })}
                          value={part.text}
                          disabled={isBusy}
                          aria-invalid={
                            metrics.overLimit || issue !== null || undefined
                          }
                          aria-describedby={
                            metrics.overLimit
                              ? `${errorId}-count ${errorId}`
                              : issue
                                ? `${errorId}-count ${emptyId}`
                                : `${errorId}-count`
                          }
                          onChange={(event) =>
                            setThreadParts((parts) =>
                              parts.map((candidate) =>
                                candidate.id === part.id
                                  ? { ...candidate, text: event.target.value }
                                  : candidate,
                              ),
                            )
                          }
                        />
                        {issue ? (
                          <p id={emptyId} className="text-destructive text-xs">
                            {partIssueText(issue, position)}
                          </p>
                        ) : null}
                        {renderMediaControls(
                          part.media,
                          part.id,
                          renderCounter(
                            part.text,
                            "x",
                            threadSubscriptionType,
                            position,
                            errorId,
                          ),
                        )}
                      </section>
                    );
                  })}
                  {canAddThread || isThread ? (
                    <div className="space-y-2">
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        disabled={
                          isBusy ||
                          !canAddThread ||
                          threadParts.length + 1 >= MAX_THREAD_PARTS
                        }
                        aria-describedby={
                          threadParts.length + 1 >= MAX_THREAD_PARTS
                            ? threadLimitId
                            : undefined
                        }
                        onClick={() =>
                          setThreadParts((parts) => [
                            ...parts,
                            { id: crypto.randomUUID(), text: "", media: [] },
                          ])
                        }
                      >
                        <Plus className="size-4" />
                        {t("thread.add")}
                      </Button>
                      {threadParts.length + 1 >= MAX_THREAD_PARTS ? (
                        <p
                          id={threadLimitId}
                          className="text-muted-foreground text-xs"
                        >
                          {t("thread.limit", { max: MAX_THREAD_PARTS })}
                        </p>
                      ) : null}
                    </div>
                  ) : null}
                  {threadAccountsInvalid ? (
                    <p className="text-destructive text-sm" role="alert">
                      {t("thread.onlyX")}
                    </p>
                  ) : null}
                  {canAddThread ||
                  quotedPostId ||
                  post?.needsAttentionReason ? (
                    <div className="space-y-2">
                      <div className="flex flex-wrap items-center gap-2">
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          disabled={isBusy || !canAddThread}
                          ref={quoteButtonRef}
                          onClick={() => setQuotePickerOpen(true)}
                        >
                          {t(quotedPostId ? "quote.change" : "quote.choose")}
                        </Button>
                        {quotedPostId || post?.needsAttentionReason ? (
                          <Button
                            type="button"
                            variant="ghost"
                            size="sm"
                            disabled={isBusy}
                            onClick={() => {
                              setQuotedPostId(null);
                              setQuotedPost(null);
                            }}
                          >
                            {t("quote.remove")}
                          </Button>
                        ) : null}
                      </div>
                      {quoteAccountsInvalid ? (
                        <p className="text-destructive text-sm" role="alert">
                          {t("quote.onlyX")}
                        </p>
                      ) : null}
                    </div>
                  ) : null}
                  {showFirstComment ? (
                    <div className="space-y-2">
                      <label
                        className="text-sm font-medium"
                        htmlFor={firstCommentId}
                      >
                        {t("composer.firstComment")}
                      </label>
                      <textarea
                        id={firstCommentId}
                        aria-invalid={overFirstComment || undefined}
                        className="placeholder:text-muted-foreground focus-visible:ring-ring focus-visible:ring-offset-background field-sizing-content min-h-16 w-full resize-none rounded-md border-0 bg-transparent px-0 text-base leading-relaxed shadow-none outline-hidden focus-visible:ring-2 focus-visible:ring-offset-2"
                        data-testid="social-post-first-comment"
                        disabled={isBusy}
                        onChange={(event) =>
                          setFirstComment(event.target.value)
                        }
                        placeholder={t("composer.firstCommentPlaceholder")}
                        value={firstComment}
                      />
                      <p
                        aria-live="polite"
                        className={cn(
                          "text-end text-xs tabular-nums",
                          overFirstComment
                            ? "text-destructive"
                            : "text-muted-foreground",
                        )}
                        data-testid="social-post-first-comment-count"
                      >
                        {t("composer.characters", {
                          count: firstCommentLength,
                          limit: firstCommentLimit,
                        })}
                      </p>
                    </div>
                  ) : null}
                </div>
              )}

              {tikTok && (
                <fieldset className="space-y-3 border-t px-6 py-5 md:px-8">
                  <legend className="font-semibold">TikTok</legend>
                  {selectedConnections.length > 1 ? (
                    <p>{t("composer.ttSingle")}</p>
                  ) : creator.isError ? (
                    <p role="alert">{t("composer.ttError")}</p>
                  ) : !creator.data ? (
                    <p role="status">{t("composer.ttLoading")}</p>
                  ) : (
                    <>
                      <p>
                        {t("composer.ttCreator", {
                          name: creator.data.creator_nickname,
                        })}
                      </p>
                      {tikTokVideo && (
                        <video
                          key={tikTokVideo}
                          controls
                          playsInline
                          preload="metadata"
                          src={tikTokVideo}
                          className="max-h-44 rounded-md"
                          onLoadedMetadata={(event) =>
                            setVideoMetadata({
                              url: tikTokVideo,
                              duration: event.currentTarget.duration,
                            })
                          }
                        >
                          <track kind="captions" />
                        </video>
                      )}
                      <p>
                        {t("composer.ttDuration", {
                          seconds: creator.data.max_video_post_duration_sec,
                        })}
                      </p>
                      <label className="grid gap-1">
                        {t("composer.ttAudience")}
                        <select
                          className="rounded-md border bg-background p-2"
                          value={
                            audience?.connectionId === tikTok.id
                              ? audience.level
                              : ""
                          }
                          onChange={(event) => {
                            const level = event.target.value;
                            setAcceptMusic(false);
                            setAudience(
                              level === "SELF_ONLY" ||
                                level === "PUBLIC_TO_EVERYONE"
                                ? { connectionId: tikTok.id, level }
                                : null,
                            );
                          }}
                        >
                          <option value="">{t("composer.ttSelect")}</option>
                          {creator.data.privacy_level_options.includes(
                            "SELF_ONLY",
                          ) && (
                            <option value="SELF_ONLY">
                              {t("composer.ttOnlyMe")}
                            </option>
                          )}
                          {creator.data.privacy_level_options.includes(
                            "PUBLIC_TO_EVERYONE",
                          ) && (
                            <option value="PUBLIC_TO_EVERYONE">
                              {t("composer.ttEveryone")}
                            </option>
                          )}
                        </select>
                      </label>
                      <div className="grid gap-2">
                        <label>
                          <input
                            type="checkbox"
                            checked={
                              allowComment && !creator.data.comment_disabled
                            }
                            disabled={creator.data.comment_disabled}
                            onChange={(event) =>
                              setAllowComment(event.target.checked)
                            }
                          />{" "}
                          {t("composer.ttComment")}
                        </label>
                        <label>
                          <input
                            type="checkbox"
                            checked={allowDuet && !creator.data.duet_disabled}
                            disabled={creator.data.duet_disabled}
                            onChange={(event) =>
                              setAllowDuet(event.target.checked)
                            }
                          />{" "}
                          {t("composer.ttDuet")}
                        </label>
                        <label>
                          <input
                            type="checkbox"
                            checked={
                              allowStitch && !creator.data.stitch_disabled
                            }
                            disabled={creator.data.stitch_disabled}
                            onChange={(event) =>
                              setAllowStitch(event.target.checked)
                            }
                          />{" "}
                          {t("composer.ttStitch")}
                        </label>
                        <label>
                          <input
                            type="checkbox"
                            checked={disclose}
                            onChange={(event) => {
                              setDisclose(event.target.checked);
                              setOwnBrand(false);
                            }}
                          />{" "}
                          {t("composer.ttDisclosure")}
                        </label>
                        {disclose && (
                          <div className="grid gap-2">
                            <label>
                              <input
                                type="checkbox"
                                checked={ownBrand}
                                onChange={(event) =>
                                  setOwnBrand(event.target.checked)
                                }
                              />{" "}
                              {t("composer.ttBrand")}
                            </label>
                            <label>
                              <input type="checkbox" disabled />{" "}
                              {t("composer.ttPaid")}
                            </label>
                          </div>
                        )}
                        <label>
                          <input
                            type="checkbox"
                            checked={acceptMusic}
                            onChange={(event) =>
                              setAcceptMusic(event.target.checked)
                            }
                          />{" "}
                          {t.rich("composer.ttConsent", {
                            music: (chunks) => (
                              <a
                                className="underline"
                                href="https://www.tiktok.com/legal/page/global/music-usage-confirmation/en"
                                target="_blank"
                                rel="noreferrer"
                              >
                                {chunks}
                              </a>
                            ),
                          })}
                        </label>
                        <p>{t("composer.ttProcessing")}</p>
                      </div>
                    </>
                  )}
                </fieldset>
              )}
              <section
                aria-labelledby={scheduledAtId}
                className="order-3 space-y-3 border-t px-6 py-5 md:order-none md:px-8"
                data-testid="social-post-composer-when"
              >
                <div className="space-y-1">
                  <h3 id={scheduledAtId} className="text-sm font-semibold">
                    {t("composer.when")}
                  </h3>
                  {mode.kind === "edit" ? (
                    <p className="text-muted-foreground text-xs">
                      {t("composer.whenOptional")}
                    </p>
                  ) : null}
                </div>
                <SocialPostSchedulePicker
                  allowNow={canPostNow}
                  describedBy={
                    [
                      scheduledAtTooSoon ? scheduledAtErrorId : null,
                      scheduledBeforeQuote ? quoteScheduleErrorId : null,
                    ]
                      .filter(Boolean)
                      .join(" ") || undefined
                  }
                  disabled={isBusy}
                  earliest={new Date(earliestScheduledAt)}
                  invalid={scheduledAtTooSoon || scheduledBeforeQuote}
                  labelledBy={scheduledAtId}
                  onChange={setScheduledAt}
                  suggestedHours={suggestedTimes?.hours}
                  value={scheduledAt}
                />
                {quotePending ? (
                  <div className="space-y-1 text-sm">
                    <p className="text-muted-foreground">
                      {quoteTimeLabel
                        ? t("quote.publishesAfter", { time: quoteTimeLabel })
                        : t("quote.scheduleTargetFirst")}
                    </p>
                    {scheduledBeforeQuote ? (
                      <p
                        className="text-destructive"
                        id={quoteScheduleErrorId}
                        role="alert"
                      >
                        {quoteScheduleHint}
                      </p>
                    ) : null}
                  </div>
                ) : null}
                {scheduledAtTooSoon ? (
                  <p
                    className="text-destructive text-sm"
                    data-testid="social-post-scheduled-too-soon"
                    id={scheduledAtErrorId}
                  >
                    {t("composer.scheduledAtTooSoon")}
                  </p>
                ) : null}
                <div
                  className="text-muted-foreground space-y-0.5 text-xs"
                  data-testid="social-post-timezone"
                >
                  {/* A post goes out at one instant; the picker and this line
                  read it in the viewer's zone, and name that zone. */}
                  <p>
                    {scheduledAtValid && scheduledDate
                      ? t("composer.timezone.goesOut", {
                          date: formatter.dateTime(
                            scheduledDate,
                            "dateTimeWithYear",
                          ),
                          zone: formatTimezoneLabel(
                            viewerTimezone,
                            locale,
                            scheduledDate,
                          ),
                        })
                      : t("composer.timezone.yours", {
                          zone: formatTimezoneLabel(
                            viewerTimezone,
                            locale,
                            new Date(),
                          ),
                        })}
                  </p>
                  {post?.scheduledAt &&
                  post.timezone &&
                  post.timezone !== viewerTimezone ? (
                    <p>
                      {t("composer.timezone.postZone", {
                        date: formatter.dateTime(
                          post.scheduledAt,
                          "dateTimeWithYear",
                          { timeZone: post.timezone },
                        ),
                        zone: formatTimezoneLabel(
                          post.timezone,
                          locale,
                          post.scheduledAt,
                        ),
                      })}
                    </p>
                  ) : null}
                </div>
              </section>
            </form>

            {previewAccount || hasContent ? (
              <aside
                aria-label={t("preview.open")}
                className="bg-background-muted order-2 flex shrink-0 flex-col gap-3 border-t px-6 py-5 md:order-none md:app-scrollbar md:w-96 md:overflow-y-auto md:border-t-0 md:border-s md:px-6"
              >
                <p className="text-muted-foreground text-xs font-medium">
                  {t("preview.open")}
                </p>
                {selectedConnections.length > 1 ? (
                  <div
                    aria-label={t("preview.accounts")}
                    className="flex flex-wrap items-center gap-1"
                    data-testid="social-post-preview-accounts"
                    role="group"
                  >
                    {selectedConnections.map((connection) => {
                      const handle =
                        formatComposerHandle(connection.externalHandle) ||
                        t("composer.unknownHandle");
                      const active = previewConnection?.id === connection.id;
                      return (
                        <button
                          aria-label={t("preview.as", {
                            handle,
                            provider: socialPostProviderLabel(
                              connection.provider,
                            ),
                          })}
                          aria-pressed={active}
                          className={cn(
                            "focus-visible:ring-ring inline-flex h-11 shrink-0 items-center gap-2 rounded-full border ps-1 pe-3 text-sm font-medium outline-none transition-colors focus-visible:ring-2 md:h-8",
                            active
                              ? "border-foreground text-foreground"
                              : "text-muted-foreground hover:bg-accent hover:text-accent-foreground",
                          )}
                          key={connection.id}
                          onClick={() => setPreviewConnectionId(connection.id)}
                          type="button"
                        >
                          <AccountChipMark
                            avatarUrl={connection.avatarUrl}
                            provider={connection.provider}
                          />
                          <span className="max-w-32 truncate">{handle}</span>
                        </button>
                      );
                    })}
                  </div>
                ) : null}
                <SocialPostPreview
                  account={previewAccount}
                  className={cn(!hasContent && "opacity-60")}
                  media={media}
                  threadParts={threadParts}
                  quotedPost={quotedPost}
                  provider={previewProvider}
                  text={
                    hasContent
                      ? effectiveDisplayedText
                      : t("composer.previewEmpty")
                  }
                  timestamp={scheduledAtValid ? scheduledDate : null}
                />
              </aside>
            ) : null}
          </div>

          <div className="flex shrink-0 flex-col items-stretch gap-3 border-t px-6 py-3 sm:flex-row sm:items-center md:px-8">
            <div
              aria-live="polite"
              className="text-muted-foreground min-w-0 flex-1 text-sm"
            >
              {footerMessage}
              {queueAvailable && !hasQueueSlots ? (
                <p>
                  <Link
                    className="underline underline-offset-4"
                    href={`/social?projectId=${encodeURIComponent(projectId)}&tab=accounts`}
                    onNavigate={(event) => {
                      if (onConnectAccount) {
                        event.preventDefault();
                        onConnectAccount();
                      } else {
                        onOpenChange(false);
                      }
                    }}
                  >
                    {t("composer.queueEmptyHint")}
                  </Link>
                </p>
              ) : null}
            </div>
            <div className="flex flex-wrap items-center justify-end gap-2">
              {queueAvailable ? (
                <Button
                  type="button"
                  variant="outline"
                  disabled={!canQueue}
                  loading={pending === "queue"}
                  onClick={() => {
                    void handleQueue();
                  }}
                >
                  {t("composer.addToQueue")}
                </Button>
              ) : null}
              {!isScheduleOnly && primaryAction !== "save" ? (
                <>
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <span
                        className="inline-flex"
                        tabIndex={showSaveRequirementHint ? 0 : undefined}
                      >
                        {saveDraftButton}
                      </span>
                    </TooltipTrigger>
                    {showSaveRequirementHint ? (
                      <TooltipContent>
                        <p>{saveHint}</p>
                      </TooltipContent>
                    ) : null}
                  </Tooltip>
                  {showSaveRequirementHint ? (
                    <span className="sr-only" id={saveHintId}>
                      {saveHint}
                    </span>
                  ) : null}
                </>
              ) : null}
              {showRequirementHint ? (
                <>
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <span tabIndex={0} className="inline-flex">
                        {primaryButton}
                      </span>
                    </TooltipTrigger>
                    <TooltipContent>
                      {requirementHintLines.map((line) => (
                        <p key={line.key}>{line.text}</p>
                      ))}
                    </TooltipContent>
                  </Tooltip>
                  <span className="sr-only" id={publishHintId}>
                    {requirementHintLines.map((line) => line.text).join(" ")}
                  </span>
                </>
              ) : (
                primaryButton
              )}
            </div>
          </div>
        </div>
      </RoomFileDropZone>

      <input
        ref={fileInputRef}
        accept={
          mediaTargetRef.current ? socialPostComposerAccept(["x"]) : accept
        }
        className="hidden"
        multiple
        type="file"
        onChange={(event) => {
          const files = Array.from(event.target.files ?? []);
          event.target.value = "";
          void handleUploadFiles(files, mediaTargetRef.current);
        }}
      />
      <DriveFilePicker
        open={pickerOpen}
        onOpenChange={setPickerOpen}
        onSelect={handleSelectDriveFile}
      />
      {quotePickerOpen ? (
        <SocialPostQuotePicker
          projectId={projectId}
          excludePostId={post?.id}
          onOpenChange={setQuotePickerOpen}
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            quoteButtonRef.current?.focus();
          }}
          onSelect={(selected) => {
            setQuotedPostId(selected.id);
            setQuotedPost({
              id: selected.id,
              provider: "x",
              status: selected.status,
              scheduledAt: selected.scheduledAt,
              timezone: selected.timezone,
              publishedExternalId: selected.publishedExternalId,
              publishedUrl: selected.publishedUrl,
              account: selected.socialConnection,
              text: selected.text,
              media: selected.media.slice(0, 1),
            });
            setQuotePickerOpen(false);
          }}
        />
      ) : null}

      <AlertDialog open={discardOpen} onOpenChange={setDiscardOpen}>
        <AlertDialogContent data-task-form-portal="">
          <AlertDialogHeader>
            <AlertDialogTitle>{t("composer.discardTitle")}</AlertDialogTitle>
            <AlertDialogDescription>
              {t("composer.discardDescription")}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t("composer.keepEditing")}</AlertDialogCancel>
            <AlertDialogAction onClick={() => onOpenChange(false)}>
              {t("composer.discard")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </TaskFormModal>
  );
}
