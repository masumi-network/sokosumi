"use client";

import type {
  ChatRoomCoworkerParticipant,
  ChatRoomMessage,
  ChatRoomMessageQuote,
  ChatRoomMessageQuoteAttachment,
  ChatRoomMessageReaction,
  ChatRoomMessageUnfurl,
  ChatRoomSokoBotParticipant,
} from "@sokosumi/core-client";
import { replyBesideCards } from "@sokosumi/soko-bot";
import {
  type ChannelLinkTarget,
  getExtensionFromUrl,
  readCmoCompetitorWeek,
  unfurlCardHasPreviewContent,
} from "@sokosumi/utils";
import {
  AlertCircle,
  Bookmark,
  Check,
  CircleAlert,
  Copy,
  Ellipsis,
  Link2,
  MessageCircle,
  MessageSquareLock,
  Pencil,
  Pin,
  PinOff,
  Quote,
  Send,
  Trash2,
  X,
} from "lucide-react";
import Image from "next/image";
import { useRouter } from "next/navigation";
import { useFormatter, useNow, useTranslations } from "next-intl";
import {
  Fragment,
  memo,
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
  type PointerEvent as ReactPointerEvent,
  useCallback,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";
import { toast } from "sonner";
import { saveRoomMessageAction } from "@/app/chat/actions";
import { ChatCsvTable } from "@/app/chat/components/chat-csv-table";
import {
  CoworkerLiveThought,
  CoworkerThoughtTrace,
} from "@/app/chat/components/coworker-thought-ui";
import { RoomMessageTaskLinkCards } from "@/app/chat/components/room-message-task-link-cards";
import { useClampedOverflow } from "@/app/chat/hooks/use-clamped-overflow";
import { useClientLocalCalendarReady } from "@/app/chat/hooks/use-client-local-calendar-ready";
import { CHAT_SAVED_PATH } from "@/app/chat/utils/chat-route-base";
import {
  extractThoughtStartedAtMs,
  formatThoughtDurationLabel,
  isFailedMentionThoughtShell,
  readFailedMentionShellTarget,
  resolveCoworkerThoughtViewModel,
} from "@/app/chat/utils/coworker-thought";
import {
  getJumboEmojiCount,
  jumboEmojiClassName,
} from "@/app/chat/utils/jumbo-emoji";
import {
  isOutboundLocalMessage,
  OUTBOUND_PENDING_SPINNER_DELAY_MS,
  type OutboundDeliveryStatus,
  outboundPendingAgeMs,
  readClientTurnId,
  readOutboundDeliveryStatus,
  readOutboundErrorMessage,
  shouldShowOutboundPendingSpinner,
} from "@/app/chat/utils/outbound-room-message";
import { isOutboundSentTickActive } from "@/app/chat/utils/outbound-sent-tick";
import { resolveQuickReactions } from "@/app/chat/utils/quick-reactions";
import {
  endsWithAttachmentRow,
  type RoomMessageFilesSegment,
  type RoomMessageSegment,
  segmentRoomMessageContent,
} from "@/app/chat/utils/room-message-segments";
import { AuroraOrb } from "@/components/aurora-orb";
import { CmoTurnWorkCards } from "@/components/chat/cmo-chat-work-card";
import { CmoCompetitorWeekCard } from "@/components/chat/cmo-competitor-week-card";
import type { ComposerChannelOption } from "@/components/chat/composer-suggestions";
import { EmojiPicker } from "@/components/chat/emoji-picker";
import {
  ProjectSelectionMessage,
  readProjectSelectionReply,
} from "@/components/chat/project-selection-message";
import { ResultPreviews } from "@/components/chat/result-previews";
import { MessageSignalBar } from "@/components/chat/signals/message-signal-bar";
import { signalChips } from "@/components/chat/signals/signal-chips";
import { MessageSkillChips } from "@/components/chat/skill-chip";
import { COLLAPSED_FADE_CLASS } from "@/components/collapsed-fade-class";
import { BotFace } from "@/components/soko-bot/bot-face";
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
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { Button, buttonVariants } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { FileChipMiniPreviewFrame } from "@/components/ui/file-chip-mini-preview";
import { FileTypeIcon } from "@/components/ui/file-icon";
import {
  ImageViewer,
  type ImageViewerImage,
} from "@/components/ui/image-viewer";
import type { MentionRecordEntry } from "@/components/ui/mention-textarea-utils";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { useOutboundSentTickFade } from "@/hooks/effects/use-outbound-sent-tick-fade";
import { useTimeout } from "@/hooks/effects/use-timeout";
import { copyTextWithToast } from "@/hooks/use-clipboard";
import {
  recordEmojiUse,
  useFrequentlyUsedEmojis,
} from "@/hooks/use-frequently-used-emojis";
import { useRememberedImageSize } from "@/hooks/use-remembered-image-size";
import { parseSokoBotBrief } from "@/lib/soko-bot/brief";
import { cn } from "@/lib/utils";
import { devicePrefersHover } from "@/lib/utils/device-prefers-hover";
import { getEmojiShortcodeName } from "@/lib/utils/emoji-shortcodes";
import { classifyFilePreview } from "@/lib/utils/file-preview";
import { chatRoomMessageHref } from "@/lib/utils/notification-href";
import { getInitials } from "@/lib/utils/text";
import {
  ChatMessageSenderName,
  ChatParticipantHoverCard,
} from "./chat-participant-hover-card";
import { MessageClampToggle } from "./message-clamp-toggle";
import { MessageEditComposer } from "./message-edit-composer";
import { participantDirectKey } from "./open-direct-with-participant";
import { OutboundPendingSpinner } from "./outbound-pending-spinner";
import {
  type ChatParticipantHoverProfile,
  formatRoomComposerTooLongFailure,
  MESSAGE_BODY_CLAMP_CLASS,
  type MessageSenderProfile,
  messageSender,
  ROOM_MESSAGE_MARKDOWN_CLASSNAME,
  ROOM_QUOTE_CLAMP_CLASSNAME,
  ROOM_QUOTE_MARKDOWN_CLASSNAME,
  type RoomMentionParticipant,
  senderProfile,
  type UserMentionLookup,
} from "./room-helpers";
import { RoomMessageMarkdown } from "./room-mention-markdown";
import { isSokoBotBriefSource, SokoBotBriefCard } from "./soko-bot-brief-card";
import { SokoBotChainBadge } from "./soko-bot-chain-badge";
import {
  hasSokoBotMessageFooter,
  previewedTaskIds,
  readSokoBotBackgroundFailure,
  SokoBotFeedbackButtons,
  SokoBotMessageFooter,
  SokoBotSourceLabel,
  sharedSokoBotId,
} from "./soko-bot-message-footer";
import { SokoBotUncertainActions } from "./soko-bot-uncertain-actions";

type RoomMessageQuoteSnapshot = Exclude<ChatRoomMessageQuote, null>;

/**
 * Keeps the last line of a body clear of the Seen by faces in the row's
 * bottom-right corner. Inline, so it shortens that one line instead of
 * every line — a phone body column is ~310px, and reserving on the column
 * cost a quarter of it on the newest message in the room.
 *
 * Rem, not px: the faces and the touch inset scale with Dynamic Type.
 * Three plus the `+N` is 3.25rem, and below md the target reaches another
 * 0.875rem left (4.125rem, 66px at the default root).
 */
const SEEN_BY_INLINE_RESERVE_CLASS =
  "inline-block h-1 w-[4.125rem] align-baseline";

function SeenByInlineReserve() {
  return (
    <span
      aria-hidden="true"
      data-testid="seen-by-inline-reserve"
      className={SEEN_BY_INLINE_RESERVE_CLASS}
    />
  );
}

interface MessageEditedLabelProps {
  editedAt: Date | string;
  className?: string;
}

function MessageEditedLabel({ editedAt, className }: MessageEditedLabelProps) {
  const t = useTranslations("App.Channels");
  const format = useFormatter();
  const localCalendarReady = useClientLocalCalendarReady();
  const when = localCalendarReady
    ? format.dateTime(new Date(editedAt), "dateTimeMedium")
    : null;
  const editedWhen = when ? t("Edit.editedAt", { when }) : undefined;

  return (
    <span
      className={cn("text-muted-foreground text-xs leading-none", className)}
      title={editedWhen}
    >
      <span>{t("Edit.edited")}</span>
      {editedWhen ? <span className="sr-only">{editedWhen}</span> : null}
    </span>
  );
}

interface MessagePinnedLabelProps {
  className?: string;
}

function MessagePinnedLabel({ className }: MessagePinnedLabelProps) {
  const t = useTranslations("App.Channels");

  return (
    <span
      className={cn("text-muted-foreground text-xs leading-none", className)}
    >
      <Pin className="me-1 inline size-3 align-[-0.125em]" aria-hidden />
      {t("PinnedMessages.pinned")}
    </span>
  );
}

/**
 * Wall-clock time for a message in the viewer's zone and hour cycle. Empty
 * until mount, like the day separators it sits under, which bucket by the
 * browser's local calendar (SOKOSUMI-A).
 */
function MessageWallClockTime({
  value,
  className,
  title,
}: {
  value: Date | string;
  className?: string;
  title?: string;
}) {
  const format = useFormatter();
  const localCalendarReady = useClientLocalCalendarReady();
  const dateTime = new Date(value).toISOString();
  const label = localCalendarReady
    ? format.dateTime(new Date(value), "time")
    : null;

  return (
    <time
      dateTime={dateTime}
      className={className}
      title={title ?? label ?? undefined}
    >
      {label}
    </time>
  );
}

function isLargeSoloImageFilesSegment(
  segment: RoomMessageFilesSegment,
): boolean {
  if (segment.links.length !== 1) {
    return false;
  }
  const soloLink = segment.links[0];
  return classifyFilePreview(soloLink.url, soloLink.fileName).isImage;
}

/**
 * The Message image gallery: every image link across the body's attachment
 * rows, in body order. A file linked twice is one image.
 */
function messageImageGallery(
  segments: readonly RoomMessageSegment[],
): ImageViewerImage[] {
  const imagesBySrc = new Map<string, ImageViewerImage>();
  for (const segment of segments) {
    if (segment.kind !== "files") {
      continue;
    }
    for (const link of segment.links) {
      if (
        !imagesBySrc.has(link.url) &&
        classifyFilePreview(link.url, link.fileName).isImage
      ) {
        imagesBySrc.set(link.url, {
          src: link.url,
          alt: link.fileName,
          downloadFilename: link.fileName,
        });
      }
    }
  }
  return [...imagesBySrc.values()];
}

function MessageQuoteAttachmentThumb({
  attachment,
}: {
  attachment: ChatRoomMessageQuoteAttachment;
}) {
  const thumbClassName =
    "bg-card-background size-10 shrink-0 overflow-hidden rounded-xl border";

  switch (attachment.mediaKind) {
    case "image":
      return (
        <div className={thumbClassName} aria-hidden>
          <img
            src={attachment.url}
            alt=""
            className="size-full object-cover object-center"
          />
        </div>
      );
    case "file": {
      const extension =
        getExtensionFromUrl(attachment.fileName) ||
        getExtensionFromUrl(attachment.url) ||
        "file";
      return (
        <div className={thumbClassName} aria-hidden>
          <div className="text-muted-foreground flex size-full items-center justify-center">
            <div className="flex size-6 items-center justify-center">
              <FileTypeIcon extension={extension} />
            </div>
          </div>
        </div>
      );
    }
    default: {
      const _exhaustive: never = attachment.mediaKind;
      return _exhaustive;
    }
  }
}

function formatWhoReactedLabel(
  reaction: ChatRoomMessageReaction,
  t: ReturnType<typeof useTranslations>,
): string | null {
  const names = reaction.reactors.map((reactor) => reactor.name).join(", ");
  const more = Math.max(0, reaction.count - reaction.reactors.length);

  if (!names) {
    if (more === 0) {
      return null;
    }
    return t("Reactions.andMore", { count: more });
  }

  return t("Reactions.whoReacted", { names, more });
}

function MessageQuoteBlock({
  messageId,
  roomId,
  quote,
  coworkersById,
  coworkersBySlug,
  sokoBotsById,
  sokoBotsBySlug,
  usersById,
  usersBySlug,
  channelLinks,
  currentUserId,
  canOpenHumanDirect,
  onOpenDirectMessage,
  openingDirectParticipantKey,
  onJumpToQuotedMessage,
}: {
  messageId: string;
  roomId: string;
  quote: RoomMessageQuoteSnapshot;
  coworkersById: Map<string, ChatRoomCoworkerParticipant>;
  coworkersBySlug: Map<string, ChatRoomCoworkerParticipant>;
  sokoBotsById?: Map<string, ChatRoomSokoBotParticipant>;
  sokoBotsBySlug?: Map<string, ChatRoomSokoBotParticipant>;
  usersById?: Map<string, UserMentionLookup>;
  usersBySlug?: Map<string, UserMentionLookup>;
  channelLinks: readonly ChannelLinkTarget[];
  currentUserId?: string;
  canOpenHumanDirect?: boolean;
  onOpenDirectMessage?: (profile: ChatParticipantHoverProfile) => void;
  openingDirectParticipantKey?: string | null;
  onJumpToQuotedMessage?: (messageId: string) => void;
}) {
  const t = useTranslations("App.Channels.Quote");
  const router = useRouter();
  const { expanded, toggleExpanded, overflows, contentRef } =
    useClampedOverflow({
      cacheKey: `quote:${messageId}`,
      resetKey: `${quote.messageId}\0${quote.snippet}`,
    });

  const attachments = quote.attachments ?? [];

  return (
    <div className="border-border bg-card-background mb-1.5 w-full rounded-md border-l-2 border-l-border px-2.5 py-1.5">
      <button
        type="button"
        className="press hover:bg-senary focus-visible:ring-ring -mx-1 w-[calc(100%+0.5rem)] rounded-sm px-1 text-left outline-none transition-colors focus-visible:ring-2"
        aria-label={t("jump", { author: quote.authorName })}
        onClick={() => {
          // Sent to yourself from another room: this transcript does not hold
          // the original, so follow its Message link instead of scrolling.
          if (quote.roomId && quote.roomId !== roomId) {
            router.push(chatRoomMessageHref(quote.roomId, quote.messageId));
            return;
          }
          onJumpToQuotedMessage?.(quote.messageId);
        }}
      >
        <div className="text-foreground truncate text-xs font-semibold">
          {quote.authorName}
        </div>
        {quote.snippet.trim() ? (
          <div
            ref={contentRef}
            className={cn(
              "text-muted-foreground text-xs leading-5",
              expanded ? null : ROOM_QUOTE_CLAMP_CLASSNAME,
            )}
          >
            <RoomMessageMarkdown
              content={quote.snippet}
              markdownClassName={ROOM_QUOTE_MARKDOWN_CLASSNAME}
              coworkersById={coworkersById}
              coworkersBySlug={coworkersBySlug}
              sokoBotsById={sokoBotsById}
              sokoBotsBySlug={sokoBotsBySlug}
              usersById={usersById}
              usersBySlug={usersBySlug}
              channelLinks={channelLinks}
              currentUserId={currentUserId}
              canOpenHumanDirect={canOpenHumanDirect}
              onOpenDirectMessage={onOpenDirectMessage}
              openingDirectParticipantKey={openingDirectParticipantKey}
              hoverInteractive={false}
            />
          </div>
        ) : null}
        {attachments.length > 0 ? (
          <div className="mt-1 flex flex-wrap gap-1">
            {attachments.map((attachment) => (
              <MessageQuoteAttachmentThumb
                key={attachment.url}
                attachment={attachment}
              />
            ))}
          </div>
        ) : null}
      </button>
      {expanded || overflows ? (
        <button
          type="button"
          className="text-foreground press underline underline-offset-4 mt-0.5 text-xs font-medium rounded-sm outline-none focus-visible:ring-2 focus-visible:ring-ring"
          onClick={toggleExpanded}
        >
          {expanded ? t("showLess") : t("showMore")}
        </button>
      ) : null}
    </div>
  );
}

function MessageUnfurlImage({
  imageUrl,
  title,
  onError,
}: {
  imageUrl: string;
  title: string;
  onError: () => void;
}) {
  const t = useTranslations("App.Channels.Unfurl");
  // Reserves the box on a remount, so a row scrolled back into view does not
  // grow by the image a frame later.
  const { onLoad, ...size } = useRememberedImageSize(imageUrl);
  const [loaded, setLoaded] = useState(size.width != null);

  return (
    <img
      src={imageUrl}
      alt={t("imageAlt", { title })}
      className={cn(
        // Fill the card's text column and crop what does not fit, so the image
        // edge lines up with the title at any aspect ratio. The remembered
        // natural size still supplies the ratio, so a wide preview keeps its
        // own height and only a tall one is cropped.
        "mt-2 w-full rounded-md object-cover",
        // 200px is the smallest cap that leaves the standard 1.91:1 Open Graph
        // card whole in this 378px column (378 / 1.91 = 198), and it matches the
        // Apple budget. Until the first load the box is the cap itself: link
        // previews are wide, so nearly all of them land there, and the row does
        // not grow under a reader scrolling past it.
        loaded ? "h-auto max-h-50" : "h-50",
      )}
      onError={onError}
      onLoad={(event) => {
        onLoad(event);
        setLoaded(true);
      }}
      {...size}
    />
  );
}

function MessageUnfurlCard({
  unfurl,
  canRemove,
  onRemove,
}: {
  unfurl: ChatRoomMessageUnfurl;
  canRemove: boolean;
  onRemove?: (url: string) => void;
}) {
  const t = useTranslations("App.Channels.Unfurl");
  const [imageFailed, setImageFailed] = useState(false);
  const siteLabel = unfurl.siteName?.trim() || null;
  const description = unfurl.description?.trim() || null;
  const imageUrl = unfurl.imageUrl?.trim() || null;
  // A failed image drops to text only; the server already filters
  // title-only cards, and a link whose host blocks hotlinks (X with a
  // login cookie) still deserves its labelled card.
  const showImage = Boolean(imageUrl) && !imageFailed;

  return (
    <div className="group/unfurl relative mt-1.5 inline-block w-fit max-w-[min(100%,25rem)]">
      <a
        href={unfurl.url}
        target="_blank"
        rel="noopener noreferrer"
        className="border-border bg-card-background press hover:bg-card-background-hover focus-visible:ring-ring inline-block w-fit max-w-[min(100%,25rem)] overflow-hidden rounded-md border-l-2 border-l-border px-2.5 py-2 outline-none transition-colors focus-visible:ring-2"
        aria-label={t("openLink", { title: unfurl.title })}
        data-testid="room-message-unfurl"
      >
        {siteLabel ? (
          <div className="text-muted-foreground truncate text-2xs font-medium">
            {siteLabel}
          </div>
        ) : null}
        <div className="text-foreground line-clamp-2 text-sm font-semibold leading-5">
          {unfurl.title}
        </div>
        {description ? (
          <div className="text-muted-foreground mt-0.5 line-clamp-2 text-xs leading-5">
            {description}
          </div>
        ) : null}
        {showImage && imageUrl ? (
          <MessageUnfurlImage
            imageUrl={imageUrl}
            title={unfurl.title}
            onError={() => {
              setImageFailed(true);
            }}
          />
        ) : null}
      </a>
      {canRemove && onRemove ? (
        <Button
          type="button"
          variant="secondary"
          size="icon"
          className="border-border hit-area absolute top-0 right-0 z-10 size-6 translate-x-1/2 -translate-y-1/2 rounded-full border opacity-100 [@media(hover:hover)]:pointer-events-none [@media(hover:hover)]:opacity-0 [@media(hover:hover)]:group-focus-within/unfurl:pointer-events-auto [@media(hover:hover)]:group-focus-within/unfurl:opacity-100 [@media(hover:hover)]:group-hover/unfurl:pointer-events-auto [@media(hover:hover)]:group-hover/unfurl:opacity-100"
          aria-label={t("remove", { title: unfurl.title })}
          onClick={(event) => {
            event.preventDefault();
            event.stopPropagation();
            onRemove(unfurl.url);
          }}
        >
          <X className="size-3.5" aria-hidden />
        </Button>
      ) : null}
    </div>
  );
}

function MessageUnfurlList({
  unfurls,
  canRemove,
  onRemove,
}: {
  unfurls: ChatRoomMessageUnfurl[] | null;
  canRemove: boolean;
  onRemove?: (url: string) => void;
}) {
  const visible = unfurls?.filter(unfurlCardHasPreviewContent) ?? [];
  if (visible.length === 0) {
    return null;
  }

  return (
    <div
      className={cn("space-y-1", canRemove && "pr-3")}
      data-testid="room-message-unfurls"
    >
      {visible.map((unfurl) => (
        <MessageUnfurlCard
          key={`${unfurl.url}:${unfurl.imageUrl ?? ""}`}
          unfurl={unfurl}
          canRemove={canRemove}
          onRemove={onRemove}
        />
      ))}
    </div>
  );
}

function ChannelMarkdownSegment({
  content,
  enableMermaid,
  embedImageLinks,
  coworkersById,
  coworkersBySlug,
  sokoBotsById,
  sokoBotsBySlug,
  usersById,
  usersBySlug,
  channelLinks,
  currentUserId,
  canOpenHumanDirect,
  onOpenDirectMessage,
  openingDirectParticipantKey,
}: {
  content: string;
  enableMermaid: boolean;
  embedImageLinks: boolean;
  coworkersById: Map<string, ChatRoomCoworkerParticipant>;
  coworkersBySlug: Map<string, ChatRoomCoworkerParticipant>;
  sokoBotsById?: Map<string, ChatRoomSokoBotParticipant>;
  sokoBotsBySlug?: Map<string, ChatRoomSokoBotParticipant>;
  usersById?: Map<string, UserMentionLookup>;
  usersBySlug?: Map<string, UserMentionLookup>;
  channelLinks: readonly ChannelLinkTarget[];
  currentUserId?: string;
  canOpenHumanDirect?: boolean;
  onOpenDirectMessage?: (profile: ChatParticipantHoverProfile) => void;
  openingDirectParticipantKey?: string | null;
}) {
  return (
    <RoomMessageMarkdown
      enableMermaid={enableMermaid}
      embedImageLinks={embedImageLinks}
      content={content}
      markdownClassName={ROOM_MESSAGE_MARKDOWN_CLASSNAME}
      coworkersById={coworkersById}
      coworkersBySlug={coworkersBySlug}
      sokoBotsById={sokoBotsById}
      sokoBotsBySlug={sokoBotsBySlug}
      usersById={usersById}
      usersBySlug={usersBySlug}
      channelLinks={channelLinks}
      currentUserId={currentUserId}
      canOpenHumanDirect={canOpenHumanDirect}
      onOpenDirectMessage={onOpenDirectMessage}
      openingDirectParticipantKey={openingDirectParticipantKey}
    />
  );
}

export function ChannelMessageText({
  content,
  enableMermaid = true,
  embedImageLinks = false,
  coworkersById,
  coworkersBySlug,
  sokoBotsById,
  sokoBotsBySlug,
  usersById,
  usersBySlug,
  channelLinks,
  currentUserId,
  canOpenHumanDirect,
  onOpenDirectMessage,
  openingDirectParticipantKey,
  onSaveTranscript,
}: {
  content: string;
  /** Set when the viewer may edit the message: saves a voice transcript. */
  onSaveTranscript?: (transcript: string) => boolean;
  enableMermaid?: boolean;
  /** Settled messages only: a streaming reply's URL may still be partial. */
  embedImageLinks?: boolean;
  coworkersById: Map<string, ChatRoomCoworkerParticipant>;
  coworkersBySlug: Map<string, ChatRoomCoworkerParticipant>;
  sokoBotsById?: Map<string, ChatRoomSokoBotParticipant>;
  sokoBotsBySlug?: Map<string, ChatRoomSokoBotParticipant>;
  usersById?: Map<string, UserMentionLookup>;
  usersBySlug?: Map<string, UserMentionLookup>;
  channelLinks: readonly ChannelLinkTarget[];
  currentUserId?: string;
  canOpenHumanDirect?: boolean;
  onOpenDirectMessage?: (profile: ChatParticipantHoverProfile) => void;
  openingDirectParticipantKey?: string | null;
}) {
  const [openImageSrc, setOpenImageSrc] = useState<string | null>(null);
  const segments = segmentRoomMessageContent(content);
  const galleryImages = messageImageGallery(segments);
  // The open image left the message (edited out or deleted): forget it, so an
  // edit that brings the file back does not reopen the viewer by itself.
  if (
    openImageSrc !== null &&
    !galleryImages.some((image) => image.src === openImageSrc)
  ) {
    setOpenImageSrc(null);
  }

  if (segments.length === 1 && segments[0].kind === "text") {
    return (
      <ChannelMarkdownSegment
        content={segments[0].content}
        enableMermaid={enableMermaid}
        embedImageLinks={embedImageLinks}
        coworkersById={coworkersById}
        coworkersBySlug={coworkersBySlug}
        sokoBotsById={sokoBotsById}
        sokoBotsBySlug={sokoBotsBySlug}
        usersById={usersById}
        usersBySlug={usersBySlug}
        channelLinks={channelLinks}
        currentUserId={currentUserId}
        canOpenHumanDirect={canOpenHumanDirect}
        onOpenDirectMessage={onOpenDirectMessage}
        openingDirectParticipantKey={openingDirectParticipantKey}
      />
    );
  }

  return (
    <>
      {segments.map((segment, i) => {
        switch (segment.kind) {
          case "text":
            return (
              <ChannelMarkdownSegment
                key={`text-${i}-${segment.start}`}
                content={segment.content}
                enableMermaid={enableMermaid}
                embedImageLinks={embedImageLinks}
                coworkersById={coworkersById}
                coworkersBySlug={coworkersBySlug}
                sokoBotsById={sokoBotsById}
                sokoBotsBySlug={sokoBotsBySlug}
                usersById={usersById}
                usersBySlug={usersBySlug}
                channelLinks={channelLinks}
                currentUserId={currentUserId}
                canOpenHumanDirect={canOpenHumanDirect}
                onOpenDirectMessage={onOpenDirectMessage}
                openingDirectParticipantKey={openingDirectParticipantKey}
              />
            );
          case "files": {
            const useLargeImage = isLargeSoloImageFilesSegment(segment);
            const headLink = segment.links[0];

            return (
              <div
                key={`files-${i}-${headLink.index}`}
                className="my-2 flex w-full min-w-0 max-w-full flex-wrap gap-2"
                data-testid="room-message-attachment-row"
              >
                {segment.links.map((link) =>
                  /^https:\/\/[^/]+\.public\.blob\.vercel-storage\.com\/stickers\//.test(
                    link.url,
                  ) ? (
                    <Image
                      key={`${link.index}-${link.url}`}
                      src={link.url}
                      alt={link.fileName}
                      width={160}
                      height={160}
                      unoptimized
                      className="size-40 object-contain"
                    />
                  ) : (
                    <Fragment key={`${link.index}-${link.url}`}>
                      <FileChipMiniPreviewFrame
                        url={link.url}
                        fileName={link.fileName}
                        variant={useLargeImage ? "large" : "thumb"}
                        sizeClass={useLargeImage ? undefined : "size-16"}
                        onOpenImage={() => {
                          setOpenImageSrc(link.url);
                        }}
                        transcript={link.transcript}
                        onSaveTranscript={onSaveTranscript}
                      />
                      <ChatCsvTable url={link.url} fileName={link.fileName} />
                    </Fragment>
                  ),
                )}
              </div>
            );
          }
          default: {
            const _exhaustive: never = segment;
            return _exhaustive;
          }
        }
      })}
      {galleryImages.length > 0 ? (
        <ImageViewer
          images={galleryImages}
          activeSrc={openImageSrc}
          onActiveSrcChange={setOpenImageSrc}
        />
      ) : null}
    </>
  );
}

