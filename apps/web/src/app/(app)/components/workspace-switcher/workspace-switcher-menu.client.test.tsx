import { MemberRole, type UserWorkspace } from "@sokosumi/core-client";
import type { SessionUser } from "@sokosumi/utils";
import { expectConsole } from "@sokosumi/utils/test-console";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { toast } from "sonner";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { CoreNetworkProvider } from "@/contexts/core-network-context";
import { WorkspaceGateErrorCode } from "@/lib/actions/errors/error-codes/workspace-gate";
import { createPersonalWorkspaceAction } from "@/lib/actions/workspace-gate/action";
import { authClient } from "@/lib/auth/auth.client";
import { stubLoadedImage } from "@/test/stub-pending-image-load";
import { WorkspaceSwitcherProvider } from "./workspace-switcher.client";
import WorkspaceSwitcherMenu from "./workspace-switcher-menu.client";

const mocks = vi.hoisted(() => ({
  showCreateOrganizationModal: vi.fn(),
  handleSelectWorkspace: vi.fn(),
  setNetworkAction: vi.fn(),
  setOpenMobile: vi.fn(),
  isPending: false,
}));

vi.mock("@/components/ui/sidebar", () => ({
  useSidebar: () => ({ setOpenMobile: mocks.setOpenMobile }),
}));

vi.mock("next-intl", () => ({
  useTranslations: () => (key: string, values?: Record<string, string>) =>
    values ? `${key}(${Object.values(values).join(",")})` : key,
}));

vi.mock("@/hooks/use-modal", () => ({
  default: () => ({
    Component: null,
    showModal: mocks.showCreateOrganizationModal,
  }),
}));

vi.mock("@/components/organizations/organization-bulk-invite/modal", () => ({
  default: ({
    open,
    organizationId,
  }: {
    open: boolean;
    organizationId: string;
  }) =>
    open ? <div role="dialog" aria-label={`invite ${organizationId}`} /> : null,
}));

vi.mock("@/lib/actions/workspace-gate/action", () => ({
  createPersonalWorkspaceAction: vi.fn(),
}));

vi.mock("@/lib/actions/network/set-network-action", () => ({
  setNetworkAction: (...args: unknown[]) => mocks.setNetworkAction(...args),
}));

vi.mock("sonner", () => ({
  toast: {
    error: vi.fn(),
    success: vi.fn(),
  },
}));

vi.mock("@/lib/auth/auth.client", () => ({
  authClient: {
    updateUser: vi.fn(),
  },
  useSession: () => ({ data: null }),
}));

vi.mock("@/app/components/user-avatar/workspace-switcher", () => ({
  useWorkspaceSwitcher: () => ({
    isPending: mocks.isPending,
    handleSelectWorkspace: mocks.handleSelectWorkspace,
    whenSettled: () => Promise.resolve(),
  }),
}));

const createdPersonalWorkspace = {
  ok: true as const,
  value: { workspaceId: "ws-1" },
} satisfies Awaited<ReturnType<typeof createPersonalWorkspaceAction>>;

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

const personalWorkspace: UserWorkspace = {
  id: "ws-p",
  kind: "personal",
  name: "Personal",
  organizationId: null,
  slug: null,
  role: null,
  memberCount: null,
  logo: null,
  websiteUrl: null,
  preferred: false,
  canUsePreprod: false,
  enabledSocialProviders: [],
};

const orgWorkspace: UserWorkspace = {
  id: "ws-a",
  kind: "organization",
  name: "Org A",
  organizationId: "org-a",
  slug: "org-a",
  role: MemberRole.OWNER,
  memberCount: 14,
  logo: null,
  websiteUrl: null,
  preferred: false,
  canUsePreprod: false,
  enabledSocialProviders: ["x", "youtube", "linkedin", "instagram", "facebook"],
};

