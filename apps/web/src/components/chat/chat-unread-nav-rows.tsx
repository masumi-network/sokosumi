"use client";

import { AnnouncedFeature, type ChatRoom } from "@sokosumi/core-client";
import { Check, CheckCheck, Loader2, Sunrise } from "lucide-react";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { type ReactNode, useTransition } from "react";
import { toast } from "sonner";
import { markAllChatUnreadReadAction } from "@/app/chat/actions";
import { CHAT_CATCH_UP_PATH } from "@/app/chat/utils/chat-route-base";
import { useMarkFeatureSeen } from "@/app/components/sidebar/components/feature-badges";
import {
  NeedsYouPill,
  RowCountMark,
} from "@/components/chat/mention-count-pill";
import {
  beginRoomsRead,
  notifyOrganizationChatRoomsChanged,
} from "@/components/chat/organization-chat-events";
import {
  resolveUnreadThreadsAttention,
  roomUnreadReads,
} from "@/components/chat/room-attention";
import { ROOM_COUNT_CAP } from "@/components/chat/room-count-label";
import { useNavPathname } from "@/components/navigation-progress.client";
import { SheetClose } from "@/components/ui/sheet";
import {
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarRowSlot,
  useSidebar,
} from "@/components/ui/sidebar";
import {
  SIDEBAR_ICON_ACTION_CLASS,
  SIDEBAR_ROW_LABEL_CLASS,
  SIDEBAR_ROW_LINK_CLASS,
} from "@/components/ui/sidebar-classes";
import { useEventListener } from "@/hooks/effects/use-event-listener";
import useIsApplePlatform from "@/hooks/use-is-apple-platform";
import { cn } from "@/lib/utils";
import { isEditableKeyboardTarget } from "@/lib/utils/is-editable-keyboard-target";

/**
 * The Unreads chip: a word, not an icon, so it says what it filters. Its
 * pseudo-element keeps the target at 44px on phones and 28px from md, as the
 * icon buttons beside it do.
 */
const UNREADS_CHIP_CLASS =
  "text-muted-foreground border-sidebar-border hover:bg-sidebar-accent hover:text-sidebar-accent-foreground relative flex h-7 items-center gap-0.5 rounded-full border px-2 text-xs font-medium whitespace-nowrap transition-colors before:absolute before:-inset-2 before:content-[''] md:h-6 md:before:-inset-0.5";

/** The chip's on fill: inverted neutral, so on reads as on in both themes. */
const UNREADS_CHIP_ON_CLASS =
  "bg-foreground text-background border-foreground hover:bg-foreground hover:text-background active:bg-foreground";
const UNREADS_CHIP_BOOT_ON_CLASS =
  "chat-unreads-boot:bg-foreground chat-unreads-boot:text-background chat-unreads-boot:border-foreground";

/**
 * The chip's check and word. The check shows while the filter is on, or
 * before React reads the remembered filter, while the boot mark says so.
 */
function UnreadsChipContent({
  unreadOnly,
  label,
}: {
  unreadOnly: boolean;
  label: string;
}) {
  return (
    <>
      {unreadOnly ? (
        <Check className="-ms-1 size-3 stroke-[2.5]" aria-hidden />
      ) : (
        <Check
          className="-ms-1 hidden size-3 stroke-[2.5] chat-unreads-boot:block"
          aria-hidden
        />
      )}
      {label}
    </>
  );
}

interface ChatUnreadsFilterChipProps {
  /** The All unreads filter: the list below shows only rooms with unread. */
  unreadOnly: boolean;
  onUnreadOnlyChange: (unreadOnly: boolean) => void;
}

/**
 * The All unreads filter's switch (⌘⇧U): the Unreads chip. The sidebar's
 * Chats heading carries it; the phone's Chats page, which has no such
 * heading, keeps it at the end of the Catch up row.
 */
