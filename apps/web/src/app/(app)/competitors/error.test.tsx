import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

vi.mock("next-intl", () => ({
  useTranslations: (namespace: string) => (key: string) =>
    `${namespace}.${key}`,
}));
const report = vi.fn();
vi.mock("@/hooks/effects/use-report-route-error", () => ({
  useReportRouteError: (error: Error) => report(error),
}));

import CompetitorsError from "./error";

function renderError() {
  const error = Object.assign(new Error("boom"), { digest: "123" });
  const retry = vi.fn();
  const reset = vi.fn();
  render(<CompetitorsError error={error} reset={reset} retry={retry} />);
  return { error, retry, reset };
}

describe("CompetitorsError", () => {
  // `reset` only redraws the failed render, so a Core hiccup stayed on
  // screen however often the member tried again.
  it("asks the server again on Try again", () => {
    const { retry, reset } = renderError();

    fireEvent.click(screen.getByRole("button", { name: "App.Error.tryAgain" }));

    expect(retry).toHaveBeenCalledOnce();
    expect(reset).not.toHaveBeenCalled();
  });

  it("reports the failure and offers a way out", () => {
    const { error } = renderError();

    expect(report).toHaveBeenCalledWith(error);
    expect(
      screen.getByRole("heading", {
        level: 1,
        name: "App.Competitors.error.title",
      }),
    ).toBeVisible();
    expect(
      screen.getByRole("link", { name: "App.Error.goApp" }),
    ).toHaveAttribute("href", "/");
  });
});
