import type { ChatRoom } from "@sokosumi/core-client";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { NextIntlClientProvider } from "next-intl";
import { type ComponentProps, isValidElement, type ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";
import messages from "@/../messages/en.json";
import { ChatRoomSidebarRow } from "@/components/chat/chat-room-sidebar-row";
import { makeRoom, makeUser } from "./chat-room-fixtures";

// This file deliberately does not mock `next-intl`. The sibling
// `chat-room-sidebar-row.test.tsx` does, which is right for behaviour tests but
// leaves two things unproven: that the key paths the row asks for exist in the
// catalog, and that the ICU plurals read correctly at one and at many. Both are
// what SOK-1042 set out to fix, so both are rendered here for real.

vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: vi.fn(), push: vi.fn(), refresh: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
}));

vi.mock("next/link", () => ({
  default: ({
    children,
    href,
    replace: _replace,
    prefetch: _prefetch,
    scroll: _scroll,
    ...props
  }: ComponentProps<"a"> & {
    children: ReactNode;
    href: string;
    replace?: boolean;
    prefetch?: boolean;
    scroll?: boolean;
  }) => (
    <a href={href} {...props}>
      {children}
    </a>
  ),
}));

vi.mock("@/components/chat/use-show-room-unread-count", () => ({
  useShowRoomUnreadCount: () => true,
}));

// The real module under the overrides, so `SidebarRowSlot` — the shared
// leading slot every row sits its mark in — is the one the app ships.
vi.mock("@/components/ui/sidebar", async () => ({
  ...(await vi.importActual<typeof import("@/components/ui/sidebar")>(
    "@/components/ui/sidebar",
  )),
  SidebarMenuButton: ({
    children,
    asChild,
  }: {
    children: ReactNode;
    asChild?: boolean;
  }) =>
    asChild === true && isValidElement(children) ? children : <>{children}</>,
  SidebarMenuItem: ({ children }: { children: ReactNode }) => (
    <li>{children}</li>
  ),
}));

vi.mock("@/components/ui/sheet", () => ({
  SheetClose: ({
    children,
    asChild,
  }: {
    children: ReactNode;
    asChild?: boolean;
  }) =>
    asChild === true && isValidElement(children) ? children : <>{children}</>,
}));

function renderRow(room: ChatRoom) {
  return render(
    <NextIntlClientProvider locale="en" messages={messages}>
      <ChatRoomSidebarRow
        room={room}
        href={`/chat/rooms/${room.id}`}
        label={room.name ?? room.id}
        isActive={false}
        leading={<span>#</span>}
        onRoomUpdated={vi.fn()}
      />
    </NextIntlClientProvider>,
  );
}

describe("ChatRoomSidebarRow against the English catalog", () => {
  // The defect SOK-1042 names: the badge announced "1 mentions".
  it("announces one mention in the singular", () => {
    renderRow(makeRoom({ unreadMentionCount: 1 }));

    expect(screen.getByText("1 mention")).toBeInTheDocument();
    expect(screen.queryByText("1 mentions")).toBeNull();
  });

  it("announces several mentions in the plural", () => {
    renderRow(makeRoom({ unreadMentionCount: 4 }));

    expect(screen.getByText("4 mentions")).toBeInTheDocument();
  });

  it("announces one unread message in the singular", () => {
    renderRow(makeRoom({ unreadCount: 1 }));

    expect(screen.getByText("1 unread message")).toBeInTheDocument();
  });

  it("announces several unread messages in the plural", () => {
    renderRow(makeRoom({ unreadCount: 7 }));

    expect(screen.getByText("7 unread messages")).toBeInTheDocument();
  });

  // A row shows one number, so each cap is announced on its own row.
  it("announces a message count past the cap", () => {
    renderRow(makeRoom({ unreadCount: 1234 }));

    expect(
      screen.getByText("More than 99 unread messages"),
    ).toBeInTheDocument();
    expect(
      document.querySelector('[data-slot="room-unread-count"]'),
    ).toHaveTextContent("99+");
  });

  it("announces a mention count past the cap", () => {
    renderRow(makeRoom({ unreadCount: 1234, unreadMentionCount: 1234 }));

    expect(screen.getByText("More than 99 mentions")).toBeInTheDocument();
    expect(screen.queryByText("More than 99 unread messages")).toBeNull();
  });

  it("resolves the Soko Bot Settings menu label from the English catalog", async () => {
    const user = userEvent.setup();
    render(
      <NextIntlClientProvider locale="en" messages={messages}>
        <ChatRoomSidebarRow
          room={makeRoom({
            id: "dm-bot",
            kind: "direct",
            name: "Joseph",
            userMembers: [makeUser("user-1")],
            sokoBotMembers: [
              {
                id: "bot-1",
                name: "Joseph",
                caption: null,
                image: null,
                avatarSeed: null,
                ownerUserId: "user-1",
                scope: "personal",
                sharedRoomId: null,
                presence: "online",
              },
            ],
          })}
          href="/chat/rooms/dm-bot"
          label="Joseph"
          isActive={false}
          leading={<span>J</span>}
          onRoomUpdated={vi.fn()}
          sokoBotSettingsHref="/personal-assistant"
        />
      </NextIntlClientProvider>,
    );

    await user.click(
      screen.getByRole("button", { name: "Chat actions for Joseph" }),
    );
    expect(screen.getByRole("menuitem", { name: "Settings" })).toHaveAttribute(
      "href",
      "/personal-assistant",
    );
  });
});
