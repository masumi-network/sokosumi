import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { CoreNetworkProvider } from "@/contexts/core-network-context";
import { HistoryExportMenu } from "./history-export-menu";

vi.mock("next-intl", () => ({
  useTranslations: () => (key: string) => key,
}));

const filters = {
  q: null,
  scope: "owned" as const,
  type: null,
  projectId: null,
  taskId: null,
};

describe("HistoryExportMenu", () => {
  it("omits network from preset export links on Mainnet", () => {
    render(
      <CoreNetworkProvider network="mainnet">
        <HistoryExportMenu filters={filters} />
      </CoreNetworkProvider>,
    );

    fireEvent.click(screen.getByRole("button", { name: "button" }));
    const link = screen.getByRole("link", { name: "last30Days" });
    expect(
      new URL(
        link.getAttribute("href") ?? "",
        "https://app.test",
      ).searchParams.has("network"),
    ).toBe(false);
  });

  it("carries network=preprod in preset export links on Preprod", () => {
    render(
      <CoreNetworkProvider network="preprod">
        <HistoryExportMenu filters={filters} />
      </CoreNetworkProvider>,
    );

    fireEvent.click(screen.getByRole("button", { name: "button" }));
    const link = screen.getByRole("link", { name: "last30Days" });
    expect(
      new URL(
        link.getAttribute("href") ?? "",
        "https://app.test",
      ).searchParams.get("network"),
    ).toBe("preprod");
  });
});
