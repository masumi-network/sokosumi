"use client";

import type { TaskEvent, TaskFile } from "@sokosumi/core-client";
import { Channel, TaskEventStatus, TaskStatus } from "@sokosumi/core-client";
import { extractHttpLinks, type SubscriptionPlanName } from "@sokosumi/utils";
import { ArrowDown, Link2 } from "lucide-react";
import Link from "next/link";
import { useTranslations } from "next-intl";
import {
  type ReactNode,
  useMemo,
  useRef,
  useState,
  useTransition,
} from "react";
import { toast } from "sonner";
import { CHAT_MESSAGE_LIST_ATTRIBUTE } from "@/app/chat/chat-message-list";
import { highlightListMessage } from "@/app/chat/utils/room-message-highlight";
import { convertAgentNamesToMentionOptions } from "@/app/tasks/utils/agent-names";
import {
  getEventActorInfo,
  resolveTaskEventActorKind,
  type TaskActivityActorInfo,
} from "@/app/tasks/utils/task-activity-actors";
import {
  buildTaskActivityFeedItems,
  getLatestTaskEventId,
  isLatestMatchingStatusEvent,
  mergeTaskActivityEvents,
  TASK_ACTIVITY_MESSAGE_LIST,
} from "@/app/tasks/utils/task-activity-feed";
import { commentFiles } from "@/app/tasks/utils/task-comment-files";
import { getTaskEventChargePresentation } from "@/app/tasks/utils/task-event-charge-presentation";
import { AssistantOrb } from "@/components/aurora-orb";
import { ExpandableMarkdown } from "@/components/expandable-markdown";
import { SourcesGrid } from "@/components/sources/sources-grid";
import { TimeAgo } from "@/components/time-ago";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { Button } from "@/components/ui/button";
import { Separator } from "@/components/ui/separator";
import { copyTextWithToast } from "@/hooks/effects/use-clipboard";
import { useTaskActivityJumpHighlight } from "@/hooks/effects/use-task-activity-jump-highlight";
import { useTaskActivityRowEnter } from "@/hooks/effects/use-task-activity-row-enter";
import {
  taskCommentHash,
  useTaskCommentHashJump,
} from "@/hooks/effects/use-task-comment-hash-jump";
import {
  createTaskComment,
  loadOlderTaskActivityEvents,
} from "@/lib/actions/task/action";
import {
  CHANNEL_APP_NAME_KEY_MAP,
  CHANNEL_ICON_MAP,
} from "@/lib/constants/channel-icons";
import { cn } from "@/lib/utils";
import { formatCreditsForDisplay } from "@/lib/utils/credits";
import {
  formatMentionsAsMarkdownLinks,
  parseMentions,
} from "@/lib/utils/mention-parser";
import { getInitials } from "@/lib/utils/text";
import { TaskActivityComposer } from "./task-activity-composer";
import { TaskResultAction } from "./task-result-action";
import { useTaskResultTableComponents } from "./task-result-table-action";
import {
  getTaskStatusDotColorClass,
  TaskStatusInline,
} from "./task-status-badge";
import { TaskTableEvent } from "./task-table-event";

