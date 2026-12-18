import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { OrganizationLoadingStatusRegion } from "../../components/organization-loading-status";

vi.mock("next-intl/server", () => ({
  getTranslations: async (namespace: string) => (key: string) =>
    `${namespace}.${key}`,
}));

describe("OrganizationDesignMdEditLoading", () => {
  it("shows the editor's title and announces the file in the standing region", async () => {
    const { default: OrganizationDesignMdEditLoading } = await import(
      "./loading"
    );
    const { rerender } = render(<OrganizationLoadingStatusRegion />);
    const status = screen.getByRole("status");
    const loader = await OrganizationDesignMdEditLoading();
    rerender(
      <>
        <OrganizationLoadingStatusRegion />
        {loader}
      </>,
    );

    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent(
      "App.DesignMd.editPageTitle",
    );
    expect(status).toHaveTextContent("App.DesignMd.editLoading");

    rerender(<OrganizationLoadingStatusRegion />);
    expect(status).toBeEmptyDOMElement();
  });
});
