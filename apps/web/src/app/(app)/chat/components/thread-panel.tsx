"use client";

import type {
  ChatRoomCoworkerParticipant,
  ChatRoomMessage,
  ChatRoomSokoBotParticipant,
  ChatRoomUserParticipant,
} from "@sokosumi/core-client";
import type { ChannelLinkTarget } from "@sokosumi/utils";
import { ChevronLeft, Loader2, X } from "lucide-react";
import { useTranslations } from "next-intl";
import { type RefObject, useMemo, useRef, useState } from "react";
import { CHAT_MESSAGE_LIST_THREAD } from "@/app/chat/chat-message-list";
import {
  CHAT_MESSAGE_LIST_CONTENT_CLASS,
  CHAT_MESSAGE_LIST_SCROLLER_CLASS,
} from "@/app/chat/chat-message-list-scroller";
import {
  TranscriptBoundaryRow,
  type TranscriptBoundaryStatus,
} from "@/app/chat/components/transcript-boundary-row";
import {
  TranscriptViewport,
  type TranscriptViewportHandle,
} from "@/app/chat/components/transcript-viewport";
import { isCurrentUserMentionerOfFailedShell } from "@/app/chat/utils/coworker-thought";
import { isRoomStatusMessage } from "@/app/chat/utils/room-status-message";
import type { RoomTranscriptRenderRow } from "@/app/chat/utils/room-transcript-ranges";
import type { ComposerChannelOption } from "@/components/chat/composer-suggestions";
import { Button } from "@/components/ui/button";
import type { MentionRecordEntry } from "@/components/ui/mention-textarea-utils";
import { useQuietHoverWhileScrolling } from "@/hooks/effects/use-quiet-hover-while-scrolling";
import { cn } from "@/lib/utils";
import type { DriveWorkspaceStore } from "@/lib/utils/drive-file-list.client";
import type { ChatRoomMessageLink } from "@/lib/utils/notification-href";
import { RoomFileDropZone } from "./room-file-drop-zone";
import {
  type ChatParticipantHoverProfile,
  isMessageContinuation,
  type PendingRoomQuote,
  type RoomMentionParticipant,
} from "./room-helpers";
import { ChatMessageRow } from "./room-message-row";
import {
  RoomSessionComposer,
  type RoomSessionComposerHandle,
  type RoomSessionSendRequest,
  type RoomSessionSendResult,
} from "./room-session-composer";
import { RoomStatusRow } from "./room-status-row";
import { ThreadMuteButton } from "./thread-mute-button";
import { ThreadSaveDocumentButton } from "./thread-save-document-button";

function buildThreadTranscriptRows(
  parentMessage: ChatRoomMessage,
  replies: readonly ChatRoomMessage[],
  olderNextCursor: string | null,
): RoomTranscriptRenderRow[] {
  const rows: RoomTranscriptRenderRow[] = [
    {
      kind: "message",
      message: parentMessage,
      previousMessage: undefined,
      dayPreviousMessage: undefined,
    },
  ];
  if (olderNextCursor) {
    rows.push({
      kind: "boundary",
      cursorMessageId: olderNextCursor,
      isGap: false,
    });
  }
  let previousReply: ChatRoomMessage | undefined;
  for (const reply of replies) {
    rows.push({
      kind: "message",
      message: reply,
      previousMessage: previousReply,
      dayPreviousMessage: previousReply,
    });
    previousReply = reply;
  }
  return rows;
}