interface TaskActivityProps {
  taskId: string;
  title: string;
  placeholder: string;
  submitLabel: string;
  actorCoworkerLabel: string;
  actorUserLabel: string;
  actorSokoBotLabel: string;
  actorSystemLabel: string;
  actionCommentedLabel: string;
  actionUpdatedStatusLabel: string;
  actionCreatedTaskLabel: string;
  /** Names the creation event when it has no actor (system, schedule). */
  taskOwnerId?: string | null;
  events: TaskEvent[];
  /** Total comment events on the Task (Core meta); drives grouping. */
  commentCount?: number;
  /** Newest comment event id from Core meta; Jump to latest target. */
  latestCommentId?: string | null;
  taskFiles: TaskFile[];
  agentNameById?: Map<string, string>;
  userById?: Record<string, TaskActivityActorInfo>;
  coworkerById?: Record<string, TaskActivityActorInfo>;
  sokoBotById?: Record<string, TaskActivityActorInfo>;
  currentUser?: ({ id: string } & TaskActivityActorInfo) | null;
  expandLabel?: string;
  collapseLabel?: string;
  /**
   * Viewer's subscription plan for out-of-credits billing CTAs.
   * `null` when the plan is unavailable (admin/read-only, membership miss) —
   * show status copy but no billing link for the viewer.
   */
  viewerPlan?: SubscriptionPlanName | null;
  canComment?: boolean;
  /** Workspace members the composer offers for `@`; mentions add them as Task participants. */
  mentionableUsers?: readonly MentionableUser[];
  /** Sits in the header beside Jump to latest: follow and participant controls. */
  headerAction?: ReactNode;
  /** The Task's name and project: tables in the activity offer Save as table to a reader who can comment. */
  tableSource?: {
    taskId: string;
    workspaceId: string;
    title: string;
    projectId: string | null;
  };
  /** Names the files a finished result downloads as. */
  taskName?: string;
  /** A result with its own page: the done comment links to it, where a plain result offers its export. */
  resultLink?: { href: string; label: string };
}

export interface MentionableUser {
  id: string;
  name: string;
}

const NO_MENTIONABLE_USERS: readonly MentionableUser[] = [];
const NO_AGENT_LINKS = new Map<string, string>();

function isNewOptimisticEventId(id: string): boolean {
  return id.startsWith("optimistic:");
}

function AnimatedNewRow({ children }: { children: ReactNode }) {
  const isEntered = useTaskActivityRowEnter();

  return (
    <div
      className={[
        "overflow-hidden",
        "transition-[max-height,opacity,transform]",
        "duration-300",
        "ease-out",
        "motion-reduce:transition-none",
        isEntered
          ? "max-h-[600px] translate-y-0 opacity-100"
          : "max-h-0 -translate-y-2 opacity-0",
      ].join(" ")}
    >
      {children}
    </div>
  );
}

export function TaskActivitySection(props: TaskActivityProps) {
  return <TaskActivityContent key={props.taskId} {...props} />;
}

