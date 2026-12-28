import { render, screen } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import { isValidElement, type ReactNode, Suspense } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import enMessages from "../../../../../../messages/en.json";

const getCoreAgentByIdMock = vi.fn();
const getCachedMyJobsMock = vi.fn();
const getSessionMock = vi.fn();
const getNotFoundOfferNetworkMock = vi.fn();

vi.mock("next/navigation", () => ({
  unstable_rethrow: vi.fn(),
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }),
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

async function resolveJobsPage(agentId = "agent-1"): Promise<ReactNode> {
  const { default: JobsPage } = await import("./page");
  const shell = JobsPage({ params: Promise.resolve({ agentId }) });
  expect(isValidElement(shell) && shell.type === Suspense).toBe(true);
  const child = (shell as React.ReactElement<{ children: ReactNode }>).props
    .children;
  if (!isValidElement(child) || typeof child.type !== "function") {
    throw new Error("Expected async offer child inside Suspense");
  }
  return (child.type as (props: unknown) => Promise<ReactNode>)(child.props);
}

describe("JobsPage", () => {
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

  it("renders nothing when the Agent is missing and Preprod is not permitted", async () => {
    await expect(resolveJobsPage()).resolves.toBeNull();
  });

  it("renders nothing when the Agent exists or has owned jobs", async () => {
    getNotFoundOfferNetworkMock.mockResolvedValue("mainnet");
    getCoreAgentByIdMock.mockResolvedValue({ id: "agent-1" });

    await expect(resolveJobsPage()).resolves.toBeNull();

    getCoreAgentByIdMock.mockResolvedValue(null);
    getCachedMyJobsMock.mockResolvedValue({
      jobs: [{ id: "job-1" }],
      nextCursor: null,
      total: 1,
    });
    await expect(resolveJobsPage()).resolves.toBeNull();
    expect(getNotFoundOfferNetworkMock).not.toHaveBeenCalled();
  });

  it.each([
    ["mainnet", "Agent not available on Mainnet", "Open on Preprod"],
    ["preprod", "Agent not available on Preprod", "Open on Mainnet"],
  ] as const)(
    "renders the single-pane cross-Network offer on %s when Preprod is permitted",
    async (network, title, buttonLabel) => {
      getNotFoundOfferNetworkMock.mockResolvedValue(network);

      const ui = await resolveJobsPage();
      render(
        <NextIntlClientProvider locale="en" messages={enMessages}>
          {ui}
        </NextIntlClientProvider>,
      );

      expect(
        screen.getByRole("heading", { level: 2, name: title }),
      ).toBeInTheDocument();
      expect(
        screen.getByRole("button", { name: buttonLabel }),
      ).toBeInTheDocument();
    },
  );
});