function ChannelMessageBody({
  messageId,
  content,
  embedImageLinks,
  coworkersById,
  coworkersBySlug,
  sokoBotsById,
  sokoBotsBySlug,
  usersById,
  usersBySlug,
  channelLinks,
  currentUserId,
  canOpenHumanDirect,
  onOpenDirectMessage,
  openingDirectParticipantKey,
  onSaveTranscript,
  trailing,
}: {
  messageId: string;
  onSaveTranscript?: (transcript: string) => boolean;
  content: string;
  embedImageLinks: boolean;
  coworkersById: Map<string, ChatRoomCoworkerParticipant>;
  coworkersBySlug: Map<string, ChatRoomCoworkerParticipant>;
  sokoBotsById?: Map<string, ChatRoomSokoBotParticipant>;
  sokoBotsBySlug?: Map<string, ChatRoomSokoBotParticipant>;
  usersById?: Map<string, UserMentionLookup>;
  usersBySlug?: Map<string, UserMentionLookup>;
  channelLinks: readonly ChannelLinkTarget[];
  currentUserId?: string;
  canOpenHumanDirect?: boolean;
  onOpenDirectMessage?: (profile: ChatParticipantHoverProfile) => void;
  openingDirectParticipantKey?: string | null;
  trailing?: ReactNode;
}) {
  const jumboEmojiCount = getJumboEmojiCount(content);
  const isJumboEmoji = jumboEmojiCount !== null;
  const { expanded, toggleExpanded, overflows, contentRef } =
    useClampedOverflow({ cacheKey: `body:${messageId}`, resetKey: content });

  const selectedProject = readProjectSelectionReply(content);
  if (selectedProject)
    return (
      <div data-testid="room-message-body">
        <ProjectSelectionMessage project={selectedProject} />
        {trailing}
      </div>
    );

  // Skip Markdown/prose for jumbo — prose-sm would crush the large font size.
  if (isJumboEmoji) {
    return (
      <div
        data-testid="room-message-body"
        data-jumbo-emoji={String(jumboEmojiCount)}
        className={cn(
          "min-w-0 max-w-full wrap-anywhere [word-break:break-word] whitespace-pre-wrap",
          jumboEmojiClassName(jumboEmojiCount),
        )}
      >
        {content.trim()}
        {trailing}
      </div>
    );
  }

  return (
    <div className="min-w-0 max-w-full wrap-anywhere [word-break:break-word]">
      <div
        ref={contentRef}
        data-testid="room-message-body"
        className={cn(
          "min-w-0 max-w-full",
          expanded ? null : MESSAGE_BODY_CLAMP_CLASS,
          // Softens the cut, which can land mid-line.
          !expanded && overflows ? COLLAPSED_FADE_CLASS : null,
          // Last p is inline so the reserve shares its last line. Inline
          // boxes drop vertical margin, which would swallow [&_p+p]:mt-3
          // (the blank line). The previous block p keeps that gap.
          trailing
            ? "[&_.prose]:contents [&_p:last-of-type]:inline [&_p:has(+_p:last-of-type)]:mb-3"
            : null,
        )}
      >
        <ChannelMessageText
          content={content}
          embedImageLinks={embedImageLinks}
          coworkersById={coworkersById}
          coworkersBySlug={coworkersBySlug}
          sokoBotsById={sokoBotsById}
          sokoBotsBySlug={sokoBotsBySlug}
          usersById={usersById}
          usersBySlug={usersBySlug}
          channelLinks={channelLinks}
          currentUserId={currentUserId}
          canOpenHumanDirect={canOpenHumanDirect}
          onOpenDirectMessage={onOpenDirectMessage}
          openingDirectParticipantKey={openingDirectParticipantKey}
          onSaveTranscript={onSaveTranscript}
        />
        {trailing}
      </div>
      {expanded || overflows ? (
        <MessageClampToggle
          expanded={expanded}
          onToggle={toggleExpanded}
          className="mt-1"
        />
      ) : null}
    </div>
  );
}

