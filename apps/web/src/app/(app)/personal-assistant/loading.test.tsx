import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

vi.mock("next-intl/server", () => ({
  getTranslations: async (namespace: string) => (key: string) =>
    `${namespace}.${key}`,
}));

describe("SokoBotLoading", () => {
  it("tells assistive technology the console is loading", async () => {
    const { default: SokoBotLoading } = await import("./loading");
    render(await SokoBotLoading());

    const status = screen.getByRole("status");
    expect(status).toHaveAttribute("aria-busy", "true");
    expect(status).toHaveTextContent("App.SokoBot.loading");
  });
});
