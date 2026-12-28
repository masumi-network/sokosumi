import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { NuqsTestingAdapter, type UrlUpdateEvent } from "nuqs/adapters/testing";
import { describe, expect, it, vi } from "vitest";

const { refreshMock } = vi.hoisted(() => ({ refreshMock: vi.fn() }));

vi.mock("next-intl", () => ({
  useTranslations: () => (key: string) => key,
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), refresh: refreshMock }),
}));

// The prompt reaches for the sidebar switcher; here only its copy matters.
vi.mock("./social-accounts-project-prompt", () => ({
  SocialAccountsProjectPrompt: ({
    kind = "accounts",
    notice,
  }: {
    kind?: string;
    notice?: string;
  }) => <p>{notice ?? `choose a project for ${kind}`}</p>,
}));

vi.mock(
  "@/app/projects/components/social-posts/social-post-statistics",
  () => ({
    SocialPostStatistics: ({ workspaceId }: { workspaceId: string }) => (
      <p>{`workspace performance ${workspaceId}`}</p>
    ),
  }),
);

import { SEGMENTED_TABS_LIST_CLASS_NAME } from "@/components/ui/tabs";
import { SocialAllProjectsTabs } from "./social-all-projects-tabs";

function renderTabs(
  searchParams = "",
  notice?: string,
  projectFailed = false,
  attentionCount?: number | string,
  onUrlUpdate?: (event: UrlUpdateEvent) => void,
) {
  return render(
    <NuqsTestingAdapter searchParams={searchParams} onUrlUpdate={onUrlUpdate}>
      <SocialAllProjectsTabs
        actions={<button type="button">New post</button>}
        attention={<p>Every project needs attention</p>}
        attentionCount={attentionCount}
        calendar={<p>Calendar panel</p>}
        notice={notice}
        projectFailed={projectFailed}
        title="Social"
        workspaceId="workspace-1"
      />
    </NuqsTestingAdapter>,
  );
}