const HOVER_QUICK_REACTION_COUNT = 3;
const SHEET_QUICK_REACTION_COUNT = 5;
const LONG_PRESS_DELAY_MS = 450;
const LONG_PRESS_MOVE_TOLERANCE_PX = 12;
const TOUCH_MESSAGE_SELECT_NONE_CLASS =
  "[@media(hover:none)]:select-none [@media(hover:none)]:[-webkit-touch-callout:none]";

function readerReactedEmojis(message: ChatRoomMessage): ReadonlySet<string> {
  return new Set(
    message.reactions
      .filter((reaction) => reaction.reactedByCurrentUser)
      .map((reaction) => reaction.emoji),
  );
}

function clearDomTextSelection() {
  window.getSelection()?.removeAllRanges();
}

function useLongPress(onLongPress: () => void): {
  onPointerDown: (event: ReactPointerEvent<HTMLElement>) => void;
  onPointerMove: (event: ReactPointerEvent<HTMLElement>) => void;
  onPointerUp: () => void;
  onPointerCancel: () => void;
  onContextMenu: (event: ReactMouseEvent<HTMLElement>) => void;
} {
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const startRef = useRef<{ x: number; y: number } | null>(null);

  function clearTimer() {
    if (timerRef.current !== null) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    startRef.current = null;
  }

  return {
    onPointerDown(event) {
      if (event.button !== 0) {
        return;
      }
      if (devicePrefersHover()) {
        return;
      }
      clearTimer();
      startRef.current = { x: event.clientX, y: event.clientY };
      timerRef.current = setTimeout(() => {
        timerRef.current = null;
        startRef.current = null;
        clearDomTextSelection();
        onLongPress();
      }, LONG_PRESS_DELAY_MS);
    },
    onPointerMove(event) {
      if (!startRef.current || timerRef.current === null) {
        return;
      }
      const deltaX = event.clientX - startRef.current.x;
      const deltaY = event.clientY - startRef.current.y;
      if (
        deltaX * deltaX + deltaY * deltaY >
        LONG_PRESS_MOVE_TOLERANCE_PX * LONG_PRESS_MOVE_TOLERANCE_PX
      ) {
        clearTimer();
      }
    },
    onPointerUp() {
      clearTimer();
    },
    onPointerCancel() {
      clearTimer();
    },
    onContextMenu(event) {
      if (!devicePrefersHover()) {
        event.preventDefault();
      }
    },
  };
}

function MessageActionControls({
  message,
  quickReactions,
  onToggleReaction,
  onOpenThread,
  onQuote,
  onPin,
  onCopy,
  onCopyLink,
  onSendToSelf,
  onReplyPrivately,
  onSaveForLater,
  onEdit,
  onDelete,
  showThreadButton,
  showQuoteButton,
  showPinButton,
  isPinned,
  showCopyButton,
  showCopyLinkButton,
  showEditButton,
  showDeleteButton,
  collapseSecondary = false,
  onMoreOpenChange,
}: {
  message: ChatRoomMessage;
  quickReactions: readonly string[];
  /** Absent where the reader cannot react (a read-only Direct). */
  onToggleReaction?: (message: ChatRoomMessage, emoji: string) => void;
  onOpenThread?: (message: ChatRoomMessage) => void;
  onQuote?: (message: ChatRoomMessage) => void;
  onPin?: (message: ChatRoomMessage) => void;
  onCopy?: () => void;
  onCopyLink?: () => void;
  /** Absent when the message cannot be sent to the Self Direct. */
  onSendToSelf?: () => void;
  /** Absent unless another member wrote the message in a Channel. */
  onReplyPrivately?: () => void;
  /** Absent for a message that is not stored yet. */
  onSaveForLater?: () => void;
  onEdit?: (message: ChatRoomMessage) => void;
  onDelete?: (message: ChatRoomMessage) => void;
  showThreadButton: boolean;
  showQuoteButton: boolean;
  showPinButton: boolean;
  isPinned: boolean;
  showCopyButton: boolean;
  showCopyLinkButton: boolean;
  showEditButton: boolean;
  showDeleteButton: boolean;
  collapseSecondary?: boolean;
  onMoreOpenChange?: (open: boolean) => void;
}) {
  const t = useTranslations("App.Channels");
  const showPin = Boolean(showPinButton && onPin);
  const showCopyLink = Boolean(showCopyLinkButton && onCopyLink);
  const showCopy = Boolean(showCopyButton && onCopy);
  const showDelete = Boolean(showDeleteButton && onDelete);
  const showMore =
    collapseSecondary &&
    (showPin ||
      showCopyLink ||
      Boolean(onSendToSelf) ||
      Boolean(onReplyPrivately) ||
      Boolean(onSaveForLater) ||
      showCopy ||
      showDelete);
  const reactedEmojis = readerReactedEmojis(message);

  return (
    <>
      {onToggleReaction ? (
        <>
          {quickReactions.map((emoji) => {
            const shortcode = getEmojiShortcodeName(emoji);
            const reacted = reactedEmojis.has(emoji);

            return (
              <Button
                key={emoji}
                type="button"
                variant="ghost"
                size="icon"
                className={cn(
                  "group/quick-reaction size-10 rounded-full text-sm md:size-8",
                  reacted && "bg-muted hover:bg-quinary",
                )}
                title={
                  shortcode
                    ? `:${shortcode}:`
                    : t("Reactions.toggle", { emoji })
                }
                aria-label={t("Reactions.toggle", { emoji })}
                aria-pressed={reacted}
                onClick={() => {
                  onToggleReaction(message, emoji);
                }}
              >
                {/* Only the glyph grows, so the hover circle keeps its size. */}
                <span
                  aria-hidden
                  className="transition-transform duration-100 ease-out motion-safe:group-hover/quick-reaction:scale-115"
                >
                  {emoji}
                </span>
              </Button>
            );
          })}
          <EmojiPicker
            title={t("Reactions.add")}
            ariaLabel={t("Reactions.add")}
            align="end"
            triggerClassName="size-10 rounded-full md:size-8"
            onPick={(emoji) => {
              onToggleReaction(message, emoji);
            }}
          />
        </>
      ) : null}
      {showEditButton && onEdit ? (
        <Button
          type="button"
          variant="ghost"
          size="icon"
          className="size-10 rounded-full md:size-8"
          title={t("Edit.action")}
          aria-label={t("Edit.action")}
          onClick={() => {
            onEdit(message);
          }}
        >
          <Pencil className="size-4" aria-hidden />
        </Button>
      ) : null}
      {showQuoteButton && onQuote ? (
        <Button
          type="button"
          variant="ghost"
          size="icon"
          className="size-10 rounded-full md:size-8"
          title={t("Quote.action")}
          aria-label={t("Quote.action")}
          onClick={() => {
            onQuote(message);
          }}
        >
          <Quote className="size-4" aria-hidden />
        </Button>
      ) : null}
      {!collapseSecondary && showPin ? (
        <Button
          type="button"
          variant="ghost"
          size="icon"
          className="size-10 rounded-full md:size-8"
          title={isPinned ? t("PinnedMessages.unpin") : t("PinnedMessages.pin")}
          aria-label={
            isPinned ? t("PinnedMessages.unpin") : t("PinnedMessages.pin")
          }
          onClick={() => {
            onPin?.(message);
          }}
        >
          {isPinned ? (
            <PinOff className="size-4" aria-hidden />
          ) : (
            <Pin className="size-4" aria-hidden />
          )}
        </Button>
      ) : null}
      {!collapseSecondary && showCopy ? (
        <Button
          type="button"
          variant="ghost"
          size="icon"
          className="size-10 rounded-full md:size-8"
          title={t("Copy.action")}
          aria-label={t("Copy.action")}
          onClick={() => {
            onCopy?.();
          }}
        >
          <Copy className="size-4" aria-hidden />
        </Button>
      ) : null}
      {showThreadButton && onOpenThread ? (
        <Button
          type="button"
          variant="ghost"
          size="icon"
          className="size-10 rounded-full md:size-8"
          title={t("Thread.open")}
          aria-label={t("Thread.open")}
          onClick={() => {
            onOpenThread(message);
          }}
        >
          <MessageCircle className="size-4" aria-hidden />
        </Button>
      ) : null}
      {!collapseSecondary && showDelete ? (
        <Button
          type="button"
          variant="ghost"
          size="icon"
          className="text-destructive hover:text-destructive size-10 rounded-full md:size-8"
          title={t("Message.delete")}
          aria-label={t("Message.delete")}
          onClick={() => {
            onDelete?.(message);
          }}
        >
          <Trash2 className="size-4" aria-hidden />
        </Button>
      ) : null}
      {showMore ? (
        <DropdownMenu onOpenChange={onMoreOpenChange}>
          <DropdownMenuTrigger asChild>
            <Button
              type="button"
              variant="ghost"
              size="icon"
              className="size-10 rounded-full md:size-8"
              title={t("Actions.overflow")}
              aria-label={t("Actions.overflow")}
            >
              <Ellipsis className="size-4" aria-hidden />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-48">
            {showPin ? (
              <DropdownMenuItem
                onSelect={() => {
                  onPin?.(message);
                }}
              >
                {isPinned ? (
                  <PinOff className="size-4" aria-hidden />
                ) : (
                  <Pin className="size-4" aria-hidden />
                )}
                {isPinned ? t("PinnedMessages.unpin") : t("PinnedMessages.pin")}
              </DropdownMenuItem>
            ) : null}
            {showCopyLink ? (
              <DropdownMenuItem
                onSelect={() => {
                  onCopyLink?.();
                }}
              >
                <Link2 className="size-4" aria-hidden />
                {t("Copy.link")}
              </DropdownMenuItem>
            ) : null}
            {onReplyPrivately ? (
              <DropdownMenuItem
                onSelect={() => {
                  onReplyPrivately();
                }}
              >
                <MessageSquareLock className="size-4" aria-hidden />
                {t("ReplyPrivately.action")}
              </DropdownMenuItem>
            ) : null}
            {onSendToSelf ? (
              <DropdownMenuItem
                onSelect={() => {
                  onSendToSelf();
                }}
              >
                <Send className="size-4" aria-hidden />
                {t("Copy.sendToSelf")}
              </DropdownMenuItem>
            ) : null}
            {onSaveForLater ? (
              <DropdownMenuItem
                onSelect={() => {
                  onSaveForLater();
                }}
              >
                <Bookmark className="size-4" aria-hidden />
                {t("SavedMessages.save")}
              </DropdownMenuItem>
            ) : null}
            {showCopy ? (
              <DropdownMenuItem
                onSelect={() => {
                  onCopy?.();
                }}
              >
                <Copy className="size-4" aria-hidden />
                {t("Copy.action")}
              </DropdownMenuItem>
            ) : null}
            {showDelete ? (
              <DropdownMenuItem
                variant="destructive"
                onSelect={() => {
                  onDelete?.(message);
                }}
              >
                <Trash2 className="size-4" aria-hidden />
                {t("Message.delete")}
              </DropdownMenuItem>
            ) : null}
          </DropdownMenuContent>
        </DropdownMenu>
      ) : null}
    </>
  );
}

