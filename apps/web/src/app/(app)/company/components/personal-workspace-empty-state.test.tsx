import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { PersonalWorkspaceEmptyState } from "./personal-workspace-empty-state";

vi.mock("next-intl", () => ({
  useTranslations:
    (namespace: string) => (key: string, values?: { name?: string }) =>
      `${namespace}.${key}${values?.name ? `:${values.name}` : ""}`,
}));

const switcher = {
  organizationWorkspaces: [] as { id: string; name: string }[],
  openCreateWorkspace: vi.fn(),
  selectWorkspace: vi.fn(),
  isBusy: false,
  isPending: false,
};

vi.mock(
  "@/app/components/workspace-switcher/workspace-switcher.client",
  () => ({ useWorkspaceSwitcherState: () => switcher }),
);

describe("PersonalWorkspaceEmptyState", () => {
  beforeEach(() => {
    switcher.organizationWorkspaces = [];
    vi.clearAllMocks();
  });

  it("offers to create an organization when there is none", () => {
    render(<PersonalWorkspaceEmptyState />);

    expect(
      screen.getByText("App.Company.personalWorkspaceNoOrganization"),
    ).toBeInTheDocument();
    fireEvent.click(
      screen.getByRole("button", { name: "App.Company.createOrganization" }),
    );
    // The button is handed over so the wizard can return focus to it.
    expect(switcher.openCreateWorkspace).toHaveBeenCalledWith(
      screen.getByRole("button", { name: "App.Company.createOrganization" }),
    );
  });

  it("switches to the one organization there is", () => {
    switcher.organizationWorkspaces = [{ id: "org-1", name: "Acme" }];
    render(<PersonalWorkspaceEmptyState />);

    expect(
      screen.getByText("App.Company.personalWorkspace"),
    ).toBeInTheDocument();
    fireEvent.click(
      screen.getByRole("button", { name: "App.Company.switchTo:Acme" }),
    );
    expect(switcher.selectWorkspace).toHaveBeenCalledWith("org-1");
  });

  it("leaves the choice to the switcher when there are several", () => {
    switcher.organizationWorkspaces = [
      { id: "org-1", name: "Acme" },
      { id: "org-2", name: "Globex" },
    ];
    render(<PersonalWorkspaceEmptyState />);

    expect(
      screen.getByText("App.Company.personalWorkspace"),
    ).toBeInTheDocument();
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
  });
});
