import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { NextIntlClientProvider } from "next-intl";
import { beforeEach, describe, expect, it, vi } from "vitest";

import messages from "@/messages/en.json";

const {
  adsServiceMock,
  connectionMock,
  hasProjectsMock,
  selectMock,
  notFoundMock,
  projectServiceMock,
  requireScopeMock,
  openScopeCreateMock,
  setScopeCreateOpenMock,
} = vi.hoisted(() => ({
  adsServiceMock: { listAccounts: vi.fn() },
  connectionMock: vi.fn(async () => undefined),
  hasProjectsMock: { current: true },
  selectMock: vi.fn(),
  notFoundMock: vi.fn(() => {
    throw new Error("NEXT_NOT_FOUND");
  }),
  projectServiceMock: { getProjectById: vi.fn() },
  requireScopeMock: vi.fn(),
  openScopeCreateMock: vi.fn(),
  setScopeCreateOpenMock: vi.fn(),
}));

vi.mock("next/server", () => ({ connection: connectionMock }));

vi.mock("next/cache", () => ({ cacheLife: () => undefined }));

vi.mock("next/navigation", async () => ({
  ...(await vi.importActual<typeof import("next/navigation")>(
    "next/navigation",
  )),
  notFound: notFoundMock,
  useRouter: () => ({ refresh: vi.fn() }),
}));

vi.mock("next-intl/server", () => ({
  getTranslations: async (namespace: string) => (key: string) =>
    `${namespace}.${key}`,
}));

vi.mock("@/lib/services/ads.service", () => ({
  adsService: adsServiceMock,
}));

vi.mock("@/lib/services/project.service", () => ({
  projectService: projectServiceMock,
}));

// The selector itself lives in the header; this file only sees what the page
// asks it for. The tabs read the URL through nuqs. This file is about which
// state the page chooses.
vi.mock("@/app/components/project-scope/sidebar-project-scope-state", () => ({
  openProjectScope: requireScopeMock,
  openScopeCreate: openScopeCreateMock,
  setScopeCreateOpen: setScopeCreateOpenMock,
}));

vi.mock("@/app/components/project-scope/use-scope-projects", async () => {
  const { scopeProjectsState } = await import(
    "@/app/components/project-scope/project-scope-fixtures"
  );
  return {
    useHasAnyScopeProject: () => ({
      isPending: false,
      hasProjects: hasProjectsMock.current,
    }),
    useScopeProjects: () =>
      scopeProjectsState(hasProjectsMock.current ? {} : { rows: [] }),
  };
});
vi.mock("@/app/components/project-scope/use-project-scope", () => ({
  useProjectScopeSwitch: () => ({ select: selectMock }),
}));

vi.mock("./components/ads-tabs", () => ({
  AdsTabs: ({
    accounts,
    campaigns,
    market,
    newCampaign,
    projectId,
    toolbar,
  }: {
    accounts: { id: string }[];
    campaigns: React.ReactNode;
    market: React.ReactNode;
    newCampaign: React.ReactNode;
    projectId: string;
    toolbar: React.ReactNode;
  }) => (
    <div data-testid="ads-tabs">
      {projectId}:{accounts.map(({ id }) => id).join(",")}
      {newCampaign}
      {toolbar}
      {campaigns}
      {market}
    </div>
  ),
}));

vi.mock("./components/ads-campaigns-toolbar", () => ({
  AdsNewCampaignButton: ({
    account,
    projectId,
  }: {
    account: { id: string };
    projectId: string;
  }) => <div data-testid="ads-new">{`${account.id}/${projectId}`}</div>,
  AdsCampaignsToolbar: ({
    account,
    range,
  }: {
    account: { id: string };
    range: string;
  }) => <div data-testid="ads-toolbar">{`${account.id}/${range}`}</div>,
}));

vi.mock("./components/ads-campaigns-section", () => ({
  AdsCampaignsSection: ({
    account,
    range,
  }: {
    account: { id: string };
    range: string;
  }) => <div data-testid="ads-section">{`${account.id}/${range}`}</div>,
}));