// On the row's top edge, as in Slack and the Apple client: the same spot at
// every row height, instead of hanging below a one-line row.
//
// How far above that edge depends on what the row starts with, because the
// text now runs the full width and the pill covers whatever it sits on.
//
// A row with a name-and-time header has an empty lane waiting for it. The
// header is short and left-aligned, so its right half holds nothing, and the
// pill parked there hides no words at all — it only has to clear the first
// line of the body, which a quarter of its height does.
//
// A continuation has no header to sit on, so it lifts three quarters clear
// and covers the tail of the line above instead — one you have finished
// reading, rather than the first line of the message you are pointing at. The
// quarter left behind is what keeps it attached to its own row.
//
// A header carrying Jev's tags has no empty lane either. It lifts all the
// way, its bottom on the row's top edge: three quarters would still cover
// the top of the tags and their actions.
const MESSAGE_ACTIONS_PILL_CLASS =
  "border-border bg-background absolute top-0 right-2 items-center gap-0.5 rounded-full border p-0.5 shadow-sm";

/** Where the pill rides, by what the row leads with. See the class above. */
function messageActionsPillLiftClass(
  lead: "header" | "continuation" | "tags",
): string {
  if (lead === "tags") return "-translate-y-full";
  return lead === "continuation" ? "-translate-y-3/4" : "-translate-y-1/4";
}

// Debounce the reveal: scrolling drags a stationary pointer across row after
// row, and an instant pill flashes at each one. The delay only applies while
// the row is hovered, so leaving clears it with no delay and the pill goes
// straight out. pointer-events rides the same transition (discrete, so it
// flips mid-fade) — an invisible pill covering the row above must not take
// clicks during the wait.
const MESSAGE_ACTIONS_PILL_REVEAL_DELAY_CLASS =
  "[@media(hover:hover)]:group-hover:delay-200";

function MessageActions({
  message,
  onToggleReaction,
  onOpenThread,
  onQuote,
  onPin,
  onCopy,
  onCopyLink,
  onSendToSelf,
  onReplyPrivately,
  onSaveForLater,
  onEdit,
  onDelete,
  showThreadButton,
  showQuoteButton,
  showPinButton,
  isPinned,
  showCopyButton,
  showCopyLinkButton,
  showEditButton,
  showDeleteButton,
  lead,
}: {
  message: ChatRoomMessage;
  onToggleReaction?: (message: ChatRoomMessage, emoji: string) => void;
  onOpenThread?: (message: ChatRoomMessage) => void;
  onQuote?: (message: ChatRoomMessage) => void;
  onPin?: (message: ChatRoomMessage) => void;
  onCopy?: () => void;
  onCopyLink?: () => void;
  /** Absent when the message cannot be sent to the Self Direct. */
  onSendToSelf?: () => void;
  /** Absent unless another member wrote the message in a Channel. */
  onReplyPrivately?: () => void;
  /** Absent for a message that is not stored yet. */
  onSaveForLater?: () => void;
  onEdit?: (message: ChatRoomMessage) => void;
  onDelete?: (message: ChatRoomMessage) => void;
  showThreadButton: boolean;
  showQuoteButton: boolean;
  showPinButton: boolean;
  isPinned: boolean;
  showCopyButton: boolean;
  showCopyLinkButton: boolean;
  showEditButton: boolean;
  showDeleteButton: boolean;
  /**
   * What the row's first line holds, which sets how far the pill lifts.
   * "continuation": no header on the row, so the pill has no empty lane to
   * park in.
   */
  lead: "header" | "continuation" | "tags";
}) {
  const [moreOpen, setMoreOpen] = useState(false);
  const frequentlyUsedEmojis = useFrequentlyUsedEmojis();
  const liveQuickReactions = resolveQuickReactions(
    frequentlyUsedEmojis,
    HOVER_QUICK_REACTION_COUNT,
  );
  // A reaction re-ranks the list. Hold the order the pointer found until it
  // leaves the pill, so the emojis never shift under it.
  const [heldQuickReactions, setHeldQuickReactions] = useState<
    readonly string[] | null
  >(null);

  function holdQuickReactionOrder() {
    setHeldQuickReactions((held) => held ?? liveQuickReactions);
  }

  return (
    <div
      data-message-actions="hover"
      className={cn(
        MESSAGE_ACTIONS_PILL_CLASS,
        messageActionsPillLiftClass(lead),
        "hidden transition-[opacity,pointer-events] transition-discrete focus-within:opacity-100 [@media(hover:hover)]:pointer-events-none [@media(hover:hover)]:flex [@media(hover:hover)]:opacity-0 [@media(hover:hover)]:group-hover:opacity-100",
        MESSAGE_ACTIONS_PILL_REVEAL_DELAY_CLASS,
        // One floating layer at a time: the tag editor's popover opens
        // beside the pill, so the pill steps away while it is open.
        "group-has-[[data-testid=message-signal-edit][data-state=open]]:invisible",
        // The upper half covers the row above, and an opacity-0 pill still
        // takes clicks, so it takes the pointer only on row hover or focus.
        // Not while More is open: Radix makes the page inert, and an explicit
        // auto would let the click that closes the menu also hit the pill.
        moreOpen
          ? "[@media(hover:hover)]:opacity-100"
          : "focus-within:pointer-events-auto [@media(hover:hover)]:group-hover:pointer-events-auto",
      )}
      onPointerEnter={holdQuickReactionOrder}
      onPointerLeave={() => {
        setHeldQuickReactions(null);
      }}
    >
      <SokoBotChainBadge metadata={message.metadata} />
      <SokoBotFeedbackButtons
        message={message}
        buttonClassName="size-10 rounded-full md:size-8"
      />
      <MessageActionControls
        message={message}
        quickReactions={heldQuickReactions ?? liveQuickReactions}
        onToggleReaction={onToggleReaction}
        onOpenThread={onOpenThread}
        onQuote={onQuote}
        onPin={onPin}
        onCopy={onCopy}
        onCopyLink={onCopyLink}
        onSendToSelf={onSendToSelf}
        onReplyPrivately={onReplyPrivately}
        onSaveForLater={onSaveForLater}
        onEdit={onEdit}
        onDelete={onDelete}
        showThreadButton={showThreadButton}
        showQuoteButton={showQuoteButton}
        showPinButton={showPinButton}
        isPinned={isPinned}
        showCopyButton={showCopyButton}
        showCopyLinkButton={showCopyLinkButton}
        showEditButton={showEditButton}
        showDeleteButton={showDeleteButton}
        collapseSecondary
        onMoreOpenChange={setMoreOpen}
      />
    </div>
  );
}

const SHEET_SWIPE_DISMISS_PX = 80;
const SHEET_SWIPE_DRAG_START_PX = 8;

function isSheetSwipeInteractiveTarget(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false;
  return Boolean(
    target.closest(
      "button, a, input, textarea, [role='button'], [data-slot='popover-content']",
    ),
  );
}

function useBottomSheetSwipeDismiss(
  open: boolean,
  onDismiss: () => void,
): {
  setContentRef: (node: HTMLDivElement | null) => void;
  resetSwipe: () => void;
  swipeHandlers: {
    onPointerDown: (event: ReactPointerEvent<HTMLDivElement>) => void;
    onPointerMove: (event: ReactPointerEvent<HTMLDivElement>) => void;
    onPointerUp: (event: ReactPointerEvent<HTMLDivElement>) => void;
    onPointerCancel: (event: ReactPointerEvent<HTMLDivElement>) => void;
  };
} {
  const contentRef = useRef<HTMLDivElement | null>(null);
  const dragRef = useRef<{
    pointerId: number | null;
    startY: number;
    dragging: boolean;
    dismissing: boolean;
  }>({
    pointerId: null,
    startY: 0,
    dragging: false,
    dismissing: false,
  });

  const resetTransform = useCallback(() => {
    const el = contentRef.current;
    if (!el) return;
    el.style.transform = "";
    el.style.transition = "";
  }, []);

  const resetSwipe = useCallback(() => {
    dragRef.current = {
      pointerId: null,
      startY: 0,
      dragging: false,
      dismissing: false,
    };
    resetTransform();
  }, [resetTransform]);

  const setContentRef = useCallback(
    (node: HTMLDivElement | null) => {
      if (contentRef.current && contentRef.current !== node) {
        resetTransform();
      }
      contentRef.current = node;
      if (!node) {
        dragRef.current = {
          pointerId: null,
          startY: 0,
          dragging: false,
          dismissing: false,
        };
      }
    },
    [resetTransform],
  );

  function finishPointer(event: ReactPointerEvent<HTMLDivElement>) {
    const drag = dragRef.current;
    if (drag.pointerId !== event.pointerId || drag.dismissing) return;

    const dy = Math.max(0, event.clientY - drag.startY);
    drag.pointerId = null;
    const el = contentRef.current;
    if (!el) return;

    if (drag.dragging && dy >= SHEET_SWIPE_DISMISS_PX) {
      drag.dismissing = true;
      el.style.transition = "transform 180ms ease-out";
      el.style.transform = "translateY(100%)";
      window.setTimeout(() => {
        onDismiss();
        resetTransform();
        drag.dismissing = false;
        drag.dragging = false;
      }, 180);
      return;
    }

    el.style.transition = "transform 200ms ease-out";
    el.style.transform = "translateY(0)";
    window.setTimeout(() => {
      if (!drag.dismissing) resetTransform();
    }, 200);
    drag.dragging = false;
  }

  return {
    setContentRef,
    resetSwipe,
    swipeHandlers: {
      onPointerDown(event) {
        if (!open) return;
        if (event.button !== 0) return;
        if (dragRef.current.dismissing) return;
        const fromHandle = Boolean(
          event.target instanceof Element &&
            event.target.closest("[data-sheet-swipe-handle]"),
        );
        if (!fromHandle && isSheetSwipeInteractiveTarget(event.target)) return;

        dragRef.current = {
          pointerId: event.pointerId,
          startY: event.clientY,
          dragging: false,
          dismissing: false,
        };
        event.currentTarget.setPointerCapture(event.pointerId);
      },
      onPointerMove(event) {
        const drag = dragRef.current;
        if (drag.pointerId !== event.pointerId || drag.dismissing) return;

        const dy = Math.max(0, event.clientY - drag.startY);
        if (dy > SHEET_SWIPE_DRAG_START_PX) drag.dragging = true;
        if (!drag.dragging) return;

        const el = contentRef.current;
        if (!el) return;
        el.style.transition = "none";
        el.style.transform = `translateY(${dy}px)`;
      },
      onPointerUp: finishPointer,
      onPointerCancel: finishPointer,
    },
  };
}

