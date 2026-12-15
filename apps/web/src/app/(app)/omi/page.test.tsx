import { beforeEach, describe, expect, it, vi } from "vitest";

const { getSessionMock, notFoundMock, getOverviewMock } = vi.hoisted(() => ({
  getSessionMock: vi.fn(),
  notFoundMock: vi.fn(() => {
    throw new Error("NEXT_NOT_FOUND");
  }),
  getOverviewMock: vi.fn(),
}));

vi.mock("next/navigation", () => ({
  notFound: notFoundMock,
}));

vi.mock("next-intl/server", () => ({
  getTranslations: async () => (key: string) => key,
}));

vi.mock("@/lib/auth/auth.server", () => ({
  getSession: getSessionMock,
}));

vi.mock("@/lib/clients/utils/core-api-base-url", () => ({
  getServerCoreAppBaseUrl: () => "https://api.sokosumi.com",
}));

vi.mock("@/lib/services/omi.service", () => ({
  omiService: {
    getOverview: getOverviewMock,
  },
}));

vi.mock("./components/omi-view.client", () => ({
  OmiView: ({ webhookEndpointUrl }: { webhookEndpointUrl: string }) => (
    <div data-testid="mock-omi-view">{webhookEndpointUrl}</div>
  ),
}));

import OmiPage from "./page";

describe("OmiPage access control", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("calls notFound when unauthenticated", async () => {
    getSessionMock.mockResolvedValue(null);

    await expect(
      OmiPage({ searchParams: Promise.resolve({}) }),
    ).rejects.toThrow("NEXT_NOT_FOUND");
    expect(notFoundMock).toHaveBeenCalledTimes(1);
    expect(getOverviewMock).not.toHaveBeenCalled();
  });

  it("calls notFound for any user other than patrick@nmkr.io", async () => {
    getSessionMock.mockResolvedValue({
      user: { id: "user_2", email: "teammate@nmkr.io" },
    });

    await expect(
      OmiPage({ searchParams: Promise.resolve({}) }),
    ).rejects.toThrow("NEXT_NOT_FOUND");
    expect(notFoundMock).toHaveBeenCalledTimes(1);
    expect(getOverviewMock).not.toHaveBeenCalled();
  });

  it("loads Omi overview for patrick@nmkr.io and never exposes a raw secret", async () => {
    getSessionMock.mockResolvedValue({
      user: { id: "user_1", email: "Patrick@NMKR.io" },
    });
    getOverviewMock.mockResolvedValue({
      enabled: true,
      webhookPath: "/v1/webhooks/omi",
      timezone: "Europe/Berlin",
      apiSyncConfigured: true,
      webhookConfigured: true,
      selectedDate: "2026-12-11",
      days: [],
      dailySummary: null,
      snippets: [],
      stats: {
        totalSnippets: 0,
        daySnippets: 0,
        dayDurationSeconds: 0,
        dayCostUsd: 0,
        totalCostUsd: 0,
      },
      lastSyncedAt: null,
    });

    const element = await OmiPage({
      searchParams: Promise.resolve({ date: "2026-12-11" }),
    });

    expect(getOverviewMock).toHaveBeenCalledWith("2026-12-11");
    expect(element.props.webhookEndpointUrl).toBe(
      "https://api.sokosumi.com/v1/webhooks/omi?secret=YOUR_OMI_WEBHOOK_SECRET",
    );
  });
});
