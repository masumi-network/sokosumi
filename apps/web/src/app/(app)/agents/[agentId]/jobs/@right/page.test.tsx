import { render, screen } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import { beforeEach, describe, expect, it, vi } from "vitest";
import enMessages from "../../../../../../../messages/en.json";

const getCoreAgentByIdMock = vi.fn();
const getCachedMyJobsMock = vi.fn();
const getSessionMock = vi.fn();
const getNotFoundOfferNetworkMock = vi.fn();
const notFoundMock = vi.fn(() => {
  throw new Error("NEXT_NOT_FOUND");
});

vi.mock("next/navigation", () => ({
  notFound: () => notFoundMock(),
  unstable_rethrow: vi.fn(),
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }),
}));

vi.mock("next-intl/server", () => ({
  getTranslations: async () => (key: string) => key,
}));

vi.mock("@/lib/agents/core-loaders", () => ({
  getCoreAgentById: (...args: unknown[]) => getCoreAgentByIdMock(...args),
}));

vi.mock("@/app/agents/[agentId]/jobs/_lib/get-cached-my-jobs", () => ({
  getCachedMyJobs: (...args: unknown[]) => getCachedMyJobsMock(...args),
}));

vi.mock("@/lib/auth/auth.server", () => ({
  getSession: () => getSessionMock(),
}));

vi.mock("@/lib/network/request-network.server", () => ({
  getNotFoundOfferNetwork: (...args: unknown[]) =>
    getNotFoundOfferNetworkMock(...args),
}));

vi.mock("./components/job-detail-redirect", () => ({
  default: () => <div data-testid="job-detail-redirect" />,
}));

describe("RightSectionPage", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    getCoreAgentByIdMock.mockResolvedValue(null);
    getCachedMyJobsMock.mockResolvedValue({
      jobs: [],
      nextCursor: null,
      total: 0,
    });
    getSessionMock.mockResolvedValue({
      user: { id: "user-1" },
      session: { activeOrganizationId: "org-1" },
    });
    getNotFoundOfferNetworkMock.mockResolvedValue(null);
  });

  it("calls notFound when Agent is missing, jobs are empty, and Preprod is not permitted", async () => {
    const { default: RightSectionPage } = await import("./page");

    await expect(
      RightSectionPage({ params: Promise.resolve({ agentId: "agent-1" }) }),
    ).rejects.toThrow("NEXT_NOT_FOUND");
    expect(notFoundMock).toHaveBeenCalled();
  });

  it.each([
    ["mainnet", "Agent not available on Mainnet", "Open on Preprod"],
    ["preprod", "Agent not available on Preprod", "Open on Mainnet"],
  ] as const)(
    "renders the cross-Network offer on %s when Preprod is permitted",
    async (network, title, buttonLabel) => {
      getNotFoundOfferNetworkMock.mockResolvedValue(network);
      const { default: RightSectionPage } = await import("./page");

      const ui = await RightSectionPage({
        params: Promise.resolve({ agentId: "agent-1" }),
      });
      render(
        <NextIntlClientProvider locale="en" messages={enMessages}>
          {ui}
        </NextIntlClientProvider>,
      );

      expect(notFoundMock).not.toHaveBeenCalled();
      expect(
        screen.getByRole("heading", { level: 2, name: title }),
      ).toBeInTheDocument();
      expect(
        screen.getByRole("button", { name: buttonLabel }),
      ).toBeInTheDocument();
    },
  );
});