export function ThreadPanel({
  parentMessage,
  replies,
  isLoading,
  olderNextCursor,
  olderLoadStatus = "idle",
  onLoadOlder,
  coworkersById,
  coworkersBySlug,
  sokoBotsById,
  sokoBotsBySlug,
  usersById,
  usersBySlug,
  mentionRecords,
  channelOptions = [],
  channelLinks = [],
  draftKey,
  onBeforeSendReply,
  onSendReply,
  isSendingReply,
  onBack,
  onClose,
  onToggleReaction,
  onQuote,
  currentUserId,
  canOpenHumanDirect = false,
  onOpenDirectMessage,
  openingDirectParticipantKey = null,
  onStartEdit,
  onSaveTranscript,
  onDelete,
  onRemoveUnfurl,
  onRetryOutbound,
  onRetryMention,
  onRemoveOutbound,
  onJumpToQuotedMessage,
  onSendToSelf,
  onReplyPrivately,
  canReplyPrivately,
  isSelfDirect = false,
  outboundSentTickIds,
  editSession = null,
  onEditDraftChange,
  onCancelEdit,
  onSaveEdit,
  isSavingEdit = false,
  savingMessageIds,
  pendingQuote = null,
  onClearPendingQuote,
  onSetPendingQuote,
  onResolveMessageLink,
  requireBody,
  allowSkills = true,
  showMentionShortcut = true,
  allowAttachments = true,
  roomId,
  saveDocumentStore = null,
  onMuteChanged,
  holdOffBottom = false,
  composerDisabledMessage,
  viewportRef: viewportRefFromParent,
}: {
  parentMessage: ChatRoomMessage;
  replies: ChatRoomMessage[];
  isLoading: boolean;
  olderNextCursor: string | null;
  olderLoadStatus?: TranscriptBoundaryStatus;
  onLoadOlder: () => void;
  coworkersById: Map<string, ChatRoomCoworkerParticipant>;
  coworkersBySlug: Map<string, ChatRoomCoworkerParticipant>;
  sokoBotsById?: Map<string, ChatRoomSokoBotParticipant>;
  sokoBotsBySlug?: Map<string, ChatRoomSokoBotParticipant>;
  usersById?: Map<string, Pick<ChatRoomUserParticipant, "id" | "name">>;
  usersBySlug?: Map<string, Pick<ChatRoomUserParticipant, "id" | "name">>;
  mentionRecords: Record<string, MentionRecordEntry<RoomMentionParticipant>>;
  channelOptions?: readonly ComposerChannelOption[];
  channelLinks?: readonly ChannelLinkTarget[];
  draftKey: string;
  onBeforeSendReply?: (clientMessageId: string) => boolean;
  onSendReply: (
    request: RoomSessionSendRequest,
  ) => Promise<RoomSessionSendResult>;
  isSendingReply: boolean;
  onBack?: () => void;
  onClose: () => void;
  /** Absent where the reader cannot react (a read-only Direct). */
  onToggleReaction?: (message: ChatRoomMessage, emoji: string) => void;
  onQuote?: (message: ChatRoomMessage) => void;
  currentUserId?: string;
  canOpenHumanDirect?: boolean;
  onOpenDirectMessage?: (profile: ChatParticipantHoverProfile) => void;
  openingDirectParticipantKey?: string | null;
  onStartEdit?: (message: ChatRoomMessage) => void;
  onSaveTranscript?: (message: ChatRoomMessage, transcript: string) => boolean;
  onDelete?: (message: ChatRoomMessage) => void;
  onRemoveUnfurl?: (message: ChatRoomMessage, url: string) => void;
  onRetryOutbound?: (message: ChatRoomMessage) => void;
  onRetryMention?: (message: ChatRoomMessage) => void;
  onRemoveOutbound?: (message: ChatRoomMessage) => void;
  onJumpToQuotedMessage?: (messageId: string) => void;
  onSendToSelf?: (message: ChatRoomMessage) => void;
  onReplyPrivately?: (message: ChatRoomMessage) => void;
  /** Whether a message's author can still be quoted in a Direct. */
  canReplyPrivately?: (message: ChatRoomMessage) => boolean;
  isSelfDirect?: boolean;
  outboundSentTickIds?: ReadonlySet<string>;
  editSession?: { messageId: string; draft: string } | null;
  onEditDraftChange?: (value: string) => void;
  onCancelEdit?: () => void;
  onSaveEdit?: (content?: string) => void;
  isSavingEdit?: boolean;
  /** Messages whose change Core has not answered yet. */
  savingMessageIds?: ReadonlySet<string>;
  pendingQuote?: PendingRoomQuote | null;
  onClearPendingQuote?: () => void;
  onSetPendingQuote?: (quote: PendingRoomQuote) => void;
  onResolveMessageLink?: (
    link: ChatRoomMessageLink,
  ) => Promise<PendingRoomQuote | null>;
  requireBody?: boolean;
  allowSkills?: boolean;
  showMentionShortcut?: boolean;
  allowAttachments?: boolean;
  roomId: string;
  /** Where Save as document writes; null hides it (`threadDocumentStore`). */
  saveDocumentStore?: DriveWorkspaceStore | null;
  /** Runs after the reader mutes or unmutes this thread. */
  onMuteChanged?: () => void;
  holdOffBottom?: boolean;
  composerDisabledMessage?: string;
  viewportRef?: RefObject<TranscriptViewportHandle | null>;
}) {
  const t = useTranslations("App.Channels");
  const threadComposerRef = useRef<RoomSessionComposerHandle | null>(null);
  const localViewportRef = useRef<TranscriptViewportHandle | null>(null);
  const viewportRef = viewportRefFromParent ?? localViewportRef;
  const [scroller, setScroller] = useState<HTMLDivElement | null>(null);
  useQuietHoverWhileScrolling(scroller);
  const transcriptRows = useMemo(
    () =>
      // Replies show while the list loads: a reply sent in that window is
      // already in `replies`, and hiding it looked like the send was lost.
      buildThreadTranscriptRows(
        parentMessage,
        replies,
        isLoading ? null : olderNextCursor,
      ),
    [isLoading, olderNextCursor, parentMessage, replies],
  );

  function handleQuote(message: ChatRoomMessage) {
    onQuote?.(message);
    requestAnimationFrame(() => {
      threadComposerRef.current?.focus();
    });
  }

  async function handleSendReply(
    request: RoomSessionSendRequest,
  ): Promise<RoomSessionSendResult> {
    const result = await onSendReply(request);
    if (result.ok) {
      viewportRef.current?.pinToBottomAfterOwnSend();
    }
    return result;
  }

  const mentionRetrySourceMessages = [parentMessage, ...replies];

  function retryMentionFor(message: ChatRoomMessage) {
    return isCurrentUserMentionerOfFailedShell({
      shell: message,
      currentUserId,
      sourceMessages: mentionRetrySourceMessages,
    })
      ? onRetryMention
      : undefined;
  }

  function editPropsFor(messageId: string) {
    const isEditing = editSession?.messageId === messageId;
    return {
      currentUserId,
      onStartEdit,
      onSaveTranscript,
      onDelete,
      onRemoveUnfurl,
      isEditing,
      editDraft: isEditing && editSession ? editSession.draft : "",
      onEditDraftChange,
      onCancelEdit,
      onSaveEdit,
      isSavingEdit: isSavingEdit && isEditing,
      isSaving: savingMessageIds?.has(messageId) ?? false,
    };
  }

  function renderThreadRow(row: RoomTranscriptRenderRow) {
    if (row.kind === "boundary") {
      return (
        <div className="min-w-0 flow-root">
          <TranscriptBoundaryRow
            cursorMessageId={row.cursorMessageId}
            isGap={row.isGap}
            status={olderLoadStatus}
            onLoad={onLoadOlder}
          />
        </div>
      );
    }
    const { message, previousMessage } = row;
    const isParent = message.id === parentMessage.id;
    return (
      <div className="min-w-0 flow-root">
        {isRoomStatusMessage(message) ? (
          <RoomStatusRow message={message} />
        ) : (
          <ChatMessageRow
            message={message}
            coworkersById={coworkersById}
            coworkersBySlug={coworkersBySlug}
            sokoBotsById={sokoBotsById}
            sokoBotsBySlug={sokoBotsBySlug}
            usersById={usersById}
            usersBySlug={usersBySlug}
            mentions={mentionRecords}
            channels={channelOptions}
            channelLinks={channelLinks}
            canOpenHumanDirect={canOpenHumanDirect}
            onOpenDirectMessage={onOpenDirectMessage}
            openingDirectParticipantKey={openingDirectParticipantKey}
            onToggleReaction={onToggleReaction}
            onQuote={onQuote ? handleQuote : undefined}
            onRetryOutbound={isParent ? undefined : onRetryOutbound}
            onRetryMention={retryMentionFor(message)}
            onRemoveOutbound={isParent ? undefined : onRemoveOutbound}
            onJumpToQuotedMessage={onJumpToQuotedMessage}
            onSendToSelf={onSendToSelf}
            onReplyPrivately={
              canReplyPrivately?.(message) ? onReplyPrivately : undefined
            }
            isSelfDirect={isSelfDirect}
            showOutboundSentTick={
              isParent ? undefined : outboundSentTickIds?.has(message.id)
            }
            showThreadButton={false}
            isContinuation={
              isParent ? false : isMessageContinuation(previousMessage, message)
            }
            {...editPropsFor(message.id)}
          />
        )}
        {isParent ? <div className="my-4 border-t" /> : null}
      </div>
    );
  }

  return (
    // Below lg the thread takes over the whole pane: side-by-side would leave
    // the message column ~0px wide and push the panel past the viewport edge,
    // taking its close button with it. It has its own header and close button,
    // so a full-screen takeover is self-contained.
    <aside className="bg-background absolute inset-0 z-30 flex min-h-0 w-full shrink-0 flex-col lg:static lg:z-auto lg:w-[420px] lg:border-l">
      <RoomFileDropZone
        enabled={allowAttachments && !composerDisabledMessage}
        onFiles={(files) => {
          threadComposerRef.current?.attachFiles(files);
        }}
        label={t("Toolbar.dropToAttach")}
        className="flex min-h-0 flex-1 flex-col"
      >
        <header className="flex h-16 shrink-0 items-center justify-between gap-3 border-b px-4">
          <div className="min-w-0">
            <h2 className="truncate text-sm font-semibold">
              {t("Thread.title")}
            </h2>
            <p className="text-muted-foreground truncate text-xs">
              {t("Thread.replyCount", {
                count: parentMessage.threadReplyCount,
              })}
            </p>
          </div>
          <div className="flex shrink-0 items-center gap-1">
            {saveDocumentStore && replies.length > 0 ? (
              <ThreadSaveDocumentButton
                roomId={roomId}
                store={saveDocumentStore}
                parentMessage={parentMessage}
                usersById={usersById}
                coworkersById={coworkersById}
                sokoBotsById={sokoBotsById}
              />
            ) : null}
            <ThreadMuteButton
              roomId={roomId}
              parentMessageId={parentMessage.id}
              replyCount={replies.length}
              onChanged={onMuteChanged}
            />
            {onBack ? (
              <Button
                type="button"
                variant="ghost"
                size="icon"
                className="size-10 md:size-8 rounded-full"
                aria-label={t("Thread.back")}
                title={t("Thread.back")}
                onClick={onBack}
                data-testid="thread-panel-back"
              >
                <ChevronLeft className="size-4" aria-hidden />
              </Button>
            ) : (
              <Button
                type="button"
                variant="ghost"
                size="icon"
                className="size-10 md:size-8 rounded-full"
                aria-label={t("Thread.close")}
                title={t("Thread.close")}
                onClick={onClose}
              >
                <X className="size-4" aria-hidden />
              </Button>
            )}
          </div>
        </header>
        <div ref={setScroller} className={CHAT_MESSAGE_LIST_SCROLLER_CLASS}>
          <div
            // A jump can land in a thread too, so the spotlight in globals.css
            // scopes to this list the same way it does the room transcript.
            // Named so a room-scoped lookup does not find this copy of a
            // message id the transcript also renders.
            data-chat-message-list={CHAT_MESSAGE_LIST_THREAD}
            className={cn(
              CHAT_MESSAGE_LIST_CONTENT_CLASS,
              "px-4 pt-4 pb-2 md:pb-3",
            )}
          >
            <TranscriptViewport
              key={parentMessage.id}
              ref={viewportRef}
              scroller={scroller}
              rows={transcriptRows}
              renderRow={renderThreadRow}
              list={CHAT_MESSAGE_LIST_THREAD}
              holdOffBottom={holdOffBottom}
            />
            {isLoading ? (
              <div className="text-muted-foreground flex items-center gap-2 py-4 text-sm">
                <Loader2
                  className="size-4 animate-spin motion-reduce:animate-pulse"
                  aria-hidden
                />
                {t("Thread.loading")}
              </div>
            ) : replies.length === 0 ? (
              <p className="text-muted-foreground py-4 text-sm">
                {t("Thread.empty")}
              </p>
            ) : null}
          </div>
        </div>
        {composerDisabledMessage ? (
          <p className="text-muted-foreground px-4 py-3 text-sm">
            {composerDisabledMessage}
          </p>
        ) : (
          <RoomSessionComposer
            key={draftKey}
            ref={threadComposerRef}
            roomId={roomId}
            draftKey={draftKey}
            mentions={mentionRecords}
            usersById={usersById}
            usersBySlug={usersBySlug}
            coworkersById={coworkersById}
            coworkersBySlug={coworkersBySlug}
            sokoBotsById={sokoBotsById}
            sokoBotsBySlug={sokoBotsBySlug}
            channels={channelOptions}
            channelLinks={channelLinks}
            placeholder={t("Thread.replyPlaceholder")}
            isSending={isSendingReply}
            showMentionShortcut={showMentionShortcut}
            allowAttachments={allowAttachments}
            pendingQuote={pendingQuote}
            onClearPendingQuote={onClearPendingQuote}
            onSetPendingQuote={onSetPendingQuote}
            onResolveMessageLink={onResolveMessageLink}
            requireBody={requireBody}
            allowSkills={allowSkills}
            onBeforeSend={onBeforeSendReply}
            onSend={handleSendReply}
            currentUserId={currentUserId}
            canOpenHumanDirect={canOpenHumanDirect}
            onOpenDirectMessage={onOpenDirectMessage}
            openingDirectParticipantKey={openingDirectParticipantKey}
          />
        )}
      </RoomFileDropZone>
    </aside>
  );
}
