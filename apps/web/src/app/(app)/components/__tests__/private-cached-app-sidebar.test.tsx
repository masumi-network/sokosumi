import type { SessionUser } from "@sokosumi/utils";
import { renderToString } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { loadSidebarChatListMock } = vi.hoisted(() => ({
  loadSidebarChatListMock: vi.fn(),
}));

vi.mock("../private-sidebar-cache", () => ({
  loadSidebarChatList: loadSidebarChatListMock,
}));
vi.mock("../sidebar", () => ({
  default: ({ chatList }: { chatList: React.ReactNode }) => (
    <>
      <nav>Destinations</nav>
      {chatList}
    </>
  ),
}));
vi.mock("../sidebar/components/personal-assistant-nav", () => ({
  default: () => null,
}));
vi.mock("../sidebar/components/sidebar-chat-list-skeleton", () => ({
  SidebarChatListSkeleton: () => <p>Loading chats</p>,
}));
vi.mock("../sidebar-chat-list.client", () => ({
  SidebarChatList: () => <p>Chats</p>,
}));

import PrivateCachedAppSidebar from "../private-cached-app-sidebar";

const sessionUser: SessionUser = {
  id: "user-1",
  name: "Ada",
  email: "ada@example.com",
  emailVerified: true,
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
  termsAccepted: true,
  marketingOptIn: false,
};

describe("PrivateCachedAppSidebar", () => {
  beforeEach(() => {
    // Never answers: the first paint must not need it.
    loadSidebarChatListMock.mockReturnValue(new Promise(() => {}));
  });

  it("paints the destinations at once, while the chats still load", () => {
    const html = renderToString(
      <PrivateCachedAppSidebar
        sessionUser={sessionUser}
        activeOrganizationId="org-1"
        newsletterEnabled={false}
        companyManage={false}
      />,
    );

    expect(html).toContain("Destinations");
    expect(html).toContain("Loading chats");
  });

  it("reads the chats of the person and organization the frame passes", () => {
    renderToString(
      <PrivateCachedAppSidebar
        sessionUser={sessionUser}
        activeOrganizationId="org-1"
        newsletterEnabled={false}
        companyManage={false}
      />,
    );

    expect(loadSidebarChatListMock).toHaveBeenCalledExactlyOnceWith({
      userId: "user-1",
      activeOrganizationId: "org-1",
    });
  });
});
