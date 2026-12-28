import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { NextIntlClientProvider } from "next-intl";
import { beforeEach, describe, expect, it, vi } from "vitest";

import messages from "../../../../../messages/en.json";
import WorkspaceChoicePage from "./page";

const {
  activateMock,
  getMyWorkspacesMock,
  readRouteSessionMock,
  refreshMock,
  replaceMock,
  toastErrorMock,
} = vi.hoisted(() => ({
  activateMock: vi.fn(),
  getMyWorkspacesMock: vi.fn(),
  readRouteSessionMock: vi.fn(),
  refreshMock: vi.fn(),
  replaceMock: vi.fn(),
  toastErrorMock: vi.fn(),
}));

vi.mock("sonner", () => ({ toast: { error: toastErrorMock } }));
vi.mock("next-intl/server", () => ({
  getTranslations: async () => (key: string) => key,
}));
vi.mock("next/navigation", () => ({
  redirect: (path: string) => {
    throw new Error(`REDIRECT:${path}`);
  },
  useRouter: () => ({ replace: replaceMock, refresh: refreshMock }),
}));
vi.mock("@/app/components/core-unavailable-notice.client", () => ({
  CoreUnavailableNotice: () => <div>core unavailable</div>,
}));
vi.mock("@/lib/auth/auth.server", () => ({
  signInRedirectPath: async () => "/signin",
}));
vi.mock("@/lib/auth/route-session", () => ({
  readRouteSession: readRouteSessionMock,
}));
vi.mock("@/lib/services/user.service", () => ({
  userService: { getMyWorkspaces: getMyWorkspacesMock },
}));
vi.mock("@/lib/activate-organization-workspace", () => ({
  activateOrganizationWorkspaceWithRetry: activateMock,
}));

function page() {
  return WorkspaceChoicePage({
    searchParams: Promise.resolve({ next: "/calendar/connections" }),
  });
}

async function renderPage() {
  render(
    <NextIntlClientProvider locale="en" messages={messages}>
      {await page()}
    </NextIntlClientProvider>,
  );
}

function session(activeOrganizationId: string | null) {
  readRouteSessionMock.mockResolvedValue({
    status: "authenticated",
    session: { user: { id: "user-1" }, session: { activeOrganizationId } },
  });
}

describe("WorkspaceChoicePage", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    session(null);
    getMyWorkspacesMock.mockResolvedValue({
      workspaces: [
        { organizationId: "org-1", name: "Acme" },
        { organizationId: "org-2", name: "Globex" },
      ],
    });
  });

  it("switches only to the organization the person picks, then returns", async () => {
    activateMock.mockResolvedValue(true);
    await renderPage();
    expect(activateMock).not.toHaveBeenCalled();

    await userEvent.click(screen.getByRole("button", { name: "Open Globex" }));

    expect(activateMock).toHaveBeenCalledExactlyOnceWith("org-2");
    await waitFor(() =>
      expect(replaceMock).toHaveBeenCalledWith("/calendar/connections"),
    );
  });

  it("stays and reloads the list when the switch fails", async () => {
    activateMock.mockResolvedValue(false);
    await renderPage();

    await userEvent.click(screen.getByRole("button", { name: "Open Acme" }));

    await waitFor(() => expect(refreshMock).toHaveBeenCalled());
    expect(toastErrorMock).toHaveBeenCalled();
    expect(replaceMock).not.toHaveBeenCalled();
  });

  it("returns a session that already has a workspace", async () => {
    session("org-1");
    await expect(page()).rejects.toThrow("REDIRECT:/calendar/connections");
  });

  it("sends a person with no workspace to setup", async () => {
    getMyWorkspacesMock.mockResolvedValue({ workspaces: [] });
    await expect(page()).rejects.toThrow(
      "REDIRECT:/setup?next=%2Fcalendar%2Fconnections",
    );
  });
});