function TouchMessageActionsSheet({
  open,
  onOpenChange,
  message,
  onToggleReaction,
  onOpenThread,
  onQuote,
  onPin,
  onCopy,
  onCopyLink,
  onSendToSelf,
  onReplyPrivately,
  onSaveForLater,
  onEdit,
  onDelete,
  showThreadButton,
  showQuoteButton,
  showPinButton,
  isPinned,
  showCopyButton,
  showCopyLinkButton,
  showEditButton,
  showDeleteButton,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  message: ChatRoomMessage;
  onToggleReaction?: (message: ChatRoomMessage, emoji: string) => void;
  onOpenThread?: (message: ChatRoomMessage) => void;
  onQuote?: (message: ChatRoomMessage) => void;
  onPin?: (message: ChatRoomMessage) => void;
  onCopy?: () => void;
  onCopyLink?: () => void;
  /** Absent when the message cannot be sent to the Self Direct. */
  onSendToSelf?: () => void;
  /** Absent unless another member wrote the message in a Channel. */
  onReplyPrivately?: () => void;
  /** Absent for a message that is not stored yet. */
  onSaveForLater?: () => void;
  onEdit?: (message: ChatRoomMessage) => void;
  onDelete?: (message: ChatRoomMessage) => void;
  showThreadButton: boolean;
  showQuoteButton: boolean;
  showPinButton: boolean;
  isPinned: boolean;
  showCopyButton: boolean;
  showCopyLinkButton: boolean;
  showEditButton: boolean;
  showDeleteButton: boolean;
}) {
  const t = useTranslations("App.Channels");
  const [portalHost, setPortalHost] = useState<HTMLDivElement | null>(null);
  const { setContentRef, resetSwipe, swipeHandlers } =
    useBottomSheetSwipeDismiss(open, () => {
      onOpenChange(false);
    });
  const setSheetContentRef = useCallback(
    (node: HTMLDivElement | null) => {
      setContentRef(node);
      setPortalHost(node);
    },
    [setContentRef],
  );
  const handleSheetOpenChange = useCallback(
    (nextOpen: boolean) => {
      if (!nextOpen) resetSwipe();
      onOpenChange(nextOpen);
    },
    [onOpenChange, resetSwipe],
  );
  const whoReactedRows = message.reactions.flatMap((reaction) => {
    const whoReactedLabel = formatWhoReactedLabel(reaction, t);
    if (!whoReactedLabel) {
      return [];
    }
    return [{ emoji: reaction.emoji, whoReactedLabel }];
  });
  const frequentlyUsedEmojis = useFrequentlyUsedEmojis();
  const quickReactions = resolveQuickReactions(
    frequentlyUsedEmojis,
    SHEET_QUICK_REACTION_COUNT,
  );
  const reactedEmojis = readerReactedEmojis(message);

  function runAndClose(action: () => void) {
    action();
    onOpenChange(false);
  }

  return (
    <Sheet open={open} onOpenChange={handleSheetOpenChange}>
      <SheetContent
        ref={setSheetContentRef}
        side="bottom"
        showCloseButton={false}
        className="gap-0 rounded-t-2xl touch-none pb-[max(1rem,env(safe-area-inset-bottom))]"
        {...swipeHandlers}
      >
        <SheetHeader className="items-center gap-2 pt-1 pb-2">
          <div
            data-sheet-swipe-handle
            className="flex w-full cursor-grab justify-center py-3 active:cursor-grabbing"
          >
            <div
              className="bg-tertiary h-1.5 w-12 shrink-0 rounded-full"
              aria-hidden
            />
          </div>
          <SheetTitle>{t("Actions.more")}</SheetTitle>
          <SheetDescription className="sr-only">
            {t("Actions.more")}
          </SheetDescription>
        </SheetHeader>
        <div className="flex flex-wrap items-center justify-center gap-2 px-4 pb-4">
          {onToggleReaction ? (
            <>
              {quickReactions.map((emoji) => (
                <Button
                  key={emoji}
                  type="button"
                  variant="ghost"
                  size="icon"
                  className={cn(
                    "size-11 rounded-full text-xl",
                    reactedEmojis.has(emoji) && "bg-muted hover:bg-quinary",
                  )}
                  aria-label={t("Reactions.toggle", { emoji })}
                  aria-pressed={reactedEmojis.has(emoji)}
                  onClick={() => {
                    runAndClose(() => {
                      onToggleReaction(message, emoji);
                    });
                  }}
                >
                  <span aria-hidden>{emoji}</span>
                </Button>
              ))}
              <EmojiPicker
                title={t("Reactions.add")}
                ariaLabel={t("Reactions.add")}
                align="center"
                triggerClassName="size-11 rounded-full"
                portalContainer={portalHost}
                onPick={(emoji) => {
                  runAndClose(() => {
                    onToggleReaction(message, emoji);
                  });
                }}
              />
            </>
          ) : null}
          <SokoBotFeedbackButtons
            message={message}
            buttonClassName="size-11 rounded-full"
          />
        </div>
        {whoReactedRows.length > 0 ? (
          <ul
            aria-label={t("Reactions.whoReactedList")}
            className="border-border space-y-2 border-t px-4 py-3"
          >
            {whoReactedRows.map((row) => (
              <li key={row.emoji} className="flex items-start gap-2 text-sm">
                <span className="text-base leading-none" aria-hidden>
                  {row.emoji}
                </span>
                <span className="text-muted-foreground min-w-0 flex-1">
                  {row.whoReactedLabel}
                </span>
              </li>
            ))}
          </ul>
        ) : null}
        <div className="border-border flex flex-col gap-1 border-t px-2 py-2">
          {showEditButton && onEdit ? (
            <Button
              type="button"
              variant="ghost"
              className="h-11 justify-start gap-3 px-3"
              onClick={() => {
                runAndClose(() => {
                  onEdit(message);
                });
              }}
            >
              <Pencil className="size-4 shrink-0" aria-hidden />
              {t("Edit.action")}
            </Button>
          ) : null}
          {showQuoteButton && onQuote ? (
            <Button
              type="button"
              variant="ghost"
              className="h-11 justify-start gap-3 px-3"
              onClick={() => {
                runAndClose(() => {
                  onQuote(message);
                });
              }}
            >
              <Quote className="size-4 shrink-0" aria-hidden />
              {t("Quote.action")}
            </Button>
          ) : null}
          {showPinButton && onPin ? (
            <Button
              type="button"
              variant="ghost"
              className="h-11 justify-start gap-3 px-3"
              onClick={() => {
                runAndClose(() => {
                  onPin(message);
                });
              }}
            >
              {isPinned ? (
                <PinOff className="size-4 shrink-0" aria-hidden />
              ) : (
                <Pin className="size-4 shrink-0" aria-hidden />
              )}
              {isPinned ? t("PinnedMessages.unpin") : t("PinnedMessages.pin")}
            </Button>
          ) : null}
          {showCopyLinkButton && onCopyLink ? (
            <Button
              type="button"
              variant="ghost"
              className="h-11 justify-start gap-3 px-3"
              onClick={() => {
                runAndClose(onCopyLink);
              }}
            >
              <Link2 className="size-4 shrink-0" aria-hidden />
              {t("Copy.link")}
            </Button>
          ) : null}
          {onReplyPrivately ? (
            <Button
              type="button"
              variant="ghost"
              className="h-11 justify-start gap-3 px-3"
              onClick={() => {
                runAndClose(onReplyPrivately);
              }}
            >
              <MessageSquareLock className="size-4 shrink-0" aria-hidden />
              {t("ReplyPrivately.action")}
            </Button>
          ) : null}
          {onSendToSelf ? (
            <Button
              type="button"
              variant="ghost"
              className="h-11 justify-start gap-3 px-3"
              onClick={() => {
                runAndClose(onSendToSelf);
              }}
            >
              <Send className="size-4 shrink-0" aria-hidden />
              {t("Copy.sendToSelf")}
            </Button>
          ) : null}
          {onSaveForLater ? (
            <Button
              type="button"
              variant="ghost"
              className="h-11 justify-start gap-3 px-3"
              onClick={() => {
                runAndClose(onSaveForLater);
              }}
            >
              <Bookmark className="size-4 shrink-0" aria-hidden />
              {t("SavedMessages.save")}
            </Button>
          ) : null}
          {showCopyButton && onCopy ? (
            <Button
              type="button"
              variant="ghost"
              className="h-11 justify-start gap-3 px-3"
              onClick={() => {
                runAndClose(onCopy);
              }}
            >
              <Copy className="size-4 shrink-0" aria-hidden />
              {t("Copy.action")}
            </Button>
          ) : null}
          {showThreadButton && onOpenThread ? (
            <Button
              type="button"
              variant="ghost"
              className="h-11 justify-start gap-3 px-3"
              onClick={() => {
                runAndClose(() => {
                  onOpenThread(message);
                });
              }}
            >
              <MessageCircle className="size-4 shrink-0" aria-hidden />
              {t("Thread.open")}
            </Button>
          ) : null}
          {showDeleteButton && onDelete ? (
            <Button
              type="button"
              variant="ghost"
              className="text-destructive hover:text-destructive h-11 justify-start gap-3 px-3"
              onClick={() => {
                runAndClose(() => {
                  onDelete(message);
                });
              }}
            >
              <Trash2 className="size-4 shrink-0" aria-hidden />
              {t("Message.delete")}
            </Button>
          ) : null}
        </div>
      </SheetContent>
    </Sheet>
  );
}

/**
 * Header (next to name): min width so spinner → check → time does not nudge.
 * Continuation gutter matches the avatar rail (`w-8`); icons only — no min-w.
 */
const OUTBOUND_HEADER_MARK_CLASS =
  "text-muted-foreground inline-flex min-w-11 items-center justify-start leading-none";
const OUTBOUND_GUTTER_MARK_CLASS =
  "text-muted-foreground inline-flex items-center justify-center leading-none";

/**
 * Left rail shared by avatar and continuation spacer so body text lines up.
 * Continuations omit wall-clock time (header of the 5‑min group is enough);
 * only outbound delivery marks may appear here.
 */
const MESSAGE_LEFT_RAIL_CLASS =
  "flex w-8 min-w-8 max-w-8 shrink-0 justify-center overflow-visible pt-0.5";

/**
 * Timestamp slot for classic outbound:
 * - Header (`reserveHeaderWidth`): pending before delay = wall-clock; after =
 *   spinner; confirm may show check; settled = wall-clock.
 * - Gutter (`!reserveHeaderWidth`): marks only (spinner / fail / check) — never
 *   wall-clock (group header time is enough on continuation rows).
 * - Failed: alert immediately in both places.
 *
 * Settled wall-clock uses only the caller's className so color/size match
 * pre-outbound message chrome (muted meta, not body foreground).
 */
function MessageTimeOrOutboundStatus({
  createdAt,
  outboundStatus,
  showSentTick = false,
  className,
  /** Header next to name (true) vs continuation left gutter (false). */
  reserveHeaderWidth = true,
  outboundErrorMessage,
  outboundContentLength = 0,
}: {
  createdAt: Date | string;
  outboundStatus: OutboundDeliveryStatus | null;
  showSentTick?: boolean;
  className?: string;
  reserveHeaderWidth?: boolean;
  outboundErrorMessage?: string | null;
  outboundContentLength?: number;
}) {
  const t = useTranslations("App.Channels");
  const pending = outboundStatus === "pending";
  const [spinnerReady, setSpinnerReady] = useState(
    () => pending && shouldShowOutboundPendingSpinner(createdAt),
  );
  const pendingSpinnerDelay = useCallback((): number | "immediate" | null => {
    if (!pending) {
      setSpinnerReady(false);
      return null;
    }
    const remaining =
      OUTBOUND_PENDING_SPINNER_DELAY_MS - outboundPendingAgeMs(createdAt);
    if (remaining <= 0) return "immediate";
    setSpinnerReady(false);
    return remaining;
  }, [createdAt, pending]);
  useTimeout(() => setSpinnerReady(true), pendingSpinnerDelay);
  const showPendingSpinner = pending && spinnerReady;
  const sentFading = useOutboundSentTickFade(showSentTick, createdAt);
  const isGutter = !reserveHeaderWidth;
  const markClass = reserveHeaderWidth
    ? OUTBOUND_HEADER_MARK_CLASS
    : OUTBOUND_GUTTER_MARK_CLASS;
  // Smaller icon in the narrow continuation gutter.
  const iconClass = reserveHeaderWidth ? "size-3" : "size-2.5";

  if (outboundStatus === "pending") {
    if (!showPendingSpinner) {
      // Fast path: header keeps wall-clock; gutter stays empty.
      if (isGutter) {
        return null;
      }
      return <MessageWallClockTime value={createdAt} className={className} />;
    }
    return (
      <span
        className={cn(markClass, className)}
        role="img"
        data-testid="outbound-delivery-pending"
        title={t("Outbound.sending")}
        aria-label={t("Outbound.sending")}
      >
        <OutboundPendingSpinner className={iconClass} />
      </span>
    );
  }

  if (outboundStatus === "failed") {
    const failedLabel = formatRoomComposerTooLongFailure(
      outboundErrorMessage,
      outboundContentLength,
      t,
    );
    return (
      <span
        className={cn(markClass, "text-destructive", className)}
        role="img"
        data-testid="outbound-delivery-failed-icon"
        title={failedLabel}
        aria-label={failedLabel}
      >
        <AlertCircle
          className={cn(iconClass, "text-destructive")}
          aria-hidden
        />
      </span>
    );
  }

  if (showSentTick) {
    return (
      <span
        className={cn(markClass, className)}
        role="img"
        data-testid="outbound-delivery-sent"
        title={t("Outbound.sent")}
        aria-label={t("Outbound.sent")}
      >
        <Check
          className={cn(
            iconClass,
            "text-muted-foreground transition-opacity duration-500 ease-out",
            sentFading ? "opacity-0" : "opacity-100",
          )}
          aria-hidden
          strokeWidth={2.5}
        />
      </span>
    );
  }

  // Settled: wall-clock only on the header; gutter stays empty.
  if (isGutter) {
    return null;
  }
  return <MessageWallClockTime value={createdAt} className={className} />;
}

/**
 * A reply that did not finish, said in place of it. The cause is not shown
 * for generic failures: the shell does not carry one the reader can act on. "Your message is saved"
 * only when the shell names the message it answers, which Core keeps.
 */
function FailedMentionCard({
  name,
  metadata,
  isSokoBot,
  onRetryMention,
}: {
  name: string;
  metadata: unknown;
  isSokoBot: boolean;
  onRetryMention?: () => void;
}) {
  const t = useTranslations("App.Channels");
  const tFailure = useTranslations("Components.SokoBotTurnFailure");
  const saved = readFailedMentionShellTarget(metadata) !== null;
  const failure =
    metadata && typeof metadata === "object" && "mention_failure" in metadata
      ? metadata.mention_failure
      : null;
  const failureKind =
    failure && typeof failure === "object" && "kind" in failure
      ? failure.kind
      : null;
  const budgetExceeded = failureKind === "ai_budget_exceeded";
  // A Coworker answering from its owner's computer (`sokosumi runtime serve`).
  const runtime =
    failureKind === "runtime_offline"
      ? { title: "offline", body: "offlineBody" }
      : failureKind === "runtime_interrupted"
        ? { title: "interrupted", body: "interruptedBody" }
        : failureKind === "runtime_owner_only"
          ? { title: "failed", body: "ownerOnly" }
          : failureKind === "runtime_failed"
            ? { title: "failed", body: "agentFailedBody" }
            : null;
  const showGeneric =
    isSokoBot && !budgetExceeded && failureKind !== "turn_cancelled";
  if (runtime) {
    // A started turn may have run, and owner-only is not a failure to retry.
    const retry =
      failureKind === "runtime_offline" ? onRetryMention : undefined;
    return (
      <div
        className="border-border flex w-fit max-w-full flex-col gap-1 rounded-lg border px-3 py-2"
        data-testid="coworker-mention-failed"
        data-failure-kind={failureKind}
        role="status"
      >
        <p className="text-foreground flex items-center gap-1.5 text-sm font-medium">
          <CircleAlert
            aria-hidden
            className="text-muted-foreground size-4 shrink-0"
          />
          {t(`MentionStatus.${runtime.title}`, { name })}
        </p>
        <p className="text-muted-foreground text-sm">
          {t(`MentionStatus.${runtime.body}`, { name })}
        </p>
        {retry ? (
          <button
            type="button"
            className="text-foreground press w-fit text-sm font-medium underline underline-offset-4"
            data-testid="coworker-mention-retry"
            onClick={retry}
          >
            {t("MentionStatus.retry")}
          </button>
        ) : null}
      </div>
    );
  }
  return (
    <div
      className="border-border flex w-fit max-w-full flex-col gap-1 rounded-lg border px-3 py-2"
      data-testid="coworker-mention-failed"
      role="status"
    >
      <p className="text-foreground flex items-center gap-1.5 text-sm font-medium">
        <CircleAlert
          aria-hidden
          className="text-semantic-destructive size-4 shrink-0"
        />
        {t("MentionStatus.failed", { name })}
      </p>
      <p className="text-muted-foreground text-sm">
        {budgetExceeded
          ? tFailure("aiBudgetExceeded")
          : showGeneric
            ? tFailure("generic")
            : saved
              ? t("MentionStatus.failedSaved")
              : t("MentionStatus.failedBody")}
        {showGeneric && saved ? ` ${tFailure("messageSaved")}` : null}
      </p>
      {onRetryMention ? (
        <button
          type="button"
          className="text-foreground press w-fit text-sm font-medium underline underline-offset-4"
          data-testid="coworker-mention-retry"
          onClick={onRetryMention}
        >
          {t("MentionStatus.retry")}
        </button>
      ) : null}
    </div>
  );
}

