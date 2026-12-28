import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

vi.mock("next-intl", () => ({ useTranslations: () => (key: string) => key }));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: vi.fn() }),
  usePathname: () => "/history",
  useSearchParams: () => new URLSearchParams(),
}));

vi.mock("@/config/env.public", () => ({
  getEnvPublicConfig: () => ({
    NEXT_PUBLIC_KEYBOARD_INPUT_DEBOUNCE_TIME: 300,
  }),
}));

vi.mock("./history-view-filters", () => ({
  HistoryViewFilters: () => (
    <button type="button" data-testid="history-view-filters">
      Filters
    </button>
  ),
  HistoryActiveFilters: () => null,
}));

vi.mock("./history-export-menu", () => ({
  HistoryExportMenu: () => <button type="button">Export</button>,
}));

import { HistoryToolbar } from "./history-toolbar";

const filterLabels = {
  title: "Filters",
  searchPlaceholder: "Filter",
  emptyResults: "Empty",
  all: "All",
  scopeLabel: "Scope",
  scopeOwned: "Owned",
  scopeWorkspace: "Workspace",
  typeLabel: "Source",
  projectLabel: "Project",
  typeOptions: {
    job: "Agent job",
    image: "Image",
    task: "Task",
    coworker: "Coworker",
    sokoBot: "Soko Bot",
    seoChat: "SEO chat",
    contacts: "Find people",
    topUp: "Top up",
    unattributed: "Other",
  },
};

describe("HistoryToolbar", () => {
  it("focuses the page filter with Ctrl+F in the mobile toolbar", () => {
    render(
      <HistoryToolbar
        title="History"
        activeOrganizationId={null}
        filters={{
          q: null,
          scope: "owned",
          type: null,
          projectId: null,
          taskId: null,
        }}
        projectOptions={[]}
        resultsCountLabel="3 results found"
        labels={{
          search: {
            placeholder: "Search transactions",
            clear: "Clear",
          },
          filters: filterLabels,
        }}
      />,
    );

    const field = screen.getByRole("searchbox", {
      name: "Search transactions",
    });
    expect(field.closest(".hidden")).toBeNull();
    fireEvent.keyDown(window, { key: "f", ctrlKey: true });
    expect(field).toHaveFocus();
    expect(screen.getByTestId("history-view-filters")).toBeInTheDocument();
  });

  it("puts export and search beside the title, and the count and filter below", () => {
    const { container } = render(
      <HistoryToolbar
        title="History"
        activeOrganizationId={null}
        filters={{
          q: null,
          scope: "owned",
          type: null,
          projectId: null,
          taskId: null,
        }}
        projectOptions={[]}
        resultsCountLabel="3 results found"
        labels={{
          search: {
            placeholder: "Search transactions",
            clear: "Clear",
          },
          filters: filterLabels,
        }}
      />,
    );

    const title = screen.getByRole("heading", { level: 1, name: "History" });
    const [top, below] = container.querySelector("header")?.children ?? [];
    expect(top).toContainElement(title);
    expect(top).toContainElement(screen.getByRole("searchbox"));
    expect(top).toContainElement(
      screen.getByRole("button", { name: "Export" }),
    );

    const resultsLabel = screen.getByText("3 results found");
    expect(resultsLabel.className).toMatch(/md:hidden/);
    expect(below?.firstElementChild).toContainElement(resultsLabel);
    expect(below?.lastElementChild).toContainElement(
      screen.getByTestId("history-view-filters"),
    );
  });

  it.each([
    ["a personal account", null, false],
    // Your own list can be empty while the workspace's is not.
    ["an organization", "org-1", true],
  ])(
    "offers no search or export before the first record of %s",
    (_, activeOrganizationId, filters) => {
      render(
        <HistoryToolbar
          title="History"
          firstUse
          activeOrganizationId={activeOrganizationId}
          filters={{
            q: null,
            scope: "owned",
            type: null,
            projectId: null,
            taskId: null,
          }}
          projectOptions={[]}
          resultsCountLabel="No results found"
          labels={{
            search: { placeholder: "Search transactions", clear: "Clear" },
            filters: filterLabels,
          }}
        />,
      );
      expect(screen.queryByRole("searchbox")).toBeNull();
      expect(screen.queryByRole("button", { name: "Export" })).toBeNull();
      expect(screen.queryAllByTestId("history-view-filters")).toHaveLength(
        filters ? 1 : 0,
      );
    },
  );
});
