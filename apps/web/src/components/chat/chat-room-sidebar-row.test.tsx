import type { ChatRoom } from "@sokosumi/core-client";
import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ForesightManager } from "js.foresight";
import {
  type ComponentProps,
  cloneElement,
  createContext,
  isValidElement,
  type ReactElement,
  type ReactNode,
  type Ref,
  useContext,
  useState,
} from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  CHAT_CHATS_LIST_PATH,
  chatRoomEditHref,
} from "@/app/chat/utils/chat-route-base";
import { makeRoom, makeUser } from "./__tests__/chat-room-fixtures";

const {
  leaveRoomActionMock,
  replaceMock,
  pushMock,
  refreshMock,
  notifyMock,
  showRoomUnreadCountMock,
  roomSearchParams,
} = vi.hoisted(() => ({
  leaveRoomActionMock: vi.fn(),
  replaceMock: vi.fn(),
  pushMock: vi.fn(),
  refreshMock: vi.fn(),
  notifyMock: vi.fn(),
  showRoomUnreadCountMock: vi.fn(() => false),
  roomSearchParams: { current: new URLSearchParams() },
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({
    replace: replaceMock,
    push: pushMock,
    refresh: refreshMock,
  }),
  useSearchParams: () => roomSearchParams.current,
  usePathname: () => "/chat/rooms/room-open",
}));

vi.mock("next/link", () => ({
  default: ({
    children,
    href,
    ref,
    replace: _replace,
    prefetch: _prefetch,
    scroll: _scroll,
    ...props
  }: ComponentProps<"a"> & {
    children: ReactNode;
    href: string;
    ref?: Ref<HTMLAnchorElement>;
    replace?: boolean;
    prefetch?: boolean;
    scroll?: boolean;
  }) => (
    <a href={href} ref={ref} {...props}>
      {children}
    </a>
  ),
}));

// The row's numbers resolve by full key
// path, so a typo in the namespace fails here instead of passing on a bare key
// that happens to match. The real
// catalog and the real ICU plurals are bound in
// `__tests__/chat-room-sidebar-row-messages.test.tsx`.
vi.mock("next-intl", () => ({
  useTranslations:
    (namespace?: string) =>
    (key: string, values?: Record<string, string | number>) => {
      const catalogKeys: Record<string, string> = {
        "App.Channels.RoomUnread.unreadMessages": `${values?.count ?? ""} unread messages`,
        "App.Channels.RoomUnread.unreadMessagesCapped": `More than ${values?.max ?? ""} unread messages`,
        "App.Channels.RoomMentions.mentions": `${values?.count ?? ""} mentions`,
        "App.Channels.RoomMentions.mentionsCapped": `More than ${values?.max ?? ""} mentions`,
      };
      const catalogValue = catalogKeys[`${namespace ?? ""}.${key}`];
      if (catalogValue !== undefined) {
        return catalogValue;
      }

      const translations: Record<string, string> = {
        leave: "Leave channel",
        leaveConfirmTitle: `Leave ${values?.name ?? ""}?`,
        leaveConfirmDescription: `Leave description for ${values?.name ?? ""}`,
        leaveConfirm: "Leave channel",
        leaveSuccess: `You left ${values?.name ?? ""}.`,
        cancel: "Cancel",
        markUnread: "Mark as unread",
        editChannel: "Edit channel",
        "RoomRoster.title": "Members",
        "GroupName.rename": "Rename",
        pin: "Pin",
        unpin: "Unpin",
        mute: "Mute",
        unmute: "Unmute",
        settings: "Settings",
        roomMenu: `Chat actions for ${values?.name ?? ""}`,
        actionFailed: "Could not update this chat. Try again.",
      };
      return translations[key] ?? key;
    },
}));

vi.mock("sonner", () => ({
  toast: {
    success: vi.fn(),
    error: vi.fn(),
  },
}));

vi.mock("@/app/chat/actions", () => ({
  leaveRoomAction: (...args: unknown[]) => leaveRoomActionMock(...args),
}));

vi.mock("@/lib/auth/auth.client", () => ({
  useSession: () => ({
    data: { user: { id: "me", name: "Me", email: "me@example.com" } },
  }),
}));

vi.mock("@/components/chat/use-show-room-unread-count", () => ({
  useShowRoomUnreadCount: () => showRoomUnreadCountMock(),
}));

vi.mock("@/components/chat/organization-chat-events", () => ({
  notifyOrganizationChatRoomsChanged: (...args: unknown[]) =>
    notifyMock(...args),
}));

vi.mock("@/components/chat/organization-chat-list.actions", () => ({
  markOrganizationChatRoomUnreadAction: vi.fn(),
  muteOrganizationChatRoomAction: vi.fn(),
  pinOrganizationChatRoomAction: vi.fn(),
  unmuteOrganizationChatRoomAction: vi.fn(),
  unpinOrganizationChatRoomAction: vi.fn(),
}));

vi.mock("@/components/ui/sheet", () => ({
  SheetClose: ({
    children,
    asChild,
  }: {
    children: ReactNode;
    asChild?: boolean;
  }) => (asChild && isValidElement(children) ? children : <>{children}</>),
}));

// The real module under the overrides, so `SidebarRowSlot` — the shared
// leading slot every row sits its mark in — is the one the app ships.
vi.mock("@/components/ui/sidebar", async () => ({
  ...(await vi.importActual<typeof import("@/components/ui/sidebar")>(
    "@/components/ui/sidebar",
  )),
  // `className` and `lines` ride the wrapper: how many lines the row holds is
  // what this component decides and the real primitive turns into a height,
  // so a mock that swallowed them would leave the one exception to the row
  // height rule untested.
  SidebarMenuButton: ({
    children,
    asChild,
    className,
    lines,
  }: {
    children: ReactNode;
    asChild?: boolean;
    className?: string;
    lines?: 1 | 2;
  }) => (
    <div
      data-testid="sidebar-menu-button"
      data-lines={lines}
      className={className}
    >
      {asChild && isValidElement(children) ? children : <div>{children}</div>}
    </div>
  ),
  SidebarMenuItem: ({ children }: { children: ReactNode }) => (
    <li>{children}</li>
  ),
}));

vi.mock("@/components/ui/dropdown-menu", () => {
  interface DropdownMenuContextValue {
    open: boolean;
    setOpen: (open: boolean) => void;
  }

  const DropdownMenuContext = createContext<DropdownMenuContextValue | null>(
    null,
  );

  function DropdownMenu({ children }: { children: ReactNode }) {
    const [open, setOpen] = useState(false);
    return (
      <DropdownMenuContext.Provider value={{ open, setOpen }}>
        <div>{children}</div>
      </DropdownMenuContext.Provider>
    );
  }

  function DropdownMenuTrigger({
    children,
    asChild,
  }: {
    children: ReactNode;
    asChild?: boolean;
  }) {
    const context = useContext(DropdownMenuContext);
    if (!context) return null;

    const handleClick = () => {
      context.setOpen(!context.open);
    };

    if (asChild && isValidElement(children)) {
      return cloneElement(children as ReactElement<{ onClick?: () => void }>, {
        onClick: handleClick,
      });
    }

    return (
      <button type="button" onClick={handleClick}>
        {children}
      </button>
    );
  }

  function DropdownMenuContent({ children }: { children: ReactNode }) {
    const context = useContext(DropdownMenuContext);
    if (!context?.open) return null;
    return <div>{children}</div>;
  }

  function DropdownMenuItem({
    children,
    onSelect,
    disabled,
    asChild,
  }: {
    children: ReactNode;
    onSelect?: () => void;
    disabled?: boolean;
    asChild?: boolean;
  }) {
    if (asChild && isValidElement(children)) {
      return cloneElement(
        children as ReactElement<{
          role?: string;
          "aria-disabled"?: boolean;
          onClick?: () => void;
        }>,
        {
          role: "menuitem",
          "aria-disabled": disabled || undefined,
          onClick: () => {
            if (disabled) return;
            onSelect?.();
          },
        },
      );
    }

    return (
      <button
        type="button"
        role="menuitem"
        disabled={disabled}
        onClick={() => {
          if (disabled) return;
          onSelect?.();
        }}
      >
        {children}
      </button>
    );
  }

  function DropdownMenuSeparator() {
    return <div data-slot="dropdown-menu-separator" />;
  }

  return {
    DropdownMenu,
    DropdownMenuTrigger,
    DropdownMenuContent,
    DropdownMenuItem,
    DropdownMenuSeparator,
  };
});

vi.mock("@/components/ui/alert-dialog", () => {
  function AlertDialog({
    open,
    children,
  }: {
    open: boolean;
    children: ReactNode;
  }) {
    return open ? <div role="alertdialog">{children}</div> : null;
  }

  function Passthrough({ children }: { children: ReactNode }) {
    return <>{children}</>;
  }

  function AlertDialogAction({
    children,
    onClick,
    disabled,
  }: {
    children: ReactNode;
    onClick?: (event: { preventDefault: () => void }) => void;
    disabled?: boolean;
  }) {
    return (
      <button
        type="button"
        disabled={disabled}
        onClick={() =>
          onClick?.({
            preventDefault: () => undefined,
          })
        }
      >
        {children}
      </button>
    );
  }

  function AlertDialogCancel({
    children,
    disabled,
  }: {
    children: ReactNode;
    disabled?: boolean;
  }) {
    return (
      <button type="button" disabled={disabled}>
        {children}
      </button>
    );
  }

  return {
    AlertDialog,
    AlertDialogAction,
    AlertDialogCancel,
    AlertDialogContent: Passthrough,
    AlertDialogDescription: ({ children }: { children: ReactNode }) => (
      <p>{children}</p>
    ),
    AlertDialogFooter: Passthrough,
    AlertDialogHeader: Passthrough,
    AlertDialogTitle: ({ children }: { children: ReactNode }) => (
      <h2>{children}</h2>
    ),
  };
});

