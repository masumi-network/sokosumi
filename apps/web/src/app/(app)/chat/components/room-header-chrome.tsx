"use client";

import type { ChatRoom, ChatRoomMessage } from "@sokosumi/core-client";
import {
  Ellipsis,
  Gavel,
  MessageCircle,
  MessagesSquare,
  Pin,
  Search,
  Users,
} from "lucide-react";
import { useTranslations } from "next-intl";
import { type Ref, useRef, useState } from "react";
import { DirectAway } from "@/app/chat/components/direct-away";
import { useRoomWorkspaceName } from "@/app/chat/components/use-room-display-name";
import { ROOM_HEADER_ACTIONS_SLOT } from "@/app/chat/components/use-room-panel-slide";
import type { RoomReadReceipts } from "@/app/chat/hooks/use-room-read-receipts";
import { shouldShowRoomRosterControl } from "@/app/chat/utils/should-show-room-roster-control";
import { useWorkspaceSwitcher } from "@/app/components/user-avatar/workspace-switcher";
import {
  CHAT_TITLE_MARK_CLASS,
  ChannelDiscoverabilityIcon,
} from "@/components/chat/channel-discoverability-icon";
import { DirectRoomAvatarStack } from "@/components/chat/direct-room-avatar-stack";
import { getDirectParticipants } from "@/components/chat/direct-room-participants";
import { LiveMemberPresenceDot } from "@/components/chat/live-member-presence-dot";
import {
  ROOM_COUNT_CAP,
  roomCountLabel,
} from "@/components/chat/room-count-label";
import { RoomDecisionsPopover } from "@/components/chat/signals/room-decisions-popover";
import { CornerCountBadge } from "@/components/common/corner-count-badge";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { Button } from "@/components/ui/button";
import { ButtonLoadingBar } from "@/components/ui/button-loading-bar";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { useIsMobileMedia } from "@/hooks/effects/use-mobile";
import { cn } from "@/lib/utils";
import { getInitials } from "@/lib/utils/text";
import { EditChannelDialog } from "./edit-channel-dialog";
import { NameGroupDialog } from "./name-group-dialog";
import { orderRosterByReadRecency } from "./order-roster-by-read-recency";
import { PinnedMessagesHeaderButton } from "./pinned-messages-panel";
import { getRoomParticipantPreviews } from "./room-helpers";
import { ROOM_ROSTER_PANEL_ID } from "./room-roster-panel";
import { RoomSearchPanel } from "./room-search-panel";
import { UnreadThreadsPanel } from "./unread-threads-panel";

/**
 * A 1:1 or self Direct's title is not a button, but keeps the button's box,
 * so every room's title text starts at one x.
 */
const ROOM_TITLE_STATIC_CLASS =
  "text-foreground flex min-w-0 max-w-full items-center gap-1.5 px-1.5 py-0.5 text-sm max-md:min-h-7 max-md:font-medium md:gap-2";

/**
 * The room title as the way into its settings: a Channel's (its members panel
 * for anyone who cannot change them), or a group Direct's name.
 */
const ROOM_TITLE_BUTTON_CLASS = cn(
  ROOM_TITLE_STATIC_CLASS,
  "press [@media(hover:hover)]:hover:bg-accent [@media(hover:hover)]:dark:hover:bg-card-background cursor-pointer rounded-md outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset",
);

const DIRECT_ICON = (
  <span className={cn("text-muted-foreground", CHAT_TITLE_MARK_CLASS)}>
    <MessageCircle />
  </span>
);