function OutboundFailedActions({
  message,
  onRetryOutbound,
  onRemoveOutbound,
}: {
  message: ChatRoomMessage;
  onRetryOutbound?: (message: ChatRoomMessage) => void;
  onRemoveOutbound?: (message: ChatRoomMessage) => void;
}) {
  const t = useTranslations("App.Channels");
  const failedLabel = formatRoomComposerTooLongFailure(
    readOutboundErrorMessage(message),
    message.content.length,
    t,
  );
  return (
    <div
      className="text-muted-foreground flex w-fit max-w-full flex-wrap items-center gap-x-2 gap-y-1 pt-0.5 text-xs"
      data-testid="outbound-delivery-failed"
    >
      <span className="text-destructive" title={failedLabel}>
        {failedLabel}
      </span>
      {onRetryOutbound ? (
        <button
          type="button"
          className="text-foreground press underline underline-offset-4 font-medium"
          onClick={() => onRetryOutbound(message)}
        >
          {t("Outbound.retry")}
        </button>
      ) : null}
      {onRemoveOutbound ? (
        <button
          type="button"
          className="text-foreground press underline underline-offset-4 font-medium"
          onClick={() => onRemoveOutbound(message)}
        >
          {t("Outbound.remove")}
        </button>
      ) : null}
    </div>
  );
}

/** A sender's face: the Soko Bot orb when it has no photo, else the avatar. */
function SenderFace({
  sender,
  orbSize,
  className,
  fallbackClassName,
  monogram = false,
  live = false,
  streaming = false,
}: {
  sender: MessageSenderProfile;
  /** A Soko Bot's newest message: its avatar is the live one. */
  live?: boolean;
  /** The reply is still being written. */
  streaming?: boolean;
  /** Rendered pixels for the orb: twice the CSS size, for dense screens. */
  orbSize: number;
  className: string;
  fallbackClassName: string;
  /** One initial instead of two, for faces too small to fit both. */
  monogram?: boolean;
}) {
  if (live && sender.kind === "sokoBot" && sender.avatarCode) {
    return (
      <BotFace
        imageUrl={sender.image}
        seed={sender.avatarSeed ?? ""}
        avatarCode={sender.avatarCode}
        avatarState={streaming ? "working" : "idle"}
        avatarSize={orbSize / 2}
        // A live avatar is a picture, never the orb, so it gets no ring.
        className={className}
      />
    );
  }
  if (sender.kind === "sokoBot" && sender.avatarSeed && !sender.image) {
    return (
      <AuroraOrb
        seed={sender.avatarSeed}
        size={orbSize}
        alt=""
        className={cn("ring-border ring-1", className)}
      />
    );
  }
  return (
    <Avatar className={className}>
      <AvatarImage src={sender.image ?? undefined} alt="" />
      <AvatarFallback className={fallbackClassName}>
        {getInitials(sender.name).slice(0, monogram ? 1 : 2)}
      </AvatarFallback>
    </Avatar>
  );
}

/**
 * The bar under a thread parent: who replied, how many replies (or how many
 * are new to this reader), and how long ago the last one landed. Its name is
 * the count alone; the age is its description and the faces are decoration.
 */
function ThreadReplyBar({
  message,
  onOpenThread,
}: {
  message: ChatRoomMessage;
  onOpenThread: (message: ChatRoomMessage) => void;
}) {
  const t = useTranslations("App.Channels");
  const format = useFormatter();
  // Ticks, so a memoised row does not read "4m ago" for an hour.
  const now = useNow({ updateInterval: 60_000 });
  const ageId = useId();
  // Absent on realtime payloads, which are not addressed to one viewer.
  const unreadReplyCount = message.threadUnreadReplyCount ?? 0;
  // Who replied, in the order they joined; the parent author only if they
  // replied, since the row already shows them. Absent on messages the client
  // built itself and on cached transcripts.
  const faces = message.threadRepliers ?? [];
  const countLabel =
    unreadReplyCount > 0
      ? t("Thread.newReplyCount", { count: unreadReplyCount })
      : t("Thread.replyCount", { count: message.threadReplyCount });

  return (
    <button
      type="button"
      data-slot="thread-reply-bar"
      data-unread={unreadReplyCount > 0 ? "true" : undefined}
      aria-label={countLabel}
      aria-describedby={message.threadLastReplyAt ? ageId : undefined}
      className={cn(
        "text-foreground press underline-offset-4 mx-0.5 mt-1 inline-flex min-h-9 items-center gap-1.5 rounded-md px-1 py-0.5 text-xs font-medium sm:mt-1 sm:min-h-0",
        // The bar is where focus lands when its thread closes, so its ring
        // must show whole. The content column's `overflow-x-clip` cuts
        // anything left of its edge: `mx-0.5` keeps the box, and its 2px
        // ring, inside the column; `px-1 py-0.5` keep the faces clear of
        // it. Bespoke-chip ring (DESIGN.md, Focus rings); `outline-hidden`
        // keeps a mark in forced colors.
        "outline-hidden focus-visible:ring-2 focus-visible:ring-ring focus-visible:inset-ring-1 focus-visible:inset-ring-ring",
        // Unread reads as a bar, not a badge: the tint plus an inset left
        // rule gives the count an edge to sit against without adding a
        // second mark to a row that already carries reactions. The rule
        // has no colour of its own, so it follows the text, hover too.
        // `-quaternary` and `-variant` are the sidebar mention pill's pair:
        // the `-quinary` tint sat 6% above the dark background and read as
        // a faint outline round cramped text, not as a bar.
        // The painted bar keeps the plain state's `mx-0.5` for the same
        // reason: a negative margin would push the rule and the rounded edge
        // into the column's clip.
        unreadReplyCount > 0 &&
          "bg-quinary text-foreground rounded-lg px-2.5 py-1 font-semibold shadow-[inset_2px_0_0]",
      )}
      onClick={() => onOpenThread(message)}
    >
      {faces.length > 0 ? (
        <span aria-hidden className="flex -space-x-1">
          {faces.map((face, index) => {
            const profile = senderProfile(face);
            return (
              <span
                key={
                  profile.kind === "unknown"
                    ? `unknown-${index}`
                    : `${profile.kind}:${profile.id}`
                }
                data-testid="thread-replier-face"
                className="relative inline-flex size-4 shrink-0"
                style={{ zIndex: faces.length - index }}
              >
                <SenderFace
                  sender={profile}
                  orbSize={32}
                  // A hairline in the page colour keeps overlapping faces
                  // apart; any thicker reads as a halo on the tinted bar.
                  className="ring-background size-4 ring-1"
                  // Grey like the read-receipt faces, not the bar's link blue.
                  fallbackClassName="bg-muted text-muted-foreground text-2xs"
                  monogram
                />
              </span>
            );
          })}
        </span>
      ) : null}
      {/* Underline on the count and age only: on the button it ran under
          the "·" too, which read as a third link. */}
      <span className="underline">{countLabel}</span>
      {message.threadLastReplyAt ? (
        <>
          <span aria-hidden className="text-muted-foreground font-normal">
            ·
          </span>
          <span
            id={ageId}
            className="text-muted-foreground font-normal underline"
          >
            {format.relativeTime(message.threadLastReplyAt, {
              now,
              style: "narrow",
            })}
          </span>
        </>
      ) : null}
    </button>
  );
}

function MessageMetaFooter({
  message,
  onToggleReaction,
  onOpenThread,
  showThreadButton,
  isDeleted,
}: {
  message: ChatRoomMessage;
  onToggleReaction?: (message: ChatRoomMessage, emoji: string) => void;
  onOpenThread?: (message: ChatRoomMessage) => void;
  showThreadButton: boolean;
  isDeleted: boolean;
}) {
  const t = useTranslations("App.Channels");
  const isOutboundLocal = isOutboundLocalMessage(message);

  return (
    <>
      {!isDeleted && !isOutboundLocal && message.reactions.length > 0 ? (
        <div className="flex flex-wrap gap-1.5 pt-1">
          {message.reactions.map((reaction) => {
            const whoReactedLabel = formatWhoReactedLabel(reaction, t);

            return (
              <Tooltip key={reaction.emoji}>
                <TooltipTrigger asChild>
                  <button
                    type="button"
                    onClick={
                      onToggleReaction
                        ? () => onToggleReaction(message, reaction.emoji)
                        : undefined
                    }
                    // Still shows who reacted; a read-only Direct takes no
                    // new reactions.
                    aria-disabled={onToggleReaction ? undefined : true}
                    className={cn(
                      "border-border bg-background inline-flex h-8 items-center gap-1 rounded-full border px-2.5 text-xs font-medium transition-colors sm:h-7 sm:px-2",
                      onToggleReaction && "press hover:bg-muted",
                      reaction.reactedByCurrentUser &&
                        "border-border bg-muted text-foreground",
                    )}
                    // Named by what it shows (emoji and count); pressed
                    // when tapping it again takes the reader's reaction back.
                    aria-pressed={reaction.reactedByCurrentUser}
                  >
                    <span className="text-sm leading-none">
                      {reaction.emoji}
                    </span>
                    <span>{reaction.count}</span>
                  </button>
                </TooltipTrigger>
                {whoReactedLabel ? (
                  <TooltipContent side="top" sideOffset={6}>
                    {whoReactedLabel}
                  </TooltipContent>
                ) : null}
              </Tooltip>
            );
          })}
        </div>
      ) : null}
      {showThreadButton && message.threadReplyCount > 0 && onOpenThread ? (
        <ThreadReplyBar message={message} onOpenThread={onOpenThread} />
      ) : null}
    </>
  );
}

