import { render } from "@testing-library/react";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const getRequestNetworkMock = vi.fn();
const loadStudioPageDataMock = vi.fn();
const loadCompetitorsPageMock = vi.fn();
const loadSeoAuditIndexMock = vi.fn();

vi.mock("server-only", () => ({}));

vi.mock("next/link", () => ({
  default: ({
    href,
    prefetch,
    children,
  }: {
    href: string;
    prefetch?: boolean;
    children: ReactNode;
  }) => (
    <a href={href} data-prefetch={String(prefetch)}>
      {children}
    </a>
  ),
}));

vi.mock("next-intl/server", () => ({
  getTranslations: async (ns: string) => (key: string) => `${ns}.${key}`,
}));

vi.mock("next-intl", () => ({
  createFormatter: () => ({ dateTime: () => "" }),
  useTranslations: (ns: string) => (key: string) => `${ns}.${key}`,
}));

vi.mock("@/lib/network/request-network.server", () => ({
  getRequestNetwork: () => getRequestNetworkMock(),
}));

vi.mock("@/lib/actions/network/set-network-action", () => ({
  setNetworkAction: vi.fn(),
}));

vi.mock("@/app/components/workspace-page-shell", () => ({
  WorkspacePageShell: ({
    title,
    children,
  }: {
    title: string;
    children: ReactNode;
  }) => (
    <section data-testid="workspace-shell" aria-label={title}>
      {children}
    </section>
  ),
}));

vi.mock("@/app/studio/components/studio-page-shell", () => ({
  StudioPageShell: ({
    title,
    children,
  }: {
    title: string;
    children: ReactNode;
  }) => (
    <section data-testid="studio-shell" aria-label={title}>
      {children}
    </section>
  ),
}));

vi.mock("@/app/studio/studio-page-data", () => ({
  loadStudioPageData: (...args: unknown[]) => loadStudioPageDataMock(...args),
}));

vi.mock("@/app/competitors/competitors-page-data", () => ({
  loadCompetitorsPage: (...args: unknown[]) => loadCompetitorsPageMock(...args),
}));

vi.mock("@/app/seo/seo-page-data", () => ({
  loadSeoAuditIndex: (...args: unknown[]) => loadSeoAuditIndexMock(...args),
  loadSeoAuditSearch: vi.fn(),
}));

vi.mock("@/app/seo/components/seo-audit-index", () => ({
  SeoAuditIndex: () => <div data-testid="seo-audit-index" />,
}));

vi.mock("@/components/refresh-prefetched-page.client", () => ({
  RefreshPrefetchedPage: () => null,
}));

vi.mock("@/components/page-query-search-field", () => ({
  PageQuerySearchField: () => null,
}));

vi.mock("@/app/components/project-scope/project-scope-required", () => ({
  ProjectScopeRequired: () => <div data-testid="project-scope-required" />,
}));

vi.mock("@/app/projects/components/image-studio/image-studio", () => ({
  ImageStudio: () => <div data-testid="image-studio" />,
}));

vi.mock("@/app/projects/components/project-brand-card", () => ({
  ProjectBrandProvider: ({ children }: { children: ReactNode }) => (
    <>{children}</>
  ),
}));

