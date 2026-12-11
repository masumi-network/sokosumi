"use client";
import type { ChatRoom } from "@sokosumi/core-client";
import { CheckCheck } from "lucide-react";
import {
  AnimatePresence,
  type MotionProps,
  motion,
  type Transition,
} from "motion/react";
import { useTranslations } from "next-intl";
import { useId, useRef, useState } from "react";
import { SidebarMenu, SidebarRowSlot } from "@/components/ui/sidebar";
import { SIDEBAR_ROW_CLASS } from "@/components/ui/sidebar-classes";
import { useFocusWhen } from "@/hooks/effects/use-focus-when";
import { cn } from "@/lib/utils";
import {
  ChatRoomSidebarRow,
  type ChatRoomSidebarRowProps,
} from "./chat-room-sidebar-row";

/**
 * A room the All unreads filter lists with nothing unread: read during the
 * pass, or pinned. Dimmed.
 */
/**
 * One timing for everything the All unreads filter animates: motion's
 * presence, and the same curve and length for its CSS dim and fade.
 */
export const UNREAD_FILTER_TRANSITION: Transition = {
  duration: 0.2,
  ease: [0.2, 0, 0, 1],
};
export const UNREAD_FILTER_CSS_TIMING =
  "motion-safe:duration-200 motion-safe:ease-[cubic-bezier(0.2,0,0,1)]";

export const READ_INBOX_ROOM_ITEM_PROPS = {
  "data-read": "true",
  // Eases down when the reader moves on from a room they just read. Coming
  // back to full is instant: that is new activity, and it should be seen.
  className: `opacity-60 motion-safe:transition-opacity ${UNREAD_FILTER_CSS_TIMING}`,
};

/**
 * The caught-up row and its "Read just now" label, in and out. Height, so
 * what is below slides instead of jumping, and at the same timing as a room
 * arriving, so a room taking the caught-up row's place nets out to no move.
 */
const UNREAD_FILTER_PRESENCE = {
  initial: { height: 0, opacity: 0 },
  animate: { height: "auto", opacity: 1 },
  exit: { height: 0, opacity: 0 },
  style: { overflow: "hidden" },
} satisfies MotionProps;

/**
 * The caught-up message is a row of the list above it, not a section: it
 * cancels the 8px gap that sets sections apart (the `space-y-2` of the chat
 * area, which collapses with this margin). The margin moves with the height,
 * so a room taking its place brings the gap back as the message leaves.
 */
const UNREAD_CAUGHT_UP_PRESENCE = {
  initial: { ...UNREAD_FILTER_PRESENCE.initial, marginTop: 0 },
  animate: { ...UNREAD_FILTER_PRESENCE.animate, marginTop: -8 },
  exit: { ...UNREAD_FILTER_PRESENCE.exit, marginTop: 0 },
  style: UNREAD_FILTER_PRESENCE.style,
} satisfies MotionProps;

/**
 * A room arriving in or leaving the filter's list. No opacity: a read room's
 * dimming is a class on the same `<li>`, and a finished fade would pin it at
 * full. Clipped only while it moves, because the row's focus ring sits on
 * the edge of its box.
 */
const UNREAD_FILTER_ROW_PRESENCE = {
  initial: { height: 0, overflow: "hidden" },
  animate: { height: "auto", transitionEnd: { overflow: "visible" } },
  exit: { height: 0, overflow: "hidden" },
} satisfies MotionProps;

type RoomRowProps = (room: ChatRoom) => ChatRoomSidebarRowProps;

/** The Unreads chip of the sidebar group around `node`. */
function unreadsChipOf(node: Element | null) {
  return node
    ?.closest('[data-slot="sidebar-group"]')
    ?.querySelector<HTMLElement>('[data-slot="unreads-filter-chip"]');
}