function RoomParticipantStack({
  room,
  rosterOpen,
  onToggleRoster,
  readReceipts,
}: {
  room: ChatRoom;
  rosterOpen: boolean;
  onToggleRoster: () => void;
  readReceipts: RoomReadReceipts;
}) {
  const t = useTranslations("App.Channels");
  // One stack, two facts. It is the roster — everyone, the viewer and the
  // machines included — but ordered most-recent-read first, so the faces that
  // fit are the freshest readers and the panel it opens names the rest with
  // their read times. Read state is deliberately not a second badge on the
  // face: presence already owns that corner, and two marks on a 24px circle
  // is mush.
  const participants = orderRosterByReadRecency(
    getRoomParticipantPreviews(room),
    readReceipts,
  );
  const visibleParticipants = participants.slice(0, 4);
  const remainingCount = participants.length - visibleParticipants.length;

  if (participants.length === 0) {
    return null;
  }

  return (
    <button
      type="button"
      className="flex -space-x-2 cursor-pointer rounded-full outline-none press hover:opacity-90 focus-visible:ring-2 focus-visible:ring-ring"
      aria-label={t("RoomRoster.open")}
      title={t("RoomRoster.open")}
      aria-expanded={rosterOpen}
      aria-controls={ROOM_ROSTER_PANEL_ID}
      data-testid="room-roster-trigger"
      onClick={onToggleRoster}
    >
      {visibleParticipants.map((participant, index) => (
        <span
          key={`${participant.kind}-${participant.id}`}
          className="relative inline-flex size-6 shrink-0"
          style={{ zIndex: visibleParticipants.length - index }}
        >
          <Avatar className="ring-border size-full shadow-xs ring-1">
            <AvatarImage src={participant.image ?? undefined} alt="" />
            <AvatarFallback
              className={cn(
                "text-2xs",
                participant.kind === "coworker" ||
                  participant.kind === "sokoBot"
                  ? "bg-muted text-foreground"
                  : "bg-muted text-muted-foreground",
              )}
            >
              {getInitials(participant.name)}
            </AvatarFallback>
          </Avatar>
          {/* No availability text here on purpose. This button is one control
              named "open the roster", and its own aria-label already replaces
              every descendant word. Per-person availability belongs to the
              roster it opens, which states it per row. */}
          <LiveMemberPresenceDot
            className="absolute -right-0.5 -bottom-0.5"
            fallback={participant.presence}
            isCoworker={
              participant.kind === "coworker" || participant.kind === "sokoBot"
            }
            userId={participant.id}
          />
        </span>
      ))}
      {remainingCount > 0 ? (
        <span
          className="bg-muted text-muted-foreground ring-border relative inline-flex size-6 shrink-0 items-center justify-center rounded-full text-2xs font-medium shadow-xs ring-1"
          style={{ zIndex: 0 }}
          aria-hidden
        >
          +{remainingCount}
        </span>
      ) : null}
    </button>
  );
}

interface RoomVisitWorkspaceNameProps {
  organizationId: ChatRoom["organizationId"];
  organizationName: ChatRoom["organizationName"];
}

/**
 * A Room visit's workspace, on the line under the title (ADR-0061). Inline so
 * it truncates with that line. Choosing it switches there, and the room stays
 * open.
 */
function RoomVisitWorkspaceName({
  organizationId,
  organizationName,
}: RoomVisitWorkspaceNameProps) {
  const t = useTranslations("App.Channels");
  const workspaceName = useRoomWorkspaceName();
  const { handleSelectWorkspace, isPending } = useWorkspaceSwitcher();
  const name = workspaceName({ organizationId, organizationName });
  if (!name) return null;
  const label = t("headerVisitSwitch", { workspace: name });

  return (
    <>
      <button
        type="button"
        // Inset, because the line's own truncation clips an outer ring. A bar
        // needs a box to sweep inside, so only a running switch leaves `inline`.
        className={cn(
          "relative inline cursor-pointer rounded-sm outline-none focus-visible:text-foreground focus-visible:underline focus-visible:ring-2 focus-visible:ring-ring focus-visible:inset-ring-1 focus-visible:inset-ring-ring [@media(hover:hover)]:hover:text-foreground [@media(hover:hover)]:hover:underline",
          isPending &&
            "inline-block max-w-full cursor-progress truncate align-bottom",
        )}
        aria-label={label}
        title={label}
        aria-busy={isPending || undefined}
        aria-disabled={isPending || undefined}
        onClick={() => {
          if (isPending) return;
          // The switcher logs a failure; the reader stays on the visit.
          handleSelectWorkspace(organizationId).catch(() => undefined);
        }}
      >
        {name}
        {isPending ? <ButtonLoadingBar label={label} /> : null}
      </button>
      {" · "}
    </>
  );
}

interface RoomHeaderMenuProps {
  room: ChatRoom;
  isDirectRoom: boolean;
  onJumpToMessage: (hit: ChatRoomMessage) => void;
  onTogglePinned: () => void;
  onToggleThreadList: () => void;
  unreadThreadCount: number;
  /** Null when the room shows no members control. */
  onToggleRoster: (() => void) | null;
  onSearch: () => void;
  triggerRef: Ref<HTMLButtonElement>;
}

/**
 * Below md, one button in place of pinned, decisions, threads and members, so
 * the room's name and subtitle keep the width. It wears the threads badge,
 * since the threads button it replaces did.
 */
