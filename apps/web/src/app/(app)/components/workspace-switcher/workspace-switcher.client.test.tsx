import { MemberRole, type UserWorkspace } from "@sokosumi/core-client";
import type { SessionUser } from "@sokosumi/utils";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { WorkspaceSwitcherProvider } from "@/app/components/workspace-switcher/workspace-switcher.client";
import WorkspaceSwitcherMenu from "@/app/components/workspace-switcher/workspace-switcher-menu.client";
import { useContactLinkWorkspaces } from "@/app/contacts/components/contact-link-workspace";
import { PROJECT_SCOPE_STORAGE_PREFIX } from "@/hooks/effects/use-remembered-project-scope";

const mocks = vi.hoisted(() => ({
  useSession: vi.fn(),
  useWorkspaceSwitcher: vi.fn(),
}));

vi.mock("@/components/organizations/organization-bulk-invite/modal", () => ({
  default: function OrganizationBulkInviteModal() {
    return null;
  },
}));

vi.mock("next-intl", () => ({
  useTranslations: () => (key: string) => key,
}));

vi.mock("@/lib/auth/auth.client", () => ({
  useSession: () => mocks.useSession(),
}));

vi.mock("@/app/components/user-avatar/workspace-switcher", () => ({
  useWorkspaceSwitcher: () => mocks.useWorkspaceSwitcher(),
}));

// The wizard is its own seam; here only how many of it mount matters.
vi.mock(
  "@/components/organizations/create-organization-wizard/create-organization-wizard",
  () => ({
    CreateOrganizationWizard: () => (
      <div data-testid="create-organization-wizard" />
    ),
  }),
);

const sessionUser: SessionUser = {
  id: "user-1",
  name: "Test User",
  email: "test@example.com",
  emailVerified: true,
  image: null,
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
  termsAccepted: true,
  marketingOptIn: false,
};

function organization(id: string, name: string): UserWorkspace {
  return {
    id: `ws-${id}`,
    kind: "organization",
    name,
    organizationId: id,
    slug: id,
    role: MemberRole.MEMBER,
    memberCount: 2,
    logo: null,
    websiteUrl: null,
    preferred: false,
    canUsePreprod: false,
    enabledSocialProviders: [],
  };
}

const workspaces = [
  organization("org-a", "Org A"),
  organization("org-b", "Org B"),
];

/** Both placements, as the app chrome mounts them: CSS shows one. */
function renderChrome(activeOrganizationId: string | null = "org-a") {
  return render(
    <WorkspaceSwitcherProvider
      sessionUser={sessionUser}
      workspaces={workspaces}
      activeOrganizationId={activeOrganizationId}
    >
      <aside data-testid="sidebar">
        <WorkspaceSwitcherMenu placement="sidebar" />
      </aside>
      <aside data-testid="drawer">
        <WorkspaceSwitcherMenu placement="drawer" />
      </aside>
      <header data-testid="top-bar">
        <WorkspaceSwitcherMenu placement="topBar" />
      </header>
      <main data-testid="menu">
        <WorkspaceSwitcherMenu placement="menu" />
      </main>
    </WorkspaceSwitcherProvider>,
  );
}

function trigger(placement: "sidebar" | "drawer" | "top-bar" | "menu") {
  return within(screen.getByTestId(placement)).getByRole("button");
}

function menuItems(): string[] {
  return within(screen.getByRole("menu"))
    .getAllByRole("menuitem")
    .map((item) => item.textContent ?? "");
}