export function ChatUnreadsFilterChip({
  unreadOnly,
  onUnreadOnlyChange,
}: ChatUnreadsFilterChipProps) {
  const t = useTranslations("App.Channels.UnreadNav");
  const { isMobile } = useSidebar();
  // The filter's keyboard path (SOK-1201), split by platform as every web
  // hotkey here is: ⌘⇧U on Apple, Ctrl+Shift+U elsewhere. Below the mobile
  // breakpoint there is no physical keyboard to press it.
  const isApplePlatform = useIsApplePlatform();
  const showsShortcut = !isMobile;
  const shortcutLabel = isApplePlatform ? "⌘⇧U" : "Ctrl+Shift+U";
  const shortcutKeys = isApplePlatform ? "Meta+Shift+U" : "Control+Shift+U";
  const shortcutHint = t("allUnreadsShortcut", { shortcut: shortcutLabel });
  const markFeatureSeen = useMarkFeatureSeen();
  function toggleUnreadOnly() {
    markFeatureSeen(AnnouncedFeature.UNREADS);
    onUnreadOnlyChange(!unreadOnly);
  }
  // The same toggle the button runs, from the keyboard: ⌘⇧U / Ctrl+Shift+U is
  // no browser default (checked against Chrome, Safari, Firefox and Edge).
  // Editable targets keep their "u" for text and, on Linux, their Ctrl+Shift+U
  // Unicode input, so the shortcut stands down there.
  useEventListener(showsShortcut ? "window" : null, "keydown", (event) => {
    if (event.key?.toLowerCase() !== "u" || event.repeat) {
      return;
    }
    const hostModifier = isApplePlatform ? event.metaKey : event.ctrlKey;
    if (!hostModifier || !event.shiftKey || event.altKey) {
      return;
    }
    if (isEditableKeyboardTarget(event.target)) {
      return;
    }
    event.preventDefault();
    toggleUnreadOnly();
  });

  // A mode, not a place: on, it fills and shows a check, so it never reads
  // as a label. Before React reads the remembered filter, the boot script's
  // mark fills it the same way.
  return (
    <button
      type="button"
      data-slot="unreads-filter-chip"
      aria-pressed={unreadOnly}
      aria-keyshortcuts={showsShortcut ? shortcutKeys : undefined}
      title={showsShortcut ? shortcutHint : t("allUnreads")}
      data-filter-on={unreadOnly ? "true" : undefined}
      onClick={toggleUnreadOnly}
      className={cn(
        UNREADS_CHIP_CLASS,
        unreadOnly ? UNREADS_CHIP_ON_CLASS : UNREADS_CHIP_BOOT_ON_CLASS,
      )}
    >
      <UnreadsChipContent unreadOnly={unreadOnly} label={t("allUnreads")} />
    </button>
  );
}

/** The rooms Mark all as read reads: those with anything unread to clear. */
function markAllReadTargets(rooms: readonly ChatRoom[]) {
  return rooms
    .map((room) => ({ roomId: room.id, ...roomUnreadReads(room) }))
    .filter((target) => target.readRoom || target.lookThreads);
}

interface ChatMarkAllReadButtonProps {
  /** The sidebar's live rooms; it clears what these hold unread. */
  rooms: readonly ChatRoom[];
  /** Shown only while the All unreads filter is on. */
  unreadOnly: boolean;
}

/**
 * Mark all as read: it clears what the All unreads filter lists, so it shows
 * only while the filter is on and something is unread, just before the
 * Unreads chip, wherever the chip stands.
 */
export function ChatMarkAllReadButton({
  rooms,
  unreadOnly,
}: ChatMarkAllReadButtonProps) {
  const t = useTranslations("App.Channels.UnreadNav");
  const [isMarking, startMarking] = useTransition();
  const markAllTargets = markAllReadTargets(rooms);
  // The rooms read at once, so the button stays for the write: it holds the
  // spinner and the focus.
  if (!unreadOnly || (markAllTargets.length === 0 && !isMarking)) {
    return null;
  }

  function handleMarkAllRead() {
    const settle = beginRoomsRead(rooms);
    startMarking(async () => {
      const result = await markAllChatUnreadReadAction(markAllTargets).catch(
        () => null,
      );
      settle(result?.ok === true);
      if (!result?.ok) {
        toast.error(t("markAllReadError"));
      }
      // What Core holds now, part-read or not, is what the rooms show next.
      notifyOrganizationChatRoomsChanged({ collections: ["active"] });
    });
  }

  return (
    <button
      type="button"
      aria-label={t("markAllRead")}
      title={t("markAllRead")}
      disabled={isMarking}
      aria-busy={isMarking}
      onClick={handleMarkAllRead}
      className={cn(SIDEBAR_ICON_ACTION_CLASS, "text-foreground")}
    >
      {isMarking ? (
        <Loader2
          className="size-4 animate-spin motion-reduce:animate-none md:size-3.5"
          aria-hidden
        />
      ) : (
        <CheckCheck className="size-4 md:size-3.5" aria-hidden />
      )}
    </button>
  );
}

interface ChatUnreadNavRowsProps {
  /** The sidebar's live rooms. The row reads these and nothing of its own. */
  rooms: readonly ChatRoom[];
  /** What Mark all as read clears: `rooms`, and Pinned rooms of elsewhere. */
  markAllRooms: readonly ChatRoom[];
  /** When false, render plain links (page-mounted list outside a Sheet). */
  dismissSheetOnNavigate?: boolean;
  /** The All unreads filter: the list below shows only rooms with unread. */
  unreadOnly: boolean;
  /**
   * Given, the Unreads chip stands at this row's end: the phone's Chats page.
   * Left out where the sidebar's Chats heading carries the chip.
   */
  onUnreadOnlyChange?: (unreadOnly: boolean) => void;
}

/**
 * One entry for everything the reader missed, first under the Chats heading:
 * Catch up opens the written overview and the unread Threads (tabs of one
 * page). Its count is what waits on the reader (the needs-you pill), else the
 * Threads mark: the `@` pill where a Thread names them, the muted count of
 * unread Threads otherwise. While the All unreads filter is on, Mark all as
 * read stands at its end in the count's place, beside the Unreads chip where
 * the row carries it. Where the Chats heading carries the chip, Mark all as
 * read goes with it, and the row keeps neither.
 */