function RoomHeaderMenu({
  room,
  isDirectRoom,
  onJumpToMessage,
  onTogglePinned,
  onToggleThreadList,
  unreadThreadCount,
  onToggleRoster,
  onSearch,
  triggerRef,
}: RoomHeaderMenuProps) {
  const t = useTranslations("App.Channels");
  const [decisionsOpen, setDecisionsOpen] = useState(false);
  // The menu's close would put focus on its button, under the decisions
  // log opening in the same click, and the log closes on that focus.
  const openAfterMenuRef = useRef<(() => void) | null>(null);
  const hasUnread = unreadThreadCount > 0;
  const spokenUnread =
    unreadThreadCount > ROOM_COUNT_CAP
      ? t("UnreadThreads.unreadThreadsCapped", { max: ROOM_COUNT_CAP })
      : t("UnreadThreads.unreadThreads", { count: unreadThreadCount });
  const label = hasUnread
    ? `${t("headerMore")}, ${spokenUnread}`
    : t("headerMore");

  const menu = (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="icon"
          aria-label={label}
          title={t("headerMore")}
          ref={triggerRef}
          data-testid="room-header-menu-trigger"
          className="relative size-10"
        >
          <Ellipsis className="size-4" aria-hidden />
          {hasUnread ? (
            <CornerCountBadge className="bg-primary text-primary-foreground -top-0.75 -right-0.75">
              {roomCountLabel(unreadThreadCount)}
            </CornerCountBadge>
          ) : null}
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="end"
        className="w-52"
        onCloseAutoFocus={(event) => {
          const action = openAfterMenuRef.current;
          if (!action) return;
          openAfterMenuRef.current = null;
          event.preventDefault();
          // Open only now the menu is gone: while it closes, a mouse leaving
          // the picked item puts focus back on the menu, and a log already
          // open takes that as focus outside and closes at once.
          action();
        }}
      >
        <DropdownMenuItem
          onSelect={() => {
            openAfterMenuRef.current = onSearch;
          }}
        >
          <Search aria-hidden />
          {t("RoomSearch.open")}
        </DropdownMenuItem>
        {isDirectRoom ? null : (
          <>
            <DropdownMenuItem onSelect={onTogglePinned}>
              <Pin aria-hidden />
              {t("PinnedMessages.open")}
            </DropdownMenuItem>
            <DropdownMenuItem
              onSelect={() => {
                openAfterMenuRef.current = () => setDecisionsOpen(true);
              }}
            >
              <Gavel aria-hidden />
              {t("Signals.Decisions.open")}
            </DropdownMenuItem>
          </>
        )}
        <DropdownMenuItem onSelect={onToggleThreadList}>
          <MessagesSquare aria-hidden />
          {t("UnreadThreads.open")}
          {hasUnread ? (
            <>
              <span
                aria-hidden
                className="text-muted-foreground ms-auto text-xs tabular-nums"
              >
                {roomCountLabel(unreadThreadCount)}
              </span>
              <span className="sr-only">, {spokenUnread}</span>
            </>
          ) : null}
        </DropdownMenuItem>
        {onToggleRoster ? (
          <DropdownMenuItem onSelect={onToggleRoster}>
            <Users aria-hidden />
            {t("RoomRoster.open")}
          </DropdownMenuItem>
        ) : null}
      </DropdownMenuContent>
    </DropdownMenu>
  );

  return isDirectRoom ? (
    menu
  ) : (
    <RoomDecisionsPopover
      room={room}
      onJumpToMessage={onJumpToMessage}
      anchor={{
        node: menu,
        open: decisionsOpen,
        onOpenChange: setDecisionsOpen,
      }}
    />
  );
}

export interface RoomHeaderChromeProps {
  room: ChatRoom;
  /** The room is not one of the active workspace's (ADR-0061). */
  isRoomVisit: boolean;
  displayName: string;
  isDirectRoom: boolean;
  onJumpToMessage: (hit: ChatRoomMessage) => void;
  threadListOpen: boolean;
  onToggleThreadList: () => void;
  /** Unread threads in this room, counted by the shell. */
  unreadThreadCount: number;
  pinnedOpen: boolean;
  onTogglePinned: () => void;
  rosterOpen: boolean;
  onToggleRoster: () => void;
  /** Show the members panel: a Channel title's click for a non-admin. */
  onOpenRoster: () => void;
  currentUserId: string;
  /**
   * Organization owner/admin: the Channel title opens its settings. Anyone
   * else's title opens the members panel.
   */
  canManageSettings: boolean;
  /** The dialog's open flag. The shell owns it: the title is one way in. */
  editOpen: boolean;
  onEditOpenChange: (open: boolean) => void;
  /** When false, skip avatar stack so title can paint without it. */
  showParticipants: boolean;
  /** Seen by — who on the roster has read this room. */
  readReceipts: RoomReadReceipts;
}

