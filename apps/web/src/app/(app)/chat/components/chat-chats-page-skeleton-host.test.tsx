import type { ChatRoom } from "@sokosumi/core-client";
import { act, cleanup, render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  clearMembershipVisibleRoomsSnapshot,
  publishMembershipVisibleRooms,
} from "@/components/chat/membership-visible-rooms-store";
import {
  clearPersonalAssistantChromeVisible,
  publishPersonalAssistantChromeVisible,
} from "@/components/chat/personal-assistant-chrome-store";
import {
  clearRoomReadOverlays,
  rememberRoomRead,
} from "@/components/chat/room-read-overlay";

vi.mock(
  "@/app/components/sidebar/components/personal-assistant-nav.client",
  () => ({
    default: () => <div data-testid="personal-assistant-nav" />,
  }),
);

vi.mock("@/components/chat/organization-chat-list.client", () => ({
  OrganizationChatList: ({
    rooms,
    paintOnly,
    directFooter,
  }: {
    rooms: ChatRoom[];
    paintOnly?: boolean;
    directFooter?: ReactNode;
  }) => (
    <div
      data-testid="paint-only-list"
      data-paint-only={String(Boolean(paintOnly))}
    >
      {rooms.map((room) => (
        <a
          key={room.id}
          href={`/chat/rooms/${room.id}`}
          className={room.unreadCount > 0 ? "font-semibold" : undefined}
        >
          {room.name}
        </a>
      ))}
      {directFooter}
    </div>
  ),
}));

import { ChatChatsPageSkeletonHost } from "./chat-chats-page-skeleton-host";

const STALE_UPDATED_AT = new Date("2026-01-01T00:00:00.000Z");

function room(
  partial: Partial<ChatRoom> & Pick<ChatRoom, "id" | "name">,
): ChatRoom {
  return {
    kind: "channel",
    discoverability: "public",
    updatedAt: STALE_UPDATED_AT,
    unreadCount: 0,
    unreadMentionCount: 0,
    markedUnread: false,
    mutedAt: null,
    userMembers: [],
    coworkerMembers: [],
    ...partial,
  } as ChatRoom;
}

describe("ChatChatsPageSkeletonHost", () => {
  afterEach(() => {
    cleanup();
    clearMembershipVisibleRoomsSnapshot();
    clearPersonalAssistantChromeVisible();
    clearRoomReadOverlays();
  });

  it("paints bone rows when no session snapshot exists", () => {
    render(<ChatChatsPageSkeletonHost />);
    expect(screen.getByTestId("chat-chats-loading")).toBeTruthy();
    expect(screen.queryByTestId("chat-chats-snapshot")).toBeNull();
  });

  it("paints OrganizationChatList paintOnly with room unread overlay", async () => {
    const stale = room({
      id: "room-1",
      name: "general",
      unreadCount: 4,
      updatedAt: STALE_UPDATED_AT,
    });
    publishMembershipVisibleRooms([stale], "org-1", "user-1");
    rememberRoomRead({
      id: "room-1",
      updatedAt: STALE_UPDATED_AT,
      unreadCount: 0,
      unreadMentionCount: 0,
      markedUnread: false,
    });

    await act(async () => render(<ChatChatsPageSkeletonHost />));

    expect(screen.queryByTestId("chat-chats-loading")).toBeNull();
    const snapshot = screen.getByTestId("chat-chats-snapshot");
    expect(snapshot).toBeTruthy();
    expect(snapshot.hasAttribute("inert")).toBe(true);
    expect(snapshot.className.includes("pointer-events-none")).toBe(true);
    const list = screen.getByTestId("paint-only-list");
    expect(list.getAttribute("data-paint-only")).toBe("true");
    // inert removes descendants from the a11y tree — query the DOM directly.
    const link = snapshot.querySelector('a[href="/chat/rooms/room-1"]');
    expect(link).toBeTruthy();
    expect(link?.textContent).toMatch(/general/i);
    // Overlay cleared unread → label is not bold (font-semibold).
    expect(link?.className.includes("font-semibold")).toBe(false);
  });

  it("keeps bold unread chrome when overlay does not clear attention", async () => {
    publishMembershipVisibleRooms(
      [room({ id: "room-2", name: "alerts", unreadCount: 2 })],
      "org-1",
      "user-1",
    );

    await act(async () => render(<ChatChatsPageSkeletonHost />));

    const snapshot = screen.getByTestId("chat-chats-snapshot");
    expect(snapshot.hasAttribute("inert")).toBe(true);
    const link = snapshot.querySelector('a[href="/chat/rooms/room-2"]');
    expect(link).toBeTruthy();
    expect(link?.className.includes("font-semibold")).toBe(true);
  });

  it("paints Personal Assistant chrome when session flag is set", async () => {
    publishMembershipVisibleRooms(
      [room({ id: "room-3", name: "ops", unreadCount: 0 })],
      "org-1",
      "user-1",
    );
    publishPersonalAssistantChromeVisible(true);

    await act(async () => render(<ChatChatsPageSkeletonHost />));

    // Painted where the streamed page puts it: in the list's Direct messages.
    expect(
      screen
        .getByTestId("paint-only-list")
        .contains(screen.getByTestId("personal-assistant-nav")),
    ).toBe(true);
  });

  it("omits Personal Assistant chrome when session flag is unset", async () => {
    publishMembershipVisibleRooms(
      [room({ id: "room-4", name: "random", unreadCount: 0 })],
      "org-1",
      "user-1",
    );

    await act(async () => render(<ChatChatsPageSkeletonHost />));

    expect(screen.queryByTestId("personal-assistant-nav")).toBeNull();
  });
});
