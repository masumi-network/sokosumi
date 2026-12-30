import { render } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { getChromeMock, getSessionMock, redirectMock, stackSpy } = vi.hoisted(
  () => ({
    getChromeMock: vi.fn(),
    getSessionMock: vi.fn(),
    redirectMock: vi.fn((path: string) => {
      throw new Error(`redirect ${path}`);
    }),
    stackSpy: vi.fn(),
  }),
);

vi.mock("next/navigation", () => ({ redirect: redirectMock }));
vi.mock("@/lib/auth/auth.server", () => ({ getSession: getSessionMock }));
vi.mock("@/app/components/private-sidebar-cache", () => ({
  getPrivateCachedChatListChrome: getChromeMock,
}));
vi.mock("./you-submenu-stack.client", () => ({
  YouCompanyStackClient: (props: Record<string, unknown>) => {
    stackSpy(props);
    return null;
  },
}));

import { YouCompanyContent } from "./you-company-content";

const session = (activeOrganizationId: string | null) => ({
  user: { id: "user_1" },
  session: { activeOrganizationId },
});

describe("YouCompanyContent", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("sends a personal workspace, which has no Company, to Menu", async () => {
    getSessionMock.mockResolvedValue(session(null));
    await expect(YouCompanyContent()).rejects.toThrow("redirect /you");
  });

  it.each([
    ["owner", true],
    ["admin", true],
    ["member", false],
  ])("lets the workspace's %s manage Company: %s", async (role, expected) => {
    getSessionMock.mockResolvedValue(session("org-1"));
    getChromeMock.mockResolvedValue({
      members: [
        { organizationId: "org-2", role: "owner" },
        { organizationId: "org-1", role },
      ],
    });
    render(await YouCompanyContent());
    expect(stackSpy).toHaveBeenCalledWith({ companyManage: expected });
  });
});