export function RoomHeaderChrome({
  room,
  isRoomVisit,
  displayName,
  isDirectRoom,
  onJumpToMessage,
  threadListOpen,
  onToggleThreadList,
  unreadThreadCount,
  pinnedOpen,
  onTogglePinned,
  rosterOpen,
  onToggleRoster,
  onOpenRoster,
  currentUserId,
  canManageSettings,
  editOpen,
  onEditOpenChange,
  showParticipants,
  readReceipts,
}: RoomHeaderChromeProps) {
  const t = useTranslations("App.Channels");
  const isMobile = useIsMobileMedia();
  const trimmedTopic = room.topic?.trim() ?? "";
  const channelTopic = !isDirectRoom && trimmedTopic ? trimmedTopic : null;
  // Every room has a second line, so the title sits at one height in all of
  // them: the Channel's topic, else a plain fact about the room.
  const subtitle =
    channelTopic ??
    (room.isSelfDirect
      ? t("headerSelfDirect")
      : isDirectRoom && !room.isGroupDirect
        ? t("headerDirect")
        : t("Browse.memberCount", {
            count: getRoomParticipantPreviews(room).length,
          }));
  const showRoster = showParticipants && shouldShowRoomRosterControl(room);
  const directFace =
    isDirectRoom && !room.isGroupDirect && !room.isSelfDirect
      ? getDirectParticipants(room, currentUserId)[0]
      : undefined;
  // A teammate on Company leave: the Direct's second line says until when.
  const awayUserId =
    directFace?.kind === "human" && !isRoomVisit ? directFace.id : null;
  const channelTitle = (
    <>
      <ChannelDiscoverabilityIcon
        className="text-muted-foreground"
        discoverability={room.discoverability}
      />
      <span className="min-w-0 truncate">{displayName}</span>
    </>
  );

  const directTitle = (
    <>
      {room.isSelfDirect ? (
        // The face's initials would read as part of the room's name.
        <span aria-hidden className={CHAT_TITLE_MARK_CLASS}>
          <DirectRoomAvatarStack room={room} currentUserId={currentUserId} />
        </span>
      ) : (
        <>
          {/* The header is the room's identity, so it shows who the
              Direct is with, as the sidebar row does: on a phone and on a
              tablet the sidebar is hidden. Only the face: presence drawn
              inside a hidden mark would be seen and never heard. */}
          {directFace ? (
            <span
              aria-hidden
              data-testid="room-title-face"
              className={CHAT_TITLE_MARK_CLASS}
            >
              <Avatar className="size-6 md:size-5">
                <AvatarImage alt="" src={directFace.image ?? undefined} />
                <AvatarFallback className="text-2xs font-medium">
                  {getInitials(directFace.name)}
                </AvatarFallback>
              </Avatar>
            </span>
          ) : (
            DIRECT_ICON
          )}
        </>
      )}
      <span className="min-w-0 truncate" data-testid="room-open-title">
        {displayName}
      </span>
    </>
  );

  return (
    <div className="flex min-w-0 flex-1 items-center justify-between gap-1.5 overflow-hidden py-1.5 md:gap-4 lg:overflow-visible">
      <div className="flex min-w-0 flex-1 flex-col items-start justify-center overflow-hidden">
        {/* The room's name is the page's heading, so a screen reader's
            heading list and the route announcer have something to name. */}
        <h1 className="flex min-w-0 max-w-full">
          {isDirectRoom && room.isGroupDirect ? (
            <NameGroupDialog
              room={room}
              open={editOpen}
              onOpenChange={onEditOpenChange}
            >
              <button
                type="button"
                className={ROOM_TITLE_BUTTON_CLASS}
                title={t("GroupName.rename")}
                data-testid="room-open-title"
              >
                {DIRECT_ICON}
                <span className="min-w-0 truncate">{displayName}</span>
              </button>
            </NameGroupDialog>
          ) : isDirectRoom ? (
            isMobile ? (
              <Popover>
                <PopoverTrigger asChild>
                  <button type="button" className={ROOM_TITLE_BUTTON_CLASS}>
                    {directTitle}
                  </button>
                </PopoverTrigger>
                <PopoverContent
                  align="start"
                  className="max-w-[calc(100vw-2rem)]"
                  aria-label={displayName}
                >
                  <p className="break-words text-sm font-medium">
                    {displayName}
                  </p>
                  <p className="text-muted-foreground break-words text-sm">
                    {directFace?.kind === "human"
                      ? directFace.email || subtitle
                      : subtitle}
                  </p>
                </PopoverContent>
              </Popover>
            ) : (
              // Spans, not div/p: a heading holds phrasing content only.
              <span className={ROOM_TITLE_STATIC_CLASS}>{directTitle}</span>
            )
          ) : canManageSettings ? (
            <EditChannelDialog
              channel={room}
              open={editOpen}
              onOpenChange={onEditOpenChange}
            >
              <button
                type="button"
                className={ROOM_TITLE_BUTTON_CLASS}
                title={t("editChannel")}
                data-testid="room-open-title"
              >
                {channelTitle}
              </button>
            </EditChannelDialog>
          ) : (
            <button
              type="button"
              className={ROOM_TITLE_BUTTON_CLASS}
              title={t("RoomRoster.open")}
              aria-expanded={rosterOpen}
              aria-controls={ROOM_ROSTER_PANEL_ID}
              data-testid="room-open-title"
              onClick={onOpenRoster}
            >
              {channelTitle}
            </button>
          )}
        </h1>
        <p
          // Starts under the title text: the title's px-1.5, its mark's box
          // and the gap after it.
          className="text-muted-foreground max-w-full truncate ps-10 pe-1.5 text-xs md:ps-8.5"
          // The away line is short and its own text; the old subtitle would mislead.
          title={awayUserId ? undefined : subtitle}
          data-testid="room-open-subtitle"
        >
          {isRoomVisit ? (
            <RoomVisitWorkspaceName
              organizationId={room.organizationId}
              organizationName={room.organizationName}
            />
          ) : null}
          {awayUserId ? (
            <DirectAway userId={awayUserId} fallback={subtitle} />
          ) : (
            subtitle
          )}
        </p>
      </div>
      {/* The row above clips at its padding edge. The threads badge hangs
          4px past the icon button (border, offset, and ring), and the last
          control's focus ring does the same. py-1.5 on that row and pe-1.5
          here keep both inside the clip. From lg the row does not clip: a
          docking panel starts these actions past the section's edge, and they
          stay visible as it brings them in. */}
      <div
        data-slot={ROOM_HEADER_ACTIONS_SLOT}
        className="flex shrink-0 items-center gap-1 pe-1.5"
      >
        <div className="flex items-center">
          <RoomSearchPanel
            key={room.id}
            roomId={room.id}
            onJumpToMessage={onJumpToMessage}
            mobileTrigger={(onSearch, triggerRef) => (
              <RoomHeaderMenu
                room={room}
                isDirectRoom={isDirectRoom}
                onJumpToMessage={onJumpToMessage}
                onTogglePinned={onTogglePinned}
                onToggleThreadList={onToggleThreadList}
                unreadThreadCount={unreadThreadCount}
                onToggleRoster={showRoster ? onToggleRoster : null}
                onSearch={onSearch}
                triggerRef={triggerRef}
              />
            )}
            labels={{
              open: t("RoomSearch.open"),
              placeholder: t("RoomSearch.placeholder"),
              idle: t("RoomSearch.idle"),
              empty: t("RoomSearch.empty"),
              loading: t("RoomSearch.loading"),
              error: t("RoomSearch.error"),
              replyBadge: t("RoomSearch.replyBadge"),
            }}
          />
          {/* Below md these four live in RoomHeaderMenu. */}
          <div className="hidden md:contents">
            {isDirectRoom ? null : (
              <PinnedMessagesHeaderButton
                isOpen={pinnedOpen}
                onToggle={onTogglePinned}
                openLabel={t("PinnedMessages.open")}
              />
            )}
            {isDirectRoom ? null : (
              <RoomDecisionsPopover
                key={`decisions-${room.id}`}
                room={room}
                onJumpToMessage={onJumpToMessage}
              />
            )}
            <UnreadThreadsPanel
              key={`unread-threads-${room.id}`}
              isOpen={threadListOpen}
              onToggle={onToggleThreadList}
              unreadCount={unreadThreadCount}
              labels={{
                open: t("UnreadThreads.open"),
                unreadThreads: (count) =>
                  t("UnreadThreads.unreadThreads", { count }),
                unreadThreadsCapped: (max) =>
                  t("UnreadThreads.unreadThreadsCapped", { max }),
              }}
            />
          </div>
        </div>
        {showRoster ? (
          <div className="hidden md:contents">
            <RoomParticipantStack
              room={room}
              rosterOpen={rosterOpen}
              onToggleRoster={onToggleRoster}
              readReceipts={readReceipts}
            />
          </div>
        ) : null}
      </div>
    </div>
  );
}