export const ChatMessageRow = memo(function ChatMessageRow({
  message,
  coworkersById,
  coworkersBySlug,
  sokoBotsById,
  sokoBotsBySlug,
  usersById,
  usersBySlug,
  channelLinks = [],
  currentUserId,
  canOpenHumanDirect = false,
  onOpenDirectMessage,
  openingDirectParticipantKey = null,
  onToggleReaction,
  onOpenThread,
  onQuote,
  onPin,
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
  isSelfDirect = false,
  showOutboundSentTick = false,
  isEditing = false,
  editDraft = "",
  onEditDraftChange,
  onCancelEdit,
  onSaveEdit,
  isSavingEdit = false,
  isSaving = false,
  mentions = {},
  channels = [],
  showThreadButton = true,
  showQuoteButton = true,
  showPinButton = false,
  isPinned = false,
  isContinuation = false,
  isFirstOfDay = false,
  liveFace = false,
  liveFaceStreaming = false,
  newestEndsInAttachment = false,
  seenBy,
}: {
  message: ChatRoomMessage;
  coworkersById: Map<string, ChatRoomCoworkerParticipant>;
  coworkersBySlug: Map<string, ChatRoomCoworkerParticipant>;
  sokoBotsById?: Map<string, ChatRoomSokoBotParticipant>;
  sokoBotsBySlug?: Map<string, ChatRoomSokoBotParticipant>;
  usersById?: Map<string, UserMentionLookup>;
  usersBySlug?: Map<string, UserMentionLookup>;
  channelLinks?: readonly ChannelLinkTarget[];
  currentUserId?: string;
  canOpenHumanDirect?: boolean;
  onOpenDirectMessage?: (profile: ChatParticipantHoverProfile) => void;
  openingDirectParticipantKey?: string | null;
  /** Absent where the reader cannot react (a read-only Direct). */
  onToggleReaction?: (message: ChatRoomMessage, emoji: string) => void;
  onOpenThread?: (message: ChatRoomMessage) => void;
  onQuote?: (message: ChatRoomMessage) => void;
  onPin?: (message: ChatRoomMessage) => void;
  onStartEdit?: (message: ChatRoomMessage) => void;
  /** Saves a voice message's transcript; offered where `onStartEdit` is. */
  onSaveTranscript?: (message: ChatRoomMessage, transcript: string) => boolean;
  onDelete?: (message: ChatRoomMessage) => void;
  onRemoveUnfurl?: (message: ChatRoomMessage, url: string) => void;
  onRetryOutbound?: (message: ChatRoomMessage) => void;
  onRetryMention?: (message: ChatRoomMessage) => void;
  onRemoveOutbound?: (message: ChatRoomMessage) => void;
  /** Quote tap: scroll the room transcript to the quoted message. */
  onJumpToQuotedMessage?: (messageId: string) => void;
  /** Send to yourself. The room omits it inside the Self Direct. */
  onSendToSelf?: (message: ChatRoomMessage) => void;
  /** Reply privately. The room passes it only in a Channel. */
  onReplyPrivately?: (message: ChatRoomMessage) => void;
  /** Self Direct: delete copy speaks of a private note, not a shared message. */
  isSelfDirect?: boolean;
  /** Brief check in the timestamp slot after confirm (fades, then wall-clock). */
  showOutboundSentTick?: boolean;
  isEditing?: boolean;
  editDraft?: string;
  onEditDraftChange?: (value: string) => void;
  onCancelEdit?: () => void;
  /** Optional content uses the live editor value (avoids stale draft on Enter). */
  onSaveEdit?: (content?: string) => void;
  isSavingEdit?: boolean;
  /** Shows a change Core has not answered yet (a pin, an edit). */
  isSaving?: boolean;
  mentions?: Record<string, MentionRecordEntry<RoomMentionParticipant>>;
  channels?: readonly ComposerChannelOption[];
  showThreadButton?: boolean;
  showQuoteButton?: boolean;
  showPinButton?: boolean;
  isPinned?: boolean;
  /** Slack-style continuation: omit avatar / name / wall-clock (group header time is enough). */
  isContinuation?: boolean;
  /** First message of a calendar day after a day separator; omit top margin because separator already provides rhythm. */
  isFirstOfDay?: boolean;
  /**
   * This is the newest message in the transcript, the one the Seen by faces
   * land on, and its body ends in attachments. Known before the read state
   * loads, so the room kept for the faces is there from the first paint and
   * nothing moves when they arrive. Text rows never get it, so a new message
   * re-renders only the row that loses it.
   */
  newestEndsInAttachment?: boolean;
  /** The sender's avatar is live: this row heads that Soko Bot's newest group. */
  liveFace?: boolean;
  /** That group's newest reply is still being written (it may be a later row). */
  liveFaceStreaming?: boolean;
  /**
   * Seen by faces, pinned to the bottom-right of the message column. Newest
   * message only.
   */
  seenBy?: ReactNode;
}) {
  const tChat = useTranslations("App.Chat.Chat");
  const tChannels = useTranslations("App.Channels");
  const tFailure = useTranslations("Components.SokoBotTurnFailure");
  const backgroundFailure =
    message.sender.type === "sokoBot"
      ? readSokoBotBackgroundFailure(message.metadata)
      : null;
  const noticeMention = backgroundFailure
    ? /^@\S+(?= )/.exec(message.content)?.[0]
    : null;
  const router = useRouter();
  const sender = messageSender(message);
  const hoverProfile = sender.kind === "unknown" ? null : sender;
  const isOpeningDirect = hoverProfile
    ? openingDirectParticipantKey === participantDirectKey(hoverProfile)
    : false;
  const isDirectActionBusy = openingDirectParticipantKey != null;
  const isStreamOverlay = message.id.startsWith("stream:");
  const isOutboundLocal = isOutboundLocalMessage(message);
  const outboundStatus = readOutboundDeliveryStatus(message);
  const clientTurnId = readClientTurnId(message);
  // Sync registry covers the first settled paint when React tick state lags.
  const showDeliveryTick =
    showOutboundSentTick || isOutboundSentTickActive(message.id, clientTurnId);
  const isDeleted = message.deletedAt != null;
  const thoughtView = useMemo(() => {
    if (
      (message.sender.type !== "coworker" &&
        message.sender.type !== "sokoBot") ||
      isDeleted
    ) {
      return null;
    }
    return resolveCoworkerThoughtViewModel({
      content: message.content,
      isStreamOverlay,
      metadata: message.metadata,
    });
  }, [
    isDeleted,
    isStreamOverlay,
    message.content,
    message.metadata,
    message.sender.type,
  ]);
  const isThinking =
    thoughtView?.showThinkingFallback === true ||
    (thoughtView != null &&
      thoughtView.liveBeat != null &&
      message.content.trim().length === 0);
  const canQuote =
    showQuoteButton &&
    Boolean(onQuote) &&
    !isStreamOverlay &&
    !isOutboundLocal &&
    !isDeleted;
  const canPin =
    showPinButton &&
    Boolean(onPin) &&
    message.parentMessageId == null &&
    !isStreamOverlay &&
    !isOutboundLocal &&
    !isDeleted;
  const canEdit =
    Boolean(onStartEdit) &&
    Boolean(currentUserId) &&
    message.sender.type === "user" &&
    message.sender.user.id === currentUserId &&
    !isStreamOverlay &&
    !isOutboundLocal &&
    !isDeleted;
  const canDelete =
    Boolean(onDelete) &&
    Boolean(currentUserId) &&
    !isDeleted &&
    !isStreamOverlay &&
    !isOutboundLocal &&
    message.sender.type === "user" &&
    message.sender.user.id === currentUserId;
  const canRemoveUnfurl =
    Boolean(onRemoveUnfurl) &&
    Boolean(currentUserId) &&
    !isDeleted &&
    !isStreamOverlay &&
    !isOutboundLocal &&
    message.sender.type === "user" &&
    message.sender.user.id === currentUserId;
  const editedAt = message.editedAt;
  const showEdited = !isDeleted && editedAt != null;
  const showPinned = !isDeleted && isPinned;
  const quote = message.quote;
  // Faces sit in the row's bottom-right corner. Anything actually rendered
  // after the text — reactions, a thread link, an unfurl, the Soko Bot
  // footer, a failed send — already clears it, so those rows reserve
  // nothing. Unfurls and the footer are omitted once the message is deleted.
  const hasReactionRow =
    !isDeleted && !isOutboundLocal && message.reactions.length > 0;
  const hasThreadLink =
    showThreadButton &&
    !isOutboundLocal &&
    message.threadReplyCount > 0 &&
    onOpenThread != null;
  const hasUnfurlRow =
    !isDeleted &&
    ((message.unfurls ?? []).length > 0 ||
      (message.skills ?? []).length > 0 ||
      (message.resultPreviews ?? []).length > 0);
  const hasSokoBotFooter =
    !isDeleted && hasSokoBotMessageFooter(message.metadata);
  // Jev's chips land seconds after the message. They sit on the name line,
  // so the message keeps its height; a continuation has no name line and
  // draws them as a row of their own under the text.
  const hasSignals =
    !isDeleted &&
    message.signal != null &&
    (signalChips(message.signal, currentUserId).length > 0 ||
      message.signal.loopClosedAt != null);
  const hasSignalRow = hasSignals && isContinuation;
  const contentEndsTheRow =
    !isEditing &&
    !hasReactionRow &&
    !hasThreadLink &&
    !hasUnfurlRow &&
    !hasSokoBotFooter &&
    !hasSignalRow &&
    outboundStatus !== "failed";
  // An attachment row is a block: the inline reserve after it has no line to
  // share and opens one of its own, a line height the row gained only when
  // the faces arrived. The newest row instead keeps the few pixels the faces
  // overhang the attachment's own margin, from the first paint.
  const attachmentEndsTheRow =
    contentEndsTheRow && !isDeleted && endsWithAttachmentRow(message.content);
  const bodyEndsTheRow =
    seenBy != null && contentEndsTheRow && !attachmentEndsTheRow;
  const brief =
    !isDeleted && isSokoBotBriefSource(message.metadata)
      ? parseSokoBotBrief(message.content)
      : null;
  const competitorWeek =
    !isDeleted && message.sender.type === "sokoBot"
      ? readCmoCompetitorWeek(message.metadata)
      : null;
  const keepsSeenByCornerClear = newestEndsInAttachment && attachmentEndsTheRow;
  const [sheetOpen, setSheetOpen] = useState(false);
  const [deleteDialogOpen, setDeleteDialogOpen] = useState(false);
  // Neither overlay is mounted until first opened. A closed Radix dialog
  // still costs a root, a portal, and its contexts per row, and a transcript
  // carries a couple of hundred rows. Once opened it stays mounted so its
  // exit animation can run.
  const [sheetMounted, setSheetMounted] = useState(false);
  const [deleteDialogMounted, setDeleteDialogMounted] = useState(false);
  // The hover action pill and the participant hover cards only matter once
  // the pointer enters the row or focus lands inside it. Until then the row
  // renders neither, so a 200-row transcript and a jump merge skip six
  // buttons, a popover root, a dropdown root, and two hover-card roots per
  // row. The latch never resets; a hovered row keeps its chrome.
  const [interacted, setInteracted] = useState(false);
  function markInteracted() {
    if (!interacted) {
      setInteracted(true);
    }
  }
  function openSheet() {
    setSheetMounted(true);
    setSheetOpen(true);
  }
  const longPress = useLongPress(openSheet);
  const showActions =
    !isThinking && !isDeleted && !isEditing && !isOutboundLocal;
  const isDurableRoomMessage =
    !isDeleted &&
    !isThinking &&
    !isEditing &&
    !isOutboundLocal &&
    !isStreamOverlay;
  const canCopy = isDurableRoomMessage && message.content.trim().length > 0;
  const canCopyLink = isDurableRoomMessage;
  const canSendToSelf = isDurableRoomMessage && onSendToSelf != null;
  const canReplyPrivately =
    isDurableRoomMessage &&
    onReplyPrivately != null &&
    message.sender.type === "user" &&
    Boolean(currentUserId) &&
    message.sender.user.id !== currentUserId;

  function handleCopy() {
    void copyTextWithToast(message.content, {
      copySuccessMessage: tChannels("Copy.success"),
      copyErrorMessage: tChannels("Copy.error"),
    });
  }

  function handleCopyLink() {
    void copyTextWithToast(
      `${window.location.origin}${chatRoomMessageHref(message.roomId, message.id)}`,
      {
        copySuccessMessage: tChannels("Copy.linkSuccess"),
        copyErrorMessage: tChannels("Copy.linkError"),
      },
    );
  }

  function handleSendToSelf() {
    onSendToSelf?.(message);
  }

  function handleReplyPrivately() {
    onReplyPrivately?.(message);
  }

  async function handleSaveForLater() {
    const result = await saveRoomMessageAction(message.id);
    if (!result.ok) {
      toast.error(result.error.message);
      return;
    }
    toast.success(tChannels("SavedMessages.saved"), {
      action: {
        label: tChannels("SavedMessages.view"),
        onClick: () => {
          router.push(CHAT_SAVED_PATH);
        },
      },
    });
  }

  function requestDelete(_message: ChatRoomMessage) {
    setSheetOpen(false);
    setDeleteDialogMounted(true);
    setDeleteDialogOpen(true);
  }

  function confirmDelete() {
    onDelete?.(message);
    setDeleteDialogOpen(false);
  }

  // A use counts once per emoji until the message's confirmed reactions
  // change. Taps while a request is out flip a Pending reaction whose "off"
  // state is the confirmed row itself, so on/off/on records the emoji once.
  const recordedUsesRef = useRef<{
    reactions: ChatRoomMessage["reactions"];
    emojis: Set<string>;
  } | null>(null);

  // Every reaction path in the row (pill, sheet, picker, existing chips) lands
  // here, so adding one teaches the quick reactions. Removing one does not.
  const handleToggleReaction = onToggleReaction
    ? (target: ChatRoomMessage, emoji: string) => {
        if (!readerReactedEmojis(target).has(emoji)) {
          if (recordedUsesRef.current?.reactions !== target.reactions) {
            recordedUsesRef.current = {
              reactions: target.reactions,
              emojis: new Set(),
            };
          }
          if (!recordedUsesRef.current.emojis.has(emoji)) {
            recordedUsesRef.current.emojis.add(emoji);
            recordEmojiUse(emoji);
          }
        }
        onToggleReaction(target, emoji);
      }
    : undefined;

  return (
    <article
      id={`message-${message.id}`}
      data-message-id={message.id}
      aria-label={isContinuation ? sender.name : undefined}
      aria-busy={isSaving || undefined}
      className={cn(
        // Landed mark: a left rail plus a wash, drawn on ::before/::after under
        // the content (`isolate` scopes their z-index -1 to the row). Nothing
        // paints outside the row, so the scroller cannot clip it. The styling
        // itself lives in globals.css, keyed on data-search-landed.
        // pr-2, not a pill-sized gutter: the text runs the full width and the
        // action pill draws over it, as Slack's does. The pill is opaque and
        // only shows on the row under the pointer, so what it covers is the
        // end of one line of a message you are already looking at — cheaper
        // than 16rem that every row gives up forever so that one hovered row
        // has somewhere to put eight buttons.
        "group relative isolate -mx-2 flex min-w-0 max-w-full gap-3.5 overflow-x-clip rounded-md px-2 transition-colors hover:bg-accent",
        // The actions trigger is screen-reader-only, so a Tab onto it would
        // show nothing. Mark the whole row instead, the way hover does.
        "has-[[data-message-actions-trigger]:focus-visible]:bg-accent has-[[data-message-actions-trigger]:focus-visible]:ring-2 has-[[data-message-actions-trigger]:focus-visible]:ring-ring has-[[data-message-actions-trigger]:focus-visible]:ring-inset",
        showActions && TOUCH_MESSAGE_SELECT_NONE_CLASS,
        isSaving && "opacity-60",
        isContinuation
          ? "min-h-0 py-0.5"
          : isFirstOfDay
            ? "mt-0 min-h-0 pt-1 pb-0.5"
            : "mt-2 min-h-0 pt-1 pb-0.5",
      )}
      {...(showActions ? longPress : {})}
      onPointerEnter={markInteracted}
      onFocus={markInteracted}
    >
      {isContinuation ? (
        // Same width as avatar rail so continuation body lines up with header body.
        // No wall-clock: group header time covers the 5‑min burst.
        <div
          className={MESSAGE_LEFT_RAIL_CLASS}
          data-testid="message-continuation-rail"
          aria-hidden={
            outboundStatus == null && !showDeliveryTick ? true : undefined
          }
        >
          {/* Gutter: marks only (reserveHeaderWidth=false → no wall-clock). */}
          {outboundStatus != null || showDeliveryTick ? (
            <MessageTimeOrOutboundStatus
              createdAt={message.createdAt}
              outboundStatus={outboundStatus}
              showSentTick={showDeliveryTick}
              reserveHeaderWidth={false}
              outboundErrorMessage={readOutboundErrorMessage(message)}
              outboundContentLength={message.content.length}
              className="text-muted-foreground leading-none"
            />
          ) : null}
        </div>
      ) : (
        <ChatParticipantHoverCard
          profile={hoverProfile}
          side="top"
          align="start"
          // self-start: article is flex; stretch made this full row height so absolute badge sat at bottom
          className="mt-0.5 shrink-0 self-start"
          currentUserId={currentUserId}
          canOpenHumanDirect={canOpenHumanDirect}
          onOpenDirect={onOpenDirectMessage}
          isOpeningDirect={isOpeningDirect}
          isDirectActionBusy={isDirectActionBusy}
          active={interacted}
        >
          <span
            data-testid="message-sender-avatar"
            className="relative inline-flex size-8 shrink-0"
          >
            <SenderFace
              sender={sender}
              orbSize={64}
              className="size-8"
              fallbackClassName="text-xs"
              live={liveFace}
              streaming={liveFaceStreaming}
            />
          </span>
        </ChatParticipantHoverCard>
      )}
      <div
        className={cn(
          // A container, so the name line folds Jev's tags by its own width.
          "@container min-w-0 max-w-full flex-1 overflow-x-clip",
          isContinuation ? "space-y-1" : "space-y-1.5",
          // No reserve here: padding on the column shortens every line to
          // protect the one that can collide. The reserve is inline, on the
          // last line only — see SEEN_BY_INLINE_RESERVE_CLASS.
        )}
      >
        {isContinuation ? (
          // No header on a continuation; a trailing cue would sit below long bodies.
          showPinned ? (
            <MessagePinnedLabel className="block" />
          ) : null
        ) : (
          <div
            className={cn(
              // One line, with or without tags: the name truncates instead
              // of the line wrapping, so the message keeps its height when
              // Jev's tags land. A floor keeps some of the name beside a long
              // first tag. The name gives way first (shrink 1000), so a short
              // tag is never cut while the name has room to give; expanded
              // tags may wrap.
              "flex min-w-0 flex-nowrap items-baseline gap-x-2.5 gap-y-1 has-[[data-expanded]]:flex-wrap [&>:first-child]:min-w-16 [&>:first-child]:shrink-[1000]",
            )}
          >
            <ChatMessageSenderName
              sender={sender}
              currentUserId={currentUserId}
              canOpenHumanDirect={canOpenHumanDirect}
              onOpenDirect={onOpenDirectMessage}
              isOpeningDirect={isOpeningDirect}
              isDirectActionBusy={isDirectActionBusy}
              active={interacted}
            />
            <MessageTimeOrOutboundStatus
              createdAt={message.createdAt}
              outboundStatus={outboundStatus}
              showSentTick={showDeliveryTick}
              reserveHeaderWidth
              outboundErrorMessage={readOutboundErrorMessage(message)}
              outboundContentLength={message.content.length}
              className="text-muted-foreground shrink-0 text-xs leading-none whitespace-nowrap"
            />
            {showEdited && editedAt != null ? (
              <MessageEditedLabel editedAt={editedAt} />
            ) : null}
            {showPinned ? <MessagePinnedLabel /> : null}
            {hasSignals ? (
              <MessageSignalBar
                message={message}
                currentUserId={currentUserId}
                usersById={usersById}
                placement="nameLine"
              />
            ) : null}
          </div>
        )}
        <div
          className={cn(
            "text-foreground min-w-0 max-w-full wrap-anywhere [word-break:break-word] text-base leading-6 md:text-sm",
            keepsSeenByCornerClear && "pb-3",
          )}
        >
          {isDeleted ? (
            <p className="text-muted-foreground italic">
              {tChannels("Message.deleted")}
              {bodyEndsTheRow ? <SeenByInlineReserve /> : null}
            </p>
          ) : (
            <>
              {quote ? (
                <MessageQuoteBlock
                  messageId={message.id}
                  roomId={message.roomId}
                  quote={quote}
                  coworkersById={coworkersById}
                  coworkersBySlug={coworkersBySlug}
                  sokoBotsById={sokoBotsById}
                  sokoBotsBySlug={sokoBotsBySlug}
                  usersById={usersById}
                  usersBySlug={usersBySlug}
                  channelLinks={channelLinks}
                  currentUserId={currentUserId}
                  canOpenHumanDirect={canOpenHumanDirect}
                  onOpenDirectMessage={onOpenDirectMessage}
                  openingDirectParticipantKey={openingDirectParticipantKey}
                  onJumpToQuotedMessage={onJumpToQuotedMessage}
                />
              ) : null}
              {isEditing && onEditDraftChange && onCancelEdit && onSaveEdit ? (
                <MessageEditComposer
                  value={editDraft}
                  originalContent={message.content}
                  onChange={onEditDraftChange}
                  onSave={onSaveEdit}
                  onCancel={onCancelEdit}
                  isSaving={isSavingEdit}
                  mentions={mentions}
                  usersById={usersById}
                  usersBySlug={usersBySlug}
                  coworkersById={coworkersById}
                  coworkersBySlug={coworkersBySlug}
                  sokoBotsById={sokoBotsById}
                  sokoBotsBySlug={sokoBotsBySlug}
                  channels={channels}
                />
              ) : isFailedMentionThoughtShell(message.metadata) ? (
                <FailedMentionCard
                  name={sender.name}
                  metadata={message.metadata}
                  isSokoBot={message.sender.type === "sokoBot"}
                  onRetryMention={
                    onRetryMention ? () => onRetryMention(message) : undefined
                  }
                />
              ) : thoughtView?.showThinkingFallback ||
                thoughtView?.liveBeat != null ? (
                <CoworkerLiveThought
                  label={tChat("reasoning.thinking")}
                  liveBeat={thoughtView.liveBeat}
                  startedAtMs={
                    extractThoughtStartedAtMs(message.metadata) ??
                    new Date(message.createdAt).getTime()
                  }
                />
              ) : (
                <>
                  {brief ? null : (
                    <SokoBotSourceLabel metadata={message.metadata} />
                  )}
                  {thoughtView?.disclosure ? (
                    <div className="mb-1">
                      <CoworkerThoughtTrace
                        working={false}
                        headerLabel={
                          thoughtView.disclosure.durationSeconds != null
                            ? tChat("reasoning.thoughtForDuration", {
                                duration: formatThoughtDurationLabel(
                                  thoughtView.disclosure.durationSeconds,
                                ),
                              })
                            : tChat("reasoning.expandSteps")
                        }
                        bodyText={thoughtView.disclosure.text}
                        defaultExpanded={false}
                      />
                    </div>
                  ) : null}
                  {/* Send to yourself posts only a quote, so there is no body.
                      The card still ends the row, so the reserve follows it. */}
                  {brief ? (
                    <>
                      <SokoBotBriefCard
                        messageId={message.id}
                        brief={brief}
                        metadata={message.metadata}
                        createdAt={message.createdAt}
                        renderMarkdown={(content) => (
                          <ChannelMessageText
                            content={content}
                            coworkersById={coworkersById}
                            coworkersBySlug={coworkersBySlug}
                            sokoBotsById={sokoBotsById}
                            sokoBotsBySlug={sokoBotsBySlug}
                            usersById={usersById}
                            usersBySlug={usersBySlug}
                            channelLinks={channelLinks}
                            currentUserId={currentUserId}
                            canOpenHumanDirect={canOpenHumanDirect}
                            onOpenDirectMessage={onOpenDirectMessage}
                            openingDirectParticipantKey={
                              openingDirectParticipantKey
                            }
                          />
                        )}
                      />
                      {bodyEndsTheRow ? <SeenByInlineReserve /> : null}
                    </>
                  ) : competitorWeek ? (
                    <>
                      <CmoCompetitorWeekCard week={competitorWeek} />
                      {bodyEndsTheRow ? <SeenByInlineReserve /> : null}
                    </>
                  ) : backgroundFailure ? (
                    <>
                      {noticeMention ? (
                        <ChannelMessageText
                          content={noticeMention}
                          coworkersById={coworkersById}
                          coworkersBySlug={coworkersBySlug}
                          sokoBotsById={sokoBotsById}
                          sokoBotsBySlug={sokoBotsBySlug}
                          usersById={usersById}
                          usersBySlug={usersBySlug}
                          channelLinks={channelLinks}
                          currentUserId={currentUserId}
                          canOpenHumanDirect={canOpenHumanDirect}
                          onOpenDirectMessage={onOpenDirectMessage}
                          openingDirectParticipantKey={
                            openingDirectParticipantKey
                          }
                        />
                      ) : null}
                      <p>
                        {backgroundFailure.kind === "turn_deadline_exceeded"
                          ? tFailure("backgroundDeadline", {
                              title: backgroundFailure.title,
                            })
                          : `${tFailure("backgroundFailed", { title: backgroundFailure.title })} ${tFailure(backgroundFailure.kind === "ai_budget_exceeded" ? "aiBudgetExceeded" : "generic")}`}
                        {bodyEndsTheRow ? <SeenByInlineReserve /> : null}
                      </p>
                    </>
                  ) : quote && !message.content.trim() ? (
                    bodyEndsTheRow ? (
                      <SeenByInlineReserve />
                    ) : null
                  ) : (
                    <ChannelMessageBody
                      messageId={message.id}
                      embedImageLinks={!isStreamOverlay}
                      content={
                        message.sender.type === "sokoBot"
                          ? replyBesideCards(
                              message.content,
                              message.resultPreviews?.length ?? 0,
                            )
                          : message.content
                      }
                      onSaveTranscript={
                        canEdit && onSaveTranscript
                          ? (transcript) =>
                              onSaveTranscript(message, transcript)
                          : undefined
                      }
                      coworkersById={coworkersById}
                      coworkersBySlug={coworkersBySlug}
                      sokoBotsById={sokoBotsById}
                      sokoBotsBySlug={sokoBotsBySlug}
                      usersById={usersById}
                      usersBySlug={usersBySlug}
                      channelLinks={channelLinks}
                      currentUserId={currentUserId}
                      canOpenHumanDirect={canOpenHumanDirect}
                      onOpenDirectMessage={onOpenDirectMessage}
                      openingDirectParticipantKey={openingDirectParticipantKey}
                      trailing={
                        (isContinuation && showEdited && editedAt != null) ||
                        bodyEndsTheRow ? (
                          <>
                            {isContinuation &&
                            showEdited &&
                            editedAt != null ? (
                              <MessageEditedLabel
                                editedAt={editedAt}
                                className="ms-1.5 inline-flex h-6 items-center"
                              />
                            ) : null}
                            {bodyEndsTheRow ? <SeenByInlineReserve /> : null}
                          </>
                        ) : null
                      }
                    />
                  )}
                  <MessageSkillChips skills={message.skills} />
                  <MessageUnfurlList
                    unfurls={message.unfurls}
                    canRemove={canRemoveUnfurl}
                    onRemove={
                      onRemoveUnfurl
                        ? (url) => onRemoveUnfurl(message, url)
                        : undefined
                    }
                  />
                  {/* A bot's own result cards already show its Tasks. */}
                  {message.resultPreviews?.length ? null : (
                    <RoomMessageTaskLinkCards content={message.content} />
                  )}
                  <ResultPreviews
                    descriptors={message.resultPreviews ?? []}
                    source={{ roomId: message.roomId, messageId: message.id }}
                    sokoBotId={sharedSokoBotId(message.sender)}
                    renderFooter={(results) => (
                      <SokoBotMessageFooter
                        metadata={message.metadata}
                        previewedTaskIds={previewedTaskIds(results)}
                        sharedBotId={sharedSokoBotId(message.sender)}
                      />
                    )}
                  />
                  {message.sender.type === "sokoBot" ? (
                    <CmoTurnWorkCards metadata={message.metadata} />
                  ) : null}
                  {message.sender.type === "sokoBot" &&
                  message.sender.sokoBot.ownerUserId === currentUserId ? (
                    <SokoBotUncertainActions metadata={message.metadata} />
                  ) : null}
                  {hasSignalRow ? (
                    <MessageSignalBar
                      message={message}
                      currentUserId={currentUserId}
                      usersById={usersById}
                    />
                  ) : null}
                </>
              )}
            </>
          )}
        </div>
        {outboundStatus === "failed" && !isEditing ? (
          <OutboundFailedActions
            message={message}
            onRetryOutbound={onRetryOutbound}
            onRemoveOutbound={onRemoveOutbound}
          />
        ) : null}
        {!isEditing ? (
          <MessageMetaFooter
            message={message}
            onToggleReaction={handleToggleReaction}
            onOpenThread={onOpenThread}
            showThreadButton={showThreadButton && !isOutboundLocal}
            isDeleted={isDeleted}
          />
        ) : null}
      </div>
      {/* Out of the text flow, in the row's bottom-right corner. Costs the
          row no height at all, which is the whole reason it is here rather
          than trailing the last line.
          `end-2` is the action pill's own edge, so the two share a vertical
          line and the faces land in the same corner on every row. */}
      {seenBy ? (
        <div
          className={cn(
            "absolute end-2 bottom-1 z-10",
            // The usual 44px mobile target reaches up onto a wide picture.
            // Keep its top inside the reserved corner; the compact target
            // still clears 24px after the transcript's bottom padding clips it.
            keepsSeenByCornerClear && "[&_button]:after:-top-0.5",
          )}
        >
          {seenBy}
        </div>
      ) : null}
      {showActions ? (
        <>
          {/* Always mounted, and ahead of the pill in DOM order: on a row
              whose body has no other tab stop this is the first stop, it
              mounts the pill, and the next Tab then walks into it. */}
          <button
            type="button"
            className="sr-only"
            data-message-actions-trigger
            onClick={() => {
              openSheet();
            }}
          >
            {tChannels("Actions.more")}
          </button>
          {interacted ? (
            <MessageActions
              message={message}
              onToggleReaction={handleToggleReaction}
              onOpenThread={onOpenThread}
              onQuote={onQuote}
              onPin={onPin}
              onCopy={handleCopy}
              onCopyLink={handleCopyLink}
              onSendToSelf={canSendToSelf ? handleSendToSelf : undefined}
              onReplyPrivately={
                canReplyPrivately ? handleReplyPrivately : undefined
              }
              onSaveForLater={
                isDurableRoomMessage
                  ? () => void handleSaveForLater()
                  : undefined
              }
              onEdit={onStartEdit}
              onDelete={requestDelete}
              showThreadButton={showThreadButton}
              showQuoteButton={canQuote}
              showPinButton={canPin}
              isPinned={isPinned}
              showCopyButton={false}
              showCopyLinkButton={canCopyLink}
              showEditButton={canEdit}
              showDeleteButton={canDelete}
              lead={
                isContinuation ? "continuation" : hasSignals ? "tags" : "header"
              }
            />
          ) : null}
          {sheetMounted ? (
            <TouchMessageActionsSheet
              open={sheetOpen}
              onOpenChange={setSheetOpen}
              message={message}
              onToggleReaction={handleToggleReaction}
              onOpenThread={onOpenThread}
              onQuote={onQuote}
              onPin={onPin}
              onCopy={handleCopy}
              onCopyLink={handleCopyLink}
              onSendToSelf={canSendToSelf ? handleSendToSelf : undefined}
              onReplyPrivately={
                canReplyPrivately ? handleReplyPrivately : undefined
              }
              onSaveForLater={
                isDurableRoomMessage
                  ? () => void handleSaveForLater()
                  : undefined
              }
              onEdit={onStartEdit}
              onDelete={requestDelete}
              showThreadButton={showThreadButton}
              showQuoteButton={canQuote}
              showPinButton={canPin}
              isPinned={isPinned}
              showCopyButton={canCopy}
              showCopyLinkButton={canCopyLink}
              showEditButton={canEdit}
              showDeleteButton={canDelete}
            />
          ) : null}
        </>
      ) : null}
      {canDelete && deleteDialogMounted ? (
        <AlertDialog open={deleteDialogOpen} onOpenChange={setDeleteDialogOpen}>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>
                {isSelfDirect
                  ? tChannels("Message.deleteNoteTitle")
                  : tChannels("Message.delete")}
              </AlertDialogTitle>
              <AlertDialogDescription>
                {isSelfDirect
                  ? tChannels("Message.deleteNoteConfirm")
                  : tChannels("Message.deleteConfirm")}
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel>
                {tChannels("Actions.cancel")}
              </AlertDialogCancel>
              <AlertDialogAction
                className={buttonVariants({ variant: "destructive" })}
                onClick={confirmDelete}
              >
                {tChannels("Message.delete")}
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      ) : null}
    </article>
  );
});