function renderSwitcher({
  workspaces,
  activeOrganizationId,
  user = sessionUser,
  placement = "sidebar",
  network = "mainnet",
}: {
  workspaces: UserWorkspace[];
  activeOrganizationId: string | null;
  user?: SessionUser;
  placement?: "sidebar" | "rail" | "drawer";
  network?: "mainnet" | "preprod";
}) {
  return render(
    <CoreNetworkProvider network={network}>
      <WorkspaceSwitcherProvider
        sessionUser={user}
        workspaces={workspaces}
        activeOrganizationId={activeOrganizationId}
      >
        <WorkspaceSwitcherMenu placement={placement} />
      </WorkspaceSwitcherProvider>
    </CoreNetworkProvider>,
  );
}

describe("WorkspaceSwitcherMenu", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    // clearAllMocks keeps implementations; an activation failure stays per test.
    mocks.handleSelectWorkspace.mockReset();
    mocks.isPending = false;
  });

  it("shows only the organisation's avatar in the rail and opens the same menu", async () => {
    renderSwitcher({
      workspaces: [personalWorkspace, orgWorkspace],
      activeOrganizationId: "org-a",
      placement: "rail",
    });

    // Icon only, so the name says what it does and which workspace is on.
    const trigger = screen.getByRole("button", {
      name: "switchWorkspaceCurrent(Org A)",
    });
    expect(within(trigger).queryByText("Org A")).toBeNull();
    expect(trigger.querySelector(".lucide-chevrons-up-down")).toBeNull();

    await userEvent.click(trigger);
    const menu = screen.getByRole("menu");
    expect(within(menu).getAllByText("Org A").length).toBeGreaterThan(0);
    expect(within(menu).getByText("justYou")).toBeInTheDocument();
  });

  it("names the rail trigger after a Personal workspace, not an organisation", () => {
    renderSwitcher({
      workspaces: [personalWorkspace, orgWorkspace],
      activeOrganizationId: null,
      placement: "rail",
    });

    expect(
      screen.getByRole("button", {
        name: "switchWorkspaceCurrent(personalTitle)",
      }),
    ).toBeInTheDocument();
  });

  it("skeletons the chip when the active org is missing from the workspaces", () => {
    renderSwitcher({
      workspaces: [personalWorkspace],
      activeOrganizationId: "org-a",
    });

    expect(screen.queryByText("Test User")).not.toBeInTheDocument();
    expect(screen.queryByText("Org A")).not.toBeInTheDocument();
    expect(
      screen.getByTestId("workspace-switcher-skeleton"),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "switchWorkspace" }),
    ).toBeInTheDocument();
  });

  // Someone who picked Personal sees "Personal", not their own name twice.
  it("names the personal workspace Personal, not after the person", () => {
    renderSwitcher({
      workspaces: [personalWorkspace],
      activeOrganizationId: null,
    });

    expect(screen.getByText("personalTitle")).toBeInTheDocument();
    expect(screen.queryByText("Test User")).not.toBeInTheDocument();
    expect(
      screen.queryByTestId("workspace-switcher-skeleton"),
    ).not.toBeInTheDocument();
  });

  it("shows the active org from the workspaces", () => {
    renderSwitcher({
      workspaces: [personalWorkspace, orgWorkspace],
      activeOrganizationId: "org-a",
    });

    expect(screen.getByText("Org A")).toBeInTheDocument();
    expect(
      screen.queryByTestId("workspace-switcher-skeleton"),
    ).not.toBeInTheDocument();
  });

  // The sidebar header's row, as in Linear.
  it("leads with the avatar, then the name shortened to fit, then the chevron", () => {
    renderSwitcher({
      workspaces: [personalWorkspace, orgWorkspace],
      activeOrganizationId: "org-a",
    });

    const trigger = screen.getByRole("button", { name: "Org A" });
    const avatar = trigger.querySelector('span[aria-hidden="true"]');
    const name = within(trigger).getByText("Org A");
    const chevron = trigger.querySelector(".lucide-chevrons-up-down");

    if (!avatar || !chevron) throw new Error("no avatar or chevron");
    expect(
      avatar.compareDocumentPosition(name) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(
      name.compareDocumentPosition(chevron) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(name.className.split(/\s+/)).toEqual(
      expect.arrayContaining(["min-w-0", "truncate"]),
    );
  });

  it("does not treat a null org session as personal when no personal workspace exists", () => {
    renderSwitcher({
      workspaces: [orgWorkspace],
      activeOrganizationId: null,
    });

    expect(screen.queryByText("Test User")).not.toBeInTheDocument();
    expect(
      screen.getByTestId("workspace-switcher-skeleton"),
    ).toBeInTheDocument();
  });

  // One workspace still opens the menu: Create workspace lives there.
  it("lists one create workspace action instead of split create rows", async () => {
    const user = userEvent.setup();
    renderSwitcher({
      workspaces: [orgWorkspace],
      activeOrganizationId: "org-a",
    });

    await user.click(screen.getByRole("button", { name: /Org A/i }));

    expect(screen.getByText("createWorkspace")).toBeInTheDocument();
    expect(screen.queryByText("createPersonalWorkspace")).toBeNull();
    expect(screen.queryByText("createOrganization")).toBeNull();
    expect(
      screen.queryByRole("menuitem", { name: /personalTitle/ }),
    ).toBeNull();
  });

  it("lets an owner invite people from the active organization's header", async () => {
    const user = userEvent.setup();
    renderSwitcher({
      workspaces: [personalWorkspace, orgWorkspace],
      activeOrganizationId: "org-a",
    });

    await user.click(screen.getByRole("button", { name: /Org A/i }));

    expect(
      screen.getByText("roleAndMemberCount(owner,14)"),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("menuitem", { name: "organizationSettings" }),
    ).toHaveAttribute("href", "/organization");

    await user.click(screen.getByRole("menuitem", { name: "inviteMembers" }));

    expect(screen.getByRole("dialog", { name: "invite org-a" })).toBeVisible();
    expect(screen.queryByRole("menu")).toBeNull();
  });

  it("gives a member the Team page, but no invite", async () => {
    const user = userEvent.setup();
    renderSwitcher({
      workspaces: [{ ...orgWorkspace, role: MemberRole.MEMBER }],
      activeOrganizationId: "org-a",
    });

    await user.click(screen.getByRole("button", { name: /Org A/i }));

    expect(
      screen.getByRole("menuitem", { name: "membersAndSettings" }),
    ).toHaveAttribute("href", "/company/team");
    expect(
      screen.queryByRole("menuitem", { name: "inviteMembers" }),
    ).toBeNull();
  });

  it("closes the phone drawer when the settings link is followed", async () => {
    const user = userEvent.setup();
    renderSwitcher({
      workspaces: [personalWorkspace, orgWorkspace],
      activeOrganizationId: "org-a",
      placement: "drawer",
    });

    await user.click(screen.getByRole("button", { name: /Org A/i }));
    await user.click(
      screen.getByRole("menuitem", { name: "organizationSettings" }),
    );

    expect(mocks.setOpenMobile).toHaveBeenCalledWith(false);
  });

  it("shows no organization header in the personal workspace", async () => {
    const user = userEvent.setup();
    renderSwitcher({
      workspaces: [personalWorkspace, orgWorkspace],
      activeOrganizationId: null,
    });

    await user.click(screen.getByRole("button", { name: /personalTitle/ }));

    expect(
      screen.queryByRole("menuitem", { name: "inviteMembers" }),
    ).toBeNull();
    expect(
      screen.queryByRole("menuitem", { name: "organizationSettings" }),
    ).toBeNull();
  });

  it("switches to the workspace picked from the menu", async () => {
    const user = userEvent.setup();
    renderSwitcher({
      workspaces: [personalWorkspace, orgWorkspace],
      activeOrganizationId: "org-a",
    });

    await user.click(screen.getByRole("button", { name: /Org A/i }));
    await user.click(screen.getByRole("menuitem", { name: /personalTitle/ }));

    expect(mocks.handleSelectWorkspace).toHaveBeenCalledWith(null);
    expect(screen.queryByRole("menu")).toBeNull();
  });

  it("creates and activates personal after choosing Personal and Continue", async () => {
    const user = userEvent.setup();
    vi.mocked(createPersonalWorkspaceAction).mockResolvedValue(
      createdPersonalWorkspace,
    );

    renderSwitcher({
      workspaces: [orgWorkspace],
      activeOrganizationId: "org-a",
    });

    await user.click(screen.getByRole("button", { name: /Org A/i }));
    await user.click(screen.getByText("createWorkspace"));
    await user.click(screen.getByRole("button", { name: "continue" }));

    await waitFor(() => {
      expect(createPersonalWorkspaceAction).toHaveBeenCalledOnce();
    });
    expect(mocks.handleSelectWorkspace).toHaveBeenCalledWith(null);
    expect(mocks.showCreateOrganizationModal).not.toHaveBeenCalled();
    expect(authClient.updateUser).not.toHaveBeenCalled();
    expect(
      screen.queryByTestId("workspace-switcher-create-choice"),
    ).not.toBeInTheDocument();
  });

  it("toasts and keeps the choice dialog open when personal create fails", async () => {
    const user = userEvent.setup();
    vi.mocked(createPersonalWorkspaceAction).mockResolvedValue({
      ok: false,
      error: {
        code: WorkspaceGateErrorCode.LAST_WORKSPACE,
      },
    } satisfies Awaited<ReturnType<typeof createPersonalWorkspaceAction>>);
    expectConsole("error", "Create personal workspace failed");

    renderSwitcher({
      workspaces: [orgWorkspace],
      activeOrganizationId: "org-a",
    });

    await user.click(screen.getByRole("button", { name: /Org A/i }));
    await user.click(screen.getByText("createWorkspace"));
    await user.click(screen.getByRole("button", { name: "continue" }));

    await waitFor(() => {
      expect(toast.error).toHaveBeenCalledWith("personalCreateError");
    });
    expect(mocks.handleSelectWorkspace).not.toHaveBeenCalled();
    expect(mocks.showCreateOrganizationModal).not.toHaveBeenCalled();
    expect(
      screen.getByTestId("workspace-switcher-create-choice"),
    ).toBeInTheDocument();
  });

  it("opens the organization wizard after choosing Organization and Continue", async () => {
    const user = userEvent.setup();
    renderSwitcher({
      workspaces: [orgWorkspace],
      activeOrganizationId: "org-a",
    });

    await user.click(screen.getByRole("button", { name: /Org A/i }));
    await user.click(screen.getByText("createWorkspace"));

    expect(screen.getByText("personalTitle")).toBeInTheDocument();
    expect(screen.getByText("organizationTitle")).toBeInTheDocument();
    expect(screen.getByText("choiceHint")).toBeInTheDocument();

    await user.click(screen.getByRole("radio", { name: /organizationTitle/ }));
    await user.click(screen.getByRole("button", { name: "continue" }));

    expect(mocks.showCreateOrganizationModal).toHaveBeenCalledOnce();
    expect(createPersonalWorkspaceAction).not.toHaveBeenCalled();
  });

  it("toasts when create succeeds but activation throws", async () => {
    const user = userEvent.setup();
    mocks.handleSelectWorkspace.mockRejectedValue(
      new Error("setActive failed"),
    );
    vi.mocked(createPersonalWorkspaceAction).mockResolvedValue(
      createdPersonalWorkspace,
    );
    expectConsole("error", "Create personal workspace activation failed");

    renderSwitcher({
      workspaces: [orgWorkspace],
      activeOrganizationId: "org-a",
    });

    await user.click(screen.getByRole("button", { name: /Org A/i }));
    await user.click(screen.getByText("createWorkspace"));
    await user.click(screen.getByRole("button", { name: "continue" }));

    await waitFor(() => {
      expect(toast.error).toHaveBeenCalledWith("personalActivateError");
    });
    expect(createPersonalWorkspaceAction).toHaveBeenCalledOnce();
  });

  it("creates personal without a name dialog when the user has no name", async () => {
    const user = userEvent.setup();
    vi.mocked(createPersonalWorkspaceAction).mockResolvedValue(
      createdPersonalWorkspace,
    );

    renderSwitcher({
      workspaces: [orgWorkspace],
      activeOrganizationId: "org-a",
      user: { ...sessionUser, name: "" },
    });

    await user.click(screen.getByRole("button", { name: /Org A/i }));
    await user.click(screen.getByText("createWorkspace"));

    expect(screen.queryByRole("textbox")).toBeNull();

    await user.click(screen.getByRole("button", { name: "continue" }));

    await waitFor(() => {
      expect(createPersonalWorkspaceAction).toHaveBeenCalledOnce();
    });
    expect(authClient.updateUser).not.toHaveBeenCalled();
    expect(mocks.handleSelectWorkspace).toHaveBeenCalledWith(null);
    expect(toast.error).not.toHaveBeenCalled();
  });

  it("toasts when the workspace already exists and activation throws", async () => {
    const user = userEvent.setup();
    mocks.handleSelectWorkspace.mockRejectedValue(
      new Error("setActive failed"),
    );
    vi.mocked(createPersonalWorkspaceAction).mockResolvedValue({
      ok: false,
      error: {
        code: WorkspaceGateErrorCode.PERSONAL_WORKSPACE_ALREADY_EXISTS,
      },
    } satisfies Awaited<ReturnType<typeof createPersonalWorkspaceAction>>);
    expectConsole("error", "Create personal workspace activation failed");

    renderSwitcher({
      workspaces: [orgWorkspace],
      activeOrganizationId: "org-a",
    });

    await user.click(screen.getByRole("button", { name: /Org A/i }));
    await user.click(screen.getByText("createWorkspace"));
    await user.click(screen.getByRole("button", { name: "continue" }));

    await waitFor(() => {
      expect(toast.error).toHaveBeenCalledWith("personalActivateError");
    });
    expect(mocks.handleSelectWorkspace).toHaveBeenCalledWith(null);
  });

  it("lists personal and org workspaces when both exist", async () => {
    const user = userEvent.setup();
    renderSwitcher({
      workspaces: [personalWorkspace, orgWorkspace],
      activeOrganizationId: "org-a",
    });

    await user.click(screen.getByRole("button", { name: /Org A/i }));

    expect(
      screen.getByRole("menuitem", { name: "personalTitle justYou" }),
    ).toBeInTheDocument();
    expect(screen.getAllByText("Org A").length).toBeGreaterThan(0);
    expect(screen.getByText("createWorkspace")).toBeInTheDocument();
    expect(screen.queryByText("createPersonalWorkspace")).toBeNull();
    expect(screen.queryByText("createOrganization")).toBeNull();
  });

  // A loaded picture carries the person's name as alt text; the row is the workspace, not them.
  it("keeps the person's name out of the Personal row when their picture loads", async () => {
    const user = userEvent.setup();
    const restore = stubLoadedImage();
    try {
      renderSwitcher({
        workspaces: [personalWorkspace, orgWorkspace],
        activeOrganizationId: "org-a",
        user: {
          ...sessionUser,
          image: "https://cdn.example.com/test-user.png",
        },
      });

      await user.click(screen.getByRole("button", { name: /Org A/i }));

      const row = screen.getByRole("menuitem", { name: /personalTitle/ });
      await waitFor(() =>
        expect(row.querySelector("img[data-slot=avatar-image]")).not.toBeNull(),
      );
      expect(row).toHaveAccessibleName("personalTitle justYou");
    } finally {
      restore();
    }
  });

  it("opens the organization wizard directly when a personal workspace already exists", async () => {
    const user = userEvent.setup();
    renderSwitcher({
      workspaces: [personalWorkspace, orgWorkspace],
      activeOrganizationId: "org-a",
    });

    await user.click(screen.getByRole("button", { name: /Org A/i }));
    await user.click(screen.getByText("createWorkspace"));

    expect(mocks.showCreateOrganizationModal).toHaveBeenCalledOnce();
    expect(createPersonalWorkspaceAction).not.toHaveBeenCalled();
    expect(screen.queryByTestId("workspace-switcher-create-choice")).toBeNull();
  });

  describe("Network switch", () => {
    it.each([
      {
        placement: "sidebar" as const,
        current: "mainnet" as const,
        next: "preprod" as const,
      },
      {
        placement: "rail" as const,
        current: "mainnet" as const,
        next: "preprod" as const,
      },
      {
        placement: "drawer" as const,
        current: "mainnet" as const,
        next: "preprod" as const,
      },
      {
        placement: "sidebar" as const,
        current: "preprod" as const,
        next: "mainnet" as const,
      },
      {
        placement: "rail" as const,
        current: "preprod" as const,
        next: "mainnet" as const,
      },
      {
        placement: "drawer" as const,
        current: "preprod" as const,
        next: "mainnet" as const,
      },
    ])(
      "marks $current as aria-checked and switches to $next in $placement placement",
      async ({ placement, current, next }) => {
        const user = userEvent.setup();
        mocks.setNetworkAction.mockResolvedValue(undefined);
        window.history.replaceState({}, "", "/tasks?tab=all");

        renderSwitcher({
          workspaces: [
            personalWorkspace,
            { ...orgWorkspace, canUsePreprod: true },
          ],
          activeOrganizationId: "org-a",
          placement,
          network: current,
        });

        await user.click(screen.getByRole("button"));
        const menu = screen.getByRole("menu");
        expect(within(menu).getByText("networkHeading")).toBeInTheDocument();
        const activeItem = within(menu).getByRole("menuitemradio", {
          name: current,
        });
        const inactiveItem = within(menu).getByRole("menuitemradio", {
          name: next,
        });
        expect(activeItem).toHaveAttribute("aria-checked", "true");
        expect(inactiveItem).toHaveAttribute("aria-checked", "false");

        // Choosing the active network does not call setNetworkAction.
        await user.click(activeItem);
        expect(mocks.setNetworkAction).not.toHaveBeenCalled();

        await user.click(screen.getByRole("button"));
        await user.click(
          within(screen.getByRole("menu")).getByRole("menuitemradio", {
            name: next,
          }),
        );

        await waitFor(() => {
          expect(mocks.setNetworkAction).toHaveBeenCalledWith({
            network: next,
            returnTo: "/tasks?tab=all",
          });
        });
      },
    );

    it.each(["sidebar", "rail", "drawer"] as const)(
      "renders no Network switch in %s placement when the active Workspace lacks canUsePreprod",
      async (placement) => {
        const user = userEvent.setup();
        const initialCookie = document.cookie;

        renderSwitcher({
          workspaces: [
            { ...personalWorkspace, canUsePreprod: true },
            { ...orgWorkspace, canUsePreprod: false },
          ],
          activeOrganizationId: "org-a",
          placement,
          network: "mainnet",
        });

        await user.click(screen.getByRole("button"));
        const menu = screen.getByRole("menu");
        expect(within(menu).queryByText("networkHeading")).toBeNull();
        expect(
          within(menu).queryByRole("menuitemradio", { name: "mainnet" }),
        ).toBeNull();
        expect(
          within(menu).queryByRole("menuitemradio", { name: "preprod" }),
        ).toBeNull();
        expect(mocks.setNetworkAction).not.toHaveBeenCalled();
        expect(document.cookie).toBe(initialCookie);
      },
    );
  });
});
