import { act, render, screen } from "@testing-library/react";
import { renderToString } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("next-intl/server", () => ({
  getTranslations: async (namespace: string) => (key: string) =>
    `${namespace}.${key}`,
}));

describe("BillingLoading", () => {
  it("mounts an empty status, then fills it so it is announced", async () => {
    const { default: BillingLoading } = await import("./loading");
    const element = await BillingLoading();

    // First paint: the live region exists but says nothing yet.
    const html = renderToString(element);
    expect(html).toContain('role="status"');
    expect(html).not.toContain("App.Billing.loading");

    await act(async () => {
      render(element);
    });
    expect(screen.getByRole("status").textContent).toBe("");
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    const status = screen.getByRole("status");
    expect(status).toHaveTextContent("App.Billing.loading");
    // The status is not inside a busy subtree that would hold it back.
    expect(status.closest("[aria-busy='true']")).toBeNull();
  });
});
