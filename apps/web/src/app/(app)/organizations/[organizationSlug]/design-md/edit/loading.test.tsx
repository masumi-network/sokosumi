import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

vi.mock("next-intl/server", () => ({
  getTranslations: async (namespace: string) => (key: string) =>
    `${namespace}.${key}`,
}));

describe("OrganizationDesignMdEditLoading", () => {
  it("shows the editor's title and announces the file is loading", async () => {
    const { default: OrganizationDesignMdEditLoading } = await import(
      "./loading"
    );
    render(await OrganizationDesignMdEditLoading());

    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent(
      "App.DesignMd.editPageTitle",
    );
    expect(screen.getByRole("status")).toHaveTextContent(
      "App.DesignMd.editLoading",
    );
  });
});
