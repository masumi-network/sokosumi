import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

vi.mock("next-intl", () => ({
  useTranslations: (namespace: string) => (key: string) =>
    `${namespace}.${key}`,
}));
vi.mock("@/hooks/effects/use-report-route-error", () => ({
  useReportRouteError: () => {},
}));

import CalendarError from "./error";

describe("CalendarError", () => {
  // The column's Manage link mounts with the Calendar, so a failed Calendar
  // read would otherwise leave no way to the connections page.
  it("keeps the way to Connected calendars", () => {
    render(<CalendarError error={new Error("boom")} reset={vi.fn()} />);

    expect(
      screen.getByRole("link", { name: "App.Calendar.connections.title" }),
    ).toHaveAttribute("href", "/calendar/connections");
  });
});
