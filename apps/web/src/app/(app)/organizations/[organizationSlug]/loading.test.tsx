import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

vi.mock("next-intl/server", () => ({
  getTranslations: async (namespace: string) => (key: string) =>
    `${namespace}.${key}`,
}));

describe("OrganizationLoadingPage", () => {
  it("announces that the organization settings are loading", async () => {
    const { default: OrganizationLoadingPage } = await import("./loading");
    render(await OrganizationLoadingPage());

    expect(screen.getByRole("status")).toHaveTextContent(
      "App.Organizations.OrganizationDetail.loading",
    );
  });
});