export function UnreadInboxSection({
  caughtUp,
  showsReadLabel,
  hasNeedsYou,
  needsYou,
  other,
  roomRowProps,
  onShowAll,
}: {
  caughtUp: boolean;
  /** Turns the All unreads filter off, from the caught-up message. */
  onShowAll: () => void;
  showsReadLabel: boolean;
  hasNeedsYou: boolean;
  needsYou: readonly ChatRoom[];
  other: readonly ChatRoom[];
  roomRowProps: RoomRowProps;
}) {
  const t = useTranslations("App.Channels");
  // The app sidebar and the mobile `/chat` page each mount this list.
  const inboxReadLabelId = useId();
  const inboxNeedsYouLabelId = useId();
  // An unread arriving takes the caught-up message away under a focused Show
  // all. Once it has left, focus nothing else claimed goes to the chip, so it
  // does not fall to the page. Leaving with the whole list moves nothing.
  const sectionRef = useRef<HTMLDivElement>(null);
  const showAllFocused = useRef(false);
  const [showAllLeftFocused, setShowAllLeftFocused] = useState(0);
  useFocusWhen(
    () => {
      const chip = unreadsChipOf(sectionRef.current);
      const unclaimed =
        document.activeElement === null ||
        document.activeElement === document.body;
      return chip?.isConnected && chip.checkVisibility() && unclaimed
        ? chip
        : null;
    },
    showAllLeftFocused > 0,
    { deferToFrame: true, resetKey: showAllLeftFocused },
  );
  return (
    // Present for the whole pass, empty or not, so a room arriving in an
    // empty list animates in: `initial={false}` only spares the rows
    // already here when the filter comes on. Hidden while it holds
    // nothing, so it adds no gap.
    <div ref={sectionRef} className="[&:not(:has(li,[role=status]))]:hidden">
      <AnimatePresence
        initial={false}
        onExitComplete={() => {
          if (showAllFocused.current) {
            showAllFocused.current = false;
            setShowAllLeftFocused((count) => count + 1);
          }
        }}
      >
        {caughtUp ? (
          // A message, not a row: nothing here opens. Show all is the way
          // back to every room, beside the words that say none is left. Row
          // sized, so a room arriving takes its place and nothing below
          // moves. Muted like a read row: the tinted circle and weight
          // are the unread signal, and this says there is none.
          <motion.div
            key="caught-up"
            role="status"
            data-slot="unread-caught-up"
            {...UNREAD_CAUGHT_UP_PRESENCE}
          >
            <div
              className={cn(SIDEBAR_ROW_CLASS, "text-muted-foreground text-sm")}
            >
              <SidebarRowSlot>
                <CheckCheck aria-hidden />
              </SidebarRowSlot>
              <span className="min-w-0 flex-1 truncate">
                {t("UnreadNav.caughtUp")}
              </span>
              <button
                type="button"
                onFocus={() => {
                  showAllFocused.current = true;
                }}
                onBlur={() => {
                  showAllFocused.current = false;
                }}
                onClick={(event) => {
                  // The filter going off takes this button away: focus goes
                  // to the chip that now says it is off.
                  unreadsChipOf(event.currentTarget)?.focus();
                  onShowAll();
                }}
                className="text-foreground hover:decoration-foreground decoration-muted-foreground flex h-11 shrink-0 items-center rounded-sm text-sm font-medium underline underline-offset-4 md:h-7"
              >
                {t("UnreadNav.showAll")}
              </button>
            </div>
          </motion.div>
        ) : null}
      </AnimatePresence>
      <AnimatePresence initial={false}>
        {showsReadLabel ? (
          // Everything left is read: say why it is still listed.
          <motion.div key="read-label" {...UNREAD_FILTER_PRESENCE}>
            <p
              id={inboxReadLabelId}
              className="text-muted-foreground px-2 pt-2 pb-1 text-xs font-medium"
            >
              {t("UnreadNav.justRead")}
            </p>
          </motion.div>
        ) : null}
      </AnimatePresence>
      {hasNeedsYou ? (
        <>
          <p
            id={inboxNeedsYouLabelId}
            className="text-muted-foreground px-2 pt-2 pb-1 text-xs font-medium"
          >
            {t("Signals.needsYouSection")}
          </p>
          <SidebarMenu
            data-slot="unread-inbox-needs-you"
            aria-labelledby={inboxNeedsYouLabelId}
            className="gap-0"
          >
            <AnimatePresence initial={false}>
              {needsYou.map((room) => (
                <ChatRoomSidebarRow
                  key={room.id}
                  {...roomRowProps(room)}
                  itemMotion={UNREAD_FILTER_ROW_PRESENCE}
                />
              ))}
            </AnimatePresence>
          </SidebarMenu>
        </>
      ) : null}
      <SidebarMenu
        data-slot="unread-inbox"
        aria-labelledby={showsReadLabel ? inboxReadLabelId : undefined}
        className="gap-0"
      >
        <AnimatePresence initial={false}>
          {other.map((room) => (
            <ChatRoomSidebarRow
              key={room.id}
              {...roomRowProps(room)}
              itemMotion={UNREAD_FILTER_ROW_PRESENCE}
            />
          ))}
        </AnimatePresence>
      </SidebarMenu>
    </div>
  );
}

export function UnreadInboxPinnedRooms({
  rooms,
  roomRowProps,
}: {
  rooms: readonly ChatRoom[];
  roomRowProps: RoomRowProps;
}) {
  const t = useTranslations("App.Channels");
  const inboxPinnedLabelId = useId();
  return (
    <div>
      <p
        id={inboxPinnedLabelId}
        className="text-muted-foreground px-2 pb-1 text-xs font-medium"
      >
        {t("pinned")}
      </p>
      <SidebarMenu
        data-slot="unread-inbox-pinned"
        aria-labelledby={inboxPinnedLabelId}
        className="gap-0"
      >
        {rooms.map((room) => (
          <ChatRoomSidebarRow key={room.id} {...roomRowProps(room)} />
        ))}
      </SidebarMenu>
    </div>
  );
}
