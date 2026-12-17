import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { LoadingStatusRegion } from "@/components/loading-status";

vi.mock("next-intl/server", () => ({
  getTranslations: async (namespace: string) => (key: string) =>
    `${namespace}.${key}`,
}));

describe("SokoBotLoading", () => {
  it("writes its label into the standing status region, never busy", async () => {
    const { default: SokoBotLoading } = await import("./loading");
    const { rerender } = render(<LoadingStatusRegion />);
    const status = screen.getByRole("status");
    expect(status).toBeEmptyDOMElement();

    rerender(
      <>
        <LoadingStatusRegion />
        {await SokoBotLoading()}
      </>,
    );

    expect(screen.getByRole("status")).toBe(status);
    expect(status).toHaveTextContent("App.SokoBot.loading");
    expect(status).not.toHaveAttribute("aria-busy");
  });
});
