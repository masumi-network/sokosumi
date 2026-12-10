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
  it.each(["mainnet", "preprod"] as const)(
    "carries network=%s in preset export links",
    (network) => {
      render(
        <CoreNetworkProvider network={network}>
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
      ).toBe(network);
    },
  );
});
