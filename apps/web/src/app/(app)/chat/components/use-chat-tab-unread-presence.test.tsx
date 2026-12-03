import type { ChatRoom } from "@sokosumi/core-client";
import {
  act,
  cleanup,
  render as renderInTest,
  screen,
  waitFor,
} from "@testing-library/react";
import { type ReactElement, type ReactNode, useEffect } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ORGANIZATION_CHAT_ROOMS_CHANGED_EVENT } from "@/components/chat/organization-chat-events";
import { setAblyConnectionHealthy } from "@/lib/ably/ably-connection-health-store";

let mockPathname = "/chat";
let mockUserId = "user-1";
let mockOrganizationId: string | null = "org-1";

vi.mock("@/app/components/project-scope/use-project-scope", () => ({
  useProjectScope: () => ({ hrefFor: (href: string) => href }),
}));

vi.mock("next/navigation", () => ({
  usePathname: () => mockPathname,
  useSearchParams: () => new URLSearchParams(),
  useRouter: () => ({ push: vi.fn(), prefetch: vi.fn() }),
}));
vi.mock("@/app/components/project-scope/use-project-scope", () => ({
  useProjectScope: () => ({ hrefFor: (href: string) => href }),
}));

vi.mock("next-intl", () => ({
  useTranslations: () => (key: string) => {
    if (key === "Metadata.Title.template") return "Sokosumi - %s";
    if (key === "Channels.Metadata.title") return "Chat";
    if (key === "Metadata.home") return "Home";
    return key;
  },
}));

vi.mock("@/lib/auth/auth.client", () => ({
  useSession: () => ({
    data: mockUserId
      ? {
          user: { id: mockUserId },
          session: { activeOrganizationId: mockOrganizationId },
        }
      : null,
  }),
}));

const { listRoomsMock, listElsewhereMock } = vi.hoisted(() => ({
  listRoomsMock: vi.fn(),
  listElsewhereMock: vi.fn(),
}));

/** Same `{ ok, value }` shape the action tests used; the GET helper maps it. */
type ListResult =
  | { ok: true; value: { rooms: ChatRoom[]; nextCursor: string | null } }
  | { ok: false; error?: unknown };

vi.mock("@/components/chat/fetch-sidebar-room-collection", () => ({
  fetchSidebarRoomCollection: async (collection: string) => {
    if (collection === "elsewhere") return listElsewhereMock();
    const result = (await listRoomsMock()) as ListResult;
    return result.ok ? result.value : null;
  },
}));

const { controlSubscribe, controlClient } = vi.hoisted(() => {
  const controlSubscribe = vi.fn();
  return {
    controlSubscribe,
    controlClient: {
      connection: { state: "connected", on: vi.fn(), off: vi.fn() },
      channels: {
        get: () => ({ subscribe: controlSubscribe, unsubscribe: vi.fn() }),
      },
    },
  };
});
vi.mock("ably/react", () => ({ useAbly: () => controlClient }));

