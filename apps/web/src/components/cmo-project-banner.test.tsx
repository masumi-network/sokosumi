import { render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const useCoreNetworkMock = vi.fn(() => "mainnet");

vi.mock("next-intl", () => ({
  useTranslations: () => (key: string) => key,
}));

vi.mock("@/contexts/core-network-context", () => ({
  useCoreNetwork: () => useCoreNetworkMock(),
}));

afterEach(() => {
  vi.unstubAllEnvs();
});

async function renderBanner() {
  vi.resetModules();
  const { CmoProjectBanner } = await import("./cmo-project-banner");
  render(<CmoProjectBanner projectId="project-1" />);
  return screen.getByRole("link", { name: /open/ });
}

describe("CmoProjectBanner", () => {
  it("says CMO manages the Project and opens it in CMO in a new tab", async () => {
    vi.stubEnv("NEXT_PUBLIC_CMO_APP_URL", undefined);
    const link = await renderBanner();

    expect(screen.getByText("title")).toBeInTheDocument();
    expect(link).toHaveAttribute(
      "href",
      "https://app.cmo.xyz/?project=project-1",
    );
    expect(link).toHaveAttribute("target", "_blank");
    expect(link).toHaveAttribute("rel", "noopener noreferrer");
  });

  it("uses NEXT_PUBLIC_CMO_APP_URL when it is set", async () => {
    vi.stubEnv("NEXT_PUBLIC_CMO_APP_URL", "https://cmo.example.com");
    const link = await renderBanner();

    expect(link).toHaveAttribute(
      "href",
      "https://cmo.example.com/?project=project-1",
    );
  });

  it("reads open on Mainnet and openOnMainnet on Preprod", async () => {
    useCoreNetworkMock.mockReturnValue("mainnet");
    const mainnetLink = await renderBanner();
    expect(mainnetLink).toHaveTextContent("open");
    expect(mainnetLink).not.toHaveTextContent("openOnMainnet");

    useCoreNetworkMock.mockReturnValue("preprod");
    vi.resetModules();
    const { CmoProjectBanner } = await import("./cmo-project-banner");
    render(<CmoProjectBanner projectId="project-1" />);
    expect(
      screen.getByRole("link", { name: /openOnMainnet/ }),
    ).toBeInTheDocument();
  });

  it("builds view-specific CMO URLs for calendar, strategy, and brand-brain", async () => {
    vi.stubEnv("NEXT_PUBLIC_CMO_APP_URL", "https://app.cmo.xyz");
    vi.resetModules();
    const { cmoProjectUrl } = await import("./cmo-project-banner");
    expect(cmoProjectUrl("project-1", "calendar")).toBe(
      "https://app.cmo.xyz/calendar?project=project-1",
    );
    expect(cmoProjectUrl("project-1", "strategy")).toBe(
      "https://app.cmo.xyz/strategy?project=project-1",
    );
    expect(cmoProjectUrl("project-1", "brain")).toBe(
      "https://app.cmo.xyz/brand-brain?project=project-1",
    );
  });
});
