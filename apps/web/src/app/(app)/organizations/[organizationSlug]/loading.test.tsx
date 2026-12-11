import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { OrganizationLoadingStatusRegion } from "./components/organization-loading-status";

vi.mock("next-intl/server", () => ({
  getTranslations: async (namespace: string) => (key: string) =>
    `${namespace}.${key}`,
}));

describe("OrganizationLoadingPage", () => {
  it("writes into the layout's standing status region, which starts empty", async () => {
    const { default: OrganizationLoadingPage } = await import("./loading");
    const { rerender } = render(<OrganizationLoadingStatusRegion />);
    const status = screen.getByRole("status");
    expect(status).toBeEmptyDOMElement();

    const loader = await OrganizationLoadingPage();
    rerender(
      <>
        <OrganizationLoadingStatusRegion />
        {loader}
      </>,
    );
    expect(status).toHaveTextContent(
      "App.Organizations.OrganizationDetail.loading",
    );
    expect(status).not.toHaveAttribute("aria-busy");

    rerender(<OrganizationLoadingStatusRegion />);
    expect(status).toBeEmptyDOMElement();
  });
});