describe("WorkspaceSwitcherProvider", () => {
  beforeEach(() => {
    mocks.useSession.mockReturnValue({
      data: { session: { activeOrganizationId: "org-a" } },
    });
    mocks.useWorkspaceSwitcher.mockReturnValue({
      isPending: false,
      handleSelectWorkspace: vi.fn(),
    });
  });

  // One owner: both triggers are on the page, but the create dialog and the
  // organization wizard behind them exist once.
  it("mounts one organization wizard for both placements", () => {
    renderChrome();

    expect(trigger("sidebar")).toHaveAccessibleName("Org A");
    expect(trigger("top-bar")).toHaveAccessibleName("Org A");
    expect(screen.getAllByTestId("create-organization-wizard")).toHaveLength(1);
  });

  it("opens one create dialog whichever placement asked for it", async () => {
    const user = userEvent.setup();
    renderChrome();

    await user.click(trigger("top-bar"));
    await user.click(screen.getByRole("menuitem", { name: /createWorkspace/ }));

    expect(screen.getAllByRole("dialog")).toHaveLength(1);
    expect(
      screen.getByTestId("workspace-switcher-create-choice"),
    ).toBeInTheDocument();
  });

  it("opens the same menu from either placement, one at a time", async () => {
    const user = userEvent.setup();
    renderChrome();

    await user.click(trigger("sidebar"));
    const fromSidebar = menuItems();
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("menu")).toBeNull();

    await user.click(trigger("top-bar"));
    expect(screen.getAllByRole("menu")).toHaveLength(1);
    expect(menuItems()).toEqual(fromSidebar);
    expect(fromSidebar).toEqual([
      "membersAndSettings",
      "Org A",
      "Org B",
      "createWorkspace",
    ]);
  });

  // Under the trigger's own edge: its start in the sidebar, its end at the
  // top bar's right. The placement says which, not the viewport.
  it.each([
    ["sidebar", "start"],
    ["top-bar", "end"],
  ] as const)("aligns the %s menu to its %s", async (placement, align) => {
    const user = userEvent.setup();
    renderChrome();

    await user.click(trigger(placement));

    expect(screen.getByRole("menu")).toHaveAttribute("data-align", align);
  });

  it.each([
    ["menu", null],
    ["sidebar", "proj-1"],
  ] as const)(
    "leaves the project filter after a switch from the %s at %s",
    async (placement, expected) => {
      const key = JSON.stringify([PROJECT_SCOPE_STORAGE_PREFIX, "org-b"]);
      sessionStorage.setItem(key, "proj-1");
      const handleSelectWorkspace = vi.fn();
      mocks.useWorkspaceSwitcher.mockReturnValue({
        isPending: false,
        handleSelectWorkspace,
        whenSettled: async () => {},
      });
      const user = userEvent.setup();
      renderChrome();

      await user.click(trigger(placement));
      await user.click(screen.getByRole("menuitem", { name: "Org B" }));

      await waitFor(() =>
        expect(handleSelectWorkspace).toHaveBeenCalledWith("org-b"),
      );
      await waitFor(() => expect(sessionStorage.getItem(key)).toBe(expected));
    },
  );

  it("keeps every project filter when the active workspace is picked again", async () => {
    const keys = ["org-a", "org-b"].map((id) =>
      JSON.stringify([PROJECT_SCOPE_STORAGE_PREFIX, id]),
    );
    for (const key of keys) sessionStorage.setItem(key, "proj-1");
    const settled = vi.fn((done: () => void) => done());
    mocks.useWorkspaceSwitcher.mockReturnValue({
      isPending: false,
      handleSelectWorkspace: vi.fn(async () => {}),
      whenSettled: () => ({ then: settled }),
    });
    const user = userEvent.setup();
    renderChrome();

    await user.click(trigger("menu"));
    await user.click(screen.getByRole("menuitem", { name: "Org A" }));

    // The last step of a selection: whatever it clears is cleared by now.
    await waitFor(() => expect(settled).toHaveBeenCalled());
    expect(keys.map((key) => sessionStorage.getItem(key))).toEqual([
      "proj-1",
      "proj-1",
    ]);
  });

  it("opens only the drawer workspace menu", async () => {
    const user = userEvent.setup();
    renderChrome();
    const drawer = trigger("drawer");
    const sidebar = trigger("sidebar");
    await user.click(drawer);
    expect(drawer).toHaveAttribute("aria-expanded", "true");
    expect(sidebar).toHaveAttribute("aria-expanded", "false");
    expect(screen.getAllByRole("menu")).toHaveLength(1);
  });

  it("shows the workspace name in both placements", () => {
    renderChrome();

    const sidebarName = within(trigger("sidebar")).getByText("Org A");
    const topBarName = within(trigger("top-bar")).getByText("Org A");

    expect(sidebarName.className.split(/\s+/)).not.toContain("sr-only");
    // The phone/desktop split is md (MOBILE_BREAKPOINT 768): the top bar
    // shows the avatar alone up to it.
    expect(topBarName.className.split(/\s+/)).not.toContain("max-md:sr-only");
  });

  // As in Linear: the sidebar's switcher is a pill as wide as its content.
  // Both placements carry the switch arrows the project title uses, so the
  // two pickers read alike.
  it("keeps the desktop trigger compact and the drawer trigger full width", () => {
    renderChrome();

    expect(
      trigger("sidebar").querySelector("svg.lucide-chevrons-up-down"),
    ).not.toBeNull();
    expect(trigger("sidebar").className.split(/\s+/)).not.toEqual(
      expect.arrayContaining([expect.stringMatching(/(^|:)w-full$/)]),
    );
    expect(trigger("drawer")).toHaveClass("w-full");
    expect(
      trigger("top-bar").querySelector("svg.lucide-chevrons-up-down"),
    ).not.toBeNull();
  });

  it("prefers the client session's active organization over the server's", () => {
    mocks.useSession.mockReturnValue({
      data: { session: { activeOrganizationId: "org-b" } },
    });

    renderChrome("org-a");

    expect(trigger("sidebar")).toHaveAccessibleName("Org B");
  });

  it("falls back to the server's active organization without a client session", () => {
    mocks.useSession.mockReturnValue({ data: null });

    renderChrome("org-b");

    expect(trigger("sidebar")).toHaveAccessibleName("Org B");
  });

  it("withdraws contact card access when the live session signs out", () => {
    function ContactAccess() {
      const scope = useContactLinkWorkspaces();
      return (
        <output>
          {[scope?.active, ...(scope?.available ?? [])]
            .filter(Boolean)
            .join(",")}
        </output>
      );
    }
    const frame = () => (
      <WorkspaceSwitcherProvider
        sessionUser={sessionUser}
        workspaces={workspaces}
        activeOrganizationId="org-a"
      >
        <ContactAccess />
      </WorkspaceSwitcherProvider>
    );
    mocks.useSession.mockReturnValue({
      data: { user: sessionUser, session: { activeOrganizationId: "org-a" } },
    });
    const { rerender } = render(frame());
    expect(screen.getByRole("status")).toHaveTextContent(
      "ws-org-a,ws-org-a,ws-org-b",
    );
    mocks.useSession.mockReturnValue({ data: null });
    rerender(frame());
    expect(screen.getByRole("status")).toBeEmptyDOMElement();
  });

  it("keeps the server's active organization while a switch is pending", () => {
    mocks.useSession.mockReturnValue({
      data: { session: { activeOrganizationId: "org-b" } },
    });
    mocks.useWorkspaceSwitcher.mockReturnValue({
      isPending: true,
      handleSelectWorkspace: vi.fn(),
    });

    renderChrome("org-a");

    expect(trigger("sidebar")).toHaveAccessibleName("Org A");
    expect(trigger("top-bar")).toBeDisabled();
  });
});