vi.mock("@/contexts/lazy-ably-provider", () => ({
  default: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));
vi.mock("@/app/chat/components/chat-mobile-bottom-nav", () => ({
  ChatMobileBottomNav: ({ showUnreadDot }: { showUnreadDot: boolean }) => (
    <div data-testid="mobile-nav" data-unread={String(showUnreadDot)} />
  ),
}));

import { AppMobileChrome } from "@/app/components/app-mobile-chrome.client";
import { GlobalRail } from "@/app/components/sidebar/components/global-rail.client";

import { ChatControlListBridge } from "@/components/chat/chat-control-list-bridge";
import {
  clearMembershipVisibleRoomsSnapshot,
  publishMembershipVisibleRooms,
  registerMembershipVisibleRoomsPublisher,
} from "@/components/chat/membership-visible-rooms-store";
import {
  beginRoomAttentionChange,
  clearRoomReadOverlays,
  rememberRoomRead,
  settleRoomAttentionChange,
} from "@/components/chat/room-read-overlay";
import {
  OtherWorkspaceRoomsLive,
  useOtherWorkspaceRooms,
} from "@/components/chat/use-other-workspace-rooms";
import { SidebarProvider } from "@/components/ui/sidebar";
import { TestQueryProvider } from "@/test/query-provider";

import { useChatTabUnreadPresence } from "./use-chat-tab-unread-presence";

let hasFocus: ReturnType<typeof vi.spyOn>;

/** The app's frame: one client per tab, and the upkeep beside it. */
function AppFrame({ children }: { children: ReactNode }) {
  return (
    <TestQueryProvider>
      <OtherWorkspaceRoomsLive />
      {children}
    </TestQueryProvider>
  );
}

function render(ui: ReactElement) {
  return renderInTest(ui, { wrapper: AppFrame });
}

/**
 * Leave the foreground, learn the rooms changed while away, and come back.
 * The invalidation reads at once (the unread dot needs it); the return then
 * has nothing stale left, so the round is exactly one read.
 */
function invalidateWhileAwayAndReturn() {
  hasFocus.mockReturnValue(false);
  window.dispatchEvent(new Event("blur"));
  window.dispatchEvent(new Event("organization-chat-rooms-changed"));
  hasFocus.mockReturnValue(true);
  window.dispatchEvent(new Event("focus"));
}

function room(partial: Partial<ChatRoom> & Pick<ChatRoom, "id">): ChatRoom {
  return {
    name: partial.name ?? partial.id,
    type: "channel",
    updatedAt: "2026-01-01T00:00:00.000Z",
    unreadCount: 0,
    unreadMentionCount: 0,
    markedUnread: false,
    mutedAt: null,
    userMembers: [],
    ...partial,
  } as ChatRoom;
}

function Harness() {
  const { showUnreadDot } = useChatTabUnreadPresence();
  return (
    <div data-testid="presence" data-show={showUnreadDot ? "yes" : "no"} />
  );
}

// The tab bar's own reads are a phone's: a desktop waits for its sidebar.
beforeEach(() => {
  vi.stubGlobal("innerWidth", 390);
  listElsewhereMock.mockReset();
  listElsewhereMock.mockResolvedValue([]);
});

function elsewhereRoom(partial: Partial<ChatRoom> & Pick<ChatRoom, "id">) {
  return room({
    organizationId: "org-2",
    unreadCount: 1,
    channelUnreadCount: 1,
    ...partial,
  });
}

/** Stands in for the sidebar's list: it shows the Elsewhere rooms too. */
function SidebarList() {
  useOtherWorkspaceRooms({
    currentUserId: "user-1",
    organizationId: "org-1",
    enabled: true,
  });
  useEffect(() => registerMembershipVisibleRoomsPublisher(), []);
  return null;
}

/** Stands in for Catch up's page, which lists the rooms too. */
function CatchUpPage() {
  useOtherWorkspaceRooms({
    currentUserId: "user-1",
    organizationId: "org-1",
    enabled: true,
  });
  return null;
}

describe("Elsewhere rooms in the unread signals", () => {
  beforeEach(() => {
    setAblyConnectionHealthy(false);
    mockPathname = "/chat";
    mockUserId = "user-1";
    mockOrganizationId = "org-1";
    clearRoomReadOverlays();
    clearMembershipVisibleRoomsSnapshot();
    controlSubscribe.mockClear();
    listRoomsMock.mockReset();
    listRoomsMock.mockResolvedValue({
      ok: true,
      value: {
        rooms: [room({ id: "here", unreadCount: 1 })],
        nextCursor: null,
      },
    });
    hasFocus = vi.spyOn(document, "hasFocus").mockReturnValue(true);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("counts them in the tab title, one per room", async () => {
    document.title = "Chats";
    listElsewhereMock.mockResolvedValue([
      elsewhereRoom({ id: "launch" }),
      elsewhereRoom({ id: "design", unreadMentionCount: 2 }),
    ]);

    render(
      <AppMobileChrome>
        <div>chat list</div>
      </AppMobileChrome>,
    );

    await waitFor(() => expect(document.title).toBe("(3) Sokosumi - Home"));
  });

  it("counts a pinned room once in the tab title, and a read one not at all", async () => {
    document.title = "Chats";
    const starredAt = new Date("2026-08-01T00:00:00.000Z");
    listElsewhereMock.mockResolvedValue([
      elsewhereRoom({ id: "pinned-unread", starredAt }),
      elsewhereRoom({
        id: "pinned-read",
        starredAt,
        unreadCount: 0,
        channelUnreadCount: 0,
      }),
    ]);

    render(
      <AppMobileChrome>
        <div>chat list</div>
      </AppMobileChrome>,
    );

    await waitFor(() => expect(document.title).toBe("(2) Sokosumi - Home"));
  });

  describe("the rail's Chats dot, for a pinned room", () => {
    const starredAt = new Date("2026-08-01T00:00:00.000Z");

    beforeEach(() => {
      vi.stubGlobal("innerWidth", 1280);
      listRoomsMock.mockResolvedValue({
        ok: true,
        value: { rooms: [], nextCursor: null },
      });
    });

    function renderToggle() {
      render(
        <SidebarProvider defaultOpen={false}>
          <GlobalRail />
          <SidebarList />
        </SidebarProvider>,
      );
    }

    it("lights for an unread one", async () => {
      listElsewhereMock.mockResolvedValue([
        elsewhereRoom({ id: "pinned-unread", starredAt }),
      ]);

      renderToggle();

      expect(
        await screen.findByRole("button", { name: "chats, chatsUnread" }),
      ).toBeTruthy();
    });

    it("stays dark for a read one", async () => {
      listElsewhereMock.mockResolvedValue([
        elsewhereRoom({
          id: "pinned-read",
          starredAt,
          unreadCount: 0,
          channelUnreadCount: 0,
        }),
      ]);

      renderToggle();

      await waitFor(() => expect(listElsewhereMock).toHaveBeenCalled());
      await act(async () => {});
      // The rail itself is up, so its dot had the chance to show.
      expect(screen.getByRole("button", { name: "chats" })).toBeTruthy();
      expect(
        screen.queryByRole("button", { name: "chats, chatsUnread" }),
      ).toBeNull();
    });
  });

  it("lights the Chats tab's dot for one alone", async () => {
    listRoomsMock.mockResolvedValue({
      ok: true,
      value: { rooms: [], nextCursor: null },
    });
    listElsewhereMock.mockResolvedValue([elsewhereRoom({ id: "launch" })]);

    render(<Harness />);

    await waitFor(() =>
      expect(screen.getByTestId("presence")).toHaveAttribute(
        "data-show",
        "yes",
      ),
    );
  });

  it("leaves out a muted room, as the row does", async () => {
    listRoomsMock.mockResolvedValue({
      ok: true,
      value: { rooms: [], nextCursor: null },
    });
    listElsewhereMock.mockResolvedValue([
      elsewhereRoom({
        id: "launch",
        mutedAt: new Date("2026-09-10T10:00:00Z"),
      }),
    ]);

    render(<Harness />);
    await waitFor(() => expect(listElsewhereMock).toHaveBeenCalled());
    await act(async () => {});

    expect(screen.getByTestId("presence")).toHaveAttribute("data-show", "no");
  });

  it("clears the dot when the room is read", async () => {
    listRoomsMock.mockResolvedValue({
      ok: true,
      value: { rooms: [], nextCursor: null },
    });
    listElsewhereMock.mockResolvedValue([elsewhereRoom({ id: "launch" })]);
    render(<Harness />);
    await waitFor(() =>
      expect(screen.getByTestId("presence")).toHaveAttribute(
        "data-show",
        "yes",
      ),
    );

    act(() => {
      window.dispatchEvent(
        new CustomEvent("organization-chat-room-read", {
          detail: { roomId: "launch" },
        }),
      );
    });

    await waitFor(() =>
      expect(screen.getByTestId("presence")).toHaveAttribute("data-show", "no"),
    );
  });

  it("reads again when a message arrives anywhere", async () => {
    listRoomsMock.mockResolvedValue({
      ok: true,
      value: { rooms: [], nextCursor: null },
    });
    render(<Harness />);
    await waitFor(() => expect(listElsewhereMock).toHaveBeenCalledOnce());
    await act(async () => {});
    expect(screen.getByTestId("presence")).toHaveAttribute("data-show", "no");

    listElsewhereMock.mockResolvedValue([elsewhereRoom({ id: "launch" })]);
    await act(async () => {
      window.dispatchEvent(new Event("organization-chat-rooms-changed"));
    });

    await waitFor(() =>
      expect(screen.getByTestId("presence")).toHaveAttribute(
        "data-show",
        "yes",
      ),
    );
  });

  it("reads again when a lost connection comes back", async () => {
    setAblyConnectionHealthy(true);
    render(<Harness />);
    await waitFor(() => expect(listElsewhereMock).toHaveBeenCalledOnce());
    await act(async () => {});
    listElsewhereMock.mockClear();

    act(() => setAblyConnectionHealthy(false));
    act(() => setAblyConnectionHealthy(true));

    await waitFor(() => expect(listElsewhereMock).toHaveBeenCalledOnce());
  });

  it("shares the sidebar list's read instead of fetching twice", async () => {
    vi.stubGlobal("innerWidth", 1280);
    listElsewhereMock.mockResolvedValue([elsewhereRoom({ id: "launch" })]);

    render(
      <>
        <Harness />
        <SidebarList />
      </>,
    );

    await waitFor(() =>
      expect(screen.getByTestId("presence")).toHaveAttribute(
        "data-show",
        "yes",
      ),
    );
    await act(async () => {
      window.dispatchEvent(
        new CustomEvent("organization-chat-room-read", {
          detail: { roomId: "launch" },
        }),
      );
    });
    await waitFor(() =>
      expect(screen.getByTestId("presence")).toHaveAttribute("data-show", "no"),
    );
    expect(listElsewhereMock).toHaveBeenCalledOnce();
  });

  describe("one read per event, however many surfaces show the rooms", () => {
    async function aMessageArrives() {
      listElsewhereMock.mockClear();
      await act(async () => {
        window.dispatchEvent(new Event("organization-chat-rooms-changed"));
      });
    }

    it("reads once per event with Catch up beside the phone's chrome", async () => {
      render(
        <>
          <Harness />
          <CatchUpPage />
        </>,
      );
      await waitFor(() => expect(listElsewhereMock).toHaveBeenCalledOnce());
      await act(async () => {});
      expect(listElsewhereMock).toHaveBeenCalledOnce();

      await aMessageArrives();

      expect(listElsewhereMock).toHaveBeenCalledOnce();
    });

    it("reads once per event with Catch up beside the sidebar", async () => {
      vi.stubGlobal("innerWidth", 1280);
      render(
        <>
          <SidebarList />
          <CatchUpPage />
        </>,
      );
      await waitFor(() => expect(listElsewhereMock).toHaveBeenCalledOnce());
      await act(async () => {});
      expect(listElsewhereMock).toHaveBeenCalledOnce();

      await aMessageArrives();

      expect(listElsewhereMock).toHaveBeenCalledOnce();
    });

    it("keeps reading when one of them unmounts", async () => {
      const view = render(
        <>
          <CatchUpPage />
          <Harness />
        </>,
      );
      await waitFor(() => expect(listElsewhereMock).toHaveBeenCalledOnce());

      view.rerender(<Harness />);
      await act(async () => {});
      await aMessageArrives();

      await waitFor(() => expect(listElsewhereMock).toHaveBeenCalled());
    });
  });

  it("shares its read with a desktop sidebar that mounts after it", async () => {
    vi.stubGlobal("innerWidth", 1280);
    const view = render(<Harness />);
    await waitFor(() => expect(listElsewhereMock).toHaveBeenCalledOnce());
    await act(async () => {});

    view.rerender(
      <>
        <Harness />
        <SidebarList />
      </>,
    );
    await act(async () => {});

    expect(listElsewhereMock).toHaveBeenCalledOnce();
  });

  it("keeps the count through the read that takes over from a closed list", async () => {
    vi.stubGlobal("innerWidth", 1280);
    listElsewhereMock.mockResolvedValue([elsewhereRoom({ id: "launch" })]);
    const view = render(
      <>
        <Harness />
        <SidebarList />
      </>,
    );
    await waitFor(() =>
      expect(screen.getByTestId("presence")).toHaveAttribute(
        "data-show",
        "yes",
      ),
    );

    // The phone's sheet closes: the rooms hold until the tab's own read lands.
    vi.stubGlobal("innerWidth", 390);
    listElsewhereMock.mockImplementation(() => new Promise(() => {}));
    view.rerender(<Harness />);
    await act(async () => {});

    expect(screen.getByTestId("presence")).toHaveAttribute("data-show", "yes");
  });

  it("starts over in another workspace", async () => {
    listRoomsMock.mockResolvedValue({
      ok: true,
      value: { rooms: [], nextCursor: null },
    });
    listElsewhereMock.mockResolvedValue([elsewhereRoom({ id: "launch" })]);
    const view = render(<Harness />);
    await waitFor(() =>
      expect(screen.getByTestId("presence")).toHaveAttribute(
        "data-show",
        "yes",
      ),
    );

    mockOrganizationId = "org-2";
    listElsewhereMock.mockImplementation(() => new Promise(() => {}));
    view.rerender(<Harness />);
    await act(async () => {});

    expect(screen.getByTestId("presence")).toHaveAttribute("data-show", "no");
  });

  it("shows another user nothing the last one held", async () => {
    listRoomsMock.mockResolvedValue({
      ok: true,
      value: { rooms: [], nextCursor: null },
    });
    listElsewhereMock.mockResolvedValue([elsewhereRoom({ id: "launch" })]);
    const view = render(<Harness />);
    await waitFor(() =>
      expect(screen.getByTestId("presence")).toHaveAttribute(
        "data-show",
        "yes",
      ),
    );

    mockUserId = "";
    view.rerender(<Harness />);
    await act(async () => {});
    expect(screen.getByTestId("presence")).toHaveAttribute("data-show", "no");

    mockUserId = "user-2";
    listElsewhereMock.mockImplementation(() => new Promise(() => {}));
    view.rerender(<Harness />);
    await act(async () => {});
    expect(screen.getByTestId("presence")).toHaveAttribute("data-show", "no");
  });

  it("carries the rail's Chats dot while the sidebar is collapsed", async () => {
    vi.stubGlobal("innerWidth", 1280);
    listRoomsMock.mockResolvedValue({
      ok: true,
      value: { rooms: [], nextCursor: null },
    });
    listElsewhereMock.mockResolvedValue([elsewhereRoom({ id: "launch" })]);

    render(
      <SidebarProvider defaultOpen={false}>
        <GlobalRail />
        <SidebarList />
      </SidebarProvider>,
    );

    const chats = await screen.findByRole("button", {
      name: "chats, chatsUnread",
    });
    expect(chats).toHaveAttribute("aria-pressed", "false");
    expect(chats).toHaveAttribute("aria-current", "location");
  });
});

describe("useChatTabUnreadPresence", () => {
  beforeEach(() => {
    setAblyConnectionHealthy(false);
    mockPathname = "/chat";
    mockUserId = "user-1";
    mockOrganizationId = "org-1";
    clearRoomReadOverlays();
    clearMembershipVisibleRoomsSnapshot();
    controlSubscribe.mockClear();
    listRoomsMock.mockReset();
    listRoomsMock.mockResolvedValue({
      ok: true,
      value: { rooms: [], nextCursor: null },
    });
    hasFocus = vi.spyOn(document, "hasFocus").mockReturnValue(true);
  });

  afterEach(() => {
    cleanup();
    clearRoomReadOverlays();
    clearMembershipVisibleRoomsSnapshot();
    vi.restoreAllMocks();
  });

  it.each(["hidden", "unfocused"])(
    "keeps mobile room unread current while %s without mounting the tab bar",
    async (away) => {
      document.title = "Chats";
      const visibility = vi
        .spyOn(document, "visibilityState", "get")
        .mockReturnValue("visible");
      const { rerender } = render(
        <AppMobileChrome>
          <div>room content</div>
        </AppMobileChrome>,
      );
      await act(async () => {});
      listRoomsMock.mockClear();
      mockPathname = "/chat/rooms/selected";
      rerender(
        <AppMobileChrome>
          <div>room content</div>
        </AppMobileChrome>,
      );
      expect(screen.queryByTestId("mobile-nav")).toBeNull();
      listRoomsMock.mockResolvedValue({
        ok: true,
        value: {
          rooms: [
            room({ id: "selected", unreadCount: 2 }),
            room({ id: "foreign", unreadCount: 3 }),
            room({
              id: "muted",
              unreadCount: 1,
              mutedAt: new Date("2026-09-10T10:00:00Z"),
            }),
          ],
          nextCursor: null,
        },
      });
      await act(async () => {
        visibility.mockReturnValue(away === "hidden" ? "hidden" : "visible");
        hasFocus.mockReturnValue(false);
        document.dispatchEvent(new Event("visibilitychange"));
        const handler = controlSubscribe.mock.calls.find(
          ([name]) => name === "chat_rooms_changed",
        )?.[1];
        expect(handler).toBeTypeOf("function");
        handler({
          data: {
            collections: ["active"],
            roomId: "foreign",
            at: "2026-09-10T12:00:00Z",
          },
        });
      });
      expect(document.title).toBe("(2) Sokosumi - Chat");
      expect(listRoomsMock).toHaveBeenCalledTimes(1);
      mockPathname = "/chat";
      rerender(
        <AppMobileChrome>
          <div>chat list</div>
        </AppMobileChrome>,
      );
      expect(screen.getByTestId("mobile-nav")).toHaveAttribute(
        "data-unread",
        "true",
      );
      expect(document.title).toBe("(2) Sokosumi - Home");
      expect(listRoomsMock).toHaveBeenCalledTimes(1);
    },
  );

  // The open room feeds the dot like any other, so a control event about it is
  // a reason to read.
  it("reads for a control event about the open room", async () => {
    mockPathname = "/chat/rooms/selected";
    render(
      <AppMobileChrome>
        <div>room content</div>
      </AppMobileChrome>,
    );
    await act(async () => {});
    listRoomsMock.mockClear();
    await act(async () => {
      const handler = controlSubscribe.mock.calls.find(
        ([name]) => name === "chat_rooms_changed",
      )?.[1];
      expect(handler).toBeTypeOf("function");
      handler({
        data: {
          collections: ["active"],
          roomId: "selected",
          at: "2026-09-10T12:00:00Z",
        },
      });
    });
    expect(listRoomsMock).toHaveBeenCalled();
  });

  it("preserves the latest sidebar unread while the handoff read is pending", async () => {
    const releaseSidebar = registerMembershipVisibleRoomsPublisher();
    publishMembershipVisibleRooms([], "org-1", "user-1");
    render(<Harness />);
    await act(async () => {
      publishMembershipVisibleRooms(
        [room({ id: "foreign", unreadCount: 1 })],
        "org-1",
        "user-1",
      );
    });
    expect(screen.getByTestId("presence")).toHaveAttribute("data-show", "yes");

    listRoomsMock.mockImplementation(() => new Promise(() => {}));
    await act(async () => {
      releaseSidebar();
    });
    expect(screen.getByTestId("presence")).toHaveAttribute("data-show", "yes");
  });

  it("mirrors a live sidebar list instead of reading the active collection itself", async () => {
    const releaseSidebar = registerMembershipVisibleRoomsPublisher();
    publishMembershipVisibleRooms(
      [room({ id: "a", unreadCount: 1 })],
      "org-1",
      "user-1",
    );
    render(<Harness />);
    await act(async () => {});
    expect(listRoomsMock).not.toHaveBeenCalled();
    expect(screen.getByTestId("presence")).toHaveAttribute("data-show", "yes");

    await act(async () => {
      publishMembershipVisibleRooms([room({ id: "a" })], "org-1", "user-1");
    });
    expect(screen.getByTestId("presence")).toHaveAttribute("data-show", "no");

    await act(async () => {
      releaseSidebar();
    });
    expect(listRoomsMock).toHaveBeenCalledTimes(1);
  });

  it("seeds the unread dot from the session snapshot before fetch", () => {
    publishMembershipVisibleRooms(
      [room({ id: "a", unreadCount: 2 })],
      "org-1",
      "user-1",
    );

    listRoomsMock.mockReturnValueOnce(new Promise(() => {}));
    render(<Harness />);

    expect(screen.getByTestId("presence")).toHaveAttribute("data-show", "yes");
  });

  it("applies room-read overlay when seeding from the session snapshot", () => {
    const stale = room({ id: "a", unreadCount: 3 });
    publishMembershipVisibleRooms([stale], "org-1", "user-1");
    rememberRoomRead({
      id: "a",
      updatedAt: stale.updatedAt,
      unreadCount: 0,
      unreadMentionCount: 0,
      markedUnread: false,
    });

    listRoomsMock.mockReturnValueOnce(new Promise(() => {}));
    render(<Harness />);

    expect(screen.getByTestId("presence")).toHaveAttribute("data-show", "no");
  });

  it("shows unread when a non-active room has attention", async () => {
    listRoomsMock.mockResolvedValue({
      ok: true,
      value: { rooms: [room({ id: "a", unreadCount: 2 })], nextCursor: null },
    });

    render(<Harness />);

    await waitFor(() => {
      expect(screen.getByTestId("presence")).toHaveAttribute(
        "data-show",
        "yes",
      );
    });
  });

  // Opening a Direct answers with the room and zeroed counts it never counted.
  it("keeps a room's unread when the room is opened again", async () => {
    listRoomsMock.mockResolvedValue({
      ok: true,
      value: { rooms: [room({ id: "a", unreadCount: 2 })], nextCursor: null },
    });
    render(<Harness />);
    await waitFor(() => {
      expect(screen.getByTestId("presence")).toHaveAttribute(
        "data-show",
        "yes",
      );
    });

    act(() => {
      window.dispatchEvent(
        new CustomEvent(ORGANIZATION_CHAT_ROOMS_CHANGED_EVENT, {
          detail: { room: room({ id: "a", unreadCount: 0 }) },
        }),
      );
    });

    expect(screen.getByTestId("presence")).toHaveAttribute("data-show", "yes");
  });

  it("shows unread for the active room when that room reports attention", async () => {
    mockPathname = "/chat/rooms/a";
    listRoomsMock.mockResolvedValue({
      ok: true,
      value: { rooms: [room({ id: "a", unreadCount: 2 })], nextCursor: null },
    });

    render(<Harness />);

    await waitFor(() => {
      expect(listRoomsMock).toHaveBeenCalled();
    });
    expect(screen.getByTestId("presence")).toHaveAttribute("data-show", "yes");
  });

  it("keeps previous presence when a later poll fails", async () => {
    listRoomsMock
      .mockResolvedValueOnce({
        ok: true,
        value: { rooms: [room({ id: "a", unreadCount: 1 })], nextCursor: null },
      })
      .mockResolvedValueOnce({
        ok: false,
        error: { code: "INTERNAL_SERVER_ERROR", message: "fail" },
      });

    render(<Harness />);

    await waitFor(() => {
      expect(screen.getByTestId("presence")).toHaveAttribute(
        "data-show",
        "yes",
      );
    });

    await act(async () => invalidateWhileAwayAndReturn());

    await waitFor(() => {
      expect(listRoomsMock).toHaveBeenCalledTimes(2);
    });
    expect(screen.getByTestId("presence")).toHaveAttribute("data-show", "yes");
  });

  it("clears presence after a room-read event for the last unread room", async () => {
    const unread = room({ id: "a", unreadCount: 3 });
    listRoomsMock.mockResolvedValue({
      ok: true,
      value: { rooms: [unread], nextCursor: null },
    });

    render(<Harness />);

    await waitFor(() => {
      expect(screen.getByTestId("presence")).toHaveAttribute(
        "data-show",
        "yes",
      );
    });

    await act(async () => {
      window.dispatchEvent(
        new CustomEvent("organization-chat-room-read", {
          detail: {
            roomId: "a",
            room: room({
              id: "a",
              unreadCount: 0,
              unreadMentionCount: 0,
              markedUnread: false,
            }),
          },
        }),
      );
    });

    expect(screen.getByTestId("presence")).toHaveAttribute("data-show", "no");
  });
});

describe("authoritative tab attention", () => {
  beforeEach(() => {
    setAblyConnectionHealthy(false);
    mockPathname = "/chat";
    mockUserId = "user-1";
    mockOrganizationId = "org-1";
    clearRoomReadOverlays();
    clearMembershipVisibleRoomsSnapshot();
    controlSubscribe.mockClear();
    listRoomsMock.mockReset();
    hasFocus = vi.spyOn(document, "hasFocus").mockReturnValue(true);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("never overlaps a slow read and re-arms the fallback poll after it completes", async () => {
    vi.useFakeTimers();
    const responseDelayMs = 16_000;
    listRoomsMock.mockImplementation(
      () =>
        new Promise((resolve) => {
          setTimeout(
            () =>
              resolve({
                ok: true,
                value: {
                  rooms: [room({ id: "slow-room", unreadCount: 4 })],
                  nextCursor: null,
                },
              }),
            responseDelayMs,
          );
        }),
    );
    const { unmount } = render(<Harness />);
    try {
      await act(async () => {
        await vi.advanceTimersByTimeAsync(60_000);
      });
      // Mount read (0–16s), 15s fallback timer, second read (31–47s), timer.
      expect(listRoomsMock).toHaveBeenCalledTimes(2);
      expect(screen.getByTestId("presence")).toHaveAttribute(
        "data-show",
        "yes",
      );
    } finally {
      unmount();
      vi.useRealTimers();
    }
  });

  it("shows remote Mark unread at the same timestamp despite a local read snapshot", async () => {
    const readRoom = room({ id: "a" });
    rememberRoomRead(readRoom);
    listRoomsMock.mockResolvedValue({
      ok: true,
      value: { rooms: [{ ...readRoom, markedUnread: true }], nextCursor: null },
    });
    render(<Harness />);

    await waitFor(() =>
      expect(screen.getByTestId("presence")).toHaveAttribute(
        "data-show",
        "yes",
      ),
    );
  });

  it("clears the dot after remote Thread Look without changing room activity", async () => {
    const unread = room({ id: "a", unreadCount: 2 });
    rememberRoomRead(unread);
    publishMembershipVisibleRooms([unread], "org-1", "user-1");
    listRoomsMock.mockResolvedValue({
      ok: true,
      value: { rooms: [{ ...unread, unreadCount: 0 }], nextCursor: null },
    });
    render(<Harness />);

    await waitFor(() =>
      expect(screen.getByTestId("presence")).toHaveAttribute("data-show", "no"),
    );
  });

  it("queues one follow-up read behind an in-flight read instead of overlapping", async () => {
    const older = Promise.withResolvers<ListResult>();
    const newer = Promise.withResolvers<ListResult>();
    listRoomsMock
      .mockReturnValueOnce(older.promise)
      .mockReturnValueOnce(newer.promise);
    render(<Harness />);
    await act(async () => {
      window.dispatchEvent(new Event("organization-chat-rooms-changed"));
      window.dispatchEvent(new Event("organization-chat-rooms-changed"));
    });
    expect(listRoomsMock).toHaveBeenCalledTimes(1);

    await act(async () =>
      older.resolve({
        ok: true,
        value: { rooms: [room({ id: "a" })], nextCursor: null },
      }),
    );
    expect(screen.getByTestId("presence")).toHaveAttribute("data-show", "no");
    expect(listRoomsMock).toHaveBeenCalledTimes(2);
    await act(async () =>
      newer.resolve({
        ok: true,
        value: { rooms: [room({ id: "a", unreadCount: 1 })], nextCursor: null },
      }),
    );
    expect(screen.getByTestId("presence")).toHaveAttribute("data-show", "yes");
  });

  it.each(["hidden", "unfocused"])(
    "reads a control event on a non-chat page while %s with simultaneous control mounts",
    async (away) => {
      mockPathname = "/agents";
      const visibility = vi
        .spyOn(document, "visibilityState", "get")
        .mockReturnValue("visible");
      listRoomsMock.mockResolvedValue({
        ok: true,
        value: { rooms: [room({ id: "a" })], nextCursor: null },
      });
      render(
        <>
          <ChatControlListBridge currentUserId="user-1" />
          <ChatControlListBridge currentUserId="user-1" />
          <Harness />
        </>,
      );
      await waitFor(() => {
        expect(listRoomsMock).toHaveBeenCalled();
      });
      listRoomsMock.mockClear();
      listRoomsMock.mockResolvedValue({
        ok: true,
        value: { rooms: [room({ id: "a", unreadCount: 2 })], nextCursor: null },
      });

      await act(async () => {
        visibility.mockReturnValue(away === "hidden" ? "hidden" : "visible");
        hasFocus.mockReturnValue(false);
        document.dispatchEvent(new Event("visibilitychange"));
        const handler = controlSubscribe.mock.calls.find(
          ([name]) => name === "chat_rooms_changed",
        )?.[1];
        expect(handler).toBeTypeOf("function");
        handler({
          data: {
            collections: ["active"],
            roomId: "a",
            at: "2026-09-10T12:00:00.000Z",
          },
        });
      });

      await waitFor(() => {
        expect(screen.getByTestId("presence")).toHaveAttribute(
          "data-show",
          "yes",
        );
      });
      expect(listRoomsMock).toHaveBeenCalledTimes(1);
    },
  );

  it("ignores invalidations that do not name the active collection", async () => {
    render(<Harness />);
    await act(async () => undefined);
    listRoomsMock.mockClear();

    await act(async () => {
      window.dispatchEvent(
        new CustomEvent("organization-chat-rooms-changed", {
          detail: { collections: ["archived"] },
        }),
      );
    });
    expect(listRoomsMock).not.toHaveBeenCalled();
  });

  it("discards an in-flight read after a workspace switch", async () => {
    const older = Promise.withResolvers<ListResult>();
    const newer = Promise.withResolvers<ListResult>();
    listRoomsMock
      .mockReturnValueOnce(older.promise)
      .mockReturnValueOnce(newer.promise);
    const { rerender } = render(<Harness />);
    await act(async () => undefined);

    mockOrganizationId = "org-2";
    rerender(<Harness />);
    await act(async () =>
      older.resolve({
        ok: true,
        value: { rooms: [room({ id: "a", unreadCount: 5 })], nextCursor: null },
      }),
    );

    expect(screen.getByTestId("presence")).toHaveAttribute("data-show", "no");
    await act(async () =>
      newer.resolve({
        ok: true,
        value: { rooms: [room({ id: "b", unreadCount: 1 })], nextCursor: null },
      }),
    );
    expect(screen.getByTestId("presence")).toHaveAttribute("data-show", "yes");
  });

  it("protects a local read completed during a tab refresh", async () => {
    const response = Promise.withResolvers<ListResult>();
    listRoomsMock.mockReturnValue(response.promise);
    render(<Harness />);
    const readRoom = room({ id: "a" });
    const token = beginRoomAttentionChange(readRoom);
    settleRoomAttentionChange(readRoom.id, token, readRoom);

    await act(async () =>
      response.resolve({
        ok: true,
        value: { rooms: [{ ...readRoom, unreadCount: 1 }], nextCursor: null },
      }),
    );
    expect(screen.getByTestId("presence")).toHaveAttribute("data-show", "no");
  });
});