function TaskActivityContent({
  taskId,
  title,
  placeholder,
  submitLabel,
  actorCoworkerLabel,
  actorUserLabel,
  actorSokoBotLabel,
  actorSystemLabel,
  actionCommentedLabel,
  actionUpdatedStatusLabel,
  actionCreatedTaskLabel,
  taskOwnerId,
  events,
  commentCount: commentCountProp,
  latestCommentId: latestCommentIdProp,
  taskFiles,
  agentNameById,
  userById,
  coworkerById,
  sokoBotById,
  currentUser,
  expandLabel = "Expand",
  collapseLabel = "Show less",
  viewerPlan = null,
  canComment = true,
  mentionableUsers = NO_MENTIONABLE_USERS,
  headerAction,
  tableSource,
  taskName = "result",
  resultLink,
}: TaskActivityProps) {
  const t = useTranslations("App.Tasks.Detail");
  const markdownComponents = useTaskResultTableComponents(
    canComment ? (tableSource ?? null) : null,
  );
  const tStatus = useTranslations("App.Tasks.Filters.statusOptions");
  const resolvedAgentNameById = useMemo(
    () => agentNameById ?? new Map<string, string>(),
    [agentNameById],
  );
  const [isSending, startSending] = useTransition();
  const [, startExpandTransition] = useTransition();
  const [localEvents, setLocalEvents] = useState<TaskEvent[]>(events);
  const [commentsExpanded, setCommentsExpanded] = useState(false);
  // Match chat and Core `excludeUserId`: @ of yourself does not enroll the writer.
  const viewerId = currentUser?.id;
  const mentionOptions = useMemo(() => {
    const humans =
      viewerId == null
        ? mentionableUsers
        : mentionableUsers.filter((user) => user.id !== viewerId);
    return {
      ...convertAgentNamesToMentionOptions(resolvedAgentNameById),
      ...Object.fromEntries(
        humans.map((user) => [user.id, { value: user.name }]),
      ),
    };
  }, [resolvedAgentNameById, mentionableUsers, viewerId]);
  const mentionUserNameById = useMemo(() => {
    const names = new Map<string, string>();
    for (const [id, actor] of Object.entries(userById ?? {})) {
      names.set(id, actor.name);
    }
    for (const user of mentionableUsers) {
      if (viewerId != null && user.id === viewerId) continue;
      names.set(user.id, user.name);
    }
    return names;
  }, [userById, mentionableUsers, viewerId]);
  // A downloaded file has no Sokosumi origin, so its mentions are plain names, not app links.
  const exportNameById = useMemo(
    () => new Map([...resolvedAgentNameById, ...mentionUserNameById]),
    [resolvedAgentNameById, mentionUserNameById],
  );

  const [syncedEvents, setSyncedEvents] = useState(events);
  if (syncedEvents !== events) {
    setSyncedEvents(events);
    // Same task: merge so expanded older pages survive truncated refresh.
    // Drop optimistic rows — the refreshed prop carries the persisted event.
    // Switching taskId remounts this subtree via key, so state resets cleanly.
    setLocalEvents((prev) =>
      mergeTaskActivityEvents(
        prev.filter((event) => !event.id.startsWith("optimistic:")),
        events,
      ),
    );
  }

  const localCommentCount = localEvents.filter(
    (event) => event.comment != null,
  ).length;
  // Prefer live local count when it outruns Core meta (optimistic append).
  const commentCount = Math.max(commentCountProp ?? 0, localCommentCount);
  const latestLocalCommentId =
    [...localEvents]
      .filter((event) => event.comment != null)
      .sort(
        (a, b) =>
          new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime() ||
          b.id.localeCompare(a.id),
      )[0]?.id ?? null;
  const latestCommentId = latestLocalCommentId ?? latestCommentIdProp ?? null;
  const latestEventId = getLatestTaskEventId(localEvents);
  const feedItems = useMemo(
    () =>
      buildTaskActivityFeedItems(localEvents, {
        commentCount,
        commentsExpanded,
      }),
    [localEvents, commentCount, commentsExpanded],
  );
  const showJumpToRecent = latestCommentId != null;
  const oldestLoadedCommentId =
    localEvents.find((event) => event.comment != null)?.id ??
    localEvents[0]?.id ??
    null;

  // Marks the comment and moves focus to it, so keyboard and screen-reader
  // readers land where the eye does. The focus ring follows how the reader
  // got here: a link reached by keyboard shows it, a click or fresh load does
  // not (the landing mark already shows where they are).
  function landOnComment(eventId: string): boolean {
    if (!highlightListMessage(TASK_ACTIVITY_MESSAGE_LIST, eventId)) {
      return false;
    }
    const cameByKeyboard =
      document.activeElement instanceof HTMLElement &&
      document.activeElement !== document.body &&
      document.activeElement.matches(":focus-visible");
    document
      .querySelector<HTMLElement>(
        `[${CHAT_MESSAGE_LIST_ATTRIBUTE}="${TASK_ACTIVITY_MESSAGE_LIST}"] [data-message-id="${CSS.escape(eventId)}"]`,
      )
      ?.focus({ preventScroll: true, focusVisible: cameByKeyboard });
    return true;
  }

  const setPendingJumpId = useTaskActivityJumpHighlight(
    localEvents,
    commentsExpanded,
    feedItems,
    landOnComment,
  );
  const jumpSeqRef = useRef(0);

  // Lands on a comment, unfolding or loading older ones when it is not shown.
  // The latest jump wins: an older lookup that resolves later keeps its events
  // but no longer moves the reader. An id the Task does not hold changes nothing.
  function jumpToComment(eventId: string) {
    const seq = ++jumpSeqRef.current;
    setPendingJumpId(null);
    if (landOnComment(eventId)) {
      return;
    }
    if (localEvents.some((event) => event.id === eventId)) {
      setCommentsExpanded(true);
      setPendingJumpId(eventId);
      return;
    }
    if (oldestLoadedCommentId == null || commentCount <= localCommentCount) {
      return;
    }
    startExpandTransition(() => {
      void (async () => {
        const result = await loadOlderTaskActivityEvents({
          taskId,
          untilEventId: oldestLoadedCommentId,
        });
        if (!result.ok) {
          return;
        }
        setLocalEvents((prev) => mergeTaskActivityEvents(prev, result.value));
        if (
          seq !== jumpSeqRef.current ||
          !result.value.some((event) => event.id === eventId)
        ) {
          return;
        }
        setCommentsExpanded(true);
        setPendingJumpId(eventId);
      })();
    });
  }

  useTaskCommentHashJump(jumpToComment);

  function copyCommentLink(eventId: string) {
    const { origin, pathname } = window.location;
    void copyTextWithToast(`${origin}${pathname}${taskCommentHash(eventId)}`, {
      copySuccessMessage: t("commentLinkCopied"),
      copyErrorMessage: t("commentLinkCopyError"),
    });
  }

  function handleExpandOlderComments() {
    if (commentsExpanded) {
      return;
    }
    const needsOlderPages =
      oldestLoadedCommentId != null && commentCount > localCommentCount;

    if (!needsOlderPages) {
      setCommentsExpanded(true);
      return;
    }

    startExpandTransition(() => {
      void (async () => {
        const result = await loadOlderTaskActivityEvents({
          taskId,
          untilEventId: oldestLoadedCommentId,
        });
        if (!result.ok) {
          return;
        }
        setLocalEvents((prev) => mergeTaskActivityEvents(prev, result.value));
        setCommentsExpanded(true);
      })();
    });
  }

  function handleSend(comment: string): Promise<boolean> {
    const optimisticEvent: TaskEvent = {
      id: `optimistic:${Date.now()}`,
      createdAt: new Date(),
      updatedAt: new Date(),
      taskId,
      status: null,
      comment,
      authenticationUrl: null,
      channel: Channel.SOKOSUMI,
      origin: Channel.SOKOSUMI,
      actor: currentUser
        ? {
            type: "user",
            id: currentUser.id,
            user: {
              id: currentUser.id,
              name: currentUser.name,
              image: currentUser.image,
            },
          }
        : null,
      userId: currentUser?.id ?? null,
      user: currentUser
        ? {
            id: currentUser.id,
            name: currentUser.name,
            image: currentUser.image,
          }
        : null,
      coworkerId: null,
      transactionId: null,
      credits: null,
    };

    const memberIds = new Set(
      mentionableUsers
        .filter((user) => viewerId == null || user.id !== viewerId)
        .map((user) => user.id),
    );
    const mentionedUserIds = [
      ...new Set(
        parseMentions(comment)
          .map((mention) => mention.id)
          .filter((id) => memberIds.has(id)),
      ),
    ];

    setLocalEvents((prev) => [...prev, optimisticEvent]);

    return new Promise((resolve) => {
      startSending(async () => {
        try {
          await createTaskComment({ taskId, comment, mentionedUserIds });
          resolve(true);
        } catch {
          setLocalEvents((prev) =>
            prev.filter((entry) => entry.id !== optimisticEvent.id),
          );
          toast.error(t("commentSendError"));
          resolve(false);
        }
      });
    });
  }

  return (
    <section className="space-y-4">
      <div className="flex items-center justify-between gap-3">
        <h2 className="text-muted-foreground text-xs font-medium">{title}</h2>
        <div className="flex items-center gap-1">
          {showJumpToRecent ? (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="text-muted-foreground h-7 gap-1 px-2 text-xs"
              onClick={() => {
                if (latestCommentId) jumpToComment(latestCommentId);
              }}
            >
              <ArrowDown className="size-3.5" aria-hidden />
              {t("jumpToRecent")}
            </Button>
          ) : null}
          {headerAction}
        </div>
      </div>

      {feedItems.length > 0 ? (
        <div
          className="space-y-3"
          {...{ [CHAT_MESSAGE_LIST_ATTRIBUTE]: TASK_ACTIVITY_MESSAGE_LIST }}
        >
          {feedItems.map((item) => {
            if (item.type === "comment-group") {
              return (
                <div key="comment-group" className="flex justify-center py-1">
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    className="text-muted-foreground"
                    onClick={handleExpandOlderComments}
                  >
                    {t("showOlderComments", { count: item.hiddenCount })}
                  </Button>
                </div>
              );
            }

            const event = item.event;
            const actorKind = resolveTaskEventActorKind(event);
            const actorLabel =
              actorKind === "coworker"
                ? actorCoworkerLabel
                : actorKind === "user"
                  ? actorUserLabel
                  : actorKind === "sokoBot"
                    ? actorSokoBotLabel
                    : actorSystemLabel;
            const actorInfo = getEventActorInfo(
              event,
              userById,
              coworkerById,
              sokoBotById,
              taskOwnerId,
            );
            const actorName =
              actorInfo?.ownerName != null
                ? t("actorSokoBotWithOwner", {
                    assistant: actorInfo.name,
                    owner: actorInfo.ownerName,
                  })
                : (actorInfo?.name ?? actorLabel);
            const actorImage = actorInfo?.image ?? null;
            // Only when the bot has no Soko Bot avatar of its own: a claimed image is
            // its face in chat and the sidebar, and an orb here made the same
            // assistant look like two different ones.
            const showAssistantOrb =
              actorKind === "sokoBot" && !actorInfo?.image;
            const ChannelIcon = CHANNEL_ICON_MAP[event.channel];
            const channelAppName = t(
              `channelApp.${CHANNEL_APP_NAME_KEY_MAP[event.channel]}`,
            );
            const originFromLabel = t("originFromApp", {
              appName: channelAppName,
            });
            // "from Unknown" tells the reader nothing, so name no origin.
            const origin =
              event.channel === Channel.UNKNOWN ? null : (
                <span className="whitespace-nowrap">
                  {originFromLabel}
                  <ChannelIcon
                    className="text-muted-foreground ml-1 inline size-3.5 align-text-bottom"
                    role="img"
                    aria-label={originFromLabel}
                    data-testid={`origin-icon-${event.id}`}
                  />
                </span>
              );
            const isNewOptimisticEvent = isNewOptimisticEventId(event.id);
            const chargePresentation = getTaskEventChargePresentation(event);
            const formattedComment = chargePresentation.hasComment
              ? formatMentionsAsMarkdownLinks(
                  event.comment ?? "",
                  resolvedAgentNameById,
                  mentionUserNameById,
                )
              : null;
            const sourceFiles = commentFiles(formattedComment, taskFiles);
            const sourceLinks = formattedComment
              ? extractHttpLinks(formattedComment).map((url, linkIndex) => ({
                  id: `${event.id}-link-${linkIndex}`,
                  url,
                }))
              : [];
            const hasCommentSources =
              sourceFiles.length > 0 || sourceLinks.length > 0;
            const chargedLabel = chargePresentation.hasCharge
              ? t(
                  chargePresentation.isAttemptedCharge
                    ? "actionTriedChargedCredits"
                    : "actionChargedCredits",
                  {
                    credits: formatCreditsForDisplay(event.credits ?? 0),
                  },
                )
              : null;
            const action =
              chargePresentation.actionKind === "createdTask"
                ? actionCreatedTaskLabel
                : chargePresentation.actionKind === "commented"
                  ? actionCommentedLabel
                  : chargePresentation.actionKind === "charged"
                    ? (chargedLabel ?? actionUpdatedStatusLabel)
                    : actionUpdatedStatusLabel;
            const shouldShowSecondaryChargeLine =
              chargePresentation.shouldShowSecondaryChargeLine;
            const shouldShowAuthenticateButton =
              isLatestMatchingStatusEvent(
                event,
                latestEventId,
                TaskStatus.AUTHENTICATION_REQUIRED,
              ) && Boolean(event.authenticationUrl);
            const isOutOfCreditsEvent = isLatestMatchingStatusEvent(
              event,
              latestEventId,
              TaskStatus.OUT_OF_CREDITS,
            );
            // Only link to billing when we know the viewer's plan. Unknown
            // (admin / outside workspace) must not pretend the viewer is free.
            const shouldShowBillingButton =
              isOutOfCreditsEvent && viewerPlan != null;
            const isFreePlan = viewerPlan === "free";
            const billingCtaLabel = isFreePlan
              ? t("billingCta.upgradePlan")
              : t("billingCta.addCredits");
            const billingCtaHref = isFreePlan
              ? "/billing?tab=subscription"
              : "/billing?tab=credits";
            const billingPlaceholderLabel =
              viewerPlan == null
                ? t("billingCta.statusUnavailable")
                : t("billingCta.placeholder");
            const isCommentEvent = Boolean(formattedComment);
            const isAuthEvent = shouldShowAuthenticateButton;
            const isBillingEvent = isOutOfCreditsEvent;
            const shouldShowBillingPlaceholder =
              isBillingEvent && !formattedComment;
            const isCardEvent = isCommentEvent || isAuthEvent || isBillingEvent;
            const shouldHighlightDoneBorder =
              event.status === TaskStatus.COMPLETED && isCommentEvent;
            // CREATED is the creation event, not a status the Task can be in.
            const taskStatus =
              event.status === TaskEventStatus.CREATED ? null : event.status;
            const isStatusOnlyEvent = !isCardEvent && Boolean(taskStatus);

            const row = (
              <div
                key={event.id}
                data-message-id={event.id}
                // A comment link moves focus here. The ring shows only for
                // keyboard focus and stays after the landing mark fades.
                tabIndex={-1}
                className={cn(
                  // relative + isolate: the landing rail and wash draw inside
                  // this row, not along the page's scroller.
                  "focus-visible:ring-ring focus-visible:ring-offset-background relative isolate rounded-lg pr-3 pl-3 outline-none focus-visible:ring-2 focus-visible:ring-offset-2",
                  isCardEvent && "bg-card-background border-border border",
                )}
              >
                <div
                  className={cn(
                    "flex items-center gap-4",
                    isCardEvent && "py-3",
                  )}
                >
                  {isStatusOnlyEvent && taskStatus ? (
                    <div className="flex size-6 shrink-0 items-center justify-center">
                      <span
                        data-testid={`status-dot-${event.id}`}
                        className={cn(
                          "size-1.5 shrink-0 rounded-full",
                          getTaskStatusDotColorClass(taskStatus),
                        )}
                        aria-hidden
                      />
                    </div>
                  ) : showAssistantOrb ? (
                    <AssistantOrb
                      seed={actorInfo?.avatarSeed ?? null}
                      // Resting eyes so the assistant's comment avatar reads
                      // as a face, not a blank disc.
                      expression="idle"
                      animate={false}
                      size={24}
                      className="size-6 shrink-0 self-start"
                      alt={actorName}
                    />
                  ) : (
                    <Avatar className="size-6 shrink-0 self-start">
                      {actorImage ? (
                        <AvatarImage src={actorImage} alt={actorName} />
                      ) : null}
                      <AvatarFallback className="bg-muted text-2xs">
                        {getInitials(actorName)}
                      </AvatarFallback>
                    </Avatar>
                  )}
                  <div className="flex min-w-0 flex-1 flex-col gap-1.5">
                    <div className="flex flex-row items-baseline justify-between gap-2 max-sm:flex-wrap max-sm:gap-y-0.5">
                      <div className="flex flex-wrap items-baseline gap-1.5 text-sm max-sm:contents">
                        <span className="max-sm:order-1 text-sm font-medium">
                          {actorName}
                        </span>
                        <span className="max-sm:order-3 max-sm:basis-full sm:contents">
                          <span className="text-muted-foreground text-xs">
                            <span>{action}</span> {taskStatus ? null : origin}
                          </span>
                          {taskStatus ? (
                            <>
                              {" "}
                              <TaskStatusInline
                                status={taskStatus}
                                label={tStatus(taskStatus)}
                              />{" "}
                              <span className="text-muted-foreground text-xs">
                                {origin}
                              </span>
                            </>
                          ) : null}
                        </span>
                      </div>
                      <div className="flex items-center gap-1 max-sm:order-2">
                        <TimeAgo
                          date={event.createdAt}
                          className="text-muted-foreground text-xs whitespace-nowrap"
                        />
                        {formattedComment && !isNewOptimisticEvent ? (
                          <Button
                            type="button"
                            variant="ghost"
                            size="icon"
                            className="text-muted-foreground hit-area size-6"
                            aria-label={t("copyCommentLink")}
                            title={t("copyCommentLink")}
                            onClick={() => copyCommentLink(event.id)}
                          >
                            <Link2 className="size-3.5" aria-hidden />
                          </Button>
                        ) : null}
                      </div>
                    </div>
                    {formattedComment ? (
                      <TaskTableEvent
                        value={isNewOptimisticEvent ? null : event.id}
                      >
                        <ExpandableMarkdown
                          content={formattedComment}
                          className="prose-sm text-foreground text-sm"
                          expandLabel={expandLabel}
                          collapseLabel={collapseLabel}
                          fadeClassName="to-transparent"
                          defaultOpen={shouldHighlightDoneBorder}
                          components={markdownComponents}
                        />
                      </TaskTableEvent>
                    ) : null}
                    {shouldHighlightDoneBorder && formattedComment ? (
                      <TaskResultAction
                        link={resultLink}
                        markdown={formatMentionsAsMarkdownLinks(
                          event.comment ?? "",
                          NO_AGENT_LINKS,
                          exportNameById,
                        )}
                        fileName={taskName}
                      />
                    ) : null}
                    {shouldShowBillingPlaceholder ? (
                      <p className="text-foreground text-sm">
                        {billingPlaceholderLabel}
                      </p>
                    ) : null}
                    {hasCommentSources ? (
                      <div className="space-y-1.5">
                        <Separator className="my-3" />
                        {sourceFiles.length > 0 ? (
                          <SourcesGrid
                            title={t("sourcesFiles")}
                            blobs={sourceFiles}
                            className="mt-0"
                          />
                        ) : null}
                        {sourceLinks.length > 0 ? (
                          <SourcesGrid
                            title={t("sourcesLinks")}
                            links={sourceLinks}
                            className="mt-0"
                          />
                        ) : null}
                      </div>
                    ) : null}
                    {shouldShowAuthenticateButton ? (
                      <div className="flex items-center justify-end gap-2">
                        <Button asChild size="sm" variant="default">
                          <a
                            href={event.authenticationUrl ?? undefined}
                            target="_blank"
                            rel="noopener noreferrer"
                          >
                            {t("authenticate")}
                          </a>
                        </Button>
                      </div>
                    ) : null}
                    {shouldShowBillingButton ? (
                      <div className="flex items-center justify-end gap-2">
                        <Button asChild size="sm" variant="default">
                          <Link href={billingCtaHref}>{billingCtaLabel}</Link>
                        </Button>
                      </div>
                    ) : null}
                    {shouldShowSecondaryChargeLine ? (
                      <div className="text-muted-foreground text-xs">
                        {chargedLabel}
                      </div>
                    ) : null}
                  </div>
                </div>
              </div>
            );

            return isNewOptimisticEvent ? (
              <AnimatedNewRow key={event.id}>{row}</AnimatedNewRow>
            ) : (
              row
            );
          })}
        </div>
      ) : null}

      {canComment ? (
        <TaskActivityComposer
          taskId={taskId}
          placeholder={placeholder}
          submitLabel={submitLabel}
          mentions={mentionOptions}
          sendDisabled={!currentUser?.id}
          isSending={isSending}
          onSend={handleSend}
        />
      ) : null}
    </section>
  );
}