describe("Mainnet-only pages and navigation", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("keeps Mainnet-only features in NAV_DESTINATIONS", async () => {
    const { NAV_DESTINATIONS } = await import(
      "@/app/components/sidebar/components/sidebar-sections"
    );
    const keys = NAV_DESTINATIONS.map((item) => item.key);
    expect(keys).toEqual(
      expect.arrayContaining(["contacts", "studio", "seo", "competitors"]),
    );
  });

  it("renders MainnetOnlyNotice on Preprod for SEO, Studio, and Competitors without loading data", async () => {
    getRequestNetworkMock.mockResolvedValue({
      network: "preprod",
      workspaceId: "ws-1",
    });

    const [
      { default: SeoPage },
      { default: StudioPage },
      { default: CompetitorsPage },
    ] = await Promise.all([
      import("@/app/seo/page"),
      import("@/app/studio/page"),
      import("@/app/competitors/page"),
    ]);

    const seoView = render(
      await SeoPage({ searchParams: Promise.resolve({}) }),
    );
    expect(seoView.getByTestId("mainnet-only-notice")).toBeInTheDocument();
    expect(loadSeoAuditIndexMock).not.toHaveBeenCalled();
    seoView.unmount();

    const studioView = render(
      await StudioPage({ searchParams: Promise.resolve({}) }),
    );
    expect(studioView.getByTestId("mainnet-only-notice")).toBeInTheDocument();
    expect(loadStudioPageDataMock).not.toHaveBeenCalled();
    studioView.unmount();

    const competitorsView = render(
      await CompetitorsPage({
        searchParams: Promise.resolve({ projectId: "p-1" }),
      }),
    );
    expect(
      competitorsView.getByTestId("mainnet-only-notice"),
    ).toBeInTheDocument();
    expect(loadCompetitorsPageMock).not.toHaveBeenCalled();
  });

  it("renders normal content without MainnetOnlyNotice on Mainnet", async () => {
    getRequestNetworkMock.mockResolvedValue({
      network: "mainnet",
      workspaceId: null,
    });
    loadSeoAuditIndexMock.mockResolvedValue({ audits: [], pagination: null });
    loadStudioPageDataMock.mockResolvedValue({
      project: null,
      scopeId: null,
      state: { assets: [] },
      catalog: {},
      recentProjects: [],
      now: new Date(),
    });

    const [
      { default: SeoPage },
      { default: StudioPage },
      { default: CompetitorsPage },
    ] = await Promise.all([
      import("@/app/seo/page"),
      import("@/app/studio/page"),
      import("@/app/competitors/page"),
    ]);

    const seoView = render(
      await SeoPage({ searchParams: Promise.resolve({}) }),
    );
    expect(seoView.queryByTestId("mainnet-only-notice")).toBeNull();
    expect(seoView.getByTestId("seo-audit-index")).toBeInTheDocument();
    seoView.unmount();

    const studioView = render(
      await StudioPage({ searchParams: Promise.resolve({}) }),
    );
    expect(studioView.queryByTestId("mainnet-only-notice")).toBeNull();
    expect(studioView.getByTestId("image-studio")).toBeInTheDocument();
    studioView.unmount();

    const competitorsView = render(
      await CompetitorsPage({ searchParams: Promise.resolve({}) }),
    );
    expect(competitorsView.queryByTestId("mainnet-only-notice")).toBeNull();
    expect(
      competitorsView.getByTestId("project-scope-required"),
    ).toBeInTheDocument();
  });

  it("disables /billing prefetch on Preprod and preserves default on Mainnet in OrganizationSeatSummaryCard", async () => {
    const { OrganizationSeatSummaryCard } = await import(
      "@/app/organizations/[organizationSlug]/components/organization-seat-summary"
    );
    const seatSummary = {
      purchasedSeats: 5,
      assignedCount: 3,
      unusedSeats: 2,
      memberCount: 4,
      isEnterpriseContract: false,
      paidPlan: "pro" as const,
    };

    getRequestNetworkMock.mockResolvedValue({
      network: "preprod",
      workspaceId: "ws-1",
    });
    const preprodView = render(
      await OrganizationSeatSummaryCard({ seatSummary }),
    );
    expect(
      preprodView.getByRole("link", { name: /manageBilling/ }),
    ).toHaveAttribute("data-prefetch", "false");
    preprodView.unmount();

    getRequestNetworkMock.mockResolvedValue({
      network: "mainnet",
      workspaceId: null,
    });
    const mainnetView = render(
      await OrganizationSeatSummaryCard({ seatSummary }),
    );
    expect(
      mainnetView.getByRole("link", { name: /manageBilling/ }),
    ).toHaveAttribute("data-prefetch", "undefined");
  });
});
