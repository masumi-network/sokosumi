import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { NextIntlClientProvider } from "next-intl";
import { beforeEach, describe, expect, it, vi } from "vitest";
import messages from "@/../messages/en.json";
import { scopeProjectsState } from "@/app/components/project-scope/project-scope-fixtures";

const mocks = vi.hoisted(() => ({
  push: vi.fn(),
  openProjectScope: vi.fn(),
  openScopeCreate: vi.fn(),
  setScopeCreateOpen: vi.fn(),
  useHasAnyScopeProject: vi.fn(),
  useScopeProjects: vi.fn(),
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: mocks.push }),
}));
vi.mock("@/app/components/project-scope/use-project-scope", () => ({
  useProjectScope: () => ({
    projectId: null,
    switchHref: (id: string) => `/social?projectId=${id}`,
  }),
  useProjectScopeSwitch: () => ({ select: vi.fn() }),
}));
vi.mock("@/app/components/project-scope/use-scope-projects", () => ({
  useHasAnyScopeProject: mocks.useHasAnyScopeProject,
  useScopeProjects: mocks.useScopeProjects,
}));
vi.mock("@/app/components/project-scope/sidebar-project-scope-state", () => ({
  openProjectScope: mocks.openProjectScope,
  openScopeCreate: mocks.openScopeCreate,
  setScopeCreateOpen: mocks.setScopeCreateOpen,
}));

/** What the prompt asked the header's selector for, most recently. */
function lastRequest(): {
  required?: boolean;
  reason?: string;
  onSelect?: (projectId: string) => void;
} {
  const request = mocks.openProjectScope.mock.lastCall?.[0];
  if (!request) throw new Error("The project selector was not opened");
  return request;
}

import { SocialAccountsProjectPrompt } from "./social-accounts-project-prompt";

function setup(props: Parameters<typeof SocialAccountsProjectPrompt>[0] = {}) {
  return render(
    <NextIntlClientProvider locale="en" messages={messages}>
      <SocialAccountsProjectPrompt {...props} />
    </NextIntlClientProvider>,
  );
}

function emptyWorkspace() {
  mocks.useHasAnyScopeProject.mockReturnValue({
    isPending: false,
    hasProjects: false,
  });
  mocks.useScopeProjects.mockReturnValue(scopeProjectsState({ rows: [] }));
}

const NOTICE = "That project is no longer available. Choose another project.";

beforeEach(() => {
  vi.clearAllMocks();
  mocks.useHasAnyScopeProject.mockReturnValue({
    isPending: false,
    hasProjects: true,
  });
  mocks.useScopeProjects.mockReturnValue(
    scopeProjectsState({
      rows: [{ id: "marketing", name: "Acme", logo: null }],
    }),
  );
});

describe("SocialAccountsProjectPrompt", () => {
  it.each([
    { kind: "accounts", body: "Then connect accounts." },
    {
      kind: "drafts",
      body: "Choose a project to see and finish its drafts.",
    },
  ] as const)(
    "lists the projects on $kind and opens the picked one on that tab",
    async ({ kind, body }) => {
      const user = userEvent.setup();
      setup({ kind });

      const picker = screen.getByTestId("social-no-project");
      expect(
        within(picker).getByRole("heading", { name: "Select a project" }),
      ).toBeVisible();
      expect(within(picker).getByText(body)).toBeVisible();
      // The page lists them itself; arriving never opens the selector.
      expect(mocks.openProjectScope).not.toHaveBeenCalled();

      await user.click(within(picker).getByRole("button", { name: "Acme" }));

      expect(mocks.push).toHaveBeenCalledExactlyOnceWith(
        `/social?projectId=marketing&tab=${kind}`,
      );
    },
  );

  it.each(["accounts", "drafts"] as const)(
    "offers the first project on %s in an empty workspace, and comes back to that tab",
    async (kind) => {
      const user = userEvent.setup();
      emptyWorkspace();
      setup({ kind });
      expect(screen.getByText("No projects yet")).toBeVisible();
      expect(mocks.openProjectScope).not.toHaveBeenCalled();

      const button = screen.getByRole("button", { name: "New project" });
      await user.click(button);

      expect(mocks.openProjectScope).toHaveBeenCalledOnce();
      expect(lastRequest().required).toBe(true);
      expect(mocks.openScopeCreate).toHaveBeenCalledExactlyOnceWith(button);
      expect(mocks.openProjectScope.mock.invocationCallOrder[0]).toBeLessThan(
        mocks.openScopeCreate.mock.invocationCallOrder[0] ?? 0,
      );
      lastRequest().onSelect?.("marketing");
      expect(mocks.push).toHaveBeenCalledWith(
        `/social?projectId=marketing&tab=${kind}`,
      );
    },
  );

  it("says why the project in the link is not open, above the list", () => {
    setup({ notice: NOTICE });

    expect(screen.getByText(NOTICE)).toBeVisible();
    expect(screen.getByRole("button", { name: "Acme" })).toBeVisible();
  });

  it("is one line with a button above a view that works without a project", async () => {
    const user = userEvent.setup();
    setup({ compact: true, notice: NOTICE });
    expect(screen.getByText(NOTICE)).toBeVisible();
    expect(screen.queryByRole("table")).toBeNull();
    expect(mocks.openProjectScope).not.toHaveBeenCalled();

    await user.click(screen.getByRole("button", { name: "Select project" }));

    expect(lastRequest()).toMatchObject({ required: true, reason: NOTICE });
    expect(mocks.openScopeCreate).not.toHaveBeenCalled();
    lastRequest().onSelect?.("marketing");
    expect(mocks.push).toHaveBeenCalledWith(
      "/social?projectId=marketing&tab=accounts",
    );
  });

  it("offers Create project on that line in an empty workspace", () => {
    emptyWorkspace();
    setup({ compact: true, notice: NOTICE });

    expect(
      screen.getByRole("button", { name: "Create project" }),
    ).toBeVisible();
  });
});