export function ChatUnreadNavRows({
  rooms,
  markAllRooms,
  dismissSheetOnNavigate = true,
  unreadOnly,
  onUnreadOnlyChange,
}: ChatUnreadNavRowsProps) {
  const t = useTranslations("App.Channels.UnreadNav");
  const pathname = useNavPathname();
  const showsChip = onUnreadOnlyChange !== undefined;

  const { threadCount, mentionCount } = resolveUnreadThreadsAttention(rooms);
  const wrapLink = (link: ReactNode) =>
    dismissSheetOnNavigate ? <SheetClose asChild>{link}</SheetClose> : link;

  const catchUpActive = pathname.startsWith(CHAT_CATCH_UP_PATH);
  const tSignals = useTranslations("App.Channels.Signals");
  // Everything waiting on the reader, across the rooms they have not muted.
  const needsYouTotal = rooms.reduce(
    (sum, room) =>
      room.mutedAt == null ? sum + (room.unreadNeedsYouCount ?? 0) : sum,
    0,
  );
  const showMarkAll =
    showsChip && unreadOnly && markAllReadTargets(markAllRooms).length > 0;
  // While the filter is on, the list below is the count; the row makes room
  // for Mark all instead (where the row carries the chip; on the heading,
  // Mark all sits beside it there).
  const showCount = !unreadOnly && (needsYouTotal > 0 || threadCount > 0);

  return (
    <SidebarMenu className="gap-0" aria-label={t("label")}>
      <SidebarMenuItem className="relative">
        <SidebarMenuButton asChild isActive={catchUpActive}>
          {wrapLink(
            <Link
              href={CHAT_CATCH_UP_PATH}
              aria-current={catchUpActive ? "page" : undefined}
              className={SIDEBAR_ROW_LINK_CLASS}
              data-testid="chat-catch-up-row"
            >
              <SidebarRowSlot>
                <Sunrise aria-hidden />
              </SidebarRowSlot>
              {/* `truncate` of its own: the menu button truncates only its
                  last span, and the spacer below is that span here. */}
              <span
                className={cn(
                  SIDEBAR_ROW_LABEL_CLASS,
                  "truncate",
                  (needsYouTotal > 0 || mentionCount > 0) &&
                    "text-foreground font-semibold",
                )}
              >
                {tSignals("catchUp")}
              </span>
              {needsYouTotal > 0 ? (
                <span className="sr-only">
                  {tSignals("needsYouCount", { count: needsYouTotal })}
                </span>
              ) : null}
              {threadCount > 0 ? (
                <span className="sr-only">
                  {mentionCount > 0
                    ? `${t("mentions", { count: mentionCount })}, `
                    : null}
                  {threadCount > ROOM_COUNT_CAP
                    ? t("unreadThreadsCapped", { max: ROOM_COUNT_CAP })
                    : t("unreadThreads", { count: threadCount })}
                </span>
              ) : null}
              {showCount ? (
                <span
                  aria-hidden
                  data-slot="catch-up-count"
                  className="flex size-7 shrink-0 items-center justify-center"
                >
                  {needsYouTotal > 0 ? (
                    <NeedsYouPill count={needsYouTotal} />
                  ) : (
                    <RowCountMark
                      mentionCount={mentionCount}
                      count={threadCount}
                    />
                  )}
                </span>
              ) : null}
              {/* Holds the label clear of the buttons drawn over the end: the
                  same boxes, unseen, so the hole is as wide as the chip's
                  word is in the reader's language. `-me-1` lines the hole up
                  with the buttons, which sit at `right-1` inside the link's
                  `px-2`. From md, `-ms-1` leaves 4px of the row's 8px gap
                  before them; a phone keeps all 8px, as far as the buttons'
                  touch targets reach. */}
              {showMarkAll || showsChip ? (
                <span
                  aria-hidden
                  data-slot="catch-up-end-spacer"
                  className="invisible -me-1 flex shrink-0 items-center md:-ms-1"
                >
                  {showMarkAll ? (
                    <span
                      data-slot="catch-up-end-spacer-action"
                      className="size-7"
                    />
                  ) : null}
                  {showsChip ? (
                    <span className={UNREADS_CHIP_CLASS}>
                      <UnreadsChipContent
                        unreadOnly={unreadOnly}
                        label={t("allUnreads")}
                      />
                    </span>
                  ) : null}
                </span>
              ) : null}
            </Link>,
          )}
        </SidebarMenuButton>
        {onUnreadOnlyChange ? (
          <div
            data-slot="catch-up-end-controls"
            className="absolute top-1/2 right-1 z-10 flex -translate-y-1/2 items-center"
          >
            <ChatMarkAllReadButton
              rooms={markAllRooms}
              unreadOnly={unreadOnly}
            />
            <ChatUnreadsFilterChip
              unreadOnly={unreadOnly}
              onUnreadOnlyChange={onUnreadOnlyChange}
            />
          </div>
        ) : null}
      </SidebarMenuItem>
    </SidebarMenu>
  );
}
