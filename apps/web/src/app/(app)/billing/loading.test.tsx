import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

vi.mock("next-intl/server", () => ({
  getTranslations: async (namespace: string) => (key: string) =>
    `${namespace}.${key}`,
}));

describe("BillingLoading", () => {
  it("announces loading while the billing page loads", async () => {
    const { default: BillingLoading } = await import("./loading");
    render(await BillingLoading());

    const status = screen.getByRole("status");
    expect(status).toHaveAttribute("aria-busy", "true");
    expect(status).toHaveTextContent("App.Billing.loading");
  });
});
