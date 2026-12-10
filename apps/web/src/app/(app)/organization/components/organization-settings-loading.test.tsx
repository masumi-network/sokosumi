import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { OrganizationSettingsLoading } from "./organization-settings-loading";

vi.mock("next-intl/server", () => ({
  getTranslations: vi.fn(async () => (key: string) => key),
}));

describe("OrganizationSettingsLoading", () => {
  it("announces loading from a status no busy region holds back", async () => {
    render(await OrganizationSettingsLoading());

    const status = screen.getByRole("status");
    expect(status).toHaveTextContent("loading");
    expect(status.closest("[aria-busy='true']")).toBeNull();
  });
});