vi.mock("./components/ads-market-section", () => ({
  AdsMarketSection: ({ projectId }: { projectId: string }) => (
    <div data-testid="ads-market">{projectId}</div>
  ),
}));

vi.mock("./components/ads-skeleton", () => ({
  AdsRowsSkeleton: () => <div>rows skeleton</div>,
  AdsCampaignRowsSkeleton: () => <div>campaign rows skeleton</div>,
}));

const PROJECT = { id: "project-1", name: "Launch plan" };

async function visit(searchParams: Record<string, string | undefined> = {}) {
  const { default: AdsPage } = await import("./page");
  render(
    <NextIntlClientProvider locale="en" messages={messages}>
      {await AdsPage({ searchParams: Promise.resolve(searchParams) })}
    </NextIntlClientProvider>,
  );
}

describe("AdsPage", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    hasProjectsMock.current = true;
    adsServiceMock.listAccounts.mockResolvedValue([]);
  });

  it("offers project selection without opening the selector on navigation", async () => {
    const user = userEvent.setup();
    await visit();

    expect(screen.getByTestId("ads-no-project")).toHaveTextContent(
      "App.Ads.pickBody",
    );
    expect(screen.getAllByRole("heading", { level: 1 })).toHaveLength(1);
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent(
      "App.Ads.title",
    );
    await user.click(screen.getByRole("button", { name: "Acme" }));
    expect(selectMock).toHaveBeenCalledExactlyOnceWith("p-1");
    expect(requireScopeMock).not.toHaveBeenCalled();
    expect(openScopeCreateMock).not.toHaveBeenCalled();
    expect(screen.queryByTestId("ads-tabs")).not.toBeInTheDocument();
    expect(projectServiceMock.getProjectById).not.toHaveBeenCalled();
  });

  it("offers project creation in an empty workspace", async () => {
    const user = userEvent.setup();
    hasProjectsMock.current = false;
    await visit();

    expect(
      screen.getByText(messages.App.ProjectScope.picker.why.ads),
    ).toBeInTheDocument();
    expect(requireScopeMock).not.toHaveBeenCalled();
    const button = screen.getByRole("button", { name: "New project" });
    await user.click(button);

    expect(requireScopeMock).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ reason: "App.Ads.pickBody", required: true }),
    );
    expect(openScopeCreateMock).toHaveBeenCalledExactlyOnceWith(button);
  });

  it("treats a blank projectId as no scope rather than as a project", async () => {
    await visit({ projectId: " " });

    expect(screen.getByTestId("ads-no-project")).toBeInTheDocument();
    expect(projectServiceMock.getProjectById).not.toHaveBeenCalled();
  });

  it("offers another project instead of 404ing on a scope this workspace lost", async () => {
    const user = userEvent.setup();
    projectServiceMock.getProjectById.mockResolvedValue(null);

    await visit({ projectId: "project-gone" });

    expect(screen.getByTestId("ads-no-project")).toHaveTextContent(
      "App.Ads.pickUnavailable",
    );
    await user.click(screen.getByRole("button", { name: "Acme" }));
    expect(selectMock).toHaveBeenCalledExactlyOnceWith("p-1");
    expect(requireScopeMock).not.toHaveBeenCalled();
    expect(openScopeCreateMock).not.toHaveBeenCalled();
    expect(notFoundMock).not.toHaveBeenCalled();
  });

  it("opens the scoped project's tabs", async () => {
    projectServiceMock.getProjectById.mockResolvedValue(PROJECT);

    await visit({ projectId: "project-1" });

    expect(projectServiceMock.getProjectById).toHaveBeenCalledWith("project-1");
    // The tabs draw the page's one heading.
    expect(screen.queryByRole("heading", { level: 1 })).toBeNull();
    expect(screen.queryByText("Launch plan")).not.toBeInTheDocument();
    expect(screen.getByTestId("ads-tabs")).toBeInTheDocument();
  });

  it("hands the tabs the project's ad accounts", async () => {
    projectServiceMock.getProjectById.mockResolvedValue(PROJECT);
    adsServiceMock.listAccounts.mockResolvedValue([{ id: "account-1" }]);

    await visit({ projectId: "project-1" });

    expect(adsServiceMock.listAccounts).toHaveBeenCalledWith("project-1");
    expect(screen.getByTestId("ads-tabs")).toHaveTextContent(
      "project-1:account-1",
    );
  });

  describe("campaigns", () => {
    const accounts = [{ id: "account-1" }, { id: "account-2" }];

    beforeEach(() => {
      projectServiceMock.getProjectById.mockResolvedValue(PROJECT);
      adsServiceMock.listAccounts.mockResolvedValue(accounts);
    });

    it("loads the first account over 30 days by default", async () => {
      await visit({ projectId: "project-1" });

      expect(screen.getByTestId("ads-toolbar")).toHaveTextContent(
        "account-1/30d",
      );
      expect(screen.getByTestId("ads-section")).toHaveTextContent(
        "account-1/30d",
      );
      expect(screen.getByTestId("ads-new")).toHaveTextContent(
        "account-1/project-1",
      );
    });

    it("offers no new campaign on a project CMO runs", async () => {
      projectServiceMock.getProjectById.mockResolvedValue({
        ...PROJECT,
        cmo: true,
      });

      await visit({ projectId: "project-1" });

      expect(screen.getByTestId("ads-section")).toBeInTheDocument();
      expect(screen.queryByTestId("ads-new")).not.toBeInTheDocument();
    });

    it("loads the account and range the URL names", async () => {
      await visit({
        projectId: "project-1",
        account: "account-2",
        range: "7d",
      });

      expect(screen.getByTestId("ads-section")).toHaveTextContent(
        "account-2/7d",
      );
    });

    it("falls back for an unknown account and range", async () => {
      await visit({ projectId: "project-1", account: "gone", range: "1y" });

      expect(screen.getByTestId("ads-section")).toHaveTextContent(
        "account-1/30d",
      );
    });

    it.each(["accounts", "market"])(
      "does not load campaigns on the %s tab",
      async (tab) => {
        await visit({ projectId: "project-1", tab });

        expect(screen.queryByTestId("ads-section")).not.toBeInTheDocument();
      },
    );

    it("does not load campaigns without accounts", async () => {
      adsServiceMock.listAccounts.mockResolvedValue([]);

      await visit({ projectId: "project-1" });

      expect(screen.queryByTestId("ads-section")).not.toBeInTheDocument();
    });
  });

  describe("market", () => {
    beforeEach(() => {
      projectServiceMock.getProjectById.mockResolvedValue(PROJECT);
    });

    it("loads the project's market on the Market tab, with or without accounts", async () => {
      await visit({ projectId: "project-1", tab: "market" });

      expect(screen.getByTestId("ads-market")).toHaveTextContent("project-1");
      expect(screen.queryByTestId("ads-section")).not.toBeInTheDocument();
    });

    it.each(["campaigns", "accounts"])(
      "does not load the market on the %s tab",
      async (tab) => {
        await visit({ projectId: "project-1", tab });

        expect(screen.queryByTestId("ads-market")).not.toBeInTheDocument();
      },
    );
  });

  // The project and accounts are cached, so a link prefetch carries the page.
  it("renders the scoped project without deferring to the request", async () => {
    projectServiceMock.getProjectById.mockResolvedValue(PROJECT);

    await visit({ projectId: "project-1" });

    expect(screen.getByTestId("ads-tabs")).toBeInTheDocument();
    expect(connectionMock).not.toHaveBeenCalled();
  });

  it("names the page in the document title", async () => {
    const { generateMetadata } = await import("./page");

    await expect(generateMetadata()).resolves.toEqual({
      title: "App.Ads.title",
    });
  });
});