import { toast } from "sonner";
import { NavigationProgress } from "@/components/navigation-progress.client";
import { startNavigation } from "@/test/pending-navigation";
import { ChatRoomSidebarRow } from "./chat-room-sidebar-row";
import {
  markOrganizationChatRoomUnreadAction,
  muteOrganizationChatRoomAction,
  pinOrganizationChatRoomAction,
} from "./organization-chat-list.actions";
import {
  applyRoomReadOverlays,
  beginRoomAttentionChange,
  beginRoomAttentionRefresh,
  clearRoomReadOverlays,
  reconcileRoomAttention,
  rememberRoomRead,
  settleRoomAttentionChange,
} from "./room-read-overlay";

async function openRoomMenu(label = "general") {
  const user = userEvent.setup();
  await user.click(
    screen.getByRole("button", { name: `Chat actions for ${label}` }),
  );
  return user;
}

describe("ChatRoomSidebarRow leading slot", () => {
  it("wraps any room leading icon in the shared 24px slot", () => {
    const { container } = render(
      <ChatRoomSidebarRow
        room={makeRoom()}
        href="/chat/rooms/room-1"
        label="general"
        isActive={false}
        leading={<span data-testid="custom-leading">#</span>}
        onRoomUpdated={vi.fn()}
      />,
    );

    const leading = screen.getByTestId("custom-leading");
    const slot = leading.parentElement;
    expect(slot).not.toBeNull();
    // The slot the sidebar primitive owns, not a box this row builds.
    expect(slot?.getAttribute("data-slot")).toBe("sidebar-row-slot");
    const tokens = slot?.className.split(" ") ?? [];
    expect(tokens).toContain("h-6");
    expect(tokens).toContain("min-w-6");
    expect(tokens).toContain("shrink-0");
    expect(tokens).toContain("items-center");
    expect(tokens).toContain("justify-center");

    // Slot is a direct child of the room link so every room type shares the same column.
    const link = container.querySelector('a[href="/chat/rooms/room-1"]');
    expect(link?.firstElementChild).toBe(slot);
  });
});

describe("ChatRoomSidebarRow trailing link", () => {
  it("puts its own link between the room and the room menu, at rest", () => {
    const { container } = render(
      <ChatRoomSidebarRow
        room={makeRoom()}
        href="/chat/rooms/room-1"
        label="Juno"
        subtitle={<span aria-hidden>Working now</span>}
        trailingLink={<a href="/agents">All Soko Bots</a>}
        isActive={false}
        leading={<span>J</span>}
        onRoomUpdated={vi.fn()}
      />,
    );

    // Tab order: the room, then the team, then the room's menu.
    const controls = [
      ...container.querySelectorAll(
        '[data-slot="room-row-main"] a, [data-slot="room-row-main"] button',
      ),
    ].map((el) => el.getAttribute("href") ?? el.getAttribute("aria-label"));
    expect(controls).toEqual([
      "/chat/rooms/room-1",
      "/agents",
      "Chat actions for Juno",
    ]);
    // Status under the name: a second line, not the name line's end.
    expect(
      container
        .querySelector('[data-testid="sidebar-menu-button"]')
        ?.getAttribute("data-lines"),
    ).toBe("2");
    // The name stops short of the link, which shows at rest.
    const spacer = container.querySelector(
      '[data-slot="room-trailing-spacer"]',
    );
    // Menu, gap and the link's own 40px box (32px from `md`).
    expect(spacer?.className).toContain("[@media(hover:hover)]:w-20");
    expect(spacer?.className).toContain("[@media(hover:hover)]:md:w-14");
    expect(spacer?.className).toContain("[@media(hover:none)]:w-20");
    expect(spacer?.className).toContain("[@media(hover:none)]:md:w-14");
  });
});

describe("ChatRoomSidebarRow row height", () => {
  function heightTokens(props: { subtitle?: string }) {
    const { container } = render(
      <ChatRoomSidebarRow
        room={makeRoom()}
        href="/chat/rooms/room-1"
        label="general"
        isActive={false}
        leading={<span data-testid="custom-leading">#</span>}
        onRoomUpdated={vi.fn()}
        {...props}
      />,
    );
    // The primitive merges this onto the row's own classes; the mock keeps it
    // on the wrapper so the row's own decision is what is asserted.
    return (
      container
        .querySelector('[data-testid="sidebar-menu-button"]')
        ?.className.split(/\s+/)
        .filter(Boolean) ?? []
    );
  }

  it("adds nothing to the row primitive's height on an ordinary room", () => {
    expect(
      render(
        <ChatRoomSidebarRow
          room={makeRoom()}
          href="/chat/rooms/room-1"
          label="general"
          isActive={false}
          leading={<span>#</span>}
          onRoomUpdated={vi.fn()}
        />,
      ).container.querySelector('[data-slot="room-status-reveal"]'),
    ).toBeNull();

    // `h-11 md:h-7` lives on `sidebarMenuButtonVariants`, pinned by
    // `ui/__tests__/sidebar-geometry.test.tsx`. A room row used to
    // restate it here, which is how the two could drift apart.
    expect(heightTokens({})).toEqual([]);
  });

  function lines(props: { subtitle?: string }) {
    const { container } = render(
      <ChatRoomSidebarRow
        room={makeRoom()}
        href="/chat/rooms/room-1"
        label="general"
        isActive={false}
        leading={<span>#</span>}
        onRoomUpdated={vi.fn()}
        {...props}
      />,
    );
    return container
      .querySelector('[data-testid="sidebar-menu-button"]')
      ?.getAttribute("data-lines");
  }

  it("asks the primitive for a second line for a guest row's host organisation", () => {
    // One of the items allowed a second line. What that costs in height is
    // the primitive's (`ui/__tests__/sidebar-geometry.test.tsx`), so the row
    // asks for two lines and names no height of its own.
    expect(lines({ subtitle: "Hosted by Acme" })).toBe("2");
    expect(heightTokens({ subtitle: "Hosted by Acme" })).toEqual([]);
    expect(lines({})).toBe("1");
  });
});

describe("ChatRoomSidebarRow status", () => {
  it("draws a status at the end of the name's line and says it after the name", () => {
    const { container } = render(
      <ChatRoomSidebarRow
        room={makeRoom()}
        href="/chat/rooms/room-1"
        label="Juno"
        status={<span>Active 1m ago</span>}
        isActive={false}
        leading={<span>J</span>}
        onRoomUpdated={vi.fn()}
      />,
    );

    const [status] = screen
      .getAllByText("Active 1m ago")
      .map((element) => element.parentElement);
    expect(status).not.toHaveAttribute("aria-hidden");
    expect(status?.parentElement).toHaveTextContent("Juno, Active 1m ago");
    // Name first, then the status: "Juno, Active 1m ago". (The test's
    // leading "J" is a stand-in mark; the test DOM spaces inline spans.)
    expect(
      container.querySelector('a[href="/chat/rooms/room-1"]'),
    ).toHaveAccessibleName(/Juno ?, Active 1m ago$/);
    // The full words, for keyboard focus to reveal under the row.
    const reveal = container.querySelector('[data-slot="room-status-reveal"]');
    expect(reveal).toHaveTextContent("Active 1m ago");
    expect(reveal).toHaveAttribute("aria-hidden");
    // One line still: the status shares the name's.
    expect(
      container
        .querySelector('[data-testid="sidebar-menu-button"]')
        ?.getAttribute("data-lines"),
    ).toBe("1");
  });
});

describe("ChatRoomSidebarRow unread threads", () => {
  const unreadThread = {
    parentMessageId: "550e8400-e29b-41d4-a716-446655440b01",
    firstUnreadReplyId: "550e8400-e29b-41d4-a716-446655440c01",
    parentContent: "Vendor-wide rollout",
    unreadReplyCount: 2,
  };

  function renderRoom(room: Partial<ChatRoom>) {
    render(
      <ChatRoomSidebarRow
        room={makeRoom(room)}
        href="/chat/rooms/room-1"
        label="general"
        isActive={false}
        leading={<span>#</span>}
        onRoomUpdated={vi.fn()}
      />,
    );
  }

  it("lists a room's unread threads under its row", () => {
    renderRoom({
      threadUnreadCount: 2,
      unreadThreadCount: 1,
      unreadThreads: [unreadThread],
    });

    expect(
      document.querySelector('[data-slot="room-thread-rows"]'),
    ).not.toBeNull();
    expect(screen.getByText("Vendor-wide rollout")).toBeInTheDocument();
  });

  // The trailing cluster is centred on its positioned ancestor. Were that the
  // whole item, the badge and the menu would land on the inset rows.
  it("keeps the row's trailing cluster off the inset thread rows", () => {
    renderRoom({
      threadUnreadCount: 2,
      unreadThreadCount: 1,
      unreadThreads: [unreadThread],
    });

    const main = document.querySelector('[data-slot="room-row-main"]');
    expect(
      main?.contains(document.querySelector('[data-slot="room-trailing"]')),
    ).toBe(true);
    expect(
      main?.contains(document.querySelector('[data-slot="room-thread-rows"]')),
    ).toBe(false);
  });

  it("lists nothing while the rows are being reordered", () => {
    render(
      <ChatRoomSidebarRow
        room={makeRoom({
          threadUnreadCount: 2,
          unreadThreadCount: 1,
          unreadThreads: [unreadThread],
        })}
        href="/chat/rooms/room-1"
        label="general"
        isActive={false}
        leading={<span>#</span>}
        onRoomUpdated={vi.fn()}
        reorderHandle={<button type="button">Move</button>}
      />,
    );

    expect(document.querySelector('[data-slot="room-thread-rows"]')).toBeNull();
  });

  it("watches the room link for an approach, but not the open room or rows being reordered", () => {
    const watched = () =>
      ForesightManager.instance.registeredElements.has(
        screen.getByRole("link", { name: /general/ }),
      );
    const row = (reorderHandle?: ReactNode, isActive = false) => (
      <ChatRoomSidebarRow
        room={makeRoom()}
        href="/chat/rooms/room-1"
        label="general"
        isActive={isActive}
        leading={<span>#</span>}
        onRoomUpdated={vi.fn()}
        reorderHandle={reorderHandle}
      />
    );
    const view = render(row());
    expect(watched()).toBe(true);

    view.rerender(row(<button type="button">Move</button>));
    expect(watched()).toBe(false);

    view.rerender(row());
    expect(watched()).toBe(true);
    view.rerender(row(undefined, true));
    expect(watched()).toBe(false);
  });

  it("lists nothing under a room with no unread thread", () => {
    renderRoom({ unreadCount: 2, channelUnreadCount: 2 });

    expect(document.querySelector('[data-slot="room-thread-rows"]')).toBeNull();
  });

  // Room mute outranks everything else a room can hold.
  it("lists nothing under a muted room", () => {
    renderRoom({
      mutedAt: new Date("2026-08-01T00:00:00.000Z"),
      threadUnreadCount: 2,
      unreadThreadCount: 1,
      unreadThreads: [unreadThread],
    });

    expect(document.querySelector('[data-slot="room-thread-rows"]')).toBeNull();
  });
});

// Two marks, and only two. A muted number says how much is unread, the same
// way for a channel, a Direct and a Thread. A primary `@` pill says the reader
// was named. Core counts every message toward the badge in a Direct of two,
// so that row is written to, not named, and draws the number.
describe("ChatRoomSidebarRow mention pill", () => {
  function renderRoom(room: Partial<ChatRoom>) {
    const { container } = render(
      <ChatRoomSidebarRow
        room={makeRoom(room)}
        href="/chat/rooms/room-1"
        label="general"
        isActive={false}
        leading={<span>#</span>}
        onRoomUpdated={vi.fn()}
      />,
    );
    return {
      pill: container.querySelector('[data-slot="room-mention-badge"]'),
      count: container.querySelector('[data-slot="room-unread-count"]'),
    };
  }

  it("marks a channel's mentions with an @ pill", () => {
    const { pill } = renderRoom({ kind: "channel", unreadMentionCount: 2 });

    expect(pill).toHaveTextContent("2");
    expect(pill?.querySelector('[data-slot="mention-glyph"]')).not.toBeNull();
  });

  it("marks a group Direct's mentions with an @ pill", () => {
    const { pill } = renderRoom({
      kind: "direct",
      unreadMentionCount: 2,
      userMembers: [makeUser("a"), makeUser("b"), makeUser("c")],
    });

    expect(pill?.querySelector('[data-slot="mention-glyph"]')).not.toBeNull();
  });

  it("shows a Direct of two the same muted number a channel gets", () => {
    showRoomUnreadCountMock.mockReturnValueOnce(true);
    const { pill, count } = renderRoom({
      kind: "direct",
      unreadCount: 5,
      channelUnreadCount: 5,
      unreadMentionCount: 5,
      userMembers: [makeUser("a"), makeUser("b")],
    });

    expect(pill).toBeNull();
    expect(count).toHaveTextContent("5");
    expect(screen.getByText("5 unread messages")).toBeInTheDocument();
    expect(screen.queryByText("5 mentions")).toBeNull();
  });

  it("draws the @ pill alone on a channel that also has unread messages", () => {
    const { pill, count } = renderRoom({
      kind: "channel",
      unreadCount: 4,
      channelUnreadCount: 3,
      unreadMentionCount: 1,
    });

    expect(pill).toHaveTextContent("1");
    expect(count).toBeNull();
  });

  // The pill shares a 28px hole with the row's menu, and the `@` takes its
  // share, so past nine it is the number that gives way, never the glyph.
  it("shows the exact mention count up to nine", () => {
    const { pill } = renderRoom({ kind: "channel", unreadMentionCount: 9 });

    expect(pill).toHaveTextContent("9");
    expect(pill).not.toHaveTextContent("9+");
  });

  it.each([10, 12, 120])("shows @ 9+ for %i mentions", (unreadMentionCount) => {
    const { pill } = renderRoom({ kind: "channel", unreadMentionCount });

    expect(pill).toHaveTextContent("9+");
    expect(pill?.querySelector('[data-slot="mention-glyph"]')).not.toBeNull();
  });

  it("announces a channel's and a group Direct's count as mentions", () => {
    renderRoom({
      kind: "direct",
      unreadMentionCount: 2,
      userMembers: [makeUser("a"), makeUser("b"), makeUser("c")],
    });

    expect(screen.getByText("2 mentions")).toBeInTheDocument();
  });
});

describe("ChatRoomSidebarRow trailing cluster", () => {
  it("keeps the muted glyph and the room menu in one cluster", () => {
    const { container } = render(
      <ChatRoomSidebarRow
        room={makeRoom({ mutedAt: new Date("2026-09-01T00:00:00.000Z") })}
        href="/chat/rooms/room-1"
        label="general"
        isActive={false}
        leading={<span>#</span>}
        onRoomUpdated={vi.fn()}
      />,
    );

    const cluster = container.querySelector('[data-slot="room-trailing"]');
    expect(cluster).not.toBeNull();
    // Muted glyph and the room menu both live in this one cluster.
    expect(cluster?.querySelector("svg.lucide-bell-off")).not.toBeNull();
    expect(
      cluster?.contains(
        screen.getByRole("button", { name: "Chat actions for general" }),
      ),
    ).toBe(true);
  });

  it("gives the room menu a 44px touch target below md and 32px from md", () => {
    const { container } = render(
      <ChatRoomSidebarRow
        room={makeRoom()}
        href="/chat/rooms/room-1"
        label="general"
        isActive={false}
        leading={<span>#</span>}
        onRoomUpdated={vi.fn()}
      />,
    );

    // The box stays 32px; the pseudo-element carries it out to 44px, and
    // from md the 28px box keeps a 2px ring of it so the target is 32px.
    const menuTokens =
      container.querySelector("button")?.className.split(" ") ?? [];
    expect(menuTokens).toContain("size-8");
    expect(menuTokens).toContain("after:-inset-1.5");
    expect(menuTokens).toContain("md:after:-inset-0.5");
  });

  it("shows no glyph on a pinned row: the Pinned section already says so", () => {
    const { container } = render(
      <ChatRoomSidebarRow
        room={makeRoom({ starredAt: new Date("2026-09-01T00:00:00.000Z") })}
        href="/chat/rooms/room-1"
        label="general"
        isActive={false}
        leading={<span>#</span>}
        onRoomUpdated={vi.fn()}
      />,
    );

    expect(
      container.querySelector('[data-slot="room-trailing"] svg.lucide-pin'),
    ).toBeNull();
  });

  it("keeps the muted glyph in the same size slot as the room menu", () => {
    const { container } = render(
      <ChatRoomSidebarRow
        room={makeRoom({ mutedAt: new Date("2026-09-01T00:00:00.000Z") })}
        href="/chat/rooms/room-1"
        label="general"
        isActive={false}
        leading={<span>#</span>}
        onRoomUpdated={vi.fn()}
      />,
    );

    const glyph = container.querySelector("svg.lucide-bell-off");
    const box = glyph?.parentElement;
    expect(box).not.toBeNull();
    expect(box?.className.split(" ").includes("md:size-7")).toBe(true);
    expect(box?.className).not.toContain("[@media(hover:hover)]:size-4");
  });

  // The hole is sized to the glyph, not the button's 28px box: `size-4` ends
  // the name 8px clear of the `…`. A row that shows something at rest holds it
  // open in every state; a plain row opens it with the button.
  const GLYPH_HOLE = "[@media(hover:hover)]:size-4";
  // Touch shows the badge or the bell beside the menu, so the hole holds two
  // 32px boxes. The badge rides the bell's box, so one width serves both.
  const BADGE_AND_CONTROL_HOLE_TOUCH = "[@media(hover:none)]:w-16";
  const NO_HOLE = "[@media(hover:hover)]:size-0";
  const HOLE_ON_INTERACTION = [
    "[@media(hover:hover)]:group-hover/room-row:size-4",
    "[@media(hover:hover)]:group-focus-within/room-row:size-4",
    "[@media(hover:hover)]:group-has-[[data-state=open]]/room-row:size-4",
  ];

  function spacerTokens(container: HTMLElement) {
    return (
      container
        .querySelector('[data-slot="room-trailing-spacer"]')
        ?.className.split(" ") ?? []
    );
  }

  it.each([
    ["muted", { mutedAt: new Date("2026-09-01T00:00:00.000Z") }, false],
    ["open", {}, true],
  ])(
    "holds the hole open in every state on a %s row, so its name never moves",
    (_state, roomProps, isActive) => {
      const { container } = render(
        <ChatRoomSidebarRow
          room={makeRoom(roomProps)}
          href="/chat/rooms/room-1"
          label="Agent Test Channel"
          isActive={isActive}
          leading={<span>#</span>}
          onRoomUpdated={vi.fn()}
        />,
      );

      const tokens = spacerTokens(container);
      expect(tokens).toContain(GLYPH_HOLE);
      expect(tokens).not.toContain(NO_HOLE);
      // Nothing widens it further, so hovering the row is a no-op on the name.
      for (const token of HOLE_ON_INTERACTION) {
        expect(tokens).not.toContain(token);
      }
      expect(tokens.includes("md:size-7")).toBe(false);
    },
  );

  // The other half of the badge rule: no badge, no hole, full name width.
  it("keeps a plain row's full name width at rest and opens the hole with the button", () => {
    const { container } = render(
      <ChatRoomSidebarRow
        room={makeRoom()}
        href="/chat/rooms/room-1"
        label="Agent Building"
        isActive={false}
        leading={<span>#</span>}
        onRoomUpdated={vi.fn()}
      />,
    );

    // The button is `opacity-0` at rest, so an invisible button needs no hole.
    const tokens = spacerTokens(container);
    expect(tokens).toContain(NO_HOLE);
    expect(tokens).not.toContain(GLYPH_HOLE);
    for (const token of HOLE_ON_INTERACTION) {
      expect(tokens).toContain(token);
    }
    expect(tokens).not.toContain("[@media(hover:none)]:w-16");
  });

  it("opens a muted row's hole to the same width a plain row reaches on hover", () => {
    const { container, rerender } = render(
      <ChatRoomSidebarRow
        room={makeRoom({ mutedAt: new Date("2026-09-01T00:00:00.000Z") })}
        href="/chat/rooms/room-1"
        label="Agent Test Channel"
        isActive={false}
        leading={<span>#</span>}
        onRoomUpdated={vi.fn()}
      />,
    );

    expect(spacerTokens(container)).toContain(GLYPH_HOLE);
    expect(
      container.querySelector('[data-slot="room-trailing-spacer"]')?.className,
    ).toContain("[@media(hover:none)]:w-16");

    rerender(
      <ChatRoomSidebarRow
        room={makeRoom()}
        href="/chat/rooms/room-1"
        label="Agent Building"
        isActive={false}
        leading={<span>#</span>}
        onRoomUpdated={vi.fn()}
      />,
    );

    // Same 16px on both, so a plain row lands where an icon row already sits
    // rather than overshooting it.
    expect(spacerTokens(container)).toContain(
      "[@media(hover:hover)]:group-hover/room-row:size-4",
    );
  });

  // The badge stands in the menu's column and is out of flow, so the hole is
  // the only thing keeping the name off it. A badged row therefore holds the
  // hole open in every state, like a muted row and the open room: the name is
  // shortened once, by the hole the badge and the menu share, and it does not
  // move when they swap. It fails if a badged row ever rests at `size-0`,
  // which would run the name and its count under the badge.
  it.each([
    ["pinned", new Date("2026-09-01T00:00:00.000Z")],
    ["unpinned", null],
  ])(
    "shortens a %s row's name for its mention badge and holds it there",
    (_state, starredAt) => {
      const { container } = render(
        <ChatRoomSidebarRow
          room={makeRoom({
            starredAt,
            unreadCount: 2,
            unreadMentionCount: 2,
          })}
          href="/chat/rooms/room-1"
          label="Patrick Tobler"
          isActive={false}
          leading={<span>#</span>}
          onRoomUpdated={vi.fn()}
        />,
      );

      const tokens = spacerTokens(container);
      expect(tokens).toContain(GLYPH_HOLE);
      expect(tokens).not.toContain(NO_HOLE);
      // Nothing widens it further, so the crossfade moves no text.
      for (const token of HOLE_ON_INTERACTION) {
        expect(tokens).not.toContain(token);
      }
      // Touch has no hover, so the badge stays in flow beside the menu there
      // and the hole holds both.
      expect(tokens).toContain(BADGE_AND_CONTROL_HOLE_TOUCH);
    },
  );

  // Reorder mode's handle never fades, so there is nothing to crossfade with
  // and the badge stays in flow beside it.
  it("holds a badge and the reorder handle side by side", () => {
    const { container } = render(
      <ChatRoomSidebarRow
        room={makeRoom({
          starredAt: new Date("2026-09-01T00:00:00.000Z"),
          unreadCount: 2,
          unreadMentionCount: 2,
        })}
        href="/chat/rooms/room-1"
        label="Patrick Tobler"
        isActive={false}
        leading={<span>#</span>}
        onRoomUpdated={vi.fn()}
        reorderHandle={<button type="button">grip</button>}
      />,
    );

    const tokens = spacerTokens(container);
    expect(tokens).toContain("[@media(hover:hover)]:w-16");
    expect(tokens).not.toContain(GLYPH_HOLE);
    expect(tokens).not.toContain(NO_HOLE);
    expect(
      container
        .querySelector('[data-slot="room-mention-badge"]')
        ?.className.split(" "),
    ).not.toContain("[@media(hover:hover)]:absolute");
  });
});

// The badge shares the room menu's column and fades out as the menu fades in,
// which is what frees the width the name gets back. The number itself is
// decoration outside the link; `MentionAnnouncement` carries it to the reader.
describe("ChatRoomSidebarRow mention badge", () => {
  function renderBadgedRow(props?: { reorderHandle?: React.ReactNode }) {
    return render(
      <ChatRoomSidebarRow
        room={makeRoom({ unreadCount: 3, unreadMentionCount: 2 })}
        href="/chat/rooms/room-1"
        label="Patrick Tobler"
        isActive={false}
        leading={<span>#</span>}
        onRoomUpdated={vi.fn()}
        reorderHandle={props?.reorderHandle}
      />,
    );
  }

  it("draws the badge in the menu's column, not in the link", () => {
    const { container } = renderBadgedRow();

    const badge = container.querySelector('[data-slot="room-mention-badge"]');
    expect(badge?.textContent).toBe("2");
    expect(
      container.querySelector('[data-slot="room-trailing"]')?.contains(badge),
    ).toBe(true);
    expect(screen.getByRole("link").contains(badge)).toBe(false);
    // It never eats the menu button it covers at rest.
    expect(badge?.className.split(" ")).toContain("pointer-events-none");
  });

  it("fades the badge out on hover, focus and menu-open", () => {
    const { container } = renderBadgedRow();

    const tokens =
      container
        .querySelector('[data-slot="room-mention-badge"]')
        ?.className.split(" ") ?? [];
    expect(tokens).toContain("[@media(hover:hover)]:absolute");
    for (const token of [
      "[@media(hover:hover)]:group-hover/room-row:opacity-0",
      "[@media(hover:hover)]:group-focus-within/room-row:opacity-0",
      "group-has-[[data-state=open]]/room-row:opacity-0",
    ]) {
      expect(tokens).toContain(token);
    }
    // The swap reads as one move, and stills for a reader who asked for that.
    expect(tokens).toContain("motion-safe:transition-opacity");
  });

  it("fades the menu button in on the same terms", () => {
    renderBadgedRow();

    const tokens = screen
      .getByRole("button", { name: "Chat actions for Patrick Tobler" })
      .className.split(" ");
    expect(tokens).toContain("motion-safe:transition-opacity");
    expect(tokens).toContain("[@media(hover:hover)]:opacity-0");
    for (const token of [
      "[@media(hover:hover)]:group-hover/room-row:opacity-100",
      // Tabbing to the row reveals the menu, so it stays a keyboard target on
      // the same terms that fade the badge out.
      "[@media(hover:hover)]:group-focus-within/room-row:opacity-100",
      "data-[state=open]:opacity-100",
    ]) {
      expect(tokens).toContain(token);
    }
  });

  // The pill's width is a count, so positioning it by its own edge centres `2`
  // and leaves `99+` off-centre against the name. It rides the bell's box.
  it("centres the pill in the same box the muted bell uses", () => {
    const { container } = renderBadgedRow();

    const badge = container.querySelector('[data-slot="room-mention-badge"]');
    const tokens = badge?.className.split(" ") ?? [];
    expect(tokens).toContain("size-8");
    expect(tokens).toContain("md:size-7");
    expect(tokens).toContain("[@media(hover:hover)]:right-0");
    expect(tokens).not.toContain("[@media(hover:hover)]:right-1");
    // The pill is the inner element, so the box's width is not its width.
    expect(badge?.firstElementChild?.className).toContain("rounded-full");
  });

  // The badge is `aria-hidden` outside the link, so losing the announcement
  // would leave a screen reader with no mention at all on the row.
  it("keeps the mention in the link's accessible name", () => {
    renderBadgedRow();

    const announcement = screen.getByText("2 mentions");
    expect(announcement.className).toContain("sr-only");
    expect(screen.getByRole("link").contains(announcement)).toBe(true);
  });
});

describe("ChatRoomSidebarRow reorder mode", () => {
  function renderRow(reorderHandle?: React.ReactNode) {
    return render(
      <ChatRoomSidebarRow
        room={makeRoom({ starredAt: new Date("2026-09-01T00:00:00.000Z") })}
        href="/chat/rooms/room-1"
        label="general"
        isActive={false}
        leading={<span>#</span>}
        onRoomUpdated={vi.fn()}
        reorderHandle={reorderHandle}
      />,
    );
  }

  it("puts the handle where the room menu stands and rests the link", () => {
    const { container } = renderRow(<button type="button">grip</button>);

    const cluster = container.querySelector('[data-slot="room-trailing"]');
    expect(
      cluster?.contains(screen.getByRole("button", { name: "grip" })),
    ).toBe(true);
    expect(
      screen.queryByRole("button", { name: "Chat actions for general" }),
    ).toBeNull();

    const link = screen.getByRole("link");
    expect(link.className.split(" ")).toContain("pointer-events-none");
    expect(link).toHaveAttribute("tabindex", "-1");
  });

  it("is an ordinary row outside reorder mode", () => {
    renderRow();

    expect(
      screen.getByRole("button", { name: "Chat actions for general" }),
    ).toBeInTheDocument();
    const link = screen.getByRole("link");
    expect(link.className.split(" ")).not.toContain("pointer-events-none");
    expect(link).not.toHaveAttribute("tabindex");
  });
});

describe("ChatRoomSidebarRow edit menu", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    roomSearchParams.current = new URLSearchParams();
  });

  // Both survive a failed assertion, which a restore inside a test does not.
  afterEach(() => {
    roomSearchParams.current = new URLSearchParams();
    window.history.replaceState({}, "", "/");
  });

  it("sends the reader to the channel with its edit dialog asked for", async () => {
    render(
      <ChatRoomSidebarRow
        room={makeRoom()}
        href="/chat/rooms/room-1"
        label="general"
        isActive={false}
        leading={<span>#</span>}
        onRoomUpdated={vi.fn()}
        canManageSettings
      />,
    );

    const user = await openRoomMenu();
    await user.click(screen.getByRole("menuitem", { name: "Edit channel" }));

    expect(pushMock).toHaveBeenCalledWith(chatRoomEditHref("room-1"));
  });

  // The room already on screen takes the parameter straight back off its URL,
  // so a pushed entry would leave Back doing nothing the reader can see.
  it("replaces rather than pushes for the channel already on screen", async () => {
    render(
      <ChatRoomSidebarRow
        room={makeRoom()}
        href="/chat/rooms/room-1"
        label="general"
        isActive
        leading={<span>#</span>}
        onRoomUpdated={vi.fn()}
        canManageSettings
      />,
    );

    const user = await openRoomMenu();
    await user.click(screen.getByRole("menuitem", { name: "Edit channel" }));

    expect(replaceMock).toHaveBeenCalledWith(chatRoomEditHref("room-1"), {
      scroll: false,
    });
    expect(pushMock).not.toHaveBeenCalled();
  });

  // The ask is added to what the active room's URL carries rather than
  // written over it.
  it("keeps what the active room's URL already carries", async () => {
    roomSearchParams.current = new URLSearchParams("notice=welcome");

    render(
      <ChatRoomSidebarRow
        room={makeRoom()}
        href="/chat/rooms/room-1"
        label="general"
        isActive
        leading={<span>#</span>}
        onRoomUpdated={vi.fn()}
        canManageSettings
      />,
    );

    const user = await openRoomMenu();
    await user.click(screen.getByRole("menuitem", { name: "Edit channel" }));

    expect(replaceMock).toHaveBeenCalledWith(
      "/chat/rooms/room-1?notice=welcome&edit=1",
      { scroll: false },
    );
  });

  // The router's query still names a message the room has spent until that
  // strip commits. Written back, it would leave the room waiting on a message
  // nobody spends again, with this ask stuck behind it.
  it("drops a message the room has not jumped to", async () => {
    roomSearchParams.current = new URLSearchParams("message=msg-1");

    render(
      <ChatRoomSidebarRow
        room={makeRoom()}
        href="/chat/rooms/room-1"
        label="general"
        isActive
        leading={<span>#</span>}
        onRoomUpdated={vi.fn()}
        canManageSettings
      />,
    );

    const user = await openRoomMenu();
    await user.click(screen.getByRole("menuitem", { name: "Edit channel" }));

    expect(replaceMock).toHaveBeenCalledWith(chatRoomEditHref("room-1"), {
      scroll: false,
    });
  });

  // The App Router writes history in an effect after the commit, so the
  // document lags the router's own query.
  it("reads the router's query rather than the document's", async () => {
    window.history.replaceState({}, "", "/chat/rooms/room-1?notice=welcome");
    roomSearchParams.current = new URLSearchParams();

    render(
      <ChatRoomSidebarRow
        room={makeRoom()}
        href="/chat/rooms/room-1"
        label="general"
        isActive
        leading={<span>#</span>}
        onRoomUpdated={vi.fn()}
        canManageSettings
      />,
    );

    const user = await openRoomMenu();
    await user.click(screen.getByRole("menuitem", { name: "Edit channel" }));

    expect(replaceMock).toHaveBeenCalledWith(chatRoomEditHref("room-1"), {
      scroll: false,
    });
  });

  // Settings are an owner's or admin's. Anyone else's row asks for the same
  // thing, and the room shows them its members panel instead.
  it("offers Members rather than Edit channel to a reader who cannot change settings", async () => {
    render(
      <ChatRoomSidebarRow
        room={makeRoom()}
        href="/chat/rooms/room-1"
        label="general"
        isActive={false}
        leading={<span>#</span>}
        onRoomUpdated={vi.fn()}
      />,
    );

    const user = await openRoomMenu();
    expect(
      screen.queryByRole("menuitem", { name: "Edit channel" }),
    ).not.toBeInTheDocument();
    await user.click(screen.getByRole("menuitem", { name: "Members" }));

    expect(pushMock).toHaveBeenCalledWith(chatRoomEditHref("room-1"));
  });

  // The dialog is for channels. A direct room's header shows a plain title.
  it("hides Edit channel for direct rooms", async () => {
    render(
      <ChatRoomSidebarRow
        room={makeRoom({ kind: "direct" })}
        href="/chat/rooms/room-1"
        label="Alice"
        isActive={false}
        leading={<span>#</span>}
        onRoomUpdated={vi.fn()}
      />,
    );

    await openRoomMenu("Alice");

    expect(
      screen.queryByRole("menuitem", { name: "Edit channel" }),
    ).not.toBeInTheDocument();
  });

  // A group Direct's only setting is its name; the room opens that dialog
  // for the same ask a channel row sends.
  it("offers Rename on a group Direct", async () => {
    render(
      <ChatRoomSidebarRow
        room={makeRoom({ kind: "direct", isGroupDirect: true })}
        href="/chat/rooms/room-1"
        label="Ben, Cara"
        isActive={false}
        leading={<span>#</span>}
        onRoomUpdated={vi.fn()}
      />,
    );

    const user = await openRoomMenu("Ben, Cara");
    expect(
      screen.queryByRole("menuitem", { name: "Edit channel" }),
    ).not.toBeInTheDocument();
    await user.click(screen.getByRole("menuitem", { name: "Rename" }));

    expect(pushMock).toHaveBeenCalledWith(chatRoomEditHref("room-1"));
  });

  it("offers no group name on a 1:1 Direct", async () => {
    render(
      <ChatRoomSidebarRow
        room={makeRoom({ kind: "direct" })}
        href="/chat/rooms/room-1"
        label="Alice"
        isActive={false}
        leading={<span>#</span>}
        onRoomUpdated={vi.fn()}
      />,
    );

    await openRoomMenu("Alice");

    expect(
      screen.queryByRole("menuitem", { name: "Rename" }),
    ).not.toBeInTheDocument();
  });

  // A channel nobody may leave still opens its dialog from the same menu.
  it("offers Members when Leave is hidden", async () => {
    render(
      <ChatRoomSidebarRow
        room={makeRoom({ userMembers: [makeUser("user-1")] })}
        href="/chat/rooms/room-1"
        label="general"
        isActive={false}
        leading={<span>#</span>}
        onRoomUpdated={vi.fn()}
      />,
    );

    await openRoomMenu();

    expect(
      screen.getByRole("menuitem", { name: "Members" }),
    ).toBeInTheDocument();
  });
});

describe("ChatRoomSidebarRow leave menu", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    leaveRoomActionMock.mockResolvedValue({
      ok: true,
      value: { id: "room-1" },
    });
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  it("hides Leave for direct rooms", async () => {
    render(
      <ChatRoomSidebarRow
        room={makeRoom({
          kind: "direct",
          userMembers: [makeUser("user-1"), makeUser("user-2")],
        })}
        href="/chat/rooms/room-1"
        label="Alice"
        isActive={false}
        leading={<span>#</span>}
        onRoomUpdated={vi.fn()}
      />,
    );

    await openRoomMenu("Alice");

    expect(
      screen.queryByRole("menuitem", { name: /Leave channel/i }),
    ).not.toBeInTheDocument();
  });

  it("hides Leave when channel has only one userMember", async () => {
    render(
      <ChatRoomSidebarRow
        room={makeRoom({ userMembers: [makeUser("user-1")] })}
        href="/chat/rooms/room-1"
        label="general"
        isActive={false}
        leading={<span>#</span>}
        onRoomUpdated={vi.fn()}
      />,
    );

    await openRoomMenu();

    expect(
      screen.queryByRole("menuitem", { name: /Leave channel/i }),
    ).not.toBeInTheDocument();
  });

  it("shows Leave for channel with two or more userMembers", async () => {
    render(
      <ChatRoomSidebarRow
        room={makeRoom()}
        href="/chat/rooms/room-1"
        label="general"
        isActive={false}
        leading={<span>#</span>}
        onRoomUpdated={vi.fn()}
      />,
    );

    await openRoomMenu();

    expect(
      screen.getByRole("menuitem", { name: /Leave channel/i }),
    ).toBeInTheDocument();
  });

  it("opens leave confirm and leaves on confirm", async () => {
    render(
      <ChatRoomSidebarRow
        room={makeRoom()}
        href="/chat/rooms/room-1"
        label="general"
        isActive
        leading={<span>#</span>}
        onRoomUpdated={vi.fn()}
      />,
    );

    const user = await openRoomMenu();
    await user.click(screen.getByRole("menuitem", { name: /Leave channel/i }));

    expect(screen.getByRole("alertdialog")).toBeInTheDocument();
    expect(
      screen.getByRole("heading", { name: "Leave general?" }),
    ).toBeInTheDocument();

    const confirmButtons = screen.getAllByRole("button", {
      name: /Leave channel/i,
    });
    await user.click(confirmButtons[confirmButtons.length - 1]!);

    await waitFor(() => {
      expect(leaveRoomActionMock).toHaveBeenCalledWith("room-1");
    });
    expect(toast.success).toHaveBeenCalledWith("You left general.");
    expect(notifyMock).toHaveBeenCalledWith({ removedRoomId: "room-1" });
    expect(replaceMock).toHaveBeenCalledWith(CHAT_CHATS_LIST_PATH);
    expect(refreshMock).not.toHaveBeenCalled();
  });
});

describe("ChatRoomSidebarRow unread message count", () => {
  beforeEach(() => {
    showRoomUnreadCountMock.mockReturnValue(true);
  });

  afterEach(() => {
    showRoomUnreadCountMock.mockReturnValue(false);
  });

  function renderRow(room: ChatRoom, isActive = false) {
    return render(
      <ChatRoomSidebarRow
        room={room}
        href={`/chat/rooms/${room.id}`}
        label={room.name ?? room.id}
        isActive={isActive}
        leading={<span>#</span>}
        onRoomUpdated={vi.fn()}
      />,
    );
  }

  it("shows nothing extra when the reader has not opted in", () => {
    showRoomUnreadCountMock.mockReturnValue(false);
    renderRow(makeRoom({ unreadCount: 4 }));

    expect(screen.queryByText("4 unread messages")).toBeNull();
    expect(
      document.querySelector('[data-slot="room-unread-count"]'),
    ).toBeNull();
  });

  it("shows the unread message count when the reader opted in", () => {
    renderRow(makeRoom({ unreadCount: 4 }));

    expect(
      document.querySelector('[data-slot="room-unread-count"]'),
    ).toHaveTextContent("4");
    expect(screen.getByText("4 unread messages").className).toContain(
      "sr-only",
    );
  });

  it("shows no count on a room with nothing unread", () => {
    renderRow(makeRoom({ unreadCount: 0 }));

    expect(screen.queryByText(/unread messages/)).toBeNull();
  });

  it("shows no count on a muted room", () => {
    renderRow(makeRoom({ unreadCount: 4, mutedAt: new Date() }));

    expect(screen.queryByText(/unread messages/)).toBeNull();
  });

  // Opening a room does not read it, so the open row keeps the whole statement:
  // the bold name, the mention badge, and the count. It is pinned here rather
  // than in `room-attention.test.ts`, which no longer has an active flag to
  // pass.
  it("keeps bold and the badge on the room the reader has open", () => {
    renderRow(makeRoom({ unreadCount: 4, unreadMentionCount: 2 }), true);

    expect(screen.getByText("general").className).toContain("font-semibold");
    expect(screen.getByText("2 mentions")).toBeInTheDocument();
  });

  // One number per row, so the count takes the badge's own slot: the same
  // column, and the same crossfade with the row's menu. Muted, because it is
  // the one number on the sidebar that is not about the reader.
  it("draws the count in the badge's column, announced inside the link", () => {
    renderRow(makeRoom({ unreadCount: 4 }));

    const count = document.querySelector('[data-slot="room-unread-count"]');
    expect(count).toHaveAttribute("aria-hidden");
    expect(
      document
        .querySelector('[data-slot="room-trailing"]')
        ?.contains(count as Node),
    ).toBe(true);
    expect(
      document.querySelector('a[href="/chat/rooms/room-1"]'),
    ).toHaveTextContent("4 unread messages");
  });

  it("keeps bold and the count on the room the reader has open", () => {
    renderRow(makeRoom({ unreadCount: 4 }), true);

    expect(screen.getByText("general").className).toContain("font-semibold");
    expect(screen.getByText("4 unread messages")).toBeInTheDocument();
  });

  it("caps a very loud room so the row cannot reflow", () => {
    renderRow(makeRoom({ unreadCount: 1234 }));

    expect(
      document.querySelector('[data-slot="room-unread-count"]'),
    ).toHaveTextContent("99+");
    expect(screen.getByText("More than 99 unread messages")).toBeVisible();
  });

  // The regression guard: a mention and unread messages on one row. One
  // number per row, so the badge stands alone, and it must keep counting
  // mentions rather than turning into the message count it replaced.
  it("shows the mention badge alone on a row that also has unread messages", () => {
    renderRow(makeRoom({ unreadCount: 9, unreadMentionCount: 2 }));

    expect(screen.getByText("2 mentions")).toBeInTheDocument();
    expect(screen.getByText("2").closest("[aria-hidden]")).toHaveAttribute(
      "data-slot",
      "room-mention-badge",
    );
    expect(screen.queryByText("9 unread messages")).toBeNull();
    expect(
      document.querySelector('[data-slot="room-unread-count"]'),
    ).toBeNull();
  });

  // The badge announced a hardcoded English `aria-label` before SOK-1042, so a
  // German or Spanish reader heard English and one mention read "1 mentions".
  it("announces the mention badge through a translated string", () => {
    renderRow(makeRoom({ unreadCount: 0, unreadMentionCount: 3 }));

    expect(screen.getByText("3 mentions").className).toContain("sr-only");
    expect(screen.queryByLabelText(/mentions/)).toBeNull();
  });

  // What is announced is exact up to 99. What is drawn is not: the mention
  // badge carries an `@` in a 28px hole, so its number gives way at nine. The
  // message count, which a row shows instead of a badge, has the room for 99.
  it("caps the drawn mention badge lower than its announcement", () => {
    renderRow(makeRoom({ unreadCount: 1234, unreadMentionCount: 1234 }));

    expect(screen.getByText("9+").closest("[aria-hidden]")).toHaveAttribute(
      "data-slot",
      "room-mention-badge",
    );
    expect(screen.getByText("More than 99 mentions")).toBeInTheDocument();
  });

  // The pure-function seam never receives the room kind, so it cannot prove
  // these. They fail if anyone ever puts a kind gate on the count path.
  it("shows the count on a Direct", () => {
    renderRow(
      makeRoom({
        id: "direct-1",
        name: "Ada",
        kind: "direct",
        slug: null,
        directKey: "user-1:user-2",
        discoverability: null,
        unreadCount: 3,
      }),
    );

    expect(screen.getByText("3 unread messages")).toBeInTheDocument();
  });

  it("shows the count on a multi-human group Direct", () => {
    renderRow(
      makeRoom({
        id: "direct-2",
        name: "Ada, Grace, Alan",
        kind: "direct",
        slug: null,
        directKey: "user-1:user-2:user-3",
        discoverability: null,
        unreadCount: 6,
        userMembers: [
          makeUser("user-1"),
          makeUser("user-2"),
          makeUser("user-3"),
        ],
      }),
    );

    expect(screen.getByText("6 unread messages")).toBeInTheDocument();
  });

  it("shows the count on a coworker 1:1", () => {
    renderRow(
      makeRoom({
        id: "direct-3",
        name: "Scout",
        kind: "direct",
        slug: null,
        directKey: "user-1:coworker-1",
        discoverability: null,
        unreadCount: 2,
        userMembers: [makeUser("user-1")],
        coworkerMembers: [
          {
            id: "coworker-1",
            name: "Scout",
            slug: "scout",
            caption: null,
            image: null,
            presence: "offline",
          },
        ],
      }),
    );

    expect(screen.getByText("2 unread messages")).toBeInTheDocument();
  });

  it("shows the count on an External channel", () => {
    renderRow(
      makeRoom({
        id: "external-1",
        name: "partner-room",
        organizationName: "Partner Inc",
        myAccess: "guest",
        unreadCount: 5,
      }),
    );

    expect(screen.getByText("5 unread messages")).toBeInTheDocument();
  });
});

describe("ChatRoomSidebarRow Workspace tile", () => {
  const pinned = { starredAt: new Date("2026-08-01T00:00:00.000Z") };

  function renderRow(
    room: ChatRoom,
    {
      reorderHandle,
      workspaceName = "Other Org",
    }: { reorderHandle?: ReactNode; workspaceName?: string | null } = {},
  ) {
    const { container } = render(
      <ChatRoomSidebarRow
        room={room}
        href={`/chat/rooms/${room.id}`}
        label="general"
        isActive={false}
        leading={<span>#</span>}
        onRoomUpdated={vi.fn()}
        reorderHandle={reorderHandle}
        workspaceName={workspaceName}
      />,
    );
    return {
      tile: container.querySelector('[data-slot="workspace-tile"]'),
      spacer: container.querySelector('[data-slot="room-trailing-spacer"]'),
      trailing: container.querySelector('[data-slot="room-trailing"]'),
    };
  }

  it("carries none without a workspace to name", () => {
    const { tile } = renderRow(makeRoom(pinned), { workspaceName: null });

    expect(tile).toBeNull();
    expect(screen.getByRole("link")).not.toHaveAttribute("title");
  });

  it("names the workspace in the row's tooltip and accessible name", () => {
    const { tile } = renderRow(makeRoom(pinned));

    const link = screen.getByRole("link");
    expect(link).toHaveAttribute("title", "Other Org");
    expect(link).toHaveAccessibleName("# general inWorkspace");
    expect(tile).toHaveAttribute("aria-hidden", "true");
  });

  it("stays one line", () => {
    const { tile } = renderRow(makeRoom(pinned));

    expect(tile).not.toBeNull();
    expect(
      document.querySelector('[data-slot="sidebar-menu-button"]') ??
        screen.getByRole("link"),
    ).not.toHaveAttribute("data-lines", "2");
  });

  it("rests muted in the menu's column and gives way to the menu", () => {
    const { tile, spacer } = renderRow(makeRoom(pinned));

    const classes = tile?.className.split(" ") ?? [];
    expect(classes).toEqual(
      expect.arrayContaining([
        "grayscale",
        "opacity-70",
        "[@media(hover:hover)]:absolute",
        "[@media(hover:hover)]:group-hover/room-row:opacity-0",
      ]),
    );
    // The hole stays open at rest, so the name never runs under the tile.
    expect(spacer?.className.split(" ")).toContain(
      "[@media(hover:hover)]:size-4",
    );
  });

  it("stands left of a count and returns to full colour on hover", () => {
    const { tile, spacer, trailing } = renderRow(
      makeRoom({ ...pinned, unreadMentionCount: 2 }),
    );

    const classes = tile?.className.split(" ") ?? [];
    expect(classes).not.toContain("[@media(hover:hover)]:absolute");
    expect(classes).toEqual(
      expect.arrayContaining([
        "[@media(hover:hover)]:group-hover/room-row:opacity-100",
        "[@media(hover:hover)]:group-hover/room-row:grayscale-0",
      ]),
    );
    expect(spacer?.className.split(" ")).toContain("[@media(hover:hover)]:w-8");
    expect(trailing?.firstElementChild).toBe(tile);
  });

  it("lets the pointer through to the row's link, and keeps the menu reachable", () => {
    const { trailing } = renderRow(
      makeRoom({ ...pinned, unreadMentionCount: 2 }),
    );

    expect(trailing?.className.split(" ")).toContain("pointer-events-none");
    expect(
      screen
        .getByRole("button", { name: "Chat actions for general" })
        .closest(".pointer-events-auto"),
    ).not.toBeNull();
  });

  it("stands left of the handle in reorder mode", () => {
    const { tile, spacer, trailing } = renderRow(makeRoom(pinned), {
      reorderHandle: <button type="button">grip</button>,
    });

    const classes = tile?.className.split(" ") ?? [];
    expect(classes).not.toContain("[@media(hover:hover)]:absolute");
    // No count to stand beside, so it stays muted under the pointer.
    expect(classes).not.toContain(
      "[@media(hover:hover)]:group-hover/room-row:grayscale-0",
    );
    expect(spacer?.className.split(" ")).toContain("[@media(hover:hover)]:w-8");
    expect(trailing?.firstElementChild).toBe(tile);
    expect(trailing?.lastElementChild).toContainElement(
      screen.getByRole("button", { name: "grip" }),
    );
  });

  it("keeps clear of a count and a handle together", () => {
    const { spacer } = renderRow(
      makeRoom({ ...pinned, unreadMentionCount: 2 }),
      { reorderHandle: <button type="button">grip</button> },
    );

    expect(spacer?.className.split(" ")).toContain(
      "[@media(hover:hover)]:w-16",
    );
  });

  it("widens the touch hole for the tile beside the always-visible menu", () => {
    const { spacer } = renderRow(makeRoom(pinned));

    expect(spacer?.className.split(" ")).toEqual(
      expect.arrayContaining([
        "[@media(hover:none)]:w-10",
        "[@media(hover:none)]:md:w-8",
      ]),
    );
  });

  it("widens the touch hole again beside a count", () => {
    const { spacer } = renderRow(
      makeRoom({ ...pinned, unreadMentionCount: 2 }),
    );

    expect(spacer?.className.split(" ")).toEqual(
      expect.arrayContaining([
        "[@media(hover:none)]:w-18",
        "[@media(hover:none)]:md:w-16",
      ]),
    );
  });
});

describe("ChatRoomSidebarRow as an Elsewhere row", () => {
  function renderElsewhereRow(room = makeRoom()) {
    render(
      <ChatRoomSidebarRow
        room={room}
        href={`/chat/rooms/${room.id}`}
        label="general"
        subtitle="Other Org"
        isActive={false}
        leading={<span>#</span>}
        onRoomUpdated={vi.fn()}
        elsewhere
      />,
    );
  }

  it("offers the normal room actions, and Pin", async () => {
    renderElsewhereRow();

    await openRoomMenu();

    expect(
      screen.getByRole("menuitem", { name: "Mark as unread" }),
    ).toBeTruthy();
    expect(screen.getByRole("menuitem", { name: "Mute" })).toBeTruthy();
    expect(screen.getByRole("menuitem", { name: "Pin" })).toBeTruthy();
    expect(screen.queryByRole("menuitem", { name: "Unpin" })).toBeNull();
  });

  it("moves the room to Pinned, then has every list read again", async () => {
    const room = makeRoom();
    const onRoomUpdated = vi.fn();
    const answered = { ...room, starredAt: new Date() };
    vi.mocked(pinOrganizationChatRoomAction).mockResolvedValue({
      ok: true,
      value: answered,
    });
    render(
      <ChatRoomSidebarRow
        room={room}
        href={`/chat/rooms/${room.id}`}
        label="general"
        subtitle="Other Org"
        isActive={false}
        leading={<span>#</span>}
        onRoomUpdated={onRoomUpdated}
        elsewhere
      />,
    );

    await openRoomMenu();
    await userEvent.click(screen.getByRole("menuitem", { name: "Pin" }));

    expect(onRoomUpdated.mock.calls[0][0].starredAt).toBeInstanceOf(Date);
    await waitFor(() => expect(onRoomUpdated).toHaveBeenCalledWith(answered));
    expect(notifyMock).toHaveBeenCalledWith({ collections: ["active"] });
  });

  it("reads every list again after a failed Mute puts the room back", async () => {
    const room = makeRoom();
    const onRoomUpdated = vi.fn();
    vi.mocked(muteOrganizationChatRoomAction).mockResolvedValue({
      ok: false,
      error: { code: "INTERNAL_SERVER_ERROR", message: "fail" },
    });
    render(
      <ChatRoomSidebarRow
        room={room}
        href={`/chat/rooms/${room.id}`}
        label="general"
        isActive={false}
        leading={<span>#</span>}
        onRoomUpdated={onRoomUpdated}
      />,
    );

    await openRoomMenu();
    await userEvent.click(screen.getByRole("menuitem", { name: "Mute" }));

    await waitFor(() => expect(onRoomUpdated).toHaveBeenLastCalledWith(room));
    expect(notifyMock).toHaveBeenCalledWith({ collections: ["active"] });
  });

  describe("for a room whose only unread is a Thread reply", () => {
    const threadOnly = {
      unreadCount: 2,
      channelUnreadCount: 0,
      threadUnreadCount: 2,
      unreadThreadCount: 1,
      unreadThreads: [
        {
          parentMessageId: "550e8400-e29b-41d4-a716-446655440b01",
          firstUnreadReplyId: "550e8400-e29b-41d4-a716-446655440c01",
          parentContent: "Vendor-wide rollout",
          unreadReplyCount: 2,
        },
      ],
    };

    // The preference is off here: it hides a Room unread, and this is not one.
    it("draws its plain number and no inset Thread rows", () => {
      renderElsewhereRow(makeRoom(threadOnly));

      expect(
        document.querySelector('[data-slot="room-unread-count"]')?.textContent,
      ).toBe("2");
      expect(
        document.querySelector('[data-slot="room-thread-rows"]'),
      ).toBeNull();
      expect(screen.queryByText("Vendor-wide rollout")).toBeNull();
      expect(screen.getByText("general").className).not.toContain(
        "font-semibold",
      );
      expect(
        screen.getByRole("link", { name: /general/ }).textContent,
      ).toContain("2 unread messages");
    });

    it("draws the pill instead where a Thread names the reader", () => {
      renderElsewhereRow(makeRoom({ ...threadOnly, unreadMentionCount: 1 }));

      expect(
        document.querySelector('[data-slot="room-mention-badge"]'),
      ).not.toBeNull();
      expect(
        document.querySelector('[data-slot="room-unread-count"]'),
      ).toBeNull();
    });

    it("draws no number while the channel holds something too", () => {
      renderElsewhereRow(
        makeRoom({ ...threadOnly, unreadCount: 5, channelUnreadCount: 3 }),
      );

      expect(
        document.querySelector('[data-slot="room-unread-count"]'),
      ).toBeNull();
      expect(screen.getByText("general").className).toContain("font-semibold");
    });
  });

  it("announces the room, its workspace and its mentions in one link", () => {
    renderElsewhereRow(makeRoom({ unreadMentionCount: 2 }));

    const link = screen.getByRole("link", { name: /general/ });

    expect(link.textContent).toContain("Other Org");
    expect(link.textContent).toContain("2 mentions");
  });
});

describe("ChatRoomSidebarRow Mark unread", () => {
  beforeEach(() => {
    clearRoomReadOverlays();
    vi.clearAllMocks();
  });

  it("supersedes a pending read and protects Mark unread while its action runs", async () => {
    const original = makeRoom();
    const oldRead = beginRoomAttentionChange(original);
    const response =
      Promise.withResolvers<
        Awaited<ReturnType<typeof markOrganizationChatRoomUnreadAction>>
      >();
    vi.mocked(markOrganizationChatRoomUnreadAction).mockReturnValue(
      response.promise,
    );
    const onRoomUpdated = vi.fn(rememberRoomRead);
    render(
      <ChatRoomSidebarRow
        room={original}
        href="/chat/rooms/room-1"
        label="general"
        isActive={false}
        leading={<span>#</span>}
        onRoomUpdated={onRoomUpdated}
      />,
    );
    const user = await openRoomMenu();
    await user.click(screen.getByRole("menuitem", { name: "Mark as unread" }));

    expect(settleRoomAttentionChange(original.id, oldRead, original)).toBe(
      false,
    );
    expect(
      reconcileRoomAttention([original], beginRoomAttentionRefresh())[0]
        ?.markedUnread,
    ).toBe(true);
    await act(async () =>
      response.resolve({
        ok: true,
        value: { ...original, markedUnread: true },
      }),
    );
    expect(applyRoomReadOverlays([original])[0]?.markedUnread).toBe(true);
  });

  it.each(["failed result", "rejected request"])(
    "restores attention after a %s",
    async (failure) => {
      const original = makeRoom();
      const response =
        Promise.withResolvers<
          Awaited<ReturnType<typeof markOrganizationChatRoomUnreadAction>>
        >();
      vi.mocked(markOrganizationChatRoomUnreadAction).mockReturnValue(
        response.promise,
      );
      const onRoomUpdated = vi.fn(rememberRoomRead);
      render(
        <ChatRoomSidebarRow
          room={original}
          href="/chat/rooms/room-1"
          label="general"
          isActive={false}
          leading={<span>#</span>}
          onRoomUpdated={onRoomUpdated}
        />,
      );
      const user = await openRoomMenu();
      await user.click(
        screen.getByRole("menuitem", { name: "Mark as unread" }),
      );
      const staleRequest = beginRoomAttentionRefresh();
      await act(async () => {
        if (failure === "failed result") {
          response.resolve({
            ok: false,
            error: { code: "INTERNAL_SERVER_ERROR", message: "fail" },
          });
        } else {
          response.reject(new Error("network unavailable"));
        }
      });

      expect(onRoomUpdated).toHaveBeenLastCalledWith(original);
      expect(
        applyRoomReadOverlays([{ ...original, markedUnread: true }])[0]
          ?.markedUnread,
      ).toBe(false);
      expect(
        reconcileRoomAttention(
          [{ ...original, markedUnread: true }],
          staleRequest,
        )[0]?.markedUnread,
      ).toBe(false);
      expect(toast.error).toHaveBeenCalledWith(
        "Could not update this chat. Try again.",
      );
    },
  );
  it("restores settled attention when Mark unread supersedes a read and fails", async () => {
    const original = makeRoom();
    const settled = { ...original, unreadCount: 2, unreadMentionCount: 1 };
    rememberRoomRead(settled);
    const pendingRead = beginRoomAttentionChange(original, settled);
    const response =
      Promise.withResolvers<
        Awaited<ReturnType<typeof markOrganizationChatRoomUnreadAction>>
      >();
    vi.mocked(markOrganizationChatRoomUnreadAction).mockReturnValue(
      response.promise,
    );
    const onRoomUpdated = vi.fn(rememberRoomRead);
    render(
      <ChatRoomSidebarRow
        room={original}
        href="/chat/rooms/room-1"
        label="general"
        isActive={false}
        leading={<span>#</span>}
        onRoomUpdated={onRoomUpdated}
      />,
    );
    const user = await openRoomMenu();
    await user.click(screen.getByRole("menuitem", { name: "Mark as unread" }));
    await act(async () => {
      response.resolve({
        ok: false,
        error: { code: "INTERNAL_SERVER_ERROR", message: "failed" },
      });
    });
    expect(settleRoomAttentionChange(original.id, pendingRead, null)).toBe(
      false,
    );
    expect(onRoomUpdated).toHaveBeenLastCalledWith(settled);
    expect(applyRoomReadOverlays([original])[0]).toEqual(settled);
  });
});

describe("ChatRoomSidebarRow while a click heads for another page", () => {
  function renderOpenRoom() {
    const room = makeRoom({ id: "room-open" });
    render(
      <NavigationProgress>
        <ChatRoomSidebarRow
          room={room}
          href={`/chat/rooms/${room.id}`}
          label="Open room"
          isActive
          leading={<span>#</span>}
          onRoomUpdated={vi.fn()}
        />
      </NavigationProgress>,
    );
  }

  function isMarked() {
    return (
      screen
        .getByRole("link", { name: /Open room/ })
        .getAttribute("aria-current") === "page"
    );
  }

  it("gives up the current mark for a page outside chat, and takes it back if the page never opens", async () => {
    renderOpenRoom();
    expect(isMarked()).toBe(true);

    const arrive = await startNavigation("/tasks");
    try {
      expect(isMarked()).toBe(false);
    } finally {
      await arrive();
    }

    expect(isMarked()).toBe(true);
  });

  // The room is still on screen: only the mark moves.
  it("still treats the room as the open one while the other page loads", async () => {
    renderOpenRoom();
    await openRoomMenu("Open room");

    const arrive = await startNavigation("/tasks");
    try {
      expect(
        screen.getByRole("menuitem", { name: "Mark as unread" }),
      ).toBeDisabled();
    } finally {
      await arrive();
    }
  });

  it("leaves the mark to the room selection when the click opens another room", async () => {
    renderOpenRoom();

    const arrive = await startNavigation("/chat/rooms/room-other");
    try {
      expect(isMarked()).toBe(true);
    } finally {
      await arrive();
    }
  });
});

describe("ChatRoomSidebarRow Soko Bot settings menu", () => {
  const ownBot = {
    id: "bot-own",
    name: "Joseph",
    caption: null,
    image: null,
    avatarSeed: null,
    ownerUserId: "me",
    scope: "personal" as const,
    sharedRoomId: null,
    presence: "online" as const,
  };

  const sharedBot = {
    ...ownBot,
    id: "bot-shared",
    name: "Team Bot",
    ownerUserId: null,
    scope: "workspace" as const,
  };

  it("links caller's own personal Soko Bot DM to /personal-assistant", async () => {
    const room = makeRoom({
      id: "dm-joseph",
      kind: "direct",
      userMembers: [makeUser("me")],
      sokoBotMembers: [ownBot],
    });
    render(
      <ChatRoomSidebarRow
        room={room}
        href="/chat/rooms/dm-joseph"
        label="Joseph"
        isActive={false}
        leading={<span>J</span>}
        onRoomUpdated={vi.fn()}
      />,
    );

    await openRoomMenu("Joseph");

    const settingsItem = screen.getByRole("menuitem", { name: "Settings" });
    expect(settingsItem).toHaveAttribute("href", "/personal-assistant");
    expect(
      document.querySelector('[data-slot="dropdown-menu-separator"]'),
    ).toBeInTheDocument();
  });

  it("links authorized shared Soko Bot DM to /soko-bots/[id]", async () => {
    const room = makeRoom({
      id: "dm-shared",
      kind: "direct",
      organizationId: "org-1",
      myAccess: "member",
      userMembers: [makeUser("me")],
      sokoBotMembers: [sharedBot],
    });
    render(
      <ChatRoomSidebarRow
        room={room}
        href="/chat/rooms/dm-shared"
        label="Team Bot"
        isActive={false}
        leading={<span>T</span>}
        onRoomUpdated={vi.fn()}
      />,
    );

    await openRoomMenu("Team Bot");

    expect(screen.getByRole("menuitem", { name: "Settings" })).toHaveAttribute(
      "href",
      "/soko-bots/bot-shared",
    );
  });

  it("omits Settings for teammate personal bots, guests, humans, coworkers, groups, and other workspaces", async () => {
    const cases = [
      {
        label: "Ava",
        room: makeRoom({
          id: "dm-ava",
          kind: "direct",
          userMembers: [makeUser("me")],
          sokoBotMembers: [{ ...ownBot, id: "bot-ava", ownerUserId: "other" }],
        }),
      },
      {
        label: "Guest Team Bot",
        room: makeRoom({
          id: "dm-guest-shared",
          kind: "direct",
          organizationId: "org-1",
          myAccess: "guest",
          userMembers: [makeUser("me", "guest")],
          sokoBotMembers: [sharedBot],
        }),
      },
      {
        label: "Alice",
        room: makeRoom({
          id: "dm-alice",
          kind: "direct",
          userMembers: [makeUser("me"), makeUser("alice")],
        }),
      },
      {
        label: "Copywriter",
        room: makeRoom({
          id: "dm-coworker",
          kind: "direct",
          userMembers: [makeUser("me")],
          coworkerMembers: [
            {
              id: "cw-1",
              slug: "copywriter",
              name: "Copywriter",
              caption: null,
              image: null,
              presence: "online",
            },
          ],
        }),
      },
      {
        label: "Joseph, Alice",
        room: makeRoom({
          id: "dm-group",
          kind: "direct",
          isGroupDirect: true,
          userMembers: [makeUser("me"), makeUser("alice")],
          sokoBotMembers: [ownBot],
        }),
      },
      {
        label: "Elsewhere Joseph",
        elsewhere: true,
        room: makeRoom({
          id: "dm-elsewhere",
          kind: "direct",
          organizationId: "org-2",
          userMembers: [makeUser("me")],
          sokoBotMembers: [ownBot],
        }),
      },
      {
        label: "Pinned Elsewhere Joseph",
        workspaceName: "Other Org",
        room: makeRoom({
          id: "dm-pin-elsewhere",
          kind: "direct",
          organizationId: "org-2",
          starredAt: new Date("2026-01-01T00:00:00.000Z"),
          userMembers: [makeUser("me")],
          sokoBotMembers: [ownBot],
        }),
      },
    ];

    for (const testCase of cases) {
      const view = render(
        <ChatRoomSidebarRow
          room={testCase.room}
          href={`/chat/rooms/${testCase.room.id}`}
          label={testCase.label}
          isActive={false}
          leading={<span>?</span>}
          onRoomUpdated={vi.fn()}
          elsewhere={testCase.elsewhere}
          workspaceName={testCase.workspaceName}
        />,
      );

      await openRoomMenu(testCase.label);
      expect(
        screen.queryByRole("menuitem", { name: "Settings" }),
      ).not.toBeInTheDocument();
      view.unmount();
    }
  });
});
