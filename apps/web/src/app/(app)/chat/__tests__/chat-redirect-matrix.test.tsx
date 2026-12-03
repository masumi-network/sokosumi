import { beforeEach, describe, expect, it, vi } from "vitest";

const redirectMock = vi.fn((url: string) => {
  throw new Error(`REDIRECT:${url}`);
});

vi.mock("next/navigation", () => ({
  redirect: (url: string) => redirectMock(url),
}));

vi.mock("next/server", () => ({
  connection: connectionMock,
}));

vi.mock("@/lib/auth/auth.server", () => ({
  getSession: getSessionMock,
}));

vi.mock("@/app/components/private-sidebar-cache", () => ({
  loadSidebarChatList: loadSidebarChatListMock,
}));

vi.mock(
  "@/app/components/sidebar/components/personal-assistant-nav.client",
  () => ({
    default: () => null,
  }),
);

vi.mock("@/components/chat/organization-chat-list.client", () => ({
  OrganizationChatList: () => null,
}));

vi.mock("@/components/ui/sheet", () => ({
  Sheet: ({ children }: { children: React.ReactNode }) => children,
}));

vi.mock("@/components/ui/sidebar", () => ({
  SidebarSeparator: () => null,
}));

vi.mock("@/app/chat/catch-up/components/catch-up-view", () => ({
  CatchUpView: () => null,
}));

import ChatPage from "@/app/chat/rooms/page";

const { connectionMock, getSessionMock, loadSidebarChatListMock } = vi.hoisted(
  () => ({
    connectionMock: vi.fn(),
    getSessionMock: vi.fn(),
    loadSidebarChatListMock: vi.fn(),
  }),
);

beforeEach(() => {
  connectionMock.mockResolvedValue(undefined);
  getSessionMock.mockResolvedValue(null);
  loadSidebarChatListMock.mockResolvedValue({
    rooms: [],
    deferred: Promise.resolve({ archivedRooms: [], isOrgOwnerOrAdmin: false }),
  });
});

describe("SOK-795 chat redirect matrix", () => {
  beforeEach(() => {
    redirectMock.mockClear();
  });

  it("/chat/rooms with retired compose queries stays on the list", async () => {
    const dm = await ChatPage({
      searchParams: Promise.resolve({ dm: "new" }),
    });
    expect(redirectMock).not.toHaveBeenCalled();
    expect(dm).toBeTruthy();

    redirectMock.mockClear();
    const create = await ChatPage({
      searchParams: Promise.resolve({ create: "channel" }),
    });
    expect(redirectMock).not.toHaveBeenCalled();
    expect(create).toBeTruthy();
  });

  it("/chat/rooms with notice redirects to Welcome preserving query", async () => {
    await expect(
      ChatPage({
        searchParams: Promise.resolve({ notice: "room-unavailable" }),
      }),
    ).rejects.toThrow("REDIRECT:/chat?notice=room-unavailable");
  });

  it("/chat/rooms without draft/notice does not redirect (list)", async () => {
    const result = await ChatPage({
      searchParams: Promise.resolve({}),
    });
    expect(redirectMock).not.toHaveBeenCalled();
    expect(result).toBeTruthy();
  });
});