describe("SocialAllProjectsTabs", () => {
  it("heads the page with its one title, on every tab", async () => {
    const user = userEvent.setup();
    renderTabs();

    for (const tab of screen.getAllByRole("tab")) {
      await user.click(tab);
      expect(screen.getAllByRole("heading", { level: 1 })).toHaveLength(1);
      expect(
        screen.getByRole("heading", { level: 1, name: "Social" }),
      ).toBeVisible();
    }
  });

  it("shows the same tabs a project gets, opening on the calendar", () => {
    renderTabs();

    expect(screen.getAllByRole("tab").map((tab) => tab.textContent)).toEqual([
      "sections.calendar",
      "sections.drafts",
      "sections.attention",
      "sections.statistics",
      "sections.accounts",
    ]);
    expect(screen.getByText("Calendar panel")).toBeVisible();
    expect(screen.getByRole("button", { name: "New post" })).toBeVisible();
  });

  it("asks for a project on Drafts and Accounts, and shows every project's Needs attention and Performance", async () => {
    const user = userEvent.setup();
    renderTabs();

    await user.click(screen.getByRole("tab", { name: "sections.drafts" }));
    expect(screen.getByText("choose a project for drafts")).toBeVisible();

    await user.click(screen.getByRole("tab", { name: "sections.attention" }));
    expect(screen.getByText("Every project needs attention")).toBeVisible();
    expect(
      screen.queryByText("choose a project for attention"),
    ).not.toBeInTheDocument();

    await user.click(screen.getByRole("tab", { name: "sections.statistics" }));
    expect(screen.getByText("workspace performance workspace-1")).toBeVisible();
    expect(
      screen.queryByText("choose a project for statistics"),
    ).not.toBeInTheDocument();

    await user.click(screen.getByRole("tab", { name: "sections.accounts" }));
    expect(screen.getByText("choose a project for accounts")).toBeVisible();
  });

  it("asks the server for the selected tab while keeping the search term", async () => {
    const user = userEvent.setup();
    const onUrlUpdate = vi.fn<(event: UrlUpdateEvent) => void>();
    renderTabs("?q=launch", undefined, false, undefined, onUrlUpdate);
    await user.click(screen.getByRole("tab", { name: "sections.attention" }));
    expect(onUrlUpdate).toHaveBeenLastCalledWith(
      expect.objectContaining({
        options: expect.objectContaining({ shallow: false }),
        searchParams: new URLSearchParams("q=launch&tab=attention"),
      }),
    );
  });

  it("opens the tab the URL names", () => {
    const { unmount } = renderTabs("?tab=accounts");
    expect(
      screen.getByRole("tab", { name: "sections.accounts" }),
    ).toHaveAttribute("aria-selected", "true");
    unmount();

    renderTabs("?tab=attention");
    expect(
      screen.getByRole("tab", { name: "sections.attention" }),
    ).toHaveAttribute("aria-selected", "true");
    expect(screen.getByText("Every project needs attention")).toBeVisible();
  });

  it("counts every project's posts that need attention on the tab", () => {
    renderTabs("", undefined, false, "50+");

    expect(
      screen.getByRole("tab", { name: "sections.attention 50+" }),
    ).toBeVisible();
  });

  it("falls back to the calendar when the URL names an unknown tab", () => {
    renderTabs("?tab=bogus");

    expect(
      screen.getByRole("tab", { name: "sections.calendar" }),
    ).toHaveAttribute("aria-selected", "true");
    expect(screen.getByText("Calendar panel")).toBeVisible();
  });

  it("reaches every tab with the keyboard and keeps the new-post action reachable", async () => {
    const user = userEvent.setup();
    renderTabs("?tab=accounts");

    await user.tab();
    expect(screen.getByRole("button", { name: "New post" })).toHaveFocus();
    await user.tab();
    expect(
      screen.getByRole("tab", { name: "sections.accounts" }),
    ).toHaveFocus();
    for (const name of [
      "sections.calendar",
      "sections.drafts",
      "sections.attention",
      "sections.statistics",
      "sections.accounts",
    ]) {
      await user.keyboard("{ArrowRight}");
      const tab = screen.getByRole("tab", { name });
      expect(tab).toHaveFocus();
      expect(tab).toHaveAttribute("aria-selected", "true");
    }
  });

  it("shows every project's posts on the calendar without asking for a project", () => {
    renderTabs();

    expect(screen.getByText("Calendar panel")).toBeVisible();
    expect(screen.queryByText(/choose a project/)).not.toBeInTheDocument();
  });

  it("puts the shared switch and the action in the page header", () => {
    renderTabs();

    const header = screen.getByRole("heading", { level: 1 }).closest("header");
    const tablist = screen.getByRole("tablist");
    expect(tablist).toHaveClass(...SEGMENTED_TABS_LIST_CLASS_NAME.split(" "));
    expect(header).toContainElement(tablist);
    expect(header).toContainElement(
      screen.getByRole("button", { name: "New post" }),
    );
    for (const tab of screen.getAllByRole("tab")) {
      expect(tab).toHaveAttribute(
        "data-testid",
        `social-posts-tab-${tab.textContent?.replace("sections.", "")}`,
      );
    }
  });

  it("says a lost project is gone above the calendar", () => {
    renderTabs("", "That project is gone");

    expect(screen.getByText("That project is gone")).toBeVisible();
    expect(screen.getByText("Calendar panel")).toBeVisible();
  });

  it("shows a slim retry banner, not the big prompt, when the project failed to load", async () => {
    const user = userEvent.setup();
    refreshMock.mockClear();
    renderTabs("", undefined, true);

    const banner = screen.getByTestId("social-project-load-error");
    expect(banner).toHaveAttribute("role", "status");
    expect(banner).toHaveTextContent("title.project");
    expect(banner).toHaveTextContent("projectHelp");
    expect(screen.getByText("Calendar panel")).toBeVisible();
    expect(screen.queryByText(/choose a project/)).not.toBeInTheDocument();

    await user.click(within(banner).getByRole("button", { name: "tryAgain" }));
    expect(refreshMock).toHaveBeenCalledOnce();

    // The banner stays above the tabs that need a project, with the prompt.
    await user.click(screen.getByRole("tab", { name: "sections.accounts" }));
    expect(screen.getByTestId("social-project-load-error")).toBeVisible();
    expect(screen.getByText("choose a project for accounts")).toBeVisible();

    // Performance and Needs attention span every project, so a failed
    // project is not their news.
    await user.click(screen.getByRole("tab", { name: "sections.statistics" }));
    expect(
      screen.queryByTestId("social-project-load-error"),
    ).not.toBeInTheDocument();
    await user.click(screen.getByRole("tab", { name: "sections.attention" }));
    expect(
      screen.queryByTestId("social-project-load-error"),
    ).not.toBeInTheDocument();
  });

  it("shows no banner when the project loaded", () => {
    renderTabs();

    expect(
      screen.queryByTestId("social-project-load-error"),
    ).not.toBeInTheDocument();
  });
});
