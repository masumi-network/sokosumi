import { render, screen } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import { beforeEach, describe, expect, it, vi } from "vitest";
import enMessages from "../../../../../messages/en.json";

const getCoreAgentByIdMock = vi.fn();
const getSessionMock = vi.fn();
const getNotFoundOfferNetworkMock = vi.fn();
const getAgentReviewsMock = vi.fn();
const notFoundMock = vi.fn(() => {
  throw new Error("NEXT_NOT_FOUND");
});

vi.mock("next/server", () => ({
  connection: vi.fn(),
}));

vi.mock("next/navigation", () => ({
  notFound: () => notFoundMock(),
  unstable_rethrow: vi.fn(),
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }),
}));

vi.mock("@/lib/agents/core-loaders", () => ({
  getCoreAgentById: (...args: unknown[]) => getCoreAgentByIdMock(...args),
}));

vi.mock("@/lib/auth/auth.server", () => ({
  getSession: () => getSessionMock(),
}));

vi.mock("@/lib/network/request-network.server", () => ({
  getNotFoundOfferNetwork: (...args: unknown[]) =>
    getNotFoundOfferNetworkMock(...args),
}));

vi.mock("@/lib/clients/core.client", () => ({
  coreClient: {
    getAgentReviews: (...args: unknown[]) => getAgentReviewsMock(...args),
  },
}));

vi.mock("@/lib/services/agent.service", () => ({
  agentService: {
    canUserRateAgent: vi.fn().mockResolvedValue(false),
    getUserRatingForAgent: vi.fn().mockResolvedValue(null),
  },
}));

vi.mock("./jobs/_lib/get-cached-my-jobs", () => ({
  getOwnedAgentJobsCount: vi.fn().mockResolvedValue(0),
}));

vi.mock("@/components/agents/agent-detail/agent-detail", () => ({
  AgentDetail: () => <div data-testid="agent-detail" />,
}));

vi.mock("@/components/agents/agent-detail/agent-detail-view-tracker", () => ({
  AgentDetailViewTracker: () => null,
}));

vi.mock("@/lib/agents/core-dto-mappers", () => ({
  mapCoreAgentReviews: () => ({
    ratingDistribution: [],
    ratingsWithComments: [],
  }),
}));

vi.mock("@/lib/types/core-dto", () => ({
  getAgentRatingStats: () => ({ average: 0, count: 0 }),
}));

describe("AgentDetailPage", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    getCoreAgentByIdMock.mockResolvedValue(null);
    getSessionMock.mockResolvedValue({
      user: { id: "user-1" },
      session: { activeOrganizationId: "org-1" },
    });
    getNotFoundOfferNetworkMock.mockResolvedValue(null);
  });

  it("calls notFound when the Agent is missing and Preprod is not permitted", async () => {
    const { default: AgentDetailPage } = await import("./page");

    await expect(
      AgentDetailPage({ params: Promise.resolve({ agentId: "agent-1" }) }),
    ).rejects.toThrow("NEXT_NOT_FOUND");
    expect(notFoundMock).toHaveBeenCalled();
    expect(getAgentReviewsMock).not.toHaveBeenCalled();
  });

  it.each([
    ["mainnet", "Agent not available on Mainnet", "Open on Preprod"],
    ["preprod", "Agent not available on Preprod", "Open on Mainnet"],
  ] as const)(
    "renders the cross-Network offer on %s when Preprod is permitted",
    async (network, title, buttonLabel) => {
      getNotFoundOfferNetworkMock.mockResolvedValue(network);
      const { default: AgentDetailPage } = await import("./page");

      const ui = await AgentDetailPage({
        params: Promise.resolve({ agentId: "agent-1" }),
      });
      render(
        <NextIntlClientProvider locale="en" messages={enMessages}>
          {ui}
        </NextIntlClientProvider>,
      );

      expect(notFoundMock).not.toHaveBeenCalled();
      expect(
        screen.getByRole("heading", { level: 1, name: title }),
      ).toBeInTheDocument();
      expect(
        screen.getByRole("button", { name: buttonLabel }),
      ).toBeInTheDocument();
      expect(getAgentReviewsMock).not.toHaveBeenCalled();
    },
  );
});
