import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { CoreNetworkProvider } from "@/contexts/core-network-context";
import { serializedNetworkCookie } from "@/test-fixtures/network-cookie";

vi.mock("next-intl", () => ({
  useTranslations: (ns: string) => (key: string) => `${ns}.${key}`,
}));
vi.mock("@/hooks/effects/use-unauthenticated-error-handler", () => ({
  useUnAuthenticatedErrorHandler: () => ({
    renderIfAuthenticated: (node: React.ReactNode) => node,
  }),
}));
vi.mock("@/hooks/use-error-card-copy", () => ({
  useErrorCardCopy: () => ({
    title: "Error title",
    description: "Error description",
  }),
}));
vi.mock("@/components/common/error-state", () => ({
  ErrorState: ({ title }: { title: string }) => (
    <div data-testid="mainnet-error-state">{title}</div>
  ),
}));
vi.mock("@/lib/actions/network/set-network-action", () => ({
  setNetworkAction: vi.fn(),
}));

import ErrorPage from "./error";

const WORKSPACE_A = "0198f7a4-2b7e-7c11-8d5a-3f1e9a6b4c01";

describe("(app) error boundary", () => {
  it("keeps the standard ErrorState for an ordinary error on Preprod without clearing the cookie", () => {
    document.cookie = `${serializedNetworkCookie(WORKSPACE_A)}; path=/`;

    render(
      <CoreNetworkProvider network="preprod">
        <ErrorPage error={new Error("Unexpected render bug")} reset={vi.fn()} />
      </CoreNetworkProvider>,
    );

    expect(screen.getByTestId("mainnet-error-state")).toBeVisible();
    expect(
      screen.queryByTestId("preprod-outage-banner"),
    ).not.toBeInTheDocument();
    expect(document.cookie).toContain("sokosumi_network=");
  });

  it("keeps the standard ErrorState on Mainnet", () => {
    render(
      <CoreNetworkProvider network="mainnet">
        <ErrorPage error={new Error("500")} reset={vi.fn()} />
      </CoreNetworkProvider>,
    );

    expect(screen.getByTestId("mainnet-error-state")).toBeVisible();
    expect(
      screen.queryByTestId("preprod-outage-banner"),
    ).not.toBeInTheDocument();
  });
});
